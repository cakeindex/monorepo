// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { CakeVaultTestBase } from "./CakeVaultTestBase.sol";
import { Vm } from "forge-std/Vm.sol";
import { CakeVault } from "../src/CakeVault.sol";

contract CakeVaultLifecycleTest is CakeVaultTestBase {
    function testDepositMintWithdrawAndRedeemAreExact() public {
        uint256 aliceShares = _deposit(ALICE, 100 * USDC);
        assertEq(aliceShares, 100 * CAKE, "initial deposit shares");
        assertEq(vault.totalAssets(), 100 * USDC, "deposit NAV");
        assertEq(usdc.balanceOf(address(vault)), 100 * USDC, "deposit custody");

        vm.prank(BOB);
        uint256 mintAssets = vault.mint(50 * CAKE, BOB);
        assertEq(mintAssets, 50 * USDC, "mint assets");
        assertEq(vault.balanceOf(BOB), 50 * CAKE, "mint shares");

        vm.prank(ALICE);
        uint256 burnedForWithdraw = vault.withdraw(25 * USDC, ALICE, ALICE);
        assertEq(burnedForWithdraw, 25 * CAKE, "withdraw shares");

        vm.prank(ALICE);
        uint256 redeemedAssets = vault.redeem(25 * CAKE, ALICE, ALICE);
        assertEq(redeemedAssets, 25 * USDC, "redeem assets");
        assertEq(vault.totalSupply(), 100 * CAKE, "remaining supply");
        assertEq(vault.totalAssets(), 100 * USDC, "remaining NAV");
        assertEq(vault.accountedIdleAssets(), 100 * USDC, "remaining idle");
    }

    function testDelegatedWithdrawSpendsExactShareAllowance() public {
        _deposit(ALICE, 100 * USDC);
        vm.prank(ALICE);
        vault.approve(BOB, 30 * CAKE);

        vm.prank(BOB);
        uint256 shares = vault.withdraw(20 * USDC, BOB, ALICE);

        assertEq(shares, 20 * CAKE, "delegated shares");
        assertEq(vault.allowance(ALICE, BOB), 10 * CAKE, "remaining allowance");
        assertEq(usdc.balanceOf(BOB), 20_000_020 * USDC, "receiver paid");
    }

    function testDirectDonationCannotChangePriceOrFreeLiquidity() public {
        vm.prank(ATTACKER);
        assertTrue(usdc.transfer(address(vault), 1_000 * USDC), "donation transfer");

        assertEq(vault.totalAssets(), 0, "donation excluded before first deposit");
        assertEq(vault.freeIdleAssets(), 0, "donation is not free collateral");
        assertEq(vault.unaccountedAssetSurplus(), 1_000 * USDC, "donation tracked as surplus");

        uint256 aliceShares = _deposit(ALICE, 1 * USDC);
        uint256 bobShares = _deposit(BOB, 1 * USDC);
        assertEq(aliceShares, 1 * CAKE, "first depositor rate");
        assertEq(bobShares, aliceShares, "donation cannot dilute next depositor");
        assertEq(vault.convertToAssets(1 * CAKE), 1 * USDC, "price remains one");
        assertEq(vault.unaccountedAssetSurplus(), 1_000 * USDC, "surplus remains excluded");
    }

    function testPreviewFunctionsUseRequiredExactRounding() public {
        _deposit(ALICE, 3 * USDC);
        _report(1_234_567, true, false);

        uint256 assets = 777_777;
        uint256 shares = 888_888_888_888_888_888;
        uint256 supplyNumerator = vault.totalSupply() + vault.VIRTUAL_SHARES();
        uint256 assetDenominator = vault.totalAssets() + vault.VIRTUAL_ASSETS();

        uint256 sharesFloor = assets * supplyNumerator / assetDenominator;
        uint256 sharesCeil = _ceilDiv(assets * supplyNumerator, assetDenominator);
        uint256 assetsFloor = shares * assetDenominator / supplyNumerator;
        uint256 assetsCeil = _ceilDiv(shares * assetDenominator, supplyNumerator);

        assertEq(vault.convertToShares(assets), sharesFloor, "convert shares rounds down");
        assertEq(vault.previewDeposit(assets), sharesFloor, "deposit rounds down");
        assertEq(vault.previewWithdraw(assets), sharesCeil, "withdraw rounds up");
        assertEq(vault.convertToAssets(shares), assetsFloor, "convert assets rounds down");
        assertEq(vault.previewRedeem(shares), assetsFloor, "redeem rounds down");
        assertEq(vault.previewMint(shares), assetsCeil, "mint rounds up");
        assertTrue(sharesCeil > sharesFloor, "share rounding is observable");
        assertTrue(assetsCeil > assetsFloor, "asset rounding is observable");
    }

    function testCapsMinimumsSlippageAndDeadlines() public {
        CakeVault.Limits memory constrained = defaultLimits();
        constrained.depositCapAssets = 10 * USDC;
        constrained.minDepositAssets = 1 * USDC;
        constrained.minWithdrawAssets = 500_000;
        constrained.instantWithdrawCapAssets = 2 * USDC;
        vault.setLimits(constrained);

        _deposit(ALICE, 9 * USDC);
        assertEq(vault.maxDeposit(ALICE), 1 * USDC, "deposit cap remainder");
        assertEq(vault.maxWithdraw(ALICE), 2 * USDC, "instant withdrawal cap");

        vm.startPrank(ALICE);
        vm.expectPartialRevert(CakeVault.AmountBelowMinimum.selector);
        vault.deposit(999_999, ALICE);

        vm.expectPartialRevert(CakeVault.ExceededMaximum.selector);
        vault.deposit(2 * USDC, ALICE);

        vm.expectPartialRevert(CakeVault.DeadlineExpired.selector);
        vault.depositWithBounds(1 * USDC, ALICE, 0, block.timestamp - 1);

        uint256 quotedDeposit = vault.previewDeposit(1 * USDC);
        vm.expectPartialRevert(CakeVault.SlippageExceeded.selector);
        vault.depositWithBounds(1 * USDC, ALICE, quotedDeposit + 1, block.timestamp);

        uint256 quotedWithdraw = vault.previewWithdraw(1 * USDC);
        vm.expectPartialRevert(CakeVault.SlippageExceeded.selector);
        vault.withdrawWithBounds(1 * USDC, ALICE, ALICE, quotedWithdraw - 1, block.timestamp);
        vm.stopPrank();
    }

    function testMintRespectsAssetCapAfterRounding() public {
        CakeVault.Limits memory constrained = defaultLimits();
        constrained.depositCapAssets = 10 * USDC + 1;
        vault.setLimits(constrained);
        _deposit(ALICE, 3 * USDC);
        _report(1, true, false);

        uint256 maximumShares = vault.maxMint(BOB);
        uint256 requiredAssets = vault.previewMint(maximumShares);
        assertTrue(requiredAssets <= vault.maxDeposit(BOB), "max mint fits cap");

        vm.prank(BOB);
        vault.mint(maximumShares, BOB);
        assertTrue(vault.totalAssets() <= constrained.depositCapAssets, "cap cannot round over");
    }

    function testMaxDepositIsZeroWhenCapRemainderIsBelowProtocolMinimum() public {
        CakeVault.Limits memory constrained = defaultLimits();
        constrained.depositCapAssets = 10 * USDC;
        constrained.minDepositAssets = 2 * USDC;
        vault.setLimits(constrained);
        _deposit(ALICE, 9 * USDC);

        assertEq(vault.maxDeposit(BOB), 0, "unusable cap remainder");
        assertEq(vault.maxMint(BOB), 0, "unusable mint remainder");
    }

    function testMaxDepositIsZeroWhenCapRemainderCannotMintOneShareUnit() public {
        _deposit(ALICE, 1);
        uint256 remoteAssets = 1e30;
        CakeVault.Limits memory constrained = defaultLimits();
        constrained.depositCapAssets = remoteAssets + 101;
        vault.setLimits(constrained);
        _report(remoteAssets, true, false);

        assertEq(vault.previewDeposit(100), 0, "cap remainder rounds to zero shares");
        assertEq(vault.maxDeposit(BOB), 0, "zero-share deposit not advertised");
        assertEq(vault.maxMint(BOB), 0, "zero-share mint not advertised");
    }

    function testMaxRedeemIncludesAllSharesThatRoundToAvailableAssets() public {
        _deposit(ALICE, 1);
        _report(2, true, false);

        uint256 maximum = vault.maxRedeem(ALICE);
        assertEq(maximum, 1e12 - 1, "exact inverse of floor redeem");
        assertEq(vault.previewRedeem(maximum), 1, "maximum fits one idle asset unit");
        assertEq(vault.previewRedeem(maximum + 1), 2, "next share exceeds idle liquidity");

        vm.prank(ALICE);
        uint256 assets = vault.redeem(maximum, ALICE, ALICE);
        assertEq(assets, 1, "all safely redeemable shares accepted");
    }

    function testMaxFunctionsNeverAdvertiseRejectedVaultAddressesOrEscrow() public {
        _deposit(ALICE, 10 * USDC);
        _request(ALICE, 5 * CAKE, 1);

        assertEq(vault.maxDeposit(address(vault)), 0, "vault cannot receive deposits");
        assertEq(vault.maxMint(address(vault)), 0, "vault cannot receive mints");
        assertEq(vault.maxWithdraw(address(vault)), 0, "escrow cannot instant-withdraw");
        assertEq(vault.maxRedeem(address(vault)), 0, "escrow cannot instant-redeem");
    }

    function testExtremeCapsCannotOverflowMaximumViewsOrShareSupply() public {
        CakeVault.Limits memory extreme = defaultLimits();
        extreme.depositCapAssets = type(uint256).max - 1;
        vault.setLimits(extreme);

        uint256 virtualShares = vault.VIRTUAL_SHARES();
        uint256 quotient = type(uint256).max / virtualShares;
        uint256 expectedDeposit = quotient - 1;
        uint256 maximumSupply = type(uint256).max - virtualShares;

        assertEq(vault.maxDeposit(ALICE), expectedDeposit, "deposit maximum is overflow-safe");
        assertEq(vault.maxMint(ALICE), maximumSupply, "mint can consume exact share headroom");
        assertTrue(
            vault.previewDeposit(expectedDeposit) <= maximumSupply, "advertised deposit fits supply"
        );
        assertTrue(
            vault.previewDeposit(expectedDeposit + 1) > maximumSupply,
            "next deposit would exceed supply headroom"
        );

        usdc.mint(ALICE, expectedDeposit);
        _deposit(ALICE, expectedDeposit);
        assertEq(vault.maxDeposit(BOB), 0, "deposit lattice cannot overmint residual headroom");

        uint256 residualShares = maximumSupply - vault.totalSupply();
        assertEq(vault.maxMint(BOB), residualShares, "mint exposes exact residual headroom");
        vm.prank(BOB);
        vault.mint(residualShares, BOB);

        assertEq(vault.totalSupply(), maximumSupply, "virtual-share addition remains safe");
        assertEq(vault.maxDeposit(ALICE), 0, "no deposit headroom remains");
        assertEq(vault.maxMint(ALICE), 0, "no mint headroom remains");
        assertTrue(vault.previewRedeem(1) <= vault.totalAssets(), "previews remain callable");
    }

    function testMintAndRedeemBoundsAndDeadlines() public {
        _deposit(ALICE, 10 * USDC);
        uint256 mintAssets = vault.previewMint(1 * CAKE);

        vm.startPrank(BOB);
        vm.expectPartialRevert(CakeVault.SlippageExceeded.selector);
        vault.mintWithBounds(1 * CAKE, BOB, mintAssets - 1, block.timestamp);
        vm.expectPartialRevert(CakeVault.DeadlineExpired.selector);
        vault.mintWithBounds(1 * CAKE, BOB, mintAssets, block.timestamp - 1);
        vm.stopPrank();

        uint256 redeemAssets = vault.previewRedeem(1 * CAKE);
        vm.startPrank(ALICE);
        vm.expectPartialRevert(CakeVault.SlippageExceeded.selector);
        vault.redeemWithBounds(1 * CAKE, ALICE, ALICE, redeemAssets + 1, block.timestamp);
        vm.expectPartialRevert(CakeVault.DeadlineExpired.selector);
        vault.redeemWithBounds(1 * CAKE, ALICE, ALICE, redeemAssets, block.timestamp - 1);
        vm.stopPrank();
    }

    function testFuzzInitialDepositAndRedeemConserveAssets(uint96 seed) public {
        uint256 assets = 1 + uint256(seed) % (1_000 * USDC);
        uint256 shares = _deposit(ALICE, assets);

        vm.prank(ALICE);
        uint256 returnedAssets = vault.redeem(shares, ALICE, ALICE);
        assertEq(returnedAssets, assets, "initial-rate round trip");
        assertEq(vault.totalSupply(), 0, "round-trip supply");
        assertEq(vault.totalAssets(), 0, "round-trip NAV");
    }

    function testStandardLifecycleEventsAreEmitted() public {
        vm.recordLogs();
        _deposit(ALICE, 10 * USDC);
        vm.prank(ALICE);
        vault.withdraw(1 * USDC, ALICE, ALICE);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertTrue(
            _hasEvent(logs, keccak256("Deposit(address,address,uint256,uint256)"), address(vault)),
            "standard Deposit event"
        );
        assertTrue(
            _hasEvent(
                logs, keccak256("Withdraw(address,address,address,uint256,uint256)"), address(vault)
            ),
            "standard Withdraw event"
        );
    }
}
