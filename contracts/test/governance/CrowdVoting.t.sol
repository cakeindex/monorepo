// SPDX-License-Identifier: MIT
pragma solidity ^0.8.19;

import { CrowdVoting } from "../../src/governance/CrowdVoting.sol";
import { ICheckpointedShares } from "../../src/interfaces/ICheckpointedShares.sol";
import { ICrowdVoting } from "../../src/interfaces/ICrowdVoting.sol";
import { TestBase } from "../TestBase.sol";
import { MockCheckpointedShares } from "../mocks/MockCheckpointedShares.sol";

contract CrowdVotingTest is TestBase {
    uint64 private constant EPOCH = 1;
    uint48 private constant CHECKPOINT = 10;
    uint48 private constant VOTE_START = 100;
    uint48 private constant VOTE_END = 200;
    uint48 private constant SIGNAL_EXPIRY = 250;

    address private constant ALICE = address(0xA11CE);
    address private constant BOB = address(0xB0B);
    address private constant CAROL = address(0xCA401);

    bytes32 private constant ACTIVE_ASSET = keccak256("active-market");
    bytes32 private constant INACTIVE_ASSET = keccak256("inactive-market");
    bytes32 private constant UNKNOWN_ASSET = keccak256("unknown-market");

    MockCheckpointedShares private shareToken;
    CrowdVoting private voting;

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

    function setUp() public {
        vm.warp(VOTE_START);
        shareToken = new MockCheckpointedShares(CHECKPOINT);
        shareToken.mint(ALICE, 60);
        shareToken.mint(BOB, 40);
        shareToken.setClock(CHECKPOINT + 1);

        voting = new CrowdVoting(address(this), ICheckpointedShares(address(shareToken)));
        _configure(voting, EPOCH, CHECKPOINT, VOTE_START, VOTE_END, SIGNAL_EXPIRY, 6_000, 6_000, 3_000);
    }

    function testEpochConfigurationIsFrozenAndUIReady() public view {
        ICrowdVoting.EpochView memory epoch = voting.getEpoch(EPOCH);
        assertTrue(epoch.configured);
        assertEq(epoch.checkpoint, CHECKPOINT);
        assertEq(epoch.voteStart, VOTE_START);
        assertEq(epoch.voteEnd, VOTE_END);
        assertEq(epoch.signalExpiry, SIGNAL_EXPIRY);
        assertEq(epoch.layerQuorumBps, 6_000);
        assertEq(epoch.assetQuorumBps, 6_000);
        assertEq(epoch.baseWeightBps, 7_000);
        assertEq(epoch.crowdWeightBps, 3_000);
        assertEq(epoch.totalPower, 100);
        assertEq(uint256(epoch.phase), uint256(ICrowdVoting.EpochPhase.Voting));

        (bool configured, bool active, uint8 layer) = voting.getAssetConfig(EPOCH, ACTIVE_ASSET);
        assertTrue(configured);
        assertTrue(active);
        assertEq(layer, 2);
    }

    function testVoteViewsReportCheckpointPowerBeforeAnyCast() public view {
        ICrowdVoting.VoteView memory layerVote = voting.getLayerVote(EPOCH, 0, ALICE);
        assertFalse(layerVote.active);
        assertEq(layerVote.biasBps, 0);
        assertEq(layerVote.power, 60);

        ICrowdVoting.VoteView memory assetVote = voting.getAssetVote(EPOCH, ACTIVE_ASSET, BOB);
        assertFalse(assetVote.active);
        assertEq(assetVote.biasBps, 0);
        assertEq(assetVote.power, 40);
    }

    function testAllFiveLayersAndBiasBounds() public {
        int16[5] memory biases = [int16(-10_000), int16(-5_000), int16(0), int16(5_000), int16(10_000)];

        vm.startPrank(ALICE);
        for (uint8 layer; layer < 5; ++layer) {
            voting.castLayerVote(EPOCH, layer, biases[layer]);
        }
        vm.expectPartialRevert(CrowdVoting.InvalidLayer.selector);
        voting.castLayerVote(EPOCH, 5, 0);
        vm.expectPartialRevert(CrowdVoting.InvalidBias.selector);
        voting.castLayerVote(EPOCH, 0, 10_001);
        vm.expectPartialRevert(CrowdVoting.InvalidBias.selector);
        voting.castLayerVote(EPOCH, 0, -10_001);
        vm.stopPrank();

        for (uint8 layer; layer < 5; ++layer) {
            ICrowdVoting.AggregateView memory aggregate = voting.getLayerAggregate(EPOCH, layer);
            assertEq(aggregate.participatingPower, 60);
            assertEq(aggregate.voterCount, 1);
            assertEq(aggregate.rawBiasBps, biases[layer]);
            assertTrue(aggregate.quorumMet);
        }
    }

    function testReplacementNeutralAndAbstentionKeepTotalsExact() public {
        vm.startPrank(ALICE);
        voting.castLayerVote(EPOCH, 1, 5_000);
        voting.castLayerVote(EPOCH, 1, -1_000);

        ICrowdVoting.AggregateView memory aggregate = voting.getLayerAggregate(EPOCH, 1);
        assertEq(aggregate.participatingPower, 60);
        assertEq(aggregate.voterCount, 1);
        assertEq(aggregate.weightedBias, -60_000);
        assertEq(aggregate.rawBiasBps, -1_000);

        voting.castLayerVote(EPOCH, 1, 0);
        aggregate = voting.getLayerAggregate(EPOCH, 1);
        assertEq(aggregate.participatingPower, 60);
        assertEq(aggregate.voterCount, 1);
        assertEq(aggregate.weightedBias, 0);
        assertTrue(aggregate.quorumMet);

        voting.abstainLayer(EPOCH, 1);
        vm.stopPrank();

        aggregate = voting.getLayerAggregate(EPOCH, 1);
        assertEq(aggregate.participatingPower, 0);
        assertEq(aggregate.voterCount, 0);
        assertEq(aggregate.weightedBias, 0);
        assertFalse(aggregate.quorumMet);

        ICrowdVoting.VoteView memory vote = voting.getLayerVote(EPOCH, 1, ALICE);
        assertFalse(vote.active);
        assertEq(vote.biasBps, 0);
        assertEq(vote.power, 60);
    }

    function testWeightedAggregateUsesParticipatingPower() public {
        vm.prank(ALICE);
        voting.castLayerVote(EPOCH, 0, 5_000);
        vm.prank(BOB);
        voting.castLayerVote(EPOCH, 0, -2_500);

        ICrowdVoting.AggregateView memory aggregate = voting.getLayerAggregate(EPOCH, 0);
        assertEq(aggregate.totalPower, 100);
        assertEq(aggregate.participatingPower, 100);
        assertEq(aggregate.participationBps, 10_000);
        assertEq(aggregate.voterCount, 2);
        assertEq(aggregate.weightedBias, 200_000);
        assertEq(aggregate.rawBiasBps, 2_000);
        assertEq(aggregate.qualifiedBiasBps, 2_000);
        assertTrue(aggregate.quorumMet);
    }

    function testQuorumBoundaryAndBelowThreshold() public {
        vm.prank(BOB);
        voting.castLayerVote(EPOCH, 0, 4_000);
        ICrowdVoting.AggregateView memory aggregate = voting.getLayerAggregate(EPOCH, 0);
        assertEq(aggregate.participationBps, 4_000);
        assertFalse(aggregate.quorumMet);
        assertEq(aggregate.qualifiedBiasBps, 0);

        vm.prank(ALICE);
        voting.castLayerVote(EPOCH, 1, 4_000);
        aggregate = voting.getLayerAggregate(EPOCH, 1);
        assertEq(aggregate.participationBps, 6_000);
        assertTrue(aggregate.quorumMet);
        assertEq(aggregate.qualifiedBiasBps, 4_000);
    }

    function testNeutralWithQuorumPullsBlendTowardNeutral() public {
        vm.prank(ALICE);
        voting.castLayerVote(EPOCH, 0, 0);
        vm.warp(VOTE_END);

        ICrowdVoting.LayerPlannerSignal memory signal = voting.getLayerPlannerSignal(EPOCH, 0, 1_000);
        assertTrue(signal.signalWindowOpen);
        assertTrue(signal.quorumMet);
        assertEq(signal.crowdBiasBps, 0);
        assertEq(signal.crowdContributionBps, 0);
        assertEq(signal.blendedBiasBps, 700);
    }

    function testNoQuorumLeavesBaseUnmodified() public {
        vm.prank(BOB);
        voting.castLayerVote(EPOCH, 0, 10_000);
        vm.warp(VOTE_END);

        ICrowdVoting.LayerPlannerSignal memory signal = voting.getLayerPlannerSignal(EPOCH, 0, -1_000);
        assertTrue(signal.signalWindowOpen);
        assertFalse(signal.quorumMet);
        assertEq(signal.crowdBiasBps, 0);
        assertEq(signal.crowdContributionBps, 0);
        assertEq(signal.blendedBiasBps, -1_000);
    }

    function testPlannerSignalsFailClosedUntilReadyAndAfterExpiry() public {
        vm.startPrank(ALICE);
        voting.castLayerVote(EPOCH, 2, 4_000);
        voting.castAssetVote(EPOCH, ACTIVE_ASSET, -1_000);
        vm.stopPrank();

        ICrowdVoting.LayerPlannerSignal memory votingLayer = voting.getLayerPlannerSignal(EPOCH, 2, 500);
        assertFalse(votingLayer.signalWindowOpen);
        assertFalse(votingLayer.quorumMet);
        assertEq(votingLayer.crowdBiasBps, 0);
        assertEq(votingLayer.blendedBiasBps, 500);

        ICrowdVoting.AssetPlannerSignal memory votingAsset = voting.getAssetPlannerSignal(EPOCH, ACTIVE_ASSET, 500);
        assertFalse(votingAsset.signalWindowOpen);
        assertFalse(votingAsset.hasQualifiedCrowd);
        assertFalse(votingAsset.layerQuorumMet);
        assertFalse(votingAsset.assetQuorumMet);
        assertEq(votingAsset.combinedCrowdBiasBps, 0);
        assertEq(votingAsset.blendedBiasBps, 500);

        vm.warp(SIGNAL_EXPIRY);
        ICrowdVoting.LayerPlannerSignal memory expiredLayer = voting.getLayerPlannerSignal(EPOCH, 2, 500);
        assertFalse(expiredLayer.signalWindowOpen);
        assertFalse(expiredLayer.quorumMet);
        assertEq(expiredLayer.crowdBiasBps, 0);

        ICrowdVoting.AssetPlannerSignal memory expiredAsset = voting.getAssetPlannerSignal(EPOCH, ACTIVE_ASSET, 500);
        assertFalse(expiredAsset.signalWindowOpen);
        assertFalse(expiredAsset.hasQualifiedCrowd);
        assertEq(expiredAsset.combinedCrowdBiasBps, 0);
    }

    function testPostCheckpointTransferCannotReusePower() public {
        shareToken.transfer(ALICE, BOB, 60);
        assertEq(shareToken.balanceOf(ALICE), 0);
        assertEq(shareToken.balanceOf(BOB), 100);

        vm.prank(ALICE);
        voting.castLayerVote(EPOCH, 0, 1_000);
        vm.prank(BOB);
        voting.castLayerVote(EPOCH, 0, 1_000);

        ICrowdVoting.AggregateView memory aggregate = voting.getLayerAggregate(EPOCH, 0);
        assertEq(aggregate.totalPower, 100);
        assertEq(aggregate.participatingPower, 100);
        assertEq(voting.votingPowerAt(EPOCH, ALICE), 60);
        assertEq(voting.votingPowerAt(EPOCH, BOB), 40);
    }

    function testPreCheckpointTransferAndBurnAreReflected() public {
        MockCheckpointedShares preCheckpointShares = new MockCheckpointedShares(CHECKPOINT);
        preCheckpointShares.mint(ALICE, 100);
        preCheckpointShares.transfer(ALICE, BOB, 40);
        preCheckpointShares.burn(ALICE, 10);
        preCheckpointShares.setClock(CHECKPOINT + 1);

        CrowdVoting preCheckpointVoting =
            new CrowdVoting(address(this), ICheckpointedShares(address(preCheckpointShares)));
        _configure(preCheckpointVoting, EPOCH, CHECKPOINT, VOTE_START, VOTE_END, SIGNAL_EXPIRY, 10_000, 10_000, 3_000);

        vm.prank(ALICE);
        preCheckpointVoting.castLayerVote(EPOCH, 0, 1_000);
        vm.prank(BOB);
        preCheckpointVoting.castLayerVote(EPOCH, 0, 1_000);

        ICrowdVoting.AggregateView memory aggregate = preCheckpointVoting.getLayerAggregate(EPOCH, 0);
        assertEq(aggregate.totalPower, 90);
        assertEq(aggregate.participatingPower, 90);
        assertEq(preCheckpointVoting.votingPowerAt(EPOCH, ALICE), 50);
        assertEq(preCheckpointVoting.votingPowerAt(EPOCH, BOB), 40);
        assertTrue(aggregate.quorumMet);
    }

    function testNextEpochReflectsTransferredOwnership() public {
        shareToken.transfer(ALICE, BOB, 60);
        shareToken.setClock(CHECKPOINT + 2);
        _configure(voting, 2, CHECKPOINT + 1, VOTE_START, VOTE_END, SIGNAL_EXPIRY, 6_000, 6_000, 3_000);

        vm.expectPartialRevert(CrowdVoting.ZeroVotingPower.selector);
        vm.prank(ALICE);
        voting.castLayerVote(2, 0, 1_000);

        vm.prank(BOB);
        voting.castLayerVote(2, 0, 1_000);
        assertEq(voting.votingPowerAt(2, BOB), 100);
    }

    function testPostCheckpointMintAndBurnDoNotChangePower() public {
        shareToken.mint(CAROL, 25);
        shareToken.burn(ALICE, 10);

        assertEq(voting.votingPowerAt(EPOCH, ALICE), 60);
        assertEq(voting.votingPowerAt(EPOCH, CAROL), 0);
        ICrowdVoting.EpochView memory epoch = voting.getEpoch(EPOCH);
        assertEq(epoch.totalPower, 100);

        vm.expectPartialRevert(CrowdVoting.ZeroVotingPower.selector);
        vm.prank(CAROL);
        voting.castLayerVote(EPOCH, 0, 1_000);
    }

    function testZeroSupplyIsNeutralAndNeverReachesQuorum() public {
        MockCheckpointedShares emptyShares = new MockCheckpointedShares(CHECKPOINT);
        emptyShares.setClock(CHECKPOINT + 1);
        CrowdVoting emptyVoting = new CrowdVoting(address(this), ICheckpointedShares(address(emptyShares)));
        _configure(emptyVoting, EPOCH, CHECKPOINT, VOTE_START, VOTE_END, SIGNAL_EXPIRY, 0, 0, 3_000);

        ICrowdVoting.AggregateView memory aggregate = emptyVoting.getLayerAggregate(EPOCH, 0);
        assertEq(aggregate.totalPower, 0);
        assertEq(aggregate.participationBps, 0);
        assertEq(aggregate.rawBiasBps, 0);
        assertFalse(aggregate.quorumMet);

        vm.expectPartialRevert(CrowdVoting.ZeroVotingPower.selector);
        vm.prank(ALICE);
        emptyVoting.castLayerVote(EPOCH, 0, 0);
    }

    function testEpochIsolationClosedVotingAndExpiry() public {
        _configure(voting, 2, CHECKPOINT, VOTE_START, VOTE_END, SIGNAL_EXPIRY, 6_000, 6_000, 3_000);
        vm.prank(ALICE);
        voting.castLayerVote(EPOCH, 0, 2_000);
        vm.prank(ALICE);
        voting.castLayerVote(2, 0, -3_000);

        assertEq(voting.getLayerAggregate(EPOCH, 0).rawBiasBps, 2_000);
        assertEq(voting.getLayerAggregate(2, 0).rawBiasBps, -3_000);

        vm.warp(VOTE_END);
        assertEq(uint256(voting.epochPhase(EPOCH)), uint256(ICrowdVoting.EpochPhase.Ready));
        vm.expectPartialRevert(CrowdVoting.VotingClosed.selector);
        vm.prank(ALICE);
        voting.castLayerVote(EPOCH, 0, 1_000);

        ICrowdVoting.LayerPlannerSignal memory ready = voting.getLayerPlannerSignal(EPOCH, 0, 1_000);
        assertTrue(ready.signalWindowOpen);
        assertEq(ready.blendedBiasBps, 1_300);

        vm.warp(SIGNAL_EXPIRY);
        assertEq(uint256(voting.epochPhase(EPOCH)), uint256(ICrowdVoting.EpochPhase.Expired));
        ICrowdVoting.LayerPlannerSignal memory expired = voting.getLayerPlannerSignal(EPOCH, 0, 1_000);
        assertFalse(expired.signalWindowOpen);
        assertEq(expired.crowdContributionBps, 0);
        assertEq(expired.blendedBiasBps, 1_000);
        assertEq(voting.getLayerAggregate(EPOCH, 0).rawBiasBps, 2_000);
    }

    function testInactiveAndUnknownAssetsFailClosed() public {
        vm.expectPartialRevert(CrowdVoting.InactiveAsset.selector);
        vm.prank(ALICE);
        voting.castAssetVote(EPOCH, INACTIVE_ASSET, 1_000);

        vm.expectPartialRevert(CrowdVoting.AssetNotConfigured.selector);
        vm.prank(ALICE);
        voting.castAssetVote(EPOCH, UNKNOWN_ASSET, 1_000);

        ICrowdVoting.AssetPlannerSignal memory inactive = voting.getAssetPlannerSignal(EPOCH, INACTIVE_ASSET, 1_000);
        assertTrue(inactive.configured);
        assertFalse(inactive.active);
        assertFalse(inactive.signalWindowOpen);
        assertEq(inactive.blendedBiasBps, 0);

        ICrowdVoting.AssetPlannerSignal memory unknown = voting.getAssetPlannerSignal(EPOCH, UNKNOWN_ASSET, 1_000);
        assertFalse(unknown.configured);
        assertFalse(unknown.active);
        assertEq(unknown.blendedBiasBps, 0);
    }

    function testAssetRefinementAddsThenClampsAndBlendsOnce() public {
        vm.startPrank(ALICE);
        voting.castLayerVote(EPOCH, 2, 8_000);
        voting.castAssetVote(EPOCH, ACTIVE_ASSET, 8_000);
        vm.stopPrank();
        vm.warp(VOTE_END);

        ICrowdVoting.AssetPlannerSignal memory signal = voting.getAssetPlannerSignal(EPOCH, ACTIVE_ASSET, -1_000);
        assertTrue(signal.active);
        assertTrue(signal.signalWindowOpen);
        assertTrue(signal.layerQuorumMet);
        assertTrue(signal.assetQuorumMet);
        assertEq(signal.layerBiasBps, 8_000);
        assertEq(signal.refinementBiasBps, 8_000);
        assertEq(signal.combinedCrowdBiasBps, 10_000);
        assertEq(signal.crowdContributionBps, 3_000);
        assertEq(signal.blendedBiasBps, 2_300);
    }

    function testAssetWithoutRefinementQuorumInheritsLayer() public {
        vm.prank(ALICE);
        voting.castLayerVote(EPOCH, 2, 4_000);
        vm.prank(BOB);
        voting.castAssetVote(EPOCH, ACTIVE_ASSET, -10_000);
        vm.warp(VOTE_END);

        ICrowdVoting.AssetPlannerSignal memory signal = voting.getAssetPlannerSignal(EPOCH, ACTIVE_ASSET, 0);
        assertTrue(signal.layerQuorumMet);
        assertFalse(signal.assetQuorumMet);
        assertEq(signal.layerBiasBps, 4_000);
        assertEq(signal.refinementBiasBps, 0);
        assertEq(signal.combinedCrowdBiasBps, 4_000);
        assertEq(signal.blendedBiasBps, 1_200);
    }

    function testAssetQuorumCanQualifyWithoutLayerQuorum() public {
        vm.prank(ALICE);
        voting.castAssetVote(EPOCH, ACTIVE_ASSET, -4_000);
        vm.warp(VOTE_END);

        ICrowdVoting.AssetPlannerSignal memory signal = voting.getAssetPlannerSignal(EPOCH, ACTIVE_ASSET, 1_000);
        assertFalse(signal.layerQuorumMet);
        assertTrue(signal.assetQuorumMet);
        assertTrue(signal.hasQualifiedCrowd);
        assertEq(signal.layerBiasBps, 0);
        assertEq(signal.refinementBiasBps, -4_000);
        assertEq(signal.combinedCrowdBiasBps, -4_000);
        assertEq(signal.blendedBiasBps, -500);
    }

    function testNegativeAssetCompositionClampsAtLowerBound() public {
        vm.startPrank(ALICE);
        voting.castLayerVote(EPOCH, 2, -8_000);
        voting.castAssetVote(EPOCH, ACTIVE_ASSET, -8_000);
        vm.stopPrank();
        vm.warp(VOTE_END);

        ICrowdVoting.AssetPlannerSignal memory signal = voting.getAssetPlannerSignal(EPOCH, ACTIVE_ASSET, 0);
        assertEq(signal.combinedCrowdBiasBps, -10_000);
        assertEq(signal.crowdContributionBps, -3_000);
        assertEq(signal.blendedBiasBps, -3_000);
    }

    function testCrowdWeightBoundariesAreExplicit() public {
        _configure(voting, 2, CHECKPOINT, VOTE_START, VOTE_END, SIGNAL_EXPIRY, 6_000, 6_000, 0);
        _configure(voting, 3, CHECKPOINT, VOTE_START, VOTE_END, SIGNAL_EXPIRY, 6_000, 6_000, 10_000);

        vm.startPrank(ALICE);
        voting.castLayerVote(2, 0, 10_000);
        voting.castLayerVote(3, 0, 10_000);
        vm.stopPrank();
        vm.warp(VOTE_END);

        ICrowdVoting.LayerPlannerSignal memory baseOnly = voting.getLayerPlannerSignal(2, 0, 1_234);
        assertEq(baseOnly.crowdContributionBps, 0);
        assertEq(baseOnly.blendedBiasBps, 1_234);

        ICrowdVoting.LayerPlannerSignal memory crowdOnly = voting.getLayerPlannerSignal(3, 0, 1_234);
        assertEq(crowdOnly.crowdContributionBps, 10_000);
        assertEq(crowdOnly.blendedBiasBps, 10_000);
    }

    function testZeroQuorumStillRequiresPositiveParticipation() public {
        _configure(voting, 2, CHECKPOINT, VOTE_START, VOTE_END, SIGNAL_EXPIRY, 0, 0, 3_000);
        assertFalse(voting.getLayerAggregate(2, 0).quorumMet);

        vm.prank(BOB);
        voting.castLayerVote(2, 0, 2_000);
        ICrowdVoting.AggregateView memory aggregate = voting.getLayerAggregate(2, 0);
        assertTrue(aggregate.quorumMet);
        assertEq(aggregate.participatingPower, 40);
        assertEq(aggregate.rawBiasBps, 2_000);
    }

    function testLayerVoteEventContainsReplayablePostTotals() public {
        vm.expectEmit(true, true, true, true, address(voting));
        emit LayerVoteUpdated(EPOCH, ALICE, 3, false, 0, true, -2_000, 60, 60, 1, -120_000);
        vm.prank(ALICE);
        voting.castLayerVote(EPOCH, 3, -2_000);

        vm.expectEmit(true, true, true, true, address(voting));
        emit LayerVoteUpdated(EPOCH, ALICE, 3, true, -2_000, true, 0, 60, 60, 1, 0);
        vm.prank(ALICE);
        voting.castLayerVote(EPOCH, 3, 0);

        vm.expectEmit(true, true, true, true, address(voting));
        emit LayerVoteUpdated(EPOCH, ALICE, 3, true, 0, false, 0, 60, 0, 0, 0);
        vm.prank(ALICE);
        voting.abstainLayer(EPOCH, 3);
    }

    function testAssetVoteEventsContainReplayablePostTotals() public {
        vm.expectEmit(true, true, true, true, address(voting));
        emit AssetVoteUpdated(EPOCH, ALICE, ACTIVE_ASSET, false, 0, true, 3_000, 60, 60, 1, 180_000);
        vm.prank(ALICE);
        voting.castAssetVote(EPOCH, ACTIVE_ASSET, 3_000);

        vm.expectEmit(true, true, true, true, address(voting));
        emit AssetVoteUpdated(EPOCH, ALICE, ACTIVE_ASSET, true, 3_000, true, -1_000, 60, 60, 1, -60_000);
        vm.prank(ALICE);
        voting.castAssetVote(EPOCH, ACTIVE_ASSET, -1_000);

        vm.expectEmit(true, true, true, true, address(voting));
        emit AssetVoteUpdated(EPOCH, ALICE, ACTIVE_ASSET, true, -1_000, false, 0, 60, 0, 0, 0);
        vm.prank(ALICE);
        voting.abstainAsset(EPOCH, ACTIVE_ASSET);
    }

    function testEpochConfigurationEventsContainReplayableSnapshot() public {
        CrowdVoting target = new CrowdVoting(address(this), ICheckpointedShares(address(shareToken)));

        vm.expectEmit(true, false, false, true, address(target));
        emit EpochConfigured(2, CHECKPOINT, VOTE_START, VOTE_END, SIGNAL_EXPIRY, 100, 6_000, 6_000, 7_000, 3_000);
        vm.expectEmit(true, true, true, true, address(target));
        emit EpochAssetConfigured(2, ACTIVE_ASSET, 2, true);
        vm.expectEmit(true, true, true, true, address(target));
        emit EpochAssetConfigured(2, INACTIVE_ASSET, 2, false);

        _configure(target, 2, CHECKPOINT, VOTE_START, VOTE_END, SIGNAL_EXPIRY, 6_000, 6_000, 3_000);
    }

    function testConfigurationAndLifecycleValidation() public {
        ICrowdVoting.AssetConfigInput[] memory noAssets = new ICrowdVoting.AssetConfigInput[](0);

        vm.expectPartialRevert(CrowdVoting.EpochAlreadyConfigured.selector);
        voting.configureEpoch(EPOCH, CHECKPOINT, VOTE_START, VOTE_END, SIGNAL_EXPIRY, 0, 0, 0, noAssets);

        vm.expectPartialRevert(CrowdVoting.InvalidCheckpoint.selector);
        voting.configureEpoch(2, CHECKPOINT + 1, VOTE_START, VOTE_END, SIGNAL_EXPIRY, 0, 0, 0, noAssets);

        vm.expectPartialRevert(CrowdVoting.InvalidVotingWindow.selector);
        voting.configureEpoch(2, CHECKPOINT, VOTE_START, VOTE_START, SIGNAL_EXPIRY, 0, 0, 0, noAssets);

        vm.expectPartialRevert(CrowdVoting.InvalidBasisPoints.selector);
        voting.configureEpoch(2, CHECKPOINT, VOTE_START, VOTE_END, SIGNAL_EXPIRY, 10_001, 0, 0, noAssets);

        vm.expectPartialRevert(CrowdVoting.InvalidBasisPoints.selector);
        voting.configureEpoch(2, CHECKPOINT, VOTE_START, VOTE_END, SIGNAL_EXPIRY, 0, 10_001, 0, noAssets);

        vm.expectPartialRevert(CrowdVoting.InvalidBasisPoints.selector);
        voting.configureEpoch(2, CHECKPOINT, VOTE_START, VOTE_END, SIGNAL_EXPIRY, 0, 0, 10_001, noAssets);

        ICrowdVoting.AssetConfigInput[] memory duplicateAssets = new ICrowdVoting.AssetConfigInput[](2);
        duplicateAssets[0] = ICrowdVoting.AssetConfigInput({ assetId: ACTIVE_ASSET, layer: 0, active: true });
        duplicateAssets[1] = ICrowdVoting.AssetConfigInput({ assetId: ACTIVE_ASSET, layer: 1, active: true });
        vm.expectPartialRevert(CrowdVoting.DuplicateAsset.selector);
        voting.configureEpoch(2, CHECKPOINT, VOTE_START, VOTE_END, SIGNAL_EXPIRY, 0, 0, 0, duplicateAssets);

        ICrowdVoting.AssetConfigInput[] memory invalidLayerAsset = new ICrowdVoting.AssetConfigInput[](1);
        invalidLayerAsset[0] = ICrowdVoting.AssetConfigInput({ assetId: UNKNOWN_ASSET, layer: 5, active: true });
        vm.expectPartialRevert(CrowdVoting.InvalidLayer.selector);
        voting.configureEpoch(2, CHECKPOINT, VOTE_START, VOTE_END, SIGNAL_EXPIRY, 0, 0, 0, invalidLayerAsset);

        vm.warp(VOTE_START - 1);
        CrowdVoting pendingVoting = new CrowdVoting(address(this), ICheckpointedShares(address(shareToken)));
        _configure(pendingVoting, 3, CHECKPOINT, VOTE_START, VOTE_END, SIGNAL_EXPIRY, 0, 0, 0);
        assertEq(uint256(pendingVoting.epochPhase(3)), uint256(ICrowdVoting.EpochPhase.Pending));
        vm.expectPartialRevert(CrowdVoting.VotingNotStarted.selector);
        vm.prank(ALICE);
        pendingVoting.castLayerVote(3, 0, 0);
    }

    function testSnapshotSupplyBoundProtectsSignedAccumulator() public {
        MockCheckpointedShares hugeShares = new MockCheckpointedShares(CHECKPOINT);
        hugeShares.mint(ALICE, voting.MAX_SNAPSHOT_SUPPLY() + 1);
        hugeShares.setClock(CHECKPOINT + 1);
        CrowdVoting hugeVoting = new CrowdVoting(address(this), ICheckpointedShares(address(hugeShares)));
        ICrowdVoting.AssetConfigInput[] memory noAssets = new ICrowdVoting.AssetConfigInput[](0);

        vm.expectPartialRevert(CrowdVoting.SnapshotSupplyTooLarge.selector);
        hugeVoting.configureEpoch(EPOCH, CHECKPOINT, VOTE_START, VOTE_END, SIGNAL_EXPIRY, 0, 0, 0, noAssets);
    }

    function testOnlyOwnerCanConfigureAndOwnershipTransferIsTwoStep() public {
        ICrowdVoting.AssetConfigInput[] memory noAssets = new ICrowdVoting.AssetConfigInput[](0);
        vm.expectPartialRevert(CrowdVoting.Unauthorized.selector);
        vm.prank(ALICE);
        voting.configureEpoch(2, CHECKPOINT, VOTE_START, VOTE_END, SIGNAL_EXPIRY, 0, 0, 0, noAssets);

        voting.transferOwnership(ALICE);
        assertEq(voting.owner(), address(this));
        assertEq(voting.pendingOwner(), ALICE);
        vm.prank(ALICE);
        voting.acceptOwnership();
        assertEq(voting.owner(), ALICE);
        assertEq(voting.pendingOwner(), address(0));
    }

    function testFuzzReplacementAccounting(int16 firstBias, int16 secondBias) public {
        firstBias = int16(int256(firstBias) % 10_001);
        secondBias = int16(int256(secondBias) % 10_001);

        vm.startPrank(ALICE);
        voting.castLayerVote(EPOCH, 4, firstBias);
        voting.castLayerVote(EPOCH, 4, secondBias);
        vm.stopPrank();

        ICrowdVoting.AggregateView memory aggregate = voting.getLayerAggregate(EPOCH, 4);
        assertEq(aggregate.participatingPower, 60);
        assertEq(aggregate.voterCount, 1);
        assertEq(aggregate.weightedBias, int256(60) * int256(secondBias));
        assertEq(aggregate.rawBiasBps, secondBias);
    }

    function testFuzzMultiVoterReplacementAndAbstentionInvariant(
        int16 aliceFirst,
        int16 aliceFinal,
        int16 bobBias,
        bool bobAbstains
    ) public {
        aliceFirst = int16(int256(aliceFirst) % 10_001);
        aliceFinal = int16(int256(aliceFinal) % 10_001);
        bobBias = int16(int256(bobBias) % 10_001);

        vm.startPrank(ALICE);
        voting.castLayerVote(EPOCH, 4, aliceFirst);
        voting.castLayerVote(EPOCH, 4, aliceFinal);
        vm.stopPrank();
        vm.prank(BOB);
        voting.castLayerVote(EPOCH, 4, bobBias);
        if (bobAbstains) {
            vm.prank(BOB);
            voting.abstainLayer(EPOCH, 4);
        }

        uint256 expectedParticipation = bobAbstains ? 60 : 100;
        uint256 expectedVoters = bobAbstains ? 1 : 2;
        int256 expectedWeighted = int256(60) * int256(aliceFinal);
        if (!bobAbstains) expectedWeighted += int256(40) * int256(bobBias);

        ICrowdVoting.AggregateView memory aggregate = voting.getLayerAggregate(EPOCH, 4);
        assertEq(aggregate.participatingPower, expectedParticipation);
        assertEq(aggregate.voterCount, expectedVoters);
        assertEq(aggregate.weightedBias, expectedWeighted);
        assertTrue(aggregate.participatingPower <= aggregate.totalPower);
        int256 absoluteWeighted = aggregate.weightedBias < 0 ? -aggregate.weightedBias : aggregate.weightedBias;
        // The conditional above proves the value is non-negative.
        // forge-lint: disable-next-line(unsafe-typecast)
        assertTrue(uint256(absoluteWeighted) <= aggregate.participatingPower * 10_000);
    }

    function _configure(
        CrowdVoting target,
        uint64 epochId,
        uint48 checkpoint,
        uint48 voteStart,
        uint48 voteEnd,
        uint48 signalExpiry,
        uint16 layerQuorumBps,
        uint16 assetQuorumBps,
        uint16 crowdWeightBps
    ) private {
        ICrowdVoting.AssetConfigInput[] memory assets = new ICrowdVoting.AssetConfigInput[](2);
        assets[0] = ICrowdVoting.AssetConfigInput({ assetId: ACTIVE_ASSET, layer: 2, active: true });
        assets[1] = ICrowdVoting.AssetConfigInput({ assetId: INACTIVE_ASSET, layer: 2, active: false });
        target.configureEpoch(
            epochId,
            checkpoint,
            voteStart,
            voteEnd,
            signalExpiry,
            layerQuorumBps,
            assetQuorumBps,
            crowdWeightBps,
            assets
        );
    }
}
