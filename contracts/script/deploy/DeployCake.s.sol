// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { CanonicalDeploymentAssets } from "./CanonicalDeploymentAssets.sol";
import { DeploymentTypes } from "./DeploymentTypes.sol";
import { DeploymentVerifier } from "./DeploymentVerifier.sol";
import { DeterministicDeployment } from "./DeterministicDeployment.sol";
import { NetworkConfiguration } from "./NetworkConfiguration.sol";
import { NetworkValidator } from "./NetworkValidator.sol";
import { RegistryValidator } from "./RegistryValidator.sol";
import { ScriptBase } from "./ScriptBase.sol";

/// @notice Deterministically deploys and then exhaustively verifies the canonical registry and CAKE vault.
/// @dev Use `contracts/scripts/deploy.sh`; direct invocation deliberately requires a fresh preflight attestation.
contract DeployCake is ScriptBase {
    uint256 private constant MAX_ATTESTATION_AGE_BLOCKS = 64;

    error CanonicalMarketsUnavailable(uint256 chainId);
    error InvalidPreflightAttestation(bytes32 field);
    error PlanAlreadyExists(string path);
    error StalePreflightAttestation(uint256 attestedBlock, uint256 currentBlock);

    struct DeploymentResult {
        address registry;
        address vault;
        bool registryCreated;
        bool vaultCreated;
        bytes32 registryInitCodeHash;
        bytes32 vaultInitCodeHash;
        bytes registryConstructorArguments;
        bytes vaultConstructorArguments;
    }

    function run() external returns (address registry, address vault) {
        NetworkConfiguration.Network memory network = NetworkConfiguration.get(block.chainid);
        if (!network.canonicalAssetsAvailable) revert CanonicalMarketsUnavailable(block.chainid);

        address deployer = vm.envAddress("CAKE_DEPLOYER");
        DeploymentTypes.Roles memory roles = _loadRoles();
        _validatePreflightAttestation(network, deployer, roles);
        NetworkValidator.validateLocalNetwork(network);
        NetworkValidator.validateRoles(
            roles,
            deployer,
            network.requireContractRecipients,
            network.chainId == NetworkConfiguration.HYPEREVM_MAINNET_CHAIN_ID
        );

        string memory registryArtifact =
            vm.envOr("CAKE_ASSET_REGISTRY_ARTIFACT", "src/registry/CakeAssetRegistry.sol:CakeAssetRegistry");
        string memory vaultArtifact = vm.envOr("CAKE_VAULT_ARTIFACT", "src/CakeVault.sol:CakeVault");
        bytes memory registryCreationCode = vm.getCode(registryArtifact);
        bytes memory vaultCreationCode = vm.getCode(vaultArtifact);

        DeploymentResult memory result = _deploy(
            network, roles, deployer, registryArtifact, vaultArtifact, registryCreationCode, vaultCreationCode
        );
        _writePlan(network, roles, deployer, registryArtifact, vaultArtifact, result);
        return (result.registry, result.vault);
    }

    function _deploy(
        NetworkConfiguration.Network memory network,
        DeploymentTypes.Roles memory roles,
        address deployer,
        string memory registryArtifact,
        string memory vaultArtifact,
        bytes memory registryCreationCode,
        bytes memory vaultCreationCode
    ) internal returns (DeploymentResult memory result) {
        result.registryConstructorArguments = abi.encode(roles.admin);
        bytes memory registryInitCode = bytes.concat(registryCreationCode, result.registryConstructorArguments);
        result.registryInitCodeHash = keccak256(registryInitCode);
        result.registry = DeterministicDeployment.predict(
            network.create2Factory, network.registrySalt, result.registryInitCodeHash
        );

        DeploymentTypes.VaultConfig memory vaultConfig = _vaultConfig(network, roles, result.registry);
        result.vaultConstructorArguments = abi.encode(vaultConfig);
        bytes memory vaultInitCode = bytes.concat(vaultCreationCode, result.vaultConstructorArguments);
        result.vaultInitCodeHash = keccak256(vaultInitCode);
        result.vault =
            DeterministicDeployment.predict(network.create2Factory, network.vaultSalt, result.vaultInitCodeHash);

        _validateDeploymentIntent(network, registryArtifact, vaultArtifact, result);

        // An existing registry must be correct before any vault transaction can be collected.
        if (result.registry.code.length != 0) {
            RegistryValidator.validate(result.registry, roles.admin, network.chainId);
        }
        if (result.vault.code.length != 0) DeploymentVerifier.validate(result.vault, vaultConfig, deployer);

        vm.startBroadcast(deployer);
        (result.registry, result.registryCreated) =
            DeterministicDeployment.deployIfAbsent(network.create2Factory, network.registrySalt, registryInitCode);
        (result.vault, result.vaultCreated) =
            DeterministicDeployment.deployIfAbsent(network.create2Factory, network.vaultSalt, vaultInitCode);
        vm.stopBroadcast();

        RegistryValidator.validate(result.registry, roles.admin, network.chainId);
        DeploymentVerifier.validate(result.vault, vaultConfig, deployer);
    }

    function _vaultConfig(
        NetworkConfiguration.Network memory network,
        DeploymentTypes.Roles memory roles,
        address registry
    ) private pure returns (DeploymentTypes.VaultConfig memory config) {
        config = DeploymentTypes.VaultConfig({
            asset: network.usdc,
            assetRegistry: registry,
            roles: roles,
            governanceDelaySeconds: network.governanceDelaySeconds,
            rebalanceCooldownSeconds: network.rebalanceCooldownSeconds,
            withdrawalCooldownSeconds: network.withdrawalCooldownSeconds,
            initialMode: network.initialMode,
            riskLimits: network.riskLimits,
            defaultMarketCapUsd: network.defaultMarketCapUsd
        });
    }

    function _loadRoles() private view returns (DeploymentTypes.Roles memory roles) {
        roles = DeploymentTypes.Roles({
            admin: vm.envAddress("CAKE_ADMIN"),
            manager: vm.envAddress("CAKE_MANAGER"),
            keeper: vm.envAddress("CAKE_KEEPER"),
            pauser: vm.envAddress("CAKE_PAUSER"),
            feeRecipient: vm.envAddress("CAKE_FEE_RECIPIENT")
        });
    }

    function _validatePreflightAttestation(
        NetworkConfiguration.Network memory network,
        address deployer,
        DeploymentTypes.Roles memory roles
    ) private view {
        // The deployment command grants read-only access only to the attestation directory.
        // forge-lint: disable-next-line(unsafe-cheatcode)
        string memory json = vm.readFile(vm.envString("CAKE_PREFLIGHT_ATTESTATION"));
        if (!vm.parseJsonBool(json, ".valid")) revert InvalidPreflightAttestation("valid");
        if (!vm.parseJsonBool(json, ".broadcastReady")) {
            revert InvalidPreflightAttestation("broadcastReady");
        }
        if (vm.parseJsonUint(json, ".chainId") != network.chainId) {
            revert InvalidPreflightAttestation("chainId");
        }
        if (keccak256(bytes(vm.parseJsonString(json, ".network"))) != keccak256(bytes(network.name))) {
            revert InvalidPreflightAttestation("network");
        }
        if (vm.parseJsonAddress(json, ".deployer") != deployer) {
            revert InvalidPreflightAttestation("deployer");
        }
        if (vm.parseJsonAddress(json, ".recipients.admin") != roles.admin) {
            revert InvalidPreflightAttestation("admin");
        }
        if (vm.parseJsonAddress(json, ".recipients.manager") != roles.manager) {
            revert InvalidPreflightAttestation("manager");
        }
        if (vm.parseJsonAddress(json, ".recipients.keeper") != roles.keeper) {
            revert InvalidPreflightAttestation("keeper");
        }
        if (vm.parseJsonAddress(json, ".recipients.pauser") != roles.pauser) {
            revert InvalidPreflightAttestation("pauser");
        }
        if (vm.parseJsonAddress(json, ".recipients.feeRecipient") != roles.feeRecipient) {
            revert InvalidPreflightAttestation("feeRecipient");
        }
        if (vm.parseJsonUint(json, ".assetCount") != CanonicalDeploymentAssets.ASSET_COUNT) {
            revert InvalidPreflightAttestation("assetCount");
        }
        if (vm.parseJsonBytes32(json, ".networkManifestSha256") != network.networkManifestSha256) {
            revert InvalidPreflightAttestation("networkManifestSha256");
        }
        if (vm.parseJsonBytes32(json, ".assetSnapshotSha256") != network.assetSnapshotSha256) {
            revert InvalidPreflightAttestation("assetSnapshotSha256");
        }
        if (vm.parseJsonBytes32(json, ".sourceMetadataSha256") != CanonicalDeploymentAssets.SOURCE_METADATA_SHA256) {
            revert InvalidPreflightAttestation("sourceMetadataSha256");
        }
        if (vm.parseJsonUint(json, ".l1BlockNumber") == 0) {
            revert InvalidPreflightAttestation("l1BlockNumber");
        }
        uint256 attestedBlock = vm.parseJsonUint(json, ".evmBlockNumber");
        if (attestedBlock > block.number || block.number - attestedBlock > MAX_ATTESTATION_AGE_BLOCKS) {
            revert StalePreflightAttestation(attestedBlock, block.number);
        }
        if (attestedBlock < block.number && vm.parseJsonBytes32(json, ".evmBlockHash") != blockhash(attestedBlock)) {
            revert InvalidPreflightAttestation("evmBlockHash");
        }
    }

    function _validateDeploymentIntent(
        NetworkConfiguration.Network memory network,
        string memory registryArtifact,
        string memory vaultArtifact,
        DeploymentResult memory result
    ) private view {
        // forge-lint: disable-next-line(unsafe-cheatcode)
        string memory json = vm.readFile(vm.envString("CAKE_PREFLIGHT_ATTESTATION"));
        if (vm.parseJsonAddress(json, ".deploymentIntent.factory") != network.create2Factory) {
            revert InvalidPreflightAttestation("intent.factory");
        }
        if (
            keccak256(bytes(vm.parseJsonString(json, ".deploymentIntent.registry.artifact")))
                != keccak256(bytes(registryArtifact))
        ) revert InvalidPreflightAttestation("intent.registry.artifact");
        if (vm.parseJsonBytes32(json, ".deploymentIntent.registry.salt") != network.registrySalt) {
            revert InvalidPreflightAttestation("intent.registry.salt");
        }
        if (vm.parseJsonBytes32(json, ".deploymentIntent.registry.initCodeHash") != result.registryInitCodeHash) {
            revert InvalidPreflightAttestation("intent.registry.initCodeHash");
        }
        if (vm.parseJsonAddress(json, ".deploymentIntent.registry.predictedAddress") != result.registry) {
            revert InvalidPreflightAttestation("intent.registry.address");
        }
        if (
            keccak256(bytes(vm.parseJsonString(json, ".deploymentIntent.vault.artifact")))
                != keccak256(bytes(vaultArtifact))
        ) revert InvalidPreflightAttestation("intent.vault.artifact");
        if (vm.parseJsonBytes32(json, ".deploymentIntent.vault.salt") != network.vaultSalt) {
            revert InvalidPreflightAttestation("intent.vault.salt");
        }
        if (vm.parseJsonBytes32(json, ".deploymentIntent.vault.initCodeHash") != result.vaultInitCodeHash) {
            revert InvalidPreflightAttestation("intent.vault.initCodeHash");
        }
        if (vm.parseJsonAddress(json, ".deploymentIntent.vault.predictedAddress") != result.vault) {
            revert InvalidPreflightAttestation("intent.vault.address");
        }
    }

    function _writePlan(
        NetworkConfiguration.Network memory network,
        DeploymentTypes.Roles memory roles,
        address deployer,
        string memory registryArtifact,
        string memory vaultArtifact,
        DeploymentResult memory result
    ) private {
        string memory objectKey = "cakeDeploymentPlan";
        vm.serializeUint(objectKey, "schemaVersion", 1);
        vm.serializeString(objectKey, "network", network.name);
        vm.serializeUint(objectKey, "chainId", network.chainId);
        vm.serializeAddress(objectKey, "deployer", deployer);
        vm.serializeAddress(objectKey, "create2Factory", network.create2Factory);
        vm.serializeAddress(objectKey, "asset", network.usdc);
        vm.serializeUint(objectKey, "launchMode", uint8(network.initialMode));
        vm.serializeUint(objectKey, "governanceDelaySeconds", network.governanceDelaySeconds);
        vm.serializeUint(objectKey, "rebalanceCooldownSeconds", network.rebalanceCooldownSeconds);
        vm.serializeUint(objectKey, "withdrawalCooldownSeconds", network.withdrawalCooldownSeconds);
        vm.serializeUint(objectKey, "maxDrawdownBps", network.riskLimits.maxDrawdownBps);
        vm.serializeUint(objectKey, "maxDailyLossBps", network.riskLimits.maxDailyLossBps);
        vm.serializeUint(objectKey, "minMarginBps", network.riskLimits.minMarginBps);
        vm.serializeUint(objectKey, "maxLeverageBps", network.riskLimits.maxLeverageBps);
        vm.serializeString(objectKey, "maxGrossExposureUsd", vm.toString(network.riskLimits.maxGrossExposureUsd));
        vm.serializeUint(objectKey, "maxPriceAge", network.riskLimits.maxPriceAge);
        vm.serializeString(objectKey, "defaultMarketCapUsd", vm.toString(network.defaultMarketCapUsd));
        vm.serializeUint(objectKey, "canonicalAssetCount", CanonicalDeploymentAssets.ASSET_COUNT);
        vm.serializeBytes32(
            objectKey, "canonicalAssetConfigHash", DeploymentTypes.hashAssets(CanonicalDeploymentAssets.all())
        );
        vm.serializeBytes32(objectKey, "sourceMetadataSha256", CanonicalDeploymentAssets.SOURCE_METADATA_SHA256);
        vm.serializeString(objectKey, "registryArtifact", registryArtifact);
        vm.serializeBytes32(objectKey, "registrySalt", network.registrySalt);
        vm.serializeBytes32(objectKey, "registryInitCodeHash", result.registryInitCodeHash);
        vm.serializeAddress(objectKey, "registry", result.registry);
        vm.serializeBool(objectKey, "registryCreated", result.registryCreated);
        vm.serializeBytes(objectKey, "registryConstructorArguments", result.registryConstructorArguments);
        vm.serializeString(objectKey, "vaultArtifact", vaultArtifact);
        vm.serializeBytes32(objectKey, "vaultSalt", network.vaultSalt);
        vm.serializeBytes32(objectKey, "vaultInitCodeHash", result.vaultInitCodeHash);
        vm.serializeAddress(objectKey, "vault", result.vault);
        vm.serializeBool(objectKey, "vaultCreated", result.vaultCreated);
        vm.serializeBytes(objectKey, "vaultConstructorArguments", result.vaultConstructorArguments);
        vm.serializeAddress(objectKey, "admin", roles.admin);
        vm.serializeAddress(objectKey, "manager", roles.manager);
        vm.serializeAddress(objectKey, "keeper", roles.keeper);
        vm.serializeAddress(objectKey, "pauser", roles.pauser);
        string memory json = vm.serializeAddress(objectKey, "feeRecipient", roles.feeRecipient);
        string memory defaultPath =
            string.concat("deployments/staging/", network.name, "-plan-", vm.toString(block.number), ".json");
        string memory planPath = vm.envOr("CAKE_DEPLOYMENT_PLAN", defaultPath);
        if (vm.exists(planPath)) revert PlanAlreadyExists(planPath);
        vm.writeJson(json, planPath);
    }
}
