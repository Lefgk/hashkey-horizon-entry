import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootLocal, type LocalEnv } from '../src/localChain.js';
import { Lab } from '../src/scenarios.js';

let env: LocalEnv;
let lab: Lab;
beforeAll(async () => {
  env = await bootLocal({ port: 8611 });
  lab = new Lab(env);
}, 60_000);
afterAll(() => env?.stop());

const has = (r: { steps: { step: string; status: string; detail: string }[] }, step: string, status: string, re?: RegExp) =>
  r.steps.some((s) => s.step === step && s.status === status && (!re || re.test(s.detail)));

describe('agent + MandateVault + mock HSP on a local chain', () => {
  it('within_policy: pays $12 with the vault as payer', async () => {
    const r = await lab.run('within_policy');
    expect(r.outcome).toBe('paid');
    expect(r.after.sellerBalance).toBe('12.00');
    expect(r.after.vaultBalance).toBe('488.00');
    expect(r.after.spentInWindow).toBe('12.00');
  });

  it('over_cap: refused on-chain, nothing moves', async () => {
    const before = await lab.snapshot();
    const r = await lab.run('over_cap');
    expect(r.outcome).toBe('blocked');
    expect(has(r, 'Vault policy check', 'blocked', /per-payment cap of 50/)).toBe(true);
    expect(r.after.vaultBalance).toBe(before.vaultBalance);
  });

  it('unknown_payee: refused on-chain', async () => {
    const r = await lab.run('unknown_payee');
    expect(has(r, 'Vault policy check', 'blocked', /allowlist/)).toBe(true);
    expect(r.after.strangerBalance).toBe('0.00');
  });

  it('tampered_quote: caught by the agent guard before the vault', async () => {
    const before = await lab.snapshot();
    const r = await lab.run('tampered_quote');
    expect(has(r, 'Check HSP quote', 'blocked', /agreed pay_to/)).toBe(true);
    expect(r.steps.some((s) => s.step === 'Vault policy check')).toBe(false);
    expect(r.after.spentInWindow).toBe(before.spentInWindow);
  });

  it('rogue_agent: the token itself refuses an unauthorized signature', async () => {
    const before = await lab.snapshot();
    const r = await lab.run('rogue_agent');
    expect(has(r, 'HSP settlement', 'blocked', /invalid signature/)).toBe(true);
    expect(r.after.vaultBalance).toBe(before.vaultBalance);
    expect(r.after.sellerBalance).toBe(before.sellerBalance);
  });

  it('gateway_failure: authorization is cancelled and the budget comes back', async () => {
    await lab.resetBudget();
    const r = await lab.run('gateway_failure');
    expect(has(r, 'Cancel + refund budget', 'ok', /30 USDC of budget restored/)).toBe(true);
    expect(r.after.spentInWindow).toBe('0.00');
    expect(r.after.vaultBalance).toBe(r.before.vaultBalance);
  });

  it('period_cap: third $45 payment is blocked', async () => {
    await lab.resetBudget();
    const r = await lab.run('period_cap');
    expect(r.steps.filter((s) => s.step === 'HSP settlement' && s.status === 'ok')).toHaveLength(2);
    expect(has(r, 'Vault policy check', 'blocked', /period total to 135 USDC/)).toBe(true);
  });

  it('owner_panic: a revoke mid-flight kills the payment at the token', async () => {
    await lab.resetBudget();
    const before = await lab.snapshot();
    const r = await lab.run('owner_panic');
    expect(has(r, 'HSP settlement', 'fail', /invalid signature/)).toBe(true);
    expect(r.after.vaultBalance).toBe(before.vaultBalance);
  });
});
