#!/usr/bin/env bash
# Deploy MandateVault to HSK testnet (chain 133).
#   ./deploy-testnet.sh                 -> DRY RUN: simulates against the live testnet RPC, sends nothing.
#   ./deploy-testnet.sh --broadcast     -> real testnet transaction. Needs a funded wallet (test HSK only).
# Wallet: a Foundry keystore, created once with `cast wallet import hsk-test --interactive`.
#   ACCOUNT=hsk-test ./deploy-testnet.sh --broadcast        (or add LEDGER=1 to use a Ledger)
# Never put a private key in a file or on the command line. Mainnet (177) is deliberately not wired here.
set -euo pipefail
export PATH="$HOME/.foundry/bin:$PATH"
cd "$(dirname "$0")"
RPC="${HSK_TESTNET_RPC:-https://testnet.hsk.xyz}"
SENDER="${SENDER:-}"            # your wallet address (public), needed for the dry run
ACCOUNT="${ACCOUNT:-}"
if [[ -n "${LEDGER:-}" ]]; then SIGNER=(--ledger); elif [[ -n "$ACCOUNT" ]]; then SIGNER=(--account "$ACCOUNT"); else SIGNER=(); fi
if [[ "$(cast chain-id --rpc-url "$RPC")" != "133" ]]; then echo "RPC is not HSK testnet (133). Refusing."; exit 1; fi
if [[ "${1:-}" == "--broadcast" ]]; then
  [[ ${#SIGNER[@]} -gt 0 ]] || { echo "Set ACCOUNT=<keystore name> (or LEDGER=1) to broadcast."; exit 1; }
  forge script script/Deploy.s.sol --rpc-url "$RPC" "${SIGNER[@]}" --broadcast --slow
else
  [[ -n "$SENDER" || ${#SIGNER[@]} -gt 0 ]] || { echo "Dry run needs SENDER=<your public address>."; exit 1; }
  forge script script/Deploy.s.sol --rpc-url "$RPC" ${SENDER:+--sender "$SENDER"}
fi
