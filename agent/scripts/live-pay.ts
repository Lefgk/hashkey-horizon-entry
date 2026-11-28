import { createPublicClient, createWalletClient, getAddress, http, isAddress, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { PaymentAgent } from '../src/agent.js';
import { hskTestnet, HSP_TOKENS } from '../src/chains.js';
import { connectHspMcp, HSP_MCP_QA_URL } from '../src/hsp/liveMcp.js';
import { HspClient } from '../src/hsp/types.js';
import { buildCart } from '../src/mock/hspMock.js';
import { VaultClient } from '../src/vaultClient.js';

/**
 * ONE real payment on HSK TESTNET (133) through HSP QA, paid by your MandateVault. Testnet only: the script refuses any
 * other chain. It needs, in the environment (never in a file):
 *   VAULT              deployed MandateVault address (after deploy + setup-policy)
 *   AGENT_PRIVATE_KEY  the AGENT key the owner granted (holds a little test HSK for gas, no USDC)
 *   PAY_TO             the seller address; must be on the vault's payee allowlist
 * Optional: USD (default 1.00), MERCHANT_NAME, HSP_MCP_URL, RPC_URL.
 * Without --yes it only prints the plan and checks the vault policy (read-only).
 */
const need = (k: string) => { const v = process.env[k]; if (!v) { console.error(`Missing env ${k}`); process.exit(2); } return v; };
const rpc = process.env.RPC_URL ?? 'https://testnet.hsk.xyz';
const vaultAddr = getAddress(need('VAULT'));
const payTo = need('PAY_TO');
if (!isAddress(payTo)) { console.error('PAY_TO is not an address'); process.exit(2); }
const usd = process.env.USD ?? '1.00';
const merchantName = process.env.MERCHANT_NAME ?? 'MandateVault Seller (test)';
const token = HSP_TOKENS.testnet.USDC as Address;
const confirmed = process.argv.includes('--yes');

const pub = createPublicClient({ chain: hskTestnet, transport: http(rpc) });
if ((await pub.getChainId()) !== 133) { console.error('RPC is not HSK testnet (133). Refusing.'); process.exit(2); }
const account = privateKeyToAccount(need('AGENT_PRIVATE_KEY') as Hex);
const wallet = createWalletClient({ account, chain: hskTestnet, transport: http(rpc) });
const vault = new VaultClient(vaultAddr, pub, wallet);

const spendable = await vault.spendableNow(account.address, token);
const payeeOk = await vault.isPayeeAllowed(account.address, getAddress(payTo));
console.log(`Agent ${account.address}\nVault ${vaultAddr}\nPay ${usd} USDC to ${payTo} (payee allowed: ${payeeOk}); vault allows up to ${Number(spendable.amount) / 1e6} USDC per payment right now.`);
if (!confirmed) { console.log('Dry run only. Re-run with --yes to create the HSP QA order and pay it.'); process.exit(0); }

const session = await connectHspMcp(process.env.HSP_MCP_URL ?? HSP_MCP_QA_URL);
const hsp = new HspClient(session.call);
const stamp = Date.now();
const cart = buildCart({ id: `ORDER-${stamp}`, paymentRequestId: `PAY-REQ-${stamp}`, merchantName, payTo: getAddress(payTo), chainId: 133, network: 'hashkey-testnet', tokenAddress: token, coin: 'USDC', usd });
const order = await hsp.createOrder({ merchant_name: merchantName, pay_to: payTo, cart_mandate: { contents: cart } });
console.log(`HSP order ${order.flow_id}  ${order.payment_url}`);
const price = BigInt(Math.round(Number(usd) * 1e6));
const agent = new PaymentAgent({ hsp, vault, wallet, pollMs: 15_000, maxPolls: 40, onStep: (s) => console.log(`[${s.status.toUpperCase()}] ${s.step}: ${s.detail}${s.tx ? `  tx ${s.tx}` : ''}`) });
const r = await agent.pay({ flowId: order.flow_id, merchantName, payTo: getAddress(payTo), maxAmountRaw: price + price / 10n, chainId: 133, tokenAddress: token });
await session.close();
console.log(r.ok ? `PAID. HSP status ${r.status}, tx ${r.txHash}` : 'NOT PAID (see steps above).');
process.exit(r.ok ? 0 : 1);
