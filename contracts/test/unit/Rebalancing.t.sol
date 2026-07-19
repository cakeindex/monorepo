// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { ICakeProtocolTestTarget } from "../interfaces/ICakeProtocolTestTarget.sol";
import { CoreWriterSimulator } from "../mocks/CoreWriterSimulator.sol";
import { ProtocolFixture } from "../utils/ProtocolFixture.sol";

contract RebalancingTest is ProtocolFixture {
    function setUp() public override {
        super.setUp();
        _deposit(alice, 1_000_000 * ONE_USDC);
    }

    function test_OnlyKeeperCanCauseProtocolAttributedCoreWriterAction() external {
        _queueSingleOrder(int256(ONE_CORE_UNIT));
        vm.warp(block.timestamp + protocol.PLAN_DELAY());
        _freshenPrices();

        vm.prank(attacker);
        vm.expectRevert(ICakeProtocolTestTarget.Unauthorized.selector);
        protocol.executeRebalance();
        assertEq(writer.submissionsLength(), 0);

        vm.prank(keeper);
        protocol.executeRebalance();
        CoreWriterSimulator.Submission memory entry = writer.getSubmission(0);
        assertEq(entry.caller, address(protocol));
    }

    function test_CoreWriterPayloadMatchesOfficialLimitOrderGoldenVector() external {
        uint64 size = 2 * uint64(ONE_CORE_UNIT);
        _queueSingleOrder(int256(uint256(size)));
        _executeQueuedPlan();

        uint128 cloid = protocol.currentCloid(0);
        bytes memory expected = bytes.concat(
            bytes4(0x01000001),
            abi.encode(protocol.assetConfig(0).coreAssetId, true, uint64(ONE_CORE_UNIT), size, false, uint8(2), cloid)
        );
        CoreWriterSimulator.Submission memory entry = writer.getSubmission(0);
        assertEq(entry.rawAction, expected);
        assertEq(entry.caller, address(protocol));
        assertEq(uint256(entry.status), uint256(CoreWriterSimulator.Status.Queued));
    }

    function test_DelayedExecutionDoesNotAssumePendingActionFilled() external {
        _queueSingleOrder(int256(5 * ONE_CORE_UNIT));
        _executeQueuedPlan();

        protocol.syncRebalance();
        assertEq(protocol.executedSize(0), int256(0));
        assertEq(uint256(protocol.planState()), uint256(ICakeProtocolTestTarget.PlanState.Executing));
        assertTrue(protocol.orderOpen(0));

        vm.expectRevert(abi.encodeWithSelector(CoreWriterSimulator.ProcessingTooEarly.selector, uint64(2), uint64(1)));
        writer.processOrder(0, uint64(ONE_CORE_UNIT), false);
    }

    function test_SuccessAdvancesPlanToCompletedExactlyOnce() external {
        int256 requested = int256(5 * ONE_CORE_UNIT);
        _queueSingleOrder(requested);
        _executeQueuedPlan();
        writer.advanceCoreBlock();
        writer.processOrder(0, uint64(uint256(requested)), false);
        protocol.syncRebalance();

        assertEq(protocol.executedSize(0), requested);
        assertEq(uint256(protocol.planState()), uint256(ICakeProtocolTestTarget.PlanState.Completed));
        assertFalse(protocol.orderOpen(0));
        vm.expectRevert(ICakeProtocolTestTarget.NoExecutablePlan.selector);
        protocol.syncRebalance();
    }

    function test_FailedExecutionPreservesRetryablePlanAndAccounting() external {
        int256 requested = int256(5 * ONE_CORE_UNIT);
        _queueSingleOrder(requested);
        _executeQueuedPlan();
        writer.advanceCoreBlock();
        writer.processOrder(0, 0, true);
        protocol.syncRebalance();

        assertEq(protocol.executedSize(0), int256(0));
        assertFalse(protocol.orderOpen(0));
        assertEq(uint256(protocol.planState()), uint256(ICakeProtocolTestTarget.PlanState.Executing));

        vm.prank(keeper);
        protocol.executeRebalance();
        assertEq(writer.submissionsLength(), 2);
        assertEq(protocol.attempts(0), 2);
        assertEq(writer.getSubmission(1).requestedSize, uint64(uint256(requested)));
    }

    function testFuzz_PartialFillAndRetrySubmitOnlyRemainingWithoutDoubleCounting(uint64 fillSeed) external {
        uint64 requested = 100 * uint64(ONE_CORE_UNIT);
        uint64 firstFill = uint64(bound(fillSeed, 1, requested - 1));
        _queueSingleOrder(int256(uint256(requested)));
        _executeQueuedPlan();
        writer.advanceCoreBlock();
        writer.processOrder(0, firstFill, false);

        protocol.syncRebalance();
        assertEq(protocol.executedSize(0), int256(uint256(firstFill)));
        protocol.syncRebalance();
        assertEq(protocol.executedSize(0), int256(uint256(firstFill)));

        writer.cancelOrder(0);
        protocol.syncRebalance();
        assertFalse(protocol.orderOpen(0));

        vm.prank(keeper);
        protocol.executeRebalance();
        CoreWriterSimulator.Submission memory retryEntry = writer.getSubmission(1);
        assertEq(retryEntry.requestedSize, requested - firstFill);

        writer.advanceCoreBlock();
        writer.processOrder(1, requested - firstFill, false);
        protocol.syncRebalance();
        assertEq(protocol.executedSize(0), int256(uint256(requested)));
        assertEq(uint256(protocol.planState()), uint256(ICakeProtocolTestTarget.PlanState.Completed));
    }

    function testFuzz_RepeatedRejectedRetriesNeverApplyFillOrExceedRetryBound(uint8 retrySeed) external {
        uint256 retryCount = bound(retrySeed, 1, protocol.MAX_RETRIES());
        int256 requested = int256(ONE_CORE_UNIT);
        _queueSingleOrder(requested);
        _executeQueuedPlan();

        for (uint256 attempt; attempt < retryCount; ++attempt) {
            writer.advanceCoreBlock();
            writer.processOrder(attempt, 0, true);
            protocol.syncRebalance();
            assertEq(protocol.executedSize(0), int256(0));
            assertFalse(protocol.orderOpen(0));
            if (attempt + 1 < retryCount) {
                vm.prank(keeper);
                protocol.executeRebalance();
            }
        }

        assertEq(writer.submissionsLength(), retryCount);
        assertEq(protocol.attempts(0), retryCount);
        if (retryCount == protocol.MAX_RETRIES()) {
            vm.prank(keeper);
            vm.expectRevert(abi.encodeWithSelector(ICakeProtocolTestTarget.RetryLimitExceeded.selector, uint256(0)));
            protocol.executeRebalance();
        }
    }

    function test_OverfillAndNonMonotonicObservationsFailClosed() external {
        uint64 requested = uint64(ONE_CORE_UNIT);
        _queueSingleOrder(int256(uint256(requested)));
        _executeQueuedPlan();
        writer.advanceCoreBlock();

        vm.expectRevert(
            abi.encodeWithSelector(CoreWriterSimulator.InvalidFill.selector, uint256(requested) + 1, uint256(requested))
        );
        writer.processOrder(0, requested + 1, false);
        assertEq(protocol.executedSize(0), int256(0));
    }

    function test_OutOfOrderFillObservationCannotReduceOrDoubleApplyExecutedAmount() external {
        uint64 requested = uint64(10 * ONE_CORE_UNIT);
        uint64 firstFill = requested / 2;
        _queueSingleOrder(int256(uint256(requested)));
        _executeQueuedPlan();
        writer.advanceCoreBlock();
        writer.processOrder(0, firstFill, false);
        protocol.syncRebalance();
        assertEq(protocol.executedSize(0), int256(uint256(firstFill)));

        writer.setMalformedRead(
            abi.encode(uint8(CoreWriterSimulator.Status.PartiallyFilled), requested, firstFill - 1), true
        );
        vm.expectRevert(abi.encodeWithSelector(ICakeProtocolTestTarget.InconsistentCoreRead.selector, uint256(0)));
        protocol.syncRebalance();
        assertEq(protocol.executedSize(0), int256(uint256(firstFill)));
    }

    function test_ExpiredOrStalePlanEmitsNoCoreWriterAction() external {
        _queueSingleOrder(int256(ONE_CORE_UNIT));
        vm.warp(block.timestamp + protocol.PLAN_EXPIRY() + 1);
        _freshenPrices();
        vm.prank(keeper);
        vm.expectRevert(ICakeProtocolTestTarget.PlanExpired.selector);
        protocol.executeRebalance();
        assertEq(writer.submissionsLength(), 0);
    }

    function test_ExecutionRechecksCollateralAfterQueuedAssetsExit() external {
        int256 requested = int256(10 * ONE_CORE_UNIT);
        _queueSingleOrder(requested);

        vm.prank(alice);
        protocol.withdraw(999_995 * ONE_USDC, alice, alice);
        vm.warp(block.timestamp + protocol.PLAN_DELAY());
        _freshenPrices();
        vm.prank(keeper);
        vm.expectRevert(ICakeProtocolTestTarget.InsufficientCollateral.selector);
        protocol.executeRebalance();

        assertEq(writer.submissionsLength(), 0);
        assertEq(uint256(protocol.planState()), uint256(ICakeProtocolTestTarget.PlanState.Queued));
    }

    function test_TerminalRetryExhaustionCanBeCancelledAndFollowedByNewPlan() external {
        _queueSingleOrder(int256(ONE_CORE_UNIT));
        _executeQueuedPlan();

        for (uint256 attempt; attempt < protocol.MAX_RETRIES(); ++attempt) {
            writer.advanceCoreBlock();
            writer.processOrder(attempt, 0, true);
            protocol.syncRebalance();
            if (attempt + 1 < protocol.MAX_RETRIES()) {
                vm.prank(keeper);
                protocol.executeRebalance();
            }
        }

        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(ICakeProtocolTestTarget.RetryLimitExceeded.selector, uint256(0)));
        protocol.executeRebalance();

        vm.prank(guardian);
        protocol.cancelQueuedPlan();
        assertEq(uint256(protocol.planState()), uint256(ICakeProtocolTestTarget.PlanState.Cancelled));

        _freshenPrices();
        _queueSingleOrder(-int256(ONE_CORE_UNIT));
        assertEq(uint256(protocol.planState()), uint256(ICakeProtocolTestTarget.PlanState.Queued));
        assertEq(protocol.nextPlanNonce(), 2);
    }

    function test_OpenCoreOrderPreventsUnsafeLocalCancellation() external {
        _queueSingleOrder(int256(ONE_CORE_UNIT));
        _executeQueuedPlan();

        vm.prank(guardian);
        vm.expectRevert(ICakeProtocolTestTarget.OpenOrdersRemain.selector);
        protocol.cancelQueuedPlan();
        assertEq(uint256(protocol.planState()), uint256(ICakeProtocolTestTarget.PlanState.Executing));
    }

    function test_MultiLegPlanReconcilesIndependentPartialAndFullFills() external {
        int256[5] memory sizes;
        sizes[0] = int256(5 * ONE_CORE_UNIT);
        sizes[1] = -int256(3 * ONE_CORE_UNIT);
        vm.prank(keeper);
        protocol.queueRebalance(sizes);
        _executeQueuedPlan();

        assertEq(writer.submissionsLength(), 2);
        assertEq(
            uint256(writer.decodeOrder(writer.getSubmission(0).rawAction).asset),
            uint256(protocol.assetConfig(0).coreAssetId)
        );
        assertEq(
            uint256(writer.decodeOrder(writer.getSubmission(1).rawAction).asset),
            uint256(protocol.assetConfig(1).coreAssetId)
        );

        writer.advanceCoreBlock();
        writer.processOrder(0, uint64(2 * ONE_CORE_UNIT), false);
        writer.processOrder(1, uint64(3 * ONE_CORE_UNIT), false);
        protocol.syncRebalance();
        assertEq(protocol.executedSize(0), int256(2 * ONE_CORE_UNIT));
        assertEq(protocol.executedSize(1), -int256(3 * ONE_CORE_UNIT));
        assertTrue(protocol.orderOpen(0));
        assertFalse(protocol.orderOpen(1));

        // The simulator controller observes an external Core cancellation; the
        // protocol then retries only the unfilled remainder through CoreWriter.
        writer.cancelOrder(0);
        protocol.syncRebalance();
        vm.prank(keeper);
        protocol.executeRebalance();
        assertEq(writer.submissionsLength(), 3);
        assertEq(writer.getSubmission(2).requestedSize, uint64(3 * ONE_CORE_UNIT));

        writer.advanceCoreBlock();
        writer.processOrder(2, uint64(3 * ONE_CORE_UNIT), false);
        protocol.syncRebalance();
        assertEq(uint256(protocol.planState()), uint256(ICakeProtocolTestTarget.PlanState.Completed));
    }
}
