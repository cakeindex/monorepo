// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { IAllocationPlannerTestTarget } from "../interfaces/IAllocationPlannerTestTarget.sol";
import { ICakeProtocolTestTarget } from "../interfaces/ICakeProtocolTestTarget.sol";
import { MockERC20 } from "../mocks/MockERC20.sol";
import { AllocationPlannerHarness } from "../model/AllocationPlannerHarness.sol";
import { ProtocolFixture } from "../utils/ProtocolFixture.sol";

contract PlannerControlsTest is ProtocolFixture {
    IAllocationPlannerTestTarget internal planner;

    function setUp() public override {
        super.setUp();
        planner = _deployPlannerTarget();
    }

    function test_Planner_ClampsTargetToMovementAndRiskBoundsDeterministically() external view {
        uint16[5] memory current = [uint16(2_000), 2_000, 2_000, 2_000, 2_000];
        uint16[5] memory target = [uint16(8_000), 500, 500, 500, 500];
        uint16[5] memory caps = [uint16(3_000), 3_000, 3_000, 3_000, 3_000];

        (uint16[5] memory planned, int16[5] memory deltas) = planner.plan(current, target, caps, 1_000);
        uint256 sum;
        for (uint256 i; i < 5; ++i) {
            sum += planned[i];
            assertLe(planned[i], caps[i]);
            assertLe(abs(int256(deltas[i])), 1_000);
            assertEq(int256(deltas[i]), int256(uint256(planned[i])) - int256(uint256(current[i])));
        }
        assertEq(sum, 10_000);
        assertEq(uint256(planned[0]), 3_000);
    }

    function testFuzz_Planner_ValidTargetsPreserveSumCapsAndSignedDeltas(uint16 a, uint16 b, uint16 c, uint16 d)
        external
        view
    {
        uint16[5] memory current = _partition(a, b, c, d);
        uint16[5] memory target = _partition(d, c, b, a);
        uint16[5] memory caps = [uint16(10_000), 10_000, 10_000, 10_000, 10_000];
        (uint16[5] memory planned, int16[5] memory deltas) = planner.plan(current, target, caps, 10_000);

        uint256 sum;
        for (uint256 i; i < 5; ++i) {
            sum += planned[i];
            assertEq(uint256(planned[i]), uint256(target[i]));
            assertEq(int256(deltas[i]), int256(uint256(target[i])) - int256(uint256(current[i])));
        }
        assertEq(sum, 10_000);
    }

    function test_Planner_ImpossibleConstraintsFailBeforeExecution() external {
        uint16[5] memory current = [uint16(2_000), 2_000, 2_000, 2_000, 2_000];
        uint16[5] memory target = current;
        uint16[5] memory caps = [uint16(1_000), 1_000, 1_000, 1_000, 1_000];
        vm.expectRevert(IAllocationPlannerTestTarget.InfeasibleConstraints.selector);
        planner.plan(current, target, caps, 10_000);
    }

    function test_Planner_InvalidWeightSumAndCapRevert() external {
        uint16[5] memory current = [uint16(2_000), 2_000, 2_000, 2_000, 1_999];
        uint16[5] memory target = [uint16(2_000), 2_000, 2_000, 2_000, 2_000];
        uint16[5] memory caps = [uint16(10_000), 10_000, 10_000, 10_000, 10_000];
        vm.expectRevert(abi.encodeWithSelector(IAllocationPlannerTestTarget.InvalidWeightSum.selector, uint256(9_999)));
        planner.plan(current, target, caps, 1_000);

        current[4] = 2_000;
        caps[0] = 10_001;
        vm.expectRevert(
            abi.encodeWithSelector(IAllocationPlannerTestTarget.InvalidCap.selector, uint256(0), uint256(10_001))
        );
        planner.plan(current, target, caps, 1_000);
    }

    function test_Controls_ExplicitRoleCapabilityMatrix() external {
        vm.prank(attacker);
        vm.expectRevert(ICakeProtocolTestTarget.Unauthorized.selector);
        protocol.pause();

        vm.prank(keeper);
        vm.expectRevert(ICakeProtocolTestTarget.Unauthorized.selector);
        protocol.setRiskControls(type(uint256).max, 1e8, 2e8, 30 minutes, 1_000, 8_000);

        vm.prank(guardian);
        vm.expectRevert(ICakeProtocolTestTarget.Unauthorized.selector);
        protocol.setAssetConfig(0, 1_000, ONE_WAD, true);

        vm.prank(guardian);
        protocol.pause();
        vm.prank(guardian);
        vm.expectRevert(ICakeProtocolTestTarget.Unauthorized.selector);
        protocol.unpause();
        protocol.unpause();

        _deposit(alice, 1_000 * ONE_USDC);
        _queueSingleOrder(int256(ONE_CORE_UNIT));
        assertEq(uint256(protocol.planState()), uint256(ICakeProtocolTestTarget.PlanState.Queued));
    }

    function test_Controls_DepositCapAndRiskBoundsFailClosed() external {
        protocol.setRiskControls(100 * ONE_USDC, ONE_CORE_UNIT, 2 * ONE_CORE_UNIT, 30 minutes, 1_000, 8_000);
        _deposit(alice, 100 * ONE_USDC);
        vm.prank(bob);
        vm.expectRevert(ICakeProtocolTestTarget.DepositCapExceeded.selector);
        protocol.deposit(1, bob);

        int256[5] memory oversized;
        oversized[0] = int256(ONE_CORE_UNIT + 1);
        vm.prank(keeper);
        vm.expectRevert(ICakeProtocolTestTarget.RiskLimitExceeded.selector);
        protocol.queueRebalance(oversized);
        assertEq(writer.submissionsLength(), 0);
    }

    function test_Controls_AggregateOrderBoundAppliesAcrossMultipleIndividuallyValidLegs() external {
        protocol.setRiskControls(type(uint256).max, 2 * ONE_CORE_UNIT, 3 * ONE_CORE_UNIT, 30 minutes, 1_000, 8_000);
        int256[5] memory aggregateTooLarge;
        aggregateTooLarge[0] = -int256(2 * ONE_CORE_UNIT);
        aggregateTooLarge[1] = -int256(2 * ONE_CORE_UNIT);

        vm.prank(keeper);
        vm.expectRevert(ICakeProtocolTestTarget.RiskLimitExceeded.selector);
        protocol.queueRebalance(aggregateTooLarge);
        assertEq(writer.submissionsLength(), 0);
    }

    function test_Controls_CompromisedKeeperCannotChangeRolesRegistryOrBypassLimits() external {
        MockERC20 evilToken = new MockERC20("Evil", "EVL", 18);
        vm.startPrank(keeper);
        vm.expectRevert(ICakeProtocolTestTarget.Unauthorized.selector);
        protocol.setRoles(attacker, attacker);
        vm.expectRevert(ICakeProtocolTestTarget.Unauthorized.selector);
        protocol.registerAsset(address(evilToken), 999, 18, 10_000, ONE_WAD);
        vm.expectRevert(ICakeProtocolTestTarget.Unauthorized.selector);
        protocol.pause();
        vm.stopPrank();

        _deposit(alice, 1_000 * ONE_USDC);
        protocol.setRiskControls(type(uint256).max, ONE_CORE_UNIT, ONE_CORE_UNIT, 30 minutes, 1_000, 8_000);
        int256[5] memory tooLarge;
        tooLarge[0] = int256(ONE_CORE_UNIT + 1);
        vm.prank(keeper);
        vm.expectRevert(ICakeProtocolTestTarget.RiskLimitExceeded.selector);
        protocol.queueRebalance(tooLarge);
        assertEq(writer.submissionsLength(), 0);
    }

    function _partition(uint16 a, uint16 b, uint16 c, uint16 d) private pure returns (uint16[5] memory weights) {
        uint256 remaining = 10_000;
        weights[0] = uint16(uint256(a) % (remaining + 1));
        remaining -= weights[0];
        weights[1] = uint16(uint256(b) % (remaining + 1));
        remaining -= weights[1];
        weights[2] = uint16(uint256(c) % (remaining + 1));
        remaining -= weights[2];
        weights[3] = uint16(uint256(d) % (remaining + 1));
        remaining -= weights[3];
        weights[4] = uint16(remaining);
    }

    function _deployPlannerTarget() internal virtual returns (IAllocationPlannerTestTarget target) {
        target = IAllocationPlannerTestTarget(address(new AllocationPlannerHarness()));
    }
}
