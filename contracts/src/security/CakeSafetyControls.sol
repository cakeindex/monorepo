// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { ICakeSafetyControls } from "../interfaces/ICakeSafetyControls.sol";
import { ICoreWriter } from "../interfaces/ICoreWriter.sol";

/// @title CAKE Safety Controls
/// @notice Least-privilege roles, delayed governance, circuit breakers, and guarded CoreWriter dispatch.
/// @dev This contract is intentionally abstract so that the vault itself remains the immediate CoreWriter caller.
///      The integrating vault must source risk data and action authorization from authenticated on-chain state.
abstract contract CakeSafetyControls is ICakeSafetyControls {
    bytes32 public constant DEFAULT_ADMIN_ROLE = bytes32(0);
    bytes32 public constant MANAGER_ROLE = keccak256("MANAGER_ROLE");
    bytes32 public constant KEEPER_ROLE = keccak256("KEEPER_ROLE");
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    bytes32 public constant FEE_RECIPIENT_ROLE = keccak256("FEE_RECIPIENT_ROLE");

    address public constant CORE_WRITER_ADDRESS = 0x3333333333333333333333333333333333333333;
    uint8 public constant CORE_WRITER_ENCODING_VERSION = 1;
    uint24 public constant LIMIT_ORDER_ACTION_ID = 1;
    uint24 public constant CANCEL_BY_OID_ACTION_ID = 10;
    uint24 public constant CANCEL_BY_CLOID_ACTION_ID = 11;

    uint48 public constant MIN_GOVERNANCE_DELAY = 1 hours;
    uint48 public constant MAX_GOVERNANCE_DELAY = 30 days;
    uint48 public constant CHANGE_GRACE_PERIOD = 7 days;
    uint48 public constant MAX_PRICE_AGE = 7 days;
    uint32 public constant MAX_RATIO_BPS = 1_000_000;

    bytes32 private constant _METRIC_DRAWDOWN = keccak256("MAX_DRAWDOWN");
    bytes32 private constant _METRIC_DAILY_LOSS = keccak256("DAILY_LOSS");
    bytes32 private constant _METRIC_MARGIN = keccak256("MARGIN");
    bytes32 private constant _METRIC_LEVERAGE = keccak256("LEVERAGE");
    bytes32 private constant _METRIC_GROSS_EXPOSURE = keccak256("GROSS_EXPOSURE");
    bytes32 private constant _METRIC_MARKET_EXPOSURE = keccak256("MARKET_EXPOSURE");

    error ZeroAddress();
    error MissingRole(bytes32 role, address account);
    error InvalidRole(bytes32 role);
    error RoleAlreadyHeld(bytes32 role, address account);
    error RoleNotHeld(bytes32 role, address account);
    error BadAccountConfirmation(address expected, address supplied);
    error OperationAlreadyPending();
    error UnknownOperation(bytes32 operationId);
    error OperationNotReady(bytes32 operationId, uint48 validAfter);
    error OperationExpired(bytes32 operationId, uint48 expiresAt);
    error StaleOperation(bytes32 operationId);
    error InvalidGovernanceDelay(uint48 delay);
    error InvalidRiskLimits();
    error InvalidModeTransition(Mode currentMode, Mode requestedMode);
    error DepositsArePaused(Mode currentMode);
    error TradingIsPaused(Mode currentMode);
    error InvalidCoreWriterAction();
    error CoreWriterUnavailable();
    error UnauthorisedCoreWriterAction(bytes32 actionKey);
    error AuthorizationAlreadyUsed(bytes32 authorizationId, bytes32 actionKey);
    error CloidAlreadyUsed(uint128 cloid, bytes32 actionKey);
    error InvalidRiskAssessment(bytes32 actionKey);
    error PendingActionExists(bytes32 actionKey);
    error PendingActionNotFound(bytes32 actionKey);
    error ActionNotFinalized(bytes32 actionKey);
    error PriceIsStale(uint64 oldestPriceTimestamp, uint48 maxPriceAge);
    error PriceTimestampInFuture(uint64 priceTimestamp);
    error InvalidPriceTimestamps(uint64 oldestPriceTimestamp, uint64 newestPriceTimestamp);
    error InvalidRiskBaseline(bytes32 baseline);
    error RiskMaximumExceeded(bytes32 metric, uint256 actual, uint256 maximum);
    error RiskMinimumNotMet(bytes32 metric, uint256 actual, uint256 minimum);
    error MarketNotEnabled(uint32 market);
    error Reentrancy();

    struct PendingRoleGrant {
        bytes32 role;
        address account;
        uint48 validAfter;
        uint48 expiresAt;
    }

    struct PendingRiskLimitsChange {
        bytes32 operationId;
        address proposer;
        uint64 baseVersion;
        uint48 validAfter;
        uint48 expiresAt;
        RiskLimits limits;
    }

    struct PendingMarketCapChange {
        bytes32 operationId;
        address proposer;
        uint64 baseVersion;
        uint48 validAfter;
        uint48 expiresAt;
        uint256 newCapUsd;
    }

    struct PendingModeRecovery {
        bytes32 operationId;
        Mode fromMode;
        Mode targetMode;
        uint64 epoch;
        uint48 validAfter;
        uint48 expiresAt;
    }

    struct PendingDelayChange {
        bytes32 operationId;
        uint48 previousDelay;
        uint48 newDelay;
        uint48 validAfter;
        uint48 expiresAt;
    }

    mapping(bytes32 role => mapping(address account => bool)) private _roles;
    mapping(bytes32 operationId => PendingRoleGrant grant) private _pendingRoleGrants;
    mapping(uint32 market => uint256 capUsd) private _marketCaps;
    mapping(uint32 market => uint64 version) private _marketCapVersions;
    mapping(uint32 market => PendingMarketCapChange change) private _pendingMarketCapChanges;
    mapping(bytes32 actionKey => PendingReservation reservation) private _pendingReservations;
    mapping(bytes32 actionKey => bool exists) private _pendingReservationExists;
    mapping(bytes32 authorizationId => bytes32 actionKey) public authorizationActionKey;
    mapping(uint128 cloid => bytes32 actionKey) public cloidActionKey;
    mapping(uint32 market => uint256 amount) public reservedMarketExposureUsd;

    address public defaultAdmin;
    address public pendingDefaultAdmin;
    uint48 public pendingDefaultAdminValidAfter;
    uint48 public pendingDefaultAdminExpiresAt;

    address public feeRecipient;
    address public pendingFeeRecipient;
    uint48 public pendingFeeRecipientValidAfter;
    uint48 public pendingFeeRecipientExpiresAt;

    Mode public mode;
    uint64 public modeEpoch;
    uint48 public governanceDelay;
    uint64 public riskLimitsVersion;

    uint256 public reservedGrossExposureUsd;
    uint256 public reservedMarginRequirementUsd;
    uint256 public reservedLossUsd;

    RiskLimits private _riskLimits;
    PendingRiskLimitsChange private _pendingRiskLimitsChange;
    PendingModeRecovery private _pendingModeRecovery;
    PendingDelayChange private _pendingDelayChange;
    uint256 private _operationNonce;
    uint256 private _writerLock = 1;

    modifier onlyRole(bytes32 role) {
        _checkRole(role, msg.sender);
        _;
    }

    modifier onlyDefaultAdmin() {
        _checkRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _;
    }

    modifier onlyKeeperOrPauser() {
        _checkKeeperOrPauser();
        _;
    }

    modifier nonReentrantWriter() {
        _enterWriter();
        _;
        _exitWriter();
    }

    constructor(
        address initialAdmin,
        address initialManager,
        address initialKeeper,
        address initialPauser,
        address initialFeeRecipient,
        uint48 initialGovernanceDelay,
        RiskLimits memory initialRiskLimits
    ) {
        if (
            initialAdmin == address(0) || initialManager == address(0) || initialKeeper == address(0)
                || initialPauser == address(0) || initialFeeRecipient == address(0)
        ) revert ZeroAddress();
        _validateGovernanceDelay(initialGovernanceDelay);
        _validateRiskLimits(initialRiskLimits);

        governanceDelay = initialGovernanceDelay;
        _riskLimits = initialRiskLimits;
        riskLimitsVersion = 1;
        defaultAdmin = initialAdmin;
        feeRecipient = initialFeeRecipient;

        _grantRole(DEFAULT_ADMIN_ROLE, initialAdmin);
        _grantRole(MANAGER_ROLE, initialManager);
        _grantRole(KEEPER_ROLE, initialKeeper);
        _grantRole(PAUSER_ROLE, initialPauser);
        _grantRole(FEE_RECIPIENT_ROLE, initialFeeRecipient);
    }

    // -------------------------------------------------------------------------
    // Roles and two-step recipients
    // -------------------------------------------------------------------------

    function hasRole(bytes32 role, address account) public view returns (bool) {
        return _roles[role][account];
    }

    function scheduleRoleGrant(bytes32 role, address account) external onlyDefaultAdmin returns (bytes32 operationId) {
        if (!_isOperationalRole(role)) revert InvalidRole(role);
        if (account == address(0)) revert ZeroAddress();
        if (hasRole(role, account)) revert RoleAlreadyHeld(role, account);

        (uint48 validAfter, uint48 expiresAt) = _scheduleWindow();
        operationId = _newOperationId("ROLE_GRANT", abi.encode(role, account));
        _pendingRoleGrants[operationId] =
            PendingRoleGrant({ role: role, account: account, validAfter: validAfter, expiresAt: expiresAt });
        emit RoleGrantScheduled(operationId, role, account, validAfter, expiresAt);
    }

    function executeRoleGrant(bytes32 operationId) external onlyDefaultAdmin {
        PendingRoleGrant memory pending = _pendingRoleGrants[operationId];
        if (pending.validAfter == 0) revert UnknownOperation(operationId);
        _requireExecutable(operationId, pending.validAfter, pending.expiresAt);
        if (hasRole(pending.role, pending.account)) revert RoleAlreadyHeld(pending.role, pending.account);

        delete _pendingRoleGrants[operationId];
        _grantRole(pending.role, pending.account);
    }

    function cancelRoleGrant(bytes32 operationId) external onlyDefaultAdmin {
        if (_pendingRoleGrants[operationId].validAfter == 0) revert UnknownOperation(operationId);
        delete _pendingRoleGrants[operationId];
        emit RoleGrantCancelled(operationId, msg.sender);
    }

    /// @notice Immediately removes an operational role so a compromised actor can be contained without delay.
    function revokeRole(bytes32 role, address account) external onlyDefaultAdmin {
        if (!_isOperationalRole(role)) revert InvalidRole(role);
        if (!hasRole(role, account)) revert RoleNotHeld(role, account);
        _revokeRole(role, account);
    }

    function renounceRole(bytes32 role, address accountConfirmation) external {
        if (accountConfirmation != msg.sender) revert BadAccountConfirmation(msg.sender, accountConfirmation);
        if (!_isOperationalRole(role)) revert InvalidRole(role);
        if (!hasRole(role, msg.sender)) revert RoleNotHeld(role, msg.sender);
        _revokeRole(role, msg.sender);
    }

    function beginDefaultAdminTransfer(address newAdmin) external onlyDefaultAdmin {
        if (pendingDefaultAdminValidAfter != 0) revert OperationAlreadyPending();
        if (newAdmin == defaultAdmin) revert RoleAlreadyHeld(DEFAULT_ADMIN_ROLE, newAdmin);
        pendingDefaultAdmin = newAdmin;
        (pendingDefaultAdminValidAfter, pendingDefaultAdminExpiresAt) = _scheduleWindow();
        emit DefaultAdminTransferScheduled(
            defaultAdmin, newAdmin, pendingDefaultAdminValidAfter, pendingDefaultAdminExpiresAt
        );
    }

    function cancelDefaultAdminTransfer() external onlyDefaultAdmin {
        if (pendingDefaultAdminValidAfter == 0) revert UnknownOperation(bytes32(0));
        address cancelled = pendingDefaultAdmin;
        pendingDefaultAdmin = address(0);
        pendingDefaultAdminValidAfter = 0;
        pendingDefaultAdminExpiresAt = 0;
        emit DefaultAdminTransferCancelled(defaultAdmin, cancelled);
    }

    function acceptDefaultAdminTransfer() external {
        address newAdmin = pendingDefaultAdmin;
        uint48 validAfter = pendingDefaultAdminValidAfter;
        uint48 expiresAt = pendingDefaultAdminExpiresAt;
        if (newAdmin == address(0) || validAfter == 0) revert UnknownOperation(bytes32(0));
        if (msg.sender != newAdmin) revert MissingRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _requireExecutable(bytes32(0), validAfter, expiresAt);

        address previous = defaultAdmin;
        pendingDefaultAdmin = address(0);
        pendingDefaultAdminValidAfter = 0;
        pendingDefaultAdminExpiresAt = 0;
        defaultAdmin = newAdmin;
        _grantRole(DEFAULT_ADMIN_ROLE, newAdmin);
        _revokeRole(DEFAULT_ADMIN_ROLE, previous);
        emit DefaultAdminTransferred(previous, newAdmin);
    }

    /// @notice Completes a delayed transfer to address(0), intentionally leaving the contract without an admin.
    function renounceDefaultAdmin() external onlyDefaultAdmin {
        uint48 validAfter = pendingDefaultAdminValidAfter;
        uint48 expiresAt = pendingDefaultAdminExpiresAt;
        if (pendingDefaultAdmin != address(0) || validAfter == 0) revert UnknownOperation(bytes32(0));
        _requireExecutable(bytes32(0), validAfter, expiresAt);

        address previous = defaultAdmin;
        pendingDefaultAdminValidAfter = 0;
        pendingDefaultAdminExpiresAt = 0;
        defaultAdmin = address(0);
        _revokeRole(DEFAULT_ADMIN_ROLE, previous);
        emit DefaultAdminTransferred(previous, address(0));
    }

    function beginFeeRecipientTransfer(address newRecipient) external onlyDefaultAdmin {
        if (pendingFeeRecipientValidAfter != 0) revert OperationAlreadyPending();
        if (newRecipient == address(0)) revert ZeroAddress();
        if (newRecipient == feeRecipient) revert RoleAlreadyHeld(FEE_RECIPIENT_ROLE, newRecipient);
        pendingFeeRecipient = newRecipient;
        (pendingFeeRecipientValidAfter, pendingFeeRecipientExpiresAt) = _scheduleWindow();
        emit FeeRecipientTransferScheduled(
            feeRecipient, newRecipient, pendingFeeRecipientValidAfter, pendingFeeRecipientExpiresAt
        );
    }

    function cancelFeeRecipientTransfer() external onlyDefaultAdmin {
        if (pendingFeeRecipient == address(0)) revert UnknownOperation(bytes32(0));
        address cancelled = pendingFeeRecipient;
        pendingFeeRecipient = address(0);
        pendingFeeRecipientValidAfter = 0;
        pendingFeeRecipientExpiresAt = 0;
        emit FeeRecipientTransferCancelled(feeRecipient, cancelled);
    }

    function acceptFeeRecipientTransfer() external {
        address newRecipient = pendingFeeRecipient;
        uint48 validAfter = pendingFeeRecipientValidAfter;
        uint48 expiresAt = pendingFeeRecipientExpiresAt;
        if (newRecipient == address(0) || validAfter == 0) revert UnknownOperation(bytes32(0));
        if (msg.sender != newRecipient) revert MissingRole(FEE_RECIPIENT_ROLE, msg.sender);
        _requireExecutable(bytes32(0), validAfter, expiresAt);

        address previous = feeRecipient;
        pendingFeeRecipient = address(0);
        pendingFeeRecipientValidAfter = 0;
        pendingFeeRecipientExpiresAt = 0;
        feeRecipient = newRecipient;
        _revokeRole(FEE_RECIPIENT_ROLE, previous);
        _grantRole(FEE_RECIPIENT_ROLE, newRecipient);
        emit FeeRecipientTransferred(previous, newRecipient);
    }

    // -------------------------------------------------------------------------
    // Modes and recovery
    // -------------------------------------------------------------------------

    /// @notice Immediately removes capabilities. DepositsPaused and TradingPaused are intentionally incomparable.
    function activateEmergencyMode(Mode requestedMode) external onlyRole(PAUSER_ROLE) {
        Mode current = mode;
        uint8 currentMask = uint8(current);
        uint8 requestedMask = uint8(requestedMode);
        if (requestedMode == current || (requestedMask & currentMask) != currentMask) {
            revert InvalidModeTransition(current, requestedMode);
        }

        _cancelModeRecoveryIfPresent(msg.sender);
        mode = requestedMode;
        unchecked {
            ++modeEpoch;
        }
        emit ModeChanged(current, requestedMode, msg.sender, modeEpoch);
    }

    function scheduleModeRecovery(Mode targetMode) external onlyDefaultAdmin returns (bytes32 operationId) {
        if (_pendingModeRecovery.validAfter != 0) revert OperationAlreadyPending();
        Mode current = mode;
        uint8 currentMask = uint8(current);
        uint8 targetMask = uint8(targetMode);
        if (targetMode == current || (targetMask & currentMask) != targetMask) {
            revert InvalidModeTransition(current, targetMode);
        }

        (uint48 validAfter, uint48 expiresAt) = _scheduleWindow();
        operationId = _newOperationId("MODE_RECOVERY", abi.encode(current, targetMode, modeEpoch));
        _pendingModeRecovery = PendingModeRecovery({
            operationId: operationId,
            fromMode: current,
            targetMode: targetMode,
            epoch: modeEpoch,
            validAfter: validAfter,
            expiresAt: expiresAt
        });
        emit ModeRecoveryScheduled(operationId, current, targetMode, modeEpoch, validAfter, expiresAt);
    }

    function executeModeRecovery(bytes32 operationId) external onlyDefaultAdmin {
        PendingModeRecovery memory pending = _pendingModeRecovery;
        if (pending.operationId != operationId || pending.validAfter == 0) revert UnknownOperation(operationId);
        _requireExecutable(operationId, pending.validAfter, pending.expiresAt);
        if (pending.epoch != modeEpoch || pending.fromMode != mode) revert StaleOperation(operationId);

        _requireHealthyRisk(_currentRiskState());
        Mode previous = mode;
        delete _pendingModeRecovery;
        mode = pending.targetMode;
        emit ModeChanged(previous, pending.targetMode, msg.sender, modeEpoch);
    }

    function cancelModeRecovery() external {
        if (!hasRole(DEFAULT_ADMIN_ROLE, msg.sender) && !hasRole(PAUSER_ROLE, msg.sender)) {
            revert MissingRole(PAUSER_ROLE, msg.sender);
        }
        if (_pendingModeRecovery.validAfter == 0) revert UnknownOperation(bytes32(0));
        _cancelModeRecoveryIfPresent(msg.sender);
    }

    /// @notice Deposit/mint gate. Withdraw/redeem and owed-liability settlement intentionally have no pause gate.
    function checkDepositAllowed() external view {
        _checkDepositAllowed();
    }

    function checkWithdrawalAllowed() external pure { }

    function checkSettlementAllowed() external pure { }

    // -------------------------------------------------------------------------
    // Delayed risk configuration
    // -------------------------------------------------------------------------

    function riskLimits() external view returns (RiskLimits memory) {
        return _riskLimits;
    }

    function marketCapUsd(uint32 market) public view returns (uint256) {
        return _marketCaps[market];
    }

    function scheduleRiskLimits(RiskLimits calldata newLimits)
        external
        onlyRole(MANAGER_ROLE)
        returns (bytes32 operationId)
    {
        if (_pendingRiskLimitsChange.validAfter != 0) revert OperationAlreadyPending();
        _validateRiskLimits(newLimits);
        (uint48 validAfter, uint48 expiresAt) = _scheduleWindow();
        operationId = _newOperationId("RISK_LIMITS", abi.encode(newLimits, riskLimitsVersion));
        _pendingRiskLimitsChange = PendingRiskLimitsChange({
            operationId: operationId,
            proposer: msg.sender,
            baseVersion: riskLimitsVersion,
            validAfter: validAfter,
            expiresAt: expiresAt,
            limits: newLimits
        });
        emit RiskLimitsChangeScheduled(operationId, msg.sender, riskLimitsVersion, validAfter, expiresAt, newLimits);
    }

    function executeRiskLimits(bytes32 operationId) external onlyDefaultAdmin {
        PendingRiskLimitsChange memory pending = _pendingRiskLimitsChange;
        if (pending.operationId != operationId || pending.validAfter == 0) revert UnknownOperation(operationId);
        _requireExecutable(operationId, pending.validAfter, pending.expiresAt);
        if (pending.baseVersion != riskLimitsVersion || !hasRole(MANAGER_ROLE, pending.proposer)) {
            revert StaleOperation(operationId);
        }

        RiskLimits memory previous = _riskLimits;
        _riskLimits = pending.limits;
        delete _pendingRiskLimitsChange;
        unchecked {
            ++riskLimitsVersion;
        }
        emit RiskLimitsChanged(operationId, riskLimitsVersion, previous, pending.limits);
    }

    function cancelRiskLimitsChange() external {
        PendingRiskLimitsChange memory pending = _pendingRiskLimitsChange;
        if (pending.validAfter == 0) revert UnknownOperation(bytes32(0));
        if (
            msg.sender != pending.proposer && !hasRole(DEFAULT_ADMIN_ROLE, msg.sender)
                && !hasRole(PAUSER_ROLE, msg.sender)
        ) revert MissingRole(MANAGER_ROLE, msg.sender);

        delete _pendingRiskLimitsChange;
        emit RiskLimitsChangeCancelled(pending.operationId, msg.sender);
    }

    function scheduleMarketCap(uint32 market, uint256 newCapUsd)
        external
        onlyRole(MANAGER_ROLE)
        returns (bytes32 operationId)
    {
        if (_pendingMarketCapChanges[market].validAfter != 0) revert OperationAlreadyPending();
        (uint48 validAfter, uint48 expiresAt) = _scheduleWindow();
        uint64 baseVersion = _marketCapVersions[market];
        operationId = _newOperationId("MARKET_CAP", abi.encode(market, newCapUsd, baseVersion));
        _pendingMarketCapChanges[market] = PendingMarketCapChange({
            operationId: operationId,
            proposer: msg.sender,
            baseVersion: baseVersion,
            validAfter: validAfter,
            expiresAt: expiresAt,
            newCapUsd: newCapUsd
        });
        emit MarketCapChangeScheduled(operationId, market, msg.sender, baseVersion, newCapUsd, validAfter, expiresAt);
    }

    function executeMarketCap(uint32 market, bytes32 operationId) external onlyDefaultAdmin {
        PendingMarketCapChange memory pending = _pendingMarketCapChanges[market];
        if (pending.operationId != operationId || pending.validAfter == 0) revert UnknownOperation(operationId);
        _requireExecutable(operationId, pending.validAfter, pending.expiresAt);
        if (pending.baseVersion != _marketCapVersions[market] || !hasRole(MANAGER_ROLE, pending.proposer)) {
            revert StaleOperation(operationId);
        }

        uint256 previous = _marketCaps[market];
        _marketCaps[market] = pending.newCapUsd;
        delete _pendingMarketCapChanges[market];
        uint64 newVersion;
        unchecked {
            newVersion = ++_marketCapVersions[market];
        }
        emit MarketCapChanged(operationId, market, newVersion, previous, pending.newCapUsd);
    }

    function cancelMarketCapChange(uint32 market) external {
        PendingMarketCapChange memory pending = _pendingMarketCapChanges[market];
        if (pending.validAfter == 0) revert UnknownOperation(bytes32(0));
        if (
            msg.sender != pending.proposer && !hasRole(DEFAULT_ADMIN_ROLE, msg.sender)
                && !hasRole(PAUSER_ROLE, msg.sender)
        ) revert MissingRole(MANAGER_ROLE, msg.sender);

        delete _pendingMarketCapChanges[market];
        emit MarketCapChangeCancelled(pending.operationId, market, msg.sender);
    }

    function scheduleGovernanceDelay(uint48 newDelay) external onlyDefaultAdmin returns (bytes32 operationId) {
        if (_pendingDelayChange.validAfter != 0) revert OperationAlreadyPending();
        _validateGovernanceDelay(newDelay);
        (uint48 validAfter, uint48 expiresAt) = _scheduleWindow();
        operationId = _newOperationId("GOVERNANCE_DELAY", abi.encode(governanceDelay, newDelay));
        _pendingDelayChange = PendingDelayChange({
            operationId: operationId,
            previousDelay: governanceDelay,
            newDelay: newDelay,
            validAfter: validAfter,
            expiresAt: expiresAt
        });
        emit GovernanceDelayChangeScheduled(operationId, governanceDelay, newDelay, validAfter, expiresAt);
    }

    function executeGovernanceDelay(bytes32 operationId) external onlyDefaultAdmin {
        PendingDelayChange memory pending = _pendingDelayChange;
        if (pending.operationId != operationId || pending.validAfter == 0) revert UnknownOperation(operationId);
        _requireExecutable(operationId, pending.validAfter, pending.expiresAt);
        if (pending.previousDelay != governanceDelay) revert StaleOperation(operationId);

        governanceDelay = pending.newDelay;
        delete _pendingDelayChange;
        emit GovernanceDelayChanged(operationId, pending.previousDelay, pending.newDelay);
    }

    function cancelGovernanceDelayChange() external onlyDefaultAdmin {
        PendingDelayChange memory pending = _pendingDelayChange;
        if (pending.validAfter == 0) revert UnknownOperation(bytes32(0));
        delete _pendingDelayChange;
        emit GovernanceDelayChangeCancelled(pending.operationId, msg.sender);
    }

    // -------------------------------------------------------------------------
    // Typed CoreWriter allowlist and asynchronous reservations
    // -------------------------------------------------------------------------

    function submitLimitOrder(LimitOrder calldata order)
        external
        onlyKeeperOrPauser
        nonReentrantWriter
        returns (bytes32 actionKey)
    {
        if (order.limitPx == 0 || order.size == 0 || order.cloid == 0 || order.tif < 1 || order.tif > 3) {
            revert InvalidCoreWriterAction();
        }

        CoreActionKind kind = order.reduceOnly ? CoreActionKind.RiskReduction : CoreActionKind.RiskIncrease;
        if (kind == CoreActionKind.RiskIncrease && !hasRole(KEEPER_ROLE, msg.sender)) {
            revert MissingRole(KEEPER_ROLE, msg.sender);
        }
        // Risk-increasing resting orders can fill after a later pause and make safe reservation release ambiguous.
        // IOC orders either fill immediately when HyperCore processes them or cancel their unfilled remainder.
        if (kind == CoreActionKind.RiskIncrease && order.tif != 3) revert InvalidCoreWriterAction();
        if (kind == CoreActionKind.RiskIncrease && (uint8(mode) & uint8(Mode.TradingPaused)) != 0) {
            revert TradingIsPaused(mode);
        }

        bytes memory encodedAction = _encodeLimitOrder(order);
        actionKey = keccak256(encodedAction);
        ActionAssessment memory assessment = _assessLimitOrder(order, encodedAction);
        _validateAssessment(actionKey, order.asset, assessment);
        bytes32 previousCloidActionKey = cloidActionKey[order.cloid];
        if (previousCloidActionKey != bytes32(0)) revert CloidAlreadyUsed(order.cloid, previousCloidActionKey);
        _consumeAuthorization(assessment.authorizationId, actionKey);
        cloidActionKey[order.cloid] = actionKey;

        if (kind == CoreActionKind.RiskIncrease) {
            _reserveRiskIncrease(actionKey, order.cloid, assessment);
        } else {
            _requireRiskReduction(actionKey, assessment);
        }

        _sendCoreWriter(encodedAction);
        emit CoreWriterActionSubmitted(
            actionKey,
            LIMIT_ORDER_ACTION_ID,
            msg.sender,
            kind,
            order.asset,
            assessment.authorizationId,
            encodedAction,
            kind == CoreActionKind.RiskIncrease ? assessment.reservation : _zeroReservation()
        );
    }

    function cancelOrderByOid(uint32 asset, uint64 oid)
        external
        onlyKeeperOrPauser
        nonReentrantWriter
        returns (bytes32 actionKey)
    {
        if (oid == 0) revert InvalidCoreWriterAction();
        bytes memory encodedAction =
            bytes.concat(bytes1(CORE_WRITER_ENCODING_VERSION), bytes3(CANCEL_BY_OID_ACTION_ID), abi.encode(asset, oid));
        actionKey = keccak256(encodedAction);
        bytes32 authorizationId =
            _authorizeCancellationForCaller(CANCEL_BY_OID_ACTION_ID, asset, uint128(oid), encodedAction, actionKey);
        _sendCoreWriter(encodedAction);
        emit CoreWriterActionSubmitted(
            actionKey,
            CANCEL_BY_OID_ACTION_ID,
            msg.sender,
            CoreActionKind.Cancellation,
            asset,
            authorizationId,
            encodedAction,
            _zeroReservation()
        );
    }

    function cancelOrderByCloid(uint32 asset, uint128 cloid)
        external
        onlyKeeperOrPauser
        nonReentrantWriter
        returns (bytes32 actionKey)
    {
        if (cloid == 0) revert InvalidCoreWriterAction();
        bytes memory encodedAction = bytes.concat(
            bytes1(CORE_WRITER_ENCODING_VERSION), bytes3(CANCEL_BY_CLOID_ACTION_ID), abi.encode(asset, cloid)
        );
        actionKey = keccak256(encodedAction);
        bytes32 authorizationId =
            _authorizeCancellationForCaller(CANCEL_BY_CLOID_ACTION_ID, asset, cloid, encodedAction, actionKey);
        _sendCoreWriter(encodedAction);
        emit CoreWriterActionSubmitted(
            actionKey,
            CANCEL_BY_CLOID_ACTION_ID,
            msg.sender,
            CoreActionKind.Cancellation,
            asset,
            authorizationId,
            encodedAction,
            _zeroReservation()
        );
    }

    /// @notice Releases a reservation only after the trusted adapter proves HyperCore finalized or rejected it.
    function reconcileCoreWriterAction(bytes32 actionKey) external {
        if (!_pendingReservationExists[actionKey]) revert PendingActionNotFound(actionKey);
        PendingReservation memory pending = _pendingReservations[actionKey];
        if (!_isCoreWriterActionFinalized(actionKey, pending)) revert ActionNotFinalized(actionKey);

        RiskReservation memory released = pending.amounts;
        reservedGrossExposureUsd -= released.grossExposureUsd;
        reservedMarginRequirementUsd -= released.marginRequirementUsd;
        reservedLossUsd -= released.lossUsd;
        reservedMarketExposureUsd[pending.market] -= released.marketExposureUsd;
        delete _pendingReservations[actionKey];
        delete _pendingReservationExists[actionKey];
        emit CoreWriterActionReconciled(actionKey, pending.market, msg.sender, released);
    }

    function pendingReservation(bytes32 actionKey) external view returns (PendingReservation memory) {
        if (!_pendingReservationExists[actionKey]) revert PendingActionNotFound(actionKey);
        return _pendingReservations[actionKey];
    }

    /// @notice Pure helper used by off-chain keepers to reproduce the exact guarded action bytes.
    function encodeLimitOrder(LimitOrder calldata order) external pure returns (bytes memory) {
        return _encodeLimitOrder(order);
    }

    // -------------------------------------------------------------------------
    // Integration hooks
    // -------------------------------------------------------------------------

    /// @dev Called by deposit and mint entry points before assets or shares move.
    function _checkDepositAllowed() internal view {
        Mode current = mode;
        if ((uint8(current) & uint8(Mode.DepositsPaused)) != 0) revert DepositsArePaused(current);
        _requireHealthyRisk(_currentRiskState());
    }

    /// @dev Deliberately empty: user exits cannot be disabled by any role or mode.
    function _checkWithdrawalAllowed() internal pure { }

    /// @dev Deliberately empty: settlement of already-accounted exits/rewards cannot be disabled. The integrating
    ///      vault must keep pending-order margin/loss commitments unavailable to settlement until reconciliation;
    ///      requests remain live while issue #7's liquidity sequencing unwinds or waits for the IOC.
    function _checkSettlementAllowed() internal pure { }

    function _checkFeeRecipient(address account) internal view {
        _checkRole(FEE_RECIPIENT_ROLE, account);
        if (account != feeRecipient) revert MissingRole(FEE_RECIPIENT_ROLE, account);
    }

    /// @notice Returns a flow-adjusted state excluding the reservations tracked in this contract.
    function _currentRiskState() internal view virtual returns (RiskState memory);

    /// @notice Authenticates the order against an approved rebalance/emergency plan and previews its worst case.
    /// @dev The implementation must use current on-chain state, include all HyperCore resting orders, enforce price
    ///      protection, and return a nonzero authorizationId. No value may be accepted from keeper-controlled input.
    function _assessLimitOrder(LimitOrder memory order, bytes memory encodedAction)
        internal
        view
        virtual
        returns (ActionAssessment memory);

    /// @notice Authenticates a keeper cancellation against the approved plan/order state.
    /// @dev Pausers bypass this hook for emergency cancellation. Keeper authorizations must be unique and single-use.
    function _authorizeCancellation(uint24 actionId, uint32 market, uint128 orderIdentifier, bytes memory encodedAction)
        internal
        view
        virtual
        returns (bytes32 authorizationId);

    /// @notice Proves an asynchronous IOC action was processed (with any fill visible in the risk state) or rejected.
    /// @dev CoreWriter emission/acceptance alone is not finality. The hook must wait until the HyperCore snapshot read
    /// by `_currentRiskState` incorporates the fill and the unfilled IOC remainder is no longer live.
    function _isCoreWriterActionFinalized(bytes32 actionKey, PendingReservation memory pending)
        internal
        view
        virtual
        returns (bool);

    // -------------------------------------------------------------------------
    // Internal validation
    // -------------------------------------------------------------------------

    function _validateAssessment(bytes32 actionKey, uint32 market, ActionAssessment memory assessment) private view {
        if (assessment.authorizationId == bytes32(0)) revert UnauthorisedCoreWriterAction(actionKey);
        bytes32 previousActionKey = authorizationActionKey[assessment.authorizationId];
        if (previousActionKey != bytes32(0)) {
            revert AuthorizationAlreadyUsed(assessment.authorizationId, previousActionKey);
        }
        if (assessment.market != market) revert InvalidRiskAssessment(actionKey);
        RiskState memory current = _currentRiskState();
        if (keccak256(abi.encode(current)) != keccak256(abi.encode(assessment.current))) {
            revert InvalidRiskAssessment(actionKey);
        }
        if (
            assessment.projected.highWaterMarkUsd != current.highWaterMarkUsd
                || assessment.projected.dayStartNavUsd != current.dayStartNavUsd
        ) revert InvalidRiskAssessment(actionKey);
    }

    function _reserveRiskIncrease(bytes32 actionKey, uint128 cloid, ActionAssessment memory assessment) private {
        if (_pendingReservationExists[actionKey]) revert PendingActionExists(actionKey);
        _requireValidTimestampOrdering(assessment.current);
        _requireValidTimestampOrdering(assessment.projected);

        RiskReservation memory required = RiskReservation({
            grossExposureUsd: _positiveDelta(
                assessment.projected.grossExposureUsd, assessment.current.grossExposureUsd
            ),
            marginRequirementUsd: _positiveDelta(
                assessment.projected.marginRequirementUsd, assessment.current.marginRequirementUsd
            ),
            lossUsd: _positiveDelta(assessment.current.equityUsd, assessment.projected.equityUsd),
            marketExposureUsd: _positiveDelta(
                assessment.projectedMarketExposureUsd, assessment.currentMarketExposureUsd
            )
        });
        RiskReservation memory supplied = assessment.reservation;
        if (
            supplied.grossExposureUsd < required.grossExposureUsd
                || supplied.marginRequirementUsd < required.marginRequirementUsd || supplied.lossUsd < required.lossUsd
                || supplied.marketExposureUsd < required.marketExposureUsd
                || (supplied.grossExposureUsd == 0 && supplied.marketExposureUsd == 0)
        ) revert InvalidRiskAssessment(actionKey);

        uint256 marketCap = _marketCaps[assessment.market];
        if (marketCap == 0) revert MarketNotEnabled(assessment.market);

        uint256 reservedMarketWorstCase = assessment.currentMarketExposureUsd + supplied.marketExposureUsd;
        uint256 newMarketWorstCase = assessment.projectedMarketExposureUsd > reservedMarketWorstCase
            ? assessment.projectedMarketExposureUsd
            : reservedMarketWorstCase;
        uint256 effectiveMarketExposure = newMarketWorstCase + reservedMarketExposureUsd[assessment.market];
        if (effectiveMarketExposure > marketCap) {
            revert RiskMaximumExceeded(_METRIC_MARKET_EXPOSURE, effectiveMarketExposure, marketCap);
        }

        RiskState memory worstCase = assessment.projected;
        uint256 reservedGrossWorstCase = assessment.current.grossExposureUsd + supplied.grossExposureUsd;
        if (reservedGrossWorstCase > worstCase.grossExposureUsd) {
            worstCase.grossExposureUsd = reservedGrossWorstCase;
        }
        uint256 reservedMarginWorstCase = assessment.current.marginRequirementUsd + supplied.marginRequirementUsd;
        if (reservedMarginWorstCase > worstCase.marginRequirementUsd) {
            worstCase.marginRequirementUsd = reservedMarginWorstCase;
        }
        uint256 reservedEquityWorstCase =
            assessment.current.equityUsd > supplied.lossUsd ? assessment.current.equityUsd - supplied.lossUsd : 0;
        if (reservedEquityWorstCase < worstCase.equityUsd) worstCase.equityUsd = reservedEquityWorstCase;
        if (assessment.current.oldestPriceTimestamp < worstCase.oldestPriceTimestamp) {
            worstCase.oldestPriceTimestamp = assessment.current.oldestPriceTimestamp;
        }
        if (assessment.current.newestPriceTimestamp > worstCase.newestPriceTimestamp) {
            worstCase.newestPriceTimestamp = assessment.current.newestPriceTimestamp;
        }
        _requireHealthyRisk(worstCase);

        _pendingReservationExists[actionKey] = true;
        _pendingReservations[actionKey] = PendingReservation({
            market: assessment.market,
            submittedAtEvmBlock: uint64(block.number),
            cloid: cloid,
            authorizationId: assessment.authorizationId,
            amounts: supplied
        });
        reservedGrossExposureUsd += supplied.grossExposureUsd;
        reservedMarginRequirementUsd += supplied.marginRequirementUsd;
        reservedLossUsd += supplied.lossUsd;
        reservedMarketExposureUsd[assessment.market] += supplied.marketExposureUsd;
    }

    function _requireRiskReduction(bytes32 actionKey, ActionAssessment memory assessment) private pure {
        if (
            assessment.projected.grossExposureUsd > assessment.current.grossExposureUsd
                || assessment.projectedMarketExposureUsd > assessment.currentMarketExposureUsd
        ) revert InvalidRiskAssessment(actionKey);
    }

    function _requireHealthyRisk(RiskState memory state) private view {
        RiskLimits memory limits = _riskLimits;
        uint64 oldestTimestamp = state.oldestPriceTimestamp;
        uint64 newestTimestamp = state.newestPriceTimestamp;
        _requireValidTimestampOrdering(state);
        if (newestTimestamp > block.timestamp) revert PriceTimestampInFuture(newestTimestamp);
        if (block.timestamp - oldestTimestamp > limits.maxPriceAge) {
            revert PriceIsStale(oldestTimestamp, limits.maxPriceAge);
        }

        uint256 effectiveEquity = state.equityUsd > reservedLossUsd ? state.equityUsd - reservedLossUsd : 0;
        uint256 effectiveGrossExposure = state.grossExposureUsd + reservedGrossExposureUsd;
        uint256 effectiveMarginRequirement = state.marginRequirementUsd + reservedMarginRequirementUsd;

        if (effectiveEquity != 0 && state.highWaterMarkUsd == 0) revert InvalidRiskBaseline(_METRIC_DRAWDOWN);
        if (effectiveEquity != 0 && state.dayStartNavUsd == 0) revert InvalidRiskBaseline(_METRIC_DAILY_LOSS);

        uint256 drawdownBps = _lossRatioBpsCeil(state.highWaterMarkUsd, effectiveEquity);
        if (drawdownBps > limits.maxDrawdownBps) {
            revert RiskMaximumExceeded(_METRIC_DRAWDOWN, drawdownBps, limits.maxDrawdownBps);
        }

        uint256 dailyLossBps = _lossRatioBpsCeil(state.dayStartNavUsd, effectiveEquity);
        if (dailyLossBps > limits.maxDailyLossBps) {
            revert RiskMaximumExceeded(_METRIC_DAILY_LOSS, dailyLossBps, limits.maxDailyLossBps);
        }

        uint256 leverageBps = effectiveEquity == 0
            ? (effectiveGrossExposure == 0 ? 0 : type(uint256).max)
            : _ratioBpsCeil(effectiveGrossExposure, effectiveEquity);
        if (leverageBps > limits.maxLeverageBps) {
            revert RiskMaximumExceeded(_METRIC_LEVERAGE, leverageBps, limits.maxLeverageBps);
        }

        uint256 marginBps = effectiveMarginRequirement == 0
            ? type(uint256).max
            : _ratioBpsFloor(effectiveEquity, effectiveMarginRequirement);
        if (marginBps < limits.minMarginBps) {
            revert RiskMinimumNotMet(_METRIC_MARGIN, marginBps, limits.minMarginBps);
        }

        if (effectiveGrossExposure > limits.maxGrossExposureUsd) {
            revert RiskMaximumExceeded(_METRIC_GROSS_EXPOSURE, effectiveGrossExposure, limits.maxGrossExposureUsd);
        }
    }

    function _sendCoreWriter(bytes memory encodedAction) private {
        if (CORE_WRITER_ADDRESS.code.length == 0) revert CoreWriterUnavailable();
        ICoreWriter(CORE_WRITER_ADDRESS).sendRawAction(encodedAction);
    }

    function _authorizeCancellationForCaller(
        uint24 actionId,
        uint32 market,
        uint128 orderIdentifier,
        bytes memory encodedAction,
        bytes32 actionKey
    ) private returns (bytes32 authorizationId) {
        if (hasRole(PAUSER_ROLE, msg.sender)) return bytes32(0);
        authorizationId = _authorizeCancellation(actionId, market, orderIdentifier, encodedAction);
        if (authorizationId == bytes32(0)) revert UnauthorisedCoreWriterAction(actionKey);
        _consumeAuthorization(authorizationId, actionKey);
    }

    function _consumeAuthorization(bytes32 authorizationId, bytes32 actionKey) private {
        bytes32 previousActionKey = authorizationActionKey[authorizationId];
        if (previousActionKey != bytes32(0)) revert AuthorizationAlreadyUsed(authorizationId, previousActionKey);
        authorizationActionKey[authorizationId] = actionKey;
    }

    function _encodeLimitOrder(LimitOrder memory order) private pure returns (bytes memory) {
        return bytes.concat(
            bytes1(CORE_WRITER_ENCODING_VERSION),
            bytes3(LIMIT_ORDER_ACTION_ID),
            abi.encode(order.asset, order.isBuy, order.limitPx, order.size, order.reduceOnly, order.tif, order.cloid)
        );
    }

    function _grantRole(bytes32 role, address account) private {
        if (!_roles[role][account]) {
            _roles[role][account] = true;
            emit RoleGranted(role, account, msg.sender);
        }
    }

    function _revokeRole(bytes32 role, address account) private {
        if (_roles[role][account]) {
            _roles[role][account] = false;
            emit RoleRevoked(role, account, msg.sender);
        }
    }

    function _checkRole(bytes32 role, address account) private view {
        if (!hasRole(role, account)) revert MissingRole(role, account);
    }

    function _checkKeeperOrPauser() private view {
        if (!hasRole(KEEPER_ROLE, msg.sender) && !hasRole(PAUSER_ROLE, msg.sender)) {
            revert MissingRole(KEEPER_ROLE, msg.sender);
        }
    }

    function _enterWriter() private {
        if (_writerLock != 1) revert Reentrancy();
        _writerLock = 2;
    }

    function _exitWriter() private {
        _writerLock = 1;
    }

    function _isOperationalRole(bytes32 role) private pure returns (bool) {
        return role == MANAGER_ROLE || role == KEEPER_ROLE || role == PAUSER_ROLE;
    }

    function _validateGovernanceDelay(uint48 delay) private pure {
        if (delay < MIN_GOVERNANCE_DELAY || delay > MAX_GOVERNANCE_DELAY) {
            revert InvalidGovernanceDelay(delay);
        }
    }

    function _validateRiskLimits(RiskLimits memory limits) private pure {
        if (
            limits.maxDrawdownBps > 10_000 || limits.maxDailyLossBps > 10_000 || limits.minMarginBps == 0
                || limits.minMarginBps > MAX_RATIO_BPS || limits.maxLeverageBps == 0
                || limits.maxLeverageBps > MAX_RATIO_BPS || limits.maxPriceAge == 0
                || limits.maxPriceAge > MAX_PRICE_AGE
        ) revert InvalidRiskLimits();
    }

    function _validAfter() private view returns (uint48) {
        return uint48(block.timestamp) + governanceDelay;
    }

    function _scheduleWindow() private view returns (uint48 validAfter, uint48 expiresAt) {
        validAfter = _validAfter();
        expiresAt = validAfter + CHANGE_GRACE_PERIOD;
    }

    function _newOperationId(string memory operationType, bytes memory data) private returns (bytes32) {
        unchecked {
            ++_operationNonce;
        }
        // forge-lint: disable-next-line(asm-keccak256)
        return keccak256(abi.encode(operationType, data, _operationNonce, block.chainid, address(this)));
    }

    function _requireExecutable(bytes32 operationId, uint48 validAfter, uint48 expiresAt) private view {
        if (block.timestamp < validAfter) revert OperationNotReady(operationId, validAfter);
        if (block.timestamp > expiresAt) revert OperationExpired(operationId, expiresAt);
    }

    function _cancelModeRecoveryIfPresent(address sender) private {
        bytes32 operationId = _pendingModeRecovery.operationId;
        if (_pendingModeRecovery.validAfter != 0) {
            delete _pendingModeRecovery;
            emit ModeRecoveryCancelled(operationId, sender);
        }
    }

    function _positiveDelta(uint256 greater, uint256 lesser) private pure returns (uint256) {
        return greater > lesser ? greater - lesser : 0;
    }

    function _lossRatioBpsCeil(uint256 referenceValue, uint256 currentValue) private pure returns (uint256) {
        if (referenceValue == 0 || currentValue >= referenceValue) return 0;
        return _ratioBpsCeil(referenceValue - currentValue, referenceValue);
    }

    function _requireValidTimestampOrdering(RiskState memory state) private pure {
        if (state.oldestPriceTimestamp == 0 || state.newestPriceTimestamp < state.oldestPriceTimestamp) {
            revert InvalidPriceTimestamps(state.oldestPriceTimestamp, state.newestPriceTimestamp);
        }
    }

    function _ratioBpsFloor(uint256 numerator, uint256 denominator) private pure returns (uint256) {
        if (denominator == 0) return type(uint256).max;
        if (numerator > type(uint256).max / 10_000) return type(uint256).max;
        return numerator * 10_000 / denominator;
    }

    function _ratioBpsCeil(uint256 numerator, uint256 denominator) private pure returns (uint256) {
        if (denominator == 0) return type(uint256).max;
        if (numerator > type(uint256).max / 10_000) return type(uint256).max;
        uint256 scaled = numerator * 10_000;
        uint256 roundedDown = scaled / denominator;
        return scaled % denominator == 0 ? roundedDown : roundedDown + 1;
    }

    function _zeroReservation() private pure returns (RiskReservation memory) {
        return RiskReservation({ grossExposureUsd: 0, marginRequirementUsd: 0, lossUsd: 0, marketExposureUsd: 0 });
    }
}
