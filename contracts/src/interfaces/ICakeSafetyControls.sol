// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice External types and integration surface for CAKE's layered safety controls.
interface ICakeSafetyControls {
    /// @dev Enum values are capability-removal bitmasks. Do not reorder them.
    enum Mode {
        Normal, // 0b00: deposits and risk-increasing trading enabled
        DepositsPaused, // 0b01: deposits disabled
        TradingPaused, // 0b10: risk-increasing trading disabled
        WithdrawOnly // 0b11: deposits and risk-increasing trading disabled
    }

    enum CoreActionKind {
        RiskIncrease,
        RiskReduction,
        Cancellation
    }

    /// @dev All USD values use 18 decimals. Ratios are derived by the safety module in basis points.
    struct RiskLimits {
        uint16 maxDrawdownBps;
        uint16 maxDailyLossBps;
        uint32 minMarginBps;
        uint32 maxLeverageBps;
        uint128 maxGrossExposureUsd;
        uint48 maxPriceAge;
    }

    /// @notice Flow-adjusted risk inputs sourced by the vault's on-chain valuation adapter.
    /// @dev highWaterMarkUsd and dayStartNavUsd must exclude net user flows. The timestamps bound every price used
    ///      in the report; the adapter must validate every component. marginRequirementUsd excludes reservations.
    struct RiskState {
        uint256 equityUsd;
        uint256 grossExposureUsd;
        uint256 marginRequirementUsd;
        uint256 highWaterMarkUsd;
        uint256 dayStartNavUsd;
        uint64 oldestPriceTimestamp;
        uint64 newestPriceTimestamp;
    }

    /// @notice Conservative resources held until HyperCore accepts or rejects an asynchronous action.
    struct RiskReservation {
        uint256 grossExposureUsd;
        uint256 marginRequirementUsd;
        uint256 lossUsd;
        uint256 marketExposureUsd;
    }

    /// @notice Trusted preview of a typed CoreWriter action.
    struct ActionAssessment {
        bytes32 authorizationId;
        RiskState current;
        RiskState projected;
        RiskReservation reservation;
        uint32 market;
        uint256 currentMarketExposureUsd;
        uint256 projectedMarketExposureUsd;
    }

    struct LimitOrder {
        uint32 asset;
        bool isBuy;
        /// @dev HyperCore wire value: human-readable price multiplied by 1e8.
        uint64 limitPx;
        /// @dev HyperCore wire value: human-readable size multiplied by 1e8.
        uint64 size;
        bool reduceOnly;
        uint8 tif;
        uint128 cloid;
    }

    struct PendingReservation {
        uint32 market;
        uint64 submittedAtEvmBlock;
        uint128 cloid;
        bytes32 authorizationId;
        RiskReservation amounts;
    }

    event RoleGranted(bytes32 indexed role, address indexed account, address indexed sender);
    event RoleRevoked(bytes32 indexed role, address indexed account, address indexed sender);
    event RoleGrantScheduled(
        bytes32 indexed operationId, bytes32 indexed role, address indexed account, uint48 validAfter, uint48 expiresAt
    );
    event RoleGrantCancelled(bytes32 indexed operationId, address indexed sender);

    event DefaultAdminTransferScheduled(
        address indexed currentAdmin, address indexed pendingAdmin, uint48 validAfter, uint48 expiresAt
    );
    event DefaultAdminTransferCancelled(address indexed currentAdmin, address indexed cancelledAdmin);
    event DefaultAdminTransferred(address indexed previousAdmin, address indexed newAdmin);

    event FeeRecipientTransferScheduled(
        address indexed currentRecipient, address indexed pendingRecipient, uint48 validAfter, uint48 expiresAt
    );
    event FeeRecipientTransferCancelled(address indexed currentRecipient, address indexed cancelledRecipient);
    event FeeRecipientTransferred(address indexed previousRecipient, address indexed newRecipient);

    event ModeChanged(Mode indexed previousMode, Mode indexed newMode, address indexed sender, uint64 modeEpoch);
    event ModeRecoveryScheduled(
        bytes32 indexed operationId,
        Mode indexed fromMode,
        Mode indexed targetMode,
        uint64 modeEpoch,
        uint48 validAfter,
        uint48 expiresAt
    );
    event ModeRecoveryCancelled(bytes32 indexed operationId, address indexed sender);

    event RiskLimitsChangeScheduled(
        bytes32 indexed operationId,
        address indexed proposer,
        uint64 indexed baseVersion,
        uint48 validAfter,
        uint48 expiresAt,
        RiskLimits limits
    );
    event RiskLimitsChangeCancelled(bytes32 indexed operationId, address indexed sender);
    event RiskLimitsChanged(
        bytes32 indexed operationId, uint64 indexed newVersion, RiskLimits previousLimits, RiskLimits newLimits
    );

