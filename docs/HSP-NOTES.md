# HSP notes: what is verified and what is assumed

Checked 28 Nov 2026 (Athens). Sources: the HashKey Merchant docs (https://hashkey-merchant.github.io/en/), the official event text on Luma / DoraHacks mirrors, the HSK Chain docs, and read-only calls to the public HSK RPCs.

## Verified (by me, read-only)

| Fact | How |
|---|---|
| HSK testnet = chain 133, RPC `https://testnet.hsk.xyz`; mainnet = chain 177, RPC `https://mainnet.hsk.xyz` | `cast chain-id` against both RPCs |
| Mainnet USDC `0x054e…8D0a` is a Circle FiatToken v2 proxy, name "Bridged USDC", version "2", 6 decimals, EIP-3009 typehash `0x7c7c6cdb…2267` | `cast call` on the live token |
| Testnet USDC `0x8FE3…53c6` is "USD Coin" v2 (FiatTokenV2_2) | `cast call` + Blockscout |
| **Both tokens accept a smart-contract payer through EIP-1271** (`transferWithAuthorization(…, bytes signature)`) | `forge test` fork tests, `make test-fork` (local fork, nothing broadcast) |
| Mainnet gas price ≈ 500 gwei, testnet ≈ 1 gwei | `cast gas-price` |
| HSP merchant REST docs: HMAC-SHA256 request signing, ES256K JWT, canonical JSON cart hash, webhook HMAC | implemented and unit-tested against the documented formulas and examples |

## Not verified (needs HSP access)

1. **`https://mcp-qa.hashkeymerchant.com/` answers 403** from my box and from Lef's MacBook (Cloudflare block). Other teams' public READMEs say the QA MCP is **IP-allowlisted by HSP** and needs no merchant credentials once allowlisted; the setup guide comes through the hackathon group. So the live MCP flow cannot be tested until Lef's public IP is allowlisted.
2. **Tool and argument names** (`create_order`, `prepare_payment`, `finalize_payment`, …) follow the public HSP integration guide as quoted in other teams' open-source READMEs. `npm run hsp:probe` (read-only) lists the live tools and `get_chain_config` so any mismatch shows up in one command.
3. **Contract payer at the gateway.** The token accepts it (proven). Whether `prepare_payment` / `finalize_payment` / the gateway's own signature pre-check accept a contract address as `payer` is unknown. `live:pay` will show it on the first real try. Fallback is described in the README.
4. The HashKey Merchant REST QA API (`merchant-qa.hashkeymerchant.com`) also needs an organization invite plus `app_key` / `app_secret`; not needed for the MCP path.

## Official requirements (event text)

* Tracks: **1 AI Agent Trading**, **2 Agent Payments & A2A Settlement (HSP)**. We enter Track 2.
* Prize pool 12,000 USDT, 6,000 per track: 3,000 / 2,000 / 1,000.
* Deadline: registration **and** submission close **Thu 3 Dec 2026, 13:00 KST = 12:00 SGT = 06:00 Athens**. DoraHacks shows the same moment as 04:00 UTC. Late submissions are not judged.
* Payment-track entries **must use HSP**. Build on HSK Chain. Bonus points for officially recommended products and frameworks.
* **A demo video and a Git link** are requested.
* Entries must be original and built or rebuilt during the hackathon (20 Nov to 5 Dec). The vault was rebuilt for this entry from a prototype first committed 21 to 22 Nov 2026.
* **Teams selected for the demo must deploy their contracts on HSK Chain mainnet**; one mirror says projects without a mainnet deployment lose eligibility for demo selection. **Winners must deploy on mainnet to claim a prize.**
* Demo teams announced 4 Dec; Seoul Demo Day 5 Dec (online presentation is allowed outside Korea, in-person gets priority); winners announced 6 Dec; prizes within 14 working days.
* No entry fee, no deposit and no KYC are mentioned for entering. Prize payout terms (KYC, tax) are not published; expect to be asked at claim time.
