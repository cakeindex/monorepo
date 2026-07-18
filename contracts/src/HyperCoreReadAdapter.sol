// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { IHyperCoreRead } from "./interfaces/IHyperCoreRead.sol";

/// @notice Typed adapter for the official HyperCore L1 read precompiles.
/// @dev Precompile inputs are raw ABI values without a function selector. Calls are deliberately
///      gas-capped because an invalid asset consumes all gas forwarded to its precompile frame.
contract HyperCoreReadAdapter is IHyperCoreRead {
    struct Position {
        int64 szi;
        uint64 entryNtl;
        int64 isolatedRawUsd;
        uint32 leverage;
        bool isIsolated;
    }

    struct PerpAssetInfo {
        string coin;
        uint32 marginTableId;
        uint8 szDecimals;
        uint8 maxLeverage;
        bool onlyIsolated;
    }

    struct Bbo {
        uint64 bid;
        uint64 ask;
    }

    address public constant POSITION2_PRECOMPILE = address(0x0813);
    address public constant ORACLE_PX_PRECOMPILE = address(0x0807);
    address public constant L1_BLOCK_NUMBER_PRECOMPILE = address(0x0809);
    address public constant PERP_ASSET_INFO_PRECOMPILE = address(0x080a);
    address public constant BBO_PRECOMPILE = address(0x080e);
    address public constant CORE_USER_EXISTS_PRECOMPILE = address(0x0810);

    uint256 internal constant PRECOMPILE_GAS_LIMIT = 500_000;

    error PrecompileCallFailed(address precompile);
    error MalformedPrecompileResponse(address precompile);

    function coreUserExists(address user) external view returns (bool exists) {
        bytes memory result = _read(CORE_USER_EXISTS_PRECOMPILE, abi.encode(user));
        if (result.length != 32) {
            revert MalformedPrecompileResponse(CORE_USER_EXISTS_PRECOMPILE);
        }
        return abi.decode(result, (bool));
    }

    function position(address user, uint32 asset) external view returns (int64 szi) {
        bytes memory result = _read(POSITION2_PRECOMPILE, abi.encode(user, asset));
        if (result.length < 160) revert MalformedPrecompileResponse(POSITION2_PRECOMPILE);
        return abi.decode(result, (Position)).szi;
    }

    function oraclePx(uint32 asset) external view returns (uint64 price) {
        bytes memory result = _read(ORACLE_PX_PRECOMPILE, abi.encode(asset));
        if (result.length != 32) revert MalformedPrecompileResponse(ORACLE_PX_PRECOMPILE);
        return abi.decode(result, (uint64));
    }

    function bbo(uint32 asset) external view returns (uint64 bid, uint64 ask) {
        bytes memory result = _read(BBO_PRECOMPILE, abi.encode(asset));
        if (result.length < 64) revert MalformedPrecompileResponse(BBO_PRECOMPILE);
        Bbo memory value = abi.decode(result, (Bbo));
        return (value.bid, value.ask);
    }

    function l1BlockNumber() external view returns (uint64 blockNumber) {
        bytes memory result = _read(L1_BLOCK_NUMBER_PRECOMPILE, bytes(""));
        if (result.length != 32) {
            revert MalformedPrecompileResponse(L1_BLOCK_NUMBER_PRECOMPILE);
        }
        return abi.decode(result, (uint64));
    }

    function perpSzDecimals(uint32 asset) external view returns (uint8 szDecimals) {
        bytes memory result = _read(PERP_ASSET_INFO_PRECOMPILE, abi.encode(asset));
        if (result.length < 160) {
            revert MalformedPrecompileResponse(PERP_ASSET_INFO_PRECOMPILE);
        }
        return abi.decode(result, (PerpAssetInfo)).szDecimals;
    }

    function _read(address precompile, bytes memory input)
        private
        view
        returns (bytes memory result)
    {
        bool success;
        (success, result) = precompile.staticcall{ gas: PRECOMPILE_GAS_LIMIT }(input);
        if (!success) revert PrecompileCallFailed(precompile);
    }
}