    event MarketCapChangeScheduled(
        bytes32 indexed operationId,
        uint32 indexed market,
        address indexed proposer,
        uint64 baseVersion,
        uint256 newCapUsd,
        uint48 validAfter,
        uint48 expiresAt
    );
    event MarketCapChangeCancelled(bytes32 indexed operationId, uint32 indexed market, address indexed sender);
    event MarketCapChanged(
        bytes32 indexed operationId,
        uint32 indexed market,
        uint64 indexed newVersion,
        uint256 previousCapUsd,
        uint256 newCapUsd
    );

    event GovernanceDelayChangeScheduled(
        bytes32 indexed operationId, uint48 previousDelay, uint48 newDelay, uint48 validAfter, uint48 expiresAt
    );
    event GovernanceDelayChangeCancelled(bytes32 indexed operationId, address indexed sender);
    event GovernanceDelayChanged(bytes32 indexed operationId, uint48 previousDelay, uint48 newDelay);

    event CoreWriterActionSubmitted(
        bytes32 indexed actionKey,
        uint24 indexed actionId,
        address indexed keeper,
        CoreActionKind kind,
        uint32 market,
        bytes32 authorizationId,
        bytes encodedAction,
        RiskReservation reservation
    );
    event CoreWriterActionReconciled(
        bytes32 indexed actionKey, uint32 indexed market, address indexed reconciler, RiskReservation released
    );

    function DEFAULT_ADMIN_ROLE() external view returns (bytes32);
    function MANAGER_ROLE() external view returns (bytes32);
    function KEEPER_ROLE() external view returns (bytes32);
    function PAUSER_ROLE() external view returns (bytes32);
    function FEE_RECIPIENT_ROLE() external view returns (bytes32);

    function defaultAdmin() external view returns (address);
    function feeRecipient() external view returns (address);
    function mode() external view returns (Mode);
    function modeEpoch() external view returns (uint64);
    function governanceDelay() external view returns (uint48);
    function pendingDefaultAdminExpiresAt() external view returns (uint48);
    function pendingFeeRecipientExpiresAt() external view returns (uint48);
    function riskLimits() external view returns (RiskLimits memory);
    function marketCapUsd(uint32 market) external view returns (uint256);
    function hasRole(bytes32 role, address account) external view returns (bool);
    function authorizationActionKey(bytes32 authorizationId) external view returns (bytes32);
    function cloidActionKey(uint128 cloid) external view returns (bytes32);
    function pendingReservation(bytes32 actionKey) external view returns (PendingReservation memory);

    function checkDepositAllowed() external view;
    function checkWithdrawalAllowed() external pure;
    function checkSettlementAllowed() external pure;

    function scheduleRoleGrant(bytes32 role, address account) external returns (bytes32 operationId);
    function executeRoleGrant(bytes32 operationId) external;
    function cancelRoleGrant(bytes32 operationId) external;
    function revokeRole(bytes32 role, address account) external;
    function renounceRole(bytes32 role, address accountConfirmation) external;

    function beginDefaultAdminTransfer(address newAdmin) external;
    function cancelDefaultAdminTransfer() external;
    function acceptDefaultAdminTransfer() external;
    function renounceDefaultAdmin() external;
    function beginFeeRecipientTransfer(address newRecipient) external;
    function cancelFeeRecipientTransfer() external;
    function acceptFeeRecipientTransfer() external;

    function activateEmergencyMode(Mode requestedMode) external;
    function scheduleModeRecovery(Mode targetMode) external returns (bytes32 operationId);
    function executeModeRecovery(bytes32 operationId) external;
    function cancelModeRecovery() external;

    function scheduleRiskLimits(RiskLimits calldata newLimits) external returns (bytes32 operationId);
    function executeRiskLimits(bytes32 operationId) external;
    function cancelRiskLimitsChange() external;
    function scheduleMarketCap(uint32 market, uint256 newCapUsd) external returns (bytes32 operationId);
    function executeMarketCap(uint32 market, bytes32 operationId) external;
    function cancelMarketCapChange(uint32 market) external;
    function scheduleGovernanceDelay(uint48 newDelay) external returns (bytes32 operationId);
    function executeGovernanceDelay(bytes32 operationId) external;
    function cancelGovernanceDelayChange() external;

    function submitLimitOrder(LimitOrder calldata order) external returns (bytes32 actionKey);
    function cancelOrderByOid(uint32 asset, uint64 oid) external returns (bytes32 actionKey);
    function cancelOrderByCloid(uint32 asset, uint128 cloid) external returns (bytes32 actionKey);
    function reconcileCoreWriterAction(bytes32 actionKey) external;
}
