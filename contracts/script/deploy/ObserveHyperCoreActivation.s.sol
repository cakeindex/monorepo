// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { HyperCoreActivationAttestor } from "../../src/deployment/HyperCoreActivationAttestor.sol";
import { ScriptBase } from "./ScriptBase.sol";

interface VmActivationSimulation {
    function clearMockedCalls() external;
    function mockCall(address callee, bytes calldata data, bytes calldata returnData) external;
}

/// @notice Broadcasts one receipt-backed HyperCore activation observation.
/// @dev The inactive run deploys the attestor. The active run must reuse that exact attestor address.
contract ObserveHyperCoreActivation is ScriptBase {
    uint256 private constant HYPEREVM_MAINNET_CHAIN_ID = 999;
    uint256 private constant HYPEREVM_TESTNET_CHAIN_ID = 998;
    address private constant L1_BLOCK_NUMBER_PRECOMPILE = 0x0000000000000000000000000000000000000809;
    address private constant CORE_USER_EXISTS_PRECOMPILE = 0x0000000000000000000000000000000000000810;

    error ActiveObservationRequiresAttestor();
    error AttestorHasNoCode(address attestor);
    error InactiveObservationMustDeployAttestor(address supplied);
    error InvalidExpectedState(uint256 value);
    error ObservationStateMismatch(bool actual, bool expected);
    error UnsupportedObservationChain(uint256 chainId);

    function run() external {
        if (block.chainid != HYPEREVM_MAINNET_CHAIN_ID && block.chainid != HYPEREVM_TESTNET_CHAIN_ID) {
            revert UnsupportedObservationChain(block.chainid);
        }

        address target = vm.envAddress("CAKE_VAULT");
        address observer = vm.envAddress("CAKE_ACTIVATION_OBSERVER");
        uint256 expectedValue = vm.envUint("CAKE_ACTIVATION_EXPECT_ACTIVE");
        if (expectedValue > 1) revert InvalidExpectedState(expectedValue);
        bool expectedActive = expectedValue == 1;
        address suppliedAttestor = vm.envOr("CAKE_ACTIVATION_ATTESTOR", address(0));

        if (expectedActive) {
            if (suppliedAttestor == address(0)) revert ActiveObservationRequiresAttestor();
            if (suppliedAttestor.code.length == 0) revert AttestorHasNoCode(suppliedAttestor);
        } else if (suppliedAttestor != address(0)) {
            revert InactiveObservationMustDeployAttestor(suppliedAttestor);
        }

        // Foundry's local revm does not implement HyperEVM read precompiles. These simulation-only mocks let Forge
        // extract the real deployment/call transactions; they are cheatcodes and are never broadcast. Operators must
        // use --skip-simulation, and verify-hypercore-activation.ts authenticates the actual mined event afterwards.
        VmActivationSimulation simulationVm = VmActivationSimulation(address(vm));
        simulationVm.mockCall(CORE_USER_EXISTS_PRECOMPILE, abi.encode(target), abi.encode(expectedActive));
        simulationVm.mockCall(L1_BLOCK_NUMBER_PRECOMPILE, "", abi.encode(uint256(1)));

        vm.startBroadcast(observer);
        HyperCoreActivationAttestor attestor =
            expectedActive ? HyperCoreActivationAttestor(suppliedAttestor) : new HyperCoreActivationAttestor();
        (bool actualActive,) = attestor.observe(target);
        vm.stopBroadcast();
        simulationVm.clearMockedCalls();

        if (actualActive != expectedActive) revert ObservationStateMismatch(actualActive, expectedActive);
    }
}
