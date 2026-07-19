// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { ICoreWriter } from "../../src/interfaces/ICoreWriter.sol";

/// @notice Test-only asynchronous HyperCore processor behind the exact CoreWriter ABI.
/// @dev Unconfigured sendRawAction calls deliberately perform no inner-payload validation,
///      matching the published 0x3333... emitter. configureNext opts one call into the strict
///      queued-write model. Processing in either model occurs only in later calls.
contract CoreWriterSimulator is ICoreWriter {
    address public constant SYSTEM_ADDRESS = 0x3333333333333333333333333333333333333333;
    bytes4 public constant ORDER_HEADER = 0x01000001;
    uint256 public constant ORDER_PAYLOAD_LENGTH = 4 + 32 * 7;
    uint256 public constant PRICE_SCALE = 1e8;

    enum Status {
        None,
        Queued,
        PartiallyFilled,
        Filled,
        Rejected,
        Cancelled
    }

    struct Submission {
        address caller;
        bytes rawAction;
        uint64 submittedCoreBlock;
        bool activationEligible;
        Status status;
        uint64 requestedSize;
        uint64 filledSize;
        uint128 cloid;
    }

    struct DecodedOrder {
        uint32 asset;
        bool isBuy;
        uint64 limitPx;
        uint64 size;
        bool reduceOnly;
        uint8 tif;
        uint128 cloid;
    }

    /// @notice Later HyperCore result configured for a queued action.
    enum Outcome {
        FullFill,
        PartialFill,
        Reject
    }

    /// @notice Strict behavior captured by the next enqueue when explicitly configured.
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

    uint64 public coreBlock;
    uint64 public processingDelayBlocks = 1;
    Submission[] private _submissions;
    mapping(address => uint64) public activationEffectiveBlock;
    mapping(address => uint256) public collateralUsd;
    mapping(address => mapping(uint32 => int256)) public positionSize;
    mapping(address => mapping(uint32 => uint256)) public maxAbsPositionSize;
    mapping(bytes32 => uint256) private _submissionByOrderKeyPlusOne;

    bool public malformedReadEnabled;
    bytes private _malformedRead;

    NextBehavior private _nextBehavior;
    QueuedAction[] private _queue;
    bytes[] private _rawActions;

    /// @notice L1 block currently visible to strict queued-write simulation.
    uint64 public currentL1Block;

    error ProcessingTooEarly(uint64 eligibleBlock, uint64 currentBlock);
    error InvalidSubmission(uint256 index);
    error InvalidFill(uint256 fill, uint256 remaining);
    error TerminalSubmission();

    /// @notice Retained for selector compatibility with the former strict-only simulator.
    /// @dev The consolidated simulator intentionally uses permissive protocol-model behavior
    ///      when no next behavior is configured, so this error is no longer raised.
    error NextBehaviorNotConfigured();
    error SynchronousCoreWriterFailure();
    error InvalidActionLength(uint256 actual);
    error InvalidActionHeader(bytes4 actual);
    error InvalidTimeInForce(uint8 actual);
    error QueueIndexOutOfBounds(uint256 index);
    error ActionAlreadyProcessed(uint256 index);
    error ActionNotYetEligible(uint64 actual, uint64 eligible);
    error InvalidPartialFill(uint64 fillSizeX8, uint64 requestedSizeX8);
    error SimulatedL1BlockOverflow();

    /// @notice Emitted when the simulator independently processes a strict queued action.
    event ActionProcessed(uint256 indexed index, Outcome outcome, uint64 filledSizeX8);

    function sendRawAction(bytes calldata data) external override {
        NextBehavior memory behavior = _nextBehavior;
        if (behavior.configured) {
            if (behavior.synchronousRevert) revert SynchronousCoreWriterFailure();

            if (data.length != ORDER_PAYLOAD_LENGTH) revert InvalidActionLength(data.length);
            bytes4 header;
            assembly ("memory-safe") {
                header := calldataload(data.offset)
            }
            if (header != ORDER_HEADER) revert InvalidActionHeader(header);

            (
                uint32 asset,
                bool isBuy,
                uint64 limitPriceX8,
                uint64 requestedSizeX8,
                bool reduceOnly,
                uint8 timeInForce,
                uint128 cloid
            ) = abi.decode(data[4:], (uint32, bool, uint64, uint64, bool, uint8, uint128));
            if (timeInForce != 3) revert InvalidTimeInForce(timeInForce);
            if (type(uint64).max - currentL1Block < behavior.delayL1Blocks) {
                revert SimulatedL1BlockOverflow();
            }

            delete _nextBehavior;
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
            return;
        }

        _recordSubmission(data);
    }

    /// @notice Sets the L1 block used for strict enqueue timestamps and delay checks.
    function setL1Block(uint64 l1Block) external {
        currentL1Block = l1Block;
    }

    /// @notice Configures strict behavior captured by exactly the next successful enqueue.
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

    /// @notice Processes one eligible strict action without publishing a new read snapshot.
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

    function queueLength() external view returns (uint256) {
        return _queue.length;
    }

    function queuedAction(uint256 index) external view returns (QueuedAction memory action) {
        if (index >= _queue.length) revert QueueIndexOutOfBounds(index);
        action = _queue[index];
    }

    function rawAction(uint256 index) external view returns (bytes memory data) {
        if (index >= _rawActions.length) revert QueueIndexOutOfBounds(index);
        data = _rawActions[index];
    }

    /// @dev Records an unconfigured raw action in the permissive protocol-model log.
    function _recordSubmission(bytes calldata data) private {
        emit RawAction(msg.sender, data);

        _submissions.push();
        uint256 index = _submissions.length - 1;
        Submission storage entry = _submissions[index];
        entry.caller = msg.sender;
        entry.rawAction = data;
        entry.submittedCoreBlock = coreBlock;
        uint64 effectiveBlock = activationEffectiveBlock[msg.sender];
        entry.activationEligible = effectiveBlock != 0 && effectiveBlock <= coreBlock;
        entry.status = Status.Queued;

        // Index valid orders for test-only readback. Decode failure never changes the
        // success of sendRawAction; malformed data is rejected asynchronously.
        try this.decodeOrder(data) returns (DecodedOrder memory order) {
            entry.requestedSize = order.size;
            entry.cloid = order.cloid;
            bytes32 key = _orderKey(msg.sender, order.cloid);
            if (_submissionByOrderKeyPlusOne[key] == 0) {
                _submissionByOrderKeyPlusOne[key] = index + 1;
            }
        } catch { }
    }

    function decodeOrder(bytes calldata data) external pure returns (DecodedOrder memory order) {
        if (data.length != ORDER_PAYLOAD_LENGTH) revert InvalidSubmission(type(uint256).max);
        bytes4 header;
        assembly ("memory-safe") {
            header := calldataload(data.offset)
        }
        if (header != ORDER_HEADER) revert InvalidSubmission(type(uint256).max);
        (order.asset, order.isBuy, order.limitPx, order.size, order.reduceOnly, order.tif, order.cloid) =
            abi.decode(data[4:], (uint32, bool, uint64, uint64, bool, uint8, uint128));
        if (order.tif == 0 || order.tif > 3 || order.size == 0 || order.limitPx == 0) {
            revert InvalidSubmission(type(uint256).max);
        }
    }

    /// @notice Activation becomes visible at the next simulated Core block.
    function activate(address account) external {
        if (activationEffectiveBlock[account] == 0) {
            activationEffectiveBlock[account] = coreBlock + 1;
        }
    }

    function advanceCoreBlock() external {
        unchecked {
            ++coreBlock;
        }
    }

    function setProcessingDelay(uint64 delayBlocks) external {
        processingDelayBlocks = delayBlocks;
    }

    function setCollateral(address account, uint256 amountUsd) external {
        collateralUsd[account] = amountUsd;
    }

    function setPosition(address account, uint32 asset, int256 size) external {
        positionSize[account][asset] = size;
    }

    function setMaxAbsPosition(address account, uint32 asset, uint256 size) external {
        maxAbsPositionSize[account][asset] = size;
    }

    /// @notice Processes a limit order after the configured delay.
    /// @param fillIncrement action-specific order fill, not a generic CoreWriter fill.
    function processOrder(uint256 index, uint64 fillIncrement, bool forceReject) external {
        if (index >= _submissions.length) revert InvalidSubmission(index);
        Submission storage entry = _submissions[index];
        if (entry.status == Status.Filled || entry.status == Status.Rejected || entry.status == Status.Cancelled) {
            revert TerminalSubmission();
        }

        uint64 eligibleBlock = entry.submittedCoreBlock + processingDelayBlocks;
        if (coreBlock < eligibleBlock) revert ProcessingTooEarly(eligibleBlock, coreBlock);

        DecodedOrder memory order;
        try this.decodeOrder(entry.rawAction) returns (DecodedOrder memory decoded) {
            order = decoded;
        } catch {
            entry.status = Status.Rejected;
            return;
        }

        uint256 notionalUsd = uint256(order.limitPx) * order.size / PRICE_SCALE;
        if (forceReject || !entry.activationEligible || (order.isBuy && notionalUsd > collateralUsd[entry.caller])) {
            entry.status = Status.Rejected;
            return;
        }

        uint256 remaining = uint256(order.size) - entry.filledSize;
        if (fillIncrement > remaining) revert InvalidFill(fillIncrement, remaining);
        int256 currentPosition = positionSize[entry.caller][order.asset];
        if (
            order.reduceOnly
                && ((order.isBuy && (currentPosition >= 0 || fillIncrement > _abs(currentPosition)))
                    || (!order.isBuy && (currentPosition <= 0 || fillIncrement > uint256(currentPosition))))
        ) {
            entry.status = Status.Rejected;
            return;
        }
        int256 fillDelta = int256(uint256(fillIncrement));
        if (!order.isBuy) fillDelta = -fillDelta;
        int256 nextPosition = currentPosition + fillDelta;
        uint256 positionLimit = maxAbsPositionSize[entry.caller][order.asset];
        if (positionLimit != 0 && _abs(nextPosition) > positionLimit) {
            entry.status = Status.Rejected;
            return;
        }

        entry.filledSize += fillIncrement;
        positionSize[entry.caller][order.asset] = nextPosition;
        entry.status = entry.filledSize == order.size ? Status.Filled : Status.PartiallyFilled;
    }

    function cancelOrder(uint256 index) external {
        if (index >= _submissions.length) revert InvalidSubmission(index);
        Submission storage entry = _submissions[index];
        if (entry.status == Status.Filled || entry.status == Status.Rejected) revert TerminalSubmission();
        uint64 eligibleBlock = entry.submittedCoreBlock + processingDelayBlocks;
        if (coreBlock < eligibleBlock) revert ProcessingTooEarly(eligibleBlock, coreBlock);
        entry.status = Status.Cancelled;
    }

    function setMalformedRead(bytes calldata rawData, bool enabled) external {
        _malformedRead = rawData;
        malformedReadEnabled = enabled;
    }

    /// @notice Test-only stand-in for independently read HyperCore order state.
    /// @dev This is not part of CoreWriter and is never called synchronously by it.
    function readOrder(address account, uint128 cloid) external view returns (bytes memory) {
        if (malformedReadEnabled) return _malformedRead;
        uint256 plusOne = _submissionByOrderKeyPlusOne[_orderKey(account, cloid)];
        if (plusOne == 0) return abi.encode(uint8(Status.None), uint64(0), uint64(0));
        Submission storage entry = _submissions[plusOne - 1];
        return abi.encode(uint8(entry.status), entry.requestedSize, entry.filledSize);
    }

    function submissionsLength() external view returns (uint256) {
        return _submissions.length;
    }

    function getSubmission(uint256 index) external view returns (Submission memory) {
        return _submissions[index];
    }

    function _orderKey(address account, uint128 cloid) private pure returns (bytes32) {
        return keccak256(abi.encode(account, cloid));
    }

    function _abs(int256 value) private pure returns (uint256) {
        unchecked {
            return value >= 0 ? uint256(value) : uint256(-(value + 1)) + 1;
        }
    }
}
