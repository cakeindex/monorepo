// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface Vm {
    function etch(address target, bytes calldata newRuntimeBytecode) external;
    function expectRevert(bytes4 revertData) external;
    function expectRevert(bytes calldata revertData) external;
    function prank(address msgSender) external;
    function roll(uint256 newHeight) external;
    function startPrank(address msgSender) external;
    function stopPrank() external;
    function warp(uint256 newTimestamp) external;
}

abstract contract TestBase {
    // Foundry's conventional cheatcode handle is intentionally lowercase.
    // forge-lint: disable-next-line(screaming-snake-case-const)
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    error AssertionFailed();
    error AssertionEqUint256Failed(uint256 left, uint256 right);
    error AssertionEqAddressFailed(address left, address right);
    error AssertionEqBytes32Failed(bytes32 left, bytes32 right);
    error AssertionEqBytesFailed(bytes left, bytes right);

    function assertTrue(bool condition) internal pure {
        if (!condition) revert AssertionFailed();
    }

    function assertFalse(bool condition) internal pure {
        if (condition) revert AssertionFailed();
    }

    function assertEq(uint256 left, uint256 right) internal pure {
        if (left != right) revert AssertionEqUint256Failed(left, right);
    }

    function assertEq(address left, address right) internal pure {
        if (left != right) revert AssertionEqAddressFailed(left, right);
    }

    function assertEq(bytes32 left, bytes32 right) internal pure {
        if (left != right) revert AssertionEqBytes32Failed(left, right);
    }

    function assertEq(bytes memory left, bytes memory right) internal pure {
        if (keccak256(left) != keccak256(right)) revert AssertionEqBytesFailed(left, right);
    }
}
