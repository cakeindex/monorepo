// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { CoreWriterRebalancer } from "../src/CoreWriterRebalancer.sol";
import { ICoreWriter } from "../src/interfaces/ICoreWriter.sol";
import { IHyperCoreRead } from "../src/interfaces/IHyperCoreRead.sol";
import { HyperCoreSimulator } from "./mocks/HyperCoreSimulator.sol";

interface Vm {
    function expectPartialRevert(bytes4 selector) external;
    function prank(address sender) external;
    function warp(uint256 newTimestamp) external;
}

abstract contract LocalTest {
    Vm internal constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    error UintNotEqual(uint256 actual, uint256 expected);
    error IntNotEqual(int256 actual, int256 expected);
    error Bytes32NotEqual(bytes32 actual, bytes32 expected);
    error ConditionNotTrue();

    function _assertEq(uint256 actual, uint256 expected) internal pure {
        if (actual != expected) revert UintNotEqual(actual, expected);
    }

    function _assertEqSigned(int256 actual, int256 expected) internal pure {
        if (actual != expected) revert IntNotEqual(actual, expected);
    }

    function _assertEqBytes32(bytes32 actual, bytes32 expected) internal pure {
        if (actual != expected) revert Bytes32NotEqual(actual, expected);
    }

    function _assertTrue(bool condition) internal pure {
        if (!condition) revert ConditionNotTrue();
    }
}

/// @dev Concrete stand-in for the vault integration owned by the vault issue. It deliberately
///      contains only authorization, finalized-plan validation, live-plan validation, and
///      completion accounting so the rebalancer is exercised without assuming a vault API.
contract RebalancerVaultHarness is CoreWriterRebalancer {
    address public immutable GOVERNOR;

    bool public enforceExpectedPlan;
    uint64 public expectedEpoch;
    bytes32 public expectedPlanHash;
    bool public currentPlanValid = true;
    bool public accountingShouldRevert;

    uint256 public accountingCallCount;
    mapping(uint64 epoch => uint256 calls) public accountingCallsForEpoch;
    uint64 public accountedEpoch;
    bytes32 public accountedPlanHash;

    error Unauthorized(address caller);
    error PlanNotFinalized(uint64 epoch, bytes32 planHash);
    error AccountingRejected();

    constructor(HyperCoreSimulator simulator)
        CoreWriterRebalancer(
            ICoreWriter(address(simulator)), IHyperCoreRead(address(simulator)), address(this)
        )
    {
        GOVERNOR = msg.sender;
    }

    function expectFinalizedPlan(uint64 epoch, bytes32 planHash) external {
        enforceExpectedPlan = true;
        expectedEpoch = epoch;
        expectedPlanHash = planHash;
    }

    function clearExpectedPlan() external {
        enforceExpectedPlan = false;
    }

    function setCurrentPlanValid(bool valid) external {
        currentPlanValid = valid;
    }

    function setAccountingShouldRevert(bool shouldRevert) external {
        accountingShouldRevert = shouldRevert;
    }

    function _authorizeRebalanceStart(address caller) internal view override {
        if (caller != GOVERNOR) revert Unauthorized(caller);
    }

    function _authorizeRebalanceCancellation(address caller) internal view override {
        if (caller != GOVERNOR) revert Unauthorized(caller);
    }

    function _validateRebalancePlan(uint64 epoch, bytes32 planHash) internal view override {
        if (enforceExpectedPlan && (epoch != expectedEpoch || planHash != expectedPlanHash)) {
            revert PlanNotFinalized(epoch, planHash);
        }
    }

    function _isRebalancePlanValid(uint64, bytes32) internal view override returns (bool) {
        return currentPlanValid;
    }

    function _accrueFeesAndRewards(uint64 epoch, bytes32 planHash) internal override {
        if (accountingShouldRevert) revert AccountingRejected();
        ++accountingCallCount;
        ++accountingCallsForEpoch[epoch];
        accountedEpoch = epoch;
        accountedPlanHash = planHash;
    }
}

/// @dev Minimal stand-in for the restricted vault writer-forwarder owned by the vault issue. The
///      canonical CoreWriter attributes actions to this immediate caller, which is also the account
///      the separate coordinator reads through CORE_ACCOUNT.
contract RestrictedVaultWriter is ICoreWriter {
    HyperCoreSimulator public immutable SIMULATOR;
    address public immutable OWNER;
    address public coordinator;

    error UnauthorizedForwarderCaller(address caller);
    error CoordinatorAlreadySet();
    error InvalidCoordinator();

    constructor(HyperCoreSimulator simulator) {
        SIMULATOR = simulator;
        OWNER = msg.sender;
    }

    function setCoordinator(address coordinator_) external {
        if (msg.sender != OWNER) revert UnauthorizedForwarderCaller(msg.sender);
        if (coordinator != address(0)) revert CoordinatorAlreadySet();
        if (coordinator_ == address(0)) revert InvalidCoordinator();
        coordinator = coordinator_;
    }

    function sendRawAction(bytes calldata data) external {
        if (msg.sender != coordinator) revert UnauthorizedForwarderCaller(msg.sender);
        SIMULATOR.sendRawAction(data);
    }
}

contract ForwardingCoordinatorHarness is CoreWriterRebalancer {
    address public immutable GOVERNOR;
    uint256 public accountingCallCount;

    error Unauthorized(address caller);

    constructor(RestrictedVaultWriter writer, HyperCoreSimulator simulator)
        CoreWriterRebalancer(
            ICoreWriter(address(writer)), IHyperCoreRead(address(simulator)), address(writer)
        )
    {
        GOVERNOR = msg.sender;
    }

    function _authorizeRebalanceStart(address caller) internal view override {
        if (caller != GOVERNOR) revert Unauthorized(caller);
    }

    function _authorizeRebalanceCancellation(address caller) internal view override {
        if (caller != GOVERNOR) revert Unauthorized(caller);
    }

    function _validateRebalancePlan(uint64, bytes32) internal pure override { }

    function _isRebalancePlanValid(uint64, bytes32) internal pure override returns (bool) {
        return true;
    }

    function _accrueFeesAndRewards(uint64, bytes32) internal override {
        ++accountingCallCount;
    }
}

