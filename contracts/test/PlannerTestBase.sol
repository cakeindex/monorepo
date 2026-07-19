// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { AllocationPlanner } from "../src/AllocationPlanner.sol";
import { TestBase } from "./TestBase.sol";

abstract contract PlannerTestBase is TestBase {
    uint256 internal constant WAD = 1e18;
    AllocationPlanner internal planner;

    error AssertionFailed(string message);

    function setUp() public {
        planner = new AllocationPlanner();
    }

    function _config() internal pure returns (AllocationPlanner.PlanConfig memory config) {
        config.minPortfolioLeverageWad = 1.5e18;
        config.maxPortfolioLeverageWad = 4e18;
        config.requestedPortfolioLeverageWad = 2e18;
        config.maxGrossExposureWad = 4e18;
        config.maxAbsNetExposureWad = 4e18;
        config.maxConcentrationExposureWad = 4e18;
        config.maxCollateralUtilizationWad = WAD;
        config.drawdownTriggerWad = 0.2e18;
        config.criticalDrawdownWad = 0.5e18;
        config.drawdownRiskFactorWad = 0.5e18;
        config.minMarginBufferWad = 0.1e18;
        config.criticalMarginBufferWad = 0.02e18;
        config.lowMarginRiskFactorWad = 0.5e18;
        config.maxPriceDeviationWad = 0.2e18;
        config.nowTimestamp = 1_000;
        config.maxPriceAge = 100;
        config.maxFuturePriceSkew = 5;
    }

    function _account(uint256 equityUsdWad) internal pure returns (AllocationPlanner.AccountState memory account) {
        if (equityUsdWad > uint256(type(int256).max)) revert AssertionFailed("fixture equity range");
        // The fixture range check proves this cast is safe.
        // forge-lint: disable-next-line(unsafe-typecast)
        account.venueEquityUsdWad = int256(equityUsdWad);
        account.vaultEquityUsdWad = equityUsdWad;
        account.collateralUsdWad = equityUsdWad;
        account.peakEquityUsdWad = equityUsdWad;
    }

    function _layers(uint256 count) internal pure returns (AllocationPlanner.LayerLimit[] memory layers) {
        if (count > type(uint32).max) revert AssertionFailed("fixture layer count");
        layers = new AllocationPlanner.LayerLimit[](count);
        for (uint256 i; i < count; ++i) {
            // The fixture count check bounds every generated ID to uint32.
            // forge-lint: disable-next-line(unsafe-typecast)
            layers[i].layerId = uint32(i + 1);
            layers[i].maxGrossExposureWad = 4e18;
            layers[i].maxAbsNetExposureWad = 4e18;
        }
    }

    function _markets(uint256 count) internal pure returns (AllocationPlanner.MarketInput[] memory markets) {
        if (count > type(uint32).max) revert AssertionFailed("fixture market count");
        markets = new AllocationPlanner.MarketInput[](count);
        for (uint256 i; i < count; ++i) {
            // The fixture count check bounds every generated ID to uint32.
            // forge-lint: disable-next-line(unsafe-typecast)
            markets[i].marketId = uint32(i + 1);
            markets[i].layerId = 1;
            markets[i].sizeDecimals = 18;
            markets[i].supported = true;
            markets[i].maxAbsCrowdBiasWad = WAD;
            markets[i].maxLongExposureWad = 4e18;
            markets[i].maxShortExposureWad = 4e18;
            markets[i].minOrderNotionalUsdWad = WAD;
            markets[i].sizeIncrement = 1e12;
            markets[i].minExchangeLeverageWad = 1.5e18;
            markets[i].maxExchangeLeverageWad = 4e18;
            markets[i].requestedExchangeLeverageWad = 2e18;
            markets[i].markPriceUsdWad = 100e18;
            markets[i].oraclePriceUsdWad = 100e18;
            markets[i].markTimestamp = 1_000;
            markets[i].oracleTimestamp = 1_000;
        }
    }

    function _plan(
        AllocationPlanner.PlanConfig memory config,
        AllocationPlanner.AccountState memory account,
        AllocationPlanner.LayerLimit[] memory layers,
        AllocationPlanner.MarketInput[] memory markets
    ) internal view returns (AllocationPlanner.Plan memory) {
        return planner.plan(config, account, layers, markets);
    }

    function _has(uint256 value, uint256 flag) internal pure returns (bool) {
        return value & flag != 0;
    }
}
