// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { ICakeSafetyControls } from "../src/interfaces/ICakeSafetyControls.sol";
import { CakeSafetyControls } from "../src/security/CakeSafetyControls.sol";
import { CakeSafetyTestBase } from "./CakeSafetyTestBase.sol";

contract CakeSafetyRiskGatesTest is CakeSafetyTestBase {
    function testMaxDrawdownStopsRiskIncrease() public {
        ICakeSafetyControls.RiskState memory current = _riskBaseState(1_000 * USD, 1_000 * USD);
        ICakeSafetyControls.RiskState memory projected = _copyWith(current, 799 * USD, 2_000 * USD, 400 * USD);

        _expectProjectedRiskRevert(
            current,
            projected,
            abi.encodeWithSelector(CakeSafetyControls.RiskMaximumExceeded.selector, METRIC_DRAWDOWN, 2_010, 2_000)
        );
    }

    function testDailyLossStopsRiskIncreaseIndependentlyOfDrawdown() public {
        ICakeSafetyControls.RiskState memory current = _riskBaseState(900 * USD, 1_000 * USD);
        ICakeSafetyControls.RiskState memory projected = _copyWith(current, 899 * USD, 2_000 * USD, 400 * USD);

        _expectProjectedRiskRevert(
            current,
            projected,
            abi.encodeWithSelector(CakeSafetyControls.RiskMaximumExceeded.selector, METRIC_DAILY_LOSS, 1_010, 1_000)
        );
    }

    function testMinimumMarginStopsRiskIncrease() public {
        ICakeSafetyControls.RiskState memory current = _riskBaseState(1_000 * USD, 1_000 * USD);
        ICakeSafetyControls.RiskState memory projected = _copyWith(current, 1_000 * USD, 2_000 * USD, 501 * USD);

        _expectProjectedRiskRevert(
            current,
            projected,
            abi.encodeWithSelector(CakeSafetyControls.RiskMinimumNotMet.selector, METRIC_MARGIN, 19_960, 20_000)
        );
    }

    function testMaximumLeverageStopsRiskIncrease() public {
        ICakeSafetyControls.RiskState memory current = _riskBaseState(1_000 * USD, 1_000 * USD);
        ICakeSafetyControls.RiskState memory projected = _copyWith(current, 1_000 * USD, 3_001 * USD, 400 * USD);

        _expectProjectedRiskRevert(
            current,
            projected,
            abi.encodeWithSelector(CakeSafetyControls.RiskMaximumExceeded.selector, METRIC_LEVERAGE, 30_010, 30_000)
        );
    }

    function testMaximumGrossExposureStopsRiskIncreaseIndependentlyOfLeverage() public {
        ICakeSafetyControls.RiskState memory current =
            _state(2_000 * USD, 2_000 * USD, 400 * USD, 2_000 * USD, 2_000 * USD, uint64(block.timestamp));
        ICakeSafetyControls.RiskState memory projected = _copyWith(current, 2_000 * USD, 5_001 * USD, 400 * USD);

        _expectProjectedRiskRevert(
            current,
            projected,
            abi.encodeWithSelector(
                CakeSafetyControls.RiskMaximumExceeded.selector, METRIC_GROSS_EXPOSURE, 5_001 * USD, 5_000 * USD
            )
        );
    }

    function testPerMarketCapStopsRiskIncrease() public {
        _enableMarket(250 * USD);
        ICakeSafetyControls.RiskState memory current = _riskBaseState(1_000 * USD, 1_000 * USD);
        ICakeSafetyControls.RiskState memory projected = _copyWith(current, 1_000 * USD, 2_001 * USD, 400 * USD);
        safety.setRiskState(current);
        safety.setAssessment(
            _assessment(
                keccak256("market-cap-plan"),
                current,
                projected,
                100 * USD,
                251 * USD,
                _requiredReservation(current, projected, 100 * USD, 251 * USD)
            )
        );

        ICakeSafetyControls.LimitOrder memory order = _order(11, false);
        vm.expectRevert(
            abi.encodeWithSelector(
                CakeSafetyControls.RiskMaximumExceeded.selector, METRIC_MARKET_EXPOSURE, 251 * USD, 250 * USD
            )
        );
        vm.prank(KEEPER);
        safety.submitLimitOrder(order);
        assertEq(writer.callCount(), 0);
    }

    function testDisabledMarketStopsRiskIncrease() public {
        ICakeSafetyControls.RiskState memory current = _healthyState();
        ICakeSafetyControls.RiskState memory projected = _copyWith(current, 995 * USD, 2_100 * USD, 420 * USD);
        safety.setAssessment(
            _assessment(
                keccak256("disabled-market-plan"),
                current,
                projected,
                100 * USD,
                200 * USD,
                _requiredReservation(current, projected, 100 * USD, 200 * USD)
            )
        );

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.MarketNotEnabled.selector, MARKET));
        vm.prank(KEEPER);
        safety.submitLimitOrder(_order(12, false));
        assertEq(writer.callCount(), 0);
    }

    function testStalePriceStopsRiskIncrease() public {
        _enableMarket(1_000 * USD);
        ICakeSafetyControls.RiskState memory current = _riskBaseState(1_000 * USD, 1_000 * USD);
        current.oldestPriceTimestamp = uint64(block.timestamp - 1 hours - 1);
        ICakeSafetyControls.RiskState memory projected = _copyWith(current, 1_000 * USD, 2_001 * USD, 400 * USD);
        safety.setRiskState(current);
        safety.setAssessment(
            _assessment(
                keccak256("stale-price-plan"),
                current,
                projected,
                100 * USD,
                101 * USD,
                _requiredReservation(current, projected, 100 * USD, 101 * USD)
            )
        );

        vm.expectRevert(
            abi.encodeWithSelector(
                CakeSafetyControls.PriceIsStale.selector, current.oldestPriceTimestamp, uint48(1 hours)
            )
        );
        vm.prank(KEEPER);
        safety.submitLimitOrder(_order(13, false));
    }

    function testFuturePriceTimestampStopsRiskIncrease() public {
        _enableMarket(1_000 * USD);
        ICakeSafetyControls.RiskState memory current = _riskBaseState(1_000 * USD, 1_000 * USD);
        current.oldestPriceTimestamp = uint64(block.timestamp + 1);
        current.newestPriceTimestamp = current.oldestPriceTimestamp;
        ICakeSafetyControls.RiskState memory projected = _copyWith(current, 1_000 * USD, 2_001 * USD, 400 * USD);
        safety.setRiskState(current);
        safety.setAssessment(
            _assessment(
                keccak256("future-price-plan"),
                current,
                projected,
                100 * USD,
                101 * USD,
                _requiredReservation(current, projected, 100 * USD, 101 * USD)
            )
        );

        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.PriceTimestampInFuture.selector, current.oldestPriceTimestamp)
        );
        vm.prank(KEEPER);
        safety.submitLimitOrder(_order(14, false));
    }

    function testNewestComponentPriceCannotBeFutureDated() public {
        _enableMarket(1_000 * USD);
        ICakeSafetyControls.RiskState memory current = _riskBaseState(1_000 * USD, 1_000 * USD);
        current.newestPriceTimestamp = uint64(block.timestamp + 1);
        ICakeSafetyControls.RiskState memory projected = _copyWith(current, 1_000 * USD, 2_001 * USD, 400 * USD);
        projected.oldestPriceTimestamp = current.oldestPriceTimestamp;
        projected.newestPriceTimestamp = current.newestPriceTimestamp;
        safety.setRiskState(current);
        safety.setAssessment(
            _assessment(
                keccak256("future-component-plan"),
                current,
                projected,
                100 * USD,
                101 * USD,
                _requiredReservation(current, projected, 100 * USD, 101 * USD)
            )
        );

        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.PriceTimestampInFuture.selector, current.newestPriceTimestamp)
        );
        vm.prank(KEEPER);
        safety.submitLimitOrder(_order(140, false));
    }

    function testReservationWorstCaseCannotHideBehindOptimisticProjection() public {
        _enableMarket(1_000 * USD);
        ICakeSafetyControls.RiskState memory current = _riskBaseState(1_000 * USD, 1_000 * USD);
        ICakeSafetyControls.RiskState memory projected = _copyWith(current, 1_000 * USD, 2_100 * USD, 400 * USD);
        ICakeSafetyControls.RiskReservation memory conservative = ICakeSafetyControls.RiskReservation({
            grossExposureUsd: 1_100 * USD, marginRequirementUsd: 0, lossUsd: 0, marketExposureUsd: 100 * USD
        });
        safety.setRiskState(current);
        safety.setAssessment(
            _assessment(keccak256("conservative-plan"), current, projected, 100 * USD, 200 * USD, conservative)
        );

        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.RiskMaximumExceeded.selector, METRIC_LEVERAGE, 31_000, 30_000)
        );
        vm.prank(KEEPER);
        safety.submitLimitOrder(_order(15, false));
    }

    function testRiskIncreaseRequiresNonzeroExposureReservation() public {
        _enableMarket(1_000 * USD);
        ICakeSafetyControls.RiskState memory current = _riskBaseState(1_000 * USD, 1_000 * USD);
        safety.setRiskState(current);
        safety.setAssessment(
            _assessment(keccak256("zero-reservation-plan"), current, current, 100 * USD, 100 * USD, _zeroReservation())
        );
        ICakeSafetyControls.LimitOrder memory order = _order(16, false);
        bytes32 actionKey = keccak256(safety.encodeLimitOrder(order));

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.InvalidRiskAssessment.selector, actionKey));
        vm.prank(KEEPER);
        safety.submitLimitOrder(order);
    }

    function testUnderReservedAssessmentIsRejected() public {
        _enableMarket(1_000 * USD);
        ICakeSafetyControls.RiskState memory current = _healthyState();
        ICakeSafetyControls.RiskState memory projected = _copyWith(current, 995 * USD, 2_100 * USD, 420 * USD);
        ICakeSafetyControls.RiskReservation memory underReserved =
            _requiredReservation(current, projected, 100 * USD, 200 * USD);
        underReserved.grossExposureUsd -= 1;
        safety.setAssessment(
            _assessment(keccak256("under-reserved-plan"), current, projected, 100 * USD, 200 * USD, underReserved)
        );
        ICakeSafetyControls.LimitOrder memory order = _order(17, false);
        bytes32 actionKey = keccak256(safety.encodeLimitOrder(order));

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.InvalidRiskAssessment.selector, actionKey));
        vm.prank(KEEPER);
        safety.submitLimitOrder(order);
        assertEq(writer.callCount(), 0);
    }

    function testDepositGateChecksEveryGlobalRiskLimit() public {
        uint64 nowTimestamp = uint64(block.timestamp);

        safety.setRiskState(_state(799 * USD, 0, 0, 1_000 * USD, 799 * USD, nowTimestamp));
        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.RiskMaximumExceeded.selector, METRIC_DRAWDOWN, 2_010, 2_000)
        );
        safety.checkDepositAllowed();

        safety.setRiskState(_state(899 * USD, 0, 0, 899 * USD, 1_000 * USD, nowTimestamp));
        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.RiskMaximumExceeded.selector, METRIC_DAILY_LOSS, 1_010, 1_000)
        );
        safety.checkDepositAllowed();

        safety.setRiskState(_state(1_000 * USD, 0, 501 * USD, 1_000 * USD, 1_000 * USD, nowTimestamp));
        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.RiskMinimumNotMet.selector, METRIC_MARGIN, 19_960, 20_000)
        );
        safety.checkDepositAllowed();

        safety.setRiskState(_state(1_000 * USD, 3_001 * USD, 0, 1_000 * USD, 1_000 * USD, nowTimestamp));
        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.RiskMaximumExceeded.selector, METRIC_LEVERAGE, 30_010, 30_000)
        );
        safety.checkDepositAllowed();

        safety.setRiskState(_state(2_000 * USD, 5_001 * USD, 0, 2_000 * USD, 2_000 * USD, nowTimestamp));
        vm.expectRevert(
            abi.encodeWithSelector(
                CakeSafetyControls.RiskMaximumExceeded.selector, METRIC_GROSS_EXPOSURE, 5_001 * USD, 5_000 * USD
            )
        );
        safety.checkDepositAllowed();

        safety.setRiskState(_state(1_000 * USD, 0, 0, 1_000 * USD, 1_000 * USD, uint64(block.timestamp - 1 hours - 1)));
        vm.expectRevert(
            abi.encodeWithSelector(
                CakeSafetyControls.PriceIsStale.selector, uint64(block.timestamp - 1 hours - 1), uint48(1 hours)
            )
        );
        safety.checkDepositAllowed();
    }

    function testNonemptyVaultCannotUseZeroLossBaselines() public {
        uint64 timestamp = uint64(block.timestamp);
        safety.setRiskState(_state(1_000 * USD, 0, 0, 0, 1_000 * USD, timestamp));
        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.InvalidRiskBaseline.selector, METRIC_DRAWDOWN));
        safety.checkDepositAllowed();

        safety.setRiskState(_state(1_000 * USD, 0, 0, 1_000 * USD, 0, timestamp));
        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.InvalidRiskBaseline.selector, METRIC_DAILY_LOSS));
        safety.checkDepositAllowed();
    }

    function testMaximumRatiosRoundUpRatherThanFailingOpenBelowOneBasisPoint() public {
        uint64 timestamp = uint64(block.timestamp);
        safety.setRiskState(_state(800 * USD - 1, 0, 0, 1_000 * USD, 800 * USD - 1, timestamp));
        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.RiskMaximumExceeded.selector, METRIC_DRAWDOWN, 2_001, 2_000)
        );
        safety.checkDepositAllowed();

        safety.setRiskState(_state(1_000 * USD, 3_000 * USD + 1, 0, 1_000 * USD, 1_000 * USD, timestamp));
        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.RiskMaximumExceeded.selector, METRIC_LEVERAGE, 30_001, 30_000)
        );
        safety.checkDepositAllowed();
    }

    function testInvalidRiskConfigurationCannotBeScheduledByManager() public {
        ICakeSafetyControls.RiskLimits memory invalid = _defaultLimits();
        invalid.maxDrawdownBps = 10_001;

        vm.expectRevert(CakeSafetyControls.InvalidRiskLimits.selector);
        vm.prank(MANAGER);
        safety.scheduleRiskLimits(invalid);
    }

    function _expectProjectedRiskRevert(
        ICakeSafetyControls.RiskState memory current,
        ICakeSafetyControls.RiskState memory projected,
        bytes memory expectedError
    ) private {
        _enableMarket(10_000 * USD);
        current.oldestPriceTimestamp = uint64(block.timestamp);
        current.newestPriceTimestamp = uint64(block.timestamp);
        projected.oldestPriceTimestamp = uint64(block.timestamp);
        projected.newestPriceTimestamp = uint64(block.timestamp);
        safety.setRiskState(current);
        safety.setAssessment(
            _assessment(
                keccak256(abi.encode(projected)),
                current,
                projected,
                100 * USD,
                101 * USD,
                _requiredReservation(current, projected, 100 * USD, 101 * USD)
            )
        );

        vm.expectRevert(expectedError);
        vm.prank(KEEPER);
        safety.submitLimitOrder(_order(10, false));
        assertEq(writer.callCount(), 0);
    }

    function _riskBaseState(uint256 highWaterMarkUsd, uint256 dayStartNavUsd)
        private
        view
        returns (ICakeSafetyControls.RiskState memory)
    {
        return _state(1_000 * USD, 2_000 * USD, 400 * USD, highWaterMarkUsd, dayStartNavUsd, uint64(block.timestamp));
    }

    function _copyWith(
        ICakeSafetyControls.RiskState memory template,
        uint256 equityUsd,
        uint256 grossExposureUsd,
        uint256 marginRequirementUsd
    ) private pure returns (ICakeSafetyControls.RiskState memory) {
        return _state(
            equityUsd,
            grossExposureUsd,
            marginRequirementUsd,
            template.highWaterMarkUsd,
            template.dayStartNavUsd,
            template.oldestPriceTimestamp
        );
    }
}
