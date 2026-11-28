// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice The slice of Circle's FiatToken v2 / EIP-3009 interface that MandateVault needs.
///         HSK Chain's bridged USDC (0x054e...8D0a) and the HSP testnet USDC (0x8FE3...53c6) both expose it.
interface IEIP3009 {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function authorizationState(address authorizer, bytes32 nonce) external view returns (bool);

    /// @dev The `bytes signature` overload (FiatToken v2.2+). It verifies contract signers through EIP-1271,
    ///      which is how a MandateVault pays: the vault is the `from` address.
    function transferWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes memory signature
    ) external;
}
