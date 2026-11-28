// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {MandateVault} from "../src/MandateVault.sol";

/// @notice Deploys one MandateVault. The signer comes from the CLI (`--account <keystore>`, `--ledger` ...):
///         no private key is ever read from a file or env var by this script.
///
///   Chains: 133 (HSK testnet) and 31337 (anvil) are allowed. 177 (HSK mainnet) needs CONFIRM_MAINNET=yes on the
///   command line. Any other chain id is refused.
///   OWNER (optional env): the vault owner. Defaults to the broadcaster. Use a Safe or hardware wallet for mainnet.
contract Deploy is Script {
    function run() external returns (MandateVault vault) {
        uint256 id = block.chainid;
        require(id == 133 || id == 31337 || id == 177, "Deploy: unsupported chain (use 133, 177 or 31337)");
        if (id == 177) {
            require(
                keccak256(bytes(vm.envOr("CONFIRM_MAINNET", string("")))) == keccak256("yes"),
                "Deploy: HSK mainnet needs CONFIRM_MAINNET=yes (set on the command line, never in .env)"
            );
        }

        vm.startBroadcast();
        address owner = vm.envOr("OWNER", msg.sender);
        vault = new MandateVault(owner);
        vm.stopBroadcast();

        console2.log("chainid      ", id);
        console2.log("MandateVault ", address(vault));
        console2.log("owner        ", owner);
    }
}
