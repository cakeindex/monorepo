// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { CanonicalAssets } from "../src/generated/CanonicalAssets.sol";
import { AssetRegistry } from "../src/registry/AssetRegistry.sol";
import { AssetRegistryTypes as T } from "../src/registry/AssetRegistryTypes.sol";
import { CakeAssetRegistry } from "../src/registry/CakeAssetRegistry.sol";

interface Vm {
    function chainId(uint256 newChainId) external;
    function expectPartialRevert(bytes4 revertData) external;
    function prank(address sender) external;
    function warp(uint256 newTimestamp) external;
}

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

contract AssetRegistryTest {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant ADMIN = address(0xA11CE);
    // Separately reviewed golden value: regeneration alone must not silently update this test.
    bytes32 private constant REVIEWED_MANIFEST_ROOT =
        0xcb9e0585016d90adac58defd8a6c3a4612286dd51172d12599e41e891307fa74;

    CakeAssetRegistry private registry;

    error AssertionFailed(string message);

    function setUp() public {
        VM.chainId(999);
        VM.warp(1_000_000);
        registry = new CakeAssetRegistry(ADMIN);
    }

    function testCanonicalRegistryContainsEveryExactManifestRow() public view {
        T.AssetInit[] memory expected = CanonicalAssets.all();
        _assertEq(registry.assetCount(), 68, "asset count");
        _assertEq(registry.manifestRoot(), REVIEWED_MANIFEST_ROOT, "reviewed manifest root");
        _assertEq(registry.manifestRoot(), CanonicalAssets.MANIFEST_ROOT, "manifest root");
        _assertEq(registry.dexName(), CanonicalAssets.DEX_NAME, "DEX name");
        _assertEq(registry.collateralToken(), CanonicalAssets.COLLATERAL_TOKEN, "collateral token");
        _assertEq(
            registry.sourceMetadataSha256(),
            CanonicalAssets.SOURCE_METADATA_SHA256,
            "source metadata hash"
        );

        for (uint16 id; id < expected.length; ++id) {
            T.AssetInit memory wanted = expected[id];
            T.Asset memory actual = registry.getAsset(id);
            _assertEq(actual.id, wanted.id, "stable id");
            _assertEq(uint8(actual.layer), wanted.layer, "layer");
            _assertEq(actual.perpDexIndex, wanted.perpDexIndex, "perp dex index");
            _assertEq(actual.perpIndex, wanted.perpIndex, "metadata perp index");
            _assertEq(actual.readPerpIndex, wanted.readPerpIndex, "L1Read perp index");
            _assertEq(actual.actionAssetId, 110_000 + wanted.perpIndex, "action asset id");
            _assertEq(actual.marginTableId, wanted.marginTableId, "margin table");
            _assertEq(actual.sizeDecimals, wanted.sizeDecimals, "size decimals");
            _assertEq(actual.maxPriceDecimals, wanted.maxPriceDecimals, "price decimals");
            _assertEq(actual.venueMaxLeverage, wanted.venueMaxLeverage, "venue leverage");
            _assertEq(uint8(actual.marginMode), wanted.marginMode, "margin mode");
            _assertTrue(actual.onlyIsolated == wanted.onlyIsolated, "isolated market");
            _assertTrue(actual.isDelisted == wanted.isDelisted, "delisted state");
            _assertEq(actual.displayName, wanted.displayName, "display name");
            _assertEq(actual.symbol, wanted.symbol, "symbol");
            _assertEq(actual.venueSymbol, wanted.venueSymbol, "venue symbol");
            _assertEq(actual.targetWeightBps, wanted.targetWeightBps, "target weight");
            _assertRiskEq(actual.risk, wanted.risk);
            _assertEq(registry.idForSymbol(wanted.symbol), id, "symbol lookup");
            _assertEq(registry.idForVenueSymbol(wanted.venueSymbol), id, "venue lookup");
            _assertEq(registry.idForPerpIndex(wanted.perpIndex), id, "perp lookup");
            _assertEq(registry.idForReadPerpIndex(wanted.readPerpIndex), id, "L1Read perp lookup");
            _assertEq(registry.actionAssetId(id), actual.actionAssetId, "action getter");
        }
    }

    function testLayerCountsAndInitialExposureTotals() public view {
        uint16[5] memory counts;
        for (uint16 id; id < registry.assetCount(); ++id) {
            counts[uint8(registry.getAsset(id).layer)] += 1;
        }
        _assertEq(counts[0], 6, "energy count");
        _assertEq(counts[1], 21, "chips count");
        _assertEq(counts[2], 18, "infrastructure count");
        _assertEq(counts[3], 9, "models count");
        _assertEq(counts[4], 14, "applications count");

        (uint64 gross, int64 net) = registry.totalExposureBps();
        _assertEq(gross, 10_000, "initial gross");
        _assertEq(net, 10_000, "initial net");
        for (uint8 layer; layer < 5; ++layer) {
            (uint64 layerGross, int64 layerNet) = registry.layerExposureBps(layer);
            _assertEq(layerGross, 2000, "layer gross");
            _assertEq(layerNet, 2000, "layer net");
        }
    }

    function testNvdaDistinguishesAllThreeHyperCoreIndexes() public view {
        uint16 id = registry.idForSymbol("NVDA");
        T.Asset memory nvda = registry.getAsset(id);
        _assertEq(nvda.perpIndex, 2, "NVDA metadata perp index");
        _assertEq(nvda.readPerpIndex, 10_002, "NVDA L1Read index");
        _assertEq(nvda.actionAssetId, 110_002, "NVDA CoreWriter/API ID");
    }

    function testTargetUpdateIsDelayedAtomicAndTracksSignedExposure() public {
        int32[] memory weights = new int32[](68);
        weights[0] = 500;
        weights[1] = -200;
        bytes32 salt = keccak256("signed-targets");

        VM.prank(ADMIN);
        bytes32 operation = registry.scheduleTargetWeights(weights, salt);
        VM.expectPartialRevert(AssetRegistry.OperationNotReady.selector);
        registry.executeTargetWeights(weights, salt);

        VM.warp(block.timestamp + registry.updateDelay());
        registry.executeTargetWeights(weights, salt);
        _assertEq(registry.pendingTargetOperation(), bytes32(0), "target operation cleared");
        _assertEq(registry.targetWeightBps(0), 500, "long target");
        _assertEq(registry.targetWeightBps(1), -200, "short target");
        (uint64 gross, int64 net) = registry.totalExposureBps();
        _assertEq(gross, 700, "signed gross");
        _assertEq(net, 300, "signed net");
        (uint64 energyGross, int64 energyNet) = registry.layerExposureBps(0);
        _assertEq(energyGross, 700, "signed layer gross");
        _assertEq(energyNet, 300, "signed layer net");
        _assertTrue(operation != bytes32(0), "operation id");
    }

    function testRiskUpdateIsBoundedDelayedAndPermissionlessToExecute() public {
        T.RiskParameters memory next = registry.getAsset(0).risk;
        next.maxAbsWeightBps = 900;
        next.maxSlippageBps = 50;
        bytes32 salt = keccak256("risk-update");

        VM.prank(ADMIN);
        bytes32 operation = registry.scheduleRiskUpdate(0, next, salt);
        VM.warp(block.timestamp + registry.updateDelay());
        registry.executeRiskUpdate(0, next, salt);

        _assertRiskEq(registry.getAsset(0).risk, next);
        (uint48 executeAfter,,) = registry.pendingOperations(operation);
        _assertEq(executeAfter, 0, "risk operation consumed");
    }

    function testOnlyAdminCanScheduleOrCancel() public {
        int32[] memory weights = new int32[](68);
        VM.expectPartialRevert(AssetRegistry.Unauthorized.selector);
        registry.scheduleTargetWeights(weights, keccak256("unauthorized"));

        VM.prank(ADMIN);
        bytes32 operation = registry.scheduleTargetWeights(weights, keccak256("authorized"));
        VM.expectPartialRevert(AssetRegistry.Unauthorized.selector);
        registry.cancelOperation(operation);

        VM.prank(ADMIN);
        registry.cancelOperation(operation);
        _assertEq(registry.pendingTargetOperation(), bytes32(0), "cancel clears pointer");
    }

    function testExpiredAndSupersededOperationsCannotExecute() public {
        int32[] memory first = new int32[](68);
        first[0] = 100;
        int32[] memory second = new int32[](68);
        second[0] = 200;

        VM.prank(ADMIN);
        registry.scheduleTargetWeights(first, keccak256("first"));
        VM.prank(ADMIN);
        registry.scheduleTargetWeights(second, keccak256("second"));
        VM.warp(block.timestamp + registry.updateDelay());
        VM.expectPartialRevert(AssetRegistry.StaleOperation.selector);
        registry.executeTargetWeights(first, keccak256("first"));

        VM.warp(block.timestamp + registry.EXECUTION_WINDOW() + 1);
        VM.expectPartialRevert(AssetRegistry.OperationExpired.selector);
        registry.executeTargetWeights(second, keccak256("second"));
    }

    function testRejectsDuplicateSymbols() public {
        T.AssetInit[] memory rows = _validRows();
        rows[1].symbol = rows[0].symbol;
        rows[1].venueSymbol = rows[0].venueSymbol;
        VM.expectPartialRevert(AssetRegistry.DuplicateSymbol.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);
    }

    function testRejectsDuplicateDisplayNames() public {
        T.AssetInit[] memory rows = _validRows();
        rows[1].displayName = rows[0].displayName;
        VM.expectPartialRevert(AssetRegistry.DuplicateDisplayName.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);
    }

    function testRejectsDuplicatePerpIndexes() public {
        T.AssetInit[] memory rows = _validRows();
        rows[1].perpIndex = rows[0].perpIndex;
        rows[1].readPerpIndex = rows[0].readPerpIndex;
        VM.expectPartialRevert(AssetRegistry.DuplicatePerpIndex.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);
    }

    function testRejectsInvalidLayer() public {
        T.AssetInit[] memory rows = _validRows();
        rows[0].layer = 5;
        VM.expectPartialRevert(AssetRegistry.InvalidLayer.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);
    }

    function testRejectsDelistedOrMalformedMarkets() public {
        T.AssetInit[] memory rows = _validRows();
        rows[0].isDelisted = true;
        VM.expectPartialRevert(AssetRegistry.DelistedMarket.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);

        rows = _validRows();
        rows[0].maxPriceDecimals = 1;
        VM.expectPartialRevert(AssetRegistry.InvalidDecimals.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);

        rows = _validRows();
        rows[0].readPerpIndex = 0;
        VM.expectPartialRevert(AssetRegistry.InvalidReadPerpIndex.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);

        rows = _validRows();
        rows[0].perpIndex = 102;
        rows[0].readPerpIndex = 10_102;
        VM.expectPartialRevert(AssetRegistry.InvalidPerpIndex.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);

        rows = _validRows();
        rows[0].marginMode = uint8(T.MarginMode.CROSS);
        VM.expectPartialRevert(AssetRegistry.InvalidMarginConfiguration.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);

        rows = _validRows();
        rows[0].marginTableId = 0;
        VM.expectPartialRevert(AssetRegistry.InvalidMarginConfiguration.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);
    }

    function testRejectsUnsafeLeverageBands() public {
        T.AssetInit[] memory rows = _validRows();
        rows[0].risk.minLeverageBps = 30_000;
        rows[0].risk.maxLeverageBps = 20_000;
        VM.expectPartialRevert(AssetRegistry.InvalidLeverageBand.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);

        rows = _validRows();
        rows[0].risk.minLeverageBps = 10_000;
        rows[0].risk.maxLeverageBps = 10_001;
        VM.expectPartialRevert(AssetRegistry.InvalidLeverageBand.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);

        rows = _validRows();
        rows[0].venueMaxLeverage = 0;
        VM.expectPartialRevert(AssetRegistry.InvalidLeverageBand.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);
    }

    function testRejectsNonDeterministicOrderingAndWrongStableId() public {
        T.AssetInit[] memory rows = _validRows();
        rows[0].symbol = "BBB";
        rows[0].venueSymbol = "xyz:BBB";
        rows[1].symbol = "AAA";
        rows[1].venueSymbol = "xyz:AAA";
        VM.expectPartialRevert(AssetRegistry.NonDeterministicOrder.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);

        rows = _validRows();
        rows[1].id = 2;
        VM.expectPartialRevert(AssetRegistry.IncorrectAssetId.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), rows);
    }

    function testRejectsUnsupportedChainAndUnreviewedManifest() public {
        VM.chainId(998);
        VM.expectPartialRevert(AssetRegistry.UnsupportedChain.selector);
        new CakeAssetRegistry(ADMIN);

        VM.chainId(999);
        VM.expectPartialRevert(AssetRegistry.InvalidManifestRoot.selector);
        new AssetRegistryHarness(bytes32(uint256(1)), _validRows());
    }

    function testRejectsPartialOrOverweightTargetVectors() public {
        int32[] memory partialWeights = new int32[](67);
        VM.prank(ADMIN);
        VM.expectPartialRevert(AssetRegistry.WrongTargetVectorLength.selector);
        registry.scheduleTargetWeights(partialWeights, keccak256("partial"));

        int32[] memory overweight = new int32[](68);
        overweight[0] = 1001;
        VM.prank(ADMIN);
        VM.expectPartialRevert(AssetRegistry.WeightExceedsAssetLimit.selector);
        registry.scheduleTargetWeights(overweight, keccak256("overweight"));

        int32[] memory overleveraged = new int32[](68);
        for (uint16 id; id < 11; ++id) {
            overleveraged[id] = 1000;
        }
        VM.prank(ADMIN);
        VM.expectPartialRevert(AssetRegistry.ExposureLimitExceeded.selector);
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
        _assertEq(actual.maxAbsWeightBps, expected.maxAbsWeightBps, "max asset weight");
        _assertEq(actual.minLeverageBps, expected.minLeverageBps, "min leverage");
        _assertEq(actual.maxLeverageBps, expected.maxLeverageBps, "max leverage");
        _assertEq(actual.maxSlippageBps, expected.maxSlippageBps, "max slippage");
        _assertTrue(actual.enabled == expected.enabled, "enabled");
    }

    function _assertEq(string memory actual, string memory expected, string memory message)
        private
        pure
    {
        if (keccak256(bytes(actual)) != keccak256(bytes(expected))) {
            revert AssertionFailed(message);
        }
    }

    function _assertEq(bytes32 actual, bytes32 expected, string memory message) private pure {
        if (actual != expected) revert AssertionFailed(message);
    }

    function _assertEq(int256 actual, int256 expected, string memory message) private pure {
        if (actual != expected) revert AssertionFailed(message);
    }

    function _assertEq(uint256 actual, uint256 expected, string memory message) private pure {
        if (actual != expected) revert AssertionFailed(message);
    }

    function _assertTrue(bool condition, string memory message) private pure {
        if (!condition) revert AssertionFailed(message);
    }
}
