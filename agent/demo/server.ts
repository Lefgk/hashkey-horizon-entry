import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootLocal } from '../src/localChain.js';
import { Lab, SCENARIOS, type ScenarioName } from '../src/scenarios.js';

/**
 * Local demo server: starts anvil, deploys MockUSDC3009 + MandateVault, wires a mock HSP gateway and serves the UI.
 * Everything is local. No real network, no keys: the agent key is generated fresh at start-up and never stored.
 *   npm run demo   ->  http://localhost:8787
 */
const PORT = Number(process.env.PORT ?? 8787);
const PUBLIC = fileURLToPath(new URL('./public/', import.meta.url));
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

const env = await bootLocal({ port: Number(process.env.ANVIL_PORT ?? 8598) });
const lab = new Lab(env);
let busy = false;

const json = (res: import('node:http').ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  try {
    if (url.pathname === '/api/state') {
      return json(res, 200, {
        chain: 'Local anvil (chain 31337) with an EIP-3009 USDC identical in shape to HSK testnet USDC',
        addresses: { vault: env.vault, usdc: env.usdc, agent: lab.agentAddress(), seller: env.seller, stranger: env.stranger, owner: env.accounts[0] },
        snapshot: await lab.snapshot(),
        scenarios: Object.entries(SCENARIOS).map(([name, title]) => ({ name, title })),
      });
    }
    if (url.pathname.startsWith('/api/run/') && req.method === 'POST') {
      if (busy) return json(res, 409, { error: 'a scenario is already running' });
      const name = url.pathname.slice('/api/run/'.length) as ScenarioName;
      if (!(name in SCENARIOS)) return json(res, 404, { error: 'unknown scenario' });
      busy = true;
      try { return json(res, 200, await lab.run(name)); } finally { busy = false; }
    }
    if (url.pathname === '/api/reset' && req.method === 'POST') {
      await lab.resetBudget();
      return json(res, 200, { snapshot: await lab.snapshot() });
    }
    const file = normalize(url.pathname === '/' ? '/index.html' : url.pathname).replace(/^(\.\.[/\\])+/, '');
    const body = readFileSync(join(PUBLIC, file));
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') { res.writeHead(404); return res.end('not found'); }
    json(res, 500, { error: e instanceof Error ? e.message : String(e) });
  }
});
server.listen(PORT, () => console.log(`MandateVault demo on http://localhost:${PORT}  (vault ${env.vault})`));
const stop = () => { env.stop(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
