// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { ICakeSafetyControls } from "../src/interfaces/ICakeSafetyControls.sol";
import { ICoreWriter } from "../src/interfaces/ICoreWriter.sol";
import { CakeSafetyControls } from "../src/security/CakeSafetyControls.sol";
import { TestBase } from "./TestBase.sol";

contract MockCoreWriter is ICoreWriter {
    bytes[] private _actions;
    address public lastSender;

    function sendRawAction(bytes calldata data) external {
        lastSender = msg.sender;
        _actions.push(data);
    }

    function callCount() external view returns (uint256) {
        return _actions.length;
    }

    function actionAt(uint256 index) external view returns (bytes memory) {
        return _actions[index];
    }

    function lastAction() external view returns (bytes memory) {
        return _actions[_actions.length - 1];
    }
}

contract CakeSafetyHarness is CakeSafetyControls {
    RiskState private _state;
    ActionAssessment private _assessment;
    mapping(bytes32 actionKey => bool finalized) private _finalized;
    bool private _denyCancellation;
    uint256 public settledLiabilityUsd;

    constructor(
        address initialAdmin,
        address initialManager,
        address initialKeeper,
        address initialPauser,
        address initialFeeRecipient,
        uint48 initialGovernanceDelay,
        RiskLimits memory initialRiskLimits
    )
        CakeSafetyControls(
            initialAdmin,
            initialManager,
            initialKeeper,
            initialPauser,
            initialFeeRecipient,
            initialGovernanceDelay,
            initialRiskLimits
        )
    { }

    function setRiskState(RiskState calldata state_) external {
        _state = state_;
    }

    function setAssessment(ActionAssessment calldata assessment_) external {
        _assessment = assessment_;
    }

    function setFinalized(bytes32 actionKey, bool finalized) external {
        _finalized[actionKey] = finalized;
    }

    function setDenyCancellation(bool denied) external {
        _denyCancellation = denied;
    }

    function checkFeeRecipient(address account) external view {
        _checkFeeRecipient(account);
    }

    function settleLiability(uint256 amountUsd) external {
        _checkSettlementAllowed();
        settledLiabilityUsd += amountUsd;
    }

    function _currentRiskState() internal view override returns (RiskState memory) {
        return _state;
    }

    function _assessLimitOrder(LimitOrder memory, bytes memory)
        internal
        view
        override
        returns (ActionAssessment memory)
    {
        return _assessment;
    }

    function _authorizeCancellation(uint24 actionId, uint32 market, uint128 orderIdentifier, bytes memory encodedAction)
        internal
        view
        override
        returns (bytes32 authorizationId)
    {
        if (_denyCancellation) return bytes32(0);
        return keccak256(abi.encode("CANCELLATION_AUTH", actionId, market, orderIdentifier, encodedAction));
    }

    function _isCoreWriterActionFinalized(bytes32 actionKey, PendingReservation memory)
        internal
        view
        override
        returns (bool)
    {
        return _finalized[actionKey];
    }
}

