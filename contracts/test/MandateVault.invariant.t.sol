// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MandateVault} from "../src/MandateVault.sol";
import {MockUSDC3009} from "../src/mocks/MockUSDC3009.sol";

/// @dev Drives the vault with random agent/owner/relayer actions and checks the guarantees that matter.
contract Handler is Test {
    MandateVault public vault;
    MockUSDC3009 public usdc;
    address public owner;
    address public seller;
    uint256 public agentKey = 0xA11CE;
    address public agent;

    uint256 public settledInWindow; // sum settled for the CURRENT window
    uint64 public trackedWindowStart;
    uint256 public totalSettled;
    uint256 public nonceCounter;
    bytes32[] public digests;
    mapping(bytes32 => MandateVault.Payment) internal _payments;
    mapping(bytes32 => bytes) internal _sigs;

    constructor(MandateVault v, MockUSDC3009 t, address o, address s) {
        vault = v;
        usdc = t;
        owner = o;
        seller = s;
        agent = vm.addr(agentKey);
        trackedWindowStart = v.getBudget(agent, address(t)).windowStart;
    }

    function authorize(uint256 value) external {
        value = bound(value, 1, 80e6);
        MandateVault.Payment memory p = MandateVault.Payment({
            token: address(usdc),
            to: seller,
            value: value,
            validAfter: 0,
            validBefore: block.timestamp + 30 minutes,
            nonce: bytes32(++nonceCounter),
            mandateId: bytes32(nonceCounter)
        });
        vm.prank(agent);
        try vault.authorizePayment(p) returns (bytes32 d) {
            (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentKey, d);
            digests.push(d);
            _payments[d] = p;
            _sigs[d] = abi.encodePacked(r, s, v);
        } catch {}
    }

    function settle(uint256 idx) external {
        if (digests.length == 0) return;
        bytes32 d = digests[idx % digests.length];
        MandateVault.Payment memory p = _payments[d];
        try usdc.transferWithAuthorization(address(vault), p.to, p.value, p.validAfter, p.validBefore, p.nonce, _sigs[d])
        {
            totalSettled += p.value;
        } catch {}
    }

    function cancel(uint256 idx) external {
        if (digests.length == 0) return;
        vm.prank(agent);
        try vault.cancelPayment(digests[idx % digests.length]) {} catch {}
    }

    function warp(uint256 dt) external {
        vm.warp(block.timestamp + bound(dt, 1, 12 hours));
    }

    function revokeAndRegrant() external {
        vm.startPrank(owner);
        vault.revokeAgent(agent);
        vault.grantAgent(agent, uint64(block.timestamp + 30 days));
        vault.setBudget(agent, address(usdc), 50e6, 120e6, 1 days);
        vault.setPayee(agent, seller, true);
        vm.stopPrank();
    }

    function digestCount() external view returns (uint256) {
        return digests.length;
    }

    function digestAt(uint256 i) external view returns (bytes32) {
        return digests[i];
    }
}

contract MandateVaultInvariantTest is Test {
    MandateVault vault;
    MockUSDC3009 usdc;
    Handler handler;
    address owner = makeAddr("owner");
    address seller = makeAddr("seller");

    function setUp() public {
        vm.warp(1_800_000_000);
        usdc = new MockUSDC3009();
        vault = new MandateVault(owner);
        usdc.mint(owner, 10_000e6);
        address agent = vm.addr(0xA11CE);
        vm.startPrank(owner);
        usdc.approve(address(vault), type(uint256).max);
        vault.deposit(address(usdc), 10_000e6);
        vault.grantAgent(agent, uint64(block.timestamp + 30 days));
        vault.setBudget(agent, address(usdc), 50e6, 120e6, 1 days);
        vault.setPayee(agent, seller, true);
        vm.stopPrank();
        handler = new Handler(vault, usdc, owner, seller);
        targetContract(address(handler));
    }

    /// The budget counter never exceeds the period cap, and no single approval exceeds the per-payment cap.
    function invariant_counterWithinCaps() public view {
        MandateVault.Budget memory b = vault.getBudget(handler.agent(), address(usdc));
        assertLe(b.spentInWindow, b.periodCap);
        for (uint256 i; i < handler.digestCount(); i++) {
            (,,,, uint128 amount,,,) = vault.approvals(handler.digestAt(i));
            assertLe(amount, 50e6);
        }
    }

    /// Money only leaves through settled authorizations: vault + seller always equals what was deposited.
    function invariant_conservation() public view {
        assertEq(usdc.balanceOf(address(vault)) + usdc.balanceOf(seller), 10_000e6);
        assertEq(usdc.balanceOf(seller), handler.totalSettled());
    }
}
