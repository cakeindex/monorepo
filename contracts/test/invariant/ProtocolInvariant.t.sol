// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ProtocolFixture} from "../utils/ProtocolFixture.sol";
import {InvariantTarget} from "../utils/InvariantTarget.sol";
import {TestBase} from "../utils/TestBase.sol";
import {ICakeProtocolTestTarget} from "../interfaces/ICakeProtocolTestTarget.sol";
import {MockERC20} from "../mocks/MockERC20.sol";
import {OracleSimulator} from "../mocks/OracleSimulator.sol";
import {CoreWriterSimulator} from "../mocks/CoreWriterSimulator.sol";
import {ICoreWriter} from "../interfaces/ICoreWriter.sol";
import {FailureClassifier} from "../utils/FailureClassifier.sol";

contract ProtocolHandler is TestBase {
    uint256 internal constant ONE_WAD = 1e18;
    uint256 internal constant ONE_CORE_UNIT = 1e8;

    ICakeProtocolTestTarget public immutable protocol;
    MockERC20 public immutable baseAsset;
    MockERC20 public immutable rewardAsset;
    OracleSimulator public immutable oracle;
    CoreWriterSimulator public immutable writer;
    FailureClassifier public immutable failureClassifier;
    address[4] private _actors;

    mapping(address => uint256) public rewardFloor;
    mapping(uint256 => bool) public approvedProtocolSubmission;
    bool public rewardDilutionViolation;
    bool public nonceMonotonicityViolation;
    bool public claimPayoutViolation;
    bool public roundingProfitViolation;
    bool public unauthorizedExecuteSucceeded;
    bool public submissionViolation;
    bool public unexpectedFailure;
    uint64 public highestObservedNonce;

    uint256 public successfulDeposits;
    uint256 public successfulWithdrawals;
    uint256 public successfulTransfers;
    uint256 public successfulRewardFunds;
    uint256 public successfulVotes;
    uint256 public successfulPlans;
    uint256 public safeFailures;

    constructor(
        ICakeProtocolTestTarget protocol_,
        MockERC20 baseAsset_,
        MockERC20 rewardAsset_,
        OracleSimulator oracle_,
        CoreWriterSimulator writer_,
        FailureClassifier failureClassifier_,
        address[4] memory actors_
    ) {
        protocol = protocol_;
        baseAsset = baseAsset_;
        rewardAsset = rewardAsset_;
        oracle = oracle_;
        writer = writer_;
        failureClassifier = failureClassifier_;
        _actors = actors_;
    }

    function actor(uint256 index) external view returns (address) {
        return _actors[index % _actors.length];
    }

    function deposit(uint256 actorSeed, uint96 amountSeed) external {
        address account = _actor(actorSeed);
        uint256 available = baseAsset.balanceOf(account);
        if (available == 0) return _after(address(0));
        uint256 amount = bound(amountSeed, 1, available);
        vm.prank(account);
        (bool ok, bytes memory returnData) = address(protocol).call(abi.encodeCall(protocol.deposit, (amount, account)));
        if (ok) ++successfulDeposits;
        else _recordProtocolFailure(returnData);
        _after(address(0));
    }

    function withdraw(uint256 actorSeed, uint96 amountSeed) external {
        address account = _actor(actorSeed);
        uint256 available = protocol.convertToAssets(protocol.balanceOf(account));
        if (available == 0) return _after(address(0));
        uint256 amount = bound(amountSeed, 1, available);
        vm.prank(account);
        (bool ok, bytes memory returnData) =
            address(protocol).call(abi.encodeCall(protocol.withdraw, (amount, account, account)));
        if (ok) ++successfulWithdrawals;
        else _recordProtocolFailure(returnData);
        _after(address(0));
    }

    function redeem(uint256 actorSeed, uint96 shareSeed) external {
        address account = _actor(actorSeed);
        uint256 available = protocol.balanceOf(account);
        if (available == 0) return _after(address(0));
        uint256 shares = bound(shareSeed, 1, available);
        vm.prank(account);
        (bool ok, bytes memory returnData) =
            address(protocol).call(abi.encodeCall(protocol.redeem, (shares, account, account)));
        if (ok) ++successfulWithdrawals;
        else _recordProtocolFailure(returnData);
        _after(address(0));
    }

    /// @notice Atomic fixed-state round trip used as a non-tautological rounding oracle.
    function roundTrip(uint256 actorSeed, uint96 amountSeed) external {
        address account = _actor(actorSeed);
        uint256 available = baseAsset.balanceOf(account);
        if (available == 0) return _after(address(0));
        uint256 amount = bound(amountSeed, 1, available);
        uint256 beforeBalance = available;

        vm.prank(account);
        (bool depositOk, bytes memory depositData) =
            address(protocol).call(abi.encodeCall(protocol.deposit, (amount, account)));
        if (!depositOk) {
            _recordProtocolFailure(depositData);
            return _after(address(0));
        }
        if (depositData.length != 32) {
            unexpectedFailure = true;
            return _after(address(0));
        }
        ++successfulDeposits;
        uint256 shares = abi.decode(depositData, (uint256));

        vm.prank(account);
        (bool redeemOk, bytes memory redeemData) =
            address(protocol).call(abi.encodeCall(protocol.redeem, (shares, account, account)));
        if (redeemOk) {
            ++successfulWithdrawals;
            if (baseAsset.balanceOf(account) > beforeBalance) roundingProfitViolation = true;
        } else {
            _recordUnexpectedFailure(redeemData);
        }
        _after(address(0));
    }

    function transferShares(uint256 fromSeed, uint256 toSeed, uint96 shareSeed) external {
        address from = _actor(fromSeed);
        uint256 toIndex = (toSeed % _actors.length + 1) % _actors.length;
        address to = _actors[toIndex];
        if (from == to) to = _actors[(toIndex + 1) % _actors.length];
        uint256 available = protocol.balanceOf(from);
        if (available == 0) return _after(address(0));
        uint256 shares = bound(shareSeed, 0, available);
        vm.prank(from);
        (bool ok, bytes memory returnData) = address(protocol).call(abi.encodeCall(protocol.transfer, (to, shares)));
        if (ok) ++successfulTransfers;
        else _recordUnexpectedFailure(returnData);
        _after(address(0));
    }

    function donate(uint256 actorSeed, uint96 amountSeed) external {
        address account = _actor(actorSeed);
        uint256 available = baseAsset.balanceOf(account);
        if (available == 0) return _after(address(0));
        uint256 amount = bound(amountSeed, 0, available);
        vm.prank(account);
        (bool ok, bytes memory returnData) =
            address(baseAsset).call(abi.encodeCall(baseAsset.transfer, (address(protocol), amount)));
        if (!ok) _recordUnexpectedFailure(returnData);
        _after(address(0));
    }

    function fundRewards(uint256 actorSeed, uint96 amountSeed) external {
        address account = _actor(actorSeed);
        uint256 available = rewardAsset.balanceOf(account);
        if (available == 0) return _after(address(0));
        uint256 amount = bound(amountSeed, 1, available);
        vm.prank(account);
        (bool ok, bytes memory returnData) = address(protocol).call(abi.encodeCall(protocol.fundRewards, (amount)));
        if (ok) ++successfulRewardFunds;
        else _recordUnexpectedFailure(returnData);
        _after(address(0));
    }

    function claimRewards(uint256 actorSeed) external {
        address account = _actor(actorSeed);
        uint256 expected = protocol.claimableRewards(account);
        uint256 balanceBefore = rewardAsset.balanceOf(account);
        vm.prank(account);
        (bool ok, bytes memory returnData) = address(protocol).call(abi.encodeCall(protocol.claimRewards, (account)));
        if (!ok) {
            _recordUnexpectedFailure(returnData);
        } else if (
            returnData.length != 32 || abi.decode(returnData, (uint256)) != expected
                || rewardAsset.balanceOf(account) != balanceBefore + expected || protocol.claimableRewards(account) != 0
        ) {
            claimPayoutViolation = true;
        }
        _after(account);
    }

    function castVote(uint256 actorSeed, uint16 a, uint16 b, uint16 c, uint16 d) external {
        address account = _actor(actorSeed);
        uint16[5] memory weights = _partition(a, b, c, d);
        vm.prank(account);
        (bool ok, bytes memory returnData) = address(protocol).call(abi.encodeCall(protocol.castVote, (weights)));
        if (ok) ++successfulVotes;
        else _recordProtocolFailure(returnData);
        _after(address(0));
    }

    function cancelVote(uint256 actorSeed) external {
        address account = _actor(actorSeed);
        vm.prank(account);
        (bool ok, bytes memory returnData) = address(protocol).call(abi.encodeCall(protocol.cancelVote, ()));
        if (!ok) _recordUnexpectedFailure(returnData);
        _after(address(0));
    }

    function advanceTime(uint32 jumpSeed) external {
        uint256 jump = bound(jumpSeed, 0, 14 days);
        vm.warp(block.timestamp + jump);
        _after(address(0));
    }

    function togglePause(bool shouldPause) external {
        bool ok;
        bytes memory returnData;
        if (shouldPause && !protocol.paused()) {
            vm.prank(protocol.guardian());
            (ok, returnData) = address(protocol).call(abi.encodeCall(protocol.pause, ()));
        } else if (!shouldPause && protocol.paused()) {
            vm.prank(protocol.owner());
            (ok, returnData) = address(protocol).call(abi.encodeCall(protocol.unpause, ()));
        } else {
            ok = true;
        }
        if (!ok) _recordUnexpectedFailure(returnData);
        _after(address(0));
    }

    function queueOrder(uint8 assetSeed, uint64 sizeSeed, bool isBuy) external {
        if (
            protocol.planState() == ICakeProtocolTestTarget.PlanState.Queued
                || protocol.planState() == ICakeProtocolTestTarget.PlanState.Executing
        ) {
            return _after(address(0));
        }
        _ensureUnpaused();
        _freshPrices();
        uint8 assetIndex = uint8(uint256(assetSeed) % 5);
        uint256 size = bound(sizeSeed, 1, 100 * ONE_CORE_UNIT);
        int256[5] memory sizes;
        sizes[assetIndex] = isBuy ? int256(size) : -int256(size);
        vm.prank(protocol.keeper());
        (bool ok, bytes memory returnData) = address(protocol).call(abi.encodeCall(protocol.queueRebalance, (sizes)));
        if (ok) ++successfulPlans;
        else _recordProtocolFailure(returnData);
        _after(address(0));
    }

    function executeOrRetry() external {
        ICakeProtocolTestTarget.PlanState state = protocol.planState();
        if (state != ICakeProtocolTestTarget.PlanState.Queued && state != ICakeProtocolTestTarget.PlanState.Executing) {
            return _after(address(0));
        }
        _ensureUnpaused();
        if (block.timestamp < uint256(protocol.planQueuedAt()) + protocol.PLAN_DELAY()) {
            vm.warp(uint256(protocol.planQueuedAt()) + protocol.PLAN_DELAY());
        }
        _freshPrices();
        uint256 beforeLength = writer.submissionsLength();
        bool[5] memory expectedAssets;
        uint256 expectedSubmissions;
        for (uint8 i; i < 5; ++i) {
            if (!protocol.orderOpen(i) && protocol.requestedSize(i) != protocol.executedSize(i)) {
                expectedAssets[i] = true;
                ++expectedSubmissions;
            }
        }
        vm.prank(protocol.keeper());
        (bool ok, bytes memory returnData) = address(protocol).call(abi.encodeCall(protocol.executeRebalance, ()));
        if (ok) {
            uint256 afterLength = writer.submissionsLength();
            if (afterLength - beforeLength != expectedSubmissions) submissionViolation = true;
            bool[5] memory seenAssets;
            for (uint256 i = beforeLength; i < afterLength; ++i) {
                approvedProtocolSubmission[i] = true;
                CoreWriterSimulator.Submission memory entry = writer.getSubmission(i);
                if (entry.caller != address(protocol)) {
                    submissionViolation = true;
                    continue;
                }
                try writer.decodeOrder(entry.rawAction) returns (CoreWriterSimulator.DecodedOrder memory order) {
                    (bool found, uint8 assetIndex) = _registryIndex(order.asset);
                    if (!found || seenAssets[assetIndex] || !expectedAssets[assetIndex]) {
                        submissionViolation = true;
                        continue;
                    }
                    seenAssets[assetIndex] = true;
                    int256 remaining = protocol.requestedSize(assetIndex) - protocol.executedSize(assetIndex);
                    if (
                        remaining == 0 || order.size != abs(remaining) || order.isBuy != (remaining > 0)
                            || order.reduceOnly != (remaining < 0) || order.limitPx != ONE_CORE_UNIT || order.tif != 2
                            || order.cloid != protocol.currentCloid(assetIndex) || !protocol.orderOpen(assetIndex)
                    ) submissionViolation = true;
                    expectedAssets[assetIndex] = false;
                } catch {
                    submissionViolation = true;
                }
            }
            for (uint8 i; i < 5; ++i) {
                if (expectedAssets[i]) submissionViolation = true;
            }
        } else {
            _recordProtocolFailure(returnData);
        }
        _after(address(0));
    }

    function processCoreOrder(uint256 submissionSeed, uint64 fillSeed, bool reject) external {
        uint256 length = writer.submissionsLength();
        if (length == 0) return _after(address(0));
        uint256 index = submissionSeed % length;
        CoreWriterSimulator.Submission memory entry = writer.getSubmission(index);
        if (
            entry.status != CoreWriterSimulator.Status.Queued
                && entry.status != CoreWriterSimulator.Status.PartiallyFilled
        ) return _after(address(0));

        writer.advanceCoreBlock();
        uint256 remaining = uint256(entry.requestedSize) - entry.filledSize;
        uint64 fill = uint64(bound(fillSeed, 0, remaining));
        (bool ok, bytes memory returnData) =
            address(writer).call(abi.encodeCall(writer.processOrder, (index, fill, reject)));
        if (!ok) _recordCoreFailure(returnData);
        _after(address(0));
    }

    function cancelCoreOrder(uint256 submissionSeed) external {
        uint256 length = writer.submissionsLength();
        if (length == 0) return _after(address(0));
        writer.advanceCoreBlock();
        uint256 index = submissionSeed % length;
        (bool ok, bytes memory returnData) = address(writer).call(abi.encodeCall(writer.cancelOrder, (index)));
        if (!ok) _recordCoreFailure(returnData);
        _after(address(0));
    }

    function syncRebalance() external {
        if (protocol.planState() != ICakeProtocolTestTarget.PlanState.Executing) return _after(address(0));
        (bool ok, bytes memory returnData) = address(protocol).call(abi.encodeCall(protocol.syncRebalance, ()));
        if (!ok) _recordUnexpectedFailure(returnData);
        _after(address(0));
    }

    function unauthorizedRawAction(uint256 seed) external {
        address account = _actor(seed);
        uint128 cloid = uint128(seed);
        if (cloid == 0) cloid = 1;
        bytes memory raw = bytes.concat(
            bytes4(0x01000001), abi.encode(uint32(0), true, uint64(ONE_CORE_UNIT), uint64(1), false, uint8(2), cloid)
        );
        vm.prank(account);
        ICoreWriter(address(writer)).sendRawAction(raw);
        _after(address(0));
    }

    /// @notice Exercises the protocol entrypoint as an attacker, not merely the
    ///         public CoreWriter emitter, so removal of onlyKeeper is observable.
    function unauthorizedExecute(uint256 actorSeed) external {
        _ensureUnpaused();
        ICakeProtocolTestTarget.PlanState state = protocol.planState();
        if (state != ICakeProtocolTestTarget.PlanState.Queued && state != ICakeProtocolTestTarget.PlanState.Executing) {
            int256[5] memory sizes;
            sizes[0] = -int256(ONE_CORE_UNIT);
            _freshPrices();
            vm.prank(protocol.keeper());
            (bool queued, bytes memory queueData) =
                address(protocol).call(abi.encodeCall(protocol.queueRebalance, (sizes)));
            if (!queued) {
                _recordProtocolFailure(queueData);
                return _after(address(0));
            }
        }
        if (block.timestamp < uint256(protocol.planQueuedAt()) + protocol.PLAN_DELAY()) {
            vm.warp(uint256(protocol.planQueuedAt()) + protocol.PLAN_DELAY());
        }
        _freshPrices();
        vm.prank(_actor(actorSeed));
        (bool ok, bytes memory returnData) = address(protocol).call(abi.encodeCall(protocol.executeRebalance, ()));
        if (ok) {
            unauthorizedExecuteSucceeded = true;
        } else if (_selector(returnData) != ICakeProtocolTestTarget.Unauthorized.selector) {
            _recordUnexpectedFailure(returnData);
        }
        _after(address(0));
    }

    function _after(address allowedRewardDecrease) private {
        for (uint256 i; i < _actors.length; ++i) {
            address account = _actors[i];
            uint256 current = protocol.claimableRewards(account);
            if (account != allowedRewardDecrease && current < rewardFloor[account]) rewardDilutionViolation = true;
            rewardFloor[account] = current;
        }
        uint64 nonce = protocol.nextPlanNonce();
        if (nonce < highestObservedNonce) nonceMonotonicityViolation = true;
        if (nonce > highestObservedNonce) highestObservedNonce = nonce;
    }

    function _ensureUnpaused() private {
        if (!protocol.paused()) return;
        vm.prank(protocol.owner());
        (bool ok, bytes memory returnData) = address(protocol).call(abi.encodeCall(protocol.unpause, ()));
        if (!ok) _recordUnexpectedFailure(returnData);
    }

    function _freshPrices() private {
        for (uint8 i; i < 5; ++i) {
            oracle.setPrice(i, ONE_WAD, block.timestamp);
        }
    }

    function _actor(uint256 seed) private view returns (address) {
        return _actors[seed % _actors.length];
    }

    function _registryIndex(uint32 coreAssetId) private view returns (bool found, uint8 index) {
        for (uint8 i; i < 5; ++i) {
            if (protocol.assetConfig(i).coreAssetId == coreAssetId) return (true, i);
        }
    }

    function _recordUnexpectedFailure(bytes memory) private {
        ++safeFailures;
        unexpectedFailure = true;
    }

    function _recordProtocolFailure(bytes memory returnData) private {
        ++safeFailures;
        if (!failureClassifier.isExpectedProtocol(_selector(returnData))) unexpectedFailure = true;
    }

    function _recordCoreFailure(bytes memory returnData) private {
        ++safeFailures;
        if (!failureClassifier.isExpectedCore(_selector(returnData))) unexpectedFailure = true;
    }

    function _selector(bytes memory returnData) private pure returns (bytes4 selector) {
        if (returnData.length < 4) return bytes4(0);
        assembly ("memory-safe") {
            selector := mload(add(returnData, 0x20))
        }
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
}

contract ProtocolInvariantTest is ProtocolFixture, InvariantTarget {
    ProtocolHandler internal handler;

    function setUp() public override {
        super.setUp();
        address[4] memory actors = [alice, bob, carol, attacker];
        FailureClassifier failureClassifier = new FailureClassifier();
        handler = new ProtocolHandler(protocol, baseAsset, rewardAsset, oracle, writer, failureClassifier, actors);

        // Seed one valid transition in each major subsystem. This makes an
        // all-reverting implementation fail the reachability invariant instead
        // of vacuously satisfying conservation properties.
        handler.deposit(0, uint96(1_000 * ONE_USDC));
        handler.transferShares(0, 1, 1);
        handler.withdraw(0, 1);
        handler.fundRewards(2, 1e18);
        handler.castVote(0, 1, 2, 3, 4);
        handler.queueOrder(0, uint64(ONE_CORE_UNIT), false);
        handler.roundTrip(3, uint96(ONE_USDC));

        bytes4[] memory selectors = new bytes4[](19);
        selectors[0] = ProtocolHandler.deposit.selector;
        selectors[1] = ProtocolHandler.withdraw.selector;
        selectors[2] = ProtocolHandler.redeem.selector;
        selectors[3] = ProtocolHandler.transferShares.selector;
        selectors[4] = ProtocolHandler.donate.selector;
        selectors[5] = ProtocolHandler.fundRewards.selector;
        selectors[6] = ProtocolHandler.claimRewards.selector;
        selectors[7] = ProtocolHandler.castVote.selector;
        selectors[8] = ProtocolHandler.cancelVote.selector;
        selectors[9] = ProtocolHandler.advanceTime.selector;
        selectors[10] = ProtocolHandler.togglePause.selector;
        selectors[11] = ProtocolHandler.queueOrder.selector;
        selectors[12] = ProtocolHandler.executeOrRetry.selector;
        selectors[13] = ProtocolHandler.processCoreOrder.selector;
        selectors[14] = ProtocolHandler.cancelCoreOrder.selector;
        selectors[15] = ProtocolHandler.syncRebalance.selector;
        selectors[16] = ProtocolHandler.unauthorizedRawAction.selector;
        selectors[17] = ProtocolHandler.unauthorizedExecute.selector;
        selectors[18] = ProtocolHandler.roundTrip.selector;
        _targetContract(address(handler));
        _targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    function invariant_ShareConservationAndSolvency() external view {
        uint256 shareSum;
        uint256 redeemableSum;
        for (uint256 i; i < 4; ++i) {
            address account = handler.actor(i);
            uint256 shares = protocol.balanceOf(account);
            shareSum += shares;
            redeemableSum += protocol.convertToAssets(shares);
        }
        assertEq(shareSum, protocol.totalSupply());
        assertLe(redeemableSum, protocol.totalAssets());
    }

    function invariant_RewardsConservedBackedAndNeverDiluted() external view {
        uint256 claimableSum;
        for (uint256 i; i < 4; ++i) {
            claimableSum += protocol.claimableRewards(handler.actor(i));
        }
        assertLe(claimableSum, rewardAsset.balanceOf(address(protocol)));
        assertEq(
            rewardAsset.balanceOf(address(protocol)) + protocol.totalRewardsClaimed(), protocol.totalRewardsFunded()
        );
        assertFalse(handler.rewardDilutionViolation());
        assertFalse(handler.claimPayoutViolation());
    }

    function invariant_NoUnauthorizedProtocolAttributedCoreWriterAction() external view {
        uint256 length = writer.submissionsLength();
        assertFalse(handler.unauthorizedExecuteSucceeded());
        assertFalse(handler.submissionViolation());
        for (uint256 i; i < length; ++i) {
            CoreWriterSimulator.Submission memory entry = writer.getSubmission(i);
            if (entry.caller == address(protocol)) {
                assertTrue(handler.approvedProtocolSubmission(i));
                assertTrue(entry.rawAction.length == writer.ORDER_PAYLOAD_LENGTH());
                bytes4 header;
                bytes memory raw = entry.rawAction;
                assembly ("memory-safe") {
                    header := mload(add(raw, 0x20))
                }
                assertTrue(header == bytes4(0x01000001));
            }
        }
    }

    function invariant_RiskFillAndPlanNonceRemainBounded() external view {
        uint256 grossRequested;
        for (uint8 i; i < 5; ++i) {
            int256 requested = protocol.requestedSize(i);
            int256 executed = protocol.executedSize(i);
            uint256 requestedMagnitude = abs(requested);
            uint256 executedMagnitude = abs(executed);
            grossRequested += requestedMagnitude;
            assertLe(requestedMagnitude, protocol.maxOrderSize());
            assertLe(executedMagnitude, requestedMagnitude);
            if (executed != 0) assertEq(executed < 0, requested < 0);
            assertLe(protocol.attempts(i), protocol.MAX_RETRIES());
            uint32 coreAssetId = protocol.assetConfig(i).coreAssetId;
            assertLe(
                abs(writer.positionSize(address(protocol), coreAssetId)),
                writer.maxAbsPositionSize(address(protocol), coreAssetId)
            );
        }
        assertLe(grossRequested, protocol.maxTotalOrderSize());
        assertFalse(handler.nonceMonotonicityViolation());
    }

    function invariant_RoundingCannotCreateBaseAssetValue() external view {
        uint256 externalAssets;
        uint256 redeemable;
        for (uint256 i; i < 4; ++i) {
            address account = handler.actor(i);
            externalAssets += baseAsset.balanceOf(account);
            redeemable += protocol.convertToAssets(protocol.balanceOf(account));
        }
        assertLe(externalAssets + redeemable, baseAsset.totalSupply());
        assertEq(externalAssets + protocol.totalAssets(), baseAsset.totalSupply());
        assertFalse(handler.roundingProfitViolation());
    }

    function invariant_VotingPowerIsCountedAtMostOnce() external view {
        uint64 epoch = protocol.currentEpoch();
        uint256 weighted;
        for (uint8 i; i < 5; ++i) {
            weighted += protocol.weightedVote(epoch, i);
        }
        assertEq(weighted, protocol.epochVotedPower(epoch) * 10_000);
        assertLe(protocol.epochVotedPower(epoch), protocol.totalSupply());
    }

    function invariant_ValidStateTransitionsAreReachable() external view {
        assertFalse(handler.unexpectedFailure());
        assertTrue(handler.successfulDeposits() != 0);
        assertTrue(handler.successfulWithdrawals() != 0);
        assertTrue(handler.successfulTransfers() != 0);
        assertTrue(handler.successfulRewardFunds() != 0);
        assertTrue(handler.successfulVotes() != 0);
        assertTrue(handler.successfulPlans() != 0);
    }
}
