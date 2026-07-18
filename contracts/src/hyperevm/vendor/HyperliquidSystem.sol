// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title Official Hyperliquid system addresses used by CAKE
/// @notice This is the narrow address subset copied from Hyperliquid's official
/// `L1Read.sol`; see `vendor/hyperliquid/UPSTREAM.md` for pinned provenance.
library HyperliquidPrecompiles {
    /// @notice Reads a user's HyperCore spot-token balance.
    address internal constant SPOT_BALANCE = 0x0000000000000000000000000000000000000801;
    /// @notice Reads withdrawable default-perp collateral.
    address internal constant WITHDRAWABLE = 0x0000000000000000000000000000000000000803;
    /// @notice Reads a perp mark price.
    address internal constant MARK_PRICE = 0x0000000000000000000000000000000000000806;
    /// @notice Reads a perp oracle price.
    address internal constant ORACLE_PRICE = 0x0000000000000000000000000000000000000807;
    /// @notice Reads a spot mid price.
    address internal constant SPOT_PRICE = 0x0000000000000000000000000000000000000808;
    /// @notice Reads the HyperCore L1 block number represented by the EVM snapshot.
    address internal constant L1_BLOCK_NUMBER = 0x0000000000000000000000000000000000000809;
    /// @notice Reads perp asset metadata.
    address internal constant PERP_ASSET_INFO = 0x000000000000000000000000000000000000080a;
    /// @notice Reads spot market metadata.
    address internal constant SPOT_INFO = 0x000000000000000000000000000000000000080b;
    /// @notice Reads spot token metadata.
    address internal constant TOKEN_INFO = 0x000000000000000000000000000000000000080C;
    /// @notice Reads a perp-dex account margin summary.
    address internal constant ACCOUNT_MARGIN_SUMMARY = 0x000000000000000000000000000000000000080F;
    /// @notice Reads a uint32-indexed perp position; this supersedes legacy `0x0800`.
    address internal constant POSITION = 0x0000000000000000000000000000000000000813;
}

/// @title Official HyperCore write-system ABI
/// @notice Exact narrow ABI copied from Hyperliquid's official `CoreWriter.sol`.
interface IHyperliquidCoreWriter {
    /// @notice Emitted when an EVM caller queues an action for later HyperCore processing.
    /// @param user HyperCore identity that will own the queued action.
    /// @param data Versioned, action-specific payload.
    event RawAction(address indexed user, bytes data);

    /// @notice Queues a raw action; successful return does not mean HyperCore executed it.
    /// @param data Version byte, three-byte action identifier, and ABI-encoded action fields.
    function sendRawAction(bytes calldata data) external;
}

