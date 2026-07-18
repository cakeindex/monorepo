// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Exact published HyperEVM CoreWriter surface.
interface ICoreWriter {
    event RawAction(address indexed user, bytes data);

    function sendRawAction(bytes calldata data) external;
}

