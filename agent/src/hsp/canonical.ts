import { createHash } from 'node:crypto';

/** Recursively sorts object keys (RFC 8785 style, as the HashKey Merchant docs describe it). Arrays keep order. */
export function sortKeys(val: unknown): unknown {
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(sortKeys);
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(val as object).sort()) out[k] = sortKeys((val as Record<string, unknown>)[k]);
  return out;
}

/** Compact JSON with sorted keys. */
export const canonicalJson = (val: unknown): string => JSON.stringify(sortKeys(val));

export const sha256Hex = (s: string | Uint8Array): string => createHash('sha256').update(s).digest('hex');

/** `cart_hash`: SHA-256 (hex) of the canonical JSON of `cart_mandate.contents`. */
export const cartHash = (contents: unknown): string => sha256Hex(canonicalJson(contents));
