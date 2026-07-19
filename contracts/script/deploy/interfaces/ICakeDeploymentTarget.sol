// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { DeploymentTypes } from "../DeploymentTypes.sol";

/// @notice Minimal post-deployment verification seam for the future integrated CAKE vault.
interface ICakeDeploymentTarget {
    function DEFAULT_ADMIN_ROLE() external view returns (bytes32);
    function FEE_RECIPIENT_ROLE() external view returns (bytes32);
    function KEEPER_ROLE() external view returns (bytes32);
    function MANAGER_ROLE() external view returns (bytes32);
    function PAUSER_ROLE() external view returns (bytes32);
    function asset() external view returns (address);
    function assetRegistry() external view returns (address);
    function defaultMarketCapUsd() external view returns (uint256);
    function deploymentConfigHash() external view returns (bytes32);
    function feeRecipient() external view returns (address);
    function governanceDelay() external view returns (uint48);
    function hasRole(bytes32 role, address account) external view returns (bool);
    function mode() external view returns (DeploymentTypes.LaunchMode);
    function rebalanceCooldown() external view returns (uint48);
    function riskLimits() external view returns (DeploymentTypes.RiskLimits memory);
    function withdrawalCooldown() external view returns (uint48);
}
