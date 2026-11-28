import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { HspToolCall } from './types.js';

/** HSP QA MCP endpoint (HashKey testnet 133 + Base Sepolia). IP-allowlisted: answers 403 from machines HSP has not enabled. */
export const HSP_MCP_QA_URL = 'https://mcp-qa.hashkeymerchant.com/';
export const HSP_MCP_TOOLS = ['get_chain_config', 'create_order', 'get_order', 'prepare_payment', 'finalize_payment', 'submit_payment', 'query_payment'] as const;

export interface LiveSession {
  call: HspToolCall;
  tools: string[];
  close(): Promise<void>;
}

/** Connects to a live HSP MCP server over Streamable HTTP and returns a ToolCall. Throws if a core tool is missing. */
export async function connectHspMcp(url: string, timeoutMs = 60_000): Promise<LiveSession> {
  const client = new Client({ name: 'mandate-vault-agent', version: '0.1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)), { timeout: timeoutMs });
  const tools = (await client.listTools(undefined, { timeout: timeoutMs })).tools.map((t) => t.name);
  const missing = HSP_MCP_TOOLS.filter((t) => !tools.includes(t));
  if (missing.length) {
    await client.close();
    throw new Error(`HSP MCP at ${url} lacks tools: ${missing.join(', ')}`);
  }
  const call: HspToolCall = async (name, args) => {
    const res = await client.callTool({ name, arguments: args }, undefined, { timeout: timeoutMs });
    const text = Array.isArray(res.content) ? res.content.map((c) => (c && typeof c === 'object' && 'text' in c ? String(c.text) : '')).join('\n') : '';
    if (res.isError) throw new Error(`${name}: ${text || 'tool error'}`);
    if (res.structuredContent !== undefined) return res.structuredContent;
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`${name}: unstructured result: ${text.slice(0, 200)}`);
    }
  };
  return { call, tools, close: () => client.close() };
}
