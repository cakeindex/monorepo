// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { CanonicalAssets } from "../generated/CanonicalAssets.sol";
import { AssetRegistry } from "./AssetRegistry.sol";
import { AssetRegistryTypes as T } from "./AssetRegistryTypes.sol";

/// @title Canonical Five Layer Cake Asset Registry
/// @notice Mainnet registry generated from the checked HyperCore XYZ metadata manifest.
contract CakeAssetRegistry is AssetRegistry {
    uint256 public constant DEPLOYMENT_CHAIN_ID = 999;
    uint16 public constant CANONICAL_ASSET_COUNT = 68;
    uint48 public constant CANONICAL_UPDATE_DELAY = 48 hours;

    error CanonicalLayerMismatch(uint16 id, T.Layer actual, T.Layer expected);

    constructor(address admin_)
        AssetRegistry(
            admin_,
            DEPLOYMENT_CHAIN_ID,
            CANONICAL_UPDATE_DELAY,
            CanonicalAssets.DEX_NAME,
            CanonicalAssets.VENUE_PREFIX,
            CanonicalAssets.PERP_DEX_INDEX,
            CanonicalAssets.UNIVERSE_LENGTH,
            CanonicalAssets.COLLATERAL_TOKEN,
            CanonicalAssets.MANIFEST_ROOT,
            CanonicalAssets.SOURCE_METADATA_SHA256,
            CanonicalAssets.all()
        )
    {
        if (_assets.length != CANONICAL_ASSET_COUNT) {
            revert AssetCountMismatch(_assets.length, CANONICAL_ASSET_COUNT);
        }
        _requireLayerRange(0, 6, T.Layer.ENERGY);
        _requireLayerRange(6, 27, T.Layer.CHIPS);
        _requireLayerRange(27, 45, T.Layer.INFRASTRUCTURE);
        _requireLayerRange(45, 54, T.Layer.MODELS);
        _requireLayerRange(54, 68, T.Layer.APPLICATIONS);
    }

    function _requireLayerRange(uint16 start, uint16 end, T.Layer expected) private view {
        for (uint16 id = start; id < end; ++id) {
            T.Layer actual = _assets[id].layer;
            if (actual != expected) revert CanonicalLayerMismatch(id, actual, expected);
        }
    }
}
