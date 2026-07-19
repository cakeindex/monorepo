// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { CanonicalDeploymentAssets } from "../script/deploy/CanonicalDeploymentAssets.sol";
import { DeploymentTypes } from "../script/deploy/DeploymentTypes.sol";
import { DeterministicDeployment } from "../script/deploy/DeterministicDeployment.sol";
import { NetworkConfiguration } from "../script/deploy/NetworkConfiguration.sol";
import { NetworkValidator } from "../script/deploy/NetworkValidator.sol";
import { TestBase } from "./TestBase.sol";
import { MockConstructedContract, MockDeterministicFactory } from "./mocks/MockDeterministicFactory.sol";

contract DeterministicDeploymentHarness {
    function predict(address factory, bytes32 salt, bytes32 initCodeHash) external pure returns (address) {
        return DeterministicDeployment.predict(factory, salt, initCodeHash);
    }

    function deployIfAbsent(address factory, bytes32 salt, bytes calldata initCode)
        external
        returns (address deployed, bool created)
    {
        return DeterministicDeployment.deployIfAbsent(factory, salt, initCode);
    }
}

contract NetworkValidatorHarness {
    function validateRoles(
        DeploymentTypes.Roles calldata roles,
        address deployer,
        bool requireContractRecipients,
        bool mainnet
    ) external view {
        NetworkValidator.validateRoles(roles, deployer, requireContractRecipients, mainnet);
    }
}

contract RoleRecipient { }

