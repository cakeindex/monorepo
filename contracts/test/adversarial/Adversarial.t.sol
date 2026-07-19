// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { ICakeProtocolTestTarget } from "../interfaces/ICakeProtocolTestTarget.sol";
import { ProtocolFixture } from "../utils/ProtocolFixture.sol";

contract AdversarialTest is ProtocolFixture {
    function test_Reentrancy_DepositCannotReenterAndOuterAccountingRollsBack() external {
        bytes memory callback = abi.encodeCall(protocol.deposit, (ONE_USDC, attacker));
        baseAsset.configureCallback(address(protocol), callback, false, true, true);
        uint256 attackerAssetsBefore = baseAsset.balanceOf(attacker);

        vm.prank(attacker);
        vm.expectRevert(ICakeProtocolTestTarget.TransferFailed.selector);
        protocol.deposit(100 * ONE_USDC, attacker);

        assertEq(protocol.totalSupply(), 0);
        assertEq(protocol.totalAssets(), 0);
        assertEq(baseAsset.balanceOf(attacker), attackerAssetsBefore);
    }

    function test_Reentrancy_RewardClaimCannotDoubleClaimAndCanRetrySafely() external {
        _deposit(alice, 100 * ONE_USDC);
        vm.prank(carol);
        protocol.fundRewards(100e18);
        bytes memory callback = abi.encodeCall(protocol.claimRewards, (attacker));
        rewardAsset.configureCallback(address(protocol), callback, true, false, true);

        vm.prank(alice);
        vm.expectRevert(ICakeProtocolTestTarget.TransferFailed.selector);
        protocol.claimRewards(alice);
        assertEq(protocol.claimableRewards(alice), 100e18);
        assertEq(protocol.totalRewardsClaimed(), 0);

        rewardAsset.configureCallback(address(0), bytes(""), false, false, false);
        vm.prank(alice);
        assertEq(protocol.claimRewards(alice), 100e18);
        assertEq(protocol.totalRewardsClaimed(), 100e18);
    }

    function testFuzz_DonationInflationRoundTripCannotProfitAttacker(uint96 donationSeed, uint96 victimSeed) external {
        uint256 donation = bound(donationSeed, 1, 1_000_000 * ONE_USDC);
        uint256 victimDeposit = bound(victimSeed, 1, 1_000_000 * ONE_USDC);
        uint256 initialBalance = baseAsset.balanceOf(attacker);

        _deposit(attacker, 1);
        vm.prank(attacker);
        assertTrue(baseAsset.transfer(address(protocol), donation));
        _deposit(bob, victimDeposit);

        uint256 attackerShares = protocol.balanceOf(attacker);
        vm.prank(attacker);
        uint256 recovered = protocol.redeem(attackerShares, attacker, attacker);
        uint256 spent = 1 + donation;
        assertLe(recovered, spent);
        assertLe(baseAsset.balanceOf(attacker), initialBalance);
        assertTrue(protocol.balanceOf(bob) != 0);
    }

    function test_StaleOracleReadBlocksPlanningBeforeAnyWriterAction() external {
        _deposit(alice, 1_000 * ONE_USDC);
        vm.warp(block.timestamp + protocol.oracleMaxAge() + 1);
        int256[5] memory sizes;
        sizes[0] = int256(ONE_CORE_UNIT);

        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(ICakeProtocolTestTarget.StaleOraclePrice.selector, uint256(0), uint256(1))
        );
        protocol.queueRebalance(sizes);
        assertEq(writer.submissionsLength(), 0);
    }

    function test_ManipulatedOrFutureOracleReadFailsClosed() external {
        _deposit(alice, 1_000 * ONE_USDC);
        int256[5] memory sizes;
        sizes[0] = int256(ONE_CORE_UNIT);

        oracle.setPrice(0, 2 * ONE_WAD, block.timestamp);
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(ICakeProtocolTestTarget.ManipulatedOraclePrice.selector, uint256(0), 2 * ONE_WAD)
        );
        protocol.queueRebalance(sizes);

        oracle.setPrice(0, ONE_WAD, block.timestamp + 1);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(ICakeProtocolTestTarget.InvalidOraclePrice.selector, uint256(0)));
        protocol.queueRebalance(sizes);
        assertEq(writer.submissionsLength(), 0);
    }

    function test_MalformedOracleResponsesEmptyShortLongAndRevertFailClosed() external {
        _deposit(alice, 1_000 * ONE_USDC);
        int256[5] memory sizes;
        sizes[0] = int256(ONE_CORE_UNIT);

        _expectMalformedOracle(sizes, bytes(""), 0);
        _expectMalformedOracle(sizes, hex"01", 1);
        _expectMalformedOracle(sizes, new bytes(96), 96);

        oracle.setRevertReads(true);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(ICakeProtocolTestTarget.OracleReadFailed.selector, uint256(0)));
        protocol.queueRebalance(sizes);
        assertEq(writer.submissionsLength(), 0);
    }

    function test_MalformedCoreReadCannotChangeFillAccounting() external {
        _deposit(alice, 1_000 * ONE_USDC);
        _queueSingleOrder(int256(ONE_CORE_UNIT));
        _executeQueuedPlan();
        writer.setMalformedRead(hex"01", true);

        vm.expectRevert(
            abi.encodeWithSelector(ICakeProtocolTestTarget.MalformedCoreRead.selector, uint256(0), uint256(1))
        );
        protocol.syncRebalance();
        assertEq(protocol.executedSize(0), int256(0));
        assertTrue(protocol.orderOpen(0));
    }

    function test_InsufficientVaultCollateralEmitsNoWriterAction() external {
        _deposit(alice, 10 * ONE_USDC);
        int256[5] memory sizes;
        sizes[0] = int256(9 * ONE_CORE_UNIT);
        vm.prank(keeper);
        vm.expectRevert(ICakeProtocolTestTarget.InsufficientCollateral.selector);
        protocol.queueRebalance(sizes);
        assertEq(writer.submissionsLength(), 0);
    }

    function test_InsolvencyCannotWrapOrCreateWithdrawalValue() external {
        uint256 shares = _deposit(alice, 100 * ONE_USDC);
        baseAsset.burn(address(protocol), protocol.totalAssets());
        assertEq(protocol.totalAssets(), 0);
        assertEq(protocol.previewRedeem(shares), 0);

        uint256 aliceBefore = baseAsset.balanceOf(alice);
        vm.prank(alice);
        assertEq(protocol.redeem(shares, alice, alice), 0);
        assertEq(baseAsset.balanceOf(alice), aliceBefore);
        assertEq(protocol.totalSupply(), 0);
    }

    function test_FalseReturningAssetTransferRevertsWithoutBurningShares() external {
        uint256 shares = _deposit(alice, 100 * ONE_USDC);
        baseAsset.configureFailure(true, false);

        vm.prank(alice);
        vm.expectRevert(ICakeProtocolTestTarget.TransferFailed.selector);
        protocol.redeem(shares, alice, alice);
        assertEq(protocol.balanceOf(alice), shares);
        assertEq(protocol.totalSupply(), shares);
    }

    function test_CompromisedGuardianCanPauseButCannotTradeOrMovePrincipal() external {
        _deposit(alice, 100 * ONE_USDC);
        uint256 principalBefore = protocol.totalAssets();

        vm.startPrank(guardian);
        protocol.pause();
        vm.expectRevert(ICakeProtocolTestTarget.Unauthorized.selector);
        protocol.setRoles(guardian, guardian);
        int256[5] memory sizes;
        sizes[0] = -int256(ONE_CORE_UNIT);
        vm.expectRevert(ICakeProtocolTestTarget.Unauthorized.selector);
        protocol.queueRebalance(sizes);
        vm.stopPrank();

        assertEq(protocol.totalAssets(), principalBefore);
        assertEq(writer.submissionsLength(), 0);
    }

    function test_MalformedOuterAbiRevertsInDispatcherWithoutQueueing() external {
        bytes memory malformedOuter = abi.encodePacked(bytes4(keccak256("sendRawAction(bytes)")), uint256(0x40));
        vm.prank(attacker);
        (bool ok,) = CORE_WRITER_ADDRESS.call(malformedOuter);
        assertFalse(ok);
        assertEq(writer.submissionsLength(), 0);
    }

    function _expectMalformedOracle(int256[5] memory sizes, bytes memory response, uint256 expectedLength) private {
        oracle.setRawResponse(0, response);
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(ICakeProtocolTestTarget.MalformedOracleRead.selector, uint256(0), expectedLength)
        );
        protocol.queueRebalance(sizes);
    }
}
