import { createHmac, createPrivateKey, randomBytes, sign as cryptoSign } from 'node:crypto';
import { canonicalJson, cartHash, sha256Hex } from './canonical.js';

/**
 * HashKey Merchant REST rail (docs: hashkey-merchant.github.io). Used by a SELLER agent that has merchant
 * credentials (app_key / app_secret + an ES256K merchant key). The buyer side does not need any of this.
 * Secrets are always passed in from the environment by the caller; this module never reads files or env itself.
 */

export interface HmacInput {
  method: 'GET' | 'POST';
  path: string; // e.g. /api/v1/merchant/orders
  query?: string; // without '?'
  body?: unknown; // JSON body, if any
  appKey: string;
  appSecret: string;
  timestamp?: number; // unix seconds (injectable for tests)
  nonce?: string;
}

/** message = METHOD \n PATH \n QUERY \n bodyHash \n timestamp \n nonce ; signature = hex(HMAC-SHA256(secret, message)) */
export function hmacHeaders(i: HmacInput): Record<string, string> {
  const timestamp = i.timestamp ?? Math.floor(Date.now() / 1000);
  const nonce = i.nonce ?? randomBytes(16).toString('hex');
  const bodyHash = i.body === undefined ? '' : sha256Hex(canonicalJson(i.body));
  const message = [i.method, i.path, i.query ?? '', bodyHash, String(timestamp), nonce].join('\n');
  const signature = createHmac('sha256', i.appSecret).update(message).digest('hex');
  return { 'X-App-Key': i.appKey, 'X-Timestamp': String(timestamp), 'X-Nonce': nonce, 'X-Signature': signature };
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export interface JwtInput {
  merchantName: string;
  contents: unknown; // cart_mandate.contents
  privateKeyPem: string; // secp256k1, PKCS8 or SEC1
  now?: number; // unix seconds
  ttlSeconds?: number;
  jti?: string;
}

/** ES256K compact JWT for `cart_mandate.merchant_authorization` (aud = HashkeyMerchant, cart_hash claim). */
export function signMerchantAuthorization(i: JwtInput): string {
  const iat = i.now ?? Math.floor(Date.now() / 1000);
  const header = { alg: 'ES256K', typ: 'JWT' };
  const claims = {
    iss: i.merchantName,
    sub: i.merchantName,
    aud: 'HashkeyMerchant',
    iat,
    exp: iat + (i.ttlSeconds ?? 3600),
    jti: i.jti ?? `JWT-${iat}-${randomBytes(6).toString('hex')}`,
    cart_hash: cartHash(i.contents),
  };
  const signingInput = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(claims))}`;
  const key = createPrivateKey(i.privateKeyPem);
  // ieee-p1363 = raw r||s (64 bytes), which is what JWS ES256K requires (not DER).
  const sig = cryptoSign('sha256', Buffer.from(signingInput), { key, dsaEncoding: 'ieee-p1363' });
  return `${signingInput}.${b64u(sig)}`;
}

/** Webhook check: header `t=<unix>,v1=<hex>`; message = t + "." + rawBody; HMAC-SHA256 with app_secret; ±300 s. */
export function verifyWebhook(signatureHeader: string, rawBody: string, appSecret: string, nowSec = Math.floor(Date.now() / 1000)): boolean {
  let t = NaN;
  let v1 = '';
  for (const part of signatureHeader.split(',')) {
    if (part.startsWith('t=')) t = Number(part.slice(2));
    else if (part.startsWith('v1=')) v1 = part.slice(3);
  }
  if (!Number.isFinite(t) || !v1 || Math.abs(nowSec - t) > 300) return false;
  const expected = createHmac('sha256', appSecret).update(`${t}.${rawBody}`).digest('hex');
  if (expected.length !== v1.length) return false;
  let diff = 0;
  for (let k = 0; k < expected.length; k++) diff |= expected.charCodeAt(k) ^ v1.charCodeAt(k);
  return diff === 0;
}
