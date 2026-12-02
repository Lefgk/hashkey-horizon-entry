# Draft submission text (DoraHacks BUIDL)

Lef submits this himself. Nothing has been entered anywhere. Replace the bracketed bits once they exist.

---

**Hackathon:** HSK Chain Horizon Hackathon · Seoul
**Track:** Agent Payments & A2A Settlement (HSP)
**Project name:** MandateVault
**Tagline (under 100 characters):** On-chain spending limits for AI agents paying through HSP, enforced by the token itself.

**Short description (about 280 characters):**
MandateVault is a smart-contract wallet that pays HSP orders for an AI agent. The owner's caps, payee allowlist and kill switch are enforced on-chain through EIP-1271, so even a hijacked agent cannot spend outside policy. Built on HSK Chain with x402 / EIP-3009 and the HSP Payment Mandate flow.

**Full description:**

### The problem
Agents that pay need spending rules. Today those rules sit in the agent's own code or prompt, which is exactly what gets injected, bugged or hijacked. Giving the agent a hot wallet means the worst case is "everything".

### What we built
MandateVault makes the **payer** a policy-enforcing smart contract.

1. A seller agent creates an HSP order (Cart Mandate).
2. The payment agent asks HSP to prepare the payment with the **vault as payer**, then verifies every field of the EIP-712 quote (token, chain, payee, amount ceiling, validity, struct layout).
3. It calls `authorizePayment` on the vault. The vault enforces the owner's per-payment cap, per-day cap, payee allowlist, agent expiry and pause, charges the budget, and records the exact EIP-3009 digest.
4. The agent signs. HSP's gateway submits `transferWithAuthorization(from = vault, …)` to the USDC token.
5. The token calls the vault's EIP-1271 `isValidSignature`. The vault says yes only if that exact digest was authorized, is unexpired, not cancelled, the vault is not paused, and the agent is still active in the same epoch.

So an agent that skips the check, changes one field, or keeps going after the owner pulled the plug gets refused **by the token**. The owner can revoke or pause at any time, which also kills payments already in flight. If HSP fails after authorization the agent cancels it on-chain and the budget is refunded. Every authorization emits an event keyed to the HSP `payment_request_id`.

### How it uses HSK Chain and HSP
* Foundry deploy scripts for HSK Chain testnet (133) and mainnet (177) are included (`contracts/deploy-testnet.sh`, `script/Deploy.s.sol`). The contracts are not yet deployed to a public network; the demo runs on a local chain.
* HSP Agentic Payment flow: `get_chain_config → create_order → get_order → prepare_payment → finalize_payment → submit_payment → query_payment`, Cart Mandate and Payment Mandate (AP2 style), x402 v2 `exact` with EIP-3009.
* HashKey Merchant REST helpers (HMAC-SHA256 signing, ES256K `merchant_authorization`, canonical cart hash, webhook verification), unit-tested against the documented examples.
* Fork tests against the **real HSK bridged USDC (mainnet) and the HSP sandbox USDC (testnet)** prove both tokens accept a contract payer via EIP-1271.

### Verification
* 40 Solidity unit and fuzz tests, 2 invariants (spend never exceeds caps; money only leaves through settled authorizations), 4 fork tests against real HSK tokens.
* 29 TypeScript tests including an end-to-end run of 8 scenarios (in-policy payment, over cap, unknown payee, tampered gateway reply, rogue agent, daily cap, gateway failure with refund, owner panic mid-flight).
* A web demo of those 8 scenarios on a local chain.

### Honest status
Prototype, not audited. ERC-20 / EIP-3009 tokens only (USDT via Permit2 is future work). No live HSP payment yet: the HSP QA server is IP-allowlisted and access was pending at submission time. The local demo uses a simulated HSP gateway that implements the same tool names and states.

### What's next
Permit2 support for USDT, owner-signed payee allowlist updates (so a new seller can be approved with one signature), a Safe module version, and per-seller sub-budgets.

**Links:**
* GitHub: https://github.com/Lefgk/hashkey-horizon-entry
* Demo video (1:50): docs/video/mandatevault-demo.mp4 in the repo, also attached to the GitHub release `v0.1-demo`
* Testnet / mainnet vault: not deployed yet (see Honest status)

**Team:** Lefgk (solo). [Name / contact as DoraHacks asks.]

**Originality note:** the vault is rebuilt for this event from the author's own prototype (first committed 21 to 22 Nov 2026, during the hackathon window), extended with the mandate authorization, EIP-1271 validation and cancellation logic that are the core of this entry. Built with AI coding assistance. OpenZeppelin v5.1 and forge-std are used as libraries.
