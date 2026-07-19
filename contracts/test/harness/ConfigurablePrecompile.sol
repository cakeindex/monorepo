// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title Etchable raw-precompile simulator
/// @notice Maps exact raw calldata to either arbitrary return bytes or a child-frame gas burn.
contract ConfigurablePrecompile {
    /// @notice Behavior for one raw precompile input.
    enum Mode {
        Unconfigured,
        Return,
        ConsumeGas
    }

    struct Response {
        /// @notice Arbitrary bytes returned for this exact input.
        bytes data;
        /// @notice Configured return or gas-burn behavior.
        Mode mode;
    }

    mapping(bytes32 inputHash => Response response) private _responses;

    /// @notice No simulated result exists for the raw input.
    /// @param inputHash Hash of the unrecognized calldata.
    error UnconfiguredPrecompileInput(bytes32 inputHash);

    /// @notice Configures exact bytes to return for one raw input.
    /// @param input Raw selector-less precompile calldata.
    /// @param output Arbitrary simulated return data.
    function setResponse(bytes calldata input, bytes calldata output) external {
        _responses[keccak256(input)] = Response({ data: output, mode: Mode.Return });
    }

    /// @notice Configures one raw input to consume all gas forwarded to the child call frame.
    /// @param input Raw selector-less precompile calldata.
    function setGasBurn(bytes calldata input) external {
        _responses[keccak256(input)].mode = Mode.ConsumeGas;
    }

    /// @notice Clears any configured behavior for one raw input.
    /// @param input Raw selector-less precompile calldata.
    function clear(bytes calldata input) external {
        delete _responses[keccak256(input)];
    }

    /// @notice Implements selector-less HyperCore precompile behavior.
    fallback() external {
        bytes32 inputHash = keccak256(msg.data);
        Response storage configured = _responses[inputHash];
        if (configured.mode == Mode.Unconfigured) revert UnconfiguredPrecompileInput(inputHash);
        if (configured.mode == Mode.ConsumeGas) {
            assembly ("memory-safe") {
                invalid()
            }
        }

        bytes memory output = configured.data;
        assembly ("memory-safe") {
            return(add(output, 0x20), mload(output))
        }
    }
}
