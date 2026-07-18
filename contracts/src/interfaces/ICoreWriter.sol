// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Canonical HyperCore write system-contract interface.
/// @dev The system implementation is deployed at 0x3333...3333. A successful call only enqueues
///      an action; it does not report whether HyperCore later accepted or filled it. A separate
///      coordinator may target a vault forwarder with this same ABI so the vault remains the
///      immediate caller observed by the canonical writer.
interface ICoreWriter {
    function sendRawAction(bytes calldata data) external;
}
