// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { AllocationPlanner } from "../src/AllocationPlanner.sol";
import { PlannerTestBase } from "./PlannerTestBase.sol";

contract AllocationPlannerConstraintsTest is PlannerTestBase {
    function testBiasAssetAndConcentrationClampsCompose() public view {
        AllocationPlanner.PlanConfig memory config = _config();
        config.maxConcentrationExposureWad = 0.6e18;
        AllocationPlanner.MarketInput[] memory markets = _markets(1);
        markets[0].baseWeightWad = 0.4e18;
        markets[0].crowdBiasWad = 0.4e18;
        markets[0].maxAbsCrowdBiasWad = 0.1e18;
        markets[0].maxLongExposureWad = 0.8e18;
        markets[0].maxPositionNotionalUsdWad = 550e18;

        AllocationPlanner.Plan memory result = _plan(config, _account(1_000e18), _layers(1), markets);
        uint256 reasons = result.targets[0].reasonMask;

        assertEq(result.targets[0].requestedWeightWad, 0.5e18, "bias first clamped");
        assertEq(result.targets[0].targetNotionalUsdWad, 550e18, "fixed asset cap last");
        assertTrue(_has(reasons, planner.REASON_BIAS_CLAMPED()), "bias reason");
        assertTrue(_has(reasons, planner.REASON_ASSET_CLAMPED()), "asset reason");
        assertTrue(_has(reasons, planner.REASON_CONCENTRATION_CLAMPED()), "concentration reason");
    }

    function testDirectionalAssetCapsAndAtomicSizeCap() public view {
        AllocationPlanner.MarketInput[] memory markets = _markets(3);
        markets[0].baseWeightWad = 0.5e18;
        markets[0].maxLongExposureWad = 0.3e18;
        markets[1].baseWeightWad = -0.5e18;
        markets[1].maxShortExposureWad = 0.25e18;
        markets[2].baseWeightWad = 0.5e18;
        markets[2].maxPositionSize = 3.5e18;

        AllocationPlanner.Plan memory result = _plan(_config(), _account(1_000e18), _layers(1), markets);

        assertEq(result.targets[0].targetNotionalUsdWad, 300e18, "long directional cap");
        assertEq(result.targets[1].targetNotionalUsdWad, -250e18, "short directional cap");
        assertEq(result.targets[2].roundedTargetSize, 3.5e18, "atomic size cap");
        assertTrue(_has(result.targets[0].reasonMask, planner.REASON_ASSET_CLAMPED()), "long reason");
        assertTrue(_has(result.targets[1].reasonMask, planner.REASON_ASSET_CLAMPED()), "short reason");
        assertTrue(_has(result.targets[2].reasonMask, planner.REASON_ASSET_CLAMPED()), "size reason");
    }

    function testLayerGrossAndNetLimits() public view {
        AllocationPlanner.LayerLimit[] memory layers = _layers(2);
        layers[0].maxGrossExposureWad = 1.2e18;
        layers[0].maxAbsNetExposureWad = 0.2e18;
        AllocationPlanner.MarketInput[] memory markets = _markets(4);
        markets[0].baseWeightWad = 0.4e18;
        markets[1].baseWeightWad = 0.4e18;
        markets[2].baseWeightWad = -0.1e18;
        markets[3].layerId = 2;
        markets[3].baseWeightWad = 0.2e18;

        AllocationPlanner.Plan memory result = _plan(_config(), _account(1_000e18), layers, markets);
        uint256 layerOneGross = abs(result.targets[0].targetNotionalUsdWad)
            + abs(result.targets[1].targetNotionalUsdWad) + abs(result.targets[2].targetNotionalUsdWad);
        int256 layerOneNet = result.targets[0].targetNotionalUsdWad + result.targets[1].targetNotionalUsdWad
            + result.targets[2].targetNotionalUsdWad;

        assertLe(layerOneGross, 1_200e18, "layer gross cap");
        assertLe(abs(layerOneNet), 200e18, "layer net cap");
        assertTrue(_has(result.targets[0].reasonMask, planner.REASON_LAYER_GROSS_CLAMPED()), "gross reason");
        assertTrue(_has(result.targets[0].reasonMask, planner.REASON_LAYER_NET_CLAMPED()), "net reason");
        assertEq(result.targets[3].targetNotionalUsdWad, 400e18, "other layer unchanged");
    }

    function testPortfolioGrossAndNetLimits() public view {
        AllocationPlanner.PlanConfig memory config = _config();
        config.maxGrossExposureWad = 1.5e18;
        config.maxAbsNetExposureWad = 0.25e18;
        config.maxConcentrationExposureWad = 1.5e18;
        AllocationPlanner.MarketInput[] memory markets = _markets(3);
        markets[0].baseWeightWad = 0.5e18;
        markets[1].baseWeightWad = 0.5e18;
        markets[2].baseWeightWad = -0.1e18;
        for (uint256 i; i < markets.length; ++i) {
            markets[i].requestedExchangeLeverageWad = 4e18;
        }

        AllocationPlanner.Plan memory result = _plan(config, _account(1_000e18), _layers(1), markets);
        uint256 gross;
        int256 net;
        for (uint256 i; i < result.targets.length; ++i) {
            gross += abs(result.targets[i].targetNotionalUsdWad);
            net += result.targets[i].targetNotionalUsdWad;
        }

        assertLe(gross, 1_500e18, "portfolio gross cap");
        assertLe(abs(net), 250e18, "portfolio net cap");
        assertTrue(_has(result.targets[0].reasonMask, planner.REASON_GROSS_CLAMPED()), "gross clamp reason");
        assertTrue(_has(result.targets[0].reasonMask, planner.REASON_NET_CLAMPED()), "net clamp reason");
    }

    function testCollateralBudgetUsesExchangeLeverageWithoutChangingWeights() public view {
        AllocationPlanner.PlanConfig memory config = _config();
        config.maxCollateralUtilizationWad = 0.8e18;
        AllocationPlanner.AccountState memory account = _account(1_000e18);
        account.collateralUsdWad = 500e18;
        AllocationPlanner.MarketInput[] memory markets = _markets(2);
        markets[0].baseWeightWad = 0.5e18;
        markets[1].baseWeightWad = -0.5e18;
        markets[0].requestedExchangeLeverageWad = 1.5e18;
        markets[1].requestedExchangeLeverageWad = 1.5e18;

        AllocationPlanner.Plan memory result = _plan(config, account, _layers(1), markets);

        assertLe(result.estimatedInitialMarginUsdWad, 400e18, "collateral utilization cap");
        assertTrue(result.estimatedInitialMarginUsdWad > 399e18, "collateral budget substantially used");
        assertTrue(result.targets[0].executableTargetSize != 0, "first target remains nonzero");
        assertTrue(result.targets[1].executableTargetSize != 0, "second target remains nonzero");
        assertTrue(_has(result.targets[0].reasonMask, planner.REASON_COLLATERAL_CLAMPED()), "first clamp");
        assertTrue(_has(result.targets[1].reasonMask, planner.REASON_COLLATERAL_CLAMPED()), "second clamp");
        assertEq(
            abs(result.targets[0].targetNotionalUsdWad),
            abs(result.targets[1].targetNotionalUsdWad),
            "proportional collateral scale"
        );
    }

    function testTargetDustAndUncloseableOrderDustStopSafely() public view {
        AllocationPlanner.PlanConfig memory config = _config();
        config.requestedPortfolioLeverageWad = 1.5e18;
        AllocationPlanner.MarketInput[] memory markets = _markets(2);
        markets[0].baseWeightWad = 0.0001e18;
        markets[0].minOrderNotionalUsdWad = 10e18;
        markets[1].currentSize = 0.05e18;
        markets[1].minOrderNotionalUsdWad = 10e18;

        AllocationPlanner.Plan memory result = _plan(config, _account(1_000e18), _layers(1), markets);

        assertEq(result.targets[0].roundedTargetSize, 0, "sub-minimum target flattened");
        assertTrue(_has(result.targets[0].reasonMask, planner.REASON_TARGET_DUST()), "target dust reason");
        assertEq(result.targets[1].executableTargetSize, 0.05e18, "uncloseable dust frozen");
        assertTrue(_has(result.targets[1].reasonMask, planner.REASON_ORDER_DUST()), "order dust reason");
        assertEq(result.deltas.length, 0, "no invalid tiny orders");
    }

    function testSoftDrawdownIsDecreaseOnlyAndCannotGrow() public view {
        AllocationPlanner.AccountState memory account = _account(700e18);
        account.peakEquityUsdWad = 1_000e18;
        AllocationPlanner.MarketInput[] memory markets = _markets(2);
        markets[0].baseWeightWad = 0.5e18;
        markets[0].currentSize = 2e18;
        markets[1].baseWeightWad = -0.2e18;
        markets[1].currentSize = -5e18;

        AllocationPlanner.Plan memory result = _plan(_config(), account, _layers(1), markets);

        assertEq(uint256(result.riskMode), uint256(AllocationPlanner.RiskMode.DECREASE_ONLY), "risk mode");
        assertEq(result.targets[0].executableTargetSize, 2e18, "growth held at current");
        assertTrue(_has(result.targets[0].reasonMask, planner.REASON_INCREASE_BLOCKED()), "increase reason");
        assertEq(result.targets[1].targetNotionalUsdWad, -140e18, "drawdown factor scales notional");
        assertEq(result.targets[1].executableTargetSize, -1.4e18, "scaled short target");
        assertTrue(abs(result.targets[1].executableTargetSize) <= 5e18, "short cannot grow");
        for (uint256 i; i < result.deltas.length; ++i) {
            assertTrue(result.deltas[i].reduceOnly, "drawdown only reduces");
        }
    }

    function testCriticalDrawdownFlattens() public view {
        AllocationPlanner.AccountState memory account = _account(400e18);
        account.peakEquityUsdWad = 1_000e18;
        AllocationPlanner.MarketInput[] memory markets = _markets(1);
        markets[0].baseWeightWad = 0.5e18;
        markets[0].currentSize = 3e18;

        AllocationPlanner.Plan memory result = _plan(_config(), account, _layers(1), markets);

        assertEq(uint256(result.riskMode), uint256(AllocationPlanner.RiskMode.FLATTEN), "flatten risk mode");
        assertEq(result.targets[0].executableTargetSize, 0, "flat target");
        assertTrue(_has(result.globalReasonMask, planner.REASON_CRITICAL_DRAWDOWN()), "critical reason");
        assertEq(result.deltas.length, 1, "close emitted");
        assertTrue(result.deltas[0].reduceOnly, "close only");
    }

    function testSoftAndCriticalMarginStates() public view {
        AllocationPlanner.AccountState memory soft = _account(1_000e18);
        soft.collateralUsdWad = 100e18;
        soft.maintenanceMarginUsdWad = 20e18;
        AllocationPlanner.MarketInput[] memory markets = _markets(1);
        markets[0].baseWeightWad = 0.4e18;
        markets[0].currentSize = 5e18;

        AllocationPlanner.Plan memory softResult = _plan(_config(), soft, _layers(1), markets);
        assertEq(uint256(softResult.riskMode), uint256(AllocationPlanner.RiskMode.DECREASE_ONLY), "soft margin mode");
        assertTrue(_has(softResult.globalReasonMask, planner.REASON_LOW_MARGIN_DERISK()), "soft reason");

        AllocationPlanner.AccountState memory critical = soft;
        critical.maintenanceMarginUsdWad = 90e18;
        AllocationPlanner.Plan memory criticalResult = _plan(_config(), critical, _layers(1), markets);
        assertEq(uint256(criticalResult.riskMode), uint256(AllocationPlanner.RiskMode.FLATTEN), "critical margin mode");
        assertTrue(_has(criticalResult.globalReasonMask, planner.REASON_CRITICAL_MARGIN()), "critical reason");
        assertEq(criticalResult.targets[0].executableTargetSize, 0, "critical flat");
    }

    function testStalePriceClosesAffectedMarketAndBlocksEveryIncrease() public view {
        AllocationPlanner.MarketInput[] memory markets = _markets(2);
        markets[0].baseWeightWad = 0.4e18;
        markets[0].currentSize = 3e18;
        markets[0].markTimestamp = 800;
        markets[1].baseWeightWad = 0.4e18;

        AllocationPlanner.Plan memory result = _plan(_config(), _account(1_000e18), _layers(1), markets);

        assertEq(uint256(result.riskMode), uint256(AllocationPlanner.RiskMode.DECREASE_ONLY), "stale risk mode");
        assertEq(result.targets[0].executableTargetSize, 0, "stale market closes");
        assertEq(result.targets[1].executableTargetSize, 0, "fresh increase blocked");
        assertEq(result.deltas.length, 1, "only stale close emitted");
        assertTrue(result.deltas[0].reduceOnly, "close flag");
        assertTrue(_has(result.targets[0].reasonMask, planner.REASON_STALE_PRICE()), "stale reason");
        assertTrue(_has(result.targets[1].reasonMask, planner.REASON_INCREASE_BLOCKED()), "blocked reason");
    }

    function testUnsupportedAndInvalidMarketsFreezeAndStop() public view {
        AllocationPlanner.MarketInput[] memory markets = _markets(3);
        markets[0].supported = false;
        markets[0].currentSize = 3e18;
        markets[1].markPriceUsdWad = 0;
        markets[1].currentSize = -2e18;
        markets[2].baseWeightWad = 0.2e18;

        AllocationPlanner.Plan memory result = _plan(_config(), _account(1_000e18), _layers(1), markets);

        assertEq(result.targets[0].executableTargetSize, 3e18, "unsupported frozen");
        assertEq(result.targets[1].executableTargetSize, -2e18, "invalid-price frozen");
        assertEq(result.targets[2].executableTargetSize, 0, "new risk blocked");
        assertEq(result.deltas.length, 0, "safe stop");
        assertTrue(_has(result.targets[0].reasonMask, planner.REASON_UNSUPPORTED_MARKET()), "unsupported reason");
        assertTrue(_has(result.targets[1].reasonMask, planner.REASON_INVALID_PRICE()), "price reason");
    }

    function testExchangeLeverageIsClampedToConfiguredBand() public view {
        AllocationPlanner.MarketInput[] memory markets = _markets(2);
        markets[0].baseWeightWad = 0.1e18;
        markets[0].requestedExchangeLeverageWad = 1e18;
        markets[1].baseWeightWad = -0.1e18;
        markets[1].requestedExchangeLeverageWad = 5e18;

        AllocationPlanner.Plan memory result = _plan(_config(), _account(1_000e18), _layers(1), markets);

        assertEq(result.targets[0].exchangeLeverageWad, 1.5e18, "low clamp");
        assertEq(result.targets[1].exchangeLeverageWad, 4e18, "high clamp");
        assertTrue(_has(result.targets[0].reasonMask, planner.REASON_EXCHANGE_LEVERAGE_CLAMPED()), "low reason");
        assertTrue(_has(result.targets[1].reasonMask, planner.REASON_EXCHANGE_LEVERAGE_CLAMPED()), "high reason");
    }

    function testGlobalNetClampCannotBreakLayerNetCaps() public view {
        AllocationPlanner.PlanConfig memory config = _config();
        config.maxAbsNetExposureWad = 0.1e18;
        AllocationPlanner.LayerLimit[] memory layers = _layers(2);
        layers[0].maxAbsNetExposureWad = 0;
        AllocationPlanner.MarketInput[] memory markets = _markets(3);
        markets[0].baseWeightWad = 0.05e18;
        markets[1].baseWeightWad = -0.05e18;
        markets[2].baseWeightWad = 0.1e18;
        markets[2].layerId = 2;

        AllocationPlanner.Plan memory result = _plan(config, _account(1_000e18), layers, markets);

        assertEq(result.targets[0].targetNotionalUsdWad, 50e18, "layer long scaled equally");
        assertEq(result.targets[1].targetNotionalUsdWad, -50e18, "layer short scaled equally");
        assertEq(result.targets[2].targetNotionalUsdWad, 100e18, "global net reaches cap");
        assertEq(
            result.targets[0].targetNotionalUsdWad + result.targets[1].targetNotionalUsdWad,
            0,
            "zero-net layer preserved"
        );
    }

    function testTargetDustCannotUnhedgeNetConstrainedBatch() public view {
        AllocationPlanner.PlanConfig memory config = _config();
        config.maxAbsNetExposureWad = 0;
        AllocationPlanner.LayerLimit[] memory layers = _layers(1);
        layers[0].maxAbsNetExposureWad = 0;
        AllocationPlanner.MarketInput[] memory markets = _markets(2);
        markets[0].baseWeightWad = 0.005e18;
        markets[0].minOrderNotionalUsdWad = 1e18;
        markets[1].baseWeightWad = -0.005e18;
        markets[1].minOrderNotionalUsdWad = 11e18;

        AllocationPlanner.Plan memory result = _plan(config, _account(1_000e18), layers, markets);

        assertEq(result.targets[0].executableTargetSize, 0, "otherwise-valid hedge leg stopped");
        assertEq(result.targets[1].executableTargetSize, 0, "dust leg remains flat");
        assertEq(result.deltas.length, 0, "no unhedged increase emitted");
        assertTrue(
            _has(result.targets[0].reasonMask, planner.REASON_EXECUTABLE_CONSTRAINT_STOP()), "atomic stop reason"
        );
    }

    function testConservativeNetUsesHighExposureAndLowOffsetPrices() public view {
        AllocationPlanner.PlanConfig memory config = _config();
        config.maxAbsNetExposureWad = 0;
        AllocationPlanner.LayerLimit[] memory layers = _layers(1);
        layers[0].maxAbsNetExposureWad = 0;
        AllocationPlanner.MarketInput[] memory markets = _markets(2);
        markets[0].baseWeightWad = 0.05e18;
        markets[1].baseWeightWad = -0.05e18;
        markets[1].markPriceUsdWad = 120e18;
        markets[1].oraclePriceUsdWad = 100e18;

        AllocationPlanner.Plan memory result = _plan(config, _account(1_000e18), layers, markets);

        assertEq(result.targets[0].targetNotionalUsdWad, 100e18, "ideal long visible");
        assertEq(result.targets[1].targetNotionalUsdWad, -100e18, "ideal short visible");
        assertEq(result.targets[0].executableTargetSize, 0, "interval-unsafe long stopped");
        assertEq(result.targets[1].executableTargetSize, 0, "interval-unsafe short stopped");
        assertTrue(_has(result.globalReasonMask, planner.REASON_EXECUTABLE_CONSTRAINT_STOP()), "price interval stop");
    }

    function testExtremePriceDeviationStopsWithoutArithmeticRevert() public view {
        AllocationPlanner.PlanConfig memory config = _config();
        config.maxPriceDeviationWad = WAD;
        AllocationPlanner.MarketInput[] memory markets = _markets(1);
        markets[0].baseWeightWad = 0.1e18;
        markets[0].markPriceUsdWad = type(uint256).max;
        markets[0].oraclePriceUsdWad = 1;

        AllocationPlanner.Plan memory result = _plan(config, _account(1_000e18), _layers(1), markets);

        assertEq(result.targets[0].executableTargetSize, 0, "extreme divergence cannot open");
        assertTrue(_has(result.targets[0].reasonMask, planner.REASON_PRICE_DEVIATION()), "deviation reason");
        assertEq(uint256(result.riskMode), uint256(AllocationPlanner.RiskMode.DECREASE_ONLY), "safe mode");
    }

    function testNonzeroWeightNotionalUnderflowHasDustReason() public view {
        AllocationPlanner.MarketInput[] memory markets = _markets(1);
        markets[0].baseWeightWad = 1;
        markets[0].minOrderNotionalUsdWad = 0;

        AllocationPlanner.Plan memory result = _plan(_config(), _account(1), _layers(1), markets);

        assertEq(result.targets[0].targetNotionalUsdWad, 0, "sub-wei notional floors to zero");
        assertTrue(_has(result.targets[0].reasonMask, planner.REASON_TARGET_ROUNDED()), "rounding reason");
        assertTrue(_has(result.targets[0].reasonMask, planner.REASON_TARGET_DUST()), "dust reason");
    }

    function testFrozenExposureStopsHedgeReductionAtomically() public view {
        AllocationPlanner.PlanConfig memory config = _config();
        config.maxAbsNetExposureWad = 0;
        AllocationPlanner.MarketInput[] memory markets = _markets(2);
        markets[0].supported = false;
        markets[0].currentSize = 1e18;
        markets[1].currentSize = -1e18;

        AllocationPlanner.Plan memory result = _plan(config, _account(1_000e18), _layers(1), markets);

        assertEq(result.targets[0].executableTargetSize, 1e18, "unsupported long frozen");
        assertEq(result.targets[1].executableTargetSize, -1e18, "offsetting short retained");
        assertEq(result.deltas.length, 0, "closing only the hedge is forbidden");
        assertEq(result.estimatedInitialMarginUsdWad, type(uint256).max, "unpriceable margin sentinel");
        assertTrue(_has(result.globalReasonMask, planner.REASON_EXECUTABLE_CONSTRAINT_STOP()), "frozen exposure stop");
    }
}
