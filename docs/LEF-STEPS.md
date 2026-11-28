# Lef's steps (exact, with deadlines, Athens time)

Hard deadline: **Thursday 3 December 2026, 06:00 Athens** (13:00 KST). Registration and submission both close then. Aim to submit by **Wednesday 2 December, 20:00 Athens** so there are 10 hours of slack.

Nothing here has been registered, submitted, deployed or funded. Everything below is yours to do.

## A. Today / tomorrow (Sat 28 to Sun 29 Nov): register and get HSP access

1. **Register on DoraHacks**: https://dorahacks.io/hackathon/hskchainseoul → Register (account + accept terms). Free; no KYC or fee is mentioned for entry. If the form asks for payment or ID, stop and tell me.
2. **Join the hackathon group** (Telegram / Discord link is on the DoraHacks page after registering). Ask for: *the HSP Agentic Payment setup guide*, *allowlisting of your public IP* for `mcp-qa.hashkeymerchant.com`, and the *HSP sandbox faucet* link (testnet HSK + testnet USDC). Your public IP: `curl -s https://api.ipify.org` on the Mac that will run the demo.
3. Tell me when the IP is allowlisted and I will wire the live run.

## B. Mon 30 Nov: testnet (about 30 minutes, once access exists)

On your Mac, in `~/Documents/GitHub/hashkey-horizon-entry`:

1. `make install && make test` (all green expected).
2. Make two throwaway testnet wallets with Foundry keystores (you type the password, nothing is stored in a file in plain text):
   `cast wallet new ~/.foundry/keystores hsk-owner` and `cast wallet new ~/.foundry/keystores hsk-agent`. Note both public addresses.
3. Fund both from the HSP sandbox faucet: test **HSK** (gas) to both, test **USDC** to the **owner**. These are test tokens, no real value.
4. Dry run: `cd contracts && SENDER=<owner address> ./deploy-testnet.sh` (sends nothing).
5. Deploy: `ACCOUNT=hsk-owner ./deploy-testnet.sh --broadcast` and note the `MandateVault` address.
6. Policy: `VAULT=<addr> AGENT=<agent addr> SELLER=<a third address you own, as payee> TOKEN=0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6 DEPOSIT=20000000 forge script script/SetupPolicy.s.sol --rpc-url https://testnet.hsk.xyz --account hsk-owner --broadcast --slow` (grants the agent, 5 USDC per payment / 20 per day, allows the seller, deposits 20 test USDC).
7. `cd ../agent && npm run hsp:probe` (read-only; must list the HSP tools).
8. Live payment, dry run first: `VAULT=<addr> PAY_TO=<seller> AGENT_PRIVATE_KEY=$(cast wallet decrypt-keystore hsk-agent) npm run live:pay` then the same with `-- --yes` to really pay 1 test USDC. (The key exists only in that shell command.)
9. Save the explorer link of the payment tx for the submission. If step 8 fails because HSP will not take a contract payer, send me the error: the fallback path is ready to wire.

## C. Tue 1 to Wed 2 Dec: package and submit

1. **Public GitHub repo**: I need your OK to create `Lefgk/hashkey-horizon-entry` (public) and push. Or run: `cd ~/Documents/GitHub/hashkey-horizon-entry && gh repo create Lefgk/hashkey-horizon-entry --public --source . --push`.
2. **Demo video** (about 2 minutes): follow `docs/DEMO-VIDEO-SCRIPT.md`; a silent screen capture with captions is already in `docs/video/` as a base. Upload to YouTube (unlisted is fine) and keep the link.
3. **Mainnet deploy (decision for you).** The rules say demo-selected teams, and winners at payout, must deploy on HSK mainnet (177); one mirror says no mainnet deployment means no demo selection. Cost: roughly 3.3 million gas at about 500 gwei, so on the order of **1.6 HSK for the vault plus about 0.1 HSK for setup**, from your own funded wallet (check the live gas price first). Command, only if you decide to: `cd contracts && CONFIRM_MAINNET=yes forge script script/Deploy.s.sol --rpc-url https://mainnet.hsk.xyz --account <your hardware or keystore wallet> --broadcast --slow`. Use a Ledger or a Safe as `OWNER` for anything holding real money. **I will not run this.**
4. **Submit the BUIDL** on DoraHacks with the text in `docs/SUBMISSION.md` (track: *Agent Payments & A2A Settlement*), the GitHub link, the video link and, if you did it, the testnet and mainnet addresses. Submit by **Wed 2 Dec 20:00 Athens**, deadline Thu 3 Dec 06:00.

## D. After

* Thu 4 Dec: demo teams announced. Fri 5 Dec: Seoul Demo Day (online presentation allowed outside Korea). Sun 6 Dec: winners.
* Prize payout terms (KYC, tax) are not published. Expect to be asked when you claim.

## Flags

* **No entry fee, deposit or KYC** found for entering. **Mainnet deploy costs gas** (above) and is required for demo selection and prizes.
* HSP's QA server is IP-restricted; without allowlisting, the entry still stands on the local demo plus fork tests against the real HSK USDC, but there will be no live HSP payment to show.
