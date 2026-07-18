// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { CakeVaultTestBase } from "./CakeVaultTestBase.sol";
import { CakeVault } from "../src/CakeVault.sol";
import { ICakeAccountingProvider } from "../src/interfaces/ICakeAccountingProvider.sol";
import { MockAccountingProvider } from "./mocks/MockAccountingProvider.sol";
import { MockUSDC } from "./mocks/MockUSDC.sol";

contract CakeVaultSecurityTest is CakeVaultTestBase {
    function testRewardLiabilityCanNeverFundAnotherHoldersWithdrawal() public {
        _deposit(ALICE, 100 * USDC);

        vm.prank(BOB);
        vault.fundRewardLiability(40 * USDC);
        assertEq(vault.totalAssets(), 100 * USDC, "rewards excluded from NAV");
        assertEq(vault.freeIdleAssets(), 100 * USDC, "rewards excluded from free idle");
        assertEq(vault.rewardLiability(), 40 * USDC, "reward liability recorded");

        vm.prank(ALICE);
        vault.redeem(100 * CAKE, ALICE, ALICE);
        assertEq(usdc.balanceOf(address(vault)), 40 * USDC, "reward cash remains");
        assertEq(vault.rewardLiability(), 40 * USDC, "reward liability remains");

        uint256 bobBefore = usdc.balanceOf(BOB);
        vm.prank(REWARD_MANAGER);
        vault.payRewardLiability(BOB, 40 * USDC);
        assertEq(usdc.balanceOf(BOB), bobBefore + 40 * USDC, "reward manager pays reserve");
        assertEq(vault.rewardLiability(), 0, "reward liability cleared");
    }

    function testWithdrawOnlyAndPausedModesHaveEmergencySemantics() public {
        _deposit(ALICE, 100 * USDC);
        uint256 claimRequest = _request(ALICE, 25 * CAKE, 25 * USDC);
        uint256 cancelRequest = _request(ALICE, 25 * CAKE, 1);

        vm.prank(GUARDIAN);
        vault.tightenMode(CakeVault.Mode.WithdrawOnly);
        assertEq(vault.maxDeposit(ALICE), 0, "withdraw-only max deposit");

        vm.startPrank(ALICE);
        vm.expectPartialRevert(CakeVault.InvalidModeTransition.selector);
        vault.deposit(1 * USDC, ALICE);
        vm.stopPrank();

        vault.settleWithdrawalRequests(1);
        assertEq(_status(claimRequest), CakeVault.RequestStatus.Claimable, "settles withdraw-only");

        vm.prank(GUARDIAN);
        vault.tightenMode(CakeVault.Mode.Paused);
        assertEq(vault.maxWithdraw(ALICE), 0, "paused max withdraw");

        vm.startPrank(ALICE);
        vm.expectPartialRevert(CakeVault.InvalidModeTransition.selector);
        vault.withdraw(1 * USDC, ALICE, ALICE);
        vm.expectPartialRevert(CakeVault.InvalidModeTransition.selector);
        vault.requestRedeem(1 * CAKE, ALICE, ALICE, 1, uint48(block.timestamp + 1));
        vault.cancelWithdrawalRequest(cancelRequest);
        vm.stopPrank();

        uint256 beforeClaim = usdc.balanceOf(ALICE);
        vm.prank(ATTACKER);
        vault.claimWithdrawal(claimRequest);
        assertEq(usdc.balanceOf(ALICE), beforeClaim + 25 * USDC, "claim works while paused");
        assertEq(_status(cancelRequest), CakeVault.RequestStatus.Cancelled, "cancel works paused");
    }

    function testStaleAndIncompleteAccountingDisablePriceSensitiveMutations() public {
        _deposit(ALICE, 10 * USDC);
        vm.warp(block.timestamp + 1 hours + 1);
        assertEq(vault.maxDeposit(ALICE), 0, "stale max deposit");
        assertEq(vault.maxWithdraw(ALICE), 0, "stale max withdraw");
        assertTrue(vault.previewRedeem(1 * CAKE) > 0, "preview remains informational");

        vm.startPrank(ALICE);
        vm.expectPartialRevert(CakeVault.StaleAccounting.selector);
        vault.deposit(1 * USDC, ALICE);
        vm.expectPartialRevert(CakeVault.StaleAccounting.selector);
        vault.withdraw(1 * USDC, ALICE, ALICE);
        vm.stopPrank();

        _report(0, true, false);
        assertTrue(vault.maxWithdraw(ALICE) > 0, "fresh report restores pricing");

        _report(999 * USDC, false, false);
        assertEq(vault.totalAssets(), 10 * USDC, "incomplete NAV ignored");
        assertEq(vault.maxWithdraw(ALICE), 0, "incomplete report locks pricing");

        _report(0, true, false);
        assertTrue(vault.maxWithdraw(ALICE) > 0, "complete report unlocks pricing");
    }

    function testFeeOnTransferAssetCannotUnderMintOrUnderpay() public {
        usdc.setFeeBasisPoints(100);
        vm.startPrank(ALICE);
        vm.expectPartialRevert(CakeVault.UnsupportedTransferBehavior.selector);
        vault.deposit(100 * USDC, ALICE);
        vm.stopPrank();
        assertEq(vault.totalSupply(), 0, "failed deposit cannot mint");
        assertEq(vault.totalAssets(), 0, "failed deposit cannot account assets");

        usdc.setFeeBasisPoints(0);
        _deposit(ALICE, 100 * USDC);
        usdc.setFeeBasisPoints(100);

        vm.startPrank(ALICE);
        vm.expectPartialRevert(CakeVault.UnsupportedTransferBehavior.selector);
        vault.redeem(100 * CAKE, ALICE, ALICE);
        vm.stopPrank();
        assertEq(vault.totalSupply(), 100 * CAKE, "failed payout cannot burn");
        assertEq(vault.totalAssets(), 100 * USDC, "failed payout cannot reduce NAV");
    }

    function testReentrantAssetCallbackCannotEnterLifecycle() public {
        bytes memory callback = abi.encodeCall(CakeVault.deposit, (1, ALICE));
        usdc.setCallback(address(vault), callback, true, false);

        _deposit(ALICE, 10 * USDC);

        assertTrue(!usdc.lastCallbackSucceeded(), "nested deposit must revert");
        assertEq(vault.totalSupply(), 10 * CAKE, "only outer deposit mints");
        assertEq(vault.totalAssets(), 10 * USDC, "only outer deposit accounts");
    }

    function testReentrantPayoutCallbackCannotEnterLifecycle() public {
        _deposit(ALICE, 10 * USDC);
        bytes memory callback = abi.encodeCall(CakeVault.withdraw, (1 * USDC, ALICE, ALICE));
        usdc.setCallback(address(vault), callback, false, true);

        vm.prank(ALICE);
        vault.withdraw(1 * USDC, ALICE, ALICE);

        assertTrue(!usdc.lastCallbackSucceeded(), "nested payout must revert");
        assertEq(vault.totalSupply(), 9 * CAKE, "only outer payout burns");
        assertEq(vault.totalAssets(), 9 * USDC, "only outer payout reduces NAV");
    }

    function testHyperEvmDeploymentRejectsNonCanonicalAsset() public {
        vm.chainId(vault.HYPEREVM_MAINNET_CHAIN_ID());
        vm.expectPartialRevert(CakeVault.InvalidAsset.selector);
        new CakeVault(
            address(usdc),
            accounting,
            address(this),
            GUARDIAN,
            LIQUIDITY_MANAGER,
            REWARD_MANAGER,
            defaultLimits()
        );
        vm.chainId(31_337);
    }

    function testAssetMustHaveSixDecimalsEvenOffProductionChain() public {
        MockUSDC wrongDecimals = new MockUSDC(18);
        vm.expectPartialRevert(CakeVault.InvalidAsset.selector);
        new CakeVault(
            address(wrongDecimals),
            accounting,
            address(this),
            GUARDIAN,
            LIQUIDITY_MANAGER,
            REWARD_MANAGER,
            defaultLimits()
        );
    }

    function testInitialAccountingSequenceMayBeZero() public {
        MockAccountingProvider zeroProvider = new MockAccountingProvider();
        zeroProvider.setAccounting(
            ICakeAccountingProvider.Accounting({
                settledRemoteAssets: 0,
                receivedTransferAssets: 0,
                sequence: 0,
                coreBlock: 0,
                transferNonce: 0,
                observedAt: uint48(block.timestamp),
                complete: true,
                transferInFlight: false
            })
        );
        CakeVault freshVault = new CakeVault(
            address(usdc),
            zeroProvider,
            address(this),
            GUARDIAN,
            LIQUIDITY_MANAGER,
            REWARD_MANAGER,
            defaultLimits()
        );

        freshVault.checkpointAccounting();

        assertEq(freshVault.lastAccountingSequence(), 0, "zero initial sequence accepted");
        assertTrue(freshVault.maxDeposit(ALICE) > 0, "initial complete report unlocks pricing");
    }

    function testGuardianCanOnlyTightenMode() public {
        vm.prank(GUARDIAN);
        vault.tightenMode(CakeVault.Mode.WithdrawOnly);

        vm.startPrank(GUARDIAN);
        vm.expectPartialRevert(CakeVault.InvalidModeTransition.selector);
        vault.tightenMode(CakeVault.Mode.Active);
        vm.expectPartialRevert(CakeVault.InvalidModeTransition.selector);
        vault.tightenMode(CakeVault.Mode.WithdrawOnly);
        vm.stopPrank();

        vault.setMode(CakeVault.Mode.Active);
        assertEq(uint256(vault.mode()), uint256(CakeVault.Mode.Active), "owner can restore mode");
    }

    function testLifecycleRejectsUncheckpointedProviderReport() public {
        _deposit(ALICE, 100 * USDC);
        _report(100 * USDC, true, false);
        assertEq(vault.previewRedeem(100 * CAKE), 200 * USDC - 1, "pre-loss quote");

        // Provider publishes the loss without a vault checkpoint. Views remain the cached quote,
        // but max* and every priced mutation disable themselves until an explicit checkpoint.
        _publishReport(0, true, false);
        assertEq(vault.maxWithdraw(ALICE), 0, "uncached provider update disables max view");

        vm.startPrank(ALICE);
        vm.expectPartialRevert(CakeVault.PricingUnavailable.selector);
        vault.redeem(100 * CAKE, ALICE, ALICE);
        vm.expectPartialRevert(CakeVault.PricingUnavailable.selector);
        vault.deposit(1 * USDC, ALICE);
        vm.stopPrank();
        assertEq(vault.lastAccountingSequence(), reportSequence - 1, "report remains unconsumed");

        vault.checkpointAccounting();
        assertEq(vault.previewRedeem(100 * CAKE), 100 * USDC, "post-loss checkpoint quote");
        vm.prank(ALICE);
        uint256 received = vault.redeem(100 * CAKE, ALICE, ALICE);
        assertEq(received, 100 * USDC, "redeem matches checkpointed preview");
        assertEq(vault.lastAccountingSequence(), reportSequence, "new report cached explicitly");
    }

    function testInstantWithdrawalCapCannotBeBypassedWithRepeatedCalls() public {
        CakeVault.Limits memory constrained = defaultLimits();
        constrained.instantWithdrawCapAssets = 2 * USDC;
        constrained.withdrawEpochDuration = 1 minutes;
        vault.setLimits(constrained);
        _deposit(ALICE, 10 * USDC);

        vm.prank(ALICE);
        vault.withdraw(1_500_000, ALICE, ALICE);
        assertEq(vault.maxWithdraw(ALICE), 500_000, "epoch capacity consumed");

        vm.startPrank(ALICE);
        vm.expectPartialRevert(CakeVault.ExceededMaximum.selector);
        vault.withdraw(1 * USDC, ALICE, ALICE);
        vm.stopPrank();

        uint256 asyncRequest = _request(ALICE, 1 * CAKE, 1 * USDC);
        (, uint256 settled) = vault.settleWithdrawalRequests(1);
        assertEq(settled, 1, "async settlement uses only the remaining epoch capacity");
        assertEq(
            _status(asyncRequest),
            CakeVault.RequestStatus.PartiallySettled,
            "async exit partially settles within the shared cap"
        );
        assertEq(
            vault.remainingInstantWithdrawCapacity(), 0, "async tranche consumes cap remainder"
        );

        vm.warp(block.timestamp + 1 minutes);
        assertEq(vault.remainingInstantWithdrawCapacity(), 2 * USDC, "next epoch resets cap");
    }
}
