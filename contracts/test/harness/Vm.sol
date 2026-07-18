// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title Minimal Foundry cheatcode interface used by the HyperCore harness
interface Vm {
    /// @notice Replaces the runtime code at `target`.
    /// @param target Address whose code is replaced.
    /// @param newRuntimeBytecode Replacement runtime bytecode.
    function etch(address target, bytes calldata newRuntimeBytecode) external;

    /// @notice Expects the next call to revert with a matching selector.
    /// @param revertDataSelector Expected custom-error selector.
    function expectRevert(bytes4 revertDataSelector) external;

    /// @notice Expects the next call to revert with exact bytes.
    /// @param revertData Expected complete revert data.
    function expectRevert(bytes calldata revertData) external;

    /// @notice Expects the next call to revert with data beginning with a selector.
    /// @param revertDataSelector Expected custom-error selector prefix.
    function expectPartialRevert(bytes4 revertDataSelector) external;
}

/// @title Foundry cheatcode address helper
library VmAddress {
    /// @notice Address at which Foundry exposes the `Vm` cheatcodes.
    Vm internal constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
}
