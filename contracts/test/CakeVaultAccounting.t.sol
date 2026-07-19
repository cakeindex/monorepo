// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { CakeVaultAccounting } from "../src/CakeVaultAccounting.sol";
import { FullMath } from "../src/libraries/FullMath.sol";
import { TestBase } from "./TestBase.sol";
import { CakeVaultAccountingHarness } from "./mocks/CakeVaultAccountingHarness.sol";
import { MockERC20 } from "./mocks/MockERC20.sol";
import { MockHyperCoreEquitySource } from "./mocks/MockHyperCoreEquitySource.sol";
import { MockMarketRegistry } from "./mocks/MockMarketRegistry.sol";

contract CakeVaultAccountingTest is TestBase {
    uint64 internal constant MAX_AGE = 60;
    address internal constant OWNER = address(0xA11CE);
    address internal constant ATTACKER = address(0xA77AC);
    address internal constant VICTIM = address(0xB0B);

    MockERC20 internal usdc;
    MockHyperCoreEquitySource internal source;
    MockMarketRegistry internal registry;
    CakeVaultAccountingHarness internal vault;

    function setUp() public {
        usdc = new MockERC20("USD Coin", "USDC", 6);
        source = new MockHyperCoreEquitySource();
        registry = new MockMarketRegistry();
        registry.addPerpDex(0);
        source.setL1Block(100);
        source.setSummary(0, 0, 0, 0, 0);
        vault = new CakeVaultAccountingHarness(address(usdc), source, registry, 0, 8, MAX_AGE);
        assertTrue(vault.refreshAccounting());
    }

    function testMixedDecimalsAndEveryEquityBucketCountedOnce() public {
        registry.addMarket(10, 0, 0);
        registry.addMarket(11, 0, 3);
        registry.addMarket(70_000, 0, 6);

        source.setPosition(10, 2, type(uint64).max, 99, 20, true);
        source.setMarkPrice(10, 30_000_000);
        source.setPosition(11, -1_250, 10_500_000, -123, 5, false);
        source.setMarkPrice(11, 8_400);
        source.setPosition(70_000, 123_456, 1, type(int64).max, 1, true);
        source.setMarkPrice(70_000, 12_345);

        // signed marked total = 60m - 10.5m + 1,524,064,320 = 1,573,564,320.
        source.setSummary(0, 3_573_564_320, type(uint64).max, type(uint64).max, 2_000_000_000);
        // Core USDC is 8 decimals and floors into EVM USDC-6. `hold` is a subset of total.
        source.setSpotBalance(8_012_345_678, 7_000_000_000, type(uint64).max);
        usdc.setBalance(address(vault), 25_000_000);

        assertTrue(vault.refreshAccounting());
        CakeVaultAccounting.RemoteSnapshot memory snapshot = vault.remoteSnapshot();
        assertEq(snapshot.equity, int256(3_653_687_776));
        assertEq(snapshot.marketCount, 3);
        assertEq(vault.totalAssets(), 3_678_687_776);

        vault.setRewardLiability(7_000_000);
        vault.setOtherLiability(3_000_000);
        assertEq(vault.totalAssets(), 3_668_687_776);
        assertFalse(vault.accountingHealthy());
        assertTrue(vault.refreshAccounting());
        assertTrue(vault.accountingHealthy());
    }

    function testLongProfitLossAndRealizationAreNotDoubleCounted() public {
        registry.addMarket(1, 0, 0);
        source.setPosition(1, 2, 80_000_000, 0, 1, false);

        source.setMarkPrice(1, 20_000_000);
        source.setSummary(0, 100_000_000, 0, 40_000_000, 60_000_000);
        assertTrue(vault.refreshAccounting());
        assertEq(vault.totalAssets(), 100_000_000);

        source.setMarkPrice(1, 30_000_000);
        source.setSummary(0, 120_000_000, 0, 60_000_000, 60_000_000);
        assertTrue(vault.refreshAccounting());
        assertEq(vault.totalAssets(), 120_000_000);

        source.setMarkPrice(1, 10_000_000);
        source.setSummary(0, 80_000_000, 0, 20_000_000, 60_000_000);
        assertTrue(vault.refreshAccounting());
        assertEq(vault.totalAssets(), 80_000_000);

        source.setPosition(1, 0, 0, 0, 1, false);
        source.setMarkPrice(1, 10_000_000);
        source.setSummary(0, 120_000_000, 0, 0, 120_000_000);
        assertTrue(vault.refreshAccounting());
        assertEq(vault.totalAssets(), 120_000_000);
    }

    function testShortProfitAndLossUseSignedMarkedNotional() public {
        registry.addMarket(2, 0, 0);
        source.setPosition(2, -2, 40_000_000, 0, 1, false);

        source.setMarkPrice(2, 20_000_000);
        source.setSummary(0, 100_000_000, 0, 40_000_000, 140_000_000);
        assertTrue(vault.refreshAccounting());
        assertEq(vault.totalAssets(), 100_000_000);

        source.setMarkPrice(2, 10_000_000);
        source.setSummary(0, 120_000_000, 0, 20_000_000, 140_000_000);
        assertTrue(vault.refreshAccounting());
        assertEq(vault.totalAssets(), 120_000_000);

        source.setMarkPrice(2, 30_000_000);
        source.setSummary(0, 80_000_000, 0, 60_000_000, 140_000_000);
        assertTrue(vault.refreshAccounting());
        assertEq(vault.totalAssets(), 80_000_000);
    }

    function testNegativeEquityAggregatesBeforeSaturating() public {
        source.setSummary(0, -10_000_000, 0, 0, -10_000_000);
        source.setSpotBalance(500_000_000, 0, 0); // +5 USDC after 8->6 normalization.
        usdc.setBalance(address(vault), 6_000_000);
        assertTrue(vault.refreshAccounting());
        assertEq(vault.totalAssets(), 1_000_000);

        vault.setOtherLiability(2_000_000);
        assertEq(vault.totalAssets(), 0);
    }

    function testInt64MinSizeDoesNotOverflowAbsoluteValue() public {
        registry.addMarket(70_001, 0, 6);
        source.setPosition(70_001, type(int64).min, 0, 0, 1, false);
        source.setMarkPrice(70_001, 1);
        source.setSummary(0, type(int64).min, 0, 0, 0);
        usdc.setBalance(address(vault), uint256(uint64(type(int64).max)) + 2);

        assertTrue(vault.refreshAccounting());
        assertEq(vault.totalAssets(), 1);
    }

    function testSpotNormalizationFloorsDustAndNeverAddsHold() public {
        source.setSpotBalance(99, 99, 0);
        assertTrue(vault.refreshAccounting());
        assertEq(vault.totalAssets(), 0);

        source.setSpotBalance(100, 100, 0);
        assertTrue(vault.refreshAccounting());
        assertEq(vault.totalAssets(), 1);

        source.setSpotBalance(123_456_789, 123_456_788, type(uint64).max);
        assertTrue(vault.refreshAccounting());
        assertEq(vault.totalAssets(), 1_234_567);
    }

    function testParityMismatchFailsAtomicallyAndKeepsLastGoodSnapshot() public {
        registry.addMarket(3, 0, 6);
        source.setPosition(3, 1_000_000, 0, 0, 1, false);
        source.setMarkPrice(3, 2_000_000);
        source.setSummary(0, 2_000_000_000_000, 0, 0, 0);
        assertTrue(vault.refreshAccounting());
        CakeVaultAccounting.RemoteSnapshot memory beforeFailure = vault.remoteSnapshot();

        source.setSummary(0, 2_000_000_000_001, 0, 0, 0);
        assertFalse(vault.refreshAccounting());
        CakeVaultAccounting.RemoteSnapshot memory afterFailure = vault.remoteSnapshot();
        assertEq(afterFailure.positionsDigest, beforeFailure.positionsDigest);
        assertEq(afterFailure.equity, beforeFailure.equity);
        assertTrue(vault.lastRefreshFailure() != bytes32(0));
        assertFalse(vault.accountingHealthy());
        _assertAllMaxMethodsZero();

        vm.warp(block.timestamp + MAX_AGE + 1);
        assertFalse(vault.accountingHealthy());
        assertEq(vault.maxDeposit(OWNER), 0);
    }

    function testRevertingAndMalformedReadsNeverReachTheCache() public {
        registry.addMarket(4, 0, 6);
        source.setPosition(4, 1, 0, 0, 1, false);
        source.setMarkPrice(4, 1);
        source.setSummary(0, 1, 0, 0, 0);
        assertTrue(vault.refreshAccounting());
        bytes32 goodDigest = vault.remoteSnapshot().positionsDigest;

        source.setFailures(false, false, false, false, false, true);
        assertFalse(vault.refreshAccounting());
        assertEq(vault.remoteSnapshot().positionsDigest, goodDigest);

        source.setFailures(true, false, false, false, false, false);
        assertFalse(vault.refreshAccounting());
        assertEq(vault.remoteSnapshot().positionsDigest, goodDigest);
        assertEq(vault.totalAssets(), 1);

        source.setFailures(false, false, false, false, false, false);
        assertTrue(vault.refreshAccounting());
        assertEq(vault.lastRefreshFailure(), bytes32(0));
    }

    function testInitialUnavailableReadLeavesVaultClosed() public {
        MockHyperCoreEquitySource unavailable = new MockHyperCoreEquitySource();
        unavailable.setFailures(true, false, false, false, false, false);
        CakeVaultAccountingHarness unopened =
            new CakeVaultAccountingHarness(address(usdc), unavailable, registry, 0, 8, MAX_AGE);
        assertFalse(unopened.refreshAccounting());
        assertFalse(unopened.accountingHealthy());
        assertEq(unopened.maxDeposit(OWNER), 0);
        assertEq(unopened.totalAssets(), 0);
    }

    function testLowGasRefreshCannotInvalidateLastGoodSnapshot() public {
        (bool success, bytes memory returnData) =
            address(vault).call{ gas: 1_000_000 }(abi.encodeCall(vault.refreshAccounting, ()));
        assertRevertSelector(
            success, returnData, CakeVaultAccounting.InsufficientRefreshGas.selector
        );
        assertTrue(vault.accountingHealthy());
    }

    function testZeroMarkInvalidDecimalsAndMalformedSpotFailClosed() public {
        registry.addMarket(5, 0, 6);
        source.setPosition(5, 0, 0, 0, 1, false);
        source.setMarkPrice(5, 0);
        assertFalse(vault.refreshAccounting());

        source.setMarkPrice(5, 1);
        source.setSpotBalance(10, 11, 0);
        assertFalse(vault.refreshAccounting());

        source.setSpotBalance(0, 0, 0);
        registry.addMarket(6, 0, 7);
        source.setMarkPrice(6, 1);
        assertFalse(vault.refreshAccounting());
    }

    function testDuplicateAndUnknownRegistryEntriesFailClosed() public {
        registry.addMarket(7, 0, 6);
        registry.addMarket(7, 0, 6);
        source.setMarkPrice(7, 1);
        assertFalse(vault.refreshAccounting());

        registry.clearMarkets();
        registry.addMarket(8, 99, 6);
        source.setMarkPrice(8, 1);
        assertFalse(vault.refreshAccounting());
    }

    function testRegistryMetadataMismatchAndStalenessCloseLimits() public {
        usdc.setBalance(address(vault), 10_000_000);
        vault.setSupply(10e18);
        vault.setShareBalance(OWNER, 10e18);
        assertTrue(vault.accountingHealthy());
        assertGt(vault.maxWithdraw(OWNER), 0);

        vm.warp(block.timestamp + MAX_AGE);
        assertTrue(vault.accountingHealthy());
        vm.warp(block.timestamp + 1);
        assertFalse(vault.accountingHealthy());
        _assertAllMaxMethodsZero();

        vm.warp(block.timestamp - MAX_AGE);
        registry.setMetadata(2, keccak256("CHANGED"));
        assertFalse(vault.accountingHealthy());
        _assertAllMaxMethodsZero();
    }

    function testUnavailableIdleBalanceReadExcludesOnlyIdleAndRecovers() public {
        source.setSummary(0, 100_000_000, 0, 0, 100_000_000);
        usdc.setBalance(address(vault), 50_000_000);
        assertTrue(vault.refreshAccounting());
        assertEq(vault.totalAssets(), 150_000_000);

        usdc.setBalanceReadReverts(true);
        assertEq(vault.totalAssets(), 100_000_000);
        assertFalse(vault.accountingHealthy());
        _assertAllMaxMethodsZero();

        usdc.setBalanceReadReverts(false);
        assertTrue(vault.accountingHealthy());
        assertEq(vault.totalAssets(), 150_000_000);
    }

    function testSourceChangesAreCachedButDonationsAreLive() public {
        source.setSummary(0, 10_000_000, 0, 0, 10_000_000);
        assertTrue(vault.refreshAccounting());
        assertEq(vault.totalAssets(), 10_000_000);

        source.setSummary(0, 20_000_000, 0, 0, 20_000_000);
        assertEq(vault.totalAssets(), 10_000_000);
        usdc.setBalance(address(vault), 3_000_000);
        assertEq(vault.totalAssets(), 13_000_000);
        assertTrue(vault.refreshAccounting());
        assertEq(vault.totalAssets(), 23_000_000);
    }

    function testOutboundPendingSettlementNeverDisappearsOrDoubles() public {
        usdc.setBalance(address(vault), 100_000_000);
        assertEq(vault.totalAssets(), 100_000_000);

        usdc.burn(address(vault), 25_000_000);
        vault.beginPendingSettlement(25_000_000, CakeVaultAccounting.SettlementDirection.EvmToCore);
        assertEq(vault.totalAssets(), 100_000_000);
        assertFalse(vault.accountingHealthy());
        assertFalse(vault.refreshAccounting());

        source.setSpotBalance(2_500_000_000, 0, 0);
        vault.finalizePendingSettlementAndRefresh();
        assertEq(vault.totalAssets(), 100_000_000);
        assertTrue(vault.accountingHealthy());
    }

    function testInboundPendingSettlementExcludesLaterLiveCredit() public {
        source.setSpotBalance(5_000_000_000, 0, 0);
        usdc.setBalance(address(vault), 10_000_000);
        assertTrue(vault.refreshAccounting());
        assertEq(vault.totalAssets(), 60_000_000);

        // Source debit is proven, but the last-good remote snapshot still contains the 20 USDC.
        vault.beginPendingSettlement(20_000_000, CakeVaultAccounting.SettlementDirection.CoreToEvm);
        assertEq(vault.totalAssets(), 40_000_000);
        source.setSpotBalance(3_000_000_000, 0, 0);
        usdc.mint(address(vault), 20_000_000);
        assertEq(vault.totalAssets(), 60_000_000);
        assertFalse(vault.accountingHealthy());

        vault.finalizePendingSettlementAndRefresh();
        assertEq(vault.totalAssets(), 60_000_000);
        assertTrue(vault.accountingHealthy());
    }

    function testRewardPaymentReducesIdleAndLiabilityTogether() public {
        usdc.setBalance(address(vault), 100_000_000);
        vault.setRewardLiability(20_000_000);
        assertEq(vault.totalAssets(), 80_000_000);
        assertTrue(vault.refreshAccounting());

        usdc.burn(address(vault), 20_000_000);
        vault.setRewardLiability(0);
        assertEq(vault.totalAssets(), 80_000_000);
        assertFalse(vault.accountingHealthy());
    }

    function testNegativeEquityEmptyVaultCannotConfiscateRecapitalization() public {
        source.setSummary(0, -100_000_000, 0, 0, -100_000_000);
        assertTrue(vault.refreshAccounting());
        assertEq(vault.totalAssets(), 0);
        assertEq(vault.maxDeposit(OWNER), 0);
        assertEq(vault.maxMint(OWNER), 0);

        (bool success, bytes memory returnData) =
            address(vault).call(abi.encodeCall(vault.requireDepositAccounting, (1_000_000, 1e18)));
        assertRevertSelector(success, returnData, CakeVaultAccounting.InsolventVault.selector);
    }

    function testZeroNetEquityWithExistingClaimsIsNotPristine() public {
        source.setSummary(0, 100_000_000, 0, 0, 100_000_000);
        vault.setRewardLiability(100_000_000);
        assertTrue(vault.refreshAccounting());
        assertEq(vault.totalAssets(), 0);
        assertEq(vault.maxDeposit(OWNER), 0);

        (bool success, bytes memory returnData) =
            address(vault).call(abi.encodeCall(vault.requireDepositAccounting, (1, 1e12)));
        assertRevertSelector(success, returnData, CakeVaultAccounting.InsolventVault.selector);
    }

    function testInitialConversionAndExactRoundingMatrix() public {
        assertEq(vault.convertToShares(1), 1e12);
        assertEq(vault.convertToShares(1_000_000), 1e18);
        assertEq(vault.previewMint(1), 1);

        vault.setSupply(1e12);
        vault.setShareBalance(OWNER, 1e12);
        usdc.setBalance(address(vault), 2);
        assertEq(vault.convertToShares(1), 666_666_666_666);
        assertEq(vault.previewDeposit(1), 666_666_666_666);
        assertEq(vault.previewWithdraw(1), 666_666_666_667);
        assertEq(vault.convertToAssets(1e12), 1);
        assertEq(vault.previewRedeem(1e12), 1);
        assertEq(vault.previewMint(1e12), 2);
        assertEq(vault.maxWithdraw(OWNER), 1);
        assertEq(vault.maxRedeem(OWNER), 1e12);
    }

    function testRemoteEquityIsNotAdvertisedAsImmediateLiquidity() public {
        source.setSummary(0, 100_000_000, 0, 0, 100_000_000);
        vault.setSupply(1e18);
        vault.setShareBalance(OWNER, 1e18);
        assertTrue(vault.refreshAccounting());
        assertEq(vault.totalAssets(), 100_000_000);
        assertEq(vault.maxWithdraw(OWNER), 0);
        assertEq(vault.maxRedeem(OWNER), 0);

        vm.prank(OWNER);
        (bool success, bytes memory returnData) =
            address(vault).call(abi.encodeCall(vault.redeem, (1e18, OWNER)));
        assertRevertSelector(
            success, returnData, CakeVaultAccounting.WithdrawalLimitExceeded.selector
        );

        usdc.setBalance(address(vault), 10_000_000);
        assertEq(vault.maxWithdraw(OWNER), 10_000_000);
        assertGt(vault.maxRedeem(OWNER), 0);
    }

    function testZeroAssetDustRedeemIsLimitedAndRejected() public {
        usdc.setBalance(address(vault), 1);
        vault.setSupply(1e18);
        vault.setShareBalance(OWNER, 1);
        assertEq(vault.previewRedeem(1), 0);
        assertEq(vault.maxRedeem(OWNER), 0);

        vm.prank(OWNER);
        (bool success, bytes memory returnData) =
            address(vault).call(abi.encodeCall(vault.redeem, (1, OWNER)));
        assertRevertSelector(success, returnData, CakeVaultAccounting.ZeroAssets.selector);
    }

    function testDonationAttackIsLossyForAttacker() public {
        usdc.setBalance(ATTACKER, 1_000_001);
        usdc.setBalance(VICTIM, 1_000_000);

        vm.prank(ATTACKER);
        usdc.approve(address(vault), type(uint256).max);
        vm.prank(VICTIM);
        usdc.approve(address(vault), type(uint256).max);
        vm.prank(ATTACKER);
        assertEq(vault.deposit(1, ATTACKER), 1e12);
        vm.prank(ATTACKER);
        usdc.transfer(address(vault), 1_000_000);

        vm.prank(VICTIM);
        uint256 victimShares = vault.deposit(1_000_000, VICTIM);
        assertEq(victimShares, 1_999_996_000_007);

        vm.prank(ATTACKER);
        uint256 attackerAssets = vault.redeem(1e12, ATTACKER);
        assertEq(attackerAssets, 500_001);
        assertLt(attackerAssets, 1_000_001);

        vm.prank(VICTIM);
        uint256 victimAssets = vault.redeem(victimShares, VICTIM);
        assertEq(victimAssets, 999_999);
    }

    function testZeroShareDepositRevertsBeforeTransfer() public {
        usdc.setBalance(ATTACKER, 2_000_000_000_001);
        usdc.setBalance(VICTIM, 1);
        vm.prank(ATTACKER);
        usdc.approve(address(vault), type(uint256).max);
        vm.prank(ATTACKER);
        vault.deposit(1, ATTACKER);
        vm.prank(ATTACKER);
        usdc.transfer(address(vault), 2_000_000_000_000);
        assertEq(vault.previewDeposit(1), 0);

        vm.prank(VICTIM);
        (bool success, bytes memory returnData) =
            address(vault).call(abi.encodeCall(vault.deposit, (1, VICTIM)));
        assertRevertSelector(success, returnData, CakeVaultAccounting.ZeroShares.selector);
        assertEq(usdc.balanceOf(VICTIM), 1);
    }

    function testVirtualSharesLeaveExpectedTailDust() public {
        usdc.setBalance(address(this), 2);
        usdc.approve(address(vault), type(uint256).max);
        vault.deposit(1, address(this));
        usdc.transfer(address(vault), 1);
        uint256 redeemed = vault.redeem(1e12, address(this));
        assertEq(redeemed, 1);
        assertEq(usdc.balanceOf(address(vault)), 1);
    }

    function testMaxMethodsRespectShareArithmeticBounds() public {
        uint256 maxDeposit_ = vault.maxDeposit(OWNER);
        uint256 maxMint_ = vault.maxMint(OWNER);
        assertEq(maxMint_, type(uint256).max - 1e12);
        assertLe(vault.previewDeposit(maxDeposit_), maxMint_);
        assertLe(vault.previewMint(maxMint_), type(uint256).max);

        usdc.setBalance(address(vault), 1);
        vault.setSupply(type(uint256).max - 1e12 + 1);
        _assertAllMaxMethodsZero();
        (bool guardSuccess, bytes memory guardReturnData) =
            address(vault).call(abi.encodeCall(vault.requireDepositAccounting, (1, 1)));
        assertRevertSelector(
            guardSuccess, guardReturnData, CakeVaultAccounting.DepositLimitExceeded.selector
        );
        (bool success, bytes memory returnData) =
            address(vault).call(abi.encodeCall(vault.convertToShares, (1)));
        assertRevertSelector(success, returnData, CakeVaultAccounting.ShareSupplyOverflow.selector);
    }

    function testFullPrecisionMaximumBoundary() public {
        uint256 safeAssets = type(uint256).max / 1e12;
        assertEq(vault.convertToShares(safeAssets), safeAssets * 1e12);

        (bool success, bytes memory returnData) =
            address(vault).call(abi.encodeCall(vault.convertToShares, (safeAssets + 1)));
        assertRevertSelector(success, returnData, FullMath.MulDivOverflow.selector);

        usdc.setBalance(address(vault), type(uint256).max);
        assertEq(vault.totalAssets(), type(uint256).max - 1);
    }

    function testFuzzConversionRoundTripsAndRounding(
        uint256 totalAssetSeed,
        uint256 supplySeed,
        uint256 assetInputSeed,
        uint256 shareInputSeed
    ) public {
        uint256 accountedAssets = bound(totalAssetSeed, 0, 1e24);
        uint256 supply = bound(supplySeed, 0, 1e30);
        uint256 assetInput = bound(assetInputSeed, 0, 1e24);
        uint256 shareInput = bound(shareInputSeed, 0, 1e30);
        usdc.setBalance(address(vault), accountedAssets);
        vault.setSupply(supply);

        uint256 floorShares = vault.convertToShares(assetInput);
        uint256 ceilShares = vault.previewWithdraw(assetInput);
        assertLe(floorShares, ceilShares);
        assertLe(ceilShares - floorShares, 1);
        assertLe(vault.convertToAssets(floorShares), assetInput);

        uint256 floorAssets = vault.convertToAssets(shareInput);
        uint256 ceilAssets = vault.previewMint(shareInput);
        assertLe(floorAssets, ceilAssets);
        assertLe(ceilAssets - floorAssets, 1);
        assertLe(vault.convertToShares(floorAssets), shareInput);
    }

    function testSixtyNineMarketsAreRejected() public {
        for (uint32 i; i < 69; ++i) {
            registry.addMarket(300_000 + i, 0, 6);
        }
        assertFalse(vault.refreshAccounting());
        assertEq(vault.remoteSnapshot().marketCount, 0);
    }

    function _assertAllMaxMethodsZero() internal view {
        assertEq(vault.maxDeposit(OWNER), 0);
        assertEq(vault.maxMint(OWNER), 0);
        assertEq(vault.maxWithdraw(OWNER), 0);
        assertEq(vault.maxRedeem(OWNER), 0);
    }
}
