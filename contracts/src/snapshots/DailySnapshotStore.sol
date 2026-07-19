// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title DailySnapshotStore
/// @notice Optional, bounded observations written after verified rebalance completion.
/// @dev This module is deliberately separate from ERC-4626 accounting. It never reads or supplies
///      live asset values, and an integrating vault must never use these observations for pricing,
///      deposits, withdrawals, or solvency decisions. The vault calls `_afterRebalanceCompleted`
///      only after its trusted completion accounting has finished.
abstract contract DailySnapshotStore {
    uint8 public constant SNAPSHOT_RETENTION = 32;
    uint256 public constant SHARE_SCALE = 1e18;
    int32 public constant MAX_ABS_BIAS_BPS = 10_000;

    /// @notice Deterministic outcome of a post-completion recording attempt.
    /// @dev A skipped attempt never mutates the ring or its ordering metadata.
    enum WriteStatus {
        Accepted,
        TimestampOverflow,
        SequenceOverflow,
        RebalanceNotIncreasing,
        DayNotIncreasing,
        InvalidExposure,
        InvalidBias,
        IndexValueOverflow
    }

    /// @notice Values supplied by the trusted rebalance/accounting integration.
    /// @dev Asset-denominated fields use the ERC-4626 asset's raw decimals. `totalSupply` is in
    ///      18-decimal CAKE share units. `cumulativeFees` is an observation supplied by the
    ///      integrating fee module and is never consumed by live accounting here.
    struct SnapshotInput {
        uint64 rebalanceId;
        uint128 equity;
        uint128 grossExposure;
        uint128 cumulativeFees;
        uint128 totalSupply;
        int128 netExposure;
        int32 aggregateBiasBps;
    }

    /// @notice One accepted post-rebalance observation.
    /// @dev The declaration order intentionally occupies exactly four storage slots:
    ///      slot 0: equity, rebalanceId, timestamp, zeroSupply (one byte remains unused)
    ///      slot 1: grossExposure, netExposure
    ///      slot 2: cumulativeFees, totalSupply
    ///      slot 3: indexValue, aggregateBiasBps, utcDay, sequence
    struct DailySnapshot {
        uint128 equity;
        uint64 rebalanceId;
        uint48 timestamp;
        bool zeroSupply;
        uint128 grossExposure;
        int128 netExposure;
        uint128 cumulativeFees;
        uint128 totalSupply;
        uint128 indexValue;
        int32 aggregateBiasBps;
        uint32 utcDay;
        uint64 sequence;
    }

    /// @notice Complete accepted history is recoverable from this event even after ring overwrite.
    event DailySnapshotRecorded(
        uint64 indexed sequence,
        uint64 indexed rebalanceId,
        uint32 indexed utcDay,
        uint48 timestamp,
        uint128 indexValue,
        uint128 equity,
        uint128 totalSupply,
        uint128 grossExposure,
        int128 netExposure,
        uint128 cumulativeFees,
        int32 aggregateBiasBps,
        bool zeroSupply
    );

    /// @notice Records why a completion did not become the day's accepted observation.
    event DailySnapshotSkipped(
        uint64 indexed rebalanceId, uint256 timestamp, WriteStatus indexed status
    );

    DailySnapshot[SNAPSHOT_RETENTION] private _snapshotRing;

    // These fields share one storage slot. Only accepted writes advance them.
    uint64 private _acceptedSnapshotCount;
    uint64 private _lastAcceptedRebalanceId;
    uint48 private _lastAcceptedTimestamp;
    uint32 private _lastAcceptedUtcDay;
    bool private _hasAcceptedSnapshot;

    /// @notice Total number of observations accepted over the contract's lifetime.
    function acceptedSnapshotCount() public view returns (uint64) {
        return _acceptedSnapshotCount;
    }

    /// @notice Number of observations currently retained on chain.
    function retainedSnapshotCount() public view returns (uint8) {
        uint64 accepted = _acceptedSnapshotCount;
        // The branch proves `accepted < 32`, so narrowing cannot truncate.
        // forge-lint: disable-next-line(unsafe-typecast)
        return accepted < SNAPSHOT_RETENTION ? uint8(accepted) : SNAPSHOT_RETENTION;
    }

    /// @notice Oldest absolute sequence still available in the ring, or zero when empty.
    function oldestRetainedSequence() public view returns (uint64) {
        uint64 accepted = _acceptedSnapshotCount;
        if (accepted == 0) return 0;
        return accepted > SNAPSHOT_RETENTION ? accepted - SNAPSHOT_RETENTION + 1 : 1;
    }

    /// @notice Metadata for the newest accepted completion.
    function latestAcceptedSnapshotMetadata()
        external
        view
        returns (bool exists, uint64 rebalanceId, uint48 timestamp, uint32 utcDay)
    {
        return (
            _hasAcceptedSnapshot,
            _lastAcceptedRebalanceId,
            _lastAcceptedTimestamp,
            _lastAcceptedUtcDay
        );
    }

    /// @notice Reads an observation by its lifetime sequence if it is still retained.
    function snapshotBySequence(uint64 sequence)
        public
        view
        returns (bool exists, DailySnapshot memory snapshot)
    {
        uint64 accepted = _acceptedSnapshotCount;
        uint64 oldest = oldestRetainedSequence();
        if (sequence == 0 || sequence < oldest || sequence > accepted) return (false, snapshot);

        snapshot = _snapshotRing[_ringIndex(sequence)];
        // The sequence check protects readers from ever observing a stale overwritten slot.
        exists = snapshot.sequence == sequence;
    }

    /// @notice Returns retained observations in oldest-to-newest order.
    /// @param cursor Absolute sequence to start from. Zero starts at the oldest retained sequence.
    /// @param limit Maximum requested records. Values above 32 are capped to the retention bound.
    /// @return snapshots Chronologically ordered retained records.
    /// @return nextCursor Next retained absolute sequence, or zero when this page reaches newest.
    /// @dev If `cursor` has already been evicted, it is deterministically advanced to the oldest
    ///      retained sequence. Events, rather than this bounded view, are authoritative for
    ///      unbounded backfill.
    function dailySnapshots(uint64 cursor, uint8 limit)
        external
        view
        returns (DailySnapshot[] memory snapshots, uint64 nextCursor)
    {
        uint64 accepted = _acceptedSnapshotCount;
        uint64 oldest = oldestRetainedSequence();
        if (accepted == 0 || limit == 0) return (new DailySnapshot[](0), 0);

        uint64 start = cursor == 0 || cursor < oldest ? oldest : cursor;
        if (start > accepted) return (new DailySnapshot[](0), 0);

        uint256 requested = limit > SNAPSHOT_RETENTION ? SNAPSHOT_RETENTION : limit;
        uint256 available = uint256(accepted - start) + 1;
        uint256 length = requested < available ? requested : available;
        snapshots = new DailySnapshot[](length);

        for (uint256 i; i < length; ++i) {
            // `length <= SNAPSHOT_RETENTION`, so `i` always fits uint64. `available` also proves
            // `start + i <= accepted`, preventing addition overflow.
            // forge-lint: disable-next-line(unsafe-typecast)
            uint64 sequence = start + uint64(i);
            snapshots[i] = _snapshotRing[_ringIndex(sequence)];
        }

        if (length < available) {
            // `length < available` proves `start + length <= accepted <= type(uint64).max`.
            // forge-lint: disable-next-line(unsafe-typecast)
            nextCursor = start + uint64(length);
        }
    }

    /// @notice Internal post-completion hook for the integrating rebalance state machine.
    /// @dev The timestamp and UTC day always come from the block that executes this hook. The first
    ///      valid accepted completion in a UTC day wins. Later completions in that day, missed days,
    ///      and reordered IDs are handled without reverting so optional analytics cannot block the
    ///      trusted rebalance finalization path.
    function _afterRebalanceCompleted(SnapshotInput memory input)
        internal
        returns (WriteStatus status)
    {
        uint256 currentTimestamp = block.timestamp;
        if (currentTimestamp > type(uint48).max) {
            return _skip(input.rebalanceId, currentTimestamp, WriteStatus.TimestampOverflow);
        }

        uint64 accepted = _acceptedSnapshotCount;
        if (accepted == type(uint64).max) {
            return _skip(input.rebalanceId, currentTimestamp, WriteStatus.SequenceOverflow);
        }

        // The preceding bound proves the timestamp fits uint48. A uint48 timestamp divided by one
        // day is at most 3,257,812,230, which also fits uint32.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint48 timestamp = uint48(currentTimestamp);
        // forge-lint: disable-next-line(unsafe-typecast)
        uint32 utcDay = uint32(currentTimestamp / 1 days);
        if (_hasAcceptedSnapshot && input.rebalanceId <= _lastAcceptedRebalanceId) {
            return _skip(input.rebalanceId, currentTimestamp, WriteStatus.RebalanceNotIncreasing);
        }
        if (_hasAcceptedSnapshot && utcDay <= _lastAcceptedUtcDay) {
            return _skip(input.rebalanceId, currentTimestamp, WriteStatus.DayNotIncreasing);
        }

        uint128 absoluteNetExposure = _absolute(input.netExposure);
        if (input.grossExposure < absoluteNetExposure) {
            return _skip(input.rebalanceId, currentTimestamp, WriteStatus.InvalidExposure);
        }
        if (input.aggregateBiasBps < -MAX_ABS_BIAS_BPS || input.aggregateBiasBps > MAX_ABS_BIAS_BPS)
        {
            return _skip(input.rebalanceId, currentTimestamp, WriteStatus.InvalidBias);
        }

        bool zeroSupply = input.totalSupply == 0;
        uint256 computedIndexValue =
            zeroSupply ? 0 : uint256(input.equity) * SHARE_SCALE / uint256(input.totalSupply);
        if (computedIndexValue > type(uint128).max) {
            return _skip(input.rebalanceId, currentTimestamp, WriteStatus.IndexValueOverflow);
        }

        uint64 sequence = accepted + 1;
        DailySnapshot memory snapshot = DailySnapshot({
            equity: input.equity,
            rebalanceId: input.rebalanceId,
            timestamp: timestamp,
            zeroSupply: zeroSupply,
            grossExposure: input.grossExposure,
            netExposure: input.netExposure,
            cumulativeFees: input.cumulativeFees,
            totalSupply: input.totalSupply,
            // `computedIndexValue` was explicitly bounded above.
            // forge-lint: disable-next-line(unsafe-typecast)
            indexValue: uint128(computedIndexValue),
            aggregateBiasBps: input.aggregateBiasBps,
            utcDay: utcDay,
            sequence: sequence
        });

        _snapshotRing[_ringIndex(sequence)] = snapshot;
        _acceptedSnapshotCount = sequence;
        _lastAcceptedRebalanceId = input.rebalanceId;
        _lastAcceptedTimestamp = timestamp;
        _lastAcceptedUtcDay = utcDay;
        _hasAcceptedSnapshot = true;

        emit DailySnapshotRecorded(
            sequence,
            snapshot.rebalanceId,
            snapshot.utcDay,
            snapshot.timestamp,
            snapshot.indexValue,
            snapshot.equity,
            snapshot.totalSupply,
            snapshot.grossExposure,
            snapshot.netExposure,
            snapshot.cumulativeFees,
            snapshot.aggregateBiasBps,
            snapshot.zeroSupply
        );
        return WriteStatus.Accepted;
    }

    function _skip(uint64 rebalanceId, uint256 timestamp, WriteStatus status)
        private
        returns (WriteStatus)
    {
        emit DailySnapshotSkipped(rebalanceId, timestamp, status);
        return status;
    }

    function _ringIndex(uint64 sequence) private pure returns (uint256) {
        return (uint256(sequence) - 1) % SNAPSHOT_RETENTION;
    }

    function _absolute(int128 value) private pure returns (uint128) {
        int256 widened = int256(value);
        return uint128(uint256(widened < 0 ? -widened : widened));
    }
}
