// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Narrow read interface to the canonical registry delivered by blocked issue #5.
/// @dev The tuple layout intentionally mirrors that registry's public `getAsset(uint16)` ABI.
interface ICanonicalAssetRegistry {
    struct RiskParameters {
        uint16 maxAbsWeightBps;
        uint32 minLeverageBps;
        uint32 maxLeverageBps;
        uint16 maxSlippageBps;
        bool enabled;
    }

    struct Asset {
        bytes32 key;
        uint16 id;
        uint8 layer;
        uint8 perpDexIndex;
        uint16 perpIndex;
        uint32 readPerpIndex;
        uint32 actionAssetId;
        uint32 marginTableId;
        uint8 sizeDecimals;
        uint8 maxPriceDecimals;
        uint8 venueMaxLeverage;
        uint8 marginMode;
        bool onlyIsolated;
        bool isDelisted;
        string displayName;
        string symbol;
        string venueSymbol;
        RiskParameters risk;
        int32 targetWeightBps;
    }

    function admin() external view returns (address);
    function actionAssetId(uint16 id) external view returns (uint32);
    function assetKey(uint8 dexIndex, string calldata venueSymbol) external pure returns (bytes32);
    function assetCount() external view returns (uint16);
    function collateralToken() external view returns (uint64);
    function dexName() external view returns (string memory);
    function deploymentChainId() external view returns (uint256);
    function getAsset(uint16 id) external view returns (Asset memory asset);
    function idForKey(bytes32 key) external view returns (uint16);
    function idForPerpIndex(uint16 perpIndex) external view returns (uint16);
    function idForReadPerpIndex(uint32 readPerpIndex) external view returns (uint16);
    function idForSymbol(string calldata symbol) external view returns (uint16);
    function idForVenueSymbol(string calldata venueSymbol) external view returns (uint16);
    function layerExposureBps(uint8 layer) external view returns (uint64 gross, int64 net);
    function manifestRoot() external view returns (bytes32);
    function perpDexIndex() external view returns (uint8);
    function sourceMetadataSha256() external view returns (bytes32);
    function targetWeightBps(uint16 id) external view returns (int32);
    function totalExposureBps() external view returns (uint64 gross, int64 net);
    function universeLength() external view returns (uint16);
    function updateDelay() external view returns (uint48);
    function venuePrefix() external view returns (string memory);
}
