// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface Vm {
    struct Log {
        bytes32[] topics;
        bytes data;
        address emitter;
    }

    function addr(uint256 privateKey) external pure returns (address);
    function assume(bool condition) external pure;
    function deal(address account, uint256 newBalance) external;
    function warp(uint256 newTimestamp) external;
    function roll(uint256 newHeight) external;
    function etch(address target, bytes calldata runtimeCode) external;
    function prank(address sender) external;
    function startPrank(address sender) external;
    function stopPrank() external;
    function expectRevert() external;
    function expectRevert(bytes4 selector) external;
    function expectRevert(bytes calldata revertData) external;
    function expectCall(address callee, bytes calldata data) external;
    function mockCall(address callee, bytes calldata data, bytes calldata returnData) external;
    function mockCallRevert(address callee, bytes calldata data, bytes calldata revertData) external;
    function clearMockedCalls() external;
    function recordLogs() external;
    function getRecordedLogs() external returns (Log[] memory);
    function envOr(string calldata name, bool fallbackValue) external view returns (bool);
    function envString(string calldata name) external view returns (string memory);
    function envUint(string calldata name) external view returns (uint256);
    function createSelectFork(string calldata urlOrAlias, uint256 blockNumber) external returns (uint256);
    function skip(bool skipTest, string calldata reason) external;
    function targetContract(address newTargetedContract) external;
}

abstract contract TestBase {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    error AssertionFailed();
    error AssertionEqUint(uint256 left, uint256 right);
    error AssertionEqInt(int256 left, int256 right);
    error AssertionEqAddress(address left, address right);
    error AssertionEqBytes32(bytes32 left, bytes32 right);
    error AssertionTrueFailed();
    error AssertionLe(uint256 left, uint256 right);
    error AssertionGe(uint256 left, uint256 right);

    function assertTrue(bool condition) internal pure {
        if (!condition) revert AssertionTrueFailed();
    }

    function assertFalse(bool condition) internal pure {
        if (condition) revert AssertionFailed();
    }

    function assertEq(uint256 left, uint256 right) internal pure {
        if (left != right) revert AssertionEqUint(left, right);
    }

    function assertEq(int256 left, int256 right) internal pure {
        if (left != right) revert AssertionEqInt(left, right);
    }

    function assertEq(address left, address right) internal pure {
        if (left != right) revert AssertionEqAddress(left, right);
    }

    function assertEq(bytes32 left, bytes32 right) internal pure {
        if (left != right) revert AssertionEqBytes32(left, right);
    }

    function assertEq(bool left, bool right) internal pure {
        if (left != right) revert AssertionFailed();
    }

    function assertEq(bytes memory left, bytes memory right) internal pure {
        if (keccak256(left) != keccak256(right)) revert AssertionFailed();
    }

    function assertLe(uint256 left, uint256 right) internal pure {
        if (left > right) revert AssertionLe(left, right);
    }

    function assertGe(uint256 left, uint256 right) internal pure {
        if (left < right) revert AssertionGe(left, right);
    }

    function bound(uint256 value, uint256 minimum, uint256 maximum) internal pure returns (uint256) {
        if (minimum > maximum) revert AssertionFailed();
        if (minimum == maximum) return minimum;
        unchecked {
            uint256 size = maximum - minimum + 1;
            if (size == 0) return value;
            return minimum + (value % size);
        }
    }

    function boundInt(int256 value, int256 minimum, int256 maximum) internal pure returns (int256) {
        if (minimum > maximum) revert AssertionFailed();
        uint256 size = uint256(maximum - minimum) + 1;
        uint256 normalized;
        assembly ("memory-safe") {
            normalized := value
        }
        return minimum + int256(normalized % size);
    }

    function abs(int256 value) internal pure returns (uint256) {
        unchecked {
            return value < 0 ? uint256(-(value + 1)) + 1 : uint256(value);
        }
    }

    function makeAddr(string memory label) internal pure returns (address) {
        return vm.addr(uint256(keccak256(bytes(label))));
    }
}
