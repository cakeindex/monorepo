// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { CanonicalAssets } from "../src/generated/CanonicalAssets.sol";
import { AssetRegistry } from "../src/registry/AssetRegistry.sol";
import { AssetRegistryTypes as T } from "../src/registry/AssetRegistryTypes.sol";
import { CakeAssetRegistry } from "../src/registry/CakeAssetRegistry.sol";
import { TestBase } from "./TestBase.sol";

contract AssetRegistryHarness is AssetRegistry {
    constructor(bytes32 expectedRoot, T.AssetInit[] memory initialAssets)
        AssetRegistry(
            address(0xA11CE),
            999,
            48 hours,
            "xyz",
            "xyz:",
            1,
            102,
            0,
            expectedRoot,
            bytes32(uint256(1)),
            initialAssets
        )
    { }
}

contract AssetRegistryTest is TestBase {
    address private constant ADMIN = address(0xA11CE);
    // Separately reviewed golden value: regeneration alone must not silently update this test.
    bytes32 private constant REVIEWED_MANIFEST_ROOT =
        0xcb9e0585016d90adac58defd8a6c3a4612286dd51172d12599e41e891307fa74;

    CakeAssetRegistry private registry;

    function setUp() public {
        vm.chainId(999);
        vm.warp(1_000_000);
        registry = new CakeAssetRegistry(ADMIN);
    }

    function testCanonicalRegistryContainsEveryExactManifestRow() public view {
        T.AssetInit[] memory expected = CanonicalAssets.all();
        assertEq(registry.assetCount(), 68, "asset count");
        assertEq(registry.manifestRoot(), REVIEWED_MANIFEST_ROOT, "reviewed manifest root");
        assertEq(registry.manifestRoot(), CanonicalAssets.MANIFEST_ROOT, "manifest root");
        assertEq(registry.dexName(), CanonicalAssets.DEX_NAME, "DEX name");
        assertEq(registry.collateralToken(), CanonicalAssets.COLLATERAL_TOKEN, "collateral token");
        assertEq(
            registry.sourceMetadataSha256(),
            CanonicalAssets.SOURCE_METADATA_SHA256,
            "source metadata hash"
        );

        for (uint16 id; id < expected.length; ++id) {
            T.AssetInit memory wanted = expected[id];
            T.Asset memory actual = registry.getAsset(id);
            assertEq(actual.id, wanted.id, "stable id");
            assertEq(uint8(actual.layer), wanted.layer, "layer");
            assertEq(actual.perpDexIndex, wanted.perpDexIndex, "perp dex index");
            assertEq(actual.perpIndex, wanted.perpIndex, "metadata perp index");
            assertEq(actual.readPerpIndex, wanted.readPerpIndex, "L1Read perp index");
            assertEq(actual.actionAssetId, 110_000 + wanted.perpIndex, "action asset id");
            assertEq(actual.marginTableId, wanted.marginTableId, "margin table");
            assertEq(actual.sizeDecimals, wanted.sizeDecimals, "size decimals");
            assertEq(actual.maxPriceDecimals, wanted.maxPriceDecimals, "price decimals");
            assertEq(actual.venueMaxLeverage, wanted.venueMaxLeverage, "venue leverage");
            assertEq(uint8(actual.marginMode), wanted.marginMode, "margin mode");
            assertTrue(actual.onlyIsolated == wanted.onlyIsolated, "isolated market");
            assertTrue(actual.isDelisted == wanted.isDelisted, "delisted state");
            assertEq(actual.displayName, wanted.displayName, "display name");
            assertEq(actual.symbol, wanted.symbol, "symbol");
            assertEq(actual.venueSymbol, wanted.venueSymbol, "venue symbol");
            assertEq(actual.targetWeightBps, wanted.targetWeightBps, "target weight");
            _assertRiskEq(actual.risk, wanted.risk);
            assertEq(registry.idForSymbol(wanted.symbol), id, "symbol lookup");
            assertEq(registry.idForVenueSymbol(wanted.venueSymbol), id, "venue lookup");
            assertEq(registry.idForPerpIndex(wanted.perpIndex), id, "perp lookup");
            assertEq(registry.idForReadPerpIndex(wanted.readPerpIndex), id, "L1Read perp lookup");
            assertEq(registry.actionAssetId(id), actual.actionAssetId, "action getter");
        }
    }

    function testLayerCountsAndInitialExposureTotals() public view {
        uint16[5] memory counts;
        for (uint16 id; id < registry.assetCount(); ++id) {
            counts[uint8(registry.getAsset(id).layer)] += 1;
        }
        assertEq(counts[0], 6, "energy count");
        assertEq(counts[1], 21, "chips count");
        assertEq(counts[2], 18, "infrastructure count");
        assertEq(counts[3], 9, "models count");
        assertEq(counts[4], 14, "applications count");

        (uint64 gross, int64 net) = registry.totalExposureBps();
        assertEq(gross, 10_000, "initial gross");
        assertEq(net, 10_000, "initial net");
        for (uint8 layer; layer < 5; ++layer) {
            (uint64 layerGross, int64 layerNet) = registry.layerExposureBps(layer);
            assertEq(layerGross, 2000, "layer gross");
            assertEq(layerNet, 2000, "layer net");
        }
    }

    function testNvdaDistinguishesAllThreeHyperCoreIndexes() public view {
        uint16 id = registry.idForSymbol("NVDA");
        T.Asset memory nvda = registry.getAsset(id);
        assertEq(nvda.perpIndex, 2, "NVDA metadata perp index");
        assertEq(nvda.readPerpIndex, 10_002, "NVDA L1Read index");
        assertEq(nvda.actionAssetId, 110_002, "NVDA CoreWriter/API ID");
    }

    function testTargetUpdateIsDelayedAtomicAndTracksSignedExposure() public {
        int32[] memory weights = new int32[](68);
        weights[0] = 500;
        weights[1] = -200;
        bytes32 salt = keccak256("signed-targets");

        vm.prank(ADMIN);
        bytes32 operation = registry.scheduleTargetWeights(weights, salt);
        vm.expectPartialRevert(AssetRegistry.OperationNotReady.selector);
        registry.executeTargetWeights(weights, salt);

        vm.warp(block.timestamp + registry.updateDelay());
        registry.executeTargetWeights(weights, salt);
        assertEq(registry.pendingTargetOperation(), bytes32(0), "target operation cleared");
        assertEq(registry.targetWeightBps(0), 500, "long target");
        assertEq(registry.targetWeightBps(1), -200, "short target");
        (uint64 gross, int64 net) = registry.totalExposureBps();
        assertEq(gross, 700, "signed gross");
        assertEq(net, 300, "signed net");
        (uint64 energyGross, int64 energyNet) = registry.layerExposureBps(0);
        assertEq(energyGross, 700, "signed layer gross");
        assertEq(energyNet, 300, "signed layer net");
        assertTrue(operation != bytes32(0), "operation id");
    }

    function testRiskUpdateIsBoundedDelayedAndPermissionlessToExecute() public {
        T.RiskParameters memory next = registry.getAsset(0).risk;
        next.maxAbsWeightBps = 900;
        next.maxSlippageBps = 50;
        bytes32 salt = keccak256("risk-update");

        vm.prank(ADMIN);
        bytes32 operation = registry.scheduleRiskUpdate(0, next, salt);
        vm.warp(block.timestamp + registry.updateDelay());
        registry.executeRiskUpdate(0, next, salt);

        _assertRiskEq(registry.getAsset(0).risk, next);
        (uint48 executeAfter,,) = registry.pendingOperations(operation);
        assertEq(executeAfter, 0, "risk operation consumed");
    }

    function testOnlyAdminCanScheduleOrCancel() public {
        int32[] memory weights = new int32[](68);
        vm.expectPartialRevert(AssetRegistry.Unauthorized.selector);
        registry.scheduleTargetWeights(weights, keccak256("unauthorized"));

        vm.prank(ADMIN);
        bytes32 operation = registry.scheduleTargetWeights(weights, keccak256("authorized"));
        vm.expectPartialRevert(AssetRegistry.Unauthorized.selector);
        registry.cancelOperation(operation);

        vm.prank(ADMIN);
        registry.cancelOperation(operation);
        assertEq(registry.pendingTargetOperation(), bytes32(0), "cancel clears pointer");
    }

    function testExpiredAndSupersededOperationsCannotExecute() public {
        int32[] memory first = new int32[](68);
        first[0] = 100;
        int32[] memory second = new int32[](68);
        second[0] = 200;

        vm.prank(ADMIN);
        registry.scheduleTargetWeights(first, keccak256("first"));
        vm.prank(ADMIN);
        registry.scheduleTargetWeights(second, keccak256("second"));
        vm.warp(block.timestamp + registry.updateDelay());
        vm.expectPartialRevert(AssetRegistry.StaleOperation.selector);
        registry.executeTargetWeights(first, keccak256("first"));

        vm.warp(block.timestamp + registry.EXECUTION_WINDOW() + 1);
        vm.expectPartialRevert(AssetRegistry.OperationExpired.selector);
        registry.executeTargetWeights(second, keccak256("second"));
    }

    function testRejectsDuplicateSymbols() public {
        T.AssetInit[] memory rows = _validRows();
        rows[1].symbol = rows[0].symbol;
        rows[1].venueSymbol = rows[0].venueSymbol;
        vm.expectPartialRevert(AssetRegistry.DuplicateSymbol.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);
    }

    function testRejectsDuplicateDisplayNames() public {
        T.AssetInit[] memory rows = _validRows();
        rows[1].displayName = rows[0].displayName;
        vm.expectPartialRevert(AssetRegistry.DuplicateDisplayName.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);
    }

    function testRejectsDuplicatePerpIndexes() public {
        T.AssetInit[] memory rows = _validRows();
        rows[1].perpIndex = rows[0].perpIndex;
        rows[1].readPerpIndex = rows[0].readPerpIndex;
        vm.expectPartialRevert(AssetRegistry.DuplicatePerpIndex.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);
    }

    function testRejectsInvalidLayer() public {
        T.AssetInit[] memory rows = _validRows();
        rows[0].layer = 5;
        vm.expectPartialRevert(AssetRegistry.InvalidLayer.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);
    }

    function testRejectsDelistedOrMalformedMarkets() public {
        T.AssetInit[] memory rows = _validRows();
        rows[0].isDelisted = true;
        vm.expectPartialRevert(AssetRegistry.DelistedMarket.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);

        rows = _validRows();
        rows[0].maxPriceDecimals = 1;
        vm.expectPartialRevert(AssetRegistry.InvalidDecimals.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);

        rows = _validRows();
        rows[0].readPerpIndex = 0;
        vm.expectPartialRevert(AssetRegistry.InvalidReadPerpIndex.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);

        rows = _validRows();
        rows[0].perpIndex = 102;
        rows[0].readPerpIndex = 10_102;
        vm.expectPartialRevert(AssetRegistry.InvalidPerpIndex.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);

        rows = _validRows();
        rows[0].marginMode = uint8(T.MarginMode.CROSS);
        vm.expectPartialRevert(AssetRegistry.InvalidMarginConfiguration.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);

        rows = _validRows();
        rows[0].marginTableId = 0;
        vm.expectPartialRevert(AssetRegistry.InvalidMarginConfiguration.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);
    }

    function testRejectsUnsafeLeverageBands() public {
        T.AssetInit[] memory rows = _validRows();
        rows[0].risk.minLeverageBps = 30_000;
        rows[0].risk.maxLeverageBps = 20_000;
        vm.expectPartialRevert(AssetRegistry.InvalidLeverageBand.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);

        rows = _validRows();
        rows[0].risk.minLeverageBps = 10_000;
        rows[0].risk.maxLeverageBps = 10_001;
        vm.expectPartialRevert(AssetRegistry.InvalidLeverageBand.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);

        rows = _validRows();
        rows[0].venueMaxLeverage = 0;
        vm.expectPartialRevert(AssetRegistry.InvalidLeverageBand.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);
    }

    function testRejectsNonDeterministicOrderingAndWrongStableId() public {
        T.AssetInit[] memory rows = _validRows();
        rows[0].symbol = "BBB";
        rows[0].venueSymbol = "xyz:BBB";
        rows[1].symbol = "AAA";
        rows[1].venueSymbol = "xyz:AAA";
        vm.expectPartialRevert(AssetRegistry.NonDeterministicOrder.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);

        rows = _validRows();
        rows[1].id = 2;
        vm.expectPartialRevert(AssetRegistry.IncorrectAssetId.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);
    }

    function testRejectsUnsupportedChainAndUnreviewedManifest() public {
        vm.chainId(998);
        vm.expectPartialRevert(AssetRegistry.UnsupportedChain.selector);
        new CakeAssetRegistry(ADMIN);

        vm.chainId(999);
        vm.expectPartialRevert(AssetRegistry.InvalidManifestRoot.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), _validRows());
    }

    function testRejectsPartialOrOverweightTargetVectors() public {
        int32[] memory partialWeights = new int32[](67);
        vm.prank(ADMIN);
        vm.expectPartialRevert(AssetRegistry.WrongTargetVectorLength.selector);
        registry.scheduleTargetWeights(partialWeights, keccak256("partial"));

        int32[] memory overweight = new int32[](68);
        overweight[0] = 1001;
        vm.prank(ADMIN);
        vm.expectPartialRevert(AssetRegistry.WeightExceedsAssetLimit.selector);
        registry.scheduleTargetWeights(overweight, keccak256("overweight"));

        int32[] memory overleveraged = new int32[](68);
        for (uint16 id; id < 11; ++id) {
            overleveraged[id] = 1000;
        }
        vm.prank(ADMIN);
        vm.expectPartialRevert(AssetRegistry.ExposureLimitExceeded.selector);
        registry.scheduleTargetWeights(overleveraged, keccak256("overleveraged"));
    }

    function _validRows() private pure returns (T.AssetInit[] memory rows) {
        rows = new T.AssetInit[](2);
        T.RiskParameters memory risk = T.RiskParameters({
            maxAbsWeightBps: 1000,
            minLeverageBps: 10_000,
            maxLeverageBps: 10_000,
            maxSlippageBps: 100,
            enabled: true
        });
        rows[0] = T.AssetInit({
            id: 0,
            layer: 0,
            perpDexIndex: 1,
            perpIndex: 0,
            readPerpIndex: 10_000,
            marginTableId: 10,
            sizeDecimals: 3,
            maxPriceDecimals: 3,
            venueMaxLeverage: 10,
            marginMode: uint8(T.MarginMode.NO_CROSS),
            onlyIsolated: true,
            isDelisted: false,
            displayName: "Asset AAA",
            symbol: "AAA",
            venueSymbol: "xyz:AAA",
            risk: risk,
            targetWeightBps: 0
        });
        rows[1] = T.AssetInit({
            id: 1,
            layer: 0,
            perpDexIndex: 1,
            perpIndex: 1,
            readPerpIndex: 10_001,
            marginTableId: 10,
            sizeDecimals: 2,
            maxPriceDecimals: 4,
            venueMaxLeverage: 10,
            marginMode: uint8(T.MarginMode.CROSS),
            onlyIsolated: false,
            isDelisted: false,
            displayName: "Asset BBB",
            symbol: "BBB",
            venueSymbol: "xyz:BBB",
            risk: risk,
            targetWeightBps: 0
        });
    }

    function _assertRiskEq(T.RiskParameters memory actual, T.RiskParameters memory expected)
        private
        pure
    {
        assertEq(actual.maxAbsWeightBps, expected.maxAbsWeightBps, "max asset weight");
        assertEq(actual.minLeverageBps, expected.minLeverageBps, "min leverage");
        assertEq(actual.maxLeverageBps, expected.maxLeverageBps, "max leverage");
        assertEq(actual.maxSlippageBps, expected.maxSlippageBps, "max slippage");
        assertTrue(actual.enabled == expected.enabled, "enabled");
    }

}
