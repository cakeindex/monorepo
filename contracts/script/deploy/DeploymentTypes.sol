// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Canonical constructor and deployment-manifest types used only at the integration seam.
library DeploymentTypes {
    uint16 internal constant BPS = 10_000;
    bytes32 internal constant ASSET_HASH_DOMAIN = keccak256("CAKE_DEPLOYMENT_ASSET_V1");
    bytes32 internal constant ASSET_SET_HASH_DOMAIN = keccak256("CAKE_DEPLOYMENT_ASSET_SET_V1");
    bytes32 internal constant VAULT_CONFIG_HASH_DOMAIN = keccak256("CAKE_VAULT_DEPLOYMENT_CONFIG_V1");

    /// @dev Values deliberately match the safety-control mode bitmask from issue #12.
    enum LaunchMode {
        Normal,
        DepositsPaused,
        TradingPaused,
        WithdrawOnly
    }

    struct RiskLimits {
        uint16 maxDrawdownBps;
        uint16 maxDailyLossBps;
        uint32 minMarginBps;
        uint32 maxLeverageBps;
        uint128 maxGrossExposureUsd;
        uint48 maxPriceAge;
    }

    struct Roles {
        address admin;
        address manager;
        address keeper;
        address pauser;
        address feeRecipient;
    }

    /// @dev This is the minimal constructor seam expected from the future integrated vault.
    struct VaultConfig {
        address asset;
        address assetRegistry;
        Roles roles;
        uint48 governanceDelaySeconds;
        uint48 rebalanceCooldownSeconds;
        uint48 withdrawalCooldownSeconds;
        LaunchMode initialMode;
        RiskLimits riskLimits;
        uint256 defaultMarketCapUsd;
    }

    struct AssetConfig {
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
        int32 initialTargetWeightBps;
        uint16 maxAbsWeightBps;
        uint32 minLeverageBps;
        uint32 maxLeverageBps;
        uint16 maxSlippageBps;
        bool enabled;
    }

    function hashAsset(AssetConfig memory assetConfig) internal pure returns (bytes32) {
        // Identity and risk preimages are built in separate frames to stay within stack limits
        // under the repository-wide non-via-IR profile. Both encodings are unchanged.
        return keccak256(
            abi.encode(
                ASSET_HASH_DOMAIN,
                _identityHash(assetConfig),
                assetConfig.initialTargetWeightBps,
                _riskHash(assetConfig)
            )
        );
    }

    /// @dev Mirrors the identity preimage field-for-field. Every member is a static value type,
    /// so `abi.encode(AssetIdentity)` is byte-identical to encoding the members individually -
    /// this only moves them off the stack to stay within depth limits without via-IR.
    struct AssetIdentity {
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
        bytes32 displayNameHash;
        bytes32 symbolHash;
        bytes32 venueSymbolHash;
    }

    function _identityHash(AssetConfig memory assetConfig) private pure returns (bytes32) {
        AssetIdentity memory identity;
        identity.id = assetConfig.id;
        identity.layer = assetConfig.layer;
        identity.perpDexIndex = assetConfig.perpDexIndex;
        identity.perpIndex = assetConfig.perpIndex;
        identity.readPerpIndex = assetConfig.readPerpIndex;
        identity.actionAssetId = assetConfig.actionAssetId;
        identity.marginTableId = assetConfig.marginTableId;
        identity.sizeDecimals = assetConfig.sizeDecimals;
        identity.maxPriceDecimals = assetConfig.maxPriceDecimals;
        identity.venueMaxLeverage = assetConfig.venueMaxLeverage;
        identity.marginMode = assetConfig.marginMode;
        identity.onlyIsolated = assetConfig.onlyIsolated;
        identity.isDelisted = assetConfig.isDelisted;
        identity.displayNameHash = keccak256(bytes(assetConfig.displayName));
        identity.symbolHash = keccak256(bytes(assetConfig.symbol));
        identity.venueSymbolHash = keccak256(bytes(assetConfig.venueSymbol));
        return keccak256(abi.encode(identity));
    }

    function _riskHash(AssetConfig memory assetConfig) private pure returns (bytes32) {
        return keccak256(
            abi.encode(
                assetConfig.maxAbsWeightBps,
                assetConfig.minLeverageBps,
                assetConfig.maxLeverageBps,
                assetConfig.maxSlippageBps,
                assetConfig.enabled
            )
        );
    }

    function hashAssets(AssetConfig[] memory assets) internal pure returns (bytes32 rollingHash) {
        rollingHash = keccak256(abi.encode(ASSET_SET_HASH_DOMAIN, assets.length));
        for (uint256 i; i < assets.length; ++i) {
            rollingHash = keccak256(abi.encode(rollingHash, hashAsset(assets[i])));
        }
    }

    function hashVaultConfig(VaultConfig memory config) internal pure returns (bytes32) {
        bytes32 rolesHash = keccak256(
            abi.encode(
                config.roles.admin,
                config.roles.manager,
                config.roles.keeper,
                config.roles.pauser,
                config.roles.feeRecipient
            )
        );
        bytes32 riskHash = keccak256(
            abi.encode(
                config.riskLimits.maxDrawdownBps,
                config.riskLimits.maxDailyLossBps,
                config.riskLimits.minMarginBps,
                config.riskLimits.maxLeverageBps,
                config.riskLimits.maxGrossExposureUsd,
                config.riskLimits.maxPriceAge
            )
        );
        return keccak256(
            abi.encode(
                VAULT_CONFIG_HASH_DOMAIN,
                config.asset,
                config.assetRegistry,
                rolesHash,
                config.governanceDelaySeconds,
                config.rebalanceCooldownSeconds,
                config.withdrawalCooldownSeconds,
                config.initialMode,
                riskHash,
                config.defaultMarketCapUsd
            )
        );
    }
}
