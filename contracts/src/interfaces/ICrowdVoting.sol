// SPDX-License-Identifier: MIT
pragma solidity ^0.8.19;

/// @title ICrowdVoting
/// @notice Epoch-scoped, checkpointed signals consumed by the rebalance planner.
interface ICrowdVoting {
    /// @dev The planner may use crowd signals only during `Ready`. Historical aggregates remain readable forever.
    enum EpochPhase {
        Unconfigured,
        Pending,
        Voting,
        Ready,
        Expired
    }

    /// @dev Asset identifiers are opaque registry keys so this module does not assume an EVM token address or a
    ///      HyperCore market-number representation. Layer and active status are frozen for the epoch.
    struct AssetConfigInput {
        bytes32 assetId;
        uint8 layer;
        bool active;
    }

    struct EpochView {
        bool configured;
        uint48 checkpoint;
        uint48 voteStart;
        uint48 voteEnd;
        uint48 signalExpiry;
        uint16 layerQuorumBps;
        uint16 assetQuorumBps;
        uint16 baseWeightBps;
        uint16 crowdWeightBps;
        uint256 totalPower;
        EpochPhase phase;
    }

    struct VoteView {
        bool active;
        int16 biasBps;
        uint256 power;
    }

    struct AggregateView {
        uint256 totalPower;
        uint256 participatingPower;
        uint256 voterCount;
        uint16 participationBps;
        int256 weightedBias;
        int16 rawBiasBps;
        int16 qualifiedBiasBps;
        bool quorumMet;
    }

    /// @dev Outside the ready window all crowd/quorum fields fail closed to zero/false and `blendedBiasBps` is the
    ///      unmodified base. A quorum-qualified neutral crowd vote (zero bias) is intentional and pulls the blend
    ///      toward neutral.
    struct LayerPlannerSignal {
        bool signalWindowOpen;
        bool quorumMet;
        int16 crowdBiasBps;
        int16 crowdContributionBps;
        int16 blendedBiasBps;
    }

    /// @dev Composition is deterministic: qualified asset bias refines qualified layer bias additively, the sum is
    ///      clamped to +/-10,000 bps, and the epoch's crowd weight is applied exactly once. If asset quorum is absent,
    ///      an active asset inherits its qualified layer signal. Inactive assets never inherit a layer signal. Outside
    ///      the ready window all crowd/quorum fields fail closed to zero/false.
    struct AssetPlannerSignal {
        bool configured;
        bool active;
        bool signalWindowOpen;
        bool hasQualifiedCrowd;
        uint8 layer;
        bool layerQuorumMet;
        bool assetQuorumMet;
        int16 layerBiasBps;
        int16 refinementBiasBps;
        int16 combinedCrowdBiasBps;
        int16 crowdContributionBps;
        int16 blendedBiasBps;
    }

    event EpochConfigured(
        uint64 indexed epochId,
        uint48 checkpoint,
        uint48 voteStart,
        uint48 voteEnd,
        uint48 signalExpiry,
        uint256 totalPower,
        uint16 layerQuorumBps,
        uint16 assetQuorumBps,
        uint16 baseWeightBps,
        uint16 crowdWeightBps
    );

    event EpochAssetConfigured(uint64 indexed epochId, bytes32 indexed assetId, uint8 indexed layer, bool active);

    /// @dev Post-update totals make event-only aggregate reconstruction possible. `newActive == true` with a zero
    ///      bias is an explicit neutral vote; `newActive == false` is abstention/removal.
    event LayerVoteUpdated(
        uint64 indexed epochId,
        address indexed voter,
        uint8 indexed layer,
        bool oldActive,
        int16 oldBiasBps,
        bool newActive,
        int16 newBiasBps,
        uint256 voterPower,
        uint256 participatingPower,
        uint256 voterCount,
        int256 weightedBias
    );

    /// @dev Post-update totals make event-only aggregate reconstruction possible. `newActive == true` with a zero
    ///      bias is an explicit neutral vote; `newActive == false` is abstention/removal.
    event AssetVoteUpdated(
        uint64 indexed epochId,
        address indexed voter,
        bytes32 indexed assetId,
        bool oldActive,
        int16 oldBiasBps,
        bool newActive,
        int16 newBiasBps,
        uint256 voterPower,
        uint256 participatingPower,
        uint256 voterCount,
        int256 weightedBias
    );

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
    ) external;

    function castLayerVote(uint64 epochId, uint8 layer, int16 biasBps) external;

    function abstainLayer(uint64 epochId, uint8 layer) external;

    function castAssetVote(uint64 epochId, bytes32 assetId, int16 biasBps) external;

    function abstainAsset(uint64 epochId, bytes32 assetId) external;

    function getEpoch(uint64 epochId) external view returns (EpochView memory);

    function epochPhase(uint64 epochId) external view returns (EpochPhase);

    function getAssetConfig(uint64 epochId, bytes32 assetId)
        external
        view
        returns (bool configured, bool active, uint8 layer);

    function votingPowerAt(uint64 epochId, address voter) external view returns (uint256);

    function getLayerVote(uint64 epochId, uint8 layer, address voter) external view returns (VoteView memory);

    function getAssetVote(uint64 epochId, bytes32 assetId, address voter) external view returns (VoteView memory);

    function getLayerAggregate(uint64 epochId, uint8 layer) external view returns (AggregateView memory);

    function getAssetAggregate(uint64 epochId, bytes32 assetId) external view returns (AggregateView memory);

    function getLayerPlannerSignal(uint64 epochId, uint8 layer, int16 baseBiasBps)
        external
        view
        returns (LayerPlannerSignal memory);

    function getAssetPlannerSignal(uint64 epochId, bytes32 assetId, int16 baseBiasBps)
        external
        view
        returns (AssetPlannerSignal memory);
}
