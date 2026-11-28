import { randomBytes } from 'node:crypto';
import { getAddress, parseAbi, type Address, type Hex, type PublicClient, type WalletClient, type Transport, type Chain, type Account } from 'viem';
import type { CartContents, ChainConfig, FinalizedPayment, HspToolCall, OrderInfo, PaymentQuery, PreparedPayment, CreatedOrder } from '../hsp/types.js';
import { TRANSFER_WITH_AUTHORIZATION } from '../hsp/guard.js';

const tokenAbi = parseAbi([
  'function transferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce,bytes signature)',
]);

export interface MockHspConfig {
  chainId: number;
  token: { address: Address; name: string; version: string; symbol: string; decimals: number };
  pub: PublicClient;
  relayer: WalletClient<Transport, Chain, Account>; // plays the HSP gateway's broadcaster
  quoteSeconds?: number; // how long a prepared quote is valid (default 600)
  /** Extra raw token units the gateway adds on top of the order total (the payer-pays-gas case). */
  networkFeeRaw?: bigint;
  /** Test hook: tamper with the prepared typed data, to prove the agent's guard refuses it. */
  tamper?: (p: PreparedPayment) => PreparedPayment;
  /** Test hook: make the gateway reject the next submit with this reason (e.g. downstream outage). */
  failNextSubmit?: string;
}

interface Order {
  flowId: string;
  paymentRequestId: string;
  contents: CartContents;
  payTo: Address;
  totalRaw: bigint;
  status: string;
  statusReason?: string;
  txHash?: Hex;
  payer?: Address;
}

const usdToRaw = (v: string, decimals: number): bigint => {
  const [i, f = ''] = v.split('.');
  return BigInt(i! + f.padEnd(decimals, '0').slice(0, decimals));
};

/**
 * A faithful LOCAL stand-in for HSP Agentic Payment (MCP). It implements the same eight tools and the same state
 * names, builds the EIP-712 data for the real token domain, and "broadcasts" with a relayer account on a local chain.
 * Like the real gateway it knows nothing about the vault's policy: the token decides, via EIP-1271.
 */
export class MockHsp {
  private orders = new Map<string, Order>();
  constructor(readonly c: MockHspConfig) {}

  readonly call: HspToolCall = async (name, args) => {
    switch (name) {
      case 'get_chain_config': return this.chainConfig();
      case 'create_order': return this.createOrder(args as never);
      case 'get_order': return this.getOrder(String(args.flow_id));
      case 'prepare_payment': return this.preparePayment(String(args.flow_id), args.payer as Address);
      case 'finalize_payment': return this.finalize(args as never);
      case 'submit_payment': return this.submit(String(args.payment_mandate_json));
      case 'query_payment': return this.query(String(args.flow_id), String(args.expected_merchant_name));
      default: throw new Error(`unknown tool ${name}`);
    }
  };

  private chainConfig(): ChainConfig {
    const t = this.c.token;
    return {
      networks: [{ chain_id: this.c.chainId, name: 'local', display_name: 'Local HSK-like chain', is_testnet: true }],
      tokens: [{ chain_id: this.c.chainId, symbol: t.symbol, name: t.name, address: t.address, decimals: t.decimals, version: t.version, payment_protocol: 'eip3009' }],
    };
  }

  private createOrder(a: { merchant_name: string; pay_to: string; cart_mandate: { contents: CartContents } }): CreatedOrder {
    const contents = a.cart_mandate.contents;
    const total = contents.payment_request.details.total.amount.value;
    const flowId = `flow-${randomBytes(6).toString('hex')}`;
    this.orders.set(flowId, {
      flowId, paymentRequestId: contents.payment_request.details.id, contents, payTo: getAddress(a.pay_to),
      totalRaw: usdToRaw(total, this.c.token.decimals) + (this.c.networkFeeRaw ?? 0n), status: 'payment-required',
    });
    return { merchant_name: a.merchant_name, payment_request_id: contents.payment_request.details.id, flow_id: flowId, payment_url: `https://pay.local/flow/${flowId}` };
  }

  private order(flowId: string): Order {
    const o = this.orders.get(flowId);
    if (!o) throw new Error('flow not found');
    return o;
  }

  private getOrder(flowId: string): OrderInfo {
    const o = this.order(flowId);
    return { payment_request_id: o.paymentRequestId, cart_mandate_id: o.contents.id, merchant_name: o.contents.merchant_name, method_data: o.contents.payment_request.method_data as never, status: o.status };
  }

