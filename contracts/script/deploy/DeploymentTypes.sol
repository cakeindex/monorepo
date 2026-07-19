// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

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
        bytes32 identityHash = keccak256(
            abi.encode(
                assetConfig.id,
                assetConfig.layer,
                assetConfig.perpDexIndex,
                assetConfig.perpIndex,
                assetConfig.readPerpIndex,
                assetConfig.actionAssetId,
                assetConfig.marginTableId,
                assetConfig.sizeDecimals,
                assetConfig.maxPriceDecimals,
                assetConfig.venueMaxLeverage,
                assetConfig.marginMode,
                assetConfig.onlyIsolated,
                assetConfig.isDelisted,
                keccak256(bytes(assetConfig.displayName)),
                keccak256(bytes(assetConfig.symbol)),
                keccak256(bytes(assetConfig.venueSymbol))
            )
        );
        bytes32 riskHash = keccak256(
            abi.encode(
                assetConfig.maxAbsWeightBps,
                assetConfig.minLeverageBps,
                assetConfig.maxLeverageBps,
                assetConfig.maxSlippageBps,
                assetConfig.enabled
            )
        );
        return keccak256(abi.encode(ASSET_HASH_DOMAIN, identityHash, assetConfig.initialTargetWeightBps, riskHash));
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
