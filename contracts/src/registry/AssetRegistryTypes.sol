// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Shared data types for the CAKE asset registry.
library AssetRegistryTypes {
    /// @dev The numeric values are part of the registry ABI and must not be reordered.
    enum Layer {
        ENERGY,
        CHIPS,
        INFRASTRUCTURE,
        MODELS,
        APPLICATIONS
    }

    /// @dev Normalized from HyperCore metadata: null, `noCross`, or `strictIsolated`.
    enum MarginMode {
        CROSS,
        NO_CROSS,
        STRICT_ISOLATED
    }

    /// @notice Mutable, fund-sensitive controls for one instrument.
    struct RiskParameters {
        uint16 maxAbsWeightBps;
        uint32 minLeverageBps;
        uint32 maxLeverageBps;
        uint16 maxSlippageBps;
        bool enabled;
    }

    /// @notice A row generated from the checked HyperCore deployment manifest.
    /// @dev `perpIndex` is the uint16 array position in the selected venue's metadata.
    /// `readPerpIndex` is the uint32 HyperEVM L1Read index
    /// (`dexIndex * 10_000 + perpIndex`). Neither is the CoreWriter/API action asset ID.
    /// `isDelisted` is retained so construction fails closed.
    struct AssetInit {
        uint16 id;
        uint8 layer;
        uint8 perpDexIndex;
        uint16 perpIndex;
        uint32 readPerpIndex;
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

    /// @notice The complete stored registry record returned to protocol consumers.
    struct Asset {
        bytes32 key;
        uint16 id;
        Layer layer;
        uint8 perpDexIndex;
        uint16 perpIndex;
        uint32 readPerpIndex;
        uint32 actionAssetId;
        uint32 marginTableId;
        uint8 sizeDecimals;
        uint8 maxPriceDecimals;
        uint8 venueMaxLeverage;
        MarginMode marginMode;
        bool onlyIsolated;
        bool isDelisted;
        string displayName;
        string symbol;
        string venueSymbol;
        RiskParameters risk;
        int32 targetWeightBps;
    }
}
