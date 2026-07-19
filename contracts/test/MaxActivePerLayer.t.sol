// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { AssetRegistry } from "../src/registry/AssetRegistry.sol";
import { AssetRegistryTypes as T } from "../src/registry/AssetRegistryTypes.sol";
import { CakeAssetRegistry } from "../src/registry/CakeAssetRegistry.sol";
import { TestBase } from "./TestBase.sol";

/// @dev Minimal harness for constructor-path cap checks. The cap fires while the
/// initializer walks the rows, before the manifest root is compared.
contract MaxActiveHarness is AssetRegistry {
    constructor(T.AssetInit[] memory initialAssets)
        AssetRegistry(
            address(0xA11CE),
            999,
            48 hours,
            "xyz",
            "xyz:",
            1,
            102,
            0,
            bytes32(uint256(1)),
            bytes32(uint256(1)),
            initialAssets
        )
    { }
}

contract MaxActivePerLayerTest is TestBase {
    address private constant ADMIN = address(0xA11CE);

    CakeAssetRegistry private registry;

    function setUp() public {
        vm.chainId(999);
        vm.warp(1_000_000);
        registry = new CakeAssetRegistry(ADMIN);
    }

    function testCanonicalManifestActivatesExactlyTwoAssetsPerLayer() public view {
        assertEq(registry.MAX_ACTIVE_PER_LAYER(), 2, "active cap constant");
        uint256[5] memory activeCounts;
        for (uint16 id; id < registry.assetCount(); ++id) {
            if (registry.targetWeightBps(id) != 0) {
                activeCounts[uint8(registry.getAsset(id).layer)] += 1;
            }
        }
        for (uint8 layer; layer < 5; ++layer) {
            assertEq(activeCounts[layer], 2, "layer must start with exactly 2 active assets");
            (uint64 layerGross,) = registry.layerExposureBps(layer);
            assertEq(layerGross, 2_000, "layer budget stays with the active pair");
        }

        assertEq(registry.targetWeightBps(registry.idForSymbol("CL")), 1_000, "ENERGY default 1");
        assertEq(registry.targetWeightBps(registry.idForSymbol("XLE")), 1_000, "ENERGY default 2");
        assertEq(registry.targetWeightBps(registry.idForSymbol("NVDA")), 1_000, "CHIPS default 1");
        assertEq(registry.targetWeightBps(registry.idForSymbol("TSM")), 1_000, "CHIPS default 2");
        assertEq(registry.targetWeightBps(registry.idForSymbol("IBM")), 1_000, "INFRA default 1");
        assertEq(registry.targetWeightBps(registry.idForSymbol("ORCL")), 1_000, "INFRA default 2");
        assertEq(registry.targetWeightBps(registry.idForSymbol("MSFT")), 1_000, "MODELS default 1");
        assertEq(registry.targetWeightBps(registry.idForSymbol("GOOGL")), 1_000, "MODELS default 2");
        assertEq(registry.targetWeightBps(registry.idForSymbol("TSLA")), 1_000, "APPS default 1");
        assertEq(registry.targetWeightBps(registry.idForSymbol("PLTR")), 1_000, "APPS default 2");
        assertEq(registry.targetWeightBps(registry.idForSymbol("NATGAS")), 0, "candidate starts idle");
    }

    function testRejectsThreeActiveAssetsInOneLayerAtSchedule() public {
        int32[] memory weights = _currentWeights();
        weights[registry.idForSymbol("BE")] = 1;
        vm.prank(ADMIN);
        vm.expectRevert(
            abi.encodeWithSelector(AssetRegistry.TooManyActiveAssetsInLayer.selector, T.Layer.ENERGY, uint256(3))
        );
        registry.scheduleTargetWeights(weights, keccak256("third-active"));
    }

    function testRejectsThreeActiveAssetsInOneLayerAtExecute() public {
        // Execution revalidates the vector before checking the pending operation.
        int32[] memory weights = _currentWeights();
        weights[registry.idForSymbol("BE")] = 1;
        vm.expectPartialRevert(AssetRegistry.TooManyActiveAssetsInLayer.selector);
        registry.executeTargetWeights(weights, keccak256("third-active"));
    }

    function testRejectsConstructorWithThreeActiveAssetsInOneLayer() public {
        T.AssetInit[] memory rows = _threeActiveRows();
        vm.expectPartialRevert(AssetRegistry.TooManyActiveAssetsInLayer.selector);
        new MaxActiveHarness(rows);
    }

    function testBoundaryTwoActivePerLayerSchedules() public {
        int32[] memory weights = _currentWeights();
        vm.prank(ADMIN);
        bytes32 operation = registry.scheduleTargetWeights(weights, keccak256("boundary"));
        assertTrue(operation != bytes32(0), "boundary vector must schedule");
    }

    function testZeroAndOneActiveLayersSchedule() public {
        int32[] memory allZero = new int32[](68);
        vm.prank(ADMIN);
        registry.scheduleTargetWeights(allZero, keccak256("all-zero"));

        int32[] memory oneActive = new int32[](68);
        oneActive[registry.idForSymbol("CL")] = 1_000;
        vm.prank(ADMIN);
        registry.scheduleTargetWeights(oneActive, keccak256("one-active"));
    }

    function testSwapActiveAssetForCandidateAfterDelay() public {
        uint16 xle = registry.idForSymbol("XLE");
        uint16 natgas = registry.idForSymbol("NATGAS");
        int32[] memory weights = _currentWeights();
        weights[xle] = 0;
        weights[natgas] = 1_000;
        bytes32 salt = keccak256("energy-swap");

        vm.prank(ADMIN);
        registry.scheduleTargetWeights(weights, salt);
        vm.warp(block.timestamp + registry.updateDelay());
        registry.executeTargetWeights(weights, salt);

        assertEq(registry.targetWeightBps(xle), 0, "swapped-out asset is idle");
        assertEq(registry.targetWeightBps(natgas), 1_000, "candidate became active");
        (uint64 energyGross,) = registry.layerExposureBps(uint8(T.Layer.ENERGY));
        assertEq(energyGross, 2_000, "layer budget preserved");
    }

    function testZeroingLayerSucceedsAfterDelay() public {
        int32[] memory weights = _currentWeights();
        weights[registry.idForSymbol("CL")] = 0;
        weights[registry.idForSymbol("XLE")] = 0;
        bytes32 salt = keccak256("de-risk-energy");

        vm.prank(ADMIN);
        registry.scheduleTargetWeights(weights, salt);
        vm.warp(block.timestamp + registry.updateDelay());
        registry.executeTargetWeights(weights, salt);

        (uint64 energyGross, int64 energyNet) = registry.layerExposureBps(uint8(T.Layer.ENERGY));
        assertEq(energyGross, 0, "layer fully de-risked");
        assertEq(energyNet, 0, "layer net zero");
        (uint64 gross,) = registry.totalExposureBps();
        assertEq(gross, 8_000, "remaining layers unchanged");
    }

    function _currentWeights() private view returns (int32[] memory weights) {
        weights = new int32[](registry.assetCount());
        for (uint16 id; id < registry.assetCount(); ++id) {
            weights[id] = registry.targetWeightBps(id);
        }
    }

    function _threeActiveRows() private pure returns (T.AssetInit[] memory rows) {
        rows = new T.AssetInit[](3);
        T.RiskParameters memory risk = T.RiskParameters({
            maxAbsWeightBps: 1000, minLeverageBps: 10_000, maxLeverageBps: 10_000, maxSlippageBps: 100, enabled: true
        });
        string[3] memory symbols = ["AAA", "BBB", "CCC"];
        for (uint16 i; i < 3; ++i) {
            rows[i] = T.AssetInit({
                id: i,
                layer: 0,
                perpDexIndex: 1,
                perpIndex: i,
                readPerpIndex: 10_000 + uint32(i),
                marginTableId: 10,
                sizeDecimals: 3,
                maxPriceDecimals: 3,
                venueMaxLeverage: 10,
                marginMode: uint8(T.MarginMode.NO_CROSS),
                onlyIsolated: true,
                isDelisted: false,
                displayName: string.concat("Asset ", symbols[i]),
                symbol: symbols[i],
                venueSymbol: string.concat("xyz:", symbols[i]),
                risk: risk,
                targetWeightBps: 100
            });
        }
    }
}
