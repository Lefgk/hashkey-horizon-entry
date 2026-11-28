# MandateVault: on-chain spending limits for HSP agent payments

**HSK Chain Horizon Hackathon · Seoul — Track 2: Agent Payments & A2A Settlement**

An AI agent that can pay is an AI agent that can be drained. Most agent-payment demos keep the spending rules in the agent's own code, which is exactly the part that gets prompt-injected, bugged or hijacked.

**MandateVault moves the rules into the payer.** The vault is a smart-contract wallet that is the *payer* of an HSP payment (an EIP-3009 `transferWithAuthorization`, the x402 "exact" scheme HSP uses). The owner sets per-payment and per-day caps, a payee allowlist and an expiry. Before the agent signs a Payment Mandate it has to call `authorizePayment`, which checks the policy and records the exact EIP-712 digest. When HSP's gateway later submits the transfer, **the USDC token asks the vault (EIP-1271 `isValidSignature`) whether it approved that digest**. If the agent skipped the check, changed one field, was revoked, or the owner hit pause, the token itself refuses. No trust in the agent's code is needed.

```
 Seller agent ──create_order──▶ HSP ◀──prepare_payment(payer = VAULT)── Payment agent
                                                                           │ 1. verify every field of the EIP-712 quote
                                                                           │ 2. vault.authorizePayment()   ← policy checked ON-CHAIN, digest recorded
                                                                           │ 3. sign with the agent key (agent holds no funds)
                                                                           ▼
 HSP gateway ──transferWithAuthorization(from = VAULT, sig)──▶ USDC ──isValidSignature(digest, sig)──▶ VAULT
                                                                         approved? caps ok? not revoked? not paused?  ──▶ pay / revert
```

## What is in this repo

| Path | What |
|---|---|
| `contracts/src/MandateVault.sol` | The vault (≈400 lines): policy, `authorizePayment`, `cancelPayment` with budget refund, EIP-1271, `spend()` fallback, pause / revoke / guardian |
| `contracts/test/` | 40 unit + fuzz tests (1,000 fuzz runs each), 2 invariants (256 runs × 64 depth), and 4 **fork tests against the real HSK USDC on mainnet and testnet** (`make test-fork`) |
| `contracts/script/` | `Deploy.s.sol` (chains 133 / 31337, mainnet needs `CONFIRM_MAINNET=yes`), `SetupPolicy.s.sol`, `deploy-testnet.sh` (dry run by default) |
| `agent/src/agent.ts` | The Payment Agent: HSP flow + typed-data guard + vault authorization + cancel/refund on failure |
| `agent/src/hsp/` | HSP client (MCP tool wrappers, live Streamable-HTTP connector), EIP-712 guard, HashKey Merchant REST helpers (HMAC, ES256K JWT, webhook check) |
| `agent/src/mock/hspMock.ts` | A local stand-in for the HSP gateway (same eight tools, same state names) so the demo and tests run offline |
| `agent/demo/` | Web demo: 8 scenarios on a local chain, with a live timeline |
| `docs/` | Demo video script, submission text, HSP notes, runbooks, screenshots |

## Run it (3 minutes, no keys, no funds)

Needs [Foundry](https://getfoundry.sh) and Node 20+.

```bash
make install            # forge build, npm install, export ABIs
make test               # 40 Solidity unit/fuzz tests + 2 invariants + 29 TypeScript tests
make test-fork          # the vault against the REAL HSK USDC (local fork, nothing broadcast)
make demo               # http://localhost:8787 : local chain + mock HSP + the web demo
```

The demo starts its own local chain, generates a fresh agent key at start-up and never stores it. Scenarios:

1. Pay a $12 order from an allowlisted seller → paid, vault was the payer
2. Seller asks for $80 (cap is $50) → refused on-chain, nothing signed
3. Pay a seller that is not on the allowlist → refused on-chain
4. The gateway reply is tampered (payee swapped) → caught by the agent's guard before the vault is touched
5. **Rogue agent skips the policy check and signs anyway → the token refuses** (the core claim)
6. Three $45 payments in a day (cap $120) → third blocked
7. HSP fails after authorization → agent cancels, **budget is refunded**
8. Owner revokes the agent while a payment is in flight → the in-flight payment dies at the token

## Security model, honestly

* **Enforced on-chain:** per-payment cap, per-period cap (fixed windows), payee allowlist, agent expiry, pause, revoke (bumps an epoch so budgets, allowlist and *pending authorizations* all die at once), owner-only withdraw, owner/guardian-only unpause/grant. Every authorization emits `PaymentAuthorized(agent, token, to, value, mandateId, nonce, digest, …)`; `mandateId = keccak256(HSP payment_request_id)` ties the audit trail to the HSP order.
* **A compromised agent key** can still spend up to the caps, but only to allowlisted payees, only through authorizations that expire within an hour (`maxAuthValidity`), and the owner can kill it instantly.
* **Budget is charged at authorization**, not settlement. Unsettled authorizations keep their budget until `cancelPayment` (agent, owner or guardian) or the window rolls over. The agent cancels automatically on failure.
* **Limits:** ERC-20 only; EIP-3009 tokens only (HSK's bridged USDC and the HSP sandbox USDC both work, checked by fork test; USDT uses Permit2 and is not supported yet); the payee allowlist must be set by the owner before a new seller can be paid; not audited, prototype.
* **Open risk, stated up front:** whether HSP's *gateway* accepts a **contract** as the payer in `prepare_payment` / `finalize_payment` can only be known on HSP's QA server, which is IP-allowlisted for registered teams (see `docs/HSP-NOTES.md`). The token side is proven on a fork. If the gateway insists on an EOA payer, the vault's capped `spend()` can top up the agent's payer wallet per order (weaker: the payee allowlist then applies to that top-up, not to the final payee).

## HSK Chain / HSP / x402 usage

* Chain: HSK Chain testnet (133) and mainnet (177); contract deploys with Foundry.
* HSP: Agentic Payment (MCP) tools `get_chain_config → create_order → get_order → prepare_payment → finalize_payment → submit_payment → query_payment`, Cart Mandate / Payment Mandate (AP2 style), x402 v2 `exact` scheme with EIP-3009; plus the HashKey Merchant REST helpers (HMAC-SHA256 request signing, ES256K `merchant_authorization` JWT over the canonical cart hash, webhook verification), all unit-tested against the documented examples.
* Tokens: bridged USDC `0x054ed45810DbBAb8B27668922D110669c9D88D0a` (177), sandbox USDC `0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6` (133).

## Deploying (testnet)

See [`docs/LEF-STEPS.md`](docs/LEF-STEPS.md) for the exact, ordered runbook. Short version:

```bash
cd contracts
SENDER=0xYourPublicAddress ./deploy-testnet.sh            # dry run against the live testnet RPC, sends nothing
ACCOUNT=hsk-owner ./deploy-testnet.sh --broadcast         # real testnet tx, Foundry keystore, test HSK only
```

No private key is ever read from a file by any script here. Mainnet is deliberately not wired into the helper script; `Deploy.s.sol` refuses chain 177 unless `CONFIRM_MAINNET=yes` is passed on the command line.

## License

MIT. Prototype, not audited. Do not use with real funds.