contract DeploymentScriptsTest is TestBase {
    bytes32 private constant CHECKED_MANIFEST_ROOT = 0xc6c5550a7b85dc99cb6e3c4b003c5d0d14ce1bd175df3fecaaedab9948625c4a;
    bytes32 private constant CHECKED_METADATA_SHA256 =
        0xfa114fc6f8ade5f334c8fde61607dd71f036c1779ab368dea46956748e7c6a30;
    bytes32 private constant CHECKED_ASSET_CONFIG_HASH =
        0xdee3dc054aef31663c615ed8c6c6f48c27bd73f72fce73abc94ec38c1a702c77;

    function testDeterministicDeploymentIsIdempotentAndCollisionSafe() external {
        MockDeterministicFactory factory = new MockDeterministicFactory();
        DeterministicDeploymentHarness harness = new DeterministicDeploymentHarness();
        bytes32 salt = keccak256("CAKE_TEST_DEPLOYMENT");
        bytes memory initCode = abi.encodePacked(type(MockConstructedContract).creationCode, abi.encode(uint256(42)));

        address predicted = harness.predict(address(factory), salt, keccak256(initCode));
        (address first, bool created) = harness.deployIfAbsent(address(factory), salt, initCode);
        assertEq(first, predicted, "CREATE2 prediction mismatch");
        assertTrue(created, "first deployment was not created");
        assertEq(MockConstructedContract(first).seed(), 42, "constructor arguments changed");

        (address second, bool createdAgain) = harness.deployIfAbsent(address(factory), salt, initCode);
        assertEq(second, first, "idempotent deployment changed address");
        assertFalse(createdAgain, "idempotent deployment sent a second create");

        bytes memory collidingCalldata = bytes.concat(salt, initCode);
        (bool collisionSucceeded,) = address(factory).call{ gas: 100_000 }(collidingCalldata);
        assertFalse(collisionSucceeded, "factory permitted a CREATE2 collision");

        bytes memory differentInitCode =
            abi.encodePacked(type(MockConstructedContract).creationCode, abi.encode(uint256(43)));
        address differentPrediction = harness.predict(address(factory), salt, keccak256(differentInitCode));
        assertTrue(differentPrediction != first, "init code was not part of deterministic address");
    }

    function testDeterministicDeploymentRejectsEmptyInitCode() external {
        MockDeterministicFactory factory = new MockDeterministicFactory();
        DeterministicDeploymentHarness harness = new DeterministicDeploymentHarness();
        vm.expectRevert(DeterministicDeployment.EmptyInitCode.selector);
        harness.deployIfAbsent(address(factory), bytes32(uint256(1)), "");
    }

    function testCanonicalAssetSetHasAll68CheckedTargets() external pure {
        DeploymentTypes.AssetConfig[] memory assets = CanonicalDeploymentAssets.all();
        assertEq(assets.length, 68, "canonical asset count");
        assertEq(uint256(CanonicalDeploymentAssets.ASSET_COUNT), 68, "generated count constant");
        assertEq(CanonicalDeploymentAssets.MANIFEST_ROOT, CHECKED_MANIFEST_ROOT, "manifest root");
        assertEq(CanonicalDeploymentAssets.SOURCE_METADATA_SHA256, CHECKED_METADATA_SHA256, "metadata source");

        uint256 totalTarget;
        uint256[5] memory layerTargets;
        uint256[5] memory layerCounts;
        uint256[5] memory layerActiveCounts;
        for (uint256 i; i < assets.length; ++i) {
            DeploymentTypes.AssetConfig memory assetConfig = assets[i];
            assertEq(uint256(assetConfig.id), i, "asset ids must be contiguous");
            assertTrue(assetConfig.layer < 5, "unknown cake layer");
            assertEq(uint256(assetConfig.perpDexIndex), 1, "asset not on canonical XYZ dex");
            assertEq(uint256(assetConfig.readPerpIndex), 10_000 + assetConfig.perpIndex, "read index mismatch");
            assertEq(uint256(assetConfig.actionAssetId), 100_000 + assetConfig.readPerpIndex, "action id mismatch");
            assertTrue(bytes(assetConfig.displayName).length != 0, "empty canonical display name");
            assertTrue(bytes(assetConfig.symbol).length != 0, "empty canonical symbol");
            assertEq(
                keccak256(bytes(assetConfig.venueSymbol)),
                keccak256(bytes(string.concat("xyz:", assetConfig.symbol))),
                "canonical venue symbol mismatch"
            );
            assertTrue(assetConfig.enabled, "canonical asset disabled");
            assertFalse(assetConfig.isDelisted, "canonical asset delisted");
            assertTrue(assetConfig.initialTargetWeightBps >= 0, "canonical target is negative");
            assertTrue(
                uint256(uint32(assetConfig.initialTargetWeightBps)) <= assetConfig.maxAbsWeightBps,
                "initial target exceeds cap"
            );
            assertTrue(assetConfig.minLeverageBps <= assetConfig.maxLeverageBps, "invalid leverage bounds");
            assertTrue(assetConfig.maxSlippageBps <= DeploymentTypes.BPS, "invalid slippage cap");

            totalTarget += uint32(assetConfig.initialTargetWeightBps);
            layerTargets[assetConfig.layer] += uint32(assetConfig.initialTargetWeightBps);
            ++layerCounts[assetConfig.layer];
            if (assetConfig.initialTargetWeightBps != 0) ++layerActiveCounts[assetConfig.layer];

            for (uint256 j; j < i; ++j) {
                assertTrue(assetConfig.actionAssetId != assets[j].actionAssetId, "duplicate CoreWriter asset id");
                assertTrue(
                    keccak256(bytes(assetConfig.symbol)) != keccak256(bytes(assets[j].symbol)),
                    "duplicate canonical symbol"
                );
            }
        }

        assertEq(totalTarget, DeploymentTypes.BPS, "targets must sum to 100 percent");
        uint256[5] memory expectedCounts = [uint256(6), 21, 18, 9, 14];
        for (uint256 layer; layer < 5; ++layer) {
            assertEq(layerTargets[layer], 2_000, "layer target must be 20 percent");
            assertEq(layerCounts[layer], expectedCounts[layer], "unexpected assets in layer");
            assertEq(layerActiveCounts[layer], 2, "each layer must hold exactly 2 active assets");
        }

        bytes32 originalHash = DeploymentTypes.hashAssets(assets);
        assertEq(originalHash, CHECKED_ASSET_CONFIG_HASH, "rolling asset config hash");
        assets[0].initialTargetWeightBps += 1;
        assertTrue(DeploymentTypes.hashAssets(assets) != originalHash, "asset hash omitted target weights");
    }

    function testNetworkDefaultsKeepMainnetRestrictedAndMakeFutureTestnetSmokeOperational() external pure {
        NetworkConfiguration.Network memory mainnet = NetworkConfiguration.mainnet();
        assertEq(mainnet.chainId, 999, "mainnet chain id");
        assertEq(
            mainnet.networkManifestSha256,
            0x8241be2371b38bb2ec4a2b1496c3112c1cc9391a42e7e063a03610dcfa652bfe,
            "mainnet manifest digest"
        );
        assertEq(
            mainnet.assetSnapshotSha256,
            0xaf3b4ddab00e3f8bf3b8797b047c6aa4d34c913279fc3f4c09f87cad7bd67332,
            "mainnet asset snapshot digest"
        );
        assertTrue(mainnet.canonicalAssetsAvailable, "mainnet canonical assets unavailable");
        assertTrue(mainnet.requireContractRecipients, "mainnet recipients may be EOAs");
        assertEq(mainnet.bigBlockGasLimit, 30_000_000, "mainnet big-block gas limit");
        assertEq(mainnet.maxDeploymentGas, 27_000_000, "mainnet deployment gas ceiling");
        assertEq(mainnet.gasEstimateMultiplierPercent, 110, "mainnet gas estimate multiplier");
        assertEq(mainnet.recentBigBlockLookback, 128, "mainnet big-block lookback");
        assertEq(uint256(mainnet.initialMode), uint256(DeploymentTypes.LaunchMode.WithdrawOnly), "launch mode");
        assertTrue(mainnet.governanceDelaySeconds >= 48 hours, "governance delay too short");
        assertTrue(mainnet.rebalanceCooldownSeconds >= 24 hours, "rebalance cooldown too short");
        assertTrue(mainnet.withdrawalCooldownSeconds >= 24 hours, "withdrawal cooldown too short");
        assertEq(mainnet.riskLimits.maxGrossExposureUsd, 0, "mainnet exposure enabled at launch");
        assertEq(mainnet.defaultMarketCapUsd, 0, "mainnet markets enabled at launch");

        NetworkConfiguration.Network memory testnet = NetworkConfiguration.testnet();
        assertEq(testnet.chainId, 998, "testnet chain id");
        assertEq(
            testnet.networkManifestSha256,
            0xf39241ae491c96d6f97cbd3a1874f55bc0b7921b579c72bed0e26787eba762d7,
            "testnet manifest digest"
        );
        assertFalse(testnet.canonicalAssetsAvailable, "incomplete testnet universe must fail closed");
        assertEq(testnet.bigBlockGasLimit, 30_000_000, "testnet big-block gas limit");
        assertEq(testnet.maxDeploymentGas, 27_000_000, "testnet deployment gas ceiling");
        assertEq(uint256(testnet.initialMode), uint256(DeploymentTypes.LaunchMode.Normal), "testnet mode");
        assertEq(testnet.riskLimits.maxGrossExposureUsd, 1_000_000e18, "testnet gross exposure cap");
        assertEq(testnet.defaultMarketCapUsd, 100_000e18, "testnet market cap");
        assertTrue(mainnet.registrySalt != testnet.registrySalt, "registry salts collide across networks");
        assertTrue(mainnet.vaultSalt != testnet.vaultSalt, "vault salts collide across networks");
    }

    function testRoleValidationAcceptsSeparatedMultisigRecipients() external {
        NetworkValidatorHarness harness = new NetworkValidatorHarness();
        DeploymentTypes.Roles memory roles = _contractRoles();
        address deployer = address(0xdE9107e);
        harness.validateRoles(roles, deployer, true, true);
    }

    function testRoleValidationRejectsMissingDuplicateAndDeployerRecipients() external {
        NetworkValidatorHarness harness = new NetworkValidatorHarness();
        DeploymentTypes.Roles memory roles = _contractRoles();
        address deployer = address(0xdE9107e);

        roles.admin = address(0);
        vm.expectRevert(abi.encodeWithSelector(NetworkValidator.MissingRoleRecipient.selector, "admin"));
        harness.validateRoles(roles, deployer, true, true);

        roles = _contractRoles();
        roles.feeRecipient = roles.manager;
        vm.expectRevert(abi.encodeWithSelector(NetworkValidator.DuplicateRoleRecipient.selector, roles.manager));
        harness.validateRoles(roles, deployer, true, true);

        roles = _contractRoles();
        roles.keeper = deployer;
        vm.expectRevert(abi.encodeWithSelector(NetworkValidator.DeployerRetainsMainnetRole.selector, deployer));
        harness.validateRoles(roles, deployer, true, true);
    }

    function testRoleValidationRequiresContractsForMainnetControlAndFeeRoles() external {
        NetworkValidatorHarness harness = new NetworkValidatorHarness();
        DeploymentTypes.Roles memory roles = _contractRoles();
        roles.feeRecipient = address(0xfee);
        vm.expectRevert(
            abi.encodeWithSelector(NetworkValidator.RecipientMustBeContract.selector, "feeRecipient", address(0xfee))
        );
        harness.validateRoles(roles, address(0xdE9107e), true, true);

        roles = _contractRoles();
        roles.keeper = address(0xB0b);
        harness.validateRoles(roles, address(0xdE9107e), true, true);
    }

    function _contractRoles() private returns (DeploymentTypes.Roles memory roles) {
        roles = DeploymentTypes.Roles({
            admin: address(new RoleRecipient()),
            manager: address(new RoleRecipient()),
            keeper: address(new RoleRecipient()),
            pauser: address(new RoleRecipient()),
            feeRecipient: address(new RoleRecipient())
        });
    }
}
