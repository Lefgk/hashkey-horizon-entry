import { getAddress, isAddress, isHex, type Address } from 'viem';
import type { ChainToken, PreparedPayment } from './types.js';

const FIELDS = [
  ['from', 'address'],
  ['to', 'address'],
  ['value', 'uint256'],
  ['validAfter', 'uint256'],
  ['validBefore', 'uint256'],
  ['nonce', 'bytes32'],
] as const;

export const TRANSFER_WITH_AUTHORIZATION = FIELDS.map(([name, type]) => ({ name, type }));

const same = (a: unknown, b: string) => typeof a === 'string' && isAddress(a, { strict: false }) && getAddress(a) === getAddress(b);
const uint = (v: unknown): bigint | undefined => {
  if (typeof v === 'bigint') return v >= 0n ? v : undefined;
  if (typeof v === 'number') return Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : undefined;
  if (typeof v === 'string' && /^\d+$/.test(v)) return BigInt(v);
  return undefined;
};

export interface GuardExpectation {
  chainId: number;
  token: ChainToken;
  payer: Address; // the MandateVault
  payTo: Address; // the seller address the agent was told to pay
  maxRaw: bigint; // the most the agent will pay for this order (price + fee allowance)
  now: Date;
  maxValiditySeconds?: number;
}

/**
 * Why HSP's EIP-712 reply must NOT be authorized/signed, or undefined when it is exactly the transfer we agreed to.
 * The gateway builds the typed data; nothing in it is trusted until this passes. It runs BEFORE the vault is asked
 * to authorize, so a tampered quote never even charges the budget. (The vault is the second, on-chain line.)
 */
export function checkTypedData(prep: PreparedPayment, x: GuardExpectation): string | undefined {
  const d = prep.eip712;
  if (!d || !d.domain || !d.message || !d.types) return 'eip712 is missing domain, types or message';
  if (d.primaryType !== 'TransferWithAuthorization') return `primaryType is ${d.primaryType}, not TransferWithAuthorization`;
  const t = d.types.TransferWithAuthorization;
  if (!Array.isArray(t) || t.length !== FIELDS.length || !t.every((f, i) => f.name === FIELDS[i]![0] && f.type === FIELDS[i]![1])) {
    return 'types.TransferWithAuthorization is not the EIP-3009 struct';
  }
  const extra = Object.keys(d.domain).filter((k) => !['name', 'version', 'chainId', 'verifyingContract'].includes(k));
  if (extra.length) return `domain has unexpected fields: ${extra.join(', ')}`;
  if (uint(d.domain.chainId) !== BigInt(x.chainId)) return `domain.chainId is ${String(d.domain.chainId)}, not ${x.chainId}`;
  if (!same(d.domain.verifyingContract, x.token.address)) return `domain.verifyingContract ${String(d.domain.verifyingContract)} is not ${x.token.symbol} ${x.token.address}`;
  if (d.domain.name !== x.token.name || d.domain.version !== x.token.version) return `domain "${String(d.domain.name)}" v${String(d.domain.version)} is not "${x.token.name}" v${x.token.version}`;
  if (!same(d.message.from, x.payer)) return `message.from ${String(d.message.from)} is not the vault ${x.payer}`;
  if (!same(d.message.to, x.payTo)) return `message.to ${String(d.message.to)} is not the agreed pay_to ${x.payTo}`;
  const total = uint(prep.token_total_raw);
  if (total === undefined || total === 0n) return `token_total_raw "${prep.token_total_raw}" is not a positive integer`;
  if (uint(d.message.value) !== total) return `message.value ${String(d.message.value)} differs from token_total_raw ${prep.token_total_raw}`;
  if (total > x.maxRaw) return `amount ${total} is over this order's ceiling ${x.maxRaw}`;
  if (uint(d.message.validAfter) === undefined) return 'validAfter is not an integer';
  const before = uint(d.message.validBefore);
  const now = BigInt(Math.floor(x.now.getTime() / 1000));
  const maxV = BigInt(x.maxValiditySeconds ?? 3600);
  if (before === undefined || before <= now) return 'validBefore has already passed';
  if (before > now + maxV) return `validBefore is more than ${maxV}s away`;
  if (!isHex(d.message.nonce) || (d.message.nonce as string).length !== 66) return 'nonce is not a bytes32';
  return undefined;
}

/** viem signTypedData input, built only from fields checkTypedData has passed. */
export function toSignable(d: PreparedPayment['eip712']) {
  return {
    domain: { name: String(d.domain.name), version: String(d.domain.version), chainId: Number(uint(d.domain.chainId)), verifyingContract: getAddress(String(d.domain.verifyingContract)) },
    types: { TransferWithAuthorization: TRANSFER_WITH_AUTHORIZATION },
    primaryType: 'TransferWithAuthorization' as const,
    message: {
      from: getAddress(String(d.message.from)),
      to: getAddress(String(d.message.to)),
      value: uint(d.message.value)!,
      validAfter: uint(d.message.validAfter)!,
      validBefore: uint(d.message.validBefore)!,
      nonce: d.message.nonce as `0x${string}`,
    },
  };
}
