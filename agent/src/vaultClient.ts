import { BaseError, ContractFunctionRevertedError, decodeErrorResult, type Account, type Address, type Chain, type Hex, type PublicClient, type Transport, type WalletClient } from 'viem';
import { mandateVaultAbi } from './generated/artifacts.js';

export { mandateVaultAbi };

export type PaymentStatus = 'None' | 'Pending' | 'Settled' | 'Cancelled' | 'Expired';
const STATUS: PaymentStatus[] = ['None', 'Pending', 'Settled', 'Cancelled', 'Expired'];

export interface AuthorizeArgs {
  token: Address;
  to: Address;
  value: bigint;
  validAfter: bigint;
  validBefore: bigint;
  nonce: Hex;
  mandateId: Hex;
}

/** Human-readable text for a MandateVault custom error (for the agent log and the demo UI). */
export function explainVaultError(err: unknown): string {
  const fmt = (name: string, args: readonly unknown[] = []) => {
    const n = (i: number) => (typeof args[i] === 'bigint' ? Number(args[i] as bigint) / 1e6 : args[i]);
    switch (name) {
      case 'ExceedsPerTxCap': return `Blocked on-chain: ${n(0)} USDC is over the per-payment cap of ${n(1)} USDC.`;
      case 'ExceedsPeriodCap': return `Blocked on-chain: this would bring the period total to ${n(0)} USDC, over the cap of ${n(1)} USDC.`;
      case 'PayeeNotAllowed': return 'Blocked on-chain: the payee is not on the owner\'s allowlist.';
      case 'NotAgent': return 'Blocked on-chain: this key is not an active agent of the vault (revoked or never granted).';
      case 'AgentExpired': return 'Blocked on-chain: the agent\'s permission has expired.';
      case 'NoBudget': return 'Blocked on-chain: no budget is set for this token.';
      case 'InvalidValidity': return 'Blocked on-chain: the authorization validity window is not allowed.';
      case 'AlreadySettled': return 'Cannot cancel: the payment was already settled on-chain.';
      case 'EnforcedPause': return 'Blocked on-chain: the vault is paused by its owner or guardian.';
      default: return `Blocked on-chain: ${name}`;
    }
  };
  if (err instanceof BaseError) {
    const r = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (r instanceof ContractFunctionRevertedError && r.data) return fmt(r.data.errorName, r.data.args as readonly unknown[]);
    const raw = (err.walk((e) => typeof (e as { data?: unknown }).data === 'string') as { data?: Hex } | null)?.data;
    if (raw) {
      try {
        const dec = decodeErrorResult({ abi: mandateVaultAbi, data: raw });
        return fmt(dec.errorName, dec.args as readonly unknown[]);
      } catch { /* fall through */ }
    }
    return err.shortMessage;
  }
  return err instanceof Error ? err.message : String(err);
}

export class VaultClient {
  constructor(
    readonly address: Address,
    readonly pub: PublicClient,
    readonly wallet?: WalletClient<Transport, Chain, Account>,
  ) {}

  private w() {
    if (!this.wallet) throw new Error('VaultClient has no wallet');
    return this.wallet;
  }

  async authorizePayment(a: AuthorizeArgs): Promise<{ digest: Hex; hash: Hex }> {
    const { request, result } = await this.pub.simulateContract({
      address: this.address, abi: mandateVaultAbi, functionName: 'authorizePayment', args: [a], account: this.w().account,
    });
    const hash = await this.w().writeContract(request);
    await this.pub.waitForTransactionReceipt({ hash });
    return { digest: result as Hex, hash };
  }

  async cancelPayment(digest: Hex): Promise<Hex> {
    const { request } = await this.pub.simulateContract({ address: this.address, abi: mandateVaultAbi, functionName: 'cancelPayment', args: [digest], account: this.w().account });
    const hash = await this.w().writeContract(request);
    await this.pub.waitForTransactionReceipt({ hash });
    return hash;
  }

  async spend(token: Address, to: Address, amount: bigint, memo: Hex): Promise<Hex> {
    const { request } = await this.pub.simulateContract({ address: this.address, abi: mandateVaultAbi, functionName: 'spend', args: [token, to, amount, memo], account: this.w().account });
    const hash = await this.w().writeContract(request);
    await this.pub.waitForTransactionReceipt({ hash });
    return hash;
  }

  async status(digest: Hex): Promise<PaymentStatus> {
    const s = await this.pub.readContract({ address: this.address, abi: mandateVaultAbi, functionName: 'paymentStatus', args: [digest] });
    return STATUS[Number(s)] ?? 'None';
  }

  async spendableNow(agent: Address, token: Address) {
    const [amount, windowEnd] = await this.pub.readContract({ address: this.address, abi: mandateVaultAbi, functionName: 'spendableNow', args: [agent, token] });
    return { amount, windowEnd };
  }

  getBudget(agent: Address, token: Address) {
    return this.pub.readContract({ address: this.address, abi: mandateVaultAbi, functionName: 'getBudget', args: [agent, token] });
  }
  isPayeeAllowed(agent: Address, payee: Address) {
    return this.pub.readContract({ address: this.address, abi: mandateVaultAbi, functionName: 'isPayeeAllowed', args: [agent, payee] });
  }
}
