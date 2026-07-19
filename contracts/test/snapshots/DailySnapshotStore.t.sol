// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { DailySnapshotStore } from "../../src/snapshots/DailySnapshotStore.sol";

interface Vm {
    struct Log {
        bytes32[] topics;
        bytes data;
        address emitter;
    }

    function warp(uint256 newTimestamp) external;

    function recordLogs() external;

    function getRecordedLogs() external returns (Log[] memory logs);
}

abstract contract SnapshotTestBase {
    Vm internal constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    error AssertionFailed();
    error UintNotEqual(uint256 actual, uint256 expected);
    error IntNotEqual(int256 actual, int256 expected);
    error BoolNotEqual(bool actual, bool expected);

    function assertTrue(bool value) internal pure {
        if (!value) revert AssertionFailed();
    }

    function assertFalse(bool value) internal pure {
        if (value) revert AssertionFailed();
    }

    function assertEq(uint256 actual, uint256 expected) internal pure {
        if (actual != expected) revert UintNotEqual(actual, expected);
    }

    function assertEq(int256 actual, int256 expected) internal pure {
        if (actual != expected) revert IntNotEqual(actual, expected);
    }

    function assertEq(bool actual, bool expected) internal pure {
        if (actual != expected) revert BoolNotEqual(actual, expected);
    }
}

contract DailySnapshotHarness is DailySnapshotStore {
    uint256 public liveAccountingAssets;

    function completeRebalance(SnapshotInput calldata input) external returns (WriteStatus) {
        return _afterRebalanceCompleted(input);
    }

    function setLiveAccountingAssets(uint256 assets) external {
        liveAccountingAssets = assets;
    }

    /// @dev Stand-in for an integrating vault's independent ERC-4626 `totalAssets()` path.
    function totalAssets() external view returns (uint256) {
        return liveAccountingAssets;
    }
}

