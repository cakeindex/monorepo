// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface Vm {
    function warp(uint256 newTimestamp) external;

    function prank(address sender) external;
}

abstract contract TestBase {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    error AssertionFailed();
    error AssertionEqUint(uint256 left, uint256 right);
    error AssertionEqInt(int256 left, int256 right);
    error AssertionEqBytes32(bytes32 left, bytes32 right);
    error AssertionEqBool(bool left, bool right);
    error AssertionWrongSelector(bytes4 actual, bytes4 expected);

    function assertTrue(bool value) internal pure {
        if (!value) revert AssertionFailed();
    }

    function assertFalse(bool value) internal pure {
        if (value) revert AssertionFailed();
    }

    function assertEq(uint256 left, uint256 right) internal pure {
        if (left != right) revert AssertionEqUint(left, right);
    }

    function assertEq(int256 left, int256 right) internal pure {
        if (left != right) revert AssertionEqInt(left, right);
    }

    function assertEq(bytes32 left, bytes32 right) internal pure {
        if (left != right) revert AssertionEqBytes32(left, right);
    }

    function assertEq(bool left, bool right) internal pure {
        if (left != right) revert AssertionEqBool(left, right);
    }

    function assertLe(uint256 left, uint256 right) internal pure {
        if (left > right) revert AssertionFailed();
    }

    function assertLt(uint256 left, uint256 right) internal pure {
        if (left >= right) revert AssertionFailed();
    }

    function assertGt(uint256 left, uint256 right) internal pure {
        if (left <= right) revert AssertionFailed();
    }

    function assertRevertSelector(bool success, bytes memory returnData, bytes4 expected)
        internal
        pure
    {
        if (success || returnData.length < 4) revert AssertionFailed();
        bytes4 actual;
        assembly ("memory-safe") {
            actual := mload(add(returnData, 0x20))
        }
        if (actual != expected) revert AssertionWrongSelector(actual, expected);
    }

    function bound(uint256 value, uint256 minimum, uint256 maximum)
        internal
        pure
        returns (uint256)
    {
        if (minimum > maximum) revert AssertionFailed();
        if (value >= minimum && value <= maximum) return value;
        uint256 size = maximum - minimum + 1;
        return minimum + (value % size);
    }
}
