// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Narrow, mockable wrapper around the canonical HyperCore read precompiles.
/// @dev Position sizes use the market's native 10^szDecimals units. Prices use HyperCore's
///      native read precision and must be normalized before being sent to CoreWriter.
interface IHyperCoreRead {
    function coreUserExists(address user) external view returns (bool exists);

    function position(address user, uint32 asset) external view returns (int64 szi);

    function oraclePx(uint32 asset) external view returns (uint64 price);

    function bbo(uint32 asset) external view returns (uint64 bid, uint64 ask);

    function l1BlockNumber() external view returns (uint64 blockNumber);

    function perpSzDecimals(uint32 asset) external view returns (uint8 szDecimals);
}
