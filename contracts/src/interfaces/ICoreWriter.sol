// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Hyperliquid's HyperEVM-to-HyperCore system contract.
/// @dev The immediate caller is the account on whose behalf HyperCore processes the action.
///      See https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore
interface ICoreWriter {
    /// @notice Emits an encoded action for asynchronous processing by HyperCore.
    /// @param data Version byte, three-byte big-endian action identifier, then ABI-encoded action fields.
    function sendRawAction(bytes calldata data) external;
}

