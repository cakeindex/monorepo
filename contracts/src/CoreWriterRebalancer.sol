// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { ICoreWriter } from "./interfaces/ICoreWriter.sol";
import { IHyperCoreRead } from "./hyperevm/interfaces/IHyperCoreRead.sol";
import { CoreWriterActions } from "./libraries/CoreWriterActions.sol";

/// @notice Keeper-driven state machine for delayed HyperCore perp rebalances.
/// @dev CoreWriter assigns an action to its immediate caller. An inheriting vault can therefore
///      pass the canonical writer directly with CORE_ACCOUNT set to address(this). A separate
///      coordinator must instead call a tightly restricted vault forwarding implementation of
///      ICoreWriter and configure that vault as CORE_ACCOUNT; otherwise it would trade for itself.
///
///      All orders are bounded IOC orders. HyperCore exposes no EVM read precompile for open orders,
///      fills, rejects, or pending CoreWriter actions. Consequently, the module never treats a
///      successful CoreWriter call as execution: it permits one in-flight action per leg, waits a
///      governance-selected number of later L1 blocks, and verifies the resulting position through
///      the position precompile before proceeding. Known cloids are cancelled defensively. The
///      integration must choose a confirmation delay that exceeds CoreWriter's settlement delay.
abstract contract CoreWriterRebalancer {
    uint64 public constant REBALANCE_COOLDOWN = 24 hours;
    uint64 public constant MAX_PLAN_DURATION = 24 hours;
    uint8 public constant MAX_LEGS = 16;
    uint8 public constant MAX_ACTIONS_PER_CALL = 8;
    uint8 public constant MAX_ATTEMPTS = 8;
    uint8 public constant CANCELLATION_REPETITIONS = 2;
    uint8 public constant SETTLEMENT_SAFETY_MULTIPLIER = 2;
    uint8 public constant MIN_CONFIRMATION_BLOCKS = 5;
    uint8 public constant MAX_CONFIRMATION_BLOCKS = 32;
    uint16 public constant MAX_SLIPPAGE_BPS = 500;
    uint16 public constant MAX_TOTAL_ORDER_ACTIONS = 128;
    uint16 public constant MAX_INITIAL_CANCELLATIONS = 64;
    uint32 public constant MAX_RETRY_DELAY_BLOCKS = 1_000;
    uint256 internal constant BPS = 10_000;
    uint256 internal constant MIN_ORDER_NOTIONAL_E8 = 10e8;
    address public constant CANONICAL_CORE_WRITER = 0x3333333333333333333333333333333333333333;
    bytes32 internal constant DETAIL_DEADLINE = "DEADLINE";
    bytes32 internal constant DETAIL_MAX_RETRIES = "MAX_RETRIES";
    bytes32 internal constant DETAIL_ACTION_LIMIT = "ACTION_LIMIT";
    bytes32 internal constant DETAIL_UNEXPECTED_POSITION = "UNEXPECTED_POSITION";
    bytes32 internal constant DETAIL_PLAN_INVALIDATED = "PLAN_INVALIDATED";
    bytes32 internal constant DETAIL_UNFILLABLE_ORDER = "UNFILLABLE_ORDER";

    enum Phase {
        Idle,
        Cancelling,
        VerifyCancels,
        Closing,
        VerifyCloses,
        Opening,
        VerifyOpens,
        Finalizing,
        Aborting,
        VerifyAbort,
        Failed,
        Completed
    }

    enum FailureReason {
        None,
        DeadlineExpired,
        MaxRetries,
        ActionLimit,
        UnexpectedPosition,
        ManualCancellation,
        PlanInvalidated,
        UnfillableOrder
    }

    enum DeferReason {
        ReaderUnavailable,
        WriterUnavailable,
        MarketUnavailable,
        ConfirmationPending,
        RetryDelay
    }

    enum SubmissionResult {
        Skipped,
        Waiting,
        Submitted,
        Deferred,
        Aborted
    }

    struct LegInput {
        /// @dev HyperCore perp action asset ID.
        uint32 asset;
        /// @dev Desired signed position in native 10^szDecimals units.
        int64 targetSzi;
        /// @dev Maximum native position units submitted in one CoreWriter action.
        uint64 maxOrderSzi;
        /// @dev Maximum absolute target deviation accepted at completion.
        uint64 toleranceSzi;
    }

    struct CancellationInput {
        uint32 asset;
        uint128 cloid;
    }

    struct RebalancePlan {
        uint64 deadline;
        uint32 retryDelayL1Blocks;
        uint16 maxSlippageBps;
        uint8 maxAttempts;
        uint8 confirmationL1Blocks;
        LegInput[] legs;
        CancellationInput[] cancellations;
    }

    struct LegState {
        uint32 asset;
        int64 targetSzi;
        int64 closeTargetSzi;
        int64 observedSzi;
        int64 submittedFromSzi;
        uint64 maxOrderSzi;
        uint64 toleranceSzi;
        uint64 submittedOrderSzi;
        uint64 submittedL1Block;
        uint64 retryAfterL1Block;
        uint8 szDecimals;
        uint8 consecutiveAttempts;
        bool submittedIsBuy;
        bool pending;
    }

    struct CancellationState {
        uint32 asset;
        uint128 cloid;
        uint8 attempts;
        bool submitted;
    }

    struct TrackedOrder {
        uint32 asset;
        uint128 cloid;
        uint8 cancelAttempts;
        bool cancelSubmitted;
    }

    struct PreparedOrder {
        int64 fromSzi;
        uint64 limitPx;
        uint64 nativeSize;
        uint64 writerSize;
        uint128 cloid;
        uint8 attempt;
        bool isBuy;
    }

    struct MarketSnapshot {
        uint64 oracleE8;
        uint64 bidE8;
        uint64 askE8;
    }

    ICoreWriter public immutable CORE_WRITER;
    IHyperCoreRead public immutable HYPERCORE_READ;
    address public immutable CORE_ACCOUNT;

    Phase public phase;
    FailureReason public failureReason;
    bytes32 public failureDetail;
    uint32 public failureAsset;

    uint64 public epochNonce;
    uint64 public activeEpoch;
    uint64 public lastCompletedEpoch;
    uint64 public lastCompletedAt;
    uint64 public startedAt;
    uint64 public deadline;
    uint64 public lastActionL1Block;
    uint32 public retryDelayL1Blocks;
    uint16 public maxSlippageBps;
    uint16 public submittedOrderCount;
    uint8 public maxAttempts;
    uint8 public confirmationL1Blocks;
    bytes32 public activePlanHash;

    mapping(uint64 epoch => bool accounted) public completionAccounted;

    LegState[] internal _legs;
    CancellationState[] internal _initialCancellations;
    TrackedOrder[] internal _trackedOrders;

    uint256 private _lock = 1;

    error ReentrantCall();
    error RebalanceAlreadyActive(uint64 epoch, Phase phase);
    error CooldownActive(uint256 availableAt);
    error EmptyPlan();
    error TooManyLegs(uint256 supplied);
    error TooManyCancellations(uint256 supplied);
    error InvalidDeadline(uint64 supplied);
    error InvalidRetryPolicy();
    error InvalidSlippage(uint16 supplied);
    error InvalidLeg(uint256 index);
    error LegsNotStrictlySorted(uint256 index);
    error CancellationsNotStrictlySorted(uint256 index);
    error CancellationAssetNotPlanned(uint256 index, uint32 asset);
    error CoreUserMissing();
    error ReaderPreconditionFailed(uint32 asset);
    error MarketPreconditionFailed(uint32 asset);
    error InvalidBatchSize(uint8 supplied);
    error NoActiveRebalance();
    error CoreAccountMustBeWriterCaller(address configuredAccount);
    error EpochAlreadyAccounted(uint64 epoch);

    event RebalancePlanned(
        uint64 indexed epoch,
        bytes32 indexed planHash,
        uint64 deadline,
        uint64 startL1Block,
        uint256 legCount,
        uint256 cancellationCount
    );
    event RebalanceLegPlanned(
        uint64 indexed epoch,
        uint32 indexed asset,
        int64 startSzi,
        int64 targetSzi,
        uint64 maxOrderSzi,
        uint64 toleranceSzi
    );
    event PhaseTransition(uint64 indexed epoch, Phase indexed previous, Phase indexed next);
    event CancellationSubmitted(
        uint64 indexed epoch, uint32 indexed asset, uint128 indexed cloid, bool aborting
    );
    event OrderSubmitted(
        uint64 indexed epoch,
        Phase indexed orderPhase,
        uint32 indexed asset,
        uint128 cloid,
        bool isBuy,
        bool reduceOnly,
        uint64 limitPx,
        uint64 nativeSize,
        uint64 writerSize,
        uint8 attempt,
        uint64 submittedL1Block
    );
    event PositionVerified(
        uint64 indexed epoch,
        Phase indexed verifiedPhase,
        uint32 indexed asset,
        int64 actualSzi,
        int64 expectedSzi,
        uint64 l1Block
    );
    event PhaseVerified(uint64 indexed epoch, Phase indexed verifiedPhase, uint64 l1Block);
    event ActionDeferred(
        uint64 indexed epoch,
        Phase indexed currentPhase,
        uint32 indexed asset,
        DeferReason reason,
        uint64 l1Block
    );
    event RebalanceFailureDetected(
        uint64 indexed epoch,
        Phase indexed detectedIn,
        FailureReason reason,
        uint32 asset,
        bytes32 detail
    );
    event RebalanceCancelled(uint64 indexed epoch, bytes32 indexed detail);
    event RebalanceFailed(
        uint64 indexed epoch,
        bytes32 indexed planHash,
        FailureReason reason,
        uint32 asset,
        bytes32 detail,
        uint64 verifiedL1Block
    );
    event RebalanceCompleted(
        uint64 indexed epoch, bytes32 indexed planHash, uint64 completedAt, uint64 verifiedL1Block
    );

    constructor(ICoreWriter coreWriter_, IHyperCoreRead hyperCoreRead_, address coreAccount_) {
        if (
            address(coreWriter_) == address(0) || address(hyperCoreRead_) == address(0)
                || coreAccount_ == address(0)
        ) {
            revert InvalidRetryPolicy();
        }
        if (address(coreWriter_) == CANONICAL_CORE_WRITER && coreAccount_ != address(this)) {
            revert CoreAccountMustBeWriterCaller(coreAccount_);
        }
        CORE_WRITER = coreWriter_;
        HYPERCORE_READ = hyperCoreRead_;
        CORE_ACCOUNT = coreAccount_;
    }

    modifier nonReentrant() {
        _nonReentrantBefore();
        _;
        _nonReentrantAfter();
    }

    function _nonReentrantBefore() private {
        // Zero is also a valid initial state behind a proxy, where implementation-side state
        // variable initializers do not populate proxy storage.
        if (_lock == 2) revert ReentrantCall();
        _lock = 2;
    }

    function _nonReentrantAfter() private {
        _lock = 1;
    }

    /// @notice Starts a new explicit epoch after validating its complete immutable plan.
    /// @dev The plan hash is passed to the integration hook for governance/vote validation.
    function startRebalance(RebalancePlan calldata plan) external nonReentrant {
        _authorizeRebalanceStart(msg.sender);
        if (_isActivePhase(phase)) revert RebalanceAlreadyActive(activeEpoch, phase);

        uint256 availableAt = uint256(lastCompletedAt) + REBALANCE_COOLDOWN;
        if (block.timestamp < availableAt) revert CooldownActive(availableAt);

        uint256 legLength = plan.legs.length;
        if (legLength == 0) revert EmptyPlan();
        if (legLength > MAX_LEGS) revert TooManyLegs(legLength);
        if (plan.cancellations.length > MAX_INITIAL_CANCELLATIONS) {
            revert TooManyCancellations(plan.cancellations.length);
        }
        if (
            plan.deadline <= block.timestamp
                || uint256(plan.deadline) > block.timestamp + MAX_PLAN_DURATION
        ) revert InvalidDeadline(plan.deadline);
        if (
            plan.maxAttempts == 0 || plan.maxAttempts > MAX_ATTEMPTS
                || plan.confirmationL1Blocks < MIN_CONFIRMATION_BLOCKS
                || plan.confirmationL1Blocks > MAX_CONFIRMATION_BLOCKS
                || plan.retryDelayL1Blocks > MAX_RETRY_DELAY_BLOCKS
        ) revert InvalidRetryPolicy();
        if (plan.maxSlippageBps > MAX_SLIPPAGE_BPS) {
            revert InvalidSlippage(plan.maxSlippageBps);
        }

        uint64 startL1Block = _validateCorePreconditions();

        uint64 nextEpoch = epochNonce + 1;
        // Canonical ABI hashing is required because the plan contains two dynamic struct arrays.
        // forge-lint: disable-next-line(asm-keccak256)
        bytes32 planHash = keccak256(abi.encode(plan));
        _validateRebalancePlan(nextEpoch, planHash);

        delete _legs;
        delete _initialCancellations;
        delete _trackedOrders;

        _initializeLegs(plan.legs, plan.maxSlippageBps);
        _initializeCancellations(plan.cancellations);

        epochNonce = nextEpoch;
        activeEpoch = nextEpoch;
        activePlanHash = planHash;
        startedAt = uint64(block.timestamp);
        deadline = plan.deadline;
        retryDelayL1Blocks = plan.retryDelayL1Blocks;
        maxSlippageBps = plan.maxSlippageBps;
        maxAttempts = plan.maxAttempts;
        confirmationL1Blocks = plan.confirmationL1Blocks;
        submittedOrderCount = 0;
        lastActionL1Block = startL1Block;
        failureReason = FailureReason.None;
        failureAsset = 0;
        failureDetail = bytes32(0);

        Phase previous = phase;
        phase = Phase.Cancelling;
        emit PhaseTransition(nextEpoch, previous, Phase.Cancelling);
        emit RebalancePlanned(
            nextEpoch, planHash, plan.deadline, startL1Block, legLength, plan.cancellations.length
        );
        for (uint256 i; i < legLength; ++i) {
            LegState storage plannedLeg = _legs[i];
            emit RebalanceLegPlanned(
                nextEpoch,
                plannedLeg.asset,
                plannedLeg.observedSzi,
                plannedLeg.targetSzi,
                plannedLeg.maxOrderSzi,
                plannedLeg.toleranceSzi
            );
        }
    }

    function _validateCorePreconditions() private view returns (uint64 startL1Block) {
        (bool coreReadOk, bool coreExists) = _tryCoreUserExists();
        if (!coreReadOk) revert ReaderPreconditionFailed(0);
        if (!coreExists) revert CoreUserMissing();

        (bool blockReadOk, uint64 currentL1Block) = _tryL1Block();
        if (!blockReadOk) revert ReaderPreconditionFailed(0);
        return currentL1Block;
    }

    function _initializeLegs(LegInput[] calldata inputs, uint16 planSlippageBps) private {
        uint32 previousAsset;
        uint256 minimumOrderActions;
        for (uint256 i; i < inputs.length; ++i) {
            LegInput calldata input = inputs[i];
            if (input.maxOrderSzi == 0 || input.toleranceSzi > input.maxOrderSzi) {
                revert InvalidLeg(i);
            }
            if (i != 0 && input.asset <= previousAsset) revert LegsNotStrictlySorted(i);
            previousAsset = input.asset;

            (bool metadataOk, uint8 szDecimals) = _trySzDecimals(input.asset);
            (bool positionOk, int64 currentSzi) = _tryPosition(input.asset);
            if (!metadataOk || !positionOk || szDecimals > 8) {
                revert ReaderPreconditionFailed(input.asset);
            }
            if (!_writerSizeFits(input.maxOrderSzi, szDecimals)) revert InvalidLeg(i);
            if (!_marketIsAvailable(input.asset, szDecimals)) {
                revert MarketPreconditionFailed(input.asset);
            }
            int64 closeTarget = _deriveCloseTarget(currentSzi, input.targetSzi);
            uint64 closeTolerance =
                closeTarget == 0 && input.targetSzi != 0 ? 0 : input.toleranceSzi;
            minimumOrderActions += _partitionActionCount(
                _absDiff(currentSzi, closeTarget), input.maxOrderSzi, closeTolerance
            );
            minimumOrderActions += _partitionActionCount(
                _absDiff(closeTarget, input.targetSzi), input.maxOrderSzi, input.toleranceSzi
            );
            if (minimumOrderActions > MAX_TOTAL_ORDER_ACTIONS) revert InvalidLeg(i);
            _validateMinimumOrder(i, input, currentSzi, szDecimals, planSlippageBps);

            _legs.push(
                LegState({
                    asset: input.asset,
                    targetSzi: input.targetSzi,
                    closeTargetSzi: currentSzi,
                    observedSzi: currentSzi,
                    submittedFromSzi: 0,
                    maxOrderSzi: input.maxOrderSzi,
                    toleranceSzi: input.toleranceSzi,
                    submittedOrderSzi: 0,
                    submittedL1Block: 0,
                    retryAfterL1Block: 0,
                    szDecimals: szDecimals,
                    consecutiveAttempts: 0,
                    submittedIsBuy: false,
                    pending: false
                })
            );
        }
    }

    function _validateMinimumOrder(
        uint256 index,
        LegInput calldata input,
        int64 currentSzi,
        uint8 szDecimals,
        uint16 planSlippageBps
    ) private view {
        (bool oracleOk, uint64 oracleE8) = _tryOracleE8(input.asset, szDecimals);
        if (!oracleOk) revert ReaderPreconditionFailed(input.asset);
        uint256 conservativePrice = uint256(oracleE8) * (BPS - planSlippageBps) / BPS;
        if (conservativePrice == 0) revert InvalidLeg(index);
        // conservativePrice cannot exceed the uint64 oracleE8 input.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 priceE8 = uint64(conservativePrice);

        int64 closeTarget = _deriveCloseTarget(currentSzi, input.targetSzi);
        uint64 closeTolerance = closeTarget == 0 && input.targetSzi != 0 ? 0 : input.toleranceSzi;
        _validatePartitionMinimum(
            index,
            _absDiff(currentSzi, closeTarget),
            input.maxOrderSzi,
            closeTolerance,
            szDecimals,
            priceE8
        );
        _validatePartitionMinimum(
            index,
            _absDiff(closeTarget, input.targetSzi),
            input.maxOrderSzi,
            input.toleranceSzi,
            szDecimals,
            priceE8
        );
    }

    function _validatePartitionMinimum(
        uint256 index,
        uint64 tradeSize,
        uint64 maxOrderSzi,
        uint64 toleranceSzi,
        uint8 szDecimals,
        uint64 priceE8
    ) private pure {
        if (tradeSize <= toleranceSzi) return;
        uint64 residual = tradeSize % maxOrderSzi;
        uint64 smallestOrder = residual > toleranceSzi ? residual : _min(tradeSize, maxOrderSzi);
        uint64 smallestWriterSize = _toWriterSize(smallestOrder, szDecimals);
        if (_notionalE8(smallestWriterSize, priceE8) < MIN_ORDER_NOTIONAL_E8) {
            revert InvalidLeg(index);
        }
    }

    function _partitionActionCount(uint64 tradeSize, uint64 maxOrderSzi, uint64 toleranceSzi)
        private
        pure
        returns (uint256)
    {
        if (tradeSize <= toleranceSzi) return 0;
        return _ceilDiv(tradeSize - toleranceSzi, maxOrderSzi);
    }

    function _initializeCancellations(CancellationInput[] calldata cancellations) private {
        uint32 previousCancelAsset;
        uint128 previousCloid;
        for (uint256 i; i < cancellations.length; ++i) {
            CancellationInput calldata cancellation = cancellations[i];
            if (cancellation.cloid == 0) revert InvalidLeg(i);
            if (!_isPlannedAsset(cancellation.asset)) {
                revert CancellationAssetNotPlanned(i, cancellation.asset);
            }
            if (
                i != 0
                    && (cancellation.asset < previousCancelAsset
                        || (cancellation.asset == previousCancelAsset
                            && cancellation.cloid <= previousCloid))
            ) revert CancellationsNotStrictlySorted(i);
            previousCancelAsset = cancellation.asset;
            previousCloid = cancellation.cloid;
            _initialCancellations.push(
                CancellationState({
                    asset: cancellation.asset,
                    cloid: cancellation.cloid,
                    attempts: 0,
                    submitted: false
                })
            );
        }
    }

    /// @notice Permissionless keeper entry point. Duplicate or early calls are net-state no-ops.
    /// @param actionBudget Maximum CoreWriter calls to make in this transaction (1..8).
    function advanceRebalance(uint8 actionBudget) external nonReentrant {
        if (actionBudget == 0 || actionBudget > MAX_ACTIONS_PER_CALL) {
            revert InvalidBatchSize(actionBudget);
        }
        Phase current = phase;
        if (!_isActivePhase(current)) return;

        if (
            current != Phase.Aborting && current != Phase.VerifyAbort
                && !_isRebalancePlanValid(activeEpoch, activePlanHash)
        ) {
            _beginAbort(FailureReason.PlanInvalidated, 0, DETAIL_PLAN_INVALIDATED);
            return;
        }

        if (_planDeadlineExpired(current)) {
            _beginAbort(FailureReason.DeadlineExpired, 0, DETAIL_DEADLINE);
            return;
        }

        if (current == Phase.Cancelling) {
            _submitInitialCancellations(actionBudget);
        } else if (current == Phase.VerifyCancels) {
            _verifyInitialCancellations();
        } else if (current == Phase.Closing) {
            _submitOrders(true, actionBudget);
        } else if (current == Phase.VerifyCloses) {
            _verifyPendingOrders(true);
        } else if (current == Phase.Opening) {
            _submitOrders(false, actionBudget);
        } else if (current == Phase.VerifyOpens) {
            _verifyPendingOrders(false);
        } else if (current == Phase.Finalizing) {
            _finalizeRebalance();
        } else if (current == Phase.Aborting) {
            _submitAbortCancellations(actionBudget);
        } else if (current == Phase.VerifyAbort) {
            _verifyAbort();
        }
    }

    /// @notice Begins a safe cancellation flow; it never advances the completion cooldown.
    function cancelRebalance(bytes32 detail) external nonReentrant {
        _authorizeRebalanceCancellation(msg.sender);
        if (!_isActivePhase(phase)) revert NoActiveRebalance();
        emit RebalanceCancelled(activeEpoch, detail);
        _beginAbort(FailureReason.ManualCancellation, 0, detail);
    }

    function legCount() external view returns (uint256) {
        return _legs.length;
    }

    function leg(uint256 index) external view returns (LegState memory) {
        return _legs[index];
    }

    function initialCancellationCount() external view returns (uint256) {
        return _initialCancellations.length;
    }

    function initialCancellation(uint256 index) external view returns (CancellationState memory) {
        return _initialCancellations[index];
    }

    function trackedOrderCount() external view returns (uint256) {
        return _trackedOrders.length;
    }

    function trackedOrder(uint256 index) external view returns (TrackedOrder memory) {
        return _trackedOrders[index];
    }

    function isRebalanceActive() external view returns (bool) {
        return _isActivePhase(phase);
    }

    function nextRebalanceAt() external view returns (uint64) {
        return lastCompletedAt + REBALANCE_COOLDOWN;
    }

    function _submitInitialCancellations(uint8 actionBudget) private {
        (bool readOk, uint64 l1Block) = _tryL1Block();
        if (!readOk) {
            emit ActionDeferred(
                activeEpoch, phase, 0, DeferReason.ReaderUnavailable, lastActionL1Block
            );
            return;
        }

        uint256 submitted;
        uint256 length = _initialCancellations.length;
        for (uint256 i; i < length && submitted < actionBudget; ++i) {
            CancellationState storage cancellation = _initialCancellations[i];
            if (cancellation.submitted) continue;
            if (!_send(CoreWriterActions.cancelByCloid(cancellation.asset, cancellation.cloid))) {
                emit ActionDeferred(
                    activeEpoch, phase, cancellation.asset, DeferReason.WriterUnavailable, l1Block
                );
                return;
            }
            ++cancellation.attempts;
            cancellation.submitted = cancellation.attempts == CANCELLATION_REPETITIONS;
            lastActionL1Block = l1Block;
            ++submitted;
            emit CancellationSubmitted(activeEpoch, cancellation.asset, cancellation.cloid, false);
        }

        if (_allInitialCancellationsSubmitted()) {
            lastActionL1Block = _max(lastActionL1Block, l1Block);
            _transition(Phase.VerifyCancels);
        }
    }

    function _verifyInitialCancellations() private {
        (bool readOk, uint64 l1Block) = _tryL1Block();
        if (!readOk) {
            emit ActionDeferred(
                activeEpoch, phase, 0, DeferReason.ReaderUnavailable, lastActionL1Block
            );
            return;
        }
        if (!_isConfirmed(l1Block, lastActionL1Block)) {
            emit ActionDeferred(activeEpoch, phase, 0, DeferReason.ConfirmationPending, l1Block);
            return;
        }

        for (uint256 i; i < _legs.length; ++i) {
            LegState storage legState = _legs[i];
            (bool positionOk, int64 actual) = _tryPosition(legState.asset);
            if (!positionOk) {
                emit ActionDeferred(
                    activeEpoch, phase, legState.asset, DeferReason.ReaderUnavailable, l1Block
                );
                return;
            }
            legState.observedSzi = actual;
            legState.closeTargetSzi = _deriveCloseTarget(actual, legState.targetSzi);
            emit PositionVerified(
                activeEpoch,
                Phase.Cancelling,
                legState.asset,
                actual,
                legState.closeTargetSzi,
                l1Block
            );
        }

        emit PhaseVerified(activeEpoch, Phase.Cancelling, l1Block);
        _transition(Phase.Closing);
    }

    function _submitOrders(bool closing, uint8 actionBudget) private {
        (bool blockOk, uint64 l1Block) = _tryL1Block();
        if (!blockOk) {
            emit ActionDeferred(
                activeEpoch, phase, 0, DeferReason.ReaderUnavailable, lastActionL1Block
            );
            return;
        }

        if (!closing) {
            (bool syncOk, bool reductionRequired) = _syncReductionRequirements(l1Block);
            if (!syncOk) return;
            if (reductionRequired) {
                _transition(Phase.Closing);
                return;
            }
        }

        uint256 submitted;
        bool retryWaiting;
        for (uint256 i; i < _legs.length && submitted < actionBudget; ++i) {
            SubmissionResult result = _processLegSubmission(_legs[i], closing, l1Block);
            if (result == SubmissionResult.Submitted) {
                ++submitted;
            } else if (result == SubmissionResult.Waiting) {
                retryWaiting = true;
            } else if (result == SubmissionResult.Deferred) {
                break;
            } else if (result == SubmissionResult.Aborted) {
                return;
            }
        }

        if (submitted != 0 || _hasPendingOrders()) {
            _transition(closing ? Phase.VerifyCloses : Phase.VerifyOpens);
            return;
        }
        if (retryWaiting) {
            emit ActionDeferred(activeEpoch, phase, 0, DeferReason.RetryDelay, l1Block);
            return;
        }

        (bool verifyOk, bool complete) = _verifyPhaseTargets(closing, l1Block);
        if (!verifyOk || !complete) return;
        emit PhaseVerified(activeEpoch, closing ? Phase.Closing : Phase.Opening, l1Block);
        _transition(closing ? Phase.Opening : Phase.Finalizing);
    }

    function _processLegSubmission(LegState storage legState, bool closing, uint64 l1Block)
        private
        returns (SubmissionResult)
    {
        if (legState.pending) return SubmissionResult.Skipped;
        (bool positionOk, int64 actual) = _tryPosition(legState.asset);
        if (!positionOk) {
            emit ActionDeferred(
                activeEpoch, phase, legState.asset, DeferReason.ReaderUnavailable, l1Block
            );
            return SubmissionResult.Deferred;
        }
        legState.observedSzi = actual;
        int64 target = legState.targetSzi;
        if (closing) {
            target = _deriveCloseTarget(actual, legState.targetSzi);
            legState.closeTargetSzi = target;
        }
        if (_withinTolerance(actual, target, _phaseTolerance(legState, closing, target))) {
            return SubmissionResult.Skipped;
        }
        if (l1Block < legState.retryAfterL1Block) return SubmissionResult.Waiting;
        if (legState.consecutiveAttempts >= maxAttempts) {
            _beginAbort(FailureReason.MaxRetries, legState.asset, DETAIL_MAX_RETRIES);
            return SubmissionResult.Aborted;
        }
        if (submittedOrderCount >= MAX_TOTAL_ORDER_ACTIONS) {
            _beginAbort(FailureReason.ActionLimit, legState.asset, DETAIL_ACTION_LIMIT);
            return SubmissionResult.Aborted;
        }
        return _prepareAndSubmitOrder(legState, closing, l1Block, actual, target);
    }

    function _prepareAndSubmitOrder(
        LegState storage legState,
        bool closing,
        uint64 l1Block,
        int64 actual,
        int64 target
    ) private returns (SubmissionResult) {
        PreparedOrder memory order;
        order.fromSzi = actual;
        order.isBuy = target > actual;
        uint64 oracleE8;
        bool marketReadOk;
        bool marketAvailable;
        (marketReadOk, marketAvailable, order.limitPx, oracleE8) =
            _tryLimitPrice(legState.asset, legState.szDecimals, order.isBuy);
        if (!marketReadOk) {
            emit ActionDeferred(
                activeEpoch, phase, legState.asset, DeferReason.ReaderUnavailable, l1Block
            );
            return SubmissionResult.Deferred;
        }
        if (!marketAvailable) {
            emit ActionDeferred(
                activeEpoch, phase, legState.asset, DeferReason.MarketUnavailable, l1Block
            );
            return SubmissionResult.Deferred;
        }

        order.nativeSize = _min(_absDiff(target, actual), legState.maxOrderSzi);
        order.writerSize = _toWriterSize(order.nativeSize, legState.szDecimals);
        if (_notionalE8(order.writerSize, _min(order.limitPx, oracleE8)) < MIN_ORDER_NOTIONAL_E8) {
            _beginAbort(FailureReason.UnfillableOrder, legState.asset, DETAIL_UNFILLABLE_ORDER);
            return SubmissionResult.Aborted;
        }
        order.attempt = legState.consecutiveAttempts + 1;
        order.cloid = _makeCloid(
            closing ? Phase.Closing : Phase.Opening,
            legState.asset,
            submittedOrderCount + 1,
            order.attempt
        );

        if (!_send(
                CoreWriterActions.limitOrder(
                    legState.asset,
                    order.isBuy,
                    order.limitPx,
                    order.writerSize,
                    closing,
                    order.cloid
                )
            )) {
            emit ActionDeferred(
                activeEpoch, phase, legState.asset, DeferReason.WriterUnavailable, l1Block
            );
            return SubmissionResult.Deferred;
        }
        _recordSubmittedOrder(legState, closing, l1Block, order);
        return SubmissionResult.Submitted;
    }

    function _recordSubmittedOrder(
        LegState storage legState,
        bool closing,
        uint64 l1Block,
        PreparedOrder memory order
    ) private {
        legState.pending = true;
        legState.submittedIsBuy = order.isBuy;
        legState.submittedFromSzi = order.fromSzi;
        legState.submittedOrderSzi = order.nativeSize;
        legState.submittedL1Block = l1Block;
        legState.consecutiveAttempts = order.attempt;
        ++submittedOrderCount;
        lastActionL1Block = l1Block;
        _trackedOrders.push(
            TrackedOrder({
                asset: legState.asset, cloid: order.cloid, cancelAttempts: 0, cancelSubmitted: false
            })
        );
        emit OrderSubmitted(
            activeEpoch,
            closing ? Phase.Closing : Phase.Opening,
            legState.asset,
            order.cloid,
            order.isBuy,
            closing,
            order.limitPx,
            order.nativeSize,
            order.writerSize,
            order.attempt,
            l1Block
        );
    }

    function _verifyPendingOrders(bool closing) private {
        (bool blockOk, uint64 l1Block) = _tryL1Block();
        if (!blockOk) {
            emit ActionDeferred(
                activeEpoch, phase, 0, DeferReason.ReaderUnavailable, lastActionL1Block
            );
            return;
        }

        bool confirmationPending;
        for (uint256 i; i < _legs.length; ++i) {
            LegState storage legState = _legs[i];
            if (!legState.pending) continue;
            if (!_isConfirmed(l1Block, legState.submittedL1Block)) {
                confirmationPending = true;
                continue;
            }

            (bool positionOk, int64 actual) = _tryPosition(legState.asset);
            if (!positionOk) {
                emit ActionDeferred(
                    activeEpoch, phase, legState.asset, DeferReason.ReaderUnavailable, l1Block
                );
                return;
            }
            if (!_movementIsBounded(legState, actual)) {
                _beginAbort(
                    FailureReason.UnexpectedPosition, legState.asset, DETAIL_UNEXPECTED_POSITION
                );
                return;
            }

            bool progressed = actual != legState.submittedFromSzi;
            legState.observedSzi = actual;
            legState.pending = false;
            legState.submittedOrderSzi = 0;
            legState.submittedL1Block = 0;
            legState.retryAfterL1Block = _saturatingAdd(l1Block, retryDelayL1Blocks);
            if (progressed) legState.consecutiveAttempts = 0;

            int64 expected = closing ? legState.closeTargetSzi : legState.targetSzi;
            emit PositionVerified(
                activeEpoch,
                closing ? Phase.Closing : Phase.Opening,
                legState.asset,
                actual,
                expected,
                l1Block
            );
        }

        if (_hasPendingOrders()) {
            if (confirmationPending) {
                emit ActionDeferred(activeEpoch, phase, 0, DeferReason.ConfirmationPending, l1Block);
            }
            return;
        }

        (bool verifyOk, bool complete) = _verifyPhaseTargets(closing, l1Block);
        if (!verifyOk) return;
        if (complete) {
            emit PhaseVerified(activeEpoch, closing ? Phase.Closing : Phase.Opening, l1Block);
            _transition(closing ? Phase.Opening : Phase.Finalizing);
        } else {
            _transition(closing ? Phase.Closing : Phase.Opening);
        }
    }

    function _finalizeRebalance() private {
        if (_hasPendingOrders()) {
            _transition(Phase.VerifyOpens);
            return;
        }
        (bool blockOk, uint64 l1Block) = _tryL1Block();
        if (!blockOk) {
            emit ActionDeferred(
                activeEpoch, phase, 0, DeferReason.ReaderUnavailable, lastActionL1Block
            );
            return;
        }
        (bool verifyOk, bool complete) = _verifyPhaseTargets(false, l1Block);
        if (!verifyOk) return;
        if (!complete) {
            bool reductionRequired = _reductionRequiredFromObserved();
            _transition(reductionRequired ? Phase.Closing : Phase.Opening);
            return;
        }

        emit PhaseVerified(activeEpoch, Phase.Finalizing, l1Block);
        if (completionAccounted[activeEpoch]) revert EpochAlreadyAccounted(activeEpoch);
        completionAccounted[activeEpoch] = true;
        _accrueFeesAndRewards(activeEpoch, activePlanHash);

        lastCompletedEpoch = activeEpoch;
        lastCompletedAt = uint64(block.timestamp);
        _transition(Phase.Completed);
        emit RebalanceCompleted(activeEpoch, activePlanHash, uint64(block.timestamp), l1Block);
    }

    function _submitAbortCancellations(uint8 actionBudget) private {
        (bool blockOk, uint64 l1Block) = _tryL1Block();
        if (!blockOk) {
            emit ActionDeferred(
                activeEpoch, phase, 0, DeferReason.ReaderUnavailable, lastActionL1Block
            );
            return;
        }

        uint256 submitted;
        for (uint256 i; i < _trackedOrders.length && submitted < actionBudget; ++i) {
            TrackedOrder storage order = _trackedOrders[i];
            if (order.cancelSubmitted) continue;
            if (!_send(CoreWriterActions.cancelByCloid(order.asset, order.cloid))) {
                emit ActionDeferred(
                    activeEpoch, phase, order.asset, DeferReason.WriterUnavailable, l1Block
                );
                return;
            }
            ++order.cancelAttempts;
            order.cancelSubmitted = order.cancelAttempts == CANCELLATION_REPETITIONS;
            ++submitted;
            lastActionL1Block = l1Block;
            emit CancellationSubmitted(activeEpoch, order.asset, order.cloid, true);
        }

        if (_allTrackedOrdersCancelSubmitted()) {
            lastActionL1Block = _max(lastActionL1Block, l1Block);
            _transition(Phase.VerifyAbort);
        }
    }

    function _verifyAbort() private {
        (bool blockOk, uint64 l1Block) = _tryL1Block();
        if (!blockOk) {
            emit ActionDeferred(
                activeEpoch, phase, 0, DeferReason.ReaderUnavailable, lastActionL1Block
            );
            return;
        }
        if (!_isConfirmed(l1Block, lastActionL1Block)) {
            emit ActionDeferred(activeEpoch, phase, 0, DeferReason.ConfirmationPending, l1Block);
            return;
        }

        for (uint256 i; i < _legs.length; ++i) {
            LegState storage legState = _legs[i];
            (bool positionOk, int64 actual) = _tryPosition(legState.asset);
            if (!positionOk) {
                emit ActionDeferred(
                    activeEpoch, phase, legState.asset, DeferReason.ReaderUnavailable, l1Block
                );
                return;
            }
            legState.observedSzi = actual;
            emit PositionVerified(
                activeEpoch, Phase.Aborting, legState.asset, actual, legState.targetSzi, l1Block
            );
        }

        emit PhaseVerified(activeEpoch, Phase.Aborting, l1Block);
        _transition(Phase.Failed);
        emit RebalanceFailed(
            activeEpoch, activePlanHash, failureReason, failureAsset, failureDetail, l1Block
        );
    }

    function _verifyPhaseTargets(bool closing, uint64 l1Block)
        private
        returns (bool readOk, bool complete)
    {
        complete = true;
        for (uint256 i; i < _legs.length; ++i) {
            LegState storage legState = _legs[i];
            (bool positionOk, int64 actual) = _tryPosition(legState.asset);
            if (!positionOk) {
                emit ActionDeferred(
                    activeEpoch, phase, legState.asset, DeferReason.ReaderUnavailable, l1Block
                );
                return (false, false);
            }
            legState.observedSzi = actual;
            int64 expected = legState.targetSzi;
            if (closing) {
                expected = _deriveCloseTarget(actual, legState.targetSzi);
                legState.closeTargetSzi = expected;
            }
            if (!_withinTolerance(actual, expected, _phaseTolerance(legState, closing, expected))) {
                complete = false;
            }
            emit PositionVerified(
                activeEpoch,
                closing ? Phase.Closing : Phase.Opening,
                legState.asset,
                actual,
                expected,
                l1Block
            );
        }
        return (true, complete);
    }

    function _syncReductionRequirements(uint64 l1Block)
        private
        returns (bool readOk, bool reductionRequired)
    {
        for (uint256 i; i < _legs.length; ++i) {
            LegState storage legState = _legs[i];
            (bool positionOk, int64 actual) = _tryPosition(legState.asset);
            if (!positionOk) {
                emit ActionDeferred(
                    activeEpoch, phase, legState.asset, DeferReason.ReaderUnavailable, l1Block
                );
                return (false, false);
            }
            legState.observedSzi = actual;
            legState.closeTargetSzi = _deriveCloseTarget(actual, legState.targetSzi);
            if (!_withinTolerance(
                    actual,
                    legState.closeTargetSzi,
                    _phaseTolerance(legState, true, legState.closeTargetSzi)
                )) {
                reductionRequired = true;
            }
        }
        return (true, reductionRequired);
    }

    function _reductionRequiredFromObserved() private returns (bool required) {
        for (uint256 i; i < _legs.length; ++i) {
            LegState storage legState = _legs[i];
            legState.closeTargetSzi = _deriveCloseTarget(legState.observedSzi, legState.targetSzi);
            if (!_withinTolerance(
                    legState.observedSzi,
                    legState.closeTargetSzi,
                    _phaseTolerance(legState, true, legState.closeTargetSzi)
                )) return true;
        }
    }

    function _beginAbort(FailureReason reason, uint32 asset, bytes32 detail) private {
        if (phase == Phase.Aborting || phase == Phase.VerifyAbort) return;
        Phase detectedIn = phase;
        failureReason = reason;
        failureAsset = asset;
        failureDetail = detail;
        for (uint256 i; i < _legs.length; ++i) {
            _legs[i].pending = false;
        }
        emit RebalanceFailureDetected(activeEpoch, detectedIn, reason, asset, detail);
        _transition(Phase.Aborting);
    }

    function _movementIsBounded(LegState storage legState, int64 actual)
        private
        view
        returns (bool)
    {
        int256 from = legState.submittedFromSzi;
        int256 end = legState.submittedIsBuy
            ? from + int256(uint256(legState.submittedOrderSzi))
            : from - int256(uint256(legState.submittedOrderSzi));
        int256 observed = actual;
        if (legState.submittedIsBuy) return observed >= from && observed <= end;
        return observed <= from && observed >= end;
    }

    function _tryLimitPrice(uint32 asset, uint8 szDecimals, bool isBuy)
        private
        view
        returns (bool readOk, bool available, uint64 limitPx, uint64 oraclePxE8)
    {
        MarketSnapshot memory market;
        (readOk, available, market) = _tryMarketSnapshot(asset, szDecimals);
        if (!readOk || !available) return (readOk, available, 0, 0);
        oraclePxE8 = market.oracleE8;

        uint256 unrounded;
        if (isBuy) {
            unrounded = uint256(market.oracleE8) * (BPS + maxSlippageBps) / BPS;
        } else {
            unrounded = _ceilDiv(uint256(market.oracleE8) * (BPS - maxSlippageBps), BPS);
        }
        if (unrounded == 0 || unrounded > type(uint64).max) return (true, false, 0, 0);

        // Guarded by the uint64 maximum check immediately above.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 tick = _priceTick(uint64(unrounded), szDecimals);
        uint256 rounded = isBuy ? unrounded / tick * tick : _ceilDiv(unrounded, tick) * tick;
        if (rounded == 0 || rounded > type(uint64).max) return (true, false, 0, 0);
        // Guarded by the uint64 maximum check immediately above.
        // forge-lint: disable-next-line(unsafe-typecast)
        limitPx = uint64(rounded);

        if (isBuy && market.askE8 > rounded) return (true, false, limitPx, oraclePxE8);
        if (!isBuy && market.bidE8 < rounded) return (true, false, limitPx, oraclePxE8);
        return (true, true, limitPx, oraclePxE8);
    }

    function _tryMarketSnapshot(uint32 asset, uint8 szDecimals)
        private
        view
        returns (bool readOk, bool available, MarketSnapshot memory market)
    {
        uint64 rawOracle;
        uint64 rawBid;
        uint64 rawAsk;
        try HYPERCORE_READ.oraclePx(asset) returns (uint64 value) {
            rawOracle = value;
        } catch {
            return (false, false, market);
        }
        try HYPERCORE_READ.bbo(asset) returns (uint64 bid, uint64 ask) {
            rawBid = bid;
            rawAsk = ask;
        } catch {
            return (false, false, market);
        }
        if (rawOracle == 0 || rawBid == 0 || rawAsk == 0 || rawBid > rawAsk) {
            return (true, false, market);
        }

        uint256 scale = _pow10(2 + szDecimals);
        uint256 oracleE8 = uint256(rawOracle) * scale;
        uint256 bidE8 = uint256(rawBid) * scale;
        uint256 askE8 = uint256(rawAsk) * scale;
        if (oracleE8 > type(uint64).max || bidE8 > type(uint64).max || askE8 > type(uint64).max) {
            return (true, false, market);
        }
        market = MarketSnapshot({
            oracleE8: _boundedUint64(oracleE8),
            bidE8: _boundedUint64(bidE8),
            askE8: _boundedUint64(askE8)
        });
        return (true, true, market);
    }

    function _tryOracleE8(uint32 asset, uint8 szDecimals)
        private
        view
        returns (bool readOk, uint64 normalized)
    {
        uint64 rawOracle;
        try HYPERCORE_READ.oraclePx(asset) returns (uint64 value) {
            rawOracle = value;
        } catch {
            return (false, 0);
        }
        uint256 oracleE8 = uint256(rawOracle) * _pow10(2 + szDecimals);
        if (rawOracle == 0 || oracleE8 > type(uint64).max) return (false, 0);
        // The preceding bound proves this conversion cannot truncate.
        // forge-lint: disable-next-line(unsafe-typecast)
        return (true, uint64(oracleE8));
    }

    function _marketIsAvailable(uint32 asset, uint8 szDecimals) private view returns (bool) {
        (bool readOk, bool available,) = _tryMarketSnapshot(asset, szDecimals);
        return readOk && available;
    }

    function _tryCoreUserExists() private view returns (bool readOk, bool exists) {
        try HYPERCORE_READ.coreUserExists(CORE_ACCOUNT) returns (bool value) {
            return (true, value);
        } catch {
            return (false, false);
        }
    }

    function _tryPosition(uint32 asset) private view returns (bool readOk, int64 szi) {
        try HYPERCORE_READ.position(CORE_ACCOUNT, asset) returns (int64 value) {
            return (true, value);
        } catch {
            return (false, 0);
        }
    }

    function _trySzDecimals(uint32 asset) private view returns (bool readOk, uint8 decimals) {
        try HYPERCORE_READ.perpSzDecimals(asset) returns (uint8 value) {
            return (true, value);
        } catch {
            return (false, 0);
        }
    }

    function _tryL1Block() private view returns (bool readOk, uint64 l1Block) {
        try HYPERCORE_READ.l1BlockNumber() returns (uint64 value) {
            return (true, value);
        } catch {
            return (false, 0);
        }
    }

    function _send(bytes memory action) private returns (bool) {
        try CORE_WRITER.sendRawAction(action) {
            return true;
        } catch {
            return false;
        }
    }

    function _deriveCloseTarget(int64 current, int64 target) private pure returns (int64) {
        if (current > 0) {
            if (target >= current) return current;
            if (target >= 0) return target;
            return 0;
        }
        if (current < 0) {
            if (target <= current) return current;
            if (target <= 0) return target;
            return 0;
        }
        return 0;
    }

    function _makeCloid(Phase orderPhase, uint32 asset, uint16 sequence, uint8 attempt)
        private
        view
        returns (uint128 value)
    {
        value = uint128(
            uint256(
                keccak256(
                    abi.encode(
                        block.chainid,
                        CORE_ACCOUNT,
                        activeEpoch,
                        activePlanHash,
                        orderPhase,
                        asset,
                        sequence,
                        attempt
                    )
                )
            )
        );
        if (value == 0) value = 1;
    }

    function _priceTick(uint64 priceE8, uint8 szDecimals) private pure returns (uint64) {
        uint256 value = priceE8;
        uint256 digits;
        while (value != 0) {
            ++digits;
            value /= 10;
        }
        uint256 significantTick = digits > 5 ? _pow10(digits - 5) : 1;
        // HyperCore permits arbitrary integer prices even when they exceed five significant digits.
        if (significantTick > 1e8) significantTick = 1e8;
        uint256 decimalTick = _pow10(2 + szDecimals);
        return uint64(significantTick > decimalTick ? significantTick : decimalTick);
    }

    function _writerSizeFits(uint64 nativeSize, uint8 szDecimals) private pure returns (bool) {
        return uint256(nativeSize) * _pow10(8 - szDecimals) <= type(uint64).max;
    }

    function _toWriterSize(uint64 nativeSize, uint8 szDecimals) private pure returns (uint64) {
        return uint64(uint256(nativeSize) * _pow10(8 - szDecimals));
    }

    function _notionalE8(uint64 sizeE8, uint64 priceE8) private pure returns (uint256) {
        return uint256(sizeE8) * uint256(priceE8) / 1e8;
    }

    function _withinTolerance(int64 actual, int64 expected, uint64 tolerance)
        private
        pure
        returns (bool)
    {
        return _absDiff(actual, expected) <= tolerance;
    }

    function _phaseTolerance(LegState storage legState, bool closing, int64 expected)
        private
        view
        returns (uint64)
    {
        // A sign flip must reach exactly zero under reduce-only orders before any non-reduce-only
        // order may establish the opposite exposure. Ordinary target dust uses plan tolerance.
        if (closing && expected == 0 && legState.targetSzi != 0) return 0;
        return legState.toleranceSzi;
    }

    function _absDiff(int64 a, int64 b) private pure returns (uint64) {
        int256 difference = int256(a) - int256(b);
        if (difference < 0) difference = -difference;
        // The difference of two int64 values is at most type(uint64).max.
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64(uint256(difference));
    }

    function _allInitialCancellationsSubmitted() private view returns (bool) {
        for (uint256 i; i < _initialCancellations.length; ++i) {
            if (!_initialCancellations[i].submitted) return false;
        }
        return true;
    }

    function _allTrackedOrdersCancelSubmitted() private view returns (bool) {
        for (uint256 i; i < _trackedOrders.length; ++i) {
            if (!_trackedOrders[i].cancelSubmitted) return false;
        }
        return true;
    }

    function _hasPendingOrders() private view returns (bool) {
        for (uint256 i; i < _legs.length; ++i) {
            if (_legs[i].pending) return true;
        }
        return false;
    }

    function _isPlannedAsset(uint32 asset) private view returns (bool) {
        for (uint256 i; i < _legs.length; ++i) {
            if (_legs[i].asset == asset) return true;
            if (_legs[i].asset > asset) return false;
        }
        return false;
    }

    function _isConfirmed(uint64 currentL1Block, uint64 submittedL1Block)
        private
        view
        returns (bool)
    {
        return uint256(currentL1Block)
            >= uint256(submittedL1Block) + uint256(confirmationL1Blocks)
                * SETTLEMENT_SAFETY_MULTIPLIER;
    }

    function _planDeadlineExpired(Phase current) private view returns (bool) {
        if (block.timestamp <= deadline) return false;
        return current != Phase.Aborting && current != Phase.VerifyAbort;
    }

    function _isActivePhase(Phase current) private pure returns (bool) {
        return current != Phase.Idle && current != Phase.Failed && current != Phase.Completed;
    }

    function _transition(Phase next) private {
        Phase previous = phase;
        if (previous == next) return;
        phase = next;
        emit PhaseTransition(activeEpoch, previous, next);
    }

    function _saturatingAdd(uint64 a, uint32 b) private pure returns (uint64) {
        uint256 sum = uint256(a) + uint256(b);
        if (sum > type(uint64).max) return type(uint64).max;
        // The preceding branch proves this conversion cannot truncate.
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64(sum);
    }

    function _boundedUint64(uint256 value) private pure returns (uint64) {
        assert(value <= type(uint64).max);
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64(value);
    }

    function _pow10(uint256 exponent) private pure returns (uint256 result) {
        result = 1;
        for (uint256 i; i < exponent; ++i) {
            result *= 10;
        }
    }

    function _ceilDiv(uint256 a, uint256 b) private pure returns (uint256) {
        if (a == 0) return 0;
        return (a - 1) / b + 1;
    }

    function _min(uint64 a, uint64 b) private pure returns (uint64) {
        return a < b ? a : b;
    }

    function _max(uint64 a, uint64 b) private pure returns (uint64) {
        return a > b ? a : b;
    }

    /// @dev Must restrict plan creation to the vault's governance/execution authority.
    function _authorizeRebalanceStart(address caller) internal view virtual;

    /// @dev Must restrict manual cancellation to governance or an emergency guardian.
    function _authorizeRebalanceCancellation(address caller) internal view virtual;

    /// @dev Must verify the epoch/hash against the finalized allocation vote and vault preconditions.
    function _validateRebalancePlan(uint64 epoch, bytes32 planHash) internal view virtual;

    /// @dev Must remain true while the governance plan is current. Returning false safely aborts
    ///      before any further action or completion accounting.
    function _isRebalancePlanValid(uint64 epoch, bytes32 planHash)
        internal
        view
        virtual
        returns (bool);

    /// @dev Implement fee accrual and keeper/reward accounting. Called exactly once after every leg
    ///      was re-read and verified in Finalizing; a revert leaves the epoch retryable.
    function _accrueFeesAndRewards(uint64 epoch, bytes32 planHash) internal virtual;
}
