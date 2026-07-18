// SPDX-License-Identifier: MIT
pragma solidity ^0.8.19;

interface Vm {
    function warp(uint256 newTimestamp) external;
    function prank(address sender) external;
    function startPrank(address sender) external;
    function stopPrank() external;
    function expectRevert(bytes4 revertData) external;
    function expectRevert(bytes calldata revertData) external;
    function expectPartialRevert(bytes4 revertData) external;
    function expectEmit(bool checkTopic1, bool checkTopic2, bool checkTopic3, bool checkData, address emitter) external;
}

abstract contract TestBase {
    // Keep the conventional Foundry `vm` spelling in tests.
    // forge-lint: disable-next-line(screaming-snake-case-const)
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    error AssertionFailed();
    error AssertionEqUint(uint256 actual, uint256 expected);
    error AssertionEqInt(int256 actual, int256 expected);
    error AssertionEqAddress(address actual, address expected);
    error AssertionEqBytes32(bytes32 actual, bytes32 expected);

    function assertTrue(bool condition) internal pure {
        if (!condition) revert AssertionFailed();
    }

    function assertFalse(bool condition) internal pure {
        if (condition) revert AssertionFailed();
    }

    function assertEq(uint256 actual, uint256 expected) internal pure {
        if (actual != expected) revert AssertionEqUint(actual, expected);
    }

    function assertEq(int256 actual, int256 expected) internal pure {
        if (actual != expected) revert AssertionEqInt(actual, expected);
    }

    function assertEq(address actual, address expected) internal pure {
        if (actual != expected) revert AssertionEqAddress(actual, expected);
    }

    function assertEq(bytes32 actual, bytes32 expected) internal pure {
        if (actual != expected) revert AssertionEqBytes32(actual, expected);
    }
}
