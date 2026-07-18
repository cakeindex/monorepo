// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ICoreWriter} from "../interfaces/ICoreWriter.sol";

/// @notice Test-only asynchronous HyperCore processor behind the exact CoreWriter ABI.
/// @dev sendRawAction deliberately performs no inner-payload validation and has no return,
///      matching the published 0x3333... emitter. Processing occurs only in later calls.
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

    error ProcessingTooEarly(uint64 eligibleBlock, uint64 currentBlock);
    error InvalidSubmission(uint256 index);
    error InvalidFill(uint256 fill, uint256 remaining);
    error TerminalSubmission();

    function sendRawAction(bytes calldata data) external override {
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
        } catch {}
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
