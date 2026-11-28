// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MandateVault} from "../../src/MandateVault.sol";
import {IEIP3009} from "../../src/interfaces/IEIP3009.sol";

interface IFiat {
    function masterMinter() external view returns (address);
    function configureMinter(address minter, uint256 allowance) external returns (bool);
    function mint(address to, uint256 amount) external returns (bool);
    function balanceOf(address) external view returns (uint256);
    function name() external view returns (string memory);
}

/// @notice Runs the vault against the REAL USDC on HSK Chain (mainnet 177 and testnet 133), on a LOCAL fork only:
///         nothing is broadcast. It proves the real token accepts a contract payer through EIP-1271.
///         Run:  HSK_FORK=1 forge test --match-path test/fork/HskFork.t.sol -vv
abstract contract HskForkBase is Test {
    address USDC;
    string rpcAlias;
    string expectedName;
    MandateVault vault;
    address owner = makeAddr("owner");
    address seller = makeAddr("seller");
    uint256 agentKey = 0xA11CE;
    address agent;

    function setUp() public {
        if (!vm.envOr("HSK_FORK", false)) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(vm.rpcUrl(rpcAlias));
        agent = vm.addr(agentKey);
        vault = new MandateVault(owner);

        // Fork-only funding: impersonate the token's masterMinter to mint to the vault. Nothing real is touched.
        address mm = IFiat(USDC).masterMinter();
        vm.prank(mm);
        IFiat(USDC).configureMinter(address(this), 1_000e6);
        IFiat(USDC).mint(address(vault), 500e6);

        vm.startPrank(owner);
        vault.grantAgent(agent, uint64(block.timestamp + 30 days));
        vault.setBudget(agent, USDC, 50e6, 120e6, 1 days);
        vault.setPayee(agent, seller, true);
        vm.stopPrank();
    }

    function test_realUsdcAcceptsVaultAsPayer() public {
        assertEq(IFiat(USDC).name(), expectedName);
        MandateVault.Payment memory p = MandateVault.Payment({
            token: USDC,
            to: seller,
            value: 12_340_000,
            validAfter: 0,
            validBefore: block.timestamp + 10 minutes,
            nonce: keccak256("fork-nonce-1"),
            mandateId: keccak256("PAY-REQ-FORK")
        });
        vm.prank(agent);
        bytes32 digest = vault.authorizePayment(p);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentKey, digest);

        // The gateway (any address) submits the EIP-3009 transfer; the token calls vault.isValidSignature (EIP-1271).
        IEIP3009(USDC).transferWithAuthorization(
            address(vault), seller, p.value, p.validAfter, p.validBefore, p.nonce, abi.encodePacked(r, s, v)
        );
        assertEq(IFiat(USDC).balanceOf(seller), 12_340_000);
        assertEq(uint8(vault.paymentStatus(digest)), uint8(MandateVault.PaymentStatus.Settled));
    }

    function test_realUsdcRefusesUnauthorizedAmount() public {
        MandateVault.Payment memory p = MandateVault.Payment({
            token: USDC,
            to: seller,
            value: 5e6,
            validAfter: 0,
            validBefore: block.timestamp + 10 minutes,
            nonce: keccak256("fork-nonce-2"),
            mandateId: bytes32(0)
        });
        vm.prank(agent);
        bytes32 digest = vault.authorizePayment(p);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentKey, digest);
        vm.expectRevert();
        IEIP3009(USDC).transferWithAuthorization(
            address(vault), seller, 49e6, p.validAfter, p.validBefore, p.nonce, abi.encodePacked(r, s, v)
        );
        assertEq(IFiat(USDC).balanceOf(seller), 0);
    }
}

/// HSK Chain mainnet (177): "Bridged USDC" v2.
contract HskMainnetForkTest is HskForkBase {
    constructor() {
        USDC = 0x054ed45810DbBAb8B27668922D110669c9D88D0a;
        rpcAlias = "hsk_mainnet";
        expectedName = "Bridged USDC";
    }
}

/// HSK Chain testnet (133): the "USD Coin" v2 sandbox token that HSP QA lists.
contract HskTestnetForkTest is HskForkBase {
    constructor() {
        USDC = 0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6;
        rpcAlias = "hsk_testnet";
        expectedName = "USD Coin";
    }
}
