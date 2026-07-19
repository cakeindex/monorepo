// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface Vm {
    function expectRevert(bytes4 revertData) external;
    function expectRevert(bytes calldata revertData) external;
    function prank(address msgSender) external;
    function warp(uint256 newTimestamp) external;
}

abstract contract TestBase {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    error AssertionFailed(string message);
    error Bytes32AssertionFailed(bytes32 actual, bytes32 expected, string message);
    error IntAssertionFailed(int256 actual, int256 expected, string message);
    error UintAssertionFailed(uint256 actual, uint256 expected, string message);
    error AddressAssertionFailed(address actual, address expected, string message);

    function assertTrue(bool condition, string memory message) internal pure {
        if (!condition) revert AssertionFailed(message);
    }

    function assertFalse(bool condition, string memory message) internal pure {
        if (condition) revert AssertionFailed(message);
    }

    function assertEq(uint256 actual, uint256 expected, string memory message) internal pure {
        if (actual != expected) revert UintAssertionFailed(actual, expected, message);
    }

    function assertEq(int256 actual, int256 expected, string memory message) internal pure {
        if (actual != expected) revert IntAssertionFailed(actual, expected, message);
    }

    function assertEq(address actual, address expected, string memory message) internal pure {
        if (actual != expected) revert AddressAssertionFailed(actual, expected, message);
    }

    function assertEq(bytes32 actual, bytes32 expected, string memory message) internal pure {
        if (actual != expected) revert Bytes32AssertionFailed(actual, expected, message);
    }
}
