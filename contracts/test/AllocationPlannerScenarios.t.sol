// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {AllocationPlanner} from "../src/AllocationPlanner.sol";
import {PlannerTestBase} from "./PlannerTestBase.sol";

contract AllocationPlannerScenariosTest is PlannerTestBase {
    function testAllLongAllocations() public view {
        AllocationPlanner.PlanConfig memory config = _config();
        config.requestedPortfolioLeverageWad = 1.5e18;
        AllocationPlanner.MarketInput[] memory markets = _markets(3);
        markets[0].baseWeightWad = 0.2e18;
        markets[1].baseWeightWad = 0.3e18;
        markets[2].baseWeightWad = 0.1e18;

        AllocationPlanner.Plan memory result = _plan(config, _account(1_000e18), _layers(1), markets);

        _assertEq(result.targets.length, 3, "target count");
        _assertEq(result.targets[0].targetNotionalUsdWad, 300e18, "first long notional");
        _assertEq(result.targets[1].targetNotionalUsdWad, 450e18, "second long notional");
        _assertEq(result.targets[2].targetNotionalUsdWad, 150e18, "third long notional");
        _assertEq(result.deltas.length, 3, "all positions open");
        for (uint256 i; i < result.deltas.length; ++i) {
            _assertTrue(result.deltas[i].sizeDelta > 0, "long delta");
            _assertFalse(result.deltas[i].reduceOnly, "opening is not reduce-only");
            _assertEq(uint256(result.deltas[i].phase), uint256(AllocationPlanner.DeltaPhase.INCREASE), "phase");
        }
    }

    function testAllShortAllocations() public view {
        AllocationPlanner.PlanConfig memory config = _config();
        config.requestedPortfolioLeverageWad = 1.5e18;
        AllocationPlanner.MarketInput[] memory markets = _markets(3);
        markets[0].baseWeightWad = -0.2e18;
        markets[1].baseWeightWad = -0.3e18;
        markets[2].baseWeightWad = -0.1e18;

        AllocationPlanner.Plan memory result = _plan(config, _account(1_000e18), _layers(1), markets);

        _assertEq(result.targets[0].targetNotionalUsdWad, -300e18, "first short notional");
        _assertEq(result.targets[1].targetNotionalUsdWad, -450e18, "second short notional");
        _assertEq(result.targets[2].targetNotionalUsdWad, -150e18, "third short notional");
        _assertEq(result.deltas.length, 3, "all positions open");
        for (uint256 i; i < result.deltas.length; ++i) {
            _assertTrue(result.deltas[i].sizeDelta < 0, "short delta");
            _assertFalse(result.deltas[i].reduceOnly, "opening is not reduce-only");
        }
    }

    function testMarketNeutralAllocationPreservesGross() public view {
        AllocationPlanner.MarketInput[] memory markets = _markets(2);
        markets[0].baseWeightWad = 0.25e18;
        markets[1].baseWeightWad = -0.25e18;

        AllocationPlanner.Plan memory result = _plan(_config(), _account(1_000e18), _layers(1), markets);

        _assertEq(result.targets[0].targetNotionalUsdWad, 500e18, "neutral long");
        _assertEq(result.targets[1].targetNotionalUsdWad, -500e18, "neutral short");
        _assertEq(result.targets[0].targetNotionalUsdWad + result.targets[1].targetNotionalUsdWad, 0, "zero net");
        _assertEq(
            _abs(result.targets[0].targetNotionalUsdWad) + _abs(result.targets[1].targetNotionalUsdWad),
            1_000e18,
            "gross retained"
        );
    }

    function testOverOneHundredPercentGrossIsNotNormalizedAway() public view {
        AllocationPlanner.PlanConfig memory config = _config();
        config.requestedPortfolioLeverageWad = 1.5e18;
        AllocationPlanner.MarketInput[] memory markets = _markets(2);
        markets[0].baseWeightWad = 0.6e18;
        markets[1].baseWeightWad = -0.6e18;
        markets[0].requestedExchangeLeverageWad = 4e18;
        markets[1].requestedExchangeLeverageWad = 4e18;

        AllocationPlanner.Plan memory result = _plan(config, _account(1_000e18), _layers(1), markets);
        uint256 gross = _abs(result.targets[0].targetNotionalUsdWad) + _abs(result.targets[1].targetNotionalUsdWad);

        _assertEq(gross, 1_800e18, "180 percent gross remains");
        _assertFalse(_has(result.globalReasonMask, planner.REASON_GROSS_CLAMPED()), "not gross clamped");
    }

    function testPortfolioAndExchangeLeverageAreIndependent() public view {
        AllocationPlanner.PlanConfig memory config = _config();
        config.requestedPortfolioLeverageWad = 1e18;
        AllocationPlanner.MarketInput[] memory lowLeverageMarket = _markets(1);
        lowLeverageMarket[0].baseWeightWad = 0.5e18;
        lowLeverageMarket[0].requestedExchangeLeverageWad = 1.5e18;
        AllocationPlanner.MarketInput[] memory highLeverageMarket = _markets(1);
        highLeverageMarket[0].baseWeightWad = 0.5e18;
        highLeverageMarket[0].requestedExchangeLeverageWad = 4e18;

        AllocationPlanner.Plan memory low = _plan(config, _account(1_000e18), _layers(1), lowLeverageMarket);
        AllocationPlanner.Plan memory high = _plan(config, _account(1_000e18), _layers(1), highLeverageMarket);

        _assertEq(low.effectivePortfolioLeverageWad, 1.5e18, "portfolio leverage lower clamp");
        _assertTrue(_has(low.globalReasonMask, planner.REASON_PORTFOLIO_LEVERAGE_CLAMPED()), "portfolio clamp reason");
        _assertEq(low.targets[0].targetNotionalUsdWad, high.targets[0].targetNotionalUsdWad, "same target");
        _assertEq(low.targets[0].roundedTargetSize, high.targets[0].roundedTargetSize, "same size");
        _assertEq(low.targets[0].exchangeLeverageWad, 1.5e18, "low exchange setting");
        _assertEq(high.targets[0].exchangeLeverageWad, 4e18, "high exchange setting");
        _assertTrue(low.estimatedInitialMarginUsdWad > high.estimatedInitialMarginUsdWad, "margin only differs");
    }

    function testClosePhasePrecedesIncreasesAndSignFlipIsSplit() public view {
        AllocationPlanner.MarketInput[] memory markets = _markets(3);
        markets[0].baseWeightWad = -0.1e18;
        markets[0].currentSize = 3e18;
        markets[1].baseWeightWad = 0.05e18;
        markets[1].currentSize = 4e18;
        markets[2].baseWeightWad = 0.1e18;

        AllocationPlanner.Plan memory result = _plan(_config(), _account(1_000e18), _layers(1), markets);

        _assertEq(result.deltas.length, 4, "two reductions then two increases");
        _assertEq(result.deltas[0].marketId, 1, "flip close first");
        _assertEq(result.deltas[0].sizeDelta, -3e18, "full long close");
        _assertTrue(result.deltas[0].reduceOnly, "flip close reduce-only");
        _assertEq(result.deltas[1].marketId, 2, "same-sign reduction second");
        _assertEq(result.deltas[1].sizeDelta, -3e18, "reduce to one token");
        _assertTrue(result.deltas[1].reduceOnly, "reduction flag");
        _assertEq(result.deltas[2].marketId, 1, "flip open after every close");
        _assertEq(result.deltas[2].sizeDelta, -2e18, "short opening leg");
        _assertFalse(result.deltas[2].reduceOnly, "opening flag");
        _assertTrue(result.deltas[2].requiresFlat, "flip requires observed flat state");
        _assertEq(result.deltas[3].marketId, 3, "ordinary increase last");
        _assertFalse(result.deltas[3].requiresFlat, "ordinary increase");
        _assertTrue(_has(result.targets[0].reasonMask, planner.REASON_SIGN_FLIP()), "flip reason");
    }

    function testShortToLongSignFlip() public view {
        AllocationPlanner.MarketInput[] memory markets = _markets(1);
        markets[0].baseWeightWad = 0.1e18;
        markets[0].currentSize = -3e18;

        AllocationPlanner.Plan memory result = _plan(_config(), _account(1_000e18), _layers(1), markets);

        _assertEq(result.deltas.length, 2, "two flip legs");
        _assertEq(result.deltas[0].sizeDelta, 3e18, "close short");
        _assertTrue(result.deltas[0].reduceOnly, "close reduce only");
        _assertEq(result.deltas[1].sizeDelta, 2e18, "open long");
        _assertTrue(result.deltas[1].requiresFlat, "flat prerequisite");
    }

    function testConservativeEquityAndMarkRounding() public view {
        AllocationPlanner.AccountState memory account = _account(1_000e18);
        account.vaultEquityUsdWad = 900e18;
        AllocationPlanner.PlanConfig memory config = _config();
        config.requestedPortfolioLeverageWad = 1.5e18;
        AllocationPlanner.MarketInput[] memory markets = _markets(1);
        markets[0].baseWeightWad = 0.2e18;
        markets[0].markPriceUsdWad = 120e18;
        markets[0].oraclePriceUsdWad = 100e18;

        AllocationPlanner.Plan memory result = _plan(config, account, _layers(1), markets);

        _assertEq(result.conservativeEquityUsdWad, 900e18, "lower equity selected");
        _assertEq(result.targets[0].targetNotionalUsdWad, 270e18, "notional from conservative equity");
        _assertEq(result.targets[0].conservativePriceUsdWad, 120e18, "higher mark selected for sizing");
        _assertEq(result.targets[0].roundedTargetSize, 2.25e18, "size rounded toward zero");
    }

    function testMixedDecimalsUseAtomicUnitsAndExplicitLotRounding() public view {
        AllocationPlanner.PlanConfig memory config = _config();
        config.requestedPortfolioLeverageWad = 1.5e18;
        AllocationPlanner.MarketInput[] memory markets = _markets(3);
        markets[0].baseWeightWad = 0.2e18;
        markets[0].sizeDecimals = 6;
        markets[0].sizeIncrement = 100;
        markets[0].markPriceUsdWad = 7e18;
        markets[0].oraclePriceUsdWad = 7e18;
        markets[1].baseWeightWad = -0.1e18;
        markets[1].sizeDecimals = 8;
        markets[1].sizeIncrement = 1_000;
        markets[1].markPriceUsdWad = 3e18;
        markets[1].oraclePriceUsdWad = 3e18;
        markets[2].baseWeightWad = 0.05e18;
        markets[2].sizeDecimals = 18;
        markets[2].sizeIncrement = 1e14;
        markets[2].markPriceUsdWad = 11e18;
        markets[2].oraclePriceUsdWad = 11e18;

        AllocationPlanner.Plan memory result = _plan(config, _account(1_000e18), _layers(1), markets);

        _assertEq(result.targets[0].roundedTargetSize, 42_857_100, "six decimal lot floor");
        _assertEq(result.targets[1].roundedTargetSize, -5_000_000_000, "eight decimal short");
        _assertEq(result.targets[2].roundedTargetSize, 6_818_100_000_000_000_000, "eighteen decimal lot floor");
        _assertTrue(_has(result.targets[0].reasonMask, planner.REASON_TARGET_ROUNDED()), "round reason six");
        _assertTrue(_has(result.targets[2].reasonMask, planner.REASON_TARGET_ROUNDED()), "round reason eighteen");
    }

    function testUnderwaterEquityOnlyProducesClosures() public view {
        AllocationPlanner.AccountState memory account = _account(1_000e18);
        account.venueEquityUsdWad = -1;
        AllocationPlanner.MarketInput[] memory markets = _markets(2);
        markets[0].baseWeightWad = 0.4e18;
        markets[0].currentSize = 3e18;
        markets[1].baseWeightWad = -0.4e18;
        markets[1].currentSize = -4e18;

        AllocationPlanner.Plan memory result = _plan(_config(), account, _layers(1), markets);

        _assertEq(uint256(result.riskMode), uint256(AllocationPlanner.RiskMode.FLATTEN), "flatten mode");
        _assertEq(result.conservativeEquityUsdWad, 0, "zero conservative equity");
        _assertEq(result.deltas.length, 2, "two closes");
        for (uint256 i; i < result.deltas.length; ++i) {
            _assertTrue(result.deltas[i].reduceOnly, "underwater reduce-only");
            _assertEq(uint256(result.deltas[i].phase), uint256(AllocationPlanner.DeltaPhase.REDUCE), "reduce phase");
        }
        _assertTrue(_has(result.globalReasonMask, planner.REASON_UNDERWATER_EQUITY()), "underwater reason");
    }

    function testIdenticalInputIsByteDeterministic() public view {
        AllocationPlanner.MarketInput[] memory markets = _markets(2);
        markets[0].baseWeightWad = 0.33e18;
        markets[0].crowdBiasWad = -0.07e18;
        markets[1].baseWeightWad = -0.41e18;
        markets[1].crowdBiasWad = 0.03e18;

        AllocationPlanner.PlanConfig memory config = _config();
        AllocationPlanner.AccountState memory account = _account(10_000e18);
        AllocationPlanner.LayerLimit[] memory layers = _layers(1);
        AllocationPlanner.Plan memory first = _plan(config, account, layers, markets);
        AllocationPlanner.Plan memory second = _plan(config, account, layers, markets);

        _assertTrue(keccak256(abi.encode(first)) == keccak256(abi.encode(second)), "identical ABI output");
        _assertTrue(first.snapshotHash == keccak256(abi.encode(config, account, layers, markets)), "snapshot binding");
    }
}
