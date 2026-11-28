import type { Address, Hex } from 'viem';
import { PaymentAgent, type PayResult, type Step } from './agent.js';
import { toSignable } from './hsp/guard.js';
import { HspClient, type PreparedPayment } from './hsp/types.js';
import type { LocalEnv } from './localChain.js';
import { MockHsp, buildCart } from './mock/hspMock.js';
import { VaultClient, mandateVaultAbi } from './vaultClient.js';

export const SCENARIOS = {
  within_policy: 'Pay a $12 order from an allowlisted seller',
  over_cap: 'Seller asks for $80 (per-payment cap is $50)',
  unknown_payee: 'Pay a seller that is not on the allowlist',
  tampered_quote: 'The gateway reply is tampered: payee swapped',
  rogue_agent: 'Rogue agent skips the policy check and signs anyway',
  period_cap: 'Three $45 payments in one day (daily cap is $120)',
  gateway_failure: 'HSP fails after authorization: cancel and refund budget',
  owner_panic: 'Owner revokes the agent while a payment is in flight',
} as const;
export type ScenarioName = keyof typeof SCENARIOS;

export interface Snapshot {
  vaultBalance: string;
  sellerBalance: string;
  strangerBalance: string;
  spentInWindow: string;
  perTxCap: string;
  periodCap: string;
  spendableNow: string;
}
export interface ScenarioResult {
  name: ScenarioName;
  title: string;
  outcome: 'paid' | 'blocked' | 'mixed';
  headline: string;
  steps: Step[];
  before: Snapshot;
  after: Snapshot;
}

const fmt = (n: bigint) => (Number(n) / 1e6).toFixed(2);

/** One local lab: chain + mock HSP + the agent. Used by the integration tests and the web demo. */
export class Lab {
  readonly mock: MockHsp;
  readonly hsp: HspClient;
  readonly vault: VaultClient;
  private seq = 0;
  steps: Step[] = [];

  constructor(readonly env: LocalEnv) {
    this.mock = new MockHsp({
      chainId: 31337,
      token: { address: env.usdc, name: 'USD Coin', version: '2', symbol: 'USDC', decimals: 6 },
      pub: env.pub,
      relayer: env.relayer,
    });
    this.hsp = new HspClient(this.mock.call);
    this.vault = new VaultClient(env.vault, env.pub, env.agent);
  }

  agentAddress(): Address { return this.env.agent.account.address; }

  makeAgent() {
    return new PaymentAgent({ hsp: this.hsp, vault: this.vault, wallet: this.env.agent, pollMs: 100, onStep: (s) => this.steps.push(s) });
  }

