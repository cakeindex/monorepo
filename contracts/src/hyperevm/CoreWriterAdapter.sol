// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { IHyperliquidCoreWriter } from "./vendor/HyperliquidSystem.sol";

/// @title CAKE CoreWriter adapter
/// @notice Queues only IOC limit orders and executes inline in the consuming vault's context,
/// preserving the vault as the HyperCore action owner. A successful call is only an enqueue
/// acknowledgement and must never be interpreted as order acceptance or a fill.
library CoreWriterAdapter {
    /// @notice Official HyperCore write-system contract.
    address internal constant CORE_WRITER = 0x3333333333333333333333333333333333333333;

    /// @notice Current official CoreWriter action-encoding version.
    uint8 internal constant ENCODING_VERSION = 1;
    /// @notice Official action ID for limit orders.
    uint24 internal constant LIMIT_ORDER_ACTION_ID = 1;
    /// @notice Official time-in-force encoding for immediate-or-cancel.
    uint8 internal constant IOC_TIME_IN_FORCE = 3;
    /// @notice Decimal scale required for CoreWriter price and size fields.
    uint8 internal constant ACTION_SIZE_DECIMALS = 8;
    /// @notice Bounded writer stipend; official basic calls use about 47k gas.
    uint256 internal constant CORE_WRITER_CALL_GAS = 500_000;
    /// @notice First official spot-order asset ID (`10_000 + spot index`).
    uint32 internal constant FIRST_SPOT_ASSET_ID = 10_000;
    /// @notice Exclusive upper bound reserved after CAKE's supported spot namespace.
    uint32 internal constant MAX_SUPPORTED_ASSET_ID = 100_000;
    /// @notice Maximum significant figures accepted for noninteger HyperCore prices.
    uint8 internal constant MAX_PRICE_SIGNIFICANT_FIGURES = 5;

    /// @notice Parameters for the protocol's only supported CoreWriter action.
    struct IocOrder {
        /// @notice Default-perp index or spot ID (`10_000 + spot index`), below 100,000.
        uint32 asset;
        /// @notice True to buy, false to sell.
        bool isBuy;
        /// @notice Positive limit price scaled by 1e8.
        uint64 limitPriceX8;
        /// @notice Positive order size scaled by 1e8.
        uint64 sizeX8;
        /// @notice Whether the order may only reduce an existing position.
        bool reduceOnly;
        /// @notice Nonzero client order ID used to correlate later state changes.
        uint128 cloid;
        /// @notice Asset size decimals from the validated read adapter, used for tick/lot checks.
        uint8 sizeDecimals;
    }

    /// @notice The CoreWriter system contract is missing at its official address.
    /// @param writer Expected official CoreWriter address.
    error CoreWriterUnavailable(address writer);

    /// @notice The CoreWriter call reverted or exhausted the gas available to it.
    /// @param writer Official CoreWriter address that rejected the call.
    error CoreWriterCallFailed(address writer);

    /// @notice CoreWriter returned bytes even though the official ABI returns nothing.
    /// @param length Unexpected return-data length.
    error UnexpectedCoreWriterReturnData(uint256 length);

    /// @notice An order field that must be positive was zero.
    /// @param field ABI field name encoded as a short bytes32 label.
    error ZeroOrderValue(bytes32 field);

    /// @notice Asset size decimals exceed CoreWriter's x8 size precision.
    /// @param provided Supplied size decimals.
    /// @param maximum Maximum supported decimals.
    error UnsupportedSizeDecimals(uint8 provided, uint8 maximum);

    /// @notice Order size is not aligned to the asset's lot precision.
    /// @param sizeX8 Supplied x8 order size.
    /// @param requiredMultiple Required x8 multiple for one smallest lot.
    error MisalignedOrderSize(uint64 sizeX8, uint64 requiredMultiple);

    /// @notice The order's raw lot count cannot fit HyperCore's signed position type.
    /// @param rawLots Requested number of smallest position lots.
    error PositionSizeOverflow(uint64 rawLots);

    /// @notice The order targets an asset namespace not enabled for the CAKE protocol.
    /// @param asset Rejected HyperCore asset ID.
    error UnsupportedAssetId(uint32 asset);

    /// @notice A raw x8 limit price violates the asset's maximum decimal precision.
    /// @param limitPriceX8 Supplied x8 price.
    /// @param requiredMultiple Smallest valid x8 tick multiple.
    error MisalignedLimitPrice(uint64 limitPriceX8, uint64 requiredMultiple);

    /// @notice A noninteger limit price has more than five significant figures.
    /// @param limitPriceX8 Supplied x8 price.
    /// @param significantFigures Count after removing insignificant zeros.
    error TooManyPriceSignificantFigures(uint64 limitPriceX8, uint8 significantFigures);

    /// @notice HyperCore spot orders do not support the perp-only reduce flag.
    /// @param asset Rejected spot asset ID.
    error ReduceOnlySpotOrder(uint32 asset);

    /// @notice Emitted by the vault when CoreWriter acknowledges an IOC enqueue.
    /// @dev This event intentionally says `Queued`; it is not evidence of execution.
    /// @param actionHash Hash of the exact versioned CoreWriter action payload.
    /// @param cloid Client order ID used for later reconciliation.
    /// @param asset HyperCore asset ID.
    /// @param isBuy True for a buy, false for a sell.
    /// @param limitPriceX8 Limit price scaled by 1e8.
    /// @param sizeX8 Order size scaled by 1e8.
    /// @param reduceOnly Whether the order can only reduce exposure.
    event IocOrderQueued(
        bytes32 indexed actionHash,
        uint128 indexed cloid,
        uint32 indexed asset,
        bool isBuy,
        uint64 limitPriceX8,
        uint64 sizeX8,
        bool reduceOnly
    );

    /// @notice Queues an IOC limit order at the official CoreWriter address.
    /// @dev The caller must record the current L1 block before calling and confirm execution
    /// only from position/balance changes in a strictly newer read snapshot.
    /// @param order Validated order parameters.
    /// @return actionHash Hash of the enqueued payload, not an execution receipt.
    function queueIocOrder(IocOrder memory order) internal returns (bytes32 actionHash) {
        _validate(order);

        bytes memory action = abi.encodePacked(
            ENCODING_VERSION,
            LIMIT_ORDER_ACTION_ID,
            abi.encode(
                order.asset,
                order.isBuy,
                order.limitPriceX8,
                order.sizeX8,
                order.reduceOnly,
                IOC_TIME_IN_FORCE,
                order.cloid
            )
        );
        actionHash = keccak256(action);

        address writer = CORE_WRITER;
        if (writer.code.length == 0) revert CoreWriterUnavailable(writer);

        bytes memory callData = abi.encodeCall(IHyperliquidCoreWriter.sendRawAction, (action));
        bool success;
        uint256 returnDataLength;
        uint256 callGas = CORE_WRITER_CALL_GAS;
        assembly ("memory-safe") {
            success := call(callGas, writer, 0, add(callData, 0x20), mload(callData), 0, 0)
            returnDataLength := returndatasize()
        }
        if (!success) revert CoreWriterCallFailed(writer);
        if (returnDataLength != 0) revert UnexpectedCoreWriterReturnData(returnDataLength);

        emit IocOrderQueued(
            actionHash, order.cloid, order.asset, order.isBuy, order.limitPriceX8, order.sizeX8, order.reduceOnly
        );
    }

    /// @notice Validates CoreWriter units and position representability.
    /// @param order Candidate IOC order.
    function _validate(IocOrder memory order) private pure {
        if (order.limitPriceX8 == 0) revert ZeroOrderValue("limitPriceX8");
        if (order.sizeX8 == 0) revert ZeroOrderValue("sizeX8");
        if (order.cloid == 0) revert ZeroOrderValue("cloid");
        if (order.asset >= MAX_SUPPORTED_ASSET_ID) revert UnsupportedAssetId(order.asset);

        bool isSpot = order.asset >= FIRST_SPOT_ASSET_ID;
        uint8 maximumSizeDecimals = isSpot ? ACTION_SIZE_DECIMALS : 6;
        if (order.sizeDecimals > maximumSizeDecimals) {
            revert UnsupportedSizeDecimals(order.sizeDecimals, maximumSizeDecimals);
        }
        if (isSpot && order.reduceOnly) revert ReduceOnlySpotOrder(order.asset);

        _validateLimitPrice(order.limitPriceX8, order.sizeDecimals, isSpot);

        uint64 lotMultiple = uint64(10 ** (ACTION_SIZE_DECIMALS - order.sizeDecimals));
        if (order.sizeX8 % lotMultiple != 0) revert MisalignedOrderSize(order.sizeX8, lotMultiple);

        uint64 rawLots = order.sizeX8 / lotMultiple;
        if (rawLots > uint64(type(int64).max)) revert PositionSizeOverflow(rawLots);
    }

    /// @notice Enforces HyperCore's decimal tick and five-significant-figure rules.
    /// @param limitPriceX8 Candidate price scaled by 1e8.
    /// @param sizeDecimals Validated asset size decimals.
    /// @param isSpot Whether the asset uses spot's eight-decimal price ceiling.
    function _validateLimitPrice(uint64 limitPriceX8, uint8 sizeDecimals, bool isSpot) private pure {
        uint8 maximumPriceDecimals = (isSpot ? 8 : 6) - sizeDecimals;
        uint64 tickMultiple = uint64(10 ** (ACTION_SIZE_DECIMALS - maximumPriceDecimals));
        if (limitPriceX8 % tickMultiple != 0) revert MisalignedLimitPrice(limitPriceX8, tickMultiple);

        if (limitPriceX8 % 1e8 == 0) return; // Integer prices have no significant-figure cap.
        uint64 significantValue = limitPriceX8;
        while (significantValue % 10 == 0) significantValue /= 10;

        uint8 significantFigures;
        while (significantValue != 0) {
            ++significantFigures;
            significantValue /= 10;
        }
        if (significantFigures > MAX_PRICE_SIGNIFICANT_FIGURES) {
            revert TooManyPriceSignificantFigures(limitPriceX8, significantFigures);
        }
    }
}