contract DailySnapshotStoreTest is SnapshotTestBase {
    uint256 internal constant DAY = 1 days;

    DailySnapshotHarness internal store;

    function setUp() public {
        store = new DailySnapshotHarness();
    }

    function testProfitAndLossAreRecordedWithoutRewritingHistory() public {
        VM.warp(100 * DAY + 123);
        assertEq(uint256(store.completeRebalance(_input(1, 100_000_000, 100e18))), 0);

        VM.warp(101 * DAY + 456);
        assertEq(uint256(store.completeRebalance(_input(2, 80_000_000, 100e18))), 0);

        VM.warp(102 * DAY + 789);
        assertEq(uint256(store.completeRebalance(_input(3, 125_000_000, 100e18))), 0);

        (DailySnapshotStore.DailySnapshot[] memory snapshots, uint64 nextCursor) =
            store.dailySnapshots(0, 32);
        assertEq(snapshots.length, 3);
        assertEq(nextCursor, 0);
        assertEq(snapshots[0].indexValue, 1_000_000);
        assertEq(snapshots[1].indexValue, 800_000);
        assertEq(snapshots[2].indexValue, 1_250_000);
        assertEq(snapshots[0].equity, 100_000_000);
        assertEq(snapshots[1].equity, 80_000_000);
        assertEq(snapshots[2].equity, 125_000_000);
    }

    function testZeroSupplyIsExplicitAndIndexValueIsZero() public {
        VM.warp(200 * DAY);
        DailySnapshotStore.SnapshotInput memory input = _input(1, 25_000_000, 0);
        input.cumulativeFees = 50_000;
        assertEq(uint256(store.completeRebalance(input)), 0);

        (bool exists, DailySnapshotStore.DailySnapshot memory snapshot) =
            store.snapshotBySequence(1);
        assertTrue(exists);
        assertTrue(snapshot.zeroSupply);
        assertEq(snapshot.indexValue, 0);
        assertEq(snapshot.equity, 25_000_000);
        assertEq(snapshot.totalSupply, 0);
        assertEq(snapshot.cumulativeFees, 50_000);
    }

    function testAcceptedEventContainsTheCompleteUnboundedRecord() public {
        VM.warp(250 * DAY + 42);
        DailySnapshotStore.SnapshotInput memory input = _input(77, 123_456_789, 50e18);
        input.grossExposure = 200_000_000;
        input.netExposure = -75_000_000;
        input.cumulativeFees = 987_654;
        input.aggregateBiasBps = -321;

        VM.recordLogs();
        assertEq(uint256(store.completeRebalance(input)), 0);
        Vm.Log[] memory logs = VM.getRecordedLogs();

        assertEq(logs.length, 1);
        assertEq(uint256(uint160(logs[0].emitter)), uint256(uint160(address(store))));
        assertEq(logs[0].topics.length, 4);
        assertEq(
            uint256(logs[0].topics[0]),
            uint256(
                keccak256(
                    "DailySnapshotRecorded(uint64,uint64,uint32,uint48,uint128,uint128,uint128,uint128,int128,uint128,int32,bool)"
                )
            )
        );
        assertEq(uint256(logs[0].topics[1]), 1);
        assertEq(uint256(logs[0].topics[2]), 77);
        assertEq(uint256(logs[0].topics[3]), 250);

        (
            uint48 timestamp,
            uint128 indexValue,
            uint128 equity,
            uint128 totalSupply,
            uint128 grossExposure,
            int128 netExposure,
            uint128 cumulativeFees,
            int32 aggregateBiasBps,
            bool zeroSupply
        ) = abi.decode(
            logs[0].data, (uint48, uint128, uint128, uint128, uint128, int128, uint128, int32, bool)
        );
        assertEq(timestamp, 250 * DAY + 42);
        assertEq(indexValue, 2_469_135);
        assertEq(equity, input.equity);
        assertEq(totalSupply, input.totalSupply);
        assertEq(grossExposure, input.grossExposure);
        assertEq(netExposure, input.netExposure);
        assertEq(cumulativeFees, input.cumulativeFees);
        assertEq(aggregateBiasBps, input.aggregateBiasBps);
        assertFalse(zeroSupply);
    }

    function testDelayedRebalanceUsesCompletionDayAndMissedDaysAreNotFilled() public {
        VM.warp(300 * DAY + 1);
        assertEq(uint256(store.completeRebalance(_input(7, 100_000_000, 100e18))), 0);

        // A delayed completion lands four UTC days later. No synthetic observations are inserted.
        VM.warp(304 * DAY + 55_555);
        assertEq(uint256(store.completeRebalance(_input(8, 110_000_000, 100e18))), 0);

        (DailySnapshotStore.DailySnapshot[] memory snapshots,) = store.dailySnapshots(0, 32);
        assertEq(snapshots.length, 2);
        assertEq(snapshots[0].utcDay, 300);
        assertEq(snapshots[0].timestamp, 300 * DAY + 1);
        assertEq(snapshots[1].utcDay, 304);
        assertEq(snapshots[1].timestamp, 304 * DAY + 55_555);
    }

    function testDuplicateAndReorderedIdsAndDaysSkipWithoutConsumingOrdering() public {
        VM.warp(400 * DAY);
        assertEq(uint256(store.completeRebalance(_input(10, 100_000_000, 100e18))), 0);

        VM.warp(401 * DAY);
        assertEq(
            uint256(store.completeRebalance(_input(10, 100_000_000, 100e18))),
            uint256(DailySnapshotStore.WriteStatus.RebalanceNotIncreasing)
        );
        assertEq(
            uint256(store.completeRebalance(_input(9, 100_000_000, 100e18))),
            uint256(DailySnapshotStore.WriteStatus.RebalanceNotIncreasing)
        );

        // The failed attempts did not consume day 401, so its first valid increasing ID wins.
        assertEq(uint256(store.completeRebalance(_input(11, 101_000_000, 100e18))), 0);
        assertEq(
            uint256(store.completeRebalance(_input(12, 102_000_000, 100e18))),
            uint256(DailySnapshotStore.WriteStatus.DayNotIncreasing)
        );

        // Even a higher ID cannot backfill an older day on chain.
        VM.warp(399 * DAY);
        assertEq(
            uint256(store.completeRebalance(_input(13, 103_000_000, 100e18))),
            uint256(DailySnapshotStore.WriteStatus.DayNotIncreasing)
        );

        assertEq(store.acceptedSnapshotCount(), 2);
        (bool exists, uint64 rebalanceId,, uint32 utcDay) = store.latestAcceptedSnapshotMetadata();
        assertTrue(exists);
        assertEq(rebalanceId, 11);
        assertEq(utcDay, 401);
    }

    function testRingWrapsAndPaginationRemainsChronological() public {
        for (uint64 i = 1; i <= 35; ++i) {
            VM.warp((500 + i) * DAY);
            assertEq(uint256(store.completeRebalance(_input(i, uint128(i) * 1_000_000, 1e18))), 0);
        }

        assertEq(store.acceptedSnapshotCount(), 35);
        assertEq(store.retainedSnapshotCount(), 32);
        assertEq(store.oldestRetainedSequence(), 4);

        (bool evicted,) = store.snapshotBySequence(3);
        assertFalse(evicted);
        (bool retained, DailySnapshotStore.DailySnapshot memory oldest) =
            store.snapshotBySequence(4);
        assertTrue(retained);
        assertEq(oldest.rebalanceId, 4);

        (DailySnapshotStore.DailySnapshot[] memory first, uint64 cursor) =
            store.dailySnapshots(0, 10);
        assertEq(first.length, 10);
        assertEq(first[0].sequence, 4);
        assertEq(first[9].sequence, 13);
        assertEq(cursor, 14);

        (DailySnapshotStore.DailySnapshot[] memory second, uint64 finalCursor) =
            store.dailySnapshots(cursor, 32);
        assertEq(second.length, 22);
        assertEq(second[0].sequence, 14);
        assertEq(second[21].sequence, 35);
        assertEq(finalCursor, 0);

        // An evicted cursor is clamped to the oldest retained observation.
        (DailySnapshotStore.DailySnapshot[] memory clamped,) = store.dailySnapshots(1, 1);
        assertEq(clamped[0].sequence, 4);
    }

    function testDecimalFormattingMathFloorsAndInvalidMetricsDoNotMutateState() public {
        VM.warp(600 * DAY);
        assertEq(uint256(store.completeRebalance(_input(1, 1_234_567, 1e18))), 0);
        (, DailySnapshotStore.DailySnapshot memory oneShare) = store.snapshotBySequence(1);
        assertEq(oneShare.indexValue, 1_234_567);

        VM.warp(601 * DAY);
        assertEq(uint256(store.completeRebalance(_input(2, 1_000_001, 3e18))), 0);
        (, DailySnapshotStore.DailySnapshot memory rounded) = store.snapshotBySequence(2);
        assertEq(rounded.indexValue, 333_333);

        VM.warp(602 * DAY);
        DailySnapshotStore.SnapshotInput memory invalidExposure = _input(3, 1_000_000, 1e18);
        invalidExposure.grossExposure = 9;
        invalidExposure.netExposure = -10;
        assertEq(
            uint256(store.completeRebalance(invalidExposure)),
            uint256(DailySnapshotStore.WriteStatus.InvalidExposure)
        );

        DailySnapshotStore.SnapshotInput memory invalidBias = _input(4, 1_000_000, 1e18);
        invalidBias.aggregateBiasBps = 10_001;
        assertEq(
            uint256(store.completeRebalance(invalidBias)),
            uint256(DailySnapshotStore.WriteStatus.InvalidBias)
        );

        DailySnapshotStore.SnapshotInput memory overflowing = _input(5, type(uint128).max, 1);
        overflowing.grossExposure = type(uint128).max;
        assertEq(
            uint256(store.completeRebalance(overflowing)),
            uint256(DailySnapshotStore.WriteStatus.IndexValueOverflow)
        );

        // Rejections did not consume the ID or day, and inclusive bias bounds are valid.
        DailySnapshotStore.SnapshotInput memory boundary = _input(3, 2_000_000, 1e18);
        boundary.aggregateBiasBps = -10_000;
        assertEq(uint256(store.completeRebalance(boundary)), 0);
        assertEq(store.acceptedSnapshotCount(), 3);
    }

    function testInt128MinimumAbsoluteExposureIsHandledWithoutOverflow() public {
        VM.warp(650 * DAY);
        DailySnapshotStore.SnapshotInput memory input = _input(1, 1_000_000, 1e18);
        input.netExposure = type(int128).min;
        input.grossExposure = uint128(1) << 127;
        assertEq(uint256(store.completeRebalance(input)), 0);

        (, DailySnapshotStore.DailySnapshot memory snapshot) = store.snapshotBySequence(1);
        assertEq(snapshot.netExposure, type(int128).min);
        assertEq(snapshot.grossExposure, uint128(1) << 127);
    }

    function testSnapshotWritesAndReadsCannotAffectLiveAccounting() public {
        store.setLiveAccountingAssets(777_000_000);
        assertEq(store.totalAssets(), 777_000_000);

        VM.warp(700 * DAY);
        assertEq(uint256(store.completeRebalance(_input(1, 999_000_000, 100e18))), 0);
        assertEq(store.totalAssets(), 777_000_000);

        store.setLiveAccountingAssets(555_000_000);
        assertEq(store.totalAssets(), 555_000_000);
        (, DailySnapshotStore.DailySnapshot memory snapshot) = store.snapshotBySequence(1);
        assertEq(snapshot.equity, 999_000_000);
    }

    function _input(uint64 rebalanceId, uint128 equity, uint128 totalSupply)
        private
        pure
        returns (DailySnapshotStore.SnapshotInput memory input)
    {
        // Halving a uint128 is at most `type(int128).max`, so this narrowing is exact.
        // forge-lint: disable-next-line(unsafe-typecast)
        int128 netExposure = int128(int256(uint256(equity / 2)));
        input = DailySnapshotStore.SnapshotInput({
            rebalanceId: rebalanceId,
            equity: equity,
            grossExposure: equity,
            cumulativeFees: rebalanceId * 1_000,
            totalSupply: totalSupply,
            netExposure: netExposure,
            aggregateBiasBps: 250
        });
    }
}
