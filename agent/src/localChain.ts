import { spawn, type ChildProcess } from 'node:child_process';
import { createPublicClient, createTestClient, createWalletClient, defineChain, getAddress, http, parseUnits, type Account, type Address, type Chain, type Hex, type PublicClient, type Transport, type WalletClient } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { mandateVaultAbi, mandateVaultBytecode, mockUSDC3009Abi, mockUSDC3009Bytecode } from './generated/artifacts.js';

export const LOCAL_CHAIN_ID = 31337;
export const localChain: Chain = defineChain({ id: LOCAL_CHAIN_ID, name: 'Local anvil', nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: ['http://127.0.0.1:8545'] } } });

export interface LocalEnv {
  rpc: string;
  pub: PublicClient;
  stop: () => void;
  accounts: Address[]; // anvil's unlocked accounts (local only)
  owner: WalletClient<Transport, Chain, Account>;
  relayer: WalletClient<Transport, Chain, Account>;
  agent: WalletClient<Transport, Chain, Account>; // random key generated at runtime, never stored
  usdc: Address;
  vault: Address;
  seller: Address;
  stranger: Address;
  warp: (seconds: number) => Promise<void>;
}

async function waitRpc(rpc: string) {
  const pub = createPublicClient({ transport: http(rpc) });
  for (let i = 0; i < 60; i++) {
    try { await pub.getChainId(); return; } catch { await new Promise((r) => setTimeout(r, 250)); }
  }
  throw new Error('anvil did not start');
}

export async function startAnvil(port: number): Promise<{ rpc: string; proc: ChildProcess }> {
  const proc = spawn('anvil', ['--port', String(port), '--silent'], { stdio: 'ignore' });
  const rpc = `http://127.0.0.1:${port}`;
  await waitRpc(rpc);
  return { rpc, proc };
}

/** Starts anvil (or reuses `rpc`), deploys MockUSDC3009 + MandateVault, grants a fresh random agent key, funds the vault. */
export async function bootLocal(opts: { port?: number; rpc?: string } = {}): Promise<LocalEnv> {
  let proc: ChildProcess | undefined;
  let rpc = opts.rpc;
  if (!rpc) ({ rpc, proc } = await startAnvil(opts.port ?? 8599));
  const pub = createPublicClient({ chain: localChain, transport: http(rpc) }) as PublicClient;
  const test = createTestClient({ chain: localChain, mode: 'anvil', transport: http(rpc) });
  const accounts = (await pub.request({ method: 'eth_accounts' } as never)) as Address[];
  const [ownerA, relayerA, sellerA, strangerA] = accounts.slice(0, 4).map((a) => getAddress(a)) as [Address, Address, Address, Address];
  const wc = (account: Account) => createWalletClient({ account, chain: localChain, transport: http(rpc) });
  const owner = wc({ address: ownerA, type: 'json-rpc' });
  const relayer = wc({ address: relayerA, type: 'json-rpc' });
  const agentAccount = privateKeyToAccount(generatePrivateKey());
  const agent = wc(agentAccount);
  await test.setBalance({ address: agentAccount.address, value: parseUnits('10', 18) });

  const send = async (p: Promise<Hex>) => pub.waitForTransactionReceipt({ hash: await p });
  const deploy = async (abi: readonly unknown[], bytecode: Hex, args: unknown[] = []) => {
    const r = await send(owner.deployContract({ abi: abi as never, bytecode, args: args as never }));
    return getAddress(r.contractAddress!);
  };
  const usdc = await deploy(mockUSDC3009Abi, mockUSDC3009Bytecode as Hex);
  const vault = await deploy(mandateVaultAbi, mandateVaultBytecode as Hex, [ownerA]);

  const w = (address: Address, abi: readonly unknown[], functionName: string, args: unknown[]) => send(owner.writeContract({ address, abi: abi as never, functionName, args } as never));
  await w(usdc, mockUSDC3009Abi, 'mint', [ownerA, 1_000n * 10n ** 6n]);
  await w(usdc, mockUSDC3009Abi, 'approve', [vault, 2n ** 256n - 1n]);
  await w(vault, mandateVaultAbi, 'deposit', [usdc, 500n * 10n ** 6n]);
  const latest = await pub.getBlock();
  await w(vault, mandateVaultAbi, 'grantAgent', [agentAccount.address, latest.timestamp + 30n * 86400n]);
  await w(vault, mandateVaultAbi, 'setBudget', [agentAccount.address, usdc, 50n * 10n ** 6n, 120n * 10n ** 6n, 86400n]);
  await w(vault, mandateVaultAbi, 'setPayee', [agentAccount.address, sellerA, true]);

  return {
    rpc, pub, accounts, owner, relayer, agent, usdc, vault, seller: sellerA, stranger: strangerA,
    stop: () => proc?.kill(),
    warp: async (s) => { await test.increaseTime({ seconds: s }); await test.mine({ blocks: 1 }); },
  };
}
