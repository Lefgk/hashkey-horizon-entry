import type { Address, Hex } from 'viem';

/** Cart Mandate contents, as in the HashKey Merchant docs (x402 v2 method data, USD totals). */
export interface CartContents {
  id: string;
  user_cart_confirmation_required: boolean;
  payment_request: {
    method_data: Array<{
      supported_methods: 'https://www.x402.org/';
      data: { x402Version: 2; network: string; chain_id: number; contract_address: string; pay_to: string; coin: string };
    }>;
    details: {
      id: string;
      display_items?: Array<{ label: string; amount: { currency: 'USD'; value: string } }>;
      total: { label: string; amount: { currency: 'USD'; value: string } };
    };
  };
  cart_expiry: string; // RFC 3339
  merchant_name: string;
}

export interface ChainToken {
  chain_id: number;
  symbol: string;
  name: string;
  address: string;
  decimals: number;
  version: string;
  payment_protocol: string;
}
export interface ChainConfig {
  networks: Array<{ chain_id: number; name: string; display_name: string; is_testnet: boolean }> | null;
  tokens: ChainToken[] | null;
}
export interface CreatedOrder {
  merchant_name: string;
  payment_request_id: string;
  flow_id: string;
  payment_url: string;
}
export interface OrderInfo {
  payment_request_id: string;
  cart_mandate_id: string;
  merchant_name: string;
  method_data: Array<Record<string, unknown>> | null;
  status: string;
}
export interface TypedData {
  domain: Record<string, unknown>;
  types: Record<string, Array<{ name: string; type: string }>>;
  primaryType: string;
  message: Record<string, unknown>;
}
export interface PreparedPayment {
  eip712: TypedData;
  cart_hash: string;
  token_total_raw: string;
  quote_expires_at: string;
  pay_to: string;
  payer: string;
  payment_request_id: string;
  payment_payload: Record<string, unknown>;
  payment_mandate_contents: Record<string, unknown>;
}
export interface FinalizedPayment {
  payment_mandate_json: string;
  payment_hash: string;
  cart_hash: string;
}
export interface PaymentQuery {
  merchant_name: string;
  payment_request_id: string;
  flow_id: string;
  status: string; // payment-required | ... | payment-included | payment-safe | payment-finalized | payment-failed
  attribution_verified: boolean;
  payment: { payer_address?: string; to_pay_address?: string; tx_signature?: string; status_reason?: string; amount?: string; [k: string]: unknown };
}

export const HSP_STOP_STATES = ['payment-safe', 'payment-finalized', 'payment-failed'] as const;
export const HSP_OK_STATES = ['payment-safe', 'payment-finalized'] as const;

/** One MCP tool call: name + args in, structured result out. The live client and the local mock both implement it. */
export type HspToolCall = (name: string, args: Record<string, unknown>) => Promise<unknown>;

/**
 * Typed wrappers over the eight tools of HSP Agentic Payment (MCP). Tool and argument names follow the HSP
 * integration guide as far as it is public; they are UNVERIFIED against the live QA server until an allowlisted
 * machine runs `npm run hsp:probe` (see docs/HSP-NOTES.md).
 */
export class HspClient {
  constructor(private readonly call: HspToolCall) {}
  getChainConfig = () => this.call('get_chain_config', {}) as Promise<ChainConfig>;
  createOrder = (a: { merchant_name: string; pay_to: string; cart_mandate: { contents: CartContents } }) =>
    this.call('create_order', a) as Promise<CreatedOrder>;
  getOrder = (flowId: string) => this.call('get_order', { flow_id: flowId }) as Promise<OrderInfo>;
  preparePayment = (flowId: string, payer: Address) =>
    this.call('prepare_payment', { flow_id: flowId, payer, protocol: 'eip3009' }) as Promise<PreparedPayment>;
  finalizePayment = (signature: Hex, prep: PreparedPayment) =>
    this.call('finalize_payment', {
      signature,
      payment_payload: prep.payment_payload,
      payment_mandate_contents: prep.payment_mandate_contents,
      cart_hash: prep.cart_hash,
    }) as Promise<FinalizedPayment>;
  submitPayment = (paymentMandateJson: string) => this.call('submit_payment', { payment_mandate_json: paymentMandateJson });
  queryPayment = (flowId: string, expectedMerchantName: string) =>
    this.call('query_payment', { flow_id: flowId, expected_merchant_name: expectedMerchantName }) as Promise<PaymentQuery>;
}
