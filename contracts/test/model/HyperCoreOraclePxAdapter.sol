// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Exact raw-ABI adapter for HyperCore's published OraclePx read precompile.
/// @dev The native precompile accepts abi.encode(uint32) with no Solidity selector
///      and returns a single ABI word containing uint64. It does not return a
///      timestamp; Hyperliquid guarantees reads match the Core state used to build
///      the EVM block.
contract HyperCoreOraclePxAdapter {
    address public constant ORACLE_PX = 0x0000000000000000000000000000000000000807;

    error OraclePxReadFailed(uint32 asset);
    error MalformedOraclePxReturn(uint256 length);
    error OraclePxWordOutOfRange(uint256 value);

    function read(uint32 asset) external view returns (uint64 price) {
        (bool ok, bytes memory result) = ORACLE_PX.staticcall(abi.encode(asset));
        if (!ok) revert OraclePxReadFailed(asset);
        if (result.length != 32) revert MalformedOraclePxReturn(result.length);
        uint256 value = abi.decode(result, (uint256));
        if (value > type(uint64).max) revert OraclePxWordOutOfRange(value);
        price = uint64(value);
    }
}
