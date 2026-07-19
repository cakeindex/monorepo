// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { ICakeProtocolTestTarget } from "../interfaces/ICakeProtocolTestTarget.sol";
import { ProtocolFixture } from "../utils/ProtocolFixture.sol";

contract VaultRewardsVotingTest is ProtocolFixture {
    function testFuzz_DepositMintsExactlyPreviewedShares(uint96 amountSeed) external {
        uint256 amount = bound(amountSeed, 1, 1_000_000 * ONE_USDC);
        uint256 expected = protocol.previewDeposit(amount);
        uint256 assetsBefore = baseAsset.balanceOf(alice);

        vm.prank(alice);
        uint256 minted = protocol.deposit(amount, bob);

        assertEq(minted, expected);
        assertEq(protocol.balanceOf(bob), expected);
        assertEq(baseAsset.balanceOf(alice), assetsBefore - amount);
        assertEq(protocol.totalAssets(), amount);
    }

    function testFuzz_MintChargesExactlyPreviewedAssets(uint96 shareSeed) external {
        uint256 shares = bound(shareSeed, 1, 1_000_000e18);
        uint256 expectedAssets = protocol.previewMint(shares);
        uint256 assetsBefore = baseAsset.balanceOf(alice);

        vm.prank(alice);
        uint256 charged = protocol.mint(shares, alice);

        assertEq(charged, expectedAssets);
        assertEq(protocol.balanceOf(alice), shares);
        assertEq(baseAsset.balanceOf(alice), assetsBefore - charged);
    }

    function testFuzz_WithdrawBurnsPreviewedSharesAndRedeemReturnsPreview(uint96 depositSeed, uint96 withdrawSeed)
        external
    {
        uint256 deposited = bound(depositSeed, 2, 1_000_000 * ONE_USDC);
        _deposit(alice, deposited);
        uint256 withdrawn = bound(withdrawSeed, 1, deposited);
        uint256 expectedShares = protocol.previewWithdraw(withdrawn);

        vm.prank(alice);
        uint256 burned = protocol.withdraw(withdrawn, bob, alice);
        assertEq(burned, expectedShares);
        assertEq(baseAsset.balanceOf(bob), 10_000_000 * ONE_USDC + withdrawn);

        uint256 remainingShares = protocol.balanceOf(alice);
        if (remainingShares != 0) {
            uint256 expectedAssets = protocol.previewRedeem(remainingShares);
            vm.prank(alice);
            uint256 redeemed = protocol.redeem(remainingShares, alice, alice);
            assertEq(redeemed, expectedAssets);
        }
    }

    function test_ThirdPartyWithdrawalConsumesAllowance() external {
        _deposit(alice, 1_000 * ONE_USDC);
        uint256 shares = protocol.previewWithdraw(100 * ONE_USDC);

        vm.prank(alice);
        protocol.approve(bob, shares);
        vm.prank(bob);
        protocol.withdraw(100 * ONE_USDC, carol, alice);

        assertEq(protocol.allowance(alice, bob), 0);
        assertEq(baseAsset.balanceOf(carol), 10_000_100 * ONE_USDC);
    }

    function test_DepositRejectsZeroSharesAndInsolventRecapitalization() external {
        _deposit(alice, 100 * ONE_USDC);
        baseAsset.burn(address(protocol), protocol.totalAssets());

        vm.prank(bob);
        vm.expectRevert(ICakeProtocolTestTarget.Insolvent.selector);
        protocol.deposit(100 * ONE_USDC, bob);
    }

    function test_PauseBlocksRiskIncreaseButAllowsExit() external {
        _deposit(alice, 1_000 * ONE_USDC);
        vm.prank(guardian);
        protocol.pause();

        vm.prank(bob);
        vm.expectRevert(ICakeProtocolTestTarget.Paused.selector);
        protocol.deposit(ONE_USDC, bob);

        uint16[5] memory allocations;
        allocations[0] = 10_000;
        vm.prank(alice);
        vm.expectRevert(ICakeProtocolTestTarget.Paused.selector);
        protocol.castVote(allocations);

        vm.prank(alice);
        protocol.withdraw(100 * ONE_USDC, alice, alice);
        assertEq(protocol.totalAssets(), 900 * ONE_USDC);
    }

    function test_Rewards_MintAfterAccrualCannotClaimHistoricalRewards() external {
        _deposit(alice, 100 * ONE_USDC);
        vm.prank(carol);
        protocol.fundRewards(100e18);
        _deposit(bob, 100 * ONE_USDC);

        assertEq(protocol.claimableRewards(alice), 100e18);
        assertEq(protocol.claimableRewards(bob), 0);

        vm.prank(alice);
        assertEq(protocol.claimRewards(alice), 100e18);
        vm.prank(bob);
        assertEq(protocol.claimRewards(bob), 0);
    }

    function test_Rewards_TransferCheckpointsBothAccountsWithoutDilution() external {
        _deposit(alice, 100 * ONE_USDC);
        vm.prank(carol);
        protocol.fundRewards(100e18);

        uint256 half = protocol.balanceOf(alice) / 2;
        vm.prank(alice);
        assertTrue(protocol.transfer(bob, half));
        vm.prank(carol);
        protocol.fundRewards(100e18);

        assertEq(protocol.claimableRewards(alice), 150e18);
        assertEq(protocol.claimableRewards(bob), 50e18);
        assertEq(protocol.claimableRewards(alice) + protocol.claimableRewards(bob), 200e18);
    }

    function test_Rewards_ZeroSupplyDefersAndRemainderStaysBacked() external {
        vm.prank(carol);
        protocol.fundRewards(3e18 + 1);
        assertEq(protocol.rewardUndistributed(), 3e18 + 1);
        assertEq(protocol.rewardIndex(), 0);

        _deposit(alice, 3 * ONE_USDC);
        vm.prank(carol);
        protocol.fundRewards(1);

        uint256 claimable = protocol.claimableRewards(alice);
        assertLe(claimable, 3e18 + 2);
        assertEq(rewardAsset.balanceOf(address(protocol)) + protocol.totalRewardsClaimed(), 3e18 + 2);
        assertGe(rewardAsset.balanceOf(address(protocol)), claimable);
    }

    function testFuzz_Rewards_ClaimIsSingleUseAndConserved(uint96 rewardSeed) external {
        uint256 amount = bound(rewardSeed, 1, 1_000_000e18);
        _deposit(alice, 1_000 * ONE_USDC);
        vm.prank(carol);
        protocol.fundRewards(amount);

        uint256 expected = protocol.claimableRewards(alice);
        vm.prank(alice);
        uint256 claimed = protocol.claimRewards(alice);
        assertEq(claimed, expected);
        vm.prank(alice);
        assertEq(protocol.claimRewards(alice), 0);
        assertEq(rewardAsset.balanceOf(address(protocol)) + protocol.totalRewardsClaimed(), amount);
    }

    function test_Rewards_RepeatedFractionalIndexUpdatesNeverRecycleDustIntoOverAllocation() external {
        _deposit(alice, 659_508_607);
        vm.startPrank(carol);
        protocol.fundRewards(3_205_257_123);
        protocol.fundRewards(2_365_154_485_874_307_785);
        protocol.fundRewards(16_176);
        vm.stopPrank();

        assertLe(protocol.claimableRewards(alice), rewardAsset.balanceOf(address(protocol)));
        assertTrue(protocol.rewardRoundingDust() != 0);
    }

    function test_Rewards_UnauthorizedZeroTransferCannotForceFractionalCheckpointLoss() external {
        _deposit(alice, 3 * ONE_USDC);

        for (uint256 i; i < 3; ++i) {
            vm.prank(carol);
            protocol.fundRewards(1);

            uint256 indexBefore = protocol.userRewardIndex(alice);
            uint256 remainderBefore = protocol.userRewardRemainder(alice);
            uint256 claimableBefore = protocol.claimableRewards(alice);
            vm.prank(attacker);
            assertTrue(protocol.transferFrom(alice, attacker, 0));
            assertEq(protocol.userRewardIndex(alice), indexBefore);
            assertEq(protocol.userRewardRemainder(alice), remainderBefore);
            assertEq(protocol.claimableRewards(alice), claimableBefore);
        }

        assertEq(protocol.claimableRewards(alice), 2);
    }

    function test_Rewards_FractionalEntitlementSurvivesLegitimateCheckpointChurn() external {
        _deposit(alice, 3 * ONE_USDC);
        vm.prank(carol);
        protocol.fundRewards(1);

        uint256 oneShare = 1e18;
        vm.prank(alice);
        assertTrue(protocol.transfer(bob, oneShare));
        assertTrue(protocol.userRewardRemainder(alice) != 0);

        vm.prank(carol);
        protocol.fundRewards(2);
        assertLe(protocol.claimableRewards(alice) + protocol.claimableRewards(bob), 3);
        assertGe(protocol.claimableRewards(alice) + protocol.claimableRewards(bob), 1);
    }

    function test_Voting_RecastSubtractsOldWeightBeforeAddingNewWeight() external {
        _deposit(alice, 1_000 * ONE_USDC);
        uint256 power = protocol.balanceOf(alice);
        uint64 epoch = protocol.currentEpoch();

        uint16[5] memory first;
        first[0] = 6_000;
        first[1] = 4_000;
        vm.prank(alice);
        protocol.castVote(first);
        assertEq(protocol.weightedVote(epoch, 0), power * 6_000);

        uint16[5] memory second;
        second[2] = 10_000;
        vm.prank(alice);
        protocol.castVote(second);
        assertEq(protocol.weightedVote(epoch, 0), 0);
        assertEq(protocol.weightedVote(epoch, 1), 0);
        assertEq(protocol.weightedVote(epoch, 2), power * 10_000);
        assertEq(protocol.epochVotedPower(epoch), power);
    }

    function test_Voting_RejectsAllocationSumsBelowAndAboveOneHundredPercent() external {
        uint16[5] memory allocations;
        allocations[0] = 9_999;
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ICakeProtocolTestTarget.InvalidVoteSum.selector, uint256(9_999)));
        protocol.castVote(allocations);

        allocations[0] = 10_001;
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ICakeProtocolTestTarget.InvalidVoteSum.selector, uint256(10_001)));
        protocol.castVote(allocations);
    }

    function testFuzz_Voting_TransfersAndVoteChurnCannotDuplicatePower(uint96 transferSeed) external {
        _deposit(alice, 1_000 * ONE_USDC);
        uint256 initialPower = protocol.balanceOf(alice);
        uint16[5] memory aliceVote;
        aliceVote[0] = 10_000;
        vm.prank(alice);
        protocol.castVote(aliceVote);

        uint256 moved = bound(transferSeed, 0, initialPower);
        vm.prank(alice);
        assertTrue(protocol.transfer(bob, moved));

        uint16[5] memory bobVote;
        bobVote[1] = 10_000;
        vm.prank(bob);
        protocol.castVote(bobVote);

        uint64 epoch = protocol.currentEpoch();
        assertEq(protocol.epochVotedPower(epoch), protocol.totalSupply());
        uint256 aggregate;
        for (uint8 i; i < 5; ++i) {
            aggregate += protocol.weightedVote(epoch, i);
        }
        assertEq(aggregate, protocol.totalSupply() * 10_000);

        vm.prank(alice);
        protocol.cancelVote();
        vm.prank(alice);
        protocol.castVote(aliceVote);
        assertEq(protocol.epochVotedPower(epoch), protocol.totalSupply());
    }

    function test_Voting_TimestampJumpIsolatesEpochs() external {
        _deposit(alice, 100 * ONE_USDC);
        uint16[5] memory allocations;
        allocations[0] = 10_000;
        vm.prank(alice);
        protocol.castVote(allocations);
        uint64 oldEpoch = protocol.currentEpoch();
        uint256 oldWeighted = protocol.weightedVote(oldEpoch, 0);

        vm.warp((uint256(oldEpoch) + 1) * protocol.EPOCH_DURATION());
        uint64 newEpoch = protocol.currentEpoch();
        assertEq(uint256(newEpoch), uint256(oldEpoch) + 1);
        assertEq(protocol.weightedVote(newEpoch, 0), 0);
        vm.prank(alice);
        protocol.castVote(allocations);
        assertEq(protocol.weightedVote(oldEpoch, 0), oldWeighted);
        assertEq(protocol.weightedVote(newEpoch, 0), oldWeighted);
    }

    function test_Voting_DepositWithoutExplicitVoteCannotAcquireDefaultEpochPower() external {
        assertEq(protocol.currentEpoch(), 0);
        _deposit(alice, 100 * ONE_USDC);
        assertEq(protocol.epochVotedPower(0), 0);
        for (uint8 i; i < 5; ++i) {
            assertEq(protocol.weightedVote(0, i), 0);
        }
    }
}
