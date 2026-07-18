// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Vm, VmAddress} from "./Vm.sol";

/// @title Dependency-free Foundry test assertions
abstract contract TestBase {
    /// @notice Foundry cheatcode interface.
    // Forge convention intentionally names this handle `vm`.
    // forge-lint: disable-next-line(screaming-snake-case-const)
    Vm internal constant vm = VmAddress.VM;

    /// @notice An assertion failed.
    /// @param message Human-readable assertion context.
    error AssertionFailed(string message);

    /// @notice Requires a boolean condition to be true.
    /// @param condition Condition under test.
    /// @param message Failure context.
    function assertTrue(bool condition, string memory message) internal pure {
        if (!condition) revert AssertionFailed(message);
    }

    /// @notice Requires a boolean condition to be false.
    /// @param condition Condition under test.
    /// @param message Failure context.
    function assertFalse(bool condition, string memory message) internal pure {
        if (condition) revert AssertionFailed(message);
    }

    /// @notice Requires two uint256 values to be equal.
    /// @param actual Actual value.
    /// @param expected Expected value.
    /// @param message Failure context.
    function assertEq(uint256 actual, uint256 expected, string memory message) internal pure {
        if (actual != expected) revert AssertionFailed(message);
    }

    /// @notice Requires two int256 values to be equal.
    /// @param actual Actual value.
    /// @param expected Expected value.
    /// @param message Failure context.
    function assertEq(int256 actual, int256 expected, string memory message) internal pure {
        if (actual != expected) revert AssertionFailed(message);
    }

    /// @notice Requires two addresses to be equal.
    /// @param actual Actual address.
    /// @param expected Expected address.
    /// @param message Failure context.
    function assertEq(address actual, address expected, string memory message) internal pure {
        if (actual != expected) revert AssertionFailed(message);
    }

    /// @notice Requires two bytes32 values to be equal.
    /// @param actual Actual bytes32 value.
    /// @param expected Expected bytes32 value.
    /// @param message Failure context.
    function assertEq(bytes32 actual, bytes32 expected, string memory message) internal pure {
        if (actual != expected) revert AssertionFailed(message);
    }

    /// @notice Requires two byte arrays to be equal.
    /// @param actual Actual byte array.
    /// @param expected Expected byte array.
    /// @param message Failure context.
    function assertEq(bytes memory actual, bytes memory expected, string memory message) internal pure {
        if (keccak256(actual) != keccak256(expected)) revert AssertionFailed(message);
    }

    /// @notice Requires two strings to be byte-for-byte equal.
    /// @param actual Actual string.
    /// @param expected Expected string.
    /// @param message Failure context.
    function assertEq(string memory actual, string memory expected, string memory message) internal pure {
        if (keccak256(bytes(actual)) != keccak256(bytes(expected))) revert AssertionFailed(message);
    }
}
