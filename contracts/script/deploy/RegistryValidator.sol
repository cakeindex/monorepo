// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { CanonicalDeploymentAssets } from "./CanonicalDeploymentAssets.sol";
import { DeploymentTypes } from "./DeploymentTypes.sol";
import { ICanonicalAssetRegistry } from "./interfaces/ICanonicalAssetRegistry.sol";

/// @notice Verifies the sibling-owned registry rather than trusting successful construction alone.
library RegistryValidator {
    error AssetCountMismatch(uint256 actual, uint256 expected);
    error AssetKeyMismatch(uint16 id, bytes32 actual, bytes32 expected);
    error AssetMismatch(uint16 id, bytes32 actual, bytes32 expected);
    error DirectGetterMismatch(uint16 id, bytes32 field);
    error ExposureMismatch(uint8 layer, uint256 gross, int256 net, uint256 expectedGross, int256 expectedNet);
    error InvalidRegistryAdmin(address actual, address expected);
    error InvalidRegistryChain(uint256 actual, uint256 expected);
    error InvalidRegistryManifestRoot(bytes32 actual, bytes32 expected);
    error InvalidRegistryMetadataSource(bytes32 actual, bytes32 expected);
    error InvalidVenueSymbol(uint16 id, string actual, string expected);
    error LookupMismatch(uint16 id, bytes32 field, uint16 actual);
    error RegistryStringMismatch(bytes32 field, string actual, string expected);
    error RegistryUintMismatch(bytes32 field, uint256 actual, uint256 expected);

    function validate(address registryAddress, address expectedAdmin, uint256 expectedChainId)
        internal
        view
        returns (bytes32 assetConfigHash)
    {
        ICanonicalAssetRegistry registry = ICanonicalAssetRegistry(registryAddress);
        if (registry.admin() != expectedAdmin) revert InvalidRegistryAdmin(registry.admin(), expectedAdmin);
        if (registry.deploymentChainId() != expectedChainId) {
            revert InvalidRegistryChain(registry.deploymentChainId(), expectedChainId);
        }
        if (registry.manifestRoot() != CanonicalDeploymentAssets.MANIFEST_ROOT) {
            revert InvalidRegistryManifestRoot(registry.manifestRoot(), CanonicalDeploymentAssets.MANIFEST_ROOT);
        }
        if (registry.sourceMetadataSha256() != CanonicalDeploymentAssets.SOURCE_METADATA_SHA256) {
            revert InvalidRegistryMetadataSource(
                registry.sourceMetadataSha256(), CanonicalDeploymentAssets.SOURCE_METADATA_SHA256
            );
        }
        _requireRegistryUint("updateDelay", registry.updateDelay(), 48 hours);
        _requireRegistryUint("perpDexIndex", registry.perpDexIndex(), 1);
        _requireRegistryUint("universeLength", registry.universeLength(), 102);
        _requireRegistryUint("collateralToken", registry.collateralToken(), 0);
        _requireRegistryString("dexName", registry.dexName(), "xyz");
        _requireRegistryString("venuePrefix", registry.venuePrefix(), "xyz:");

        DeploymentTypes.AssetConfig[] memory expectedAssets = CanonicalDeploymentAssets.all();
        uint256 count = registry.assetCount();
        if (count != expectedAssets.length) revert AssetCountMismatch(count, expectedAssets.length);

        for (uint16 i; i < expectedAssets.length; ++i) {
            ICanonicalAssetRegistry.Asset memory actual = registry.getAsset(i);
            DeploymentTypes.AssetConfig memory normalized = _normalize(actual);
            bytes32 actualHash = DeploymentTypes.hashAsset(normalized);
            bytes32 expectedHash = DeploymentTypes.hashAsset(expectedAssets[i]);
            if (actualHash != expectedHash) revert AssetMismatch(i, actualHash, expectedHash);

            string memory expectedVenueSymbol = expectedAssets[i].venueSymbol;
            if (keccak256(bytes(actual.venueSymbol)) != keccak256(bytes(expectedVenueSymbol))) {
                revert InvalidVenueSymbol(i, actual.venueSymbol, expectedVenueSymbol);
            }
            bytes32 expectedKey = keccak256(abi.encode(expectedAssets[i].perpDexIndex, expectedVenueSymbol));
            if (actual.key != expectedKey) revert AssetKeyMismatch(i, actual.key, expectedKey);
            if (registry.assetKey(expectedAssets[i].perpDexIndex, expectedVenueSymbol) != expectedKey) {
                revert AssetKeyMismatch(
                    i, registry.assetKey(expectedAssets[i].perpDexIndex, expectedVenueSymbol), expectedKey
                );
            }
            _requireLookup(i, "key", registry.idForKey(expectedKey));
            _requireLookup(i, "symbol", registry.idForSymbol(expectedAssets[i].symbol));
            _requireLookup(i, "venueSymbol", registry.idForVenueSymbol(expectedVenueSymbol));
            _requireLookup(i, "perpIndex", registry.idForPerpIndex(expectedAssets[i].perpIndex));
            _requireLookup(i, "readPerpIndex", registry.idForReadPerpIndex(expectedAssets[i].readPerpIndex));
            if (registry.actionAssetId(i) != expectedAssets[i].actionAssetId) {
                revert DirectGetterMismatch(i, "actionAssetId");
            }
            if (registry.targetWeightBps(i) != expectedAssets[i].initialTargetWeightBps) {
                revert DirectGetterMismatch(i, "targetWeightBps");
            }
        }
        (uint64 totalGross, int64 totalNet) = registry.totalExposureBps();
        if (totalGross != DeploymentTypes.BPS || totalNet != int64(uint64(DeploymentTypes.BPS))) {
            revert ExposureMismatch(
                type(uint8).max, totalGross, totalNet, DeploymentTypes.BPS, int64(uint64(DeploymentTypes.BPS))
            );
        }
        for (uint8 layer; layer < 5; ++layer) {
            (uint64 layerGross, int64 layerNet) = registry.layerExposureBps(layer);
            if (layerGross != 2_000 || layerNet != 2_000) {
                revert ExposureMismatch(layer, layerGross, layerNet, 2_000, 2_000);
            }
        }
        assetConfigHash = DeploymentTypes.hashAssets(expectedAssets);
    }

    function _requireLookup(uint16 expected, bytes32 field, uint16 actual) private pure {
        if (actual != expected) revert LookupMismatch(expected, field, actual);
    }

    function _requireRegistryUint(bytes32 field, uint256 actual, uint256 expected) private pure {
        if (actual != expected) revert RegistryUintMismatch(field, actual, expected);
    }

    function _requireRegistryString(bytes32 field, string memory actual, string memory expected) private pure {
        if (keccak256(bytes(actual)) != keccak256(bytes(expected))) {
            revert RegistryStringMismatch(field, actual, expected);
        }
    }

    function _normalize(ICanonicalAssetRegistry.Asset memory actual)
        private
        pure
        returns (DeploymentTypes.AssetConfig memory normalized)
    {
        normalized = DeploymentTypes.AssetConfig({
            id: actual.id,
            layer: actual.layer,
            perpDexIndex: actual.perpDexIndex,
            perpIndex: actual.perpIndex,
            readPerpIndex: actual.readPerpIndex,
            actionAssetId: actual.actionAssetId,
            marginTableId: actual.marginTableId,
            sizeDecimals: actual.sizeDecimals,
            maxPriceDecimals: actual.maxPriceDecimals,
            venueMaxLeverage: actual.venueMaxLeverage,
            marginMode: actual.marginMode,
            onlyIsolated: actual.onlyIsolated,
            isDelisted: actual.isDelisted,
            displayName: actual.displayName,
            symbol: actual.symbol,
            venueSymbol: actual.venueSymbol,
            initialTargetWeightBps: actual.targetWeightBps,
            maxAbsWeightBps: actual.risk.maxAbsWeightBps,
            minLeverageBps: actual.risk.minLeverageBps,
            maxLeverageBps: actual.risk.maxLeverageBps,
            maxSlippageBps: actual.risk.maxSlippageBps,
            enabled: actual.risk.enabled
        });
    }
}
