// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IHyperliquidCoreWriter} from "../../src/hyperevm/vendor/HyperliquidSystem.sol";

/// @title Etchable CoreWriter queue simulator
/// @notice Separates successful EVM enqueue from later HyperCore settlement and supports
/// synchronous failure, delayed full fill, delayed partial fill, and delayed rejection.
contract CoreWriterSimulator is IHyperliquidCoreWriter {
    bytes4 private constant IOC_LIMIT_ORDER_HEADER = 0x01000001;
    uint8 private constant IOC_TIME_IN_FORCE = 3;

    /// @notice Later HyperCore result configured for a queued action.
    enum Outcome {
        FullFill,
        PartialFill,
        Reject
    }

    /// @notice Behavior captured by the next enqueue.
    struct NextBehavior {
        Outcome outcome;
        uint64 delayL1Blocks;
        uint64 partialFillSizeX8;
        uint8 sizeDecimals;
        bool synchronousRevert;
        bool configured;
    }

    /// @notice Decoded queued IOC action plus its independent settlement behavior.
    struct QueuedAction {
        address user;
        bytes32 actionHash;
        uint32 asset;
        bool isBuy;
        uint64 limitPriceX8;
        uint64 requestedSizeX8;
        bool reduceOnly;
        uint128 cloid;
        uint64 queuedAtL1Block;
        uint64 eligibleAtL1Block;
        uint64 partialFillSizeX8;
        uint8 sizeDecimals;
        Outcome outcome;
        bool processed;
    }

    /// @notice Result returned to the higher-level simulator when an action is processed.
    struct Settlement {
        address user;
        uint32 asset;
        bool isBuy;
        bool reduceOnly;
        uint64 requestedSizeX8;
        uint64 filledSizeX8;
        uint8 sizeDecimals;
        Outcome outcome;
    }

    NextBehavior private _nextBehavior;
    QueuedAction[] private _queue;
    bytes[] private _rawActions;

    /// @notice L1 block currently visible to the simulated CoreWriter.
    uint64 public currentL1Block;

    /// @notice The next enqueue had no explicit simulator behavior.
    error NextBehaviorNotConfigured();
    /// @notice Simulates a synchronous system-contract revert before enqueue.
    error SynchronousCoreWriterFailure();
    /// @notice CoreWriter payload length did not match an IOC limit order.
    /// @param actual Supplied byte length.
    error InvalidActionLength(uint256 actual);
    /// @notice CoreWriter payload header was not version 1 / action ID 1.
    /// @param actual Supplied four-byte header.
    error InvalidActionHeader(bytes4 actual);
    /// @notice The adapter did not encode IOC as time-in-force 3.
    /// @param actual Supplied time-in-force byte.
    error InvalidTimeInForce(uint8 actual);
    /// @notice A requested queue element does not exist.
    /// @param index Requested zero-based queue index.
    error QueueIndexOutOfBounds(uint256 index);
    /// @notice An action was already processed by simulated HyperCore.
    /// @param index Zero-based queue index.
    error ActionAlreadyProcessed(uint256 index);
    /// @notice The configured L1 delay has not elapsed.
    /// @param actual Current simulated L1 block.
    /// @param eligible First eligible simulated L1 block.
    error ActionNotYetEligible(uint64 actual, uint64 eligible);
    /// @notice Partial-fill configuration was zero, full-sized, misaligned, or otherwise invalid.
    /// @param fillSizeX8 Configured partial x8 size.
    /// @param requestedSizeX8 Requested x8 size.
    error InvalidPartialFill(uint64 fillSizeX8, uint64 requestedSizeX8);
    /// @notice A simulated L1 block addition would overflow uint64.
    error SimulatedL1BlockOverflow();

    /// @notice Emitted when the simulator independently processes a queued action.
    /// @param index Zero-based queue index.
    /// @param outcome Configured HyperCore result.
    /// @param filledSizeX8 Filled x8 size, zero for rejection.
    event ActionProcessed(uint256 indexed index, Outcome outcome, uint64 filledSizeX8);

    /// @notice Sets the L1 block used for enqueue timestamps and delay checks.
    /// @param l1Block New simulated HyperCore block number.
    function setL1Block(uint64 l1Block) external {
        currentL1Block = l1Block;
    }

    /// @notice Configures behavior captured by exactly the next successful enqueue.
    /// @param outcome Later HyperCore result.
    /// @param delayL1Blocks Number of simulated L1 blocks before processing is eligible.
    /// @param partialFillSizeX8 Filled size for `PartialFill`; ignored otherwise.
    /// @param sizeDecimals Asset lot decimals used during later state application.
    /// @param synchronousRevert Whether the system-contract call itself should revert.
    function configureNext(
        Outcome outcome,
        uint64 delayL1Blocks,
        uint64 partialFillSizeX8,
        uint8 sizeDecimals,
        bool synchronousRevert
    ) external {
        _nextBehavior = NextBehavior({
            outcome: outcome,
            delayL1Blocks: delayL1Blocks,
            partialFillSizeX8: partialFillSizeX8,
            sizeDecimals: sizeDecimals,
            synchronousRevert: synchronousRevert,
            configured: true
        });
    }

    /// @inheritdoc IHyperliquidCoreWriter
    function sendRawAction(bytes calldata data) external {
        NextBehavior memory behavior = _nextBehavior;
        if (!behavior.configured) revert NextBehaviorNotConfigured();
        if (behavior.synchronousRevert) revert SynchronousCoreWriterFailure();
        delete _nextBehavior;

        if (data.length != 228) revert InvalidActionLength(data.length);
        bytes4 header = bytes4(data[:4]);
        if (header != IOC_LIMIT_ORDER_HEADER) revert InvalidActionHeader(header);

        (
            uint32 asset,
            bool isBuy,
            uint64 limitPriceX8,
            uint64 requestedSizeX8,
            bool reduceOnly,
            uint8 timeInForce,
            uint128 cloid
        ) = abi.decode(data[4:], (uint32, bool, uint64, uint64, bool, uint8, uint128));
        if (timeInForce != IOC_TIME_IN_FORCE) revert InvalidTimeInForce(timeInForce);
        if (type(uint64).max - currentL1Block < behavior.delayL1Blocks) {
            revert SimulatedL1BlockOverflow();
        }

        _queue.push(
            QueuedAction({
                user: msg.sender,
                actionHash: keccak256(data),
                asset: asset,
                isBuy: isBuy,
                limitPriceX8: limitPriceX8,
                requestedSizeX8: requestedSizeX8,
                reduceOnly: reduceOnly,
                cloid: cloid,
                queuedAtL1Block: currentL1Block,
                eligibleAtL1Block: currentL1Block + behavior.delayL1Blocks,
                partialFillSizeX8: behavior.partialFillSizeX8,
                sizeDecimals: behavior.sizeDecimals,
                outcome: behavior.outcome,
                processed: false
            })
        );
        _rawActions.push(data);
        emit RawAction(msg.sender, data);
    }

    /// @notice Processes one eligible action without publishing a new EVM read snapshot.
    /// @param index Zero-based queue index.
    /// @return settlement Decoded result for application to simulated Core state.
    function settle(uint256 index) external returns (Settlement memory settlement) {
        if (index >= _queue.length) revert QueueIndexOutOfBounds(index);
        QueuedAction storage action = _queue[index];
        if (action.processed) revert ActionAlreadyProcessed(index);
        if (currentL1Block < action.eligibleAtL1Block) {
            revert ActionNotYetEligible(currentL1Block, action.eligibleAtL1Block);
        }

        uint64 filledSizeX8;
        if (action.outcome == Outcome.FullFill) {
            filledSizeX8 = action.requestedSizeX8;
        } else if (action.outcome == Outcome.PartialFill) {
            filledSizeX8 = action.partialFillSizeX8;
            uint64 lotMultiple = action.sizeDecimals <= 8 ? uint64(10 ** (8 - action.sizeDecimals)) : 0;
            if (
                filledSizeX8 == 0 || filledSizeX8 >= action.requestedSizeX8 || lotMultiple == 0
                    || filledSizeX8 % lotMultiple != 0
            ) {
                revert InvalidPartialFill(filledSizeX8, action.requestedSizeX8);
            }
        }

        action.processed = true;
        settlement = Settlement({
            user: action.user,
            asset: action.asset,
            isBuy: action.isBuy,
            reduceOnly: action.reduceOnly,
            requestedSizeX8: action.requestedSizeX8,
            filledSizeX8: filledSizeX8,
            sizeDecimals: action.sizeDecimals,
            outcome: action.outcome
        });
        emit ActionProcessed(index, action.outcome, filledSizeX8);
    }

    /// @notice Returns the number of accepted EVM enqueues.
    /// @return length Current queue length.
    function queueLength() external view returns (uint256 length) {
        length = _queue.length;
    }

    /// @notice Returns one decoded queued action.
    /// @param index Zero-based queue index.
    /// @return action Stored action and behavior.
    function queuedAction(uint256 index) external view returns (QueuedAction memory action) {
        if (index >= _queue.length) revert QueueIndexOutOfBounds(index);
        action = _queue[index];
    }

    /// @notice Returns the exact payload accepted for one enqueue.
    /// @param index Zero-based queue index.
    /// @return data Versioned raw action payload.
    function rawAction(uint256 index) external view returns (bytes memory data) {
        if (index >= _rawActions.length) revert QueueIndexOutOfBounds(index);
        data = _rawActions[index];
    }
}
