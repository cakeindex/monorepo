// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { ICoreWriter } from "../../src/interfaces/ICoreWriter.sol";
import { ICakeProtocolTestTarget } from "../interfaces/ICakeProtocolTestTarget.sol";
import { CoreWriterSimulator } from "../mocks/CoreWriterSimulator.sol";
import { ProtocolFixture } from "../utils/ProtocolFixture.sol";

contract HyperEvmSimulatorTest is ProtocolFixture {
    function setUp() public override {
        super.setUp();
        _deposit(alice, 1_000_000 * ONE_USDC);
    }

    function test_ActivationInSameCoreBlockDoesNotMakeSubmissionEligible() external {
        CoreWriterSimulator isolatedImplementation = new CoreWriterSimulator();
        address isolatedAddress = makeAddr("isolated-core-writer");
        vm.etch(isolatedAddress, address(isolatedImplementation).code);
        CoreWriterSimulator isolated = CoreWriterSimulator(isolatedAddress);
        isolated.setProcessingDelay(1);

        address account = makeAddr("new-hypercore-account");
        isolated.activate(account);
        bytes memory order = _validOrder(1e8, 77);
        vm.prank(account);
        isolated.sendRawAction(order);
        isolated.advanceCoreBlock();
        isolated.setCollateral(account, 10e8);
        isolated.processOrder(0, 1e8, false);

        assertEq(uint256(isolated.getSubmission(0).status), uint256(CoreWriterSimulator.Status.Rejected));
    }

    function test_ActivationBeforeFollowingCoreBlockAllowsExecution() external {
        address account = makeAddr("activated-account");
        writer.activate(account);
        writer.advanceCoreBlock();
        writer.setCollateral(account, 10e8);

        vm.prank(account);
        writer.sendRawAction(_validOrder(1e8, 88));
        writer.advanceCoreBlock();
        writer.processOrder(0, 1e8, false);
        assertEq(uint256(writer.getSubmission(0).status), uint256(CoreWriterSimulator.Status.Filled));
    }

    function test_WellFormedOuterCallWithMalformedInnerDataSucceedsThenRejectsAsync() external {
        bytes memory malformedInner = hex"01deadbeef";
        vm.prank(attacker);
        ICoreWriter(CORE_WRITER_ADDRESS).sendRawAction(malformedInner);
        assertEq(writer.submissionsLength(), 1);
        assertEq(uint256(writer.getSubmission(0).status), uint256(CoreWriterSimulator.Status.Queued));

        writer.advanceCoreBlock();
        writer.processOrder(0, 0, false);
        assertEq(uint256(writer.getSubmission(0).status), uint256(CoreWriterSimulator.Status.Rejected));
    }

    function test_DirectAttackerCallCannotForgeProtocolAttribution() external {
        writer.activate(attacker);
        writer.advanceCoreBlock();
        vm.prank(attacker);
        ICoreWriter(CORE_WRITER_ADDRESS).sendRawAction(_validOrder(1e8, 99));

        CoreWriterSimulator.Submission memory entry = writer.getSubmission(0);
        assertEq(entry.caller, attacker);
        assertFalse(entry.caller == address(protocol));
    }

    function test_InsufficientHyperCoreCollateralRejectsAfterEvmEmission() external {
        _queueSingleOrder(int256(10 * ONE_CORE_UNIT));
        _executeQueuedPlan();
        writer.setCollateral(address(protocol), 0);
        writer.advanceCoreBlock();
        writer.processOrder(0, 0, false);

        assertEq(uint256(writer.getSubmission(0).status), uint256(CoreWriterSimulator.Status.Rejected));
        protocol.syncRebalance();
        assertEq(protocol.executedSize(0), int256(0));
        assertFalse(protocol.orderOpen(0));
    }

    function test_PartialOrderFillRemainsPendingUntilFillOrCancel() external {
        uint64 requested = 10 * uint64(ONE_CORE_UNIT);
        _queueSingleOrder(int256(uint256(requested)));
        _executeQueuedPlan();
        writer.advanceCoreBlock();
        writer.processOrder(0, requested / 4, false);
        protocol.syncRebalance();

        assertEq(protocol.executedSize(0), int256(uint256(requested / 4)));
        assertTrue(protocol.orderOpen(0));
        assertEq(uint256(protocol.planState()), uint256(ICakeProtocolTestTarget.PlanState.Executing));
    }

    function test_ReduceOnlyOrderCannotOpenOrCrossAPosition() external {
        address account = makeAddr("reduce-only-account");
        writer.activate(account);
        writer.advanceCoreBlock();
        writer.setCollateral(account, 100e8);
        writer.setMaxAbsPosition(account, 0, 10e8);

        bytes memory reduceSell = bytes.concat(
            bytes4(0x01000001), abi.encode(uint32(0), false, uint64(1e8), uint64(2e8), true, uint8(2), uint128(1))
        );
        vm.prank(account);
        writer.sendRawAction(reduceSell);
        writer.advanceCoreBlock();
        writer.processOrder(0, 1e8, false);
        assertEq(uint256(writer.getSubmission(0).status), uint256(CoreWriterSimulator.Status.Rejected));
        assertEq(writer.positionSize(account, 0), int256(0));

        writer.setPosition(account, 0, int256(2e8));
        vm.prank(account);
        writer.sendRawAction(reduceSell);
        writer.advanceCoreBlock();
        writer.processOrder(1, 2e8, false);
        assertEq(uint256(writer.getSubmission(1).status), uint256(CoreWriterSimulator.Status.Filled));
        assertEq(writer.positionSize(account, 0), int256(0));
    }

    function _validOrder(uint64 size, uint128 cloid) private pure returns (bytes memory) {
        return bytes.concat(bytes4(0x01000001), abi.encode(uint32(0), true, uint64(1e8), size, false, uint8(2), cloid));
    }
}
