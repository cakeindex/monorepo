// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Test-only state source. It intentionally returns raw bytes so callers
///         must fail closed on malformed native-precompile responses.
contract OracleSimulator {
    mapping(uint8 => bytes) private _responses;
    bool public revertReads;

    error SimulatedReadFailure();

    function setPrice(uint8 asset, uint256 priceWad, uint256 updatedAt) external {
        _responses[asset] = abi.encode(priceWad, updatedAt);
    }

    function setRawResponse(uint8 asset, bytes calldata response) external {
        _responses[asset] = response;
    }

    function setRevertReads(bool shouldRevert) external {
        revertReads = shouldRevert;
    }

    function read(uint8 asset) external view returns (bytes memory) {
        if (revertReads) revert SimulatedReadFailure();
        return _responses[asset];
    }
}
