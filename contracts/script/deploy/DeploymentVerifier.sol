// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { DeploymentTypes } from "./DeploymentTypes.sol";
import { ICakeDeploymentTarget } from "./interfaces/ICakeDeploymentTarget.sol";

/// @notice Exhaustive post-construction state checks for new and already-existing deployments.
library DeploymentVerifier {
    bytes32 private constant DEFAULT_ADMIN_ROLE = bytes32(0);
    bytes32 private constant MANAGER_ROLE = keccak256("MANAGER_ROLE");
    bytes32 private constant KEEPER_ROLE = keccak256("KEEPER_ROLE");
    bytes32 private constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    bytes32 private constant FEE_RECIPIENT_ROLE = keccak256("FEE_RECIPIENT_ROLE");

    error DeploymentConfigMismatch(bytes32 actual, bytes32 expected);
    error GetterAddressMismatch(bytes32 field, address actual, address expected);
    error GetterUintMismatch(bytes32 field, uint256 actual, uint256 expected);
    error MissingRole(bytes32 role, address holder);
    error RiskLimitsMismatch(bytes32 actual, bytes32 expected);
    error RoleConstantMismatch(bytes32 field, bytes32 actual, bytes32 expected);
    error UnexpectedDeployerRole(bytes32 role, address deployer);

    function validate(address vaultAddress, DeploymentTypes.VaultConfig memory expected, address deployer)
        internal
        view
    {
        ICakeDeploymentTarget vault = ICakeDeploymentTarget(vaultAddress);
        bytes32 expectedConfigHash = DeploymentTypes.hashVaultConfig(expected);
        bytes32 actualConfigHash = vault.deploymentConfigHash();
        if (actualConfigHash != expectedConfigHash) {
            revert DeploymentConfigMismatch(actualConfigHash, expectedConfigHash);
        }

        _requireAddress("asset", vault.asset(), expected.asset);
        _requireAddress("assetRegistry", vault.assetRegistry(), expected.assetRegistry);
        _requireAddress("feeRecipient", vault.feeRecipient(), expected.roles.feeRecipient);
        _requireUint("governanceDelay", vault.governanceDelay(), expected.governanceDelaySeconds);
        _requireUint("rebalanceCooldown", vault.rebalanceCooldown(), expected.rebalanceCooldownSeconds);
        _requireUint("withdrawalCooldown", vault.withdrawalCooldown(), expected.withdrawalCooldownSeconds);
        _requireUint("mode", uint8(vault.mode()), uint8(expected.initialMode));
        _requireUint("defaultMarketCapUsd", vault.defaultMarketCapUsd(), expected.defaultMarketCapUsd);

        _requireRoleConstant("DEFAULT_ADMIN_ROLE", vault.DEFAULT_ADMIN_ROLE(), DEFAULT_ADMIN_ROLE);
        _requireRoleConstant("MANAGER_ROLE", vault.MANAGER_ROLE(), MANAGER_ROLE);
        _requireRoleConstant("KEEPER_ROLE", vault.KEEPER_ROLE(), KEEPER_ROLE);
        _requireRoleConstant("PAUSER_ROLE", vault.PAUSER_ROLE(), PAUSER_ROLE);
        _requireRoleConstant("FEE_RECIPIENT_ROLE", vault.FEE_RECIPIENT_ROLE(), FEE_RECIPIENT_ROLE);

        _requireRole(vault, DEFAULT_ADMIN_ROLE, expected.roles.admin);
        _requireRole(vault, MANAGER_ROLE, expected.roles.manager);
        _requireRole(vault, KEEPER_ROLE, expected.roles.keeper);
        _requireRole(vault, PAUSER_ROLE, expected.roles.pauser);
        _requireRole(vault, FEE_RECIPIENT_ROLE, expected.roles.feeRecipient);
        _requireNoRole(vault, DEFAULT_ADMIN_ROLE, deployer);
        _requireNoRole(vault, MANAGER_ROLE, deployer);
        _requireNoRole(vault, KEEPER_ROLE, deployer);
        _requireNoRole(vault, PAUSER_ROLE, deployer);
        _requireNoRole(vault, FEE_RECIPIENT_ROLE, deployer);

        DeploymentTypes.RiskLimits memory actualRisk = vault.riskLimits();
        bytes32 actualRiskHash = _hashRisk(actualRisk);
        bytes32 expectedRiskHash = _hashRisk(expected.riskLimits);
        if (actualRiskHash != expectedRiskHash) revert RiskLimitsMismatch(actualRiskHash, expectedRiskHash);
    }

    function _requireAddress(bytes32 field, address actual, address expected) private pure {
        if (actual != expected) revert GetterAddressMismatch(field, actual, expected);
    }

    function _requireUint(bytes32 field, uint256 actual, uint256 expected) private pure {
        if (actual != expected) revert GetterUintMismatch(field, actual, expected);
    }

    function _requireRoleConstant(bytes32 field, bytes32 actual, bytes32 expected) private pure {
        if (actual != expected) revert RoleConstantMismatch(field, actual, expected);
    }

    function _requireRole(ICakeDeploymentTarget vault, bytes32 role, address holder) private view {
        if (!vault.hasRole(role, holder)) revert MissingRole(role, holder);
    }

    function _requireNoRole(ICakeDeploymentTarget vault, bytes32 role, address deployer) private view {
        if (vault.hasRole(role, deployer)) revert UnexpectedDeployerRole(role, deployer);
    }

    function _hashRisk(DeploymentTypes.RiskLimits memory risk) private pure returns (bytes32) {
        return keccak256(
            abi.encode(
                risk.maxDrawdownBps,
                risk.maxDailyLossBps,
                risk.minMarginBps,
                risk.maxLeverageBps,
                risk.maxGrossExposureUsd,
                risk.maxPriceAge
            )
        );
    }
}
