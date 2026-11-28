import { hashTypedData, keccak256, toHex, type Account, type Address, type Hex, type WalletClient, type Transport, type Chain } from 'viem';
import { checkTypedData, toSignable } from './hsp/guard.js';
import { HSP_OK_STATES, HSP_STOP_STATES, type ChainToken, type HspClient } from './hsp/types.js';
import { explainVaultError, type VaultClient } from './vaultClient.js';

export type StepStatus = 'ok' | 'blocked' | 'info' | 'fail';
export interface Step {
  step: string;
  status: StepStatus;
  detail: string;
  tx?: Hex;
}

export interface PayRequest {
  flowId: string;
  merchantName: string;
  payTo: Address; // the seller address the agent was instructed to pay (from the A2A conversation, not from HSP)
  maxAmountRaw: bigint; // ceiling for THIS order: price + the fee allowance the agent accepts
  chainId: number;
  tokenAddress: Address;
}

export interface PayResult {
  ok: boolean;
  steps: Step[];
  digest?: Hex;
  txHash?: Hex;
  status?: string;
}

export interface AgentOptions {
  hsp: HspClient;
  vault: VaultClient;
  wallet: WalletClient<Transport, Chain, Account>; // the AGENT key (granted by the owner; holds no funds)
  pollMs?: number;
  maxPolls?: number;
  onStep?: (s: Step) => void;
  now?: () => Date;
}

/**
 * The Payment Agent. For one HSP order it: reads the order and quote, checks them, asks the MandateVault to
 * authorize the exact EIP-3009 payment (the on-chain policy check), signs, hands the mandate to HSP's gateway, polls,
 * and cancels the authorization (refunding the budget) if HSP does not settle it.
 */
export class PaymentAgent {
  constructor(private readonly o: AgentOptions) {}

