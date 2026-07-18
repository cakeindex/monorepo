// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ICakeSafetyControls} from "../../src/interfaces/ICakeSafetyControls.sol";
import {ICoreWriter} from "../../src/interfaces/ICoreWriter.sol";
import {CakeSafetyControls} from "../../src/security/CakeSafetyControls.sol";

interface Vm {
    function etch(address target, bytes calldata code) external;
    function prank(address msgSender) external;
    function warp(uint256 newTimestamp) external;
}

contract CoreWriterProbe is ICoreWriter {
    uint256 public calls;
    bytes public lastAction;

    function sendRawAction(bytes calldata data) external {
        ++calls;
        lastAction = data;
    }
}

contract CakeSafetyControlsInvariantHarness is CakeSafetyControls {
    RiskState private _riskState;
    ActionAssessment private _assessment;
    mapping(bytes32 actionKey => bool finalized) private _finalized;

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
    {}

    function setRiskState(RiskState calldata newRiskState) external {
        _riskState = newRiskState;
    }

    function setAssessment(ActionAssessment calldata newAssessment) external {
        _assessment = newAssessment;
    }

    function setFinalized(bytes32 actionKey, bool finalized) external {
        _finalized[actionKey] = finalized;
    }

    function _currentRiskState() internal view override returns (RiskState memory) {
        return _riskState;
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
        pure
        override
        returns (bytes32 authorizationId)
    {
        authorizationId = keccak256(abi.encode(actionId, market, orderIdentifier, encodedAction));
        if (authorizationId == bytes32(0)) authorizationId = bytes32(uint256(1));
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

/// @dev Stateful invariant handler. It is the sole target returned by `targetContracts`, so the
///      invariant runner can only remove capabilities through the immediate pauser path.
contract EmergencyModeHandler {
    // Public handler state uses a descriptive instance name for invariant traces.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    CakeSafetyControlsInvariantHarness public immutable controls;

    uint8 public observedModeMask;
    bool public monotonicityViolated;
    bool public withdrawalBlocked;
    bool public settlementBlocked;

    constructor(CakeSafetyControlsInvariantHarness controls_) {
        controls = controls_;
    }

    function tightenMode(uint8 requestedModeSeed) external {
        uint8 beforeMask = uint8(controls.mode());
        ICakeSafetyControls.Mode requestedMode = ICakeSafetyControls.Mode(requestedModeSeed % 4);

        try controls.activateEmergencyMode(requestedMode) {
            uint8 afterMask = uint8(controls.mode());
            uint8 requestedMask = uint8(requestedMode);
            if (requestedMask == beforeMask || (requestedMask & beforeMask) != beforeMask || afterMask != requestedMask)
            {
                monotonicityViolated = true;
            }
            observedModeMask = afterMask;
        } catch {
            if (uint8(controls.mode()) != beforeMask) monotonicityViolated = true;
        }

        _probeExitAndSettlement();
    }

    function probeExitAndSettlement() external {
        _probeExitAndSettlement();
    }

    function _probeExitAndSettlement() private {
        try controls.checkWithdrawalAllowed() {}
        catch {
            withdrawalBlocked = true;
        }
        try controls.checkSettlementAllowed() {}
        catch {
            settlementBlocked = true;
        }
    }
}

contract CakeSafetyControlsInvariantTest {
    // Foundry's conventional cheatcode handle is intentionally lowercase.
    // forge-lint: disable-next-line(screaming-snake-case-const)
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    address private constant MANAGER = address(0xA11CE);
    address private constant KEEPER = address(0xB0B);
    address private constant FEE_RECIPIENT = address(0xFEE);
    address private constant CORE_WRITER = 0x3333333333333333333333333333333333333333;

    uint32 private constant MARKET = 17;
    uint48 private constant GOVERNANCE_DELAY = 1 hours;
    uint48 private constant MAX_PRICE_AGE = 1 hours;
    uint16 private constant MAX_DRAWDOWN_BPS = 2_000;
    uint16 private constant MAX_DAILY_LOSS_BPS = 1_000;
    uint32 private constant MIN_MARGIN_BPS = 20_000;
    uint32 private constant MAX_LEVERAGE_BPS = 30_000;
    uint256 private constant MAX_GROSS_EXPOSURE_USD = 3_000 ether;
    uint256 private constant MARKET_CAP_USD = 1_000 ether;

    CakeSafetyControlsInvariantHarness private controls;
    EmergencyModeHandler private handler;
    address[] private _invariantTargets;

    function setUp() public {
        vm.warp(30 days);

        CoreWriterProbe probeImplementation = new CoreWriterProbe();
        vm.etch(CORE_WRITER, address(probeImplementation).code);

        controls = new CakeSafetyControlsInvariantHarness(
            address(this), MANAGER, KEEPER, address(this), FEE_RECIPIENT, GOVERNANCE_DELAY, _limits()
        );
        handler = new EmergencyModeHandler(controls);

        bytes32 roleGrant = controls.scheduleRoleGrant(controls.PAUSER_ROLE(), address(handler));
        vm.prank(MANAGER);
        bytes32 marketCapChange = controls.scheduleMarketCap(MARKET, MARKET_CAP_USD);

        vm.warp(block.timestamp + GOVERNANCE_DELAY);
        controls.executeRoleGrant(roleGrant);
        controls.executeMarketCap(MARKET, marketCapChange);
        controls.setRiskState(_healthyState());

        _invariantTargets.push(address(handler));
    }

    /// @dev Foundry's invariant runner reads this callback (the same callback exposed by StdInvariant).
    function targetContracts() external view returns (address[] memory) {
        return _invariantTargets;
    }

    function invariant_emergencyModesOnlyRemoveCapabilities() public view {
        require(!handler.monotonicityViolated(), "emergency mode capabilities returned");
        require(uint8(controls.mode()) == handler.observedModeMask(), "handler mode history diverged");
    }

    function invariant_withdrawalsAndSettlementRemainReachable() public view {
        require(!handler.withdrawalBlocked(), "withdrawal gate became blocked");
        require(!handler.settlementBlocked(), "settlement gate became blocked");
        controls.checkWithdrawalAllowed();
        controls.checkSettlementAllowed();
    }

    function testFuzz_emergencyTransitionsAreMonotonic(uint8 firstSeed, uint8 secondSeed) public {
        _attemptEmergencyTransition(firstSeed);
        _attemptEmergencyTransition(secondSeed);
    }

    function testFuzz_exitsAndSettlementStayOpenInEveryMode(uint8 modeSeed, address caller) public {
        ICakeSafetyControls.Mode requestedMode = ICakeSafetyControls.Mode(modeSeed % 4);
        if (requestedMode != ICakeSafetyControls.Mode.Normal) {
            vm.prank(address(handler));
            controls.activateEmergencyMode(requestedMode);
        }

        if (caller == address(vm)) caller = address(0xBEEF);
        vm.prank(caller);
        controls.checkWithdrawalAllowed();
        vm.prank(caller);
        controls.checkSettlementAllowed();
    }

    function testFuzz_noRoleCanDispatchRawCoreWriterActions(uint8 actorSeed, uint24 actionId, bytes memory fields)
        public
    {
        address actor = _roleHolder(actorSeed);
        bytes memory rawAction = bytes.concat(bytes1(uint8(1)), bytes3(actionId), fields);
        uint256 callsBefore = CoreWriterProbe(CORE_WRITER).calls();

        vm.prank(actor);
        (bool success,) = address(controls).call(abi.encodeWithSelector(ICoreWriter.sendRawAction.selector, rawAction));

        require(!success, "raw CoreWriter selector was externally reachable");
        require(CoreWriterProbe(CORE_WRITER).calls() == callsBefore, "unallowlisted action reached CoreWriter");
    }

    function testFuzz_drawdownBoundary(uint96 unitSeed, bool exceedsLimit) public {
        uint256 unit = _riskUnit(unitSeed);
        uint256 referenceEquity = unit * 10_000;
        uint256 drawdownBps = MAX_DRAWDOWN_BPS + (exceedsLimit ? 1 : 0);
        uint256 equity = unit * (10_000 - drawdownBps);
        ICakeSafetyControls.RiskState memory state =
            _riskState(equity, 0, equity / 4, referenceEquity, equity, uint64(block.timestamp));

        require(_depositSucceeds(state) == !exceedsLimit, "drawdown boundary mismatch");
    }

    function testFuzz_dailyLossBoundary(uint96 unitSeed, bool exceedsLimit) public {
        uint256 unit = _riskUnit(unitSeed);
        uint256 referenceEquity = unit * 10_000;
        uint256 dailyLossBps = MAX_DAILY_LOSS_BPS + (exceedsLimit ? 1 : 0);
        uint256 equity = unit * (10_000 - dailyLossBps);
        ICakeSafetyControls.RiskState memory state =
            _riskState(equity, 0, equity / 4, equity, referenceEquity, uint64(block.timestamp));

        require(_depositSucceeds(state) == !exceedsLimit, "daily loss boundary mismatch");
    }

    function testFuzz_minimumMarginBoundary(uint96 unitSeed, bool belowMinimum) public {
        uint256 unit = _riskUnit(unitSeed);
        uint256 marginBps = MIN_MARGIN_BPS - (belowMinimum ? 1 : 0);
        uint256 equity = unit * marginBps;
        uint256 marginRequirement = unit * 10_000;
        ICakeSafetyControls.RiskState memory state =
            _riskState(equity, 0, marginRequirement, equity, equity, uint64(block.timestamp));

        require(_depositSucceeds(state) == !belowMinimum, "minimum margin boundary mismatch");
    }

    function testFuzz_maximumLeverageBoundary(uint96 unitSeed, bool exceedsLimit) public {
        uint256 unit = _riskUnit(unitSeed);
        uint256 equity = unit * 10_000;
        uint256 leverageBps = MAX_LEVERAGE_BPS + (exceedsLimit ? 1 : 0);
        uint256 grossExposure = unit * leverageBps;
        ICakeSafetyControls.RiskState memory state =
            _riskState(equity, grossExposure, equity / 4, equity, equity, uint64(block.timestamp));

        require(_depositSucceeds(state) == !exceedsLimit, "maximum leverage boundary mismatch");
    }

    function testFuzz_maximumGrossExposureBoundary(bool exceedsLimit) public {
        uint256 grossExposure = MAX_GROSS_EXPOSURE_USD + (exceedsLimit ? 1 : 0);
        uint256 equity = MAX_GROSS_EXPOSURE_USD;
        ICakeSafetyControls.RiskState memory state =
            _riskState(equity, grossExposure, equity / 4, equity, equity, uint64(block.timestamp));

        require(_depositSucceeds(state) == !exceedsLimit, "maximum gross exposure boundary mismatch");
    }

    function testFuzz_priceFreshnessBoundary(uint48 ageSeed) public {
        uint256 age = uint256(ageSeed) % (uint256(MAX_PRICE_AGE) * 2 + 1);
        ICakeSafetyControls.RiskState memory state = _healthyState();
        // Safe: setUp fixes block.timestamp above twice MAX_PRICE_AGE, and age is bounded below it.
        // forge-lint: disable-next-line(unsafe-typecast)
        state.oldestPriceTimestamp = uint64(block.timestamp - age);

        require(_depositSucceeds(state) == (age <= MAX_PRICE_AGE), "price freshness boundary mismatch");
    }

    function testFuzz_perMarketCapBoundary(uint96 excessSeed, bool exceedsLimit) public {
        uint256 desiredExposure = MARKET_CAP_USD;
        if (exceedsLimit) desiredExposure += uint256(excessSeed) % 1 ether + 1;

        ICakeSafetyControls.RiskState memory current =
            _riskState(2_000 ether, 0, 500 ether, 2_000 ether, 2_000 ether, uint64(block.timestamp));
        ICakeSafetyControls.RiskState memory projected = current;
        projected.grossExposureUsd = desiredExposure;
        controls.setRiskState(current);

        ICakeSafetyControls.ActionAssessment memory assessment;
        assessment.authorizationId = keccak256(abi.encode("MARKET_CAP_BOUNDARY", excessSeed, exceedsLimit));
        assessment.current = current;
        assessment.projected = projected;
        assessment.reservation = ICakeSafetyControls.RiskReservation({
            grossExposureUsd: desiredExposure, marginRequirementUsd: 0, lossUsd: 0, marketExposureUsd: desiredExposure
        });
        assessment.market = MARKET;
        assessment.currentMarketExposureUsd = 0;
        assessment.projectedMarketExposureUsd = desiredExposure;
        controls.setAssessment(assessment);

        ICakeSafetyControls.LimitOrder memory order = ICakeSafetyControls.LimitOrder({
            asset: MARKET,
            isBuy: true,
            limitPx: 1,
            size: 1,
            reduceOnly: false,
            tif: 3,
            cloid: uint128(uint256(excessSeed) + 1)
        });

        vm.prank(KEEPER);
        (bool success,) =
            address(controls).call(abi.encodeWithSelector(CakeSafetyControls.submitLimitOrder.selector, order));

        require(success == !exceedsLimit, "per-market cap boundary mismatch");
        require(CoreWriterProbe(CORE_WRITER).calls() == (exceedsLimit ? 0 : 1), "unexpected CoreWriter call count");
    }

    function _attemptEmergencyTransition(uint8 requestedSeed) private {
        uint8 beforeMask = uint8(controls.mode());
        ICakeSafetyControls.Mode requestedMode = ICakeSafetyControls.Mode(requestedSeed % 4);
        uint8 requestedMask = uint8(requestedMode);
        bool shouldSucceed = requestedMask != beforeMask && (requestedMask & beforeMask) == beforeMask;

        vm.prank(address(handler));
        (bool success,) = address(controls)
            .call(abi.encodeWithSelector(CakeSafetyControls.activateEmergencyMode.selector, requestedMode));

        require(success == shouldSucceed, "unexpected emergency transition result");
        require(
            uint8(controls.mode()) == (shouldSucceed ? requestedMask : beforeMask),
            "emergency transition changed the wrong capability mask"
        );
    }

    function _depositSucceeds(ICakeSafetyControls.RiskState memory state) private returns (bool success) {
        controls.setRiskState(state);
        (success,) = address(controls).call(abi.encodeWithSelector(ICakeSafetyControls.checkDepositAllowed.selector));
    }

    function _roleHolder(uint8 seed) private view returns (address) {
        uint8 selected = seed % 5;
        if (selected == 0) return address(this);
        if (selected == 1) return MANAGER;
        if (selected == 2) return KEEPER;
        if (selected == 3) return address(handler);
        return FEE_RECIPIENT;
    }

    function _riskUnit(uint96 seed) private pure returns (uint256) {
        uint256 minimum = 1e12;
        uint256 span = 1e17 - minimum + 1;
        return minimum + uint256(seed) % span;
    }

    function _limits() private pure returns (ICakeSafetyControls.RiskLimits memory) {
        return ICakeSafetyControls.RiskLimits({
            maxDrawdownBps: MAX_DRAWDOWN_BPS,
            maxDailyLossBps: MAX_DAILY_LOSS_BPS,
            minMarginBps: MIN_MARGIN_BPS,
            maxLeverageBps: MAX_LEVERAGE_BPS,
            // Safe: the compile-time test limit is many orders below uint128.max.
            // forge-lint: disable-next-line(unsafe-typecast)
            maxGrossExposureUsd: uint128(MAX_GROSS_EXPOSURE_USD),
            maxPriceAge: MAX_PRICE_AGE
        });
    }

    function _healthyState() private view returns (ICakeSafetyControls.RiskState memory) {
        return _riskState(1_000 ether, 1_000 ether, 250 ether, 1_000 ether, 1_000 ether, uint64(block.timestamp));
    }

    function _riskState(
        uint256 equityUsd,
        uint256 grossExposureUsd,
        uint256 marginRequirementUsd,
        uint256 highWaterMarkUsd,
        uint256 dayStartNavUsd,
        uint64 oldestPriceTimestamp
    ) private pure returns (ICakeSafetyControls.RiskState memory) {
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
}
