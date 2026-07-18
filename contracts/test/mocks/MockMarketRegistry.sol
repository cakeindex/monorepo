// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { IMarketRegistry } from "../../src/interfaces/IMarketRegistry.sol";

contract MockMarketRegistry is IMarketRegistry {
    uint64 public version = 1;
    bytes32 public configurationHash = keccak256("CAKE_TEST_REGISTRY");
    uint32[] internal _dexes;
    Market[] internal _markets;

    function setMetadata(uint64 version_, bytes32 configurationHash_) external {
        version = version_;
        configurationHash = configurationHash_;
    }

    function addPerpDex(uint32 dex) external {
        _dexes.push(dex);
    }

    function addMarket(uint32 assetId, uint32 perpDexIndex, uint8 szDecimals) external {
        _markets.push(Market(assetId, perpDexIndex, szDecimals));
    }

    function clearMarkets() external {
        delete _markets;
    }

    function perpDexCount() external view returns (uint256) {
        return _dexes.length;
    }

    function perpDexAt(uint256 index) external view returns (uint32) {
        return _dexes[index];
    }

    function marketCount() external view returns (uint256) {
        return _markets.length;
    }

    function marketAt(uint256 index) external view returns (Market memory) {
        return _markets[index];
    }
}

