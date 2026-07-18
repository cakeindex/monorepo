// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Encoding helpers for the canonical HyperCore CoreWriter actions used by CAKE.
library CoreWriterActions {
    bytes4 internal constant LIMIT_ORDER_HEADER = 0x01000001;
    bytes4 internal constant CANCEL_BY_CLOID_HEADER = 0x0100000b;

    uint8 internal constant TIF_IOC = 3;

    function limitOrder(
        uint32 asset,
        bool isBuy,
        uint64 limitPx,
        uint64 size,
        bool reduceOnly,
        uint128 cloid
    ) internal pure returns (bytes memory) {
        return abi.encodePacked(
            LIMIT_ORDER_HEADER, abi.encode(asset, isBuy, limitPx, size, reduceOnly, TIF_IOC, cloid)
        );
    }

    function cancelByCloid(uint32 asset, uint128 cloid) internal pure returns (bytes memory) {
        return abi.encodePacked(CANCEL_BY_CLOID_HEADER, abi.encode(asset, cloid));
    }
}

