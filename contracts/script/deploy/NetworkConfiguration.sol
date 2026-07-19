// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { DeploymentTypes } from "./DeploymentTypes.sol";

/// @notice Compile-time safety policy paired with the checked JSON network manifests.
library NetworkConfiguration {
    uint256 internal constant HYPEREVM_MAINNET_CHAIN_ID = 999;
    uint256 internal constant HYPEREVM_TESTNET_CHAIN_ID = 998;

    address internal constant CORE_WRITER = 0x3333333333333333333333333333333333333333;
    address internal constant CREATE2_FACTORY = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    address internal constant L1_BLOCK_NUMBER_PRECOMPILE = 0x0000000000000000000000000000000000000809;
    address internal constant PERP_ASSET_INFO_PRECOMPILE = 0x000000000000000000000000000000000000080a;
    address internal constant ORACLE_PRICE_PRECOMPILE = 0x0000000000000000000000000000000000000807;
    address internal constant CORE_USER_EXISTS_PRECOMPILE = 0x0000000000000000000000000000000000000810;

    bytes32 internal constant CORE_WRITER_CODE_HASH =
        0xba098fb2aaeb70bd4ec2ee44904a14009e95de0d93010f20026dcc1570e6a291;
    bytes32 internal constant CREATE2_FACTORY_CODE_HASH =
        0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989;

    uint32 internal constant BIG_BLOCK_GAS_LIMIT = 30_000_000;
    uint32 internal constant MAX_DEPLOYMENT_GAS = 27_000_000;
    uint16 internal constant DEPLOYMENT_GAS_ESTIMATE_MULTIPLIER_PERCENT = 110;
    uint16 internal constant RECENT_BIG_BLOCK_LOOKBACK = 128;

    error UnsupportedNetwork(uint256 chainId);

    struct Network {
        uint256 chainId;
        string name;
        address usdc;
        bytes32 usdcProxyCodeHash;
        address usdcImplementation;
        bytes32 usdcImplementationCodeHash;
        address coreWriter;
        bytes32 coreWriterCodeHash;
        address create2Factory;
        bytes32 create2FactoryCodeHash;
        address l1BlockNumberPrecompile;
        address perpAssetInfoPrecompile;
        address oraclePricePrecompile;
        address coreUserExistsPrecompile;
        uint8 perpDexIndex;
        uint16 universeLength;
        uint32 bigBlockGasLimit;
        uint32 maxDeploymentGas;
        uint16 gasEstimateMultiplierPercent;
        uint16 recentBigBlockLookback;
        bytes32 networkManifestSha256;
        bytes32 assetSnapshotSha256;
        bool canonicalAssetsAvailable;
        bool requireContractRecipients;
        DeploymentTypes.LaunchMode initialMode;
        uint48 governanceDelaySeconds;
        uint48 rebalanceCooldownSeconds;
        uint48 withdrawalCooldownSeconds;
        DeploymentTypes.RiskLimits riskLimits;
        uint256 defaultMarketCapUsd;
        bytes32 registrySalt;
        bytes32 vaultSalt;
    }

    function get(uint256 chainId) internal pure returns (Network memory network) {
        if (chainId == HYPEREVM_MAINNET_CHAIN_ID) return mainnet();
        if (chainId == HYPEREVM_TESTNET_CHAIN_ID) return testnet();
        revert UnsupportedNetwork(chainId);
    }

    function mainnet() internal pure returns (Network memory network) {
        network = Network({
            chainId: HYPEREVM_MAINNET_CHAIN_ID,
            name: "hyperevm-mainnet",
            usdc: 0xb88339CB7199b77E23DB6E890353E22632Ba630f,
            usdcProxyCodeHash: 0xa119f674d44072e257f162aee49c7aba9b7a04fe2e8c84fcefddb366ab6d40cd,
            usdcImplementation: 0x003f73f58ca78880DA3642c5CB71d7459B3Fe4F8,
            usdcImplementationCodeHash: 0x8cfef4ac48d43548c119ca5858411f006f968896d98d7ed43d4ccad2ae9d355e,
            coreWriter: CORE_WRITER,
            coreWriterCodeHash: CORE_WRITER_CODE_HASH,
            create2Factory: CREATE2_FACTORY,
            create2FactoryCodeHash: CREATE2_FACTORY_CODE_HASH,
            l1BlockNumberPrecompile: L1_BLOCK_NUMBER_PRECOMPILE,
            perpAssetInfoPrecompile: PERP_ASSET_INFO_PRECOMPILE,
            oraclePricePrecompile: ORACLE_PRICE_PRECOMPILE,
            coreUserExistsPrecompile: CORE_USER_EXISTS_PRECOMPILE,
            perpDexIndex: 1,
            universeLength: 102,
            bigBlockGasLimit: BIG_BLOCK_GAS_LIMIT,
            maxDeploymentGas: MAX_DEPLOYMENT_GAS,
            gasEstimateMultiplierPercent: DEPLOYMENT_GAS_ESTIMATE_MULTIPLIER_PERCENT,
            recentBigBlockLookback: RECENT_BIG_BLOCK_LOOKBACK,
            networkManifestSha256: 0x8ff4a3f3a5275bb926c842840cd861bd902510a8af49d4137d4bc604bd5cfa18,
            assetSnapshotSha256: 0x233ce82bc4d4b09e9a13f53535354c160640dee9517517a24c12ebdb11d036e1,
            canonicalAssetsAvailable: true,
            requireContractRecipients: true,
            initialMode: DeploymentTypes.LaunchMode.WithdrawOnly,
            governanceDelaySeconds: 48 hours,
            rebalanceCooldownSeconds: 24 hours,
            withdrawalCooldownSeconds: 24 hours,
            riskLimits: DeploymentTypes.RiskLimits({
                maxDrawdownBps: 500,
                maxDailyLossBps: 200,
                minMarginBps: 25_000,
                maxLeverageBps: 15_000,
                maxGrossExposureUsd: 0,
                maxPriceAge: 15 minutes
            }),
            defaultMarketCapUsd: 0,
            registrySalt: keccak256(abi.encode("CAKE_ASSET_REGISTRY_V1", HYPEREVM_MAINNET_CHAIN_ID)),
            vaultSalt: keccak256(abi.encode("CAKE_VAULT_V1", HYPEREVM_MAINNET_CHAIN_ID))
        });
    }

    function testnet() internal pure returns (Network memory network) {
        network = Network({
            chainId: HYPEREVM_TESTNET_CHAIN_ID,
            name: "hyperevm-testnet",
            usdc: 0x2B3370eE501B4a559b57D449569354196457D8Ab,
            usdcProxyCodeHash: 0x6da4aa9904515e9c7a4f4f5815c6532dd28a27c403310a1ac96869ec4a8ea516,
            usdcImplementation: 0x667454C82b1ddAc283Ce360f34Ba8Dee4C22F768,
            usdcImplementationCodeHash: 0x139ca8378c052ccf4f089bf68b399d0d30cdd6d4325ca01a359c98a2ad1b86e5,
            coreWriter: CORE_WRITER,
            coreWriterCodeHash: CORE_WRITER_CODE_HASH,
            create2Factory: CREATE2_FACTORY,
            create2FactoryCodeHash: CREATE2_FACTORY_CODE_HASH,
            l1BlockNumberPrecompile: L1_BLOCK_NUMBER_PRECOMPILE,
            perpAssetInfoPrecompile: PERP_ASSET_INFO_PRECOMPILE,
            oraclePricePrecompile: ORACLE_PRICE_PRECOMPILE,
            coreUserExistsPrecompile: CORE_USER_EXISTS_PRECOMPILE,
            perpDexIndex: 65,
            universeLength: 68,
            bigBlockGasLimit: BIG_BLOCK_GAS_LIMIT,
            maxDeploymentGas: MAX_DEPLOYMENT_GAS,
            gasEstimateMultiplierPercent: DEPLOYMENT_GAS_ESTIMATE_MULTIPLIER_PERCENT,
            recentBigBlockLookback: RECENT_BIG_BLOCK_LOOKBACK,
            networkManifestSha256: 0x021df0bba3623443eb46dd1b9893ba95fc0b112d7234a57a6548cf874c30c841,
            assetSnapshotSha256: 0x233ce82bc4d4b09e9a13f53535354c160640dee9517517a24c12ebdb11d036e1,
            canonicalAssetsAvailable: false,
            requireContractRecipients: false,
            initialMode: DeploymentTypes.LaunchMode.Normal,
            governanceDelaySeconds: 48 hours,
            rebalanceCooldownSeconds: 24 hours,
            withdrawalCooldownSeconds: 24 hours,
            riskLimits: DeploymentTypes.RiskLimits({
                maxDrawdownBps: 500,
                maxDailyLossBps: 200,
                minMarginBps: 25_000,
                maxLeverageBps: 15_000,
                maxGrossExposureUsd: 1_000_000e18,
                maxPriceAge: 15 minutes
            }),
            defaultMarketCapUsd: 100_000e18,
            registrySalt: keccak256(abi.encode("CAKE_ASSET_REGISTRY_V1", HYPEREVM_TESTNET_CHAIN_ID)),
            vaultSalt: keccak256(abi.encode("CAKE_VAULT_V1", HYPEREVM_TESTNET_CHAIN_ID))
        });
    }
}
