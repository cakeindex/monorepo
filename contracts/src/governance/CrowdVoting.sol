// SPDX-License-Identifier: MIT
pragma solidity ^0.8.19;

import { ICheckpointedShares } from "../interfaces/ICheckpointedShares.sol";
import { ICrowdVoting } from "../interfaces/ICrowdVoting.sol";

/// @title CrowdVoting
/// @notice Collects epoch-scoped, stake-weighted layer signals and optional per-asset refinements.
/// @dev Each epoch freezes one completed ownership checkpoint. Consequently, minting, burning, or transferring shares
///      after that checkpoint cannot change power or let the same shares vote from both sides of a transfer. A voter
/// may use the same checkpoint power once in every independent layer/asset ballot, but never more than once in one
///      ballot. Epoch configuration and asset eligibility are immutable after creation.
contract CrowdVoting is ICrowdVoting {
    uint8 public constant LAYER_COUNT = 5;
    uint16 public constant BPS = 10_000;
    int16 public constant MAX_BIAS_BPS = 10_000;
    uint256 public constant MAX_SNAPSHOT_SUPPLY = uint256(type(int256).max) / uint256(uint16(BPS));

    ICheckpointedShares public immutable SHARE_TOKEN;

    address public owner;
    address public pendingOwner;

    struct EpochData {
        uint48 checkpoint;
        uint48 voteStart;
        uint48 voteEnd;
        uint48 signalExpiry;
        uint16 layerQuorumBps;
        uint16 assetQuorumBps;
        uint16 baseWeightBps;
        uint16 crowdWeightBps;
        uint256 totalPower;
        bool configured;
    }

    struct VoteRecord {
        int16 biasBps;
        bool active;
    }

    struct Totals {
        uint256 participatingPower;
        uint256 voterCount;
        int256 weightedBias;
    }

    struct AssetEpochData {
        uint8 layer;
        bool configured;
        bool active;
    }

    struct CachedPower {
        uint256 power;
        bool initialized;
    }

    mapping(uint64 epochId => EpochData) private _epochs;
    mapping(uint64 epochId => mapping(bytes32 assetId => AssetEpochData)) private _assets;
    mapping(uint64 epochId => mapping(address voter => CachedPower)) private _cachedPower;

    mapping(uint64 epochId => mapping(uint8 layer => Totals)) private _layerTotals;
    mapping(uint64 epochId => mapping(uint8 layer => mapping(address voter => VoteRecord))) private _layerVotes;

    mapping(uint64 epochId => mapping(bytes32 assetId => Totals)) private _assetTotals;
    mapping(uint64 epochId => mapping(bytes32 assetId => mapping(address voter => VoteRecord))) private _assetVotes;

    error Unauthorized(address caller);
    error ZeroAddress();
    error NotPendingOwner(address caller);
    error EpochAlreadyConfigured(uint64 epochId);
    error EpochNotConfigured(uint64 epochId);
    error InvalidCheckpoint(uint48 checkpoint, uint48 currentClock);
    error InvalidVotingWindow(uint48 voteStart, uint48 voteEnd, uint48 signalExpiry, uint48 currentTimestamp);
    error InvalidBasisPoints(uint256 value);
    error InvalidBias(int256 biasBps);
    error InvalidLayer(uint8 layer);
    error SnapshotSupplyTooLarge(uint256 totalPower);
    error DuplicateAsset(uint64 epochId, bytes32 assetId);
    error AssetNotConfigured(uint64 epochId, bytes32 assetId);
    error InactiveAsset(uint64 epochId, bytes32 assetId);
    error VotingNotStarted(uint64 epochId, uint48 voteStart);
    error VotingClosed(uint64 epochId, uint48 voteEnd);
    error ZeroVotingPower(uint64 epochId, address voter);
    error InvalidVotingPower(uint64 epochId, address voter, uint256 voterPower, uint256 totalPower);
    error ParticipationExceedsSupply(uint64 epochId, uint256 participation, uint256 totalPower);
    error NoActiveLayerVote(uint64 epochId, uint8 layer, address voter);
    error NoActiveAssetVote(uint64 epochId, bytes32 assetId, address voter);

    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    modifier onlyOwner() {
        _checkOwner();
        _;
    }

    constructor(address initialOwner, ICheckpointedShares shares_) {
        if (initialOwner == address(0) || address(shares_) == address(0)) revert ZeroAddress();

        owner = initialOwner;
        SHARE_TOKEN = shares_;

        emit OwnershipTransferred(address(0), initialOwner);
    }

    /// @notice Begins a two-step ownership transfer. Epoch configuration is the only owner-gated voting operation.
    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert NotPendingOwner(msg.sender);

        address previousOwner = owner;
        owner = msg.sender;
        pendingOwner = address(0);

        emit OwnershipTransferred(previousOwner, msg.sender);
    }

    /// @inheritdoc ICrowdVoting
    function configureEpoch(
        uint64 epochId,
        uint48 checkpoint,
        uint48 voteStart,
        uint48 voteEnd,
        uint48 signalExpiry,
        uint16 layerQuorumBps,
        uint16 assetQuorumBps,
        uint16 crowdWeightBps,
        AssetConfigInput[] calldata assets
    ) external override onlyOwner {
        EpochData storage epoch = _epochs[epochId];
        if (epoch.configured) revert EpochAlreadyConfigured(epochId);

        uint48 currentTimestamp = uint48(block.timestamp);
        if (voteStart < currentTimestamp || voteStart >= voteEnd || voteEnd >= signalExpiry) {
            revert InvalidVotingWindow(voteStart, voteEnd, signalExpiry, currentTimestamp);
        }
        _checkBps(layerQuorumBps);
        _checkBps(assetQuorumBps);
        _checkBps(crowdWeightBps);

        uint48 currentClock = SHARE_TOKEN.clock();
        if (checkpoint >= currentClock) revert InvalidCheckpoint(checkpoint, currentClock);

        uint256 totalPower = SHARE_TOKEN.getPastTotalSupply(checkpoint);
        if (totalPower > MAX_SNAPSHOT_SUPPLY) revert SnapshotSupplyTooLarge(totalPower);

        epoch.checkpoint = checkpoint;
        epoch.voteStart = voteStart;
        epoch.voteEnd = voteEnd;
        epoch.signalExpiry = signalExpiry;
        epoch.layerQuorumBps = layerQuorumBps;
        epoch.assetQuorumBps = assetQuorumBps;
        epoch.baseWeightBps = BPS - crowdWeightBps;
        epoch.crowdWeightBps = crowdWeightBps;
        epoch.totalPower = totalPower;
        epoch.configured = true;

        _emitEpochConfigured(epochId, epoch);

        _configureAssets(epochId, assets);
    }

    /// @inheritdoc ICrowdVoting
    function castLayerVote(uint64 epochId, uint8 layer, int16 biasBps) external override {
        EpochData storage epoch = _requireOpenEpoch(epochId);
        _checkLayer(layer);
        _checkBias(biasBps);

        uint256 power = _loadVotingPower(epochId, epoch, msg.sender);
        VoteRecord storage vote = _layerVotes[epochId][layer][msg.sender];
        Totals storage totals = _layerTotals[epochId][layer];
        (bool oldActive, int16 oldBiasBps) = _castVote(epochId, epoch.totalPower, vote, totals, power, biasBps);

        emit LayerVoteUpdated(
            epochId,
            msg.sender,
            layer,
            oldActive,
            oldBiasBps,
            true,
            biasBps,
            power,
            totals.participatingPower,
            totals.voterCount,
            totals.weightedBias
        );
    }

    /// @inheritdoc ICrowdVoting
    function abstainLayer(uint64 epochId, uint8 layer) external override {
        _requireOpenEpoch(epochId);
        _checkLayer(layer);

        VoteRecord storage vote = _layerVotes[epochId][layer][msg.sender];
        if (!vote.active) revert NoActiveLayerVote(epochId, layer, msg.sender);

        Totals storage totals = _layerTotals[epochId][layer];
        uint256 power = _cachedPower[epochId][msg.sender].power;
        int16 oldBiasBps = _removeVote(vote, totals, power);

        emit LayerVoteUpdated(
            epochId,
            msg.sender,
            layer,
            true,
            oldBiasBps,
            false,
            0,
            power,
            totals.participatingPower,
            totals.voterCount,
            totals.weightedBias
        );
    }

    /// @inheritdoc ICrowdVoting
    function castAssetVote(uint64 epochId, bytes32 assetId, int16 biasBps) external override {
        EpochData storage epoch = _requireOpenEpoch(epochId);
        _requireActiveAsset(epochId, assetId);
        _checkBias(biasBps);

        uint256 power = _loadVotingPower(epochId, epoch, msg.sender);
        VoteRecord storage vote = _assetVotes[epochId][assetId][msg.sender];
        Totals storage totals = _assetTotals[epochId][assetId];
        (bool oldActive, int16 oldBiasBps) = _castVote(epochId, epoch.totalPower, vote, totals, power, biasBps);

        emit AssetVoteUpdated(
            epochId,
            msg.sender,
            assetId,
            oldActive,
            oldBiasBps,
            true,
            biasBps,
            power,
            totals.participatingPower,
            totals.voterCount,
            totals.weightedBias
        );
    }

    /// @inheritdoc ICrowdVoting
    function abstainAsset(uint64 epochId, bytes32 assetId) external override {
        _requireOpenEpoch(epochId);
        _requireActiveAsset(epochId, assetId);

        VoteRecord storage vote = _assetVotes[epochId][assetId][msg.sender];
        if (!vote.active) revert NoActiveAssetVote(epochId, assetId, msg.sender);

        Totals storage totals = _assetTotals[epochId][assetId];
        uint256 power = _cachedPower[epochId][msg.sender].power;
        int16 oldBiasBps = _removeVote(vote, totals, power);

        emit AssetVoteUpdated(
            epochId,
            msg.sender,
            assetId,
            true,
            oldBiasBps,
            false,
            0,
            power,
            totals.participatingPower,
            totals.voterCount,
            totals.weightedBias
        );
    }

    /// @inheritdoc ICrowdVoting
    function getEpoch(uint64 epochId) external view override returns (EpochView memory result) {
        EpochData storage epoch = _epochs[epochId];
        result = EpochView({
            configured: epoch.configured,
            checkpoint: epoch.checkpoint,
            voteStart: epoch.voteStart,
            voteEnd: epoch.voteEnd,
            signalExpiry: epoch.signalExpiry,
            layerQuorumBps: epoch.layerQuorumBps,
            assetQuorumBps: epoch.assetQuorumBps,
            baseWeightBps: epoch.baseWeightBps,
            crowdWeightBps: epoch.crowdWeightBps,
            totalPower: epoch.totalPower,
            phase: _epochPhase(epoch)
        });
    }

    /// @inheritdoc ICrowdVoting
    function epochPhase(uint64 epochId) external view override returns (EpochPhase) {
        return _epochPhase(_epochs[epochId]);
    }

    /// @inheritdoc ICrowdVoting
    function getAssetConfig(uint64 epochId, bytes32 assetId)
        external
        view
        override
        returns (bool configured, bool active, uint8 layer)
    {
        AssetEpochData storage asset = _assets[epochId][assetId];
        return (asset.configured, asset.active, asset.layer);
    }

    /// @inheritdoc ICrowdVoting
    function votingPowerAt(uint64 epochId, address voter) external view override returns (uint256 power) {
        EpochData storage epoch = _requireEpoch(epochId);
        return _votingPowerAt(epochId, epoch, voter);
    }

    /// @inheritdoc ICrowdVoting
    function getLayerVote(uint64 epochId, uint8 layer, address voter) external view override returns (VoteView memory) {
        EpochData storage epoch = _requireEpoch(epochId);
        _checkLayer(layer);
        VoteRecord storage vote = _layerVotes[epochId][layer][voter];
        return VoteView({ active: vote.active, biasBps: vote.biasBps, power: _votingPowerAt(epochId, epoch, voter) });
    }

    /// @inheritdoc ICrowdVoting
    function getAssetVote(uint64 epochId, bytes32 assetId, address voter)
        external
        view
        override
        returns (VoteView memory)
    {
        EpochData storage epoch = _requireEpoch(epochId);
        _requireConfiguredAsset(epochId, assetId);
        VoteRecord storage vote = _assetVotes[epochId][assetId][voter];
        return VoteView({ active: vote.active, biasBps: vote.biasBps, power: _votingPowerAt(epochId, epoch, voter) });
    }

    /// @inheritdoc ICrowdVoting
    function getLayerAggregate(uint64 epochId, uint8 layer) public view override returns (AggregateView memory) {
        EpochData storage epoch = _requireEpoch(epochId);
        _checkLayer(layer);
        return _aggregate(epoch, _layerTotals[epochId][layer], epoch.layerQuorumBps);
    }

    /// @inheritdoc ICrowdVoting
    function getAssetAggregate(uint64 epochId, bytes32 assetId) public view override returns (AggregateView memory) {
        EpochData storage epoch = _requireEpoch(epochId);
        _requireConfiguredAsset(epochId, assetId);
        return _aggregate(epoch, _assetTotals[epochId][assetId], epoch.assetQuorumBps);
    }

    /// @inheritdoc ICrowdVoting
    function getLayerPlannerSignal(uint64 epochId, uint8 layer, int16 baseBiasBps)
        external
        view
        override
        returns (LayerPlannerSignal memory result)
    {
        EpochData storage epoch = _requireEpoch(epochId);
        _checkLayer(layer);
        _checkBias(baseBiasBps);

        AggregateView memory aggregate = _aggregate(epoch, _layerTotals[epochId][layer], epoch.layerQuorumBps);
        result.signalWindowOpen = _epochPhase(epoch) == EpochPhase.Ready;
        result.blendedBiasBps = baseBiasBps;
        if (!result.signalWindowOpen) return result;

        result.quorumMet = aggregate.quorumMet;
        result.crowdBiasBps = aggregate.qualifiedBiasBps;
        if (aggregate.quorumMet) {
            result.crowdContributionBps = _scaleCrowd(aggregate.qualifiedBiasBps, epoch.crowdWeightBps);
            result.blendedBiasBps = _blend(baseBiasBps, aggregate.qualifiedBiasBps, epoch);
        }
    }

    /// @inheritdoc ICrowdVoting
    function getAssetPlannerSignal(uint64 epochId, bytes32 assetId, int16 baseBiasBps)
        external
        view
        override
        returns (AssetPlannerSignal memory result)
    {
        EpochData storage epoch = _requireEpoch(epochId);
        _checkBias(baseBiasBps);

        AssetEpochData storage asset = _assets[epochId][assetId];
        result.configured = asset.configured;
        result.active = asset.active;
        result.layer = asset.layer;

        // Returning a zero, unusable signal for an inactive or unknown market prevents accidental layer inheritance.
        if (!asset.configured || !asset.active) return result;

        result.signalWindowOpen = _epochPhase(epoch) == EpochPhase.Ready;
        result.blendedBiasBps = baseBiasBps;
        if (!result.signalWindowOpen) return result;

        AggregateView memory layerAggregate =
            _aggregate(epoch, _layerTotals[epochId][asset.layer], epoch.layerQuorumBps);
        AggregateView memory assetAggregate = _aggregate(epoch, _assetTotals[epochId][assetId], epoch.assetQuorumBps);

        result.layerQuorumMet = layerAggregate.quorumMet;
        result.assetQuorumMet = assetAggregate.quorumMet;
        result.hasQualifiedCrowd = layerAggregate.quorumMet || assetAggregate.quorumMet;
        result.layerBiasBps = layerAggregate.qualifiedBiasBps;
        result.refinementBiasBps = assetAggregate.qualifiedBiasBps;
        result.combinedCrowdBiasBps =
            _clampBias(int256(layerAggregate.qualifiedBiasBps) + int256(assetAggregate.qualifiedBiasBps));
        if (result.hasQualifiedCrowd) {
            result.crowdContributionBps = _scaleCrowd(result.combinedCrowdBiasBps, epoch.crowdWeightBps);
            result.blendedBiasBps = _blend(baseBiasBps, result.combinedCrowdBiasBps, epoch);
        }
    }

    function _requireEpoch(uint64 epochId) internal view returns (EpochData storage epoch) {
        epoch = _epochs[epochId];
        if (!epoch.configured) revert EpochNotConfigured(epochId);
    }

    function _checkOwner() internal view {
        if (msg.sender != owner) revert Unauthorized(msg.sender);
    }

    function _emitEpochConfigured(uint64 epochId, EpochData storage epoch) internal {
        emit EpochConfigured(
            epochId,
            epoch.checkpoint,
            epoch.voteStart,
            epoch.voteEnd,
            epoch.signalExpiry,
            epoch.totalPower,
            epoch.layerQuorumBps,
            epoch.assetQuorumBps,
            epoch.baseWeightBps,
            epoch.crowdWeightBps
        );
    }

    function _configureAssets(uint64 epochId, AssetConfigInput[] calldata assets) internal {
        uint256 assetCount = assets.length;
        for (uint256 i; i < assetCount; ++i) {
            AssetConfigInput calldata input = assets[i];
            _checkLayer(input.layer);

            AssetEpochData storage asset = _assets[epochId][input.assetId];
            if (asset.configured) revert DuplicateAsset(epochId, input.assetId);

            asset.layer = input.layer;
            asset.configured = true;
            asset.active = input.active;

            emit EpochAssetConfigured(epochId, input.assetId, input.layer, input.active);
        }
    }

    function _requireOpenEpoch(uint64 epochId) internal view returns (EpochData storage epoch) {
        epoch = _requireEpoch(epochId);
        if (block.timestamp < epoch.voteStart) revert VotingNotStarted(epochId, epoch.voteStart);
        if (block.timestamp >= epoch.voteEnd) revert VotingClosed(epochId, epoch.voteEnd);
    }

    function _requireConfiguredAsset(uint64 epochId, bytes32 assetId)
        internal
        view
        returns (AssetEpochData storage asset)
    {
        asset = _assets[epochId][assetId];
        if (!asset.configured) revert AssetNotConfigured(epochId, assetId);
    }

    function _requireActiveAsset(uint64 epochId, bytes32 assetId) internal view returns (AssetEpochData storage asset) {
        asset = _requireConfiguredAsset(epochId, assetId);
        if (!asset.active) revert InactiveAsset(epochId, assetId);
    }

    function _loadVotingPower(uint64 epochId, EpochData storage epoch, address voter) internal returns (uint256 power) {
        CachedPower storage cached = _cachedPower[epochId][voter];
        if (cached.initialized) return cached.power;

        power = SHARE_TOKEN.getPastBalance(voter, epoch.checkpoint);
        if (power == 0) revert ZeroVotingPower(epochId, voter);
        if (power > epoch.totalPower) revert InvalidVotingPower(epochId, voter, power, epoch.totalPower);

        cached.power = power;
        cached.initialized = true;
    }

    function _votingPowerAt(uint64 epochId, EpochData storage epoch, address voter)
        internal
        view
        returns (uint256 power)
    {
        CachedPower storage cached = _cachedPower[epochId][voter];
        if (cached.initialized) return cached.power;

        power = SHARE_TOKEN.getPastBalance(voter, epoch.checkpoint);
        if (power > epoch.totalPower) revert InvalidVotingPower(epochId, voter, power, epoch.totalPower);
    }

    function _castVote(
        uint64 epochId,
        uint256 totalPower,
        VoteRecord storage vote,
        Totals storage totals,
        uint256 power,
        int16 biasBps
    ) internal returns (bool oldActive, int16 oldBiasBps) {
        oldActive = vote.active;
        oldBiasBps = vote.biasBps;

        if (oldActive) {
            totals.weightedBias = totals.weightedBias - _weighted(power, oldBiasBps) + _weighted(power, biasBps);
        } else {
            uint256 newParticipation = totals.participatingPower + power;
            if (newParticipation > totalPower) {
                revert ParticipationExceedsSupply(epochId, newParticipation, totalPower);
            }
            totals.participatingPower = newParticipation;
            ++totals.voterCount;
            totals.weightedBias += _weighted(power, biasBps);
            vote.active = true;
        }

        vote.biasBps = biasBps;
    }

    function _removeVote(VoteRecord storage vote, Totals storage totals, uint256 power)
        internal
        returns (int16 oldBiasBps)
    {
        oldBiasBps = vote.biasBps;
        totals.participatingPower -= power;
        --totals.voterCount;
        totals.weightedBias -= _weighted(power, oldBiasBps);
        delete vote.biasBps;
        vote.active = false;
    }

    function _aggregate(EpochData storage epoch, Totals storage totals, uint16 quorumBps)
        internal
        view
        returns (AggregateView memory result)
    {
        result.totalPower = epoch.totalPower;
        result.participatingPower = totals.participatingPower;
        result.voterCount = totals.voterCount;
        result.weightedBias = totals.weightedBias;

        if (epoch.totalPower != 0) {
            result.participationBps = uint16((totals.participatingPower * uint256(uint16(BPS))) / epoch.totalPower);
        }
        if (totals.participatingPower == 0 || epoch.totalPower == 0) return result;

        result.rawBiasBps = int16(totals.weightedBias / int256(totals.participatingPower));
        result.quorumMet = totals.participatingPower * uint256(uint16(BPS)) >= epoch.totalPower * quorumBps;
        if (result.quorumMet) result.qualifiedBiasBps = result.rawBiasBps;
    }

    function _epochPhase(EpochData storage epoch) internal view returns (EpochPhase) {
        if (!epoch.configured) return EpochPhase.Unconfigured;
        if (block.timestamp < epoch.voteStart) return EpochPhase.Pending;
        if (block.timestamp < epoch.voteEnd) return EpochPhase.Voting;
        if (block.timestamp < epoch.signalExpiry) return EpochPhase.Ready;
        return EpochPhase.Expired;
    }

    function _blend(int16 baseBiasBps, int16 crowdBiasBps, EpochData storage epoch) internal view returns (int16) {
        int256 weighted = int256(baseBiasBps) * int256(uint256(epoch.baseWeightBps)) + int256(crowdBiasBps)
            * int256(uint256(epoch.crowdWeightBps));
        // Both inputs are bounded and the weights sum to BPS, so the quotient remains within int16.
        // forge-lint: disable-next-line(unsafe-typecast)
        return int16(weighted / int256(uint256(uint16(BPS))));
    }

    function _scaleCrowd(int16 crowdBiasBps, uint16 crowdWeightBps) internal pure returns (int16) {
        // A bounded bias multiplied by a weight no greater than BPS cannot leave the bias bounds after division.
        // forge-lint: disable-next-line(unsafe-typecast)
        return int16((int256(crowdBiasBps) * int256(uint256(crowdWeightBps))) / int256(uint256(uint16(BPS))));
    }

    function _weighted(uint256 power, int16 biasBps) internal pure returns (int256) {
        // Voting power is checked against MAX_SNAPSHOT_SUPPLY before this helper is reached.
        // forge-lint: disable-next-line(unsafe-typecast)
        return int256(power) * int256(biasBps);
    }

    function _clampBias(int256 biasBps) internal pure returns (int16) {
        if (biasBps > int256(MAX_BIAS_BPS)) return MAX_BIAS_BPS;
        if (biasBps < -int256(MAX_BIAS_BPS)) return -MAX_BIAS_BPS;
        // The two branches above prove the remaining value is within +/-10,000.
        // forge-lint: disable-next-line(unsafe-typecast)
        return int16(biasBps);
    }

    function _checkLayer(uint8 layer) internal pure {
        if (layer >= LAYER_COUNT) revert InvalidLayer(layer);
    }

    function _checkBps(uint256 value) internal pure {
        if (value > BPS) revert InvalidBasisPoints(value);
    }

    function _checkBias(int16 biasBps) internal pure {
        if (biasBps > MAX_BIAS_BPS || biasBps < -MAX_BIAS_BPS) revert InvalidBias(biasBps);
    }
}