contract CoreWriterRebalancerTest is LocalTest {
    uint32 internal constant ASSET_A = 1;
    uint32 internal constant ASSET_B = 2;
    uint32 internal constant ASSET_C = 3;

    uint64 internal constant ORACLE = 200_000;
    uint64 internal constant BID = 198_000;
    uint64 internal constant ASK = 202_000;
    uint8 internal constant CONFIRMATIONS = 5;

    bytes4 internal constant LIMIT_ORDER_HEADER = 0x01000001;
    bytes4 internal constant CANCEL_BY_CLOID_HEADER = 0x0100000b;
    bytes32 internal constant DETAIL_FORBIDDEN = "FORBIDDEN";
    bytes32 internal constant DETAIL_GUARDIAN = "GUARDIAN";
    bytes32 internal constant DETAIL_RACE = "RACE";

    HyperCoreSimulator internal simulator;
    RebalancerVaultHarness internal vault;

    function setUp() public {
        simulator = new HyperCoreSimulator();
        simulator.configureMarket(ASSET_A, 2, ORACLE, BID, ASK, 10_000, true);
        simulator.configureMarket(ASSET_B, 2, ORACLE, BID, ASK, 10_000, true);
        simulator.configureMarket(ASSET_C, 2, ORACLE, BID, ASK, 10_000, true);

        vault = new RebalancerVaultHarness(simulator);
        simulator.setCoreUserExists(address(vault), true);
        VM.warp(2 days);
    }

    function testSuccessfulMultiAssetCloseBeforeOpenBatchesAndCancelsConflicts() public {
        simulator.setPosition(address(vault), ASSET_A, 1_000);
        simulator.setPosition(address(vault), ASSET_B, -800);
        simulator.setPosition(address(vault), ASSET_C, 500);

        simulator.seedOpenCloid(address(vault), ASSET_A, 11);
        simulator.seedOpenCloid(address(vault), ASSET_B, 22);
        simulator.seedOpenCloid(address(vault), ASSET_C, 33);

        CoreWriterRebalancer.RebalancePlan memory plan = _multiAssetPlan();
        bytes32 planHash = keccak256(abi.encode(plan));
        vault.startRebalance(plan);

        _assertPhase(CoreWriterRebalancer.Phase.Cancelling);
        _assertEq(vault.activeEpoch(), 1);
        _assertEqBytes32(vault.activePlanHash(), planHash);

        // A one-action budget is a hard batch boundary; each conflict is submitted once.
        vault.advanceRebalance(1);
        _assertEq(simulator.nextActionId(), 1);
        _assertPhase(CoreWriterRebalancer.Phase.Cancelling);
        vault.advanceRebalance(1);
        _assertEq(simulator.nextActionId(), 2);
        _assertPhase(CoreWriterRebalancer.Phase.Cancelling);
        vault.advanceRebalance(1);
        _assertEq(simulator.nextActionId(), 3);
        _assertPhase(CoreWriterRebalancer.Phase.Cancelling);
        vault.advanceRebalance(1);
        _assertEq(simulator.nextActionId(), 4);
        _assertPhase(CoreWriterRebalancer.Phase.Cancelling);
        vault.advanceRebalance(1);
        _assertEq(simulator.nextActionId(), 5);
        _assertPhase(CoreWriterRebalancer.Phase.Cancelling);
        vault.advanceRebalance(1);
        _assertEq(simulator.nextActionId(), 6);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyCancels);

        // Same-L1-block keeper retries cannot verify or resubmit anything.
        vault.advanceRebalance(8);
        _assertEq(simulator.nextActionId(), 6);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyCancels);

        _advanceConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Closing);
        _assertTrue(!simulator.hasOpenCloid(address(vault), ASSET_A, 11));
        _assertTrue(!simulator.hasOpenCloid(address(vault), ASSET_B, 22));
        _assertTrue(!simulator.hasOpenCloid(address(vault), ASSET_C, 33));
        _assertEq(simulator.openCloidCount(address(vault)), 0);
        _assertHeader(0, CANCEL_BY_CLOID_HEADER);
        _assertHeader(1, CANCEL_BY_CLOID_HEADER);
        _assertHeader(2, CANCEL_BY_CLOID_HEADER);
        _assertHeader(3, CANCEL_BY_CLOID_HEADER);
        _assertHeader(4, CANCEL_BY_CLOID_HEADER);
        _assertHeader(5, CANCEL_BY_CLOID_HEADER);

        // Every reducing order is sent and verified before the first increasing order.
        _submitExecuteVerifyOne();
        _assertPhase(CoreWriterRebalancer.Phase.Closing);
        _assertOrder(6, ASSET_A, true, 1_000_000_000);
        _submitExecuteVerifyOne();
        _assertPhase(CoreWriterRebalancer.Phase.Closing);
        _assertOrder(7, ASSET_B, true, 800_000_000);
        _submitExecuteVerifyOne();
        _assertPhase(CoreWriterRebalancer.Phase.Opening);
        _assertOrder(8, ASSET_C, true, 300_000_000);

        _assertEqSigned(simulator.rawPosition(address(vault), ASSET_A), 0);
        _assertEqSigned(simulator.rawPosition(address(vault), ASSET_B), 0);
        _assertEqSigned(simulator.rawPosition(address(vault), ASSET_C), 200);
        _assertEq(simulator.nextActionId(), 9);

        _submitExecuteVerifyOne();
        _assertPhase(CoreWriterRebalancer.Phase.Opening);
        _assertOrder(9, ASSET_A, false, 400_000_000);
        _submitExecuteVerifyOne();
        _assertPhase(CoreWriterRebalancer.Phase.Finalizing);
        _assertOrder(10, ASSET_B, false, 300_000_000);

        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Completed);
        _assertEqSigned(simulator.rawPosition(address(vault), ASSET_A), -400);
        _assertEqSigned(simulator.rawPosition(address(vault), ASSET_B), 300);
        _assertEqSigned(simulator.rawPosition(address(vault), ASSET_C), 200);
        _assertEq(vault.lastCompletedEpoch(), 1);
        _assertEq(vault.accountingCallCount(), 1);
        _assertEq(vault.accountingCallsForEpoch(1), 1);
        _assertTrue(vault.completionAccounted(1));

        // A duplicate keeper transaction after completion is a complete no-op.
        uint256 completedAt = vault.lastCompletedAt();
        vault.advanceRebalance(8);
        _assertEq(vault.accountingCallCount(), 1);
        _assertEq(vault.lastCompletedAt(), completedAt);
        _assertEq(simulator.nextActionId(), 11);
    }

    function testSeparateCoordinatorTradesForRestrictedVaultCoreAccount() public {
        RestrictedVaultWriter writer = new RestrictedVaultWriter(simulator);
        ForwardingCoordinatorHarness coordinator =
            new ForwardingCoordinatorHarness(writer, simulator);
        writer.setCoordinator(address(coordinator));
        simulator.setCoreUserExists(address(writer), true);

        CoreWriterRebalancer.RebalancePlan memory plan = _singlePlan(ASSET_A, 100, 100, 0);
        coordinator.startRebalance(plan);
        coordinator.advanceRebalance(8);
        _assertEq(uint256(coordinator.phase()), uint256(CoreWriterRebalancer.Phase.VerifyCancels));
        simulator.advanceToL1Block(
            simulator.l1BlockNumber() + uint64(coordinator.confirmationL1Blocks())
                * uint64(coordinator.SETTLEMENT_SAFETY_MULTIPLIER())
        );
        coordinator.advanceRebalance(8);
        _assertEq(uint256(coordinator.phase()), uint256(CoreWriterRebalancer.Phase.Closing));
        coordinator.advanceRebalance(8);
        _assertEq(uint256(coordinator.phase()), uint256(CoreWriterRebalancer.Phase.Opening));
        coordinator.advanceRebalance(8);
        _assertEq(uint256(coordinator.phase()), uint256(CoreWriterRebalancer.Phase.VerifyOpens));

        (address actionUser,,,,) = simulator.getAction(0);
        _assertEq(uint160(actionUser), uint160(address(writer)));
        _assertEqSigned(simulator.rawPosition(address(coordinator), ASSET_A), 0);

        simulator.advanceToL1Block(
            simulator.l1BlockNumber() + uint64(coordinator.confirmationL1Blocks())
                * uint64(coordinator.SETTLEMENT_SAFETY_MULTIPLIER())
        );
        coordinator.advanceRebalance(8);
        _assertEq(uint256(coordinator.phase()), uint256(CoreWriterRebalancer.Phase.Finalizing));
        coordinator.advanceRebalance(8);
        _assertEq(uint256(coordinator.phase()), uint256(CoreWriterRebalancer.Phase.Completed));
        _assertEqSigned(simulator.rawPosition(address(writer), ASSET_A), 100);
        _assertEqSigned(simulator.rawPosition(address(coordinator), ASSET_A), 0);
        _assertEq(coordinator.accountingCallCount(), 1);

        VM.expectPartialRevert(RestrictedVaultWriter.UnauthorizedForwarderCaller.selector);
        writer.sendRawAction(hex"01");
    }

    function testPartialFillIsVerifiedAndOnlyRemainingSizeIsRetried() public {
        simulator.setPosition(address(vault), ASSET_A, 1_000);
        simulator.setMarketFillBps(ASSET_A, 5_000);
        CoreWriterRebalancer.RebalancePlan memory plan = _singlePlan(ASSET_A, 0, 1_000, 0);
        vault.startRebalance(plan);
        _reachClosing();

        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyCloses);
        _advanceConfirmations();
        vault.advanceRebalance(8);
        _assertEqSigned(simulator.rawPosition(address(vault), ASSET_A), 500);
        _assertPhase(CoreWriterRebalancer.Phase.Closing);
        CoreWriterRebalancer.LegState memory stateAfterPartial = vault.leg(0);
        _assertEq(stateAfterPartial.consecutiveAttempts, 0);

        // The retry block is enforced even though a prior order made progress.
        uint256 actionCount = simulator.nextActionId();
        vault.advanceRebalance(8);
        _assertEq(simulator.nextActionId(), actionCount);
        _assertPhase(CoreWriterRebalancer.Phase.Closing);

        simulator.setMarketFillBps(ASSET_A, 10_000);
        simulator.advanceL1Block();
        vault.advanceRebalance(8);
        _assertOrder(1, ASSET_A, true, 500_000_000);
        _advanceConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Opening);
        _assertEqSigned(simulator.rawPosition(address(vault), ASSET_A), 0);

        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Finalizing);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Completed);
        _assertEq(vault.submittedOrderCount(), 2);
    }

    function testSignFlipReachesExactZeroBeforeOpeningDespitePlanTolerance() public {
        // At a $25 oracle, fifty native szDecimals=2 units remain above the $10 order floor even
        // at the plan's worst-case sell limit.
        simulator.setMarketPrices(ASSET_A, 250_000, 247_000, 253_000);
        simulator.setPosition(address(vault), ASSET_A, 200);
        simulator.setMarketFillBps(ASSET_A, 7_500);
        CoreWriterRebalancer.RebalancePlan memory plan = _singlePlan(ASSET_A, -100, 200, 50);
        vault.startRebalance(plan);
        _reachClosing();

        vault.advanceRebalance(8);
        _advanceConfirmations();
        vault.advanceRebalance(8);
        _assertEqSigned(simulator.rawPosition(address(vault), ASSET_A), 50);
        // Fifty is within plan tolerance of zero, but a sign flip requires literal zero.
        _assertPhase(CoreWriterRebalancer.Phase.Closing);
        _assertOrder(0, ASSET_A, true, 200_000_000);

        simulator.setMarketFillBps(ASSET_A, 10_000);
        simulator.advanceL1Block();
        vault.advanceRebalance(8);
        _assertOrder(1, ASSET_A, true, 50_000_000);
        _advanceConfirmations();
        vault.advanceRebalance(8);
        _assertEqSigned(simulator.rawPosition(address(vault), ASSET_A), 0);
        _assertPhase(CoreWriterRebalancer.Phase.Opening);

        simulator.advanceL1Block();
        vault.advanceRebalance(8);
        _assertOrder(2, ASSET_A, false, 100_000_000);
        _advanceConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Finalizing);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Completed);
        _assertEqSigned(simulator.rawPosition(address(vault), ASSET_A), -100);
    }

    function testSubminimumResidualFromPartialFillAbortsAsUnfillable() public {
        simulator.setPosition(address(vault), ASSET_A, 200);
        simulator.setMarketFillBps(ASSET_A, 7_500);
        CoreWriterRebalancer.RebalancePlan memory plan = _singlePlan(ASSET_A, 0, 200, 0);
        vault.startRebalance(plan);
        _reachClosing();

        vault.advanceRebalance(8);
        _advanceConfirmations();
        vault.advanceRebalance(8);
        _assertEqSigned(simulator.rawPosition(address(vault), ASSET_A), 50);
        _assertPhase(CoreWriterRebalancer.Phase.Closing);

        simulator.advanceL1Block();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Aborting);
        _assertFailure(CoreWriterRebalancer.FailureReason.UnfillableOrder, ASSET_A);
        _assertEq(vault.submittedOrderCount(), 1);

        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Aborting);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyAbort);
        _advanceConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Failed);
        _assertEq(vault.lastCompletedAt(), 0);
        _assertEq(vault.accountingCallCount(), 0);
    }

    function testProgressingPartialFillsStillRespectGlobalActionLimit() public {
        simulator.setMarketFillBps(ASSET_A, 5_000);
        simulator.setMarketFillBps(ASSET_B, 5_000);
        simulator.setMarketFillBps(ASSET_C, 5_000);
        for (uint32 asset = 4; asset <= 16; ++asset) {
            simulator.configureMarket(asset, 2, ORACLE, BID, ASK, 5_000, true);
        }

        CoreWriterRebalancer.RebalancePlan memory plan = _actionLimitPlan();
        vault.startRebalance(plan);
        _reachClosing();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Opening);

        // Eight legs progress in each batch. Progress resets per-leg retry attempts, so only the
        // independent epoch-wide action cap can stop this adversarial partial-fill pattern.
        for (uint256 batch; batch < 16; ++batch) {
            vault.advanceRebalance(8);
            _assertPhase(CoreWriterRebalancer.Phase.VerifyOpens);
            _advanceConfirmations();
            vault.advanceRebalance(8);
            _assertPhase(CoreWriterRebalancer.Phase.Opening);
            simulator.advanceL1Block();
        }
        _assertEq(vault.submittedOrderCount(), vault.MAX_TOTAL_ORDER_ACTIONS());

        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Aborting);
        _assertFailure(CoreWriterRebalancer.FailureReason.ActionLimit, ASSET_A);

        for (uint256 batch; batch < 32; ++batch) {
            vault.advanceRebalance(8);
        }
        _assertPhase(CoreWriterRebalancer.Phase.VerifyAbort);
        _advanceConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Failed);
        _assertEq(vault.lastCompletedAt(), 0);
        _assertEq(vault.accountingCallCount(), 0);
    }

    function testRejectedAndDroppedOrdersRetryThenAbortAtMaximum() public {
        simulator.setPosition(address(vault), ASSET_A, 100);
        CoreWriterRebalancer.RebalancePlan memory plan = _singlePlan(ASSET_A, 0, 100, 0);
        plan.maxAttempts = 2;
        vault.startRebalance(plan);
        _reachClosing();

        simulator.setRejectNext(true);
        vault.advanceRebalance(8);
        _advanceConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Closing);
        _assertActionStatus(0, HyperCoreSimulator.ActionStatus.Rejected);

        simulator.advanceL1Block();
        simulator.setDropNext(true);
        vault.advanceRebalance(8);
        _advanceConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Closing);
        _assertActionStatus(1, HyperCoreSimulator.ActionStatus.Dropped);
        _assertEqSigned(simulator.rawPosition(address(vault), ASSET_A), 100);

        simulator.advanceL1Block();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Aborting);
        _assertFailure(CoreWriterRebalancer.FailureReason.MaxRetries, ASSET_A);
        _assertEq(vault.trackedOrderCount(), 2);

        // Abort cancellations are themselves gas-batched and verified after confirmation.
        for (uint256 cancellation; cancellation < 4; ++cancellation) {
            vault.advanceRebalance(1);
            if (cancellation != 3) _assertPhase(CoreWriterRebalancer.Phase.Aborting);
        }
        _assertPhase(CoreWriterRebalancer.Phase.VerifyAbort);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyAbort);
        _advanceConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Failed);
        _assertEq(vault.lastCompletedAt(), 0);
        _assertEq(vault.accountingCallCount(), 0);
    }

    function testDelayedExecutionWaitsForConfiguredConfirmations() public {
        simulator.setExecutionDelayBlocks(CONFIRMATIONS);
        simulator.setPosition(address(vault), ASSET_A, 0);
        CoreWriterRebalancer.RebalancePlan memory plan = _singlePlan(ASSET_A, 250, 250, 0);
        vault.startRebalance(plan);
        _reachClosing();

        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Opening);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyOpens);
        _assertEq(simulator.pendingActionCount(), 1);

        uint256 actionCount = simulator.nextActionId();
        _advanceBaseConfirmations();
        _assertEqSigned(simulator.rawPosition(address(vault), ASSET_A), 250);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyOpens);
        _assertEq(simulator.nextActionId(), actionCount);

        _advanceBaseConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Finalizing);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Completed);
        _assertEq(simulator.nextActionId(), 1);
    }

    function testCompletionCannotRaceAWriterActionDelayedBeyondConfirmationWindow() public {
        simulator.setExecutionDelayBlocks(CONFIRMATIONS + 1);
        CoreWriterRebalancer.RebalancePlan memory plan = _singlePlan(ASSET_A, 100, 100, 0);
        plan.retryDelayL1Blocks = 0;
        vault.startRebalance(plan);
        _reachClosing();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Opening);

        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyOpens);

        // A delay beyond the raw plan confirmation window still cannot cause an early retry.
        _advanceBaseConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyOpens);
        _assertEq(simulator.nextActionId(), 1);
        _assertEq(simulator.pendingActionCount(), 1);

        _advanceBaseConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Finalizing);
        _assertEq(simulator.pendingActionCount(), 0);

        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Completed);
        _assertEq(simulator.pendingActionCount(), 0);
        _assertEq(simulator.nextActionId(), 1);
    }

    function testRejectedInitialConflictCancellationCannotBeTreatedAsVerified() public {
        simulator.setPosition(address(vault), ASSET_A, 100);
        simulator.seedOpenCloid(address(vault), ASSET_A, 77);
        CoreWriterRebalancer.RebalancePlan memory plan = _singlePlan(ASSET_A, 100, 100, 0);
        plan.cancellations = new CoreWriterRebalancer.CancellationInput[](1);
        plan.cancellations[0] =
            CoreWriterRebalancer.CancellationInput({ asset: ASSET_A, cloid: 77 });
        vault.startRebalance(plan);
        simulator.setRejectNext(true);

        for (uint256 step; step < 12 && vault.isRebalanceActive(); ++step) {
            vault.advanceRebalance(8);
            _advanceConfirmations();
        }

        _assertPhase(CoreWriterRebalancer.Phase.Completed);
        _assertActionStatus(0, HyperCoreSimulator.ActionStatus.Rejected);
        _assertActionStatus(1, HyperCoreSimulator.ActionStatus.Executed);
        _assertEq(simulator.nextActionId(), 2);
        _assertTrue(!simulator.hasOpenCloid(address(vault), ASSET_A, 77));
    }

    function testReaderWriterAndMarketUnavailabilityRecoverWithoutDuplicateActions() public {
        simulator.setPosition(address(vault), ASSET_A, 100);
        simulator.seedOpenCloid(address(vault), ASSET_A, 44);
        CoreWriterRebalancer.RebalancePlan memory plan = _singlePlan(ASSET_A, 0, 100, 0);
        plan.cancellations = new CoreWriterRebalancer.CancellationInput[](1);
        plan.cancellations[0] =
            CoreWriterRebalancer.CancellationInput({ asset: ASSET_A, cloid: 44 });
        vault.startRebalance(plan);

        simulator.setWriterRevert(true);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Cancelling);
        _assertEq(simulator.nextActionId(), 0);
        _assertTrue(!vault.initialCancellation(0).submitted);

        simulator.setWriterRevert(false);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Cancelling);
        _assertEq(simulator.nextActionId(), 1);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyCancels);
        _assertEq(simulator.nextActionId(), 2);

        simulator.setReadFailure(true);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyCancels);
        _assertEq(simulator.nextActionId(), 2);
        simulator.setReadFailure(false);
        _advanceConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Closing);

        simulator.setMarketAvailable(ASSET_A, false);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Closing);
        _assertEq(simulator.nextActionId(), 2);
        simulator.setMarketAvailable(ASSET_A, true);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyCloses);
        _assertEq(simulator.nextActionId(), 3);

        _advanceConfirmations();
        simulator.setReadFailure(true);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyCloses);
        _assertEq(simulator.nextActionId(), 3);
        simulator.setReadFailure(false);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Opening);

        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Finalizing);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Completed);
        _assertEqSigned(simulator.rawPosition(address(vault), ASSET_A), 0);
    }

    function testPartialSubmissionBatchMovesToVerificationBeforeLaterMarketRecovers() public {
        CoreWriterRebalancer.RebalancePlan memory plan = _twoOpeningLegPlan();
        vault.startRebalance(plan);
        _reachClosing();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Opening);

        simulator.setMarketAvailable(ASSET_B, false);
        vault.advanceRebalance(8);
        _assertEq(simulator.nextActionId(), 1);
        _assertTrue(vault.leg(0).pending);
        _assertTrue(!vault.leg(1).pending);
        // The first enqueue cannot remain hidden in a submission phase after leg B defers.
        _assertPhase(CoreWriterRebalancer.Phase.VerifyOpens);

        simulator.setMarketAvailable(ASSET_B, true);
        vault.advanceRebalance(8);
        _assertEq(simulator.nextActionId(), 1);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyOpens);
        _advanceConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Opening);

        vault.advanceRebalance(8);
        _assertEq(simulator.nextActionId(), 2);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyOpens);
        _advanceConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Finalizing);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Completed);
        _assertEqSigned(simulator.rawPosition(address(vault), ASSET_A), 100);
        _assertEqSigned(simulator.rawPosition(address(vault), ASSET_B), 100);
    }

    function testDeadlineAbortDoesNotAdvanceCooldownAndNewEpochCanStart() public {
        simulator.setPosition(address(vault), ASSET_A, 100);
        CoreWriterRebalancer.RebalancePlan memory expired = _singlePlan(ASSET_A, 0, 100, 0);
        expired.deadline = uint64(block.timestamp + 10);
        vault.startRebalance(expired);

        VM.warp(block.timestamp + 11);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Aborting);
        _assertFailure(CoreWriterRebalancer.FailureReason.DeadlineExpired, 0);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyAbort);
        _advanceConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Failed);
        _assertEq(vault.lastCompletedAt(), 0);

        CoreWriterRebalancer.RebalancePlan memory replacement = _singlePlan(ASSET_A, 100, 100, 0);
        vault.startRebalance(replacement);
        _assertPhase(CoreWriterRebalancer.Phase.Cancelling);
        _assertEq(vault.activeEpoch(), 2);
    }

    function testLivePlanInvalidationSafelyAbortsAsStale() public {
        simulator.setPosition(address(vault), ASSET_A, 100);
        CoreWriterRebalancer.RebalancePlan memory plan = _singlePlan(ASSET_A, 100, 100, 0);
        vault.startRebalance(plan);
        _reachClosing();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Opening);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Finalizing);

        // Invalidation is rechecked immediately before completion accounting, not only at start.
        vault.setCurrentPlanValid(false);

        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Aborting);
        _assertFailure(CoreWriterRebalancer.FailureReason.PlanInvalidated, 0);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyAbort);
        _advanceConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Failed);
        _assertEq(vault.accountingCallCount(), 0);
        _assertEq(vault.lastCompletedAt(), 0);
    }

    function testManualAbortIsAuthorizedVerifiedAndNeverAccounted() public {
        simulator.setPosition(address(vault), ASSET_A, 100);
        CoreWriterRebalancer.RebalancePlan memory plan = _singlePlan(ASSET_A, 0, 100, 0);
        vault.startRebalance(plan);

        VM.prank(address(0xBEEF));
        VM.expectPartialRevert(RebalancerVaultHarness.Unauthorized.selector);
        vault.cancelRebalance(DETAIL_FORBIDDEN);

        vault.cancelRebalance(DETAIL_GUARDIAN);
        _assertPhase(CoreWriterRebalancer.Phase.Aborting);
        _assertFailure(CoreWriterRebalancer.FailureReason.ManualCancellation, 0);
        _assertEqBytes32(vault.failureDetail(), DETAIL_GUARDIAN);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyAbort);
        _advanceConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Failed);
        _assertEq(vault.accountingCallCount(), 0);
    }

    function testAbortCannotBecomeTerminalWhileOriginalWriterActionIsStillQueued() public {
        simulator.setExecutionDelayBlocks(CONFIRMATIONS + 1);
        CoreWriterRebalancer.RebalancePlan memory plan = _singlePlan(ASSET_A, 100, 100, 0);
        vault.startRebalance(plan);
        _reachClosing();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Opening);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyOpens);
        _assertEq(simulator.pendingActionCount(), 1);

        vault.cancelRebalance(DETAIL_RACE);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Aborting);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyAbort);
        _assertEq(simulator.pendingActionCount(), 3);

        _advanceBaseConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyAbort);
        _assertEq(simulator.pendingActionCount(), 3);
        _advanceBaseConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Failed);
        _assertEq(simulator.pendingActionCount(), 0);
    }

    function testUnexpectedPositionMovementAbortsInsteadOfChasingExposure() public {
        simulator.setPosition(address(vault), ASSET_A, 0);
        CoreWriterRebalancer.RebalancePlan memory plan = _singlePlan(ASSET_A, 100, 100, 0);
        vault.startRebalance(plan);
        _reachClosing();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Opening);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyOpens);

        _advanceConfirmations();
        simulator.setPosition(address(vault), ASSET_A, -1);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Aborting);
        _assertFailure(CoreWriterRebalancer.FailureReason.UnexpectedPosition, ASSET_A);

        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Aborting);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyAbort);
        _advanceConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Failed);
        _assertEq(vault.lastCompletedAt(), 0);
    }

    function testAccountingRevertIsRetryableRunsOnceAndCooldownStartsOnlyAfterSuccess() public {
        simulator.setPosition(address(vault), ASSET_A, 100);
        CoreWriterRebalancer.RebalancePlan memory plan = _singlePlan(ASSET_A, 100, 100, 0);
        bytes32 planHash = keccak256(abi.encode(plan));
        vault.startRebalance(plan);
        _reachClosing();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Opening);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Finalizing);

        vault.setAccountingShouldRevert(true);
        VM.expectPartialRevert(RebalancerVaultHarness.AccountingRejected.selector);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Finalizing);
        _assertEq(vault.accountingCallCount(), 0);
        _assertTrue(!vault.completionAccounted(1));
        _assertEq(vault.lastCompletedAt(), 0);

        vault.setAccountingShouldRevert(false);
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Completed);
        _assertEq(vault.accountingCallCount(), 1);
        _assertEq(vault.accountingCallsForEpoch(1), 1);
        _assertEq(vault.accountedEpoch(), 1);
        _assertEqBytes32(vault.accountedPlanHash(), planHash);
        _assertTrue(vault.completionAccounted(1));

        VM.expectPartialRevert(CoreWriterRebalancer.CooldownActive.selector);
        vault.startRebalance(_singlePlan(ASSET_A, 100, 100, 0));

        VM.warp(uint256(vault.lastCompletedAt()) + vault.REBALANCE_COOLDOWN());
        vault.startRebalance(_singlePlan(ASSET_A, 100, 100, 0));
        _assertEq(vault.activeEpoch(), 2);
        _assertPhase(CoreWriterRebalancer.Phase.Cancelling);
    }

    function testInvalidStartPreconditionsRevertWithoutCreatingEpoch() public {
        CoreWriterRebalancer.RebalancePlan memory valid = _singlePlan(ASSET_A, 100, 100, 0);

        VM.prank(address(0xBEEF));
        VM.expectPartialRevert(RebalancerVaultHarness.Unauthorized.selector);
        vault.startRebalance(valid);

        CoreWriterRebalancer.RebalancePlan memory empty = valid;
        empty.legs = new CoreWriterRebalancer.LegInput[](0);
        VM.expectPartialRevert(CoreWriterRebalancer.EmptyPlan.selector);
        vault.startRebalance(empty);
        // Memory struct assignment aliases dynamic arrays, so rebuild the canonical valid fixture.
        valid = _singlePlan(ASSET_A, 100, 100, 0);

        CoreWriterRebalancer.RebalancePlan memory badDeadline = _singlePlan(ASSET_A, 100, 100, 0);
        badDeadline.deadline = uint64(block.timestamp);
        VM.expectPartialRevert(CoreWriterRebalancer.InvalidDeadline.selector);
        vault.startRebalance(badDeadline);

        CoreWriterRebalancer.RebalancePlan memory badRetry = _singlePlan(ASSET_A, 100, 100, 0);
        badRetry.confirmationL1Blocks = CONFIRMATIONS - 1;
        VM.expectPartialRevert(CoreWriterRebalancer.InvalidRetryPolicy.selector);
        vault.startRebalance(badRetry);

        CoreWriterRebalancer.RebalancePlan memory badSlippage = _singlePlan(ASSET_A, 100, 100, 0);
        badSlippage.maxSlippageBps = 501;
        VM.expectPartialRevert(CoreWriterRebalancer.InvalidSlippage.selector);
        vault.startRebalance(badSlippage);

        CoreWriterRebalancer.RebalancePlan memory badLeg = _singlePlan(ASSET_A, 100, 0, 0);
        VM.expectPartialRevert(CoreWriterRebalancer.InvalidLeg.selector);
        vault.startRebalance(badLeg);

        CoreWriterRebalancer.RebalancePlan memory subminimum = _singlePlan(ASSET_A, 50, 50, 0);
        VM.expectPartialRevert(CoreWriterRebalancer.InvalidLeg.selector);
        vault.startRebalance(subminimum);

        CoreWriterRebalancer.RebalancePlan memory unsorted = _twoAssetPlan(ASSET_B, ASSET_A);
        VM.expectPartialRevert(CoreWriterRebalancer.LegsNotStrictlySorted.selector);
        vault.startRebalance(unsorted);

        simulator.setCoreUserExists(address(vault), false);
        VM.expectPartialRevert(CoreWriterRebalancer.CoreUserMissing.selector);
        vault.startRebalance(valid);
        simulator.setCoreUserExists(address(vault), true);

        simulator.setReadFailure(true);
        VM.expectPartialRevert(CoreWriterRebalancer.ReaderPreconditionFailed.selector);
        vault.startRebalance(valid);
        simulator.setReadFailure(false);

        simulator.setMarketAvailable(ASSET_A, false);
        VM.expectPartialRevert(CoreWriterRebalancer.MarketPreconditionFailed.selector);
        vault.startRebalance(valid);
        simulator.setMarketAvailable(ASSET_A, true);

        bytes32 finalizedHash = keccak256(abi.encode(valid));
        vault.expectFinalizedPlan(1, finalizedHash);
        CoreWriterRebalancer.RebalancePlan memory stale = _singlePlan(ASSET_A, 101, 100, 0);
        VM.expectPartialRevert(RebalancerVaultHarness.PlanNotFinalized.selector);
        vault.startRebalance(stale);
        vault.clearExpectedPlan();

        vault.startRebalance(valid);
        _assertEq(vault.activeEpoch(), 1);
        VM.expectPartialRevert(CoreWriterRebalancer.RebalanceAlreadyActive.selector);
        vault.startRebalance(valid);
    }

    // ---------------------------------------------------------------------
    // Plan and state-machine helpers
    // ---------------------------------------------------------------------

    function _singlePlan(uint32 asset, int64 target, uint64 maxOrder, uint64 tolerance)
        internal
        view
        returns (CoreWriterRebalancer.RebalancePlan memory plan)
    {
        plan.deadline = uint64(block.timestamp + 1 hours);
        plan.retryDelayL1Blocks = 1;
        plan.maxSlippageBps = 200;
        plan.maxAttempts = 3;
        plan.confirmationL1Blocks = CONFIRMATIONS;
        plan.legs = new CoreWriterRebalancer.LegInput[](1);
        plan.legs[0] = CoreWriterRebalancer.LegInput({
            asset: asset, targetSzi: target, maxOrderSzi: maxOrder, toleranceSzi: tolerance
        });
        plan.cancellations = new CoreWriterRebalancer.CancellationInput[](0);
    }

    function _twoAssetPlan(uint32 first, uint32 second)
        internal
        view
        returns (CoreWriterRebalancer.RebalancePlan memory plan)
    {
        plan = _singlePlan(first, 0, 100, 0);
        plan.legs = new CoreWriterRebalancer.LegInput[](2);
        plan.legs[0] = CoreWriterRebalancer.LegInput({
            asset: first, targetSzi: 0, maxOrderSzi: 100, toleranceSzi: 0
        });
        plan.legs[1] = CoreWriterRebalancer.LegInput({
            asset: second, targetSzi: 0, maxOrderSzi: 100, toleranceSzi: 0
        });
    }

    function _multiAssetPlan()
        internal
        view
        returns (CoreWriterRebalancer.RebalancePlan memory plan)
    {
        plan = _singlePlan(ASSET_A, -400, 1_000, 0);
        plan.legs = new CoreWriterRebalancer.LegInput[](3);
        plan.legs[0] = CoreWriterRebalancer.LegInput({
            asset: ASSET_A, targetSzi: -400, maxOrderSzi: 1_000, toleranceSzi: 0
        });
        plan.legs[1] = CoreWriterRebalancer.LegInput({
            asset: ASSET_B, targetSzi: 300, maxOrderSzi: 800, toleranceSzi: 0
        });
        plan.legs[2] = CoreWriterRebalancer.LegInput({
            asset: ASSET_C, targetSzi: 200, maxOrderSzi: 300, toleranceSzi: 0
        });

        plan.cancellations = new CoreWriterRebalancer.CancellationInput[](3);
        plan.cancellations[0] =
            CoreWriterRebalancer.CancellationInput({ asset: ASSET_A, cloid: 11 });
        plan.cancellations[1] =
            CoreWriterRebalancer.CancellationInput({ asset: ASSET_B, cloid: 22 });
        plan.cancellations[2] =
            CoreWriterRebalancer.CancellationInput({ asset: ASSET_C, cloid: 33 });
    }

    function _twoOpeningLegPlan()
        internal
        view
        returns (CoreWriterRebalancer.RebalancePlan memory plan)
    {
        plan = _singlePlan(ASSET_A, 100, 100, 0);
        plan.legs = new CoreWriterRebalancer.LegInput[](2);
        plan.legs[0] = CoreWriterRebalancer.LegInput({
            asset: ASSET_A, targetSzi: 100, maxOrderSzi: 100, toleranceSzi: 0
        });
        plan.legs[1] = CoreWriterRebalancer.LegInput({
            asset: ASSET_B, targetSzi: 100, maxOrderSzi: 100, toleranceSzi: 0
        });
    }

    function _actionLimitPlan()
        internal
        view
        returns (CoreWriterRebalancer.RebalancePlan memory plan)
    {
        plan = _singlePlan(ASSET_A, 1_600, 100, 0);
        plan.legs = new CoreWriterRebalancer.LegInput[](8);
        for (uint32 asset = 1; asset <= 8; ++asset) {
            plan.legs[asset - 1] = CoreWriterRebalancer.LegInput({
                asset: asset, targetSzi: 1_600, maxOrderSzi: 100, toleranceSzi: 0
            });
        }
    }

    function _reachClosing() internal {
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.VerifyCancels);
        _advanceConfirmations();
        vault.advanceRebalance(8);
        _assertPhase(CoreWriterRebalancer.Phase.Closing);
    }

    function _submitExecuteVerifyOne() internal {
        uint256 beforeActions = simulator.nextActionId();
        vault.advanceRebalance(1);
        _assertEq(simulator.nextActionId(), beforeActions + 1);
        uint256 submittedActions = simulator.nextActionId();
        vault.advanceRebalance(8);
        _assertEq(simulator.nextActionId(), submittedActions);
        _advanceConfirmations();
        vault.advanceRebalance(8);
    }

    function _advanceConfirmations() internal {
        uint64 target = simulator.l1BlockNumber() + uint64(vault.confirmationL1Blocks())
            * uint64(vault.SETTLEMENT_SAFETY_MULTIPLIER());
        simulator.advanceToL1Block(target);
    }

    function _advanceBaseConfirmations() internal {
        uint64 target = simulator.l1BlockNumber() + uint64(vault.confirmationL1Blocks());
        simulator.advanceToL1Block(target);
    }

    // ---------------------------------------------------------------------
    // Assertions and action decoding
    // ---------------------------------------------------------------------

    function _assertPhase(CoreWriterRebalancer.Phase expected) internal view {
        _assertEq(uint256(vault.phase()), uint256(expected));
    }

    function _assertFailure(CoreWriterRebalancer.FailureReason expected, uint32 asset)
        internal
        view
    {
        _assertEq(uint256(vault.failureReason()), uint256(expected));
        _assertEq(vault.failureAsset(), asset);
    }

    function _assertHeader(uint256 actionId, bytes4 expected) internal view {
        (,,,, bytes memory data) = simulator.getAction(actionId);
        _assertEq(uint32(_header(data)), uint32(expected));
    }

    function _assertOrder(
        uint256 actionId,
        uint32 expectedAsset,
        bool expectedReduceOnly,
        uint64 expectedWriterSize
    ) internal view {
        (,,,, bytes memory data) = simulator.getAction(actionId);
        _assertEq(uint32(_header(data)), uint32(LIMIT_ORDER_HEADER));
        _assertEq(_word(data, 4), expectedAsset);
        _assertEq(_word(data, 100), expectedWriterSize);
        _assertEq(_word(data, 132), expectedReduceOnly ? 1 : 0);
        _assertEq(_word(data, 164), 3); // IOC
        uint256 limitPx = _word(data, 68);
        HyperCoreSimulator.Market memory market = simulator.getMarket(expectedAsset);
        uint256 priceScale = 10 ** (2 + uint256(market.szDecimals));
        uint256 oracleE8 = uint256(market.oraclePx) * priceScale;
        if (_word(data, 36) == 1) {
            _assertTrue(limitPx <= oracleE8 * (10_000 + vault.maxSlippageBps()) / 10_000);
            _assertTrue(limitPx >= uint256(market.ask) * priceScale);
        } else {
            _assertTrue(limitPx >= oracleE8 * (10_000 - vault.maxSlippageBps()) / 10_000);
            _assertTrue(limitPx <= uint256(market.bid) * priceScale);
        }
        _assertTrue(_word(data, 196) != 0); // deterministic non-zero cloid
    }

    function _assertActionStatus(uint256 actionId, HyperCoreSimulator.ActionStatus expected)
        internal
        view
    {
        (,, HyperCoreSimulator.ActionStatus actual,,) = simulator.getAction(actionId);
        _assertEq(uint256(actual), uint256(expected));
    }

    function _word(bytes memory data, uint256 offset) internal pure returns (uint256 value) {
        assembly ("memory-safe") {
            value := mload(add(add(data, 0x20), offset))
        }
    }

    function _header(bytes memory data) internal pure returns (bytes4 value) {
        assembly ("memory-safe") {
            value := mload(add(data, 0x20))
        }
    }
}
