// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {MandateVault} from "../src/MandateVault.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice Owner-only policy setup for a deployed vault: grant the agent, set its USDC budget, allow one payee and
///         (optionally) deposit USDC. Must be broadcast by the vault OWNER (`--account <keystore>`).
///   env: VAULT, AGENT (address, never a key), SELLER (payee address), TOKEN (USDC),
///        PER_TX (6-dec units, default 5 USDC), PERIOD_CAP (default 20 USDC), PERIOD (secs, default 86400),
///        AGENT_DAYS (default 7), DEPOSIT (6-dec units, default 0)
contract SetupPolicy is Script {
    function run() external {
        require(block.chainid == 133 || block.chainid == 31337, "SetupPolicy: testnet/anvil only (mainnet is a manual step)");
        MandateVault vault = MandateVault(vm.envAddress("VAULT"));
        address agent = vm.envAddress("AGENT");
        address seller = vm.envAddress("SELLER");
        address token = vm.envAddress("TOKEN");
        uint128 perTx = uint128(vm.envOr("PER_TX", uint256(5e6)));
        uint128 periodCap = uint128(vm.envOr("PERIOD_CAP", uint256(20e6)));
        uint64 period = uint64(vm.envOr("PERIOD", uint256(1 days)));
        uint64 agentDays = uint64(vm.envOr("AGENT_DAYS", uint256(7)));
        uint256 depositAmt = vm.envOr("DEPOSIT", uint256(0));

        vm.startBroadcast();
        vault.grantAgent(agent, uint64(block.timestamp + agentDays * 1 days));
        vault.setBudget(agent, token, perTx, periodCap, period);
        vault.setPayee(agent, seller, true);
        if (depositAmt > 0) {
            IERC20(token).approve(address(vault), depositAmt);
            vault.deposit(token, depositAmt);
        }
        vm.stopBroadcast();

        console2.log("agent granted   ", agent);
        console2.log("payee allowed   ", seller);
        console2.log("perTx / periodCap", perTx, periodCap);
    }
}
