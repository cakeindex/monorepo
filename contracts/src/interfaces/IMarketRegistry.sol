// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Minimal read surface required from the issue #5 market registry.
interface IMarketRegistry {
    struct Market {
        /// @dev HyperCore's global uint32 perp ID, including HIP-3 IDs above uint16.
        uint32 assetId;
        /// @dev Clearinghouse/Dex index accepted by accountMarginSummary.
        uint32 perpDexIndex;
        /// @dev HyperCore size decimals. Valid perp values are 0 through 6.
        uint8 szDecimals;
    }

    function version() external view returns (uint64);

    function configurationHash() external view returns (bytes32);

    function perpDexCount() external view returns (uint256);

    function perpDexAt(uint256 index) external view returns (uint32);

    function marketCount() external view returns (uint256);

    function marketAt(uint256 index) external view returns (Market memory);
}

