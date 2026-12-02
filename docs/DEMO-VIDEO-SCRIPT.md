# Demo video script (about 2:15)

The finished 1:50 walkthrough is `docs/video/mandatevault-demo.mp4`. A silent, captioned screen capture of the local demo is already in `docs/video/demo-capture.mp4` (about 45 seconds, no audio). Use it as the picture track. Record the voice-over below on top of it, or use it as the B-roll for a fresh screen recording of `make demo`. If the live HSP QA run works (docs/LEF-STEPS.md, B), add the explorer clip at 1:30.

Recording tips: 1280×800 browser window, dark mode, hide bookmarks, zoom 100%. Say "USDC" not "dollars".

| Time | On screen | Voice-over |
|---|---|---|
| 0:00 | Title card: *MandateVault: spending limits an AI agent cannot bypass* | "AI agents are starting to pay each other. HSP gives them a payment rail. But if the spending rules live in the agent's own code, one prompt injection or one bug can drain the wallet." |
| 0:15 | Architecture diagram from the README (the ASCII flow) | "MandateVault puts the rules in the payer. The vault is a smart-contract wallet and it is the payer of the HSP payment. The owner sets a per-payment cap, a daily cap, a payee allowlist and an expiry." |
| 0:35 | Demo page, scenario 1 (a $12 order) | "Here a seller agent creates an HSP order. The payment agent asks HSP to prepare the payment with the vault as payer, checks every field of the EIP-712 quote, then asks the vault to authorize it. The vault checks the policy on-chain and records the exact digest. The agent signs, HSP's gateway submits, and the payment settles." |
| 1:00 | Scenario 2 and 3 (over cap, unknown payee) | "Over the cap, or to a payee the owner never approved: the vault refuses. Nothing is signed." |
| 1:15 | Scenario 4 (tampered quote) | "If the gateway reply is tampered, say the payee is swapped, the agent catches it before it even touches the vault." |
| 1:30 | Scenario 5 (rogue agent). Pause on the red line: *Token rejected the authorization: invalid signature (EIP-1271 check failed)* | "This is the important one. A hijacked agent skips every check and signs a transfer anyway. The USDC token calls the vault through EIP-1271, the vault never approved that digest, and the token reverts. The limit does not depend on the agent behaving." |
| 1:50 | Scenario 6 and 7 (daily cap; HSP failure with refund) | "Daily cap, enforced. And if HSP fails after authorization, the agent cancels it on-chain and the budget comes back." |
| 2:00 | Scenario 8 (owner revokes mid-flight) | "The owner's panic button also kills payments already in flight." |
| 2:08 | Terminal: `make test` and `make test-fork` all green | "Forty unit and fuzz tests, invariants, and fork tests against the real HSK Chain USDC on mainnet and testnet, which prove the real token accepts the vault as payer." |
| 2:20 | End card: repo link, track name | "MandateVault, for the Agent Payments track. Open source, on HSK Chain." |

Do not show any private key, keystore password or wallet seed. If the live testnet run is included, blur the agent's address bar and show only the explorer page for the public transaction.
