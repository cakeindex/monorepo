// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {AllocationPlanner} from "../src/AllocationPlanner.sol";
import {PlannerTestBase} from "./PlannerTestBase.sol";

contract AllocationPlannerFuzzTest is PlannerTestBase {
    function testFuzzSignedConstraintsHold(int128 first, int128 second, int128 third) public view {
        AllocationPlanner.PlanConfig memory config = _config();
        config.maxGrossExposureWad = 1.5e18;
        config.maxAbsNetExposureWad = 0.4e18;
        config.maxConcentrationExposureWad = 0.8e18;
        config.maxCollateralUtilizationWad = 0.6e18;
        AllocationPlanner.LayerLimit[] memory layers = _layers(1);
        layers[0].maxGrossExposureWad = 1.2e18;
        layers[0].maxAbsNetExposureWad = 0.3e18;
        AllocationPlanner.MarketInput[] memory markets = _markets(3);
        markets[0].baseWeightWad = _boundSigned(int256(first), -1e18, 1e18);
        markets[1].baseWeightWad = _boundSigned(int256(second), -1e18, 1e18);
        markets[2].baseWeightWad = _boundSigned(int256(third), -1e18, 1e18);
        for (uint256 i; i < markets.length; ++i) {
            markets[i].requestedExchangeLeverageWad = 4e18;
            markets[i].maxPositionNotionalUsdWad = 700e18;
        }

        AllocationPlanner.Plan memory result = _plan(config, _account(1_000e18), layers, markets);
        uint256 gross;
        int256 net;
        uint256 executableGross;
        int256 executableNet;
        for (uint256 i; i < result.targets.length; ++i) {
            uint256 magnitude = _abs(result.targets[i].targetNotionalUsdWad);
            _assertLe(magnitude, 800e18, "concentration cap");
            _assertLe(magnitude, 700e18, "asset notional cap");
            gross += magnitude;
            net += result.targets[i].targetNotionalUsdWad;
            uint256 executableNotional = _abs(result.targets[i].executableTargetSize) * 100;
            executableGross += executableNotional;
            // Fixture caps keep executable notional far below int256.max.
            // forge-lint: disable-next-line(unsafe-typecast)
            int256 signedExecutableNotional = int256(executableNotional);
            executableNet += result.targets[i].executableTargetSize < 0
                ? -signedExecutableNotional
                : signedExecutableNotional;
        }

        _assertLe(gross, 1_200e18, "layer gross is tightest");
        _assertLe(gross, 1_500e18, "global gross");
        _assertLe(_abs(net), 300e18, "layer net is tightest");
        _assertLe(_abs(net), 400e18, "global net");
        _assertLe(executableGross, 1_200e18, "executable layer gross");
        _assertLe(_abs(executableNet), 300e18, "executable layer net");
        _assertLe(result.estimatedInitialMarginUsdWad, 600e18, "collateral budget");
        _assertLe(result.deltas.length, 2 * markets.length, "batch bound");
    }

    function testFuzzSignFlipAlwaysClosesBeforeOpening(uint96 rawCurrent, uint96 rawWeight, bool longToShort)
        public
        view
    {
        uint256 currentMagnitude = _bound(uint256(rawCurrent), 1e16, 10_000e18);
        int256 allocationMagnitude = int256(_bound(uint256(rawWeight), 0.01e18, 0.5e18));
        AllocationPlanner.MarketInput[] memory markets = _markets(1);
        markets[0].sizeIncrement = 1;
        markets[0].baseWeightWad = longToShort ? -allocationMagnitude : allocationMagnitude;
        // _bound limits the magnitude well below int256.max.
        // forge-lint: disable-next-line(unsafe-typecast)
        int256 signedCurrent = int256(currentMagnitude);
        markets[0].currentSize = longToShort ? signedCurrent : -signedCurrent;
        markets[0].minOrderNotionalUsdWad = 0;

        AllocationPlanner.Plan memory result = _plan(_config(), _account(1_000_000e18), _layers(1), markets);

        _assertEq(result.deltas.length, 2, "every non-dust flip has two legs");
        _assertTrue(result.deltas[0].reduceOnly, "close first");
        _assertEq(uint256(result.deltas[0].phase), uint256(AllocationPlanner.DeltaPhase.REDUCE), "phase zero");
        _assertEq(result.deltas[0].sizeDelta, -markets[0].currentSize, "first leg exactly closes current");
        _assertFalse(result.deltas[1].reduceOnly, "open second");
        _assertEq(uint256(result.deltas[1].phase), uint256(AllocationPlanner.DeltaPhase.INCREASE), "phase one");
        _assertTrue(result.deltas[1].requiresFlat, "executor must observe flat");
        _assertEq(
            markets[0].currentSize + result.deltas[0].sizeDelta + result.deltas[1].sizeDelta,
            result.targets[0].executableTargetSize,
            "deltas reach target"
        );
    }

    function testFuzzUnderwaterNeverEmitsIncrease(int96 rawCurrentA, int96 rawCurrentB, int96 rawWeight) public view {
        int256 currentA = _boundSigned(int256(rawCurrentA), -1_000e18, 1_000e18);
        int256 currentB = _boundSigned(int256(rawCurrentB), -1_000e18, 1_000e18);
        int256 weight = _boundSigned(int256(rawWeight), -1e18, 1e18);
        AllocationPlanner.AccountState memory account = _account(1_000e18);
        account.venueEquityUsdWad = -1;
        AllocationPlanner.MarketInput[] memory markets = _markets(2);
        markets[0].sizeIncrement = 1;
        markets[0].baseWeightWad = weight;
        markets[0].currentSize = currentA;
        markets[0].minOrderNotionalUsdWad = 0;
        markets[1].baseWeightWad = -weight;
        markets[1].sizeIncrement = 1;
        markets[1].currentSize = currentB;
        markets[1].minOrderNotionalUsdWad = 0;

        AllocationPlanner.Plan memory result = _plan(_config(), account, _layers(1), markets);

        _assertEq(uint256(result.riskMode), uint256(AllocationPlanner.RiskMode.FLATTEN), "underwater mode");
        _assertEq(result.targets[0].executableTargetSize, 0, "first flat");
        _assertEq(result.targets[1].executableTargetSize, 0, "second flat");
        for (uint256 i; i < result.deltas.length; ++i) {
            _assertTrue(result.deltas[i].reduceOnly, "no increase");
            _assertEq(uint256(result.deltas[i].phase), uint256(AllocationPlanner.DeltaPhase.REDUCE), "phase");
        }
    }

    function testFuzzMixedDecimalRoundingNeverExceedsTarget(
        uint8 rawDecimals,
        uint96 rawPrice,
        uint96 rawEquity,
        uint96 rawWeight,
        uint32 rawIncrement,
        bool shortTarget
    ) public view {
        uint8 decimals = uint8(_bound(uint256(rawDecimals), 0, 30));
        uint256 price = _bound(uint256(rawPrice), 1e16, 10_000e18);
        uint256 equity = _bound(uint256(rawEquity), 100e18, 1_000_000e18);
        int256 weight = int256(_bound(uint256(rawWeight), 1e14, 1e18));
        AllocationPlanner.MarketInput[] memory markets = _markets(1);
        markets[0].baseWeightWad = shortTarget ? -weight : weight;
        markets[0].sizeDecimals = decimals;
        uint256 scale = 10 ** uint256(decimals);
        uint256 maximumIncrement = scale < 1e9 ? scale : 1e9;
        markets[0].sizeIncrement = _bound(uint256(rawIncrement), 1, maximumIncrement);
        markets[0].minOrderNotionalUsdWad = 0;
        markets[0].markPriceUsdWad = price;
        markets[0].oraclePriceUsdWad = price;

        AllocationPlanner.Plan memory result = _plan(_config(), _account(equity), _layers(1), markets);
        uint256 atoms = _abs(result.targets[0].roundedTargetSize);
        uint256 representedNotional = atoms * price / scale;
        uint256 targetNotional = _abs(result.targets[0].targetNotionalUsdWad);

        _assertLe(representedNotional, targetNotional, "rounding cannot add exposure");
        _assertEq(atoms % markets[0].sizeIncrement, 0, "target is lot aligned");
        uint256 nextLot = atoms + markets[0].sizeIncrement;
        _assertTrue(nextLot * price > targetNotional * scale, "next full lot exceeds target");
    }

    function testFuzzDeterministicBatchEncoding(int96 first, int96 second, uint64 timestamp) public view {
        AllocationPlanner.PlanConfig memory config = _config();
        config.nowTimestamp = timestamp;
        config.maxPriceAge = type(uint64).max;
        config.maxFuturePriceSkew = type(uint64).max;
        AllocationPlanner.MarketInput[] memory markets = _markets(2);
        markets[0].baseWeightWad = _boundSigned(int256(first), -1e18, 1e18);
        markets[1].baseWeightWad = _boundSigned(int256(second), -1e18, 1e18);
        markets[0].markTimestamp = timestamp;
        markets[0].oracleTimestamp = timestamp;
        markets[1].markTimestamp = timestamp;
        markets[1].oracleTimestamp = timestamp;

        AllocationPlanner.Plan memory firstPlan = _plan(config, _account(1_000e18), _layers(1), markets);
        AllocationPlanner.Plan memory secondPlan = _plan(config, _account(1_000e18), _layers(1), markets);

        _assertTrue(keccak256(abi.encode(firstPlan)) == keccak256(abi.encode(secondPlan)), "deterministic");
    }
}
