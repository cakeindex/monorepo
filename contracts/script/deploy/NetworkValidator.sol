// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { DeploymentTypes } from "./DeploymentTypes.sol";
import { NetworkConfiguration } from "./NetworkConfiguration.sol";

/// @notice Local-EVM checks that complement the remote HyperCore precompile attestation.
library NetworkValidator {
    bytes4 private constant DECIMALS_SELECTOR = 0x313ce567;
    bytes4 private constant NAME_SELECTOR = 0x06fdde03;
    bytes4 private constant SYMBOL_SELECTOR = 0x95d89b41;

    error AddressHasNoCode(string component, address account);
    error CodeHashMismatch(string component, address account, bytes32 actual, bytes32 expected);
    error DeployerRetainsMainnetRole(address deployer);
    error DuplicateRoleRecipient(address recipient);
    error InsufficientBlockGasLimit(uint256 actual, uint256 required);
    error InvalidDualBlockPolicy();
    error InvalidMainnetPolicy();
    error InvalidRiskLimits();
    error MissingRoleRecipient(string role);
    error RecipientMustBeContract(string role, address recipient);
    error TokenMetadataCallFailed(bytes4 selector);
    error UnexpectedChain(uint256 actual, uint256 expected);
    error UnexpectedTokenDecimals(uint256 actual);
    error UnexpectedTokenString(bytes4 selector, string actual, string expected);

    function validateLocalNetwork(NetworkConfiguration.Network memory network) internal view {
        if (block.chainid != network.chainId) revert UnexpectedChain(block.chainid, network.chainId);
        _requireCodeHash("Circle USDC proxy", network.usdc, network.usdcProxyCodeHash);
        _requireCodeHash("Circle USDC implementation", network.usdcImplementation, network.usdcImplementationCodeHash);
        _requireCodeHash("CoreWriter", network.coreWriter, network.coreWriterCodeHash);
        _requireCodeHash("CREATE2 factory", network.create2Factory, network.create2FactoryCodeHash);
        _validateUsdcMetadata(network.usdc);
        _validateDualBlockPolicy(network);
        if (block.gaslimit < network.bigBlockGasLimit) {
            revert InsufficientBlockGasLimit(block.gaslimit, network.bigBlockGasLimit);
        }
        _validateRisk(network.riskLimits);
        if (network.chainId == NetworkConfiguration.HYPEREVM_MAINNET_CHAIN_ID) {
            _validateMainnetPolicy(network);
        }
    }

    function validateRoles(
        DeploymentTypes.Roles memory roles,
        address deployer,
        bool requireContractRecipients,
        bool mainnet
    ) internal view {
        _requireRole("admin", roles.admin);
        _requireRole("manager", roles.manager);
        _requireRole("keeper", roles.keeper);
        _requireRole("pauser", roles.pauser);
        _requireRole("feeRecipient", roles.feeRecipient);

        address[5] memory recipients = [roles.admin, roles.manager, roles.keeper, roles.pauser, roles.feeRecipient];
        for (uint256 i; i < recipients.length; ++i) {
            if (mainnet && recipients[i] == deployer) revert DeployerRetainsMainnetRole(deployer);
            for (uint256 j = i + 1; j < recipients.length; ++j) {
                if (recipients[i] == recipients[j]) revert DuplicateRoleRecipient(recipients[i]);
            }
        }

        if (requireContractRecipients) {
            _requireContractRecipient("admin", roles.admin);
            _requireContractRecipient("manager", roles.manager);
            _requireContractRecipient("pauser", roles.pauser);
            _requireContractRecipient("feeRecipient", roles.feeRecipient);
        }
    }

    function _requireCodeHash(string memory component, address account, bytes32 expected) private view {
        if (account.code.length == 0) revert AddressHasNoCode(component, account);
        bytes32 actual = account.codehash;
        if (actual != expected) revert CodeHashMismatch(component, account, actual, expected);
    }

    function _validateUsdcMetadata(address token) private view {
        (bool decimalsOk, bytes memory decimalsData) = token.staticcall(abi.encodeWithSelector(DECIMALS_SELECTOR));
        if (!decimalsOk || decimalsData.length != 32) revert TokenMetadataCallFailed(DECIMALS_SELECTOR);
        uint256 decimals = abi.decode(decimalsData, (uint256));
        if (decimals != 6) revert UnexpectedTokenDecimals(decimals);
        _requireTokenString(token, NAME_SELECTOR, "USDC");
        _requireTokenString(token, SYMBOL_SELECTOR, "USDC");
    }

    function _requireTokenString(address token, bytes4 selector, string memory expected) private view {
        (bool success, bytes memory data) = token.staticcall(abi.encodeWithSelector(selector));
        if (!success || data.length < 64) revert TokenMetadataCallFailed(selector);
        string memory actual = abi.decode(data, (string));
        if (keccak256(bytes(actual)) != keccak256(bytes(expected))) {
            revert UnexpectedTokenString(selector, actual, expected);
        }
    }

    function _validateRisk(DeploymentTypes.RiskLimits memory limits) private pure {
        if (
            limits.maxDrawdownBps > DeploymentTypes.BPS || limits.maxDailyLossBps > DeploymentTypes.BPS
                || limits.minMarginBps == 0 || limits.maxLeverageBps == 0 || limits.maxPriceAge == 0
                || limits.maxPriceAge > 7 days
        ) revert InvalidRiskLimits();
    }

    function _validateDualBlockPolicy(NetworkConfiguration.Network memory network) private pure {
        if (
            network.bigBlockGasLimit != NetworkConfiguration.BIG_BLOCK_GAS_LIMIT
                || network.maxDeploymentGas != NetworkConfiguration.MAX_DEPLOYMENT_GAS
                || network.gasEstimateMultiplierPercent
                    != NetworkConfiguration.DEPLOYMENT_GAS_ESTIMATE_MULTIPLIER_PERCENT
                || network.recentBigBlockLookback != NetworkConfiguration.RECENT_BIG_BLOCK_LOOKBACK
                || (uint256(network.maxDeploymentGas) * network.gasEstimateMultiplierPercent + 99) / 100
                    > network.bigBlockGasLimit
        ) revert InvalidDualBlockPolicy();
    }

    function _validateMainnetPolicy(NetworkConfiguration.Network memory network) private pure {
        if (
            network.initialMode == DeploymentTypes.LaunchMode.Normal || network.governanceDelaySeconds < 48 hours
                || network.rebalanceCooldownSeconds < 24 hours || network.withdrawalCooldownSeconds < 24 hours
                || network.riskLimits.maxDrawdownBps > 500 || network.riskLimits.maxDailyLossBps > 200
                || network.riskLimits.maxLeverageBps > 15_000 || network.riskLimits.maxGrossExposureUsd != 0
                || network.defaultMarketCapUsd != 0
        ) revert InvalidMainnetPolicy();
    }

    function _requireRole(string memory role, address recipient) private pure {
        if (recipient == address(0)) revert MissingRoleRecipient(role);
    }

    function _requireContractRecipient(string memory role, address recipient) private view {
        if (recipient.code.length == 0) revert RecipientMustBeContract(role, recipient);
    }
}
