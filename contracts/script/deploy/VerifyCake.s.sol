// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { DeploymentTypes } from "./DeploymentTypes.sol";
import { DeploymentVerifier } from "./DeploymentVerifier.sol";
import { NetworkConfiguration } from "./NetworkConfiguration.sol";
import { RegistryValidator } from "./RegistryValidator.sol";
import { ScriptBase } from "./ScriptBase.sol";

/// @notice Read-only, pinned-fork verification used immediately before final artifact emission.
/// @dev Replays the same exhaustive validators used after deployment, including every mutable registry row.
contract VerifyCake is ScriptBase {
    function run() external view {
        NetworkConfiguration.Network memory network = NetworkConfiguration.get(block.chainid);
        address registry = vm.envAddress("CAKE_VERIFY_REGISTRY");
        address vault = vm.envAddress("CAKE_VERIFY_VAULT");
        address deployer = vm.envAddress("CAKE_VERIFY_DEPLOYER");
        DeploymentTypes.Roles memory roles = DeploymentTypes.Roles({
            admin: vm.envAddress("CAKE_VERIFY_ADMIN"),
            manager: vm.envAddress("CAKE_VERIFY_MANAGER"),
            keeper: vm.envAddress("CAKE_VERIFY_KEEPER"),
            pauser: vm.envAddress("CAKE_VERIFY_PAUSER"),
            feeRecipient: vm.envAddress("CAKE_VERIFY_FEE_RECIPIENT")
        });
        DeploymentTypes.VaultConfig memory config = DeploymentTypes.VaultConfig({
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

        RegistryValidator.validate(registry, roles.admin, network.chainId);
        DeploymentVerifier.validate(vault, config, deployer);
    }
}
