// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { Test } from "forge-std/Test.sol";
import { stdMath } from "forge-std/StdMath.sol";

/// @notice Shared base for the CAKE contract test suite.
/// @dev Each issue branch was authored in an isolated worktree without `lib/forge-std`
/// installed, so this base originally hand-rolled its own `Vm` interface and assertions.
/// The merged tree does vendor forge-std, so the base now extends `forge-std/Test` and
/// inherits the full cheatcode surface and assertion set. Only helpers that forge-std does
/// not provide are declared here.
abstract contract TestBase is Test {
    error AssertionUnexpectedSuccess();
    error AssertionRevertDataTooShort(bytes returnData);
    error AssertionRevertSelectorFailed(bytes4 actual, bytes4 expected);

    /// @dev Asserts that a low-level call reverted with exactly `expected` as its error selector.
    function assertRevertSelector(bool success, bytes memory returnData, bytes4 expected)
        internal
        pure
    {
        if (success) revert AssertionUnexpectedSuccess();
        if (returnData.length < 4) revert AssertionRevertDataTooShort(returnData);

        bytes4 actual = bytes4(returnData[0]) | (bytes4(returnData[1]) >> 8)
            | (bytes4(returnData[2]) >> 16) | (bytes4(returnData[3]) >> 24);
        if (actual != expected) revert AssertionRevertSelectorFailed(actual, expected);
    }

    /// @dev Exposes forge-std's signed absolute-value helper to legacy call sites.
    function abs(int256 value) internal pure returns (uint256) {
        return stdMath.abs(value);
    }
}
