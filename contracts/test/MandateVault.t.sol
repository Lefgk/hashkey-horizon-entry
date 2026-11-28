// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MandateVault} from "../src/MandateVault.sol";
import {MockUSDC3009} from "../src/mocks/MockUSDC3009.sol";

contract MandateVaultTest is Test {
    MandateVault vault;
    MockUSDC3009 usdc;

    address owner = makeAddr("owner");
    address guardian = makeAddr("guardian");
    address seller = makeAddr("seller");
    address stranger = makeAddr("stranger");
    address relayer = makeAddr("hspGateway");
    uint256 agentKey = 0xA11CE;
    address agent;

    uint128 constant PER_TX = 50e6;
    uint128 constant PERIOD_CAP = 120e6;
    uint64 constant PERIOD = 1 days;

    function setUp() public {
        agent = vm.addr(agentKey);
        vm.warp(1_800_000_000);
        usdc = new MockUSDC3009();
        vault = new MandateVault(owner);
        usdc.mint(owner, 1_000e6);

        vm.startPrank(owner);
        usdc.approve(address(vault), type(uint256).max);
        vault.deposit(address(usdc), 500e6);
        vault.grantAgent(agent, uint64(block.timestamp + 30 days));
        vault.setBudget(agent, address(usdc), PER_TX, PERIOD_CAP, PERIOD);
        vault.setPayee(agent, seller, true);
        vault.setGuardian(guardian);
        vm.stopPrank();
    }

    // ----------------------------------------------------------------- helpers

    function _pay(uint256 value, bytes32 nonce) internal view returns (MandateVault.Payment memory) {
        return MandateVault.Payment({
            token: address(usdc),
            to: seller,
            value: value,
            validAfter: 0,
            validBefore: block.timestamp + 10 minutes,
            nonce: nonce,
            mandateId: keccak256("PAY-REQ-001")
        });
    }

    function _authorize(uint256 value, bytes32 nonce) internal returns (MandateVault.Payment memory p, bytes32 digest, bytes memory sig) {
        p = _pay(value, nonce);
        vm.prank(agent);
        digest = vault.authorizePayment(p);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentKey, digest);
        sig = abi.encodePacked(r, s, v);
    }

    function _settle(MandateVault.Payment memory p, bytes memory sig) internal {
        vm.prank(relayer);
        usdc.transferWithAuthorization(address(vault), p.to, p.value, p.validAfter, p.validBefore, p.nonce, sig);
    }

    // ----------------------------------------------------------------- happy path

    function test_typehashMatchesToken() public view {
        assertEq(vault.TRANSFER_WITH_AUTHORIZATION_TYPEHASH(), usdc.TRANSFER_WITH_AUTHORIZATION_TYPEHASH());
    }

    function test_authorizeThenGatewaySettles() public {
        (MandateVault.Payment memory p, bytes32 digest, bytes memory sig) = _authorize(20e6, bytes32(uint256(1)));
        assertEq(uint8(vault.paymentStatus(digest)), uint8(MandateVault.PaymentStatus.Pending));
        _settle(p, sig);
        assertEq(usdc.balanceOf(seller), 20e6);
        assertEq(usdc.balanceOf(address(vault)), 480e6);
        assertEq(uint8(vault.paymentStatus(digest)), uint8(MandateVault.PaymentStatus.Settled));
        assertEq(vault.getBudget(agent, address(usdc)).spentInWindow, 20e6);
    }

    function test_digestMatchesTokenDomain() public {
        MandateVault.Payment memory p = _pay(7e6, bytes32(uint256(9)));
        bytes32 expected = keccak256(
            abi.encodePacked(
                "\x19\x01",
                usdc.DOMAIN_SEPARATOR(),
                keccak256(
                    abi.encode(
                        usdc.TRANSFER_WITH_AUTHORIZATION_TYPEHASH(),
                        address(vault),
                        p.to,
                        p.value,
                        p.validAfter,
                        p.validBefore,
                        p.nonce
                    )
                )
            )
        );
        vm.prank(agent);
        assertEq(vault.authorizePayment(p), expected);
    }

    function test_authorizeEmitsAuditEvent() public {
        MandateVault.Payment memory p = _pay(5e6, bytes32(uint256(2)));
        bytes32 digest = vault.authorizationDigest(p.token, p.to, p.value, p.validAfter, p.validBefore, p.nonce);
        vm.expectEmit(true, true, true, true, address(vault));
        emit MandateVault.PaymentAuthorized(
            agent, address(usdc), seller, 5e6, p.mandateId, p.nonce, digest, 5e6, uint64(p.validBefore)
        );
        vm.prank(agent);
        vault.authorizePayment(p);
    }

    // ----------------------------------------------------------------- policy rejects

    function test_rejectsOverPerTxCap() public {
        MandateVault.Payment memory p = _pay(PER_TX + 1, bytes32(uint256(3)));
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(MandateVault.ExceedsPerTxCap.selector, uint256(PER_TX) + 1, PER_TX));
        vault.authorizePayment(p);
    }

    function test_rejectsOverPeriodCap() public {
        _authorize(50e6, bytes32(uint256(1)));
        _authorize(50e6, bytes32(uint256(2)));
        MandateVault.Payment memory p = _pay(30e6, bytes32(uint256(3)));
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(MandateVault.ExceedsPeriodCap.selector, 130e6, PERIOD_CAP));
        vault.authorizePayment(p);
    }

    function test_periodResetsAfterWindow() public {
        _authorize(50e6, bytes32(uint256(1)));
        _authorize(50e6, bytes32(uint256(2)));
        vm.warp(block.timestamp + PERIOD + 1);
        _authorize(50e6, bytes32(uint256(3)));
        assertEq(vault.getBudget(agent, address(usdc)).spentInWindow, 50e6);
    }

    function test_rejectsUnknownPayee() public {
        MandateVault.Payment memory p = _pay(1e6, bytes32(uint256(4)));
        p.to = stranger;
        vm.prank(agent);
        vm.expectRevert(MandateVault.PayeeNotAllowed.selector);
        vault.authorizePayment(p);
    }

    function test_rejectsNonAgent() public {
        MandateVault.Payment memory p = _pay(1e6, bytes32(uint256(5)));
        vm.prank(stranger);
        vm.expectRevert(MandateVault.NotAgent.selector);
        vault.authorizePayment(p);
    }

    function test_rejectsExpiredAgent() public {
        vm.warp(block.timestamp + 31 days);
        MandateVault.Payment memory p = _pay(1e6, bytes32(uint256(6)));
        vm.prank(agent);
        vm.expectRevert(MandateVault.AgentExpired.selector);
        vault.authorizePayment(p);
    }

    function test_rejectsTokenWithoutBudget() public {
        MockUSDC3009 other = new MockUSDC3009();
        MandateVault.Payment memory p = _pay(1e6, bytes32(uint256(7)));
        p.token = address(other);
        vm.prank(agent);
        vm.expectRevert(MandateVault.NoBudget.selector);
        vault.authorizePayment(p);
    }

    function test_rejectsZeroValueAndBadValidity() public {
        MandateVault.Payment memory p = _pay(0, bytes32(uint256(8)));
        vm.startPrank(agent);
        vm.expectRevert(MandateVault.ZeroAmount.selector);
        vault.authorizePayment(p);
        p = _pay(1e6, bytes32(uint256(8)));
        p.validBefore = block.timestamp; // already expired
        vm.expectRevert(MandateVault.InvalidValidity.selector);
        vault.authorizePayment(p);
        p.validBefore = block.timestamp + 2 hours; // beyond maxAuthValidity
        vm.expectRevert(MandateVault.InvalidValidity.selector);
        vault.authorizePayment(p);
        vm.stopPrank();
    }

    function test_rejectsDuplicateAuthorization() public {
        MandateVault.Payment memory p = _pay(1e6, bytes32(uint256(10)));
        vm.startPrank(agent);
        vault.authorizePayment(p);
        vm.expectRevert(MandateVault.AlreadyAuthorized.selector);
        vault.authorizePayment(p);
        vm.stopPrank();
    }

    function test_pausedVaultRejectsAuthorize() public {
        vm.prank(guardian);
        vault.pause();
        MandateVault.Payment memory p = _pay(1e6, bytes32(uint256(11)));
        vm.prank(agent);
        vm.expectRevert();
        vault.authorizePayment(p);
    }

    // ----------------------------------------------------------------- the point: the token itself refuses

    function test_tokenRefusesUnauthorizedPayment() public {
        // Agent signs a transfer but never called authorizePayment.
        MandateVault.Payment memory p = _pay(10e6, bytes32(uint256(20)));
        bytes32 digest = keccak256(
            abi.encodePacked(
                "\x19\x01",
                usdc.DOMAIN_SEPARATOR(),
                keccak256(
                    abi.encode(
                        usdc.TRANSFER_WITH_AUTHORIZATION_TYPEHASH(),
                        address(vault),
                        p.to,
                        p.value,
                        p.validAfter,
                        p.validBefore,
                        p.nonce
                    )
                )
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentKey, digest);
        vm.expectRevert(bytes("invalid signature"));
        _settle(p, abi.encodePacked(r, s, v));
        assertEq(usdc.balanceOf(seller), 0);
    }

    function test_tokenRefusesTamperedAmount() public {
        (MandateVault.Payment memory p,, bytes memory sig) = _authorize(10e6, bytes32(uint256(21)));
        p.value = 49e6; // still under every cap, but not what was authorized
        vm.expectRevert(bytes("invalid signature"));
        _settle(p, sig);
    }

    function test_tokenRefusesTamperedPayee() public {
        (MandateVault.Payment memory p,, bytes memory sig) = _authorize(10e6, bytes32(uint256(22)));
        p.to = stranger;
        vm.expectRevert(bytes("invalid signature"));
        _settle(p, sig);
    }

    function test_tokenRefusesSignatureFromAnotherKey() public {
        MandateVault.Payment memory p = _pay(10e6, bytes32(uint256(23)));
        vm.prank(agent);
        bytes32 digest = vault.authorizePayment(p);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(0xBAD, digest);
        vm.expectRevert(bytes("invalid signature"));
        _settle(p, abi.encodePacked(r, s, v));
    }

    function test_tokenRefusesEmptyOrShortSignature() public {
        (MandateVault.Payment memory p,,) = _authorize(10e6, bytes32(uint256(24)));
        vm.expectRevert(bytes("invalid signature"));
        _settle(p, "");
        vm.expectRevert(bytes("invalid signature"));
        _settle(p, hex"1234");
    }

    function test_cannotReplayAfterSettlement() public {
        (MandateVault.Payment memory p,, bytes memory sig) = _authorize(10e6, bytes32(uint256(25)));
        _settle(p, sig);
        vm.expectRevert(bytes("authorization used"));
        _settle(p, sig);
        assertEq(usdc.balanceOf(seller), 10e6);
    }

    function test_expiresAfterValidBefore() public {
        (MandateVault.Payment memory p,, bytes memory sig) = _authorize(10e6, bytes32(uint256(26)));
        vm.warp(p.validBefore);
        vm.expectRevert(bytes("authorization expired"));
        _settle(p, sig);
    }

    // ----------------------------------------------------------------- kill switches

    function test_revokeKillsPendingAuthorization() public {
        (MandateVault.Payment memory p, bytes32 digest, bytes memory sig) = _authorize(10e6, bytes32(uint256(30)));
        vm.prank(guardian);
        vault.revokeAgent(agent);
        vm.expectRevert(bytes("invalid signature"));
        _settle(p, sig);
        // re-granting does not resurrect it (epoch moved on)
        vm.startPrank(owner);
        vault.grantAgent(agent, uint64(block.timestamp + 1 days));
        vm.stopPrank();
        vm.expectRevert(bytes("invalid signature"));
        _settle(p, sig);
        assertEq(vault.isValidSignature(digest, sig), bytes4(0xffffffff));
    }

    function test_revokeWipesBudgetsAndPayees() public {
        vm.prank(owner);
        vault.revokeAgent(agent);
        vm.prank(owner);
        vault.grantAgent(agent, uint64(block.timestamp + 1 days));
        MandateVault.Payment memory p = _pay(1e6, bytes32(uint256(31)));
        vm.prank(agent);
        vm.expectRevert(MandateVault.PayeeNotAllowed.selector);
        vault.authorizePayment(p);
    }

    function test_pauseKillsPendingAuthorization() public {
        (MandateVault.Payment memory p,, bytes memory sig) = _authorize(10e6, bytes32(uint256(32)));
        vm.prank(guardian);
        vault.pause();
        vm.expectRevert(bytes("invalid signature"));
        _settle(p, sig);
        vm.prank(owner);
        vault.unpause();
        _settle(p, sig); // valid again once unpaused
        assertEq(usdc.balanceOf(seller), 10e6);
    }

    function test_agentCanRenounce() public {
        (MandateVault.Payment memory p,, bytes memory sig) = _authorize(10e6, bytes32(uint256(33)));
        vm.prank(agent);
        vault.renounceAgent();
        vm.expectRevert(bytes("invalid signature"));
        _settle(p, sig);
    }

    function test_guardianCannotUnpauseGrantOrWithdraw() public {
        vm.startPrank(guardian);
        vault.pause();
        vm.expectRevert();
        vault.unpause();
        vm.expectRevert();
        vault.grantAgent(stranger, uint64(block.timestamp + 1 days));
        vm.expectRevert();
        vault.withdraw(address(usdc), guardian, 1);
        vm.stopPrank();
    }

    function test_ownerWithdrawMakesPendingPaymentFailAtToken() public {
        (MandateVault.Payment memory p,, bytes memory sig) = _authorize(10e6, bytes32(uint256(34)));
        vm.prank(owner);
        vault.withdraw(address(usdc), owner, 500e6);
        vm.expectRevert(); // ERC20 insufficient balance
        _settle(p, sig);
    }

    // ----------------------------------------------------------------- cancel + refund

    function test_cancelRefundsBudgetAndInvalidates() public {
        (MandateVault.Payment memory p, bytes32 digest, bytes memory sig) = _authorize(40e6, bytes32(uint256(40)));
        assertEq(vault.getBudget(agent, address(usdc)).spentInWindow, 40e6);
        vm.prank(agent);
        vault.cancelPayment(digest);
        assertEq(vault.getBudget(agent, address(usdc)).spentInWindow, 0);
        assertEq(uint8(vault.paymentStatus(digest)), uint8(MandateVault.PaymentStatus.Cancelled));
        vm.expectRevert(bytes("invalid signature"));
        _settle(p, sig);
        vm.prank(agent);
        vm.expectRevert(MandateVault.AlreadyCancelled.selector);
        vault.cancelPayment(digest);
    }

    function test_cancelAfterSettlementReverts() public {
        (MandateVault.Payment memory p, bytes32 digest, bytes memory sig) = _authorize(40e6, bytes32(uint256(41)));
        _settle(p, sig);
        vm.prank(agent);
        vm.expectRevert(MandateVault.AlreadySettled.selector);
        vault.cancelPayment(digest);
    }

    function test_cancelAccessControl() public {
        (, bytes32 digest,) = _authorize(1e6, bytes32(uint256(42)));
        vm.prank(stranger);
        vm.expectRevert(MandateVault.NotAllowed.selector);
        vault.cancelPayment(digest);
        vm.prank(owner);
        vault.cancelPayment(digest);
    }

    function test_cancelUnknown() public {
        vm.expectRevert(MandateVault.UnknownApproval.selector);
        vault.cancelPayment(bytes32(uint256(99)));
    }

    function test_cancelDoesNotRefundAcrossWindows() public {
        (, bytes32 digest,) = _authorize(40e6, bytes32(uint256(43)));
        vm.warp(block.timestamp + PERIOD + 1);
        _authorize(10e6, bytes32(uint256(44))); // rolls the window to a new one, spent = 10
        vm.prank(agent);
        vault.cancelPayment(digest);
        assertEq(vault.getBudget(agent, address(usdc)).spentInWindow, 10e6);
    }

    function test_statusExpired() public {
        (MandateVault.Payment memory p, bytes32 digest,) = _authorize(1e6, bytes32(uint256(45)));
        vm.warp(p.validBefore);
        assertEq(uint8(vault.paymentStatus(digest)), uint8(MandateVault.PaymentStatus.Expired));
        assertEq(uint8(vault.paymentStatus(bytes32(uint256(777)))), uint8(MandateVault.PaymentStatus.None));
    }

    // ----------------------------------------------------------------- fallback spend()

    function test_spendFallbackRespectsPolicy() public {
        vm.startPrank(agent);
        vault.spend(address(usdc), seller, 30e6, keccak256("m"));
        assertEq(usdc.balanceOf(seller), 30e6);
        vm.expectRevert(abi.encodeWithSelector(MandateVault.ExceedsPerTxCap.selector, 60e6, PER_TX));
        vault.spend(address(usdc), seller, 60e6, 0);
        vm.expectRevert(MandateVault.PayeeNotAllowed.selector);
        vault.spend(address(usdc), stranger, 1e6, 0);
        vm.stopPrank();
    }

    function test_spendAndAuthorizeShareTheSameBudget() public {
        vm.prank(agent);
        vault.spend(address(usdc), seller, 50e6, 0);
        _authorize(50e6, bytes32(uint256(50)));
        MandateVault.Payment memory p = _pay(30e6, bytes32(uint256(51)));
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(MandateVault.ExceedsPeriodCap.selector, 130e6, PERIOD_CAP));
        vault.authorizePayment(p);
    }

    // ----------------------------------------------------------------- admin

    function test_onlyOwnerAdmin() public {
        vm.startPrank(stranger);
        vm.expectRevert();
        vault.grantAgent(stranger, uint64(block.timestamp + 1 days));
        vm.expectRevert();
        vault.setBudget(stranger, address(usdc), 1, 1, 1);
        vm.expectRevert();
        vault.setPayee(agent, stranger, true);
        vm.expectRevert();
        vault.setMaxAuthValidity(120);
        vm.stopPrank();
    }

    function test_setMaxAuthValidityBounds() public {
        vm.startPrank(owner);
        vm.expectRevert(MandateVault.InvalidValidity.selector);
        vault.setMaxAuthValidity(30);
        vault.setMaxAuthValidity(1 days);
        vm.stopPrank();
    }

    function test_spendableNow() public {
        (uint256 amt, uint64 end) = vault.spendableNow(agent, address(usdc));
        assertEq(amt, PER_TX);
        assertEq(end, block.timestamp + PERIOD);
        _authorize(50e6, bytes32(uint256(60)));
        _authorize(50e6, bytes32(uint256(61)));
        (amt,) = vault.spendableNow(agent, address(usdc));
        assertEq(amt, 20e6);
    }

    // ----------------------------------------------------------------- fuzz

    function testFuzz_neverExceedsCaps(uint256 value, bytes32 nonce) public {
        value = bound(value, 1, 1_000e6);
        MandateVault.Payment memory p = _pay(value, nonce);
        vm.prank(agent);
        try vault.authorizePayment(p) {
            assertLe(value, PER_TX);
            assertLe(vault.getBudget(agent, address(usdc)).spentInWindow, PERIOD_CAP);
        } catch {
            assertTrue(value > PER_TX);
        }
    }

    function testFuzz_onlyExactAuthorizationSettles(uint256 value, uint256 delta) public {
        value = bound(value, 1e6, PER_TX);
        delta = bound(delta, 1, 1e6);
        (MandateVault.Payment memory p,, bytes memory sig) = _authorize(value, bytes32(uint256(70)));
        p.value = value + delta;
        vm.expectRevert(bytes("invalid signature"));
        _settle(p, sig);
    }
}