  async pay(req: PayRequest): Promise<PayResult> {
    const steps: Step[] = [];
    const log = (step: string, status: StepStatus, detail: string, tx?: Hex) => {
      const s = { step, status, detail, tx };
      steps.push(s);
      this.o.onStep?.(s);
    };
    const { hsp, vault, wallet } = this.o;
    const now = this.o.now ?? (() => new Date());
    let digest: Hex | undefined;
    try {
      // 1. What does HSP list for this chain and token?
      const cfg = await hsp.getChainConfig();
      const token = (cfg.tokens ?? []).find((t: ChainToken) => t.chain_id === req.chainId && t.address.toLowerCase() === req.tokenAddress.toLowerCase());
      if (!token || token.payment_protocol !== 'eip3009') {
        log('HSP chain config', 'fail', `token ${req.tokenAddress} is not listed as eip3009 on chain ${req.chainId}`);
        return { ok: false, steps };
      }
      log('HSP chain config', 'ok', `${token.symbol} (${token.name} v${token.version}) on chain ${token.chain_id}`);

      // 2. Is this the order we were told to pay?
      const order = await hsp.getOrder(req.flowId);
      if (order.merchant_name !== req.merchantName) {
        log('Check order', 'fail', `merchant is "${order.merchant_name}", expected "${req.merchantName}"`);
        return { ok: false, steps };
      }
      log('Check order', 'ok', `${order.merchant_name}, payment_request_id ${order.payment_request_id}`);

      // 3. HSP prepares the EIP-712 data, with the vault as payer.
      const prep = await hsp.preparePayment(req.flowId, vault.address);
      const why = checkTypedData(prep, { chainId: req.chainId, token, payer: vault.address, payTo: req.payTo, maxRaw: req.maxAmountRaw, now: now() });
      if (why) {
        log('Check HSP quote', 'blocked', `Refused before touching the vault: ${why}`);
        return { ok: false, steps };
      }
      const signable = toSignable(prep.eip712);
      const m = signable.message;
      log('Check HSP quote', 'ok', `${Number(m.value) / 1e6} ${token.symbol} to ${m.to}, valid until ${new Date(Number(m.validBefore) * 1000).toISOString()}`);

      // 4. The on-chain policy check: the vault charges the budget and records this exact digest.
      const authArgs = {
        token: req.tokenAddress, to: m.to, value: m.value, validAfter: m.validAfter, validBefore: m.validBefore, nonce: m.nonce,
        mandateId: keccak256(toHex(prep.payment_request_id)),
      };
      let authTx: Hex;
      try {
        ({ digest, hash: authTx } = await vault.authorizePayment(authArgs));
      } catch (e) {
        log('Vault policy check', 'blocked', explainVaultError(e));
        return { ok: false, steps };
      }
      const local = hashTypedData(signable);
      if (local !== digest) {
        log('Vault digest', 'fail', `vault digest ${digest} differs from locally computed ${local}`);
        await this.tryCancel(vault, digest, req.tokenAddress, log);
        return { ok: false, steps, digest };
      }
      log('Vault policy check', 'ok', 'Policy passed. Budget charged and the exact payment recorded on-chain.', authTx);

      // 5. Sign with the agent key. Only valid at the token if the vault has recorded this digest.
      const signature = await wallet.signTypedData(signable);
      log('Agent signature', 'ok', 'Signed the EIP-3009 authorization (the vault validates it via EIP-1271).');

      // 6. Hand over to the HSP gateway.
      const fin = await hsp.finalizePayment(signature, prep);
      await hsp.submitPayment(fin.payment_mandate_json);
      log('Submit to HSP', 'ok', 'Payment Mandate submitted. The HSP gateway broadcasts the transfer.');

      // 7. Poll.
      const poll = this.o.pollMs ?? 1500;
      let q = await hsp.queryPayment(req.flowId, req.merchantName);
      for (let i = 0; i < (this.o.maxPolls ?? 40) && !(HSP_STOP_STATES as readonly string[]).includes(q.status); i++) {
        await new Promise((r) => setTimeout(r, poll));
        q = await hsp.queryPayment(req.flowId, req.merchantName);
      }
      const ok = (HSP_OK_STATES as readonly string[]).includes(q.status);
      if (ok) {
        log('HSP settlement', 'ok', `${q.status}${q.payment.tx_signature ? `, tx ${q.payment.tx_signature}` : ''}`);
        return { ok: true, steps, digest, txHash: q.payment.tx_signature as Hex | undefined, status: q.status };
      }
      log('HSP settlement', 'fail', `${q.status}: ${q.payment.status_reason ?? 'not settled'}`);
      await this.tryCancel(vault, digest, req.tokenAddress, log);
      return { ok: false, steps, digest, status: q.status };
    } catch (e) {
      log('Error', 'fail', e instanceof Error ? e.message : String(e));
      if (digest) await this.tryCancel(vault, digest, req.tokenAddress, log);
      return { ok: false, steps, digest };
    }
  }

  private agentAddress(): Address {
    return this.o.wallet.account.address;
  }

  private async tryCancel(vault: VaultClient, digest: Hex, tokenAddress: Address, log: (s: string, st: StepStatus, d: string, tx?: Hex) => void) {
    try {
      const st = await vault.status(digest);
      if (st !== 'Pending' && st !== 'Expired') return;
      const before = (await vault.getBudget(this.agentAddress(), tokenAddress)).spentInWindow;
      const tx = await vault.cancelPayment(digest);
      const after = (await vault.getBudget(this.agentAddress(), tokenAddress)).spentInWindow;
      log('Cancel + refund budget', 'ok', after < before ? `Authorization cancelled on-chain; ${Number(before - after) / 1e6} USDC of budget restored.` : 'Authorization cancelled on-chain (the agent was revoked or the window rolled, so no budget to restore).', tx);
    } catch (e) {
      log('Cancel + refund budget', 'fail', explainVaultError(e));
    }
  }
}
