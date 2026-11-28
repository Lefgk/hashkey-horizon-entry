// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IEIP3009} from "./interfaces/IEIP3009.sol";

/// @title MandateVault
/// @notice A smart-contract wallet that an AI payment agent can use to pay through HSP (HashKey Settlement
///         Platform) while the owner's spending limits are enforced ON-CHAIN, not in the agent's code.
///
///         The vault is the *payer* of an EIP-3009 `transferWithAuthorization` (the x402 "exact" scheme HSP uses).
///         Before the agent signs a Payment Mandate it must call `authorizePayment`, which checks the owner's
///         policy (per-payment cap, per-period cap, payee allowlist, expiry, pause) and records the exact
///         EIP-712 digest. The token then asks this contract (EIP-1271 `isValidSignature`) whether that digest
///         is valid. If the agent skipped the check, changed any field, or was revoked or paused in between,
///         the answer is no and the token reverts. So a compromised or hallucinating agent cannot move more
///         than the policy allows, whatever its code does.
///
///         `spend()` is a plain capped transfer, kept as the fallback for gateways that cannot use a contract payer.
/// @dev    HACKATHON PROTOTYPE - NOT AUDITED. ERC-20 only. Rebuilt from the owner's earlier AgentSpendVault
///         prototype and extended with mandate authorizations, EIP-1271 and cancellation with budget refund.
contract MandateVault is Ownable2Step, Pausable, ReentrancyGuard, IERC1271 {
    using SafeERC20 for IERC20;

    bytes4 internal constant MAGIC = IERC1271.isValidSignature.selector; // 0x1626ba7e
    bytes4 internal constant INVALID = 0xffffffff;
    /// @dev keccak256("TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)")
    bytes32 public constant TRANSFER_WITH_AUTHORIZATION_TYPEHASH =
        0x7c7c6cdb67a18743f49ec6fa9b35f50d52ed05cbed4cc592e13b44501c1a2267;

    struct Agent {
        bool active; // false = revoked / never granted
        uint64 expiry; // the agent cannot act at or after this time
        uint32 epoch; // bumped on revoke: every old budget, allowlist entry and pending approval dies at once
    }

    struct Budget {
        uint128 perTxCap; // max per payment
        uint128 periodCap; // max per fixed window
        uint64 period; // window length in seconds
        uint64 windowStart;
        uint128 spentInWindow;
    }

    /// @notice What `authorizePayment` takes: the fields of the EIP-3009 authorization HSP asks the payer to sign.
    struct Payment {
        address token;
        address to;
        uint256 value;
        uint256 validAfter;
        uint256 validBefore;
        bytes32 nonce;
        bytes32 mandateId; // keccak256(HSP payment_request_id) - ties the on-chain record to the HSP order
    }

    struct Approval {
        address agent; // zero = no such approval
        uint32 epoch;
        uint64 validBefore;
        uint64 windowStart; // budget window the amount was charged to (for the refund on cancel)
        uint128 amount;
        address token;
        bytes32 nonce;
        bool cancelled;
    }

    enum PaymentStatus {
        None,
        Pending,
        Settled,
        Cancelled,
        Expired
    }

    /// @notice Longest an authorization may stay valid. HSP quotes expire within minutes; one hour is the ceiling.
    uint64 public maxAuthValidity = 1 hours;
    address public guardian;

    mapping(address agent => Agent) public agents;
    mapping(bytes32 key => Budget) internal _budgets; // key = keccak(agent, epoch, token)
    mapping(bytes32 key => bool) internal _payeeAllowed; // key = keccak(agent, epoch, payee)
    mapping(bytes32 digest => Approval) public approvals;

    event Deposited(address indexed from, address indexed token, uint256 amount);
    event Withdrawn(address indexed to, address indexed token, uint256 amount);
    event GuardianSet(address indexed guardian);
    event MaxAuthValiditySet(uint64 seconds_);
    event AgentGranted(address indexed agent, uint64 expiry, uint32 epoch);
    event AgentRevoked(address indexed agent, address indexed by, uint32 newEpoch);
    event BudgetSet(address indexed agent, address indexed token, uint128 perTxCap, uint128 periodCap, uint64 period);
    event BudgetRemoved(address indexed agent, address indexed token);
    event PayeeSet(address indexed agent, address indexed payee, bool allowed);
    event PaymentAuthorized(
        address indexed agent,
        address indexed token,
        address indexed to,
        uint256 value,
        bytes32 mandateId,
        bytes32 nonce,
        bytes32 digest,
        uint256 spentInWindow,
        uint64 validBefore
    );
    event PaymentCancelled(bytes32 indexed digest, address indexed by, bool budgetRestored);
    event Spent(address indexed agent, address indexed token, address indexed to, uint256 amount, bytes32 memo);

    error NotAgent();
    error AgentExpired();
    error NoBudget();
    error PayeeNotAllowed();
    error ExceedsPerTxCap(uint256 amount, uint256 cap);
    error ExceedsPeriodCap(uint256 wouldSpend, uint256 cap);
    error InvalidBudget();
    error InvalidExpiry();
    error InvalidValidity();
    error ZeroAddress();
    error ZeroAmount();
    error NotAllowed();
    error AlreadyAuthorized();
    error UnknownApproval();
    error AlreadyCancelled();
    error AlreadySettled();

    modifier onlyOwnerOrGuardian() {
        if (msg.sender != owner() && msg.sender != guardian) revert NotAllowed();
        _;
    }

    constructor(address initialOwner) Ownable(initialOwner) {}

    // ------------------------------------------------------------------ funding

    function deposit(address token, uint256 amount) external nonReentrant {
        if (token == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        uint256 before = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        emit Deposited(msg.sender, token, IERC20(token).balanceOf(address(this)) - before);
    }

    /// @notice Owner pulls funds back, always, even while paused. Pending authorizations then simply fail at the token.
    function withdraw(address token, address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        IERC20(token).safeTransfer(to, amount);
        emit Withdrawn(to, token, amount);
    }

    // ------------------------------------------------------------------ owner policy

    function setGuardian(address newGuardian) external onlyOwner {
        guardian = newGuardian;
        emit GuardianSet(newGuardian);
    }

    function setMaxAuthValidity(uint64 seconds_) external onlyOwner {
        if (seconds_ < 60 || seconds_ > 1 days) revert InvalidValidity();
        maxAuthValidity = seconds_;
        emit MaxAuthValiditySet(seconds_);
    }

    function grantAgent(address agent, uint64 expiry) external onlyOwner {
        if (agent == address(0)) revert ZeroAddress();
        if (expiry <= block.timestamp) revert InvalidExpiry();
        Agent storage a = agents[agent];
        a.active = true;
        a.expiry = expiry;
        emit AgentGranted(agent, expiry, a.epoch);
    }

    function setBudget(address agent, address token, uint128 perTxCap, uint128 periodCap, uint64 period)
        external
        onlyOwner
    {
        if (agent == address(0) || token == address(0)) revert ZeroAddress();
        if (perTxCap == 0 || periodCap == 0 || period == 0 || perTxCap > periodCap) revert InvalidBudget();
        Budget storage b = _budgets[_key(agent, agents[agent].epoch, token)];
        if (b.period != period) {
            b.period = period;
            b.windowStart = uint64(block.timestamp);
            b.spentInWindow = 0;
        }
        b.perTxCap = perTxCap;
        b.periodCap = periodCap;
        emit BudgetSet(agent, token, perTxCap, periodCap, period);
    }

    function removeBudget(address agent, address token) external onlyOwner {
        delete _budgets[_key(agent, agents[agent].epoch, token)];
        emit BudgetRemoved(agent, token);
    }

    function setPayee(address agent, address payee, bool allowed) external onlyOwner {
        if (payee == address(0)) revert ZeroAddress();
        _payeeAllowed[_key(agent, agents[agent].epoch, payee)] = allowed;
        emit PayeeSet(agent, payee, allowed);
    }

    /// @notice Kill switch for one agent. Wipes its budgets, allowlist AND any pending payment authorization.
    function revokeAgent(address agent) external onlyOwnerOrGuardian {
        _revoke(agent);
    }

    /// @notice An agent can give up its own access, e.g. when its key leaks.
    function renounceAgent() external {
        if (!agents[msg.sender].active) revert NotAgent();
        _revoke(msg.sender);
    }

    function pause() external onlyOwnerOrGuardian {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    // ------------------------------------------------------------------ agent: mandate authorizations

    /// @notice Called by the agent right before it signs the HSP Payment Mandate. Charges the budget and records the
    ///         digest of the EIP-3009 authorization that the token will later ask this vault to validate.
    /// @return digest the EIP-712 digest the agent must sign (with its own key) for `isValidSignature`.
    function authorizePayment(Payment calldata p) external whenNotPaused nonReentrant returns (bytes32 digest) {
        Agent memory a = _requireActiveAgent(msg.sender);
        if (p.value == 0) revert ZeroAmount();
        if (!_payeeAllowed[_key(msg.sender, a.epoch, p.to)]) revert PayeeNotAllowed();
        if (p.validBefore <= block.timestamp || p.validBefore > block.timestamp + maxAuthValidity) {
            revert InvalidValidity();
        }

        Budget storage b = _charge(msg.sender, a.epoch, p.token, p.value);

        digest = authorizationDigest(p.token, p.to, p.value, p.validAfter, p.validBefore, p.nonce);
        if (approvals[digest].agent != address(0)) revert AlreadyAuthorized();
        approvals[digest] = Approval({
            agent: msg.sender,
            epoch: a.epoch,
            validBefore: uint64(p.validBefore),
            windowStart: b.windowStart,
            amount: uint128(p.value),
            token: p.token,
            nonce: p.nonce,
            cancelled: false
        });

        emit PaymentAuthorized(
            msg.sender, p.token, p.to, p.value, p.mandateId, p.nonce, digest, b.spentInWindow, uint64(p.validBefore)
        );
    }

    /// @notice Abort an authorization that has not been settled (HSP quote expired, order cancelled, change of mind).
    ///         The digest stops validating and, if the budget window has not rolled over, the amount is refunded.
    function cancelPayment(bytes32 digest) external {
        Approval storage ap = approvals[digest];
        if (ap.agent == address(0)) revert UnknownApproval();
        if (msg.sender != ap.agent && msg.sender != owner() && msg.sender != guardian) revert NotAllowed();
        if (ap.cancelled) revert AlreadyCancelled();
        if (IEIP3009(ap.token).authorizationState(address(this), ap.nonce)) revert AlreadySettled();
        ap.cancelled = true;

        bool restored;
        Budget storage b = _budgets[_key(ap.agent, ap.epoch, ap.token)];
        if (agents[ap.agent].epoch == ap.epoch && b.period != 0 && b.windowStart == ap.windowStart
                && b.spentInWindow >= ap.amount) {
            b.spentInWindow -= ap.amount;
            restored = true;
        }
        emit PaymentCancelled(digest, msg.sender, restored);
    }

    /// @notice EIP-1271. Valid only if: (1) `authorizePayment` recorded this exact digest, (2) it was not cancelled
    ///         or expired, (3) the vault is not paused, (4) the agent is still active in the same epoch, and
    ///         (5) `signature` is that agent's own ECDSA signature over the digest.
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        Approval storage ap = approvals[hash];
        if (ap.agent == address(0) || ap.cancelled || paused() || block.timestamp >= ap.validBefore) return INVALID;
        Agent storage a = agents[ap.agent];
        if (!a.active || a.epoch != ap.epoch || block.timestamp >= a.expiry) return INVALID;
        if (signature.length != 65) return INVALID;
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(hash, signature);
        if (err != ECDSA.RecoverError.NoError || signer != ap.agent) return INVALID;
        return MAGIC;
    }

    // ------------------------------------------------------------------ agent: fallback transfer

    /// @notice Capped direct transfer (no HSP). Use it as a fallback: the payee must be allowlisted for the agent.
    function spend(address token, address to, uint256 amount, bytes32 memo) external whenNotPaused nonReentrant {
        Agent memory a = _requireActiveAgent(msg.sender);
        if (amount == 0) revert ZeroAmount();
        if (!_payeeAllowed[_key(msg.sender, a.epoch, to)]) revert PayeeNotAllowed();
        _charge(msg.sender, a.epoch, token, amount);
        emit Spent(msg.sender, token, to, amount, memo);
        IERC20(token).safeTransfer(to, amount);
    }

    // ------------------------------------------------------------------ views

    /// @notice The EIP-712 digest of the EIP-3009 authorization, with this vault as `from`.
    function authorizationDigest(
        address token,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce
    ) public view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(TRANSFER_WITH_AUTHORIZATION_TYPEHASH, address(this), to, value, validAfter, validBefore, nonce)
        );
        return keccak256(abi.encodePacked("\x19\x01", IEIP3009(token).DOMAIN_SEPARATOR(), structHash));
    }

    function paymentStatus(bytes32 digest) external view returns (PaymentStatus) {
        Approval storage ap = approvals[digest];
        if (ap.agent == address(0)) return PaymentStatus.None;
        if (ap.cancelled) return PaymentStatus.Cancelled;
        if (IEIP3009(ap.token).authorizationState(address(this), ap.nonce)) return PaymentStatus.Settled;
        if (block.timestamp >= ap.validBefore) return PaymentStatus.Expired;
        return PaymentStatus.Pending;
    }

    function getBudget(address agent, address token) external view returns (Budget memory) {
        return _budgets[_key(agent, agents[agent].epoch, token)];
    }

    function isPayeeAllowed(address agent, address payee) external view returns (bool) {
        return _payeeAllowed[_key(agent, agents[agent].epoch, payee)];
    }

    /// @notice The most the agent could authorize in one payment right now, and when its window resets.
    function spendableNow(address agent, address token) external view returns (uint256 amount, uint64 windowEnd) {
        Agent memory a = agents[agent];
        Budget memory b = _budgets[_key(agent, a.epoch, token)];
        if (b.period == 0) return (0, 0);
        (uint64 ws, uint128 spent) = _currentWindow(b);
        windowEnd = ws + b.period;
        if (!a.active || block.timestamp >= a.expiry || paused()) return (0, windowEnd);
        uint256 left = b.periodCap > spent ? b.periodCap - spent : 0;
        amount = left < b.perTxCap ? left : b.perTxCap;
        uint256 bal = IERC20(token).balanceOf(address(this));
        if (bal < amount) amount = bal;
    }

    // ------------------------------------------------------------------ internal

    function _requireActiveAgent(address who) internal view returns (Agent memory a) {
        a = agents[who];
        if (!a.active) revert NotAgent();
        if (block.timestamp >= a.expiry) revert AgentExpired();
    }

    function _charge(address agent, uint32 epoch, address token, uint256 amount) internal returns (Budget storage b) {
        b = _budgets[_key(agent, epoch, token)];
        if (b.period == 0) revert NoBudget();
        if (amount > b.perTxCap) revert ExceedsPerTxCap(amount, b.perTxCap);
        _roll(b);
        uint256 wouldSpend = uint256(b.spentInWindow) + amount;
        if (wouldSpend > b.periodCap) revert ExceedsPeriodCap(wouldSpend, b.periodCap);
        b.spentInWindow = uint128(wouldSpend);
    }

    function _key(address agent, uint32 epoch, address x) internal pure returns (bytes32) {
        return keccak256(abi.encode(agent, epoch, x));
    }

    function _currentWindow(Budget memory b) internal view returns (uint64 ws, uint128 spent) {
        ws = b.windowStart;
        spent = b.spentInWindow;
        if (block.timestamp >= uint256(ws) + b.period) {
            uint256 elapsed = (block.timestamp - ws) / b.period;
            ws = uint64(uint256(ws) + elapsed * b.period);
            spent = 0;
        }
    }

    function _roll(Budget storage b) internal {
        (uint64 ws, uint128 spent) = _currentWindow(b);
        if (ws != b.windowStart) {
            b.windowStart = ws;
            b.spentInWindow = spent;
        }
    }

    function _revoke(address agent) internal {
        Agent storage a = agents[agent];
        a.active = false;
        a.expiry = 0;
        unchecked {
            a.epoch += 1;
        }
        emit AgentRevoked(agent, msg.sender, a.epoch);
    }
}