abstract contract CakeSafetyTestBase is TestBase {
    address internal constant ADMIN = address(0xA11CE);
    address internal constant MANAGER = address(0xB0B);
    address internal constant KEEPER = address(0xCAFE);
    address internal constant PAUSER = address(0xD00D);
    address internal constant FEE_RECIPIENT = address(0xFEE);
    address internal constant NEW_ADMIN = address(0xA11CE2);
    address internal constant NEW_KEEPER = address(0xCAFE2);
    address internal constant NEW_FEE_RECIPIENT = address(0xFEE2);
    address internal constant ATTACKER = address(0xBAD);
    address internal constant CORE_WRITER = 0x3333333333333333333333333333333333333333;

    uint48 internal constant GOVERNANCE_DELAY = 1 hours;
    uint256 internal constant START_TIME = 2_000_000;
    uint256 internal constant USD = 1e18;
    uint32 internal constant MARKET = 7;

    bytes32 internal constant METRIC_DRAWDOWN = keccak256("MAX_DRAWDOWN");
    bytes32 internal constant METRIC_DAILY_LOSS = keccak256("DAILY_LOSS");
    bytes32 internal constant METRIC_MARGIN = keccak256("MARGIN");
    bytes32 internal constant METRIC_LEVERAGE = keccak256("LEVERAGE");
    bytes32 internal constant METRIC_GROSS_EXPOSURE = keccak256("GROSS_EXPOSURE");
    bytes32 internal constant METRIC_MARKET_EXPOSURE = keccak256("MARKET_EXPOSURE");

    CakeSafetyHarness internal safety;
    MockCoreWriter internal writer;

    function setUp() public virtual {
        vm.warp(START_TIME);
        vm.roll(100);

        MockCoreWriter writerImplementation = new MockCoreWriter();
        vm.etch(CORE_WRITER, address(writerImplementation).code);
        writer = MockCoreWriter(CORE_WRITER);

        safety =
            new CakeSafetyHarness(ADMIN, MANAGER, KEEPER, PAUSER, FEE_RECIPIENT, GOVERNANCE_DELAY, _defaultLimits());
        safety.setRiskState(_healthyState());
    }

    function _defaultLimits() internal pure returns (ICakeSafetyControls.RiskLimits memory) {
        return ICakeSafetyControls.RiskLimits({
            maxDrawdownBps: 2_000,
            maxDailyLossBps: 1_000,
            minMarginBps: 20_000,
            maxLeverageBps: 30_000,
            // The fixed test value is many orders of magnitude below uint128.max.
            // forge-lint: disable-next-line(unsafe-typecast)
            maxGrossExposureUsd: uint128(5_000 * USD),
            maxPriceAge: 1 hours
        });
    }

    function _stricterLimits() internal pure returns (ICakeSafetyControls.RiskLimits memory) {
        return ICakeSafetyControls.RiskLimits({
            maxDrawdownBps: 1_500,
            maxDailyLossBps: 800,
            minMarginBps: 22_000,
            maxLeverageBps: 25_000,
            // The fixed test value is many orders of magnitude below uint128.max.
            // forge-lint: disable-next-line(unsafe-typecast)
            maxGrossExposureUsd: uint128(4_000 * USD),
            maxPriceAge: 30 minutes
        });
    }

    function _healthyState() internal view returns (ICakeSafetyControls.RiskState memory) {
        return ICakeSafetyControls.RiskState({
            equityUsd: 1_000 * USD,
            grossExposureUsd: 2_000 * USD,
            marginRequirementUsd: 400 * USD,
            highWaterMarkUsd: 1_100 * USD,
            dayStartNavUsd: 1_050 * USD,
            oldestPriceTimestamp: uint64(block.timestamp),
            newestPriceTimestamp: uint64(block.timestamp)
        });
    }

    function _state(
        uint256 equityUsd,
        uint256 grossExposureUsd,
        uint256 marginRequirementUsd,
        uint256 highWaterMarkUsd,
        uint256 dayStartNavUsd,
        uint64 oldestPriceTimestamp
    ) internal pure returns (ICakeSafetyControls.RiskState memory) {
        return ICakeSafetyControls.RiskState({
            equityUsd: equityUsd,
            grossExposureUsd: grossExposureUsd,
            marginRequirementUsd: marginRequirementUsd,
            highWaterMarkUsd: highWaterMarkUsd,
            dayStartNavUsd: dayStartNavUsd,
            oldestPriceTimestamp: oldestPriceTimestamp,
            newestPriceTimestamp: oldestPriceTimestamp
        });
    }

    function _order(uint128 cloid, bool reduceOnly) internal pure returns (ICakeSafetyControls.LimitOrder memory) {
        return ICakeSafetyControls.LimitOrder({
            asset: MARKET, isBuy: true, limitPx: 50_000, size: 2_000, reduceOnly: reduceOnly, tif: 3, cloid: cloid
        });
    }

    function _assessment(
        bytes32 authorizationId,
        ICakeSafetyControls.RiskState memory current,
        ICakeSafetyControls.RiskState memory projected,
        uint256 currentMarketExposureUsd,
        uint256 projectedMarketExposureUsd,
        ICakeSafetyControls.RiskReservation memory reservation
    ) internal pure returns (ICakeSafetyControls.ActionAssessment memory) {
        return ICakeSafetyControls.ActionAssessment({
            authorizationId: authorizationId,
            current: current,
            projected: projected,
            reservation: reservation,
            market: MARKET,
            currentMarketExposureUsd: currentMarketExposureUsd,
            projectedMarketExposureUsd: projectedMarketExposureUsd
        });
    }

    function _requiredReservation(
        ICakeSafetyControls.RiskState memory current,
        ICakeSafetyControls.RiskState memory projected,
        uint256 currentMarketExposureUsd,
        uint256 projectedMarketExposureUsd
    ) internal pure returns (ICakeSafetyControls.RiskReservation memory) {
        return ICakeSafetyControls.RiskReservation({
            grossExposureUsd: _positiveDelta(projected.grossExposureUsd, current.grossExposureUsd),
            marginRequirementUsd: _positiveDelta(projected.marginRequirementUsd, current.marginRequirementUsd),
            lossUsd: _positiveDelta(current.equityUsd, projected.equityUsd),
            marketExposureUsd: _positiveDelta(projectedMarketExposureUsd, currentMarketExposureUsd)
        });
    }

    function _zeroReservation() internal pure returns (ICakeSafetyControls.RiskReservation memory) {
        return ICakeSafetyControls.RiskReservation({
            grossExposureUsd: 0, marginRequirementUsd: 0, lossUsd: 0, marketExposureUsd: 0
        });
    }

    function _healthyIncreaseAssessment(bytes32 authorizationId)
        internal
        view
        returns (ICakeSafetyControls.ActionAssessment memory)
    {
        ICakeSafetyControls.RiskState memory current = _healthyState();
        ICakeSafetyControls.RiskState memory projected = _state(
            995 * USD,
            2_100 * USD,
            420 * USD,
            current.highWaterMarkUsd,
            current.dayStartNavUsd,
            current.oldestPriceTimestamp
        );
        return _assessment(
            authorizationId,
            current,
            projected,
            100 * USD,
            200 * USD,
            _requiredReservation(current, projected, 100 * USD, 200 * USD)
        );
    }

    function _enableMarket(uint256 capUsd) internal {
        vm.prank(MANAGER);
        bytes32 operationId = safety.scheduleMarketCap(MARKET, capUsd);
        vm.warp(block.timestamp + GOVERNANCE_DELAY);
        vm.prank(ADMIN);
        safety.executeMarketCap(MARKET, operationId);
        safety.setRiskState(_healthyState());
    }

    function _positiveDelta(uint256 greater, uint256 lesser) private pure returns (uint256) {
        return greater > lesser ? greater - lesser : 0;
    }
}