  private preparePayment(flowId: string, payer: Address): PreparedPayment {
    const o = this.order(flowId);
    o.payer = getAddress(payer);
    const now = Math.floor(Date.now() / 1000);
    const t = this.c.token;
    const message = {
      from: o.payer, to: o.payTo, value: o.totalRaw.toString(), validAfter: '0',
      validBefore: String(now + (this.c.quoteSeconds ?? 600)), nonce: `0x${randomBytes(32).toString('hex')}`,
    };
    const prep: PreparedPayment = {
      eip712: {
        domain: { name: t.name, version: t.version, chainId: this.c.chainId, verifyingContract: t.address },
        types: { TransferWithAuthorization: TRANSFER_WITH_AUTHORIZATION },
        primaryType: 'TransferWithAuthorization', message,
      },
      cart_hash: `0x${randomBytes(32).toString('hex')}`, token_total_raw: o.totalRaw.toString(),
      quote_expires_at: new Date((now + (this.c.quoteSeconds ?? 600)) * 1000).toISOString(), pay_to: o.payTo, payer: o.payer,
      payment_request_id: o.paymentRequestId, payment_payload: { message }, payment_mandate_contents: { flow_id: flowId },
    };
    return this.c.tamper ? this.c.tamper(prep) : prep;
  }

  private finalize(a: { signature: Hex; payment_payload: { message: Record<string, string> }; payment_mandate_contents: { flow_id: string }; cart_hash: string }): FinalizedPayment {
    return {
      payment_mandate_json: JSON.stringify({ flow_id: a.payment_mandate_contents.flow_id, message: a.payment_payload.message, signature: a.signature }),
      payment_hash: `0x${randomBytes(32).toString('hex')}`, cart_hash: a.cart_hash,
    };
  }

  /** The gateway verifies and broadcasts. A token revert (signature refused by the vault) marks the payment failed. */
  private async submit(json: string) {
    const m = JSON.parse(json) as { flow_id: string; message: Record<string, string> & { value: string; validAfter: string; validBefore: string }; signature: Hex };
    const o = this.order(m.flow_id);
    o.status = 'payment-processing';
    if (this.c.failNextSubmit) {
      o.status = 'payment-failed';
      o.statusReason = this.c.failNextSubmit;
      this.c.failNextSubmit = undefined;
      return { data: { flow_id: m.flow_id, accepted: true } };
    }
    const args = [m.message.from, m.message.to, BigInt(m.message.value), BigInt(m.message.validAfter), BigInt(m.message.validBefore), m.message.nonce, m.signature] as const;
    try {
      const { request } = await this.c.pub.simulateContract({ address: this.c.token.address, abi: tokenAbi, functionName: 'transferWithAuthorization', args: args as never, account: this.c.relayer.account });
      const hash = await this.c.relayer.writeContract(request);
      const rcpt = await this.c.pub.waitForTransactionReceipt({ hash });
      o.txHash = hash;
      o.status = rcpt.status === 'success' ? 'payment-finalized' : 'payment-failed';
      if (rcpt.status !== 'success') o.statusReason = 'transaction reverted';
    } catch (e) {
      o.status = 'payment-failed';
      const msg = e instanceof Error ? e.message : String(e);
      o.statusReason = /invalid signature/.test(msg) ? 'Token rejected the authorization: invalid signature (EIP-1271 check failed)' : `Token rejected the transfer: ${msg.split('\n')[0]}`;
    }
    return { data: { flow_id: m.flow_id, accepted: true } };
  }

  private query(flowId: string, expectedMerchant: string): PaymentQuery {
    const o = this.order(flowId);
    return {
      merchant_name: o.contents.merchant_name, payment_request_id: o.paymentRequestId, flow_id: flowId, status: o.status,
      attribution_verified: o.contents.merchant_name === expectedMerchant,
      payment: { payer_address: o.payer, to_pay_address: o.payTo, tx_signature: o.txHash, status_reason: o.statusReason, amount: o.totalRaw.toString() },
    };
  }
}

/** Builds a Cart Mandate `contents` object in the shape HashKey Merchant documents. */
export function buildCart(a: { id: string; paymentRequestId: string; merchantName: string; payTo: Address; chainId: number; network: string; tokenAddress: Address; coin: string; usd: string; label?: string; expiresInMinutes?: number }): CartContents {
  return {
    id: a.id,
    user_cart_confirmation_required: true,
    payment_request: {
      method_data: [{ supported_methods: 'https://www.x402.org/', data: { x402Version: 2, network: a.network, chain_id: a.chainId, contract_address: a.tokenAddress, pay_to: a.payTo, coin: a.coin } }],
      details: {
        id: a.paymentRequestId,
        display_items: [{ label: a.label ?? 'Agent service', amount: { currency: 'USD', value: a.usd } }],
        total: { label: 'Total', amount: { currency: 'USD', value: a.usd } },
      },
    },
    cart_expiry: new Date(Date.now() + (a.expiresInMinutes ?? 120) * 60_000).toISOString(),
    merchant_name: a.merchantName,
  };
}
