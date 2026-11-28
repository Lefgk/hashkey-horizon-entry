import { describe, expect, it } from 'vitest';
import { checkTypedData, TRANSFER_WITH_AUTHORIZATION } from '../src/hsp/guard.js';
import type { PreparedPayment } from '../src/hsp/types.js';

const VAULT = '0x1111111111111111111111111111111111111111';
const SELLER = '0x2222222222222222222222222222222222222222';
const TOKEN = { chain_id: 133, symbol: 'USDC', name: 'USD Coin', address: '0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6', decimals: 6, version: '2', payment_protocol: 'eip3009' };
const now = new Date('2026-12-01T10:00:00Z');
const t = Math.floor(now.getTime() / 1000);

const good = (): PreparedPayment => ({
  eip712: {
    domain: { name: 'USD Coin', version: '2', chainId: 133, verifyingContract: TOKEN.address },
    types: { TransferWithAuthorization: TRANSFER_WITH_AUTHORIZATION },
    primaryType: 'TransferWithAuthorization',
    message: { from: VAULT, to: SELLER, value: '10000000', validAfter: '0', validBefore: String(t + 600), nonce: `0x${'ab'.repeat(32)}` },
  },
  cart_hash: '0x', token_total_raw: '10000000', quote_expires_at: '', pay_to: SELLER, payer: VAULT, payment_request_id: 'P1', payment_payload: {}, payment_mandate_contents: {},
});
const x = { chainId: 133, token: TOKEN, payer: VAULT as `0x${string}`, payTo: SELLER as `0x${string}`, maxRaw: 11_000_000n, now };

describe('typed-data guard', () => {
  it('accepts the exact agreed transfer', () => expect(checkTypedData(good(), x)).toBeUndefined());
  const bad: Array<[string, (p: PreparedPayment) => void, RegExp]> = [
    ['swapped payee', (p) => { p.eip712.message.to = '0x3333333333333333333333333333333333333333'; }, /agreed pay_to/],
    ['wrong payer', (p) => { p.eip712.message.from = '0x4444444444444444444444444444444444444444'; }, /not the vault/],
    ['wrong chain', (p) => { p.eip712.domain.chainId = 1; }, /chainId/],
    ['wrong token contract', (p) => { p.eip712.domain.verifyingContract = '0x5555555555555555555555555555555555555555'; }, /verifyingContract/],
    ['wrong domain name', (p) => { p.eip712.domain.name = 'Evil'; }, /domain/],
    ['extra domain field', (p) => { p.eip712.domain.salt = '0x00'; }, /unexpected fields/],
    ['other primary type', (p) => { p.eip712.primaryType = 'Permit'; }, /primaryType/],
    ['value differs from total', (p) => { p.eip712.message.value = '10000001'; }, /differs/],
    ['over the ceiling', (p) => { p.eip712.message.value = '12000000'; p.token_total_raw = '12000000'; }, /ceiling/],
    ['already expired', (p) => { p.eip712.message.validBefore = String(t - 1); }, /passed/],
    ['valid for too long', (p) => { p.eip712.message.validBefore = String(t + 7200); }, /away/],
    ['short nonce', (p) => { p.eip712.message.nonce = '0x1234'; }, /nonce/],
    ['reordered struct', (p) => { p.eip712.types.TransferWithAuthorization = [...TRANSFER_WITH_AUTHORIZATION].reverse(); }, /EIP-3009 struct/],
  ];
  for (const [name, mutate, re] of bad) {
    it(`refuses: ${name}`, () => {
      const p = good();
      mutate(p);
      expect(checkTypedData(p, x)).toMatch(re);
    });
  }
});