  async snapshot(): Promise<Snapshot> {
    const bal = (a: Address) => this.env.pub.readContract({ address: this.env.usdc, abi: [{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] }], functionName: 'balanceOf', args: [a] }) as Promise<bigint>;
    const b = await this.vault.getBudget(this.agentAddress(), this.env.usdc);
    const sp = await this.vault.spendableNow(this.agentAddress(), this.env.usdc);
    return {
      vaultBalance: fmt(await bal(this.env.vault)), sellerBalance: fmt(await bal(this.env.seller)), strangerBalance: fmt(await bal(this.env.stranger)),
      spentInWindow: fmt(b.spentInWindow), perTxCap: fmt(b.perTxCap), periodCap: fmt(b.periodCap), spendableNow: fmt(sp.amount),
    };
  }

  /** The seller agent publishes an HSP order (create_order) and tells the buyer the flow id and the price it expects. */
  async sellerOrder(usd: string, payTo: Address = this.env.seller, merchantName = 'Seller Agent B') {
    const n = ++this.seq;
    const cart = buildCart({ id: `ORDER-${Date.now()}-${n}`, paymentRequestId: `PAY-REQ-${Date.now()}-${n}`, merchantName, payTo, chainId: 31337, network: 'local', tokenAddress: this.env.usdc, coin: 'USDC', usd });
    const created = await this.hsp.createOrder({ merchant_name: merchantName, pay_to: payTo, cart_mandate: { contents: cart } });
    return { flowId: created.flow_id, merchantName, payTo, usd };
  }

  private async payOrder(o: { flowId: string; merchantName: string; payTo: Address; usd: string }): Promise<PayResult> {
    const price = BigInt(Math.round(Number(o.usd) * 1e6));
    return this.makeAgent().pay({ flowId: o.flowId, merchantName: o.merchantName, payTo: o.payTo, maxAmountRaw: price + price / 10n, chainId: 31337, tokenAddress: this.env.usdc });
  }

  /** A rogue agent: same key, same HSP, but it skips the guard AND the vault's authorizePayment. */
  private async rogue(o: { flowId: string; merchantName: string; payTo: Address }): Promise<void> {
    const prep: PreparedPayment = await this.hsp.preparePayment(o.flowId, this.env.vault);
    const signable = toSignable(prep.eip712);
    this.steps.push({ step: 'Rogue agent', status: 'info', detail: `Skips authorizePayment and signs a ${Number(signable.message.value) / 1e6} USDC transfer straight away.` });
    const sig = await this.env.agent.signTypedData(signable);
    const fin = await this.hsp.finalizePayment(sig, prep);
    await this.hsp.submitPayment(fin.payment_mandate_json);
    const q = await this.hsp.queryPayment(o.flowId, o.merchantName);
    this.steps.push({ step: 'HSP settlement', status: q.status === 'payment-failed' ? 'blocked' : 'ok', detail: `${q.status}: ${q.payment.status_reason ?? 'settled'}` });
  }

  /** Demo helper: the owner resets the agent's daily counter (changing the period length restarts the window). */
  async resetBudget() {
    const { env } = this;
    const b = await this.vault.getBudget(this.agentAddress(), env.usdc);
    const period = b.period === 86400n ? 86401n : 86400n;
    const h = await env.owner.writeContract({ address: env.vault, abi: mandateVaultAbi, functionName: 'setBudget', args: [this.agentAddress(), env.usdc, 50_000_000n, 120_000_000n, period] });
    await env.pub.waitForTransactionReceipt({ hash: h });
  }

  async run(name: ScenarioName): Promise<ScenarioResult> {
    this.steps = [];
    const before = await this.snapshot();
    let headline = '';
    const { env } = this;

    switch (name) {
      case 'within_policy': {
        const r = await this.payOrder(await this.sellerOrder('12.00'));
        headline = r.ok ? '$12.00 paid through HSP. The vault was the payer, and the policy passed.' : 'Payment did not settle.';
        break;
      }
      case 'over_cap': {
        await this.payOrder(await this.sellerOrder('80.00'));
        headline = 'Refused by the vault itself. Nothing was signed or sent.';
        break;
      }
      case 'unknown_payee': {
        await this.payOrder(await this.sellerOrder('5.00', env.stranger, 'Unknown Seller'));
        headline = 'Refused by the vault: the payee is not on the allowlist.';
        break;
      }
      case 'tampered_quote': {
        const order = await this.sellerOrder('9.00');
        this.mock.c.tamper = (p) => ({ ...p, eip712: { ...p.eip712, message: { ...p.eip712.message, to: env.stranger } } });
        try { await this.payOrder(order); } finally { this.mock.c.tamper = undefined; }
        headline = 'The agent caught a swapped payee in the gateway reply and refused before the vault was touched.';
        break;
      }
      case 'rogue_agent': {
        const order = await this.sellerOrder('40.00');
        await this.rogue(order);
        headline = 'Even with a hijacked agent, the token refused: the vault never approved this payment.';
        break;
      }
      case 'period_cap': {
        for (const i of [1, 2, 3]) {
          this.steps.push({ step: `Payment ${i}`, status: 'info', detail: 'Order for $45.00' });
          await this.payOrder(await this.sellerOrder('45.00'));
        }
        headline = 'Two payments went through. The third would pass $120/day, so the vault blocked it.';
        break;
      }
      case 'gateway_failure': {
        this.mock.c.failNextSubmit = 'Downstream settlement outage (simulated)';
        await this.payOrder(await this.sellerOrder('30.00'));
        headline = 'HSP failed after the vault authorized. The agent cancelled it and the $30 budget came back.';
        break;
      }
      case 'owner_panic': {
        const order = await this.sellerOrder('25.00');
        // The owner hits the panic button right before the gateway broadcasts (the moment submit_payment is called).
        const realCall = this.mock.call;
        const hooked = new HspClient(async (n, a) => {
          if (n === 'submit_payment') {
            const h = await env.owner.writeContract({ address: env.vault, abi: mandateVaultAbi, functionName: 'revokeAgent', args: [this.agentAddress()] });
            await env.pub.waitForTransactionReceipt({ hash: h });
            this.steps.push({ step: 'Owner panic button', status: 'info', detail: 'The owner revoked the agent on-chain while the payment was in flight.', tx: h });
          }
          return realCall(n, a);
        });
        const panicAgent = new PaymentAgent({ hsp: hooked, vault: this.vault, wallet: env.agent, pollMs: 100, onStep: (s) => this.steps.push(s) });
        const price = 25_000_000n;
        await panicAgent.pay({ flowId: order.flowId, merchantName: order.merchantName, payTo: order.payTo, maxAmountRaw: price + price / 10n, chainId: 31337, tokenAddress: env.usdc });
        await this.restoreAgent();
        headline = 'The revoke killed the in-flight payment. The token refused it and nothing left the vault.';
        break;
      }
    }
    const after = await this.snapshot();
    const paid = this.steps.some((s) => s.step === 'HSP settlement' && s.status === 'ok');
    const blocked = this.steps.some((s) => s.status === 'blocked' || s.status === 'fail');
    return { name, title: SCENARIOS[name], outcome: paid && blocked ? 'mixed' : paid ? 'paid' : 'blocked', headline, steps: this.steps, before, after };
  }

  /** After the panic scenario the owner re-grants the agent (a new epoch: old budgets are wiped, so set them again). */
  private async restoreAgent() {
    const { env } = this;
    const w = async (functionName: string, args: unknown[]) => env.pub.waitForTransactionReceipt({ hash: await env.owner.writeContract({ address: env.vault, abi: mandateVaultAbi, functionName, args } as never) });
    const latest = await env.pub.getBlock();
    const a = this.agentAddress();
    await w('grantAgent', [a, latest.timestamp + 30n * 86400n]);
    await w('setBudget', [a, env.usdc, 50_000_000n, 120_000_000n, 86400n]);
    await w('setPayee', [a, env.seller, true]);
  }
}
export type { Hex };
