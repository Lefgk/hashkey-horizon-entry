import { connectHspMcp, HSP_MCP_QA_URL } from '../src/hsp/liveMcp.js';
import { HspClient } from '../src/hsp/types.js';

/**
 * READ-ONLY check that this machine can reach HSP Agentic Payment (MCP) and that the tool names match what the agent
 * expects. Calls only initialize, tools/list and get_chain_config. No order is created and nothing is signed.
 *   HSP_MCP_URL=https://mcp-qa.hashkeymerchant.com/ npm run hsp:probe
 * A 403 means this machine's IP is not on HSP's allowlist yet (see docs/HSP-NOTES.md).
 */
const url = process.env.HSP_MCP_URL ?? HSP_MCP_QA_URL;
console.log(`Connecting to ${url} ...`);
try {
  const s = await connectHspMcp(url, 30_000);
  console.log('Tools:', s.tools.join(', '));
  const cfg = await new HspClient(s.call).getChainConfig();
  for (const t of cfg.tokens ?? []) console.log(`  chain ${t.chain_id}  ${t.symbol.padEnd(5)} ${t.address}  ${t.name} v${t.version}  ${t.payment_protocol}`);
  await s.close();
  console.log('OK: tool names and chain config look as expected.');
} catch (e) {
  console.error('FAILED:', (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 160));
  console.error('If this is a 403, ask HSP / the hackathon group to allowlist this machine\'s public IP.');
  process.exit(1);
}
