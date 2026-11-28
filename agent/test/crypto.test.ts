import { generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { canonicalJson, cartHash, sha256Hex } from '../src/hsp/canonical.js';
import { hmacHeaders, signMerchantAuthorization, verifyWebhook } from '../src/hsp/merchantAuth.js';
import { createHmac } from 'node:crypto';

describe('canonical JSON (HashKey Merchant docs example)', () => {
  it('matches the documented canonical string', () => {
    const input = { merchant_name: 'My Store', id: 'cart-123', cart_expiry: '2024-03-01T12:00:00Z' };
    expect(canonicalJson(input)).toBe('{"cart_expiry":"2024-03-01T12:00:00Z","id":"cart-123","merchant_name":"My Store"}');
    expect(cartHash(input)).toBe(sha256Hex('{"cart_expiry":"2024-03-01T12:00:00Z","id":"cart-123","merchant_name":"My Store"}'));
  });
  it('sorts nested keys, keeps array order', () => {
    expect(canonicalJson({ b: [{ z: 1, a: 2 }, 3], a: null })).toBe('{"a":null,"b":[{"a":2,"z":1},3]}');
  });
});

describe('HMAC request signing', () => {
  it('signs METHOD\\nPATH\\nQUERY\\nbodyHash\\nts\\nnonce', () => {
    const h = hmacHeaders({ method: 'GET', path: '/api/v1/merchant/payments', query: 'cart_mandate_id=ORDER-123', appKey: 'ak_test', appSecret: 'secret', timestamp: 1709123456, nonce: 'a3f1b2c4d5e6' });
    const expected = createHmac('sha256', 'secret').update('GET\n/api/v1/merchant/payments\ncart_mandate_id=ORDER-123\n\n1709123456\na3f1b2c4d5e6').digest('hex');
    expect(h['X-Signature']).toBe(expected);
    expect(h['X-App-Key']).toBe('ak_test');
  });
  it('hashes the canonical body for POST', () => {
    const body = { b: 1, a: 2 };
    const h = hmacHeaders({ method: 'POST', path: '/api/v1/merchant/orders', body, appKey: 'k', appSecret: 's', timestamp: 1, nonce: 'n' });
    const expected = createHmac('sha256', 's').update(`POST\n/api/v1/merchant/orders\n\n${sha256Hex('{"a":2,"b":1}')}\n1\nn`).digest('hex');
    expect(h['X-Signature']).toBe(expected);
  });
});

describe('ES256K merchant_authorization JWT', () => {
  it('produces a verifiable raw r||s secp256k1 signature with the cart_hash claim', () => {
    // throwaway key generated inside the test, never written anywhere
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'secp256k1' });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const contents = { id: 'ORDER-1', merchant_name: 'Seller' };
    const jwt = signMerchantAuthorization({ merchantName: 'Seller', contents, privateKeyPem: pem, now: 1_800_000_000, jti: 'JWT-test' });
    const [h, c, s] = jwt.split('.') as [string, string, string];
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ alg: 'ES256K', typ: 'JWT' });
    const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
    expect(claims).toMatchObject({ iss: 'Seller', sub: 'Seller', aud: 'HashkeyMerchant', iat: 1_800_000_000, exp: 1_800_003_600, cart_hash: cartHash(contents) });
    expect(Buffer.from(s, 'base64url')).toHaveLength(64);
    expect(verify('sha256', Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'))).toBe(true);
  });
});

describe('webhook verification', () => {
  const body = '{"event_type":"payment","status":"payment-finalized"}';
  const sign = (t: number, secret: string) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
  it('accepts a fresh valid signature', () => expect(verifyWebhook(sign(1000, 'sec'), body, 'sec', 1100)).toBe(true));
  it('rejects wrong secret, tampered body, stale timestamp', () => {
    expect(verifyWebhook(sign(1000, 'sec'), body, 'other', 1100)).toBe(false);
    expect(verifyWebhook(sign(1000, 'sec'), body + ' ', 'sec', 1100)).toBe(false);
    expect(verifyWebhook(sign(1000, 'sec'), body, 'sec', 1400)).toBe(false);
    expect(verifyWebhook('garbage', body, 'sec', 1100)).toBe(false);
  });
});
