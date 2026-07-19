// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { CakeVaultTestBase } from "./CakeVaultTestBase.sol";
import { Vm } from "forge-std/Vm.sol";
import { CakeVault } from "../src/CakeVault.sol";

contract CakeVaultAsyncTest is CakeVaultTestBase {
    function testConcurrentRequestsSettleAtOneSnapshotAndClaim() public {
        _deposit(ALICE, 100 * USDC);
        _deposit(BOB, 100 * USDC);

        uint256 aliceRequest = _request(ALICE, 40 * CAKE, 40 * USDC);
        uint256 bobRequest = _request(BOB, 40 * CAKE, 40 * USDC);
        assertEq(vault.totalSupply(), 200 * CAKE, "escrow is not burned at request");
        assertEq(vault.totalPendingRequestShares(), 80 * CAKE, "pending shares");

        (uint256 scanned, uint256 settled) = vault.settleWithdrawalRequests(2);
        assertEq(scanned, 2, "two requests scanned");
        assertEq(settled, 2, "two requests settled");
        assertEq(_claimable(aliceRequest), 40 * USDC, "alice snapshot assets");
        assertEq(_claimable(bobRequest), 40 * USDC, "bob snapshot assets");
        assertEq(vault.withdrawalClaimLiability(), 80 * USDC, "claims reserved");
        assertEq(vault.accountedIdleAssets(), 120 * USDC, "claims excluded from idle");
        assertEq(vault.totalSupply(), 120 * CAKE, "shares burned only on settlement");

        uint256 aliceBefore = usdc.balanceOf(ALICE);
        vm.prank(ATTACKER);
        vault.claimWithdrawal(aliceRequest);
        assertEq(usdc.balanceOf(ALICE), aliceBefore + 40 * USDC, "fixed receiver paid");
        assertEq(_status(aliceRequest), CakeVault.RequestStatus.Claimed, "claimed state");

        vault.claimWithdrawal(bobRequest);
        assertEq(vault.withdrawalClaimLiability(), 0, "claim reserve cleared");
    }

    function testPendingRequestBearsLossBeforeSettlement() public {
        _deposit(ALICE, 100 * USDC);
        _report(100 * USDC, true, false);
        uint256 requestTimeQuote = vault.previewRedeem(100 * CAKE);
        uint256 requestId = _request(ALICE, 100 * CAKE, 50 * USDC);

        _report(0, true, false);
        vault.settleWithdrawalRequests(1);

        uint256 settledAssets = _claimable(requestId);
        assertEq(requestTimeQuote, 200 * USDC - 1, "request-time quote includes remote value");
        assertEq(settledAssets, 100 * USDC, "post-loss settlement quote");
        assertTrue(settledAssets < requestTimeQuote, "pending shares bear the loss");
        assertEq(vault.totalSupply(), 0, "shares burn after loss is known");
    }

    function testInsufficientIdleLeavesRequestPendingUntilCoreReceiptIsReconciled() public {
        _deposit(ALICE, 100 * USDC);
        _report(900 * USDC, true, false);
        assertEq(vault.maxWithdraw(ALICE), 100 * USDC, "remote NAV is not instant liquidity");
        uint256 requestId = _request(ALICE, 100 * CAKE, 900 * USDC);

        (uint256 scanned, uint256 settled) = vault.settleWithdrawalRequests(1);
        assertEq(scanned, 1, "head inspected");
        assertEq(settled, 1, "available idle settles one safe tranche");
        assertEq(
            _status(requestId), CakeVault.RequestStatus.PartiallySettled, "remainder stays pending"
        );
        assertTrue(_claimable(requestId) > 0, "partial claim is physically reserved");
        assertTrue(_claimable(requestId) <= 100 * USDC, "partial claim uses only idle assets");
        assertTrue(_remainingShares(requestId) < 100 * CAKE, "only settled shares burn");
        uint256 navAfterSettlement = vault.totalAssets();

        vm.prank(LIQUIDITY_MANAGER);
        vault.beginManagedLiquidityReturn(900 * USDC);
        _report(900 * USDC, false, true);
        usdc.mint(address(vault), 900 * USDC);
        vm.prank(LIQUIDITY_MANAGER);
        vault.recognizeManagedLiquidity(900 * USDC);
        assertEq(vault.totalAssets(), navAfterSettlement, "location change is NAV neutral");
        assertEq(vault.maxWithdraw(address(vault)), 0, "pricing remains locked mid-transfer");

        _report(0, true, false);
        (scanned, settled) = vault.settleWithdrawalRequests(1);
        assertEq(scanned, 1, "request rescanned");
        assertEq(settled, 1, "fully settled after reconciliation");
        assertEq(_status(requestId), CakeVault.RequestStatus.Claimable, "claimable state");
        assertTrue(_claimable(requestId) >= 999 * USDC, "full post-reconciliation value");
    }

    function testPartialCoreTransferNeverUnlocksOrChangesSharePrice() public {
        _deposit(ALICE, 100 * USDC);
        _report(100 * USDC, true, false);
        uint256 quoteBefore = vault.previewRedeem(100 * CAKE);

        vm.prank(LIQUIDITY_MANAGER);
        vault.beginManagedLiquidityReturn(100 * USDC);
        _report(100 * USDC, false, true);
        usdc.mint(address(vault), 30 * USDC);
        vm.prank(LIQUIDITY_MANAGER);
        vault.recognizeManagedLiquidity(30 * USDC);

        assertEq(vault.remoteManagedAssets(), 70 * USDC, "only receipt reclassified");
        assertEq(vault.accountedIdleAssets(), 130 * USDC, "partial receipt recognized");
        assertEq(vault.totalAssets(), 200 * USDC, "partial transfer cannot change NAV");
        assertEq(vault.previewRedeem(100 * CAKE), quoteBefore, "price unchanged");
        assertEq(vault.maxDeposit(ALICE), 0, "deposit locked during reconciliation");
        assertEq(vault.maxWithdraw(ALICE), 0, "withdraw locked during reconciliation");

        _report(70 * USDC, true, false);
        assertEq(vault.totalAssets(), 200 * USDC, "complete report counts each asset once");
        assertTrue(vault.maxWithdraw(ALICE) > 0, "complete report unlocks pricing");
    }

    function testExpiredAndOutOfSlippageRequestsCancelWithoutBlockingQueue() public {
        _deposit(ALICE, 100 * USDC);
        _deposit(BOB, 100 * USDC);

        vm.prank(ALICE);
        uint256 expired =
            vault.requestRedeem(10 * CAKE, ALICE, ALICE, 10 * USDC, uint48(block.timestamp + 1));
        uint256 impossible = _request(BOB, 10 * CAKE, 11 * USDC);
        vm.warp(block.timestamp + 2);

        (uint256 scanned, uint256 settled) = vault.settleWithdrawalRequests(2);
        assertEq(scanned, 2, "both blockers scanned");
        assertEq(settled, 0, "neither settled");
        assertEq(_status(expired), CakeVault.RequestStatus.Cancelled, "expired cancelled");
        assertEq(_status(impossible), CakeVault.RequestStatus.Cancelled, "slippage cancelled");
        assertEq(vault.balanceOf(ALICE), 100 * CAKE, "alice escrow returned");
        assertEq(vault.balanceOf(BOB), 100 * CAKE, "bob escrow returned");
        assertEq(vault.totalPendingRequestShares(), 0, "pending aggregate cleared");
    }

    function testOwnerCanCancelPendingRequestEvenWhenPaused() public {
        _deposit(ALICE, 10 * USDC);
        uint256 requestId = _request(ALICE, 5 * CAKE, 1);
        vm.prank(GUARDIAN);
        vault.tightenMode(CakeVault.Mode.Paused);

        vm.prank(ALICE);
        vault.cancelWithdrawalRequest(requestId);
        assertEq(_status(requestId), CakeVault.RequestStatus.Cancelled, "cancelled in pause");
        assertEq(vault.balanceOf(ALICE), 10 * CAKE, "shares returned in pause");
    }

    function testLargeHeadGetsASettlementTrancheBeforeSmallerRequest() public {
        _deposit(ALICE, 100 * USDC);
        _deposit(BOB, 100 * USDC);
        _report(800 * USDC, true, false);

        uint256 largeHead = _request(ALICE, 100 * CAKE, 400 * USDC);
        uint256 smallTail = _request(BOB, 10 * CAKE, 40 * USDC);
        (uint256 scanned, uint256 settled) = vault.settleWithdrawalRequests(2);

        assertEq(scanned, 2, "bounded window scanned");
        assertEq(settled, 1, "large head receives the available collateral");
        assertEq(
            _status(largeHead),
            CakeVault.RequestStatus.PartiallySettled,
            "large head makes progress"
        );
        assertEq(
            _status(smallTail), CakeVault.RequestStatus.Pending, "small tail cannot jump queue"
        );
        assertEq(vault.nextRequestToSettle(), smallTail, "next request retains the next epoch");
    }

    function testTerminalRequestTombstonesCannotHideLaterRequests() public {
        _deposit(ALICE, 100 * USDC);
        _deposit(BOB, 100 * USDC);
        _report(800 * USDC, true, false);
        uint256 largeHead = _request(ALICE, 20 * CAKE, 80 * USDC);

        for (uint256 i; i < 32; ++i) {
            uint256 tombstone = _request(BOB, 1 * CAKE, 1);
            vm.prank(BOB);
            vault.cancelWithdrawalRequest(tombstone);
        }
        uint256 victim = _request(BOB, 10 * CAKE, 40 * USDC);
        assertEq(vault.totalPendingRequestCount(), 2, "terminal requests leave pending queue");

        (uint256 scanned, uint256 settled) = vault.settleWithdrawalRequests(2);
        assertEq(scanned, 2, "only live requests scanned");
        assertEq(settled, 2, "live requests settle despite tombstones");
        assertEq(_status(largeHead), CakeVault.RequestStatus.Claimable, "live head settled");
        assertEq(_status(victim), CakeVault.RequestStatus.Claimable, "later victim reached");
    }

    function testLargeRequestCompletesAcrossEpochsWithoutSplitStarvation() public {
        CakeVault.Limits memory constrained = defaultLimits();
        constrained.instantWithdrawCapAssets = 100 * USDC;
        constrained.withdrawEpochDuration = 1 minutes;
        vault.setLimits(constrained);
        _deposit(ALICE, 300 * USDC);
        _deposit(BOB, 100 * USDC);

        uint256 largeHead = _request(ALICE, 150 * CAKE, 150 * USDC);
        uint256 splitTail = _request(BOB, 50 * CAKE, 50 * USDC);
        (uint256 scanned, uint256 settled) = vault.settleWithdrawalRequests(2);

        assertEq(scanned, 2, "each entry scanned once");
        assertEq(settled, 1, "first epoch reserves one large-request tranche");
        assertEq(_claimable(largeHead), 100 * USDC, "large request receives full epoch");
        assertEq(_remainingShares(largeHead), 50 * CAKE, "large request remainder retained");
        assertEq(_remainingMinAssets(largeHead), 50 * USDC, "minimum budget prorated exactly");
        assertEq(_status(splitTail), CakeVault.RequestStatus.Pending, "split tail cannot overtake");
        assertEq(vault.nextRequestToSettle(), splitTail, "next request keeps next-epoch priority");

        vm.warp(block.timestamp + 1 minutes);
        (scanned, settled) = vault.settleWithdrawalRequests(2);
        assertEq(scanned, 2, "both remainders scanned next epoch");
        assertEq(settled, 2, "large remainder then tail both settle");
        assertEq(_status(largeHead), CakeVault.RequestStatus.Claimable, "large request completed");
        assertEq(_status(splitTail), CakeVault.RequestStatus.Claimable, "tail completed afterward");
        assertEq(vault.withdrawalClaimLiability(), 200 * USDC, "all tranches fully reserved");
    }

    function testPartialSettlementUsesCapacityAtNonDivisibleSharePrice() public {
        CakeVault.Limits memory constrained = defaultLimits();
        constrained.instantWithdrawCapAssets = 1;
        constrained.minWithdrawAssets = 1;
        vault.setLimits(constrained);
        _deposit(ALICE, 1);
        _deposit(BOB, 1);
        _report(4, true, false);
        uint256 requestId = _request(ALICE, 1e12, 0);

        vm.recordLogs();
        (, uint256 settled) = vault.settleWithdrawalRequests(1);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(settled, 1, "non-divisible price still produces a tranche");
        assertEq(_claimable(requestId), 1, "full atomic capacity reserved");
        assertEq(
            _status(requestId), CakeVault.RequestStatus.PartiallySettled, "remainder remains live"
        );
        assertEq(vault.remainingInstantWithdrawCapacity(), 0, "capacity consumed exactly");
        assertTrue(
            _hasEvent(
                logs,
                keccak256(
                    "WithdrawalPartiallySettled(uint256,address,address,uint256,uint256,uint256,uint256)"
                ),
                address(vault)
            ),
            "partial settlement event"
        );
    }

    function testTightMinimumUsesAnExactlyProportionalTranche() public {
        CakeVault.Limits memory constrained = defaultLimits();
        constrained.instantWithdrawCapAssets = 5;
        constrained.minWithdrawAssets = 1;
        vault.setLimits(constrained);
        _deposit(ALICE, 5);
        // (totalAssets + 1) / (totalSupply + virtualShares) = 3 / 2 asset units
        // per atomic share unit. A 4-share request is therefore worth exactly 6 assets.
        _report(8_999_999_999_994, true, false);
        uint256 requestId = _request(ALICE, 4, 6);

        (, uint256 settled) = vault.settleWithdrawalRequests(1);

        assertEq(settled, 1, "aligned tranche settles without weakening minimum");
        assertEq(_claimable(requestId), 3, "two shares reserve three assets");
        assertEq(_remainingShares(requestId), 2, "exactly proportional shares remain");
        assertEq(_remainingMinAssets(requestId), 3, "half the minimum budget remains");
    }

    function testPartialSettlementCompletesSubMinimumInternalRemainder() public {
        CakeVault.Limits memory constrained = defaultLimits();
        constrained.instantWithdrawCapAssets = 9_500_000;
        constrained.minWithdrawAssets = 1 * USDC;
        constrained.withdrawEpochDuration = 1 minutes;
        vault.setLimits(constrained);
        _deposit(ALICE, 10 * USDC);
        uint256 requestId = _request(ALICE, 10 * CAKE, 10 * USDC);

        vault.settleWithdrawalRequests(1);
        assertEq(_claimable(requestId), 9_500_000, "first tranche uses the epoch capacity");
        assertEq(_remainingShares(requestId), 500_000_000_000_000_000, "share tail retained");
        assertEq(_remainingMinAssets(requestId), 500_000, "minimum budget remains executable");

        vm.warp(block.timestamp + 1 minutes);
        vault.settleWithdrawalRequests(1);
        assertEq(_status(requestId), CakeVault.RequestStatus.Claimable, "tail settles next epoch");
        assertEq(_claimable(requestId), 10 * USDC, "aggregate request enforces the minimum");
    }

    function testPartialThenOwnerCancelReturnsRemainderAndPreservesClaim() public {
        CakeVault.Limits memory constrained = defaultLimits();
        constrained.instantWithdrawCapAssets = 40 * USDC;
        vault.setLimits(constrained);
        _deposit(ALICE, 100 * USDC);
        uint256 requestId = _request(ALICE, 80 * CAKE, 80 * USDC);

        vault.settleWithdrawalRequests(1);
        assertEq(_status(requestId), CakeVault.RequestStatus.PartiallySettled, "partial state");
        assertEq(_claimable(requestId), 40 * USDC, "first tranche reserved");
        assertEq(_remainingShares(requestId), 40 * CAKE, "unburned remainder");

        vm.startPrank(ALICE);
        vm.expectPartialRevert(CakeVault.InvalidRequestStatus.selector);
        vault.claimWithdrawal(requestId);
        vault.cancelWithdrawalRequest(requestId);
        vm.stopPrank();

        assertEq(_status(requestId), CakeVault.RequestStatus.Claimable, "claim survives cancel");
        assertEq(vault.balanceOf(ALICE), 60 * CAKE, "only remaining shares returned");
        uint256 balanceBefore = usdc.balanceOf(ALICE);
        vault.claimWithdrawal(requestId);
        assertEq(usdc.balanceOf(ALICE), balanceBefore + 40 * USDC, "reserved tranche paid");
        assertEq(_claimable(requestId), 0, "claimed reserve is cleared from request state");
    }

    function testLossAfterPartialSettlementCancelsOnlyUnsafeRemainder() public {
        CakeVault.Limits memory constrained = defaultLimits();
        constrained.instantWithdrawCapAssets = 50 * USDC;
        vault.setLimits(constrained);
        _deposit(ALICE, 100 * USDC);
        _report(100 * USDC, true, false);
        uint256 requestId = _request(ALICE, 100 * CAKE, 150 * USDC);

        vault.settleWithdrawalRequests(1);
        uint256 reservedBeforeLoss = _claimable(requestId);
        uint256 remainingBeforeLoss = _remainingShares(requestId);
        assertEq(
            _status(requestId), CakeVault.RequestStatus.PartiallySettled, "first tranche settled"
        );

        _report(0, true, false);
        vault.settleWithdrawalRequests(1);

        assertEq(
            _status(requestId), CakeVault.RequestStatus.Claimable, "unsafe remainder cancelled"
        );
        assertEq(_claimable(requestId), reservedBeforeLoss, "settled tranche remains fixed");
        assertEq(vault.balanceOf(ALICE), remainingBeforeLoss, "only unburned shares returned");
        assertEq(vault.totalPendingRequestShares(), 0, "remainder leaves pending aggregate");
        assertEq(
            vault.withdrawalClaimLiability(), reservedBeforeLoss, "claim reserve remains protected"
        );
    }

    function testRequestDeadlineCannotIndefinitelyOccupyQueue() public {
        _deposit(ALICE, 10 * USDC);
        uint256 maximumDeadline = block.timestamp + 7 days;

        vm.startPrank(ALICE);
        vm.expectPartialRevert(CakeVault.DeadlineTooFar.selector);
        // casting to uint48 is safe because the test timestamp is fixed near one million seconds.
        // forge-lint: disable-next-line(unsafe-typecast)
        vault.requestRedeem(1 * CAKE, ALICE, ALICE, 1, uint48(maximumDeadline + 1));
        vm.stopPrank();
    }

    function testCompleteCoreReportCannotUnlockBeforeExactReceiptRecognition() public {
        _deposit(ALICE, 100 * USDC);
        _report(100 * USDC, true, false);

        vm.prank(LIQUIDITY_MANAGER);
        uint64 nonce = vault.beginManagedLiquidityReturn(50 * USDC);
        usdc.mint(address(vault), 50 * USDC);
        _publishTransferReport(50 * USDC, 50 * USDC, nonce, true, false);

        vm.expectPartialRevert(CakeVault.InvalidAccountingReport.selector);
        vault.checkpointAccounting();
        assertEq(vault.activeLiquidityTransferNonce(), nonce, "nonce remains locked");
        assertEq(vault.maxWithdraw(ALICE), 0, "cannot price before recognition");

        vm.prank(LIQUIDITY_MANAGER);
        vault.recognizeManagedLiquidity(50 * USDC);
        vault.checkpointAccounting();

        assertEq(vault.activeLiquidityTransferNonce(), 0, "nonce completed");
        assertEq(vault.lastSettledLiquidityTransferNonce(), nonce, "nonce finalized");
        assertEq(vault.totalAssets(), 200 * USDC, "receipt reclassification is NAV neutral");
        assertTrue(vault.maxWithdraw(ALICE) > 0, "pricing unlocks after exact recognition");
    }

    function testOwnerCanReplaceUnusableClaimReceiver() public {
        _deposit(ALICE, 10 * USDC);
        uint256 requestId = _request(ALICE, 5 * CAKE, 5 * USDC);
        vault.settleWithdrawalRequests(1);

        vm.prank(ALICE);
        vault.updateWithdrawalReceiver(requestId, BOB);
        uint256 bobBefore = usdc.balanceOf(BOB);
        vm.prank(ATTACKER);
        vault.claimWithdrawal(requestId);

        assertEq(usdc.balanceOf(BOB), bobBefore + 5 * USDC, "replacement receiver paid");
        assertEq(_status(requestId), CakeVault.RequestStatus.Claimed, "claim completed");
    }

    function testProtocolRequestSettlementAndClaimEventsAreEmitted() public {
        _deposit(ALICE, 10 * USDC);
        vm.recordLogs();
        uint256 requestId = _request(ALICE, 5 * CAKE, 5 * USDC);
        vault.settleWithdrawalRequests(1);
        vault.claimWithdrawal(requestId);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertTrue(
            _hasEvent(
                logs,
                keccak256("WithdrawalRequested(uint256,address,address,uint256,uint256,uint48)"),
                address(vault)
            ),
            "protocol request event"
        );
        assertTrue(
            _hasEvent(
                logs,
                keccak256("WithdrawalSettled(uint256,address,address,uint256,uint256)"),
                address(vault)
            ),
            "protocol settlement event"
        );
        assertTrue(
            _hasEvent(
                logs, keccak256("WithdrawalClaimed(uint256,address,uint256)"), address(vault)
            ),
            "protocol claim event"
        );
    }
}
