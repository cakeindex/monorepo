// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { ICakeAccountingProvider } from "./interfaces/ICakeAccountingProvider.sol";
import { IERC20 } from "./interfaces/IERC20.sol";
import { IERC20Metadata } from "./interfaces/IERC20Metadata.sol";
import { IERC4626 } from "./interfaces/IERC4626.sol";
import { Math512 } from "./libraries/Math512.sol";

/// @title CAKE Index Vault
/// @notice Donation-resistant ERC-4626 lifecycle for the CAKE index's canonical native USDC.
/// @dev Standard ERC-4626 withdrawals are instant-only. HyperCore liquidity is represented by the
/// separate request/settle/claim state machine and is never assumed available when CoreWriter merely
/// accepts an action. The accounting provider is the trust boundary owned by the blocked accounting
/// and Core settlement issues.
contract CakeVault is IERC4626 {
    using Math512 for uint256;

    // Circle-issued native USDC. These addresses are enforced on the two HyperEVM chain IDs.
    address public constant HYPEREVM_MAINNET_USDC = 0xb88339CB7199b77E23DB6E890353E22632Ba630f;
    address public constant HYPEREVM_TESTNET_USDC = 0x2B3370eE501B4a559b57D449569354196457D8Ab;
    uint256 public constant HYPEREVM_MAINNET_CHAIN_ID = 999;
    uint256 public constant HYPEREVM_TESTNET_CHAIN_ID = 998;

    uint8 public constant decimals = 18;
    string public constant name = "CAKE Index";
    string public constant symbol = "CAKE";

    // One virtual asset unit and 1e12 virtual shares give an initial 1 USDC : 1 CAKE display rate.
    uint256 public constant VIRTUAL_ASSETS = 1;
    uint256 public constant VIRTUAL_SHARES = 1e12;

    enum Mode {
        Active,
        WithdrawOnly,
        Paused
    }

    enum RequestStatus {
        None,
        Pending,
        PartiallySettled,
        Claimable,
        Claimed,
        Cancelled
    }

    enum CancelReason {
        User,
        Expired,
        Slippage
    }

    enum PartialSettlementResult {
        Blocked,
        Rotate,
        Settled
    }

    struct Limits {
        uint256 depositCapAssets;
        uint256 minDepositAssets;
        uint256 minWithdrawAssets;
        uint256 minRequestShares;
        uint256 instantWithdrawCapAssets;
        uint256 maxPendingRequestShares;
        uint48 maxReportAge;
        uint48 maxRequestAge;
        uint48 withdrawEpochDuration;
    }

    struct WithdrawalRequest {
        address owner;
        address receiver;
        // Original shares and minimum assets define a per-share slippage floor for every tranche.
        uint256 shares;
        uint256 remainingShares;
        uint256 minAssets;
        uint256 remainingMinAssets;
        uint256 claimableAssets;
        uint48 deadline;
        RequestStatus status;
    }

    struct SettlementTranche {
        uint256 shares;
        uint256 assets;
        uint256 minimumAssets;
    }

    error Unauthorized();
    error ZeroAddress();
    error InvalidAsset(address asset);
    error InvalidLimits();
    error InvalidModeTransition();
    error ReentrantCall();
    error PricingUnavailable();
    error StaleAccounting(uint48 observedAt, uint48 maxAge);
    error InvalidAccountingReport();
    error AccountingSequenceNotIncreasing(uint64 previous, uint64 supplied);
    error CoreBlockWentBackwards(uint64 previous, uint64 supplied);
    error DeadlineExpired(uint256 deadline);
    error DeadlineTooFar(uint256 deadline, uint256 maximum);
    error AmountBelowMinimum(uint256 supplied, uint256 minimum);
    error ExceededMaximum(uint256 supplied, uint256 maximum);
    error SlippageExceeded(uint256 result, uint256 bound);
    error AssetTransferFailed();
    error UnsupportedTransferBehavior(uint256 expected, uint256 observed);
    error InsufficientBacking(uint256 required, uint256 available);
    error InsufficientRemoteAssets(uint256 requested, uint256 available);
    error NoTransferInFlight();
    error TransferAlreadyInFlight(uint64 transferNonce);
    error TransferNonceMismatch(uint64 expected, uint64 supplied);
    error InvalidRequest(uint256 requestId);
    error InvalidRequestStatus(uint256 requestId, RequestStatus status);
    error EmptySettlementBatch();
    error InsufficientAllowance(uint256 allowance, uint256 needed);
    error InsufficientBalance(uint256 balance, uint256 needed);

    event AccountingCheckpoint(
        uint64 indexed sequence,
        uint64 indexed coreBlock,
        uint48 observedAt,
        uint256 settledRemoteAssets,
        bool complete,
        bool transferInFlight,
        bool acceptedForPricing
    );
    event ManagedLiquidityRecognized(uint256 assets, uint256 idleAssets, uint256 remoteAssets);
    event ManagedLiquidityReturnStarted(
        uint64 indexed transferNonce, uint256 requestedAssets, address indexed manager
    );
    event ManagedLiquidityReturnCompleted(
        uint64 indexed transferNonce, uint256 requestedAssets, uint256 receivedAssets
    );
    event RewardLiabilityFunded(address indexed funder, uint256 assets);
    event RewardLiabilityPaid(address indexed receiver, uint256 assets);
    event WithdrawalRequested(
        uint256 indexed requestId,
        address indexed owner,
        address indexed receiver,
        uint256 shares,
        uint256 minAssets,
        uint48 deadline
    );
    event WithdrawalSettled(
        uint256 indexed requestId,
        address indexed owner,
        address indexed receiver,
        uint256 shares,
        uint256 assets
    );
    event WithdrawalPartiallySettled(
        uint256 indexed requestId,
        address indexed owner,
        address indexed receiver,
        uint256 shares,
        uint256 assets,
        uint256 remainingShares,
        uint256 remainingMinAssets
    );
    event WithdrawalCancelled(
        uint256 indexed requestId, address indexed owner, uint256 shares, CancelReason reason
    );
    event WithdrawalClaimed(uint256 indexed requestId, address indexed receiver, uint256 assets);
    event WithdrawalReceiverUpdated(
        uint256 indexed requestId, address indexed previousReceiver, address indexed newReceiver
    );
    event ModeChanged(Mode indexed previousMode, Mode indexed newMode, address indexed caller);
    event LimitsChanged(Limits limits);
    event GuardianChanged(address indexed previousGuardian, address indexed newGuardian);
    event LiquidityManagerChanged(address indexed previousManager, address indexed newManager);
    event RewardManagerChanged(address indexed previousManager, address indexed newManager);
    event OwnershipTransferStarted(address indexed previousOwner, address indexed pendingOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    address public immutable override asset;
    ICakeAccountingProvider public immutable accountingProvider;

    address public owner;
    address public pendingOwner;
    address public guardian;
    address public liquidityManager;
    address public rewardManager;

    Mode public mode;
    Limits public limits;

    uint256 public override totalSupply;
    mapping(address account => uint256) public override balanceOf;
    mapping(address account => mapping(address spender => uint256)) public override allowance;

    // Shareholder NAV is exactly accounted idle plus cached remote assets. Neither raw donations nor
    // reward/claim liabilities are included.
    uint256 public accountedIdleAssets;
    uint256 public remoteManagedAssets;
    uint256 public withdrawalClaimLiability;
    uint256 public rewardLiability;

    uint64 public lastAccountingSequence;
    uint64 public lastObservedCoreBlock;
    uint64 public lastCompleteCoreBlock;
    uint48 public lastObservedAt;
    uint48 public lastCompleteReportAt;
    bytes32 public lastAccountingDigest;
    bool public pricingLocked;
    bool public transferInFlight;

    uint64 public activeLiquidityTransferNonce;
    uint64 public lastSettledLiquidityTransferNonce;
    uint256 public requestedLiquidityTransferAssets;
    uint256 public recognizedLiquidityTransferAssets;

    uint256 public withdrawalEpoch;
    uint256 public withdrawnInEpoch;

    uint256 public nextRequestId = 1;
    uint256 public nextRequestToSettle;
    uint256 public lastPendingRequest;
    uint256 public totalPendingRequestCount;
    uint256 public totalPendingRequestShares;
    mapping(uint256 requestId => WithdrawalRequest) public withdrawalRequests;
    mapping(uint256 requestId => uint256 nextRequest) public nextPendingRequest;
    mapping(uint256 requestId => uint256 previousRequest) public previousPendingRequest;

    uint256 private _reentrancyState = 1;

    modifier onlyOwner() {
        _checkOwner();
        _;
    }

    modifier onlyGuardian() {
        _checkGuardian();
        _;
    }

    modifier onlyLiquidityManager() {
        _checkLiquidityManager();
        _;
    }

    modifier onlyRewardManager() {
        _checkRewardManager();
        _;
    }

    modifier nonReentrant() {
        _nonReentrantBefore();
        _;
        _nonReentrantAfter();
    }

    function _checkOwner() private view {
        if (msg.sender != owner) revert Unauthorized();
    }

    function _checkGuardian() private view {
        if (msg.sender != guardian) revert Unauthorized();
    }

    function _checkLiquidityManager() private view {
        if (msg.sender != liquidityManager) revert Unauthorized();
    }

    function _checkRewardManager() private view {
        if (msg.sender != rewardManager) revert Unauthorized();
    }

    function _nonReentrantBefore() private {
        if (_reentrancyState != 1) revert ReentrantCall();
        _reentrancyState = 2;
    }

    function _nonReentrantAfter() private {
        _reentrancyState = 1;
    }

    constructor(
        address asset_,
        ICakeAccountingProvider accountingProvider_,
        address initialOwner,
        address initialGuardian,
        address initialLiquidityManager,
        address initialRewardManager,
        Limits memory initialLimits
    ) {
        if (
            initialOwner == address(0) || initialGuardian == address(0)
                || initialLiquidityManager == address(0) || initialRewardManager == address(0)
                || address(accountingProvider_) == address(0)
        ) revert ZeroAddress();
        if (address(accountingProvider_).code.length == 0) revert ZeroAddress();

        _validateAsset(asset_);
        _validateLimits(initialLimits);

        asset = asset_;
        accountingProvider = accountingProvider_;
        owner = initialOwner;
        guardian = initialGuardian;
        liquidityManager = initialLiquidityManager;
        rewardManager = initialRewardManager;
        limits = initialLimits;

        emit OwnershipTransferred(address(0), initialOwner);
        emit GuardianChanged(address(0), initialGuardian);
        emit LiquidityManagerChanged(address(0), initialLiquidityManager);
        emit RewardManagerChanged(address(0), initialRewardManager);
        emit LimitsChanged(initialLimits);
    }

    // -------------------------------------------------------------------------
    // ERC-20 shares
    // -------------------------------------------------------------------------

    function approve(address spender, uint256 value) external override returns (bool) {
        allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }

    function transfer(address to, uint256 value) external override returns (bool) {
        _transfer(msg.sender, to, value);
        return true;
    }

    function transferFrom(address from, address to, uint256 value)
        external
        override
        returns (bool)
    {
        _spendAllowance(from, msg.sender, value);
        _transfer(from, to, value);
        return true;
    }

    // -------------------------------------------------------------------------
    // ERC-4626 views
    // -------------------------------------------------------------------------

    function totalAssets() public view override returns (uint256) {
        return accountedIdleAssets + remoteManagedAssets;
    }

    function convertToShares(uint256 assets) public view override returns (uint256) {
        return _convertToShares(assets, Math512.Rounding.Floor);
    }

    function convertToAssets(uint256 shares) public view override returns (uint256) {
        return _convertToAssets(shares, Math512.Rounding.Floor);
    }

    function previewDeposit(uint256 assets) public view override returns (uint256) {
        return _convertToShares(assets, Math512.Rounding.Floor);
    }

    function previewMint(uint256 shares) public view override returns (uint256) {
        return _convertToAssets(shares, Math512.Rounding.Ceil);
    }

    function previewWithdraw(uint256 assets) public view override returns (uint256) {
        return _convertToShares(assets, Math512.Rounding.Ceil);
    }

    function previewRedeem(uint256 shares) public view override returns (uint256) {
        return _convertToAssets(shares, Math512.Rounding.Floor);
    }

    function maxDeposit(address receiver) public view override returns (uint256) {
        if (
            receiver == address(0) || receiver == address(this) || mode != Mode.Active
                || !_pricingAvailable()
        ) return 0;
        uint256 managed = totalAssets();
        if (managed >= limits.depositCapAssets) return 0;
        uint256 remaining = limits.depositCapAssets - managed;
        uint256 supplyHeadroom = type(uint256).max - VIRTUAL_SHARES - totalSupply;
        uint256 supplyLimitedAssets = _maxAssetsForDepositShares(supplyHeadroom);
        if (remaining > supplyLimitedAssets) remaining = supplyLimitedAssets;
        if (remaining < limits.minDepositAssets || previewDeposit(remaining) == 0) return 0;
        return remaining;
    }

    function maxMint(address receiver) public view override returns (uint256) {
        if (
            receiver == address(0) || receiver == address(this) || mode != Mode.Active
                || !_pricingAvailable()
        ) return 0;
        uint256 managed = totalAssets();
        if (managed >= limits.depositCapAssets) return 0;
        uint256 remainingAssets = limits.depositCapAssets - managed;
        if (remainingAssets < limits.minDepositAssets) return 0;

        uint256 shares = Math512.saturatingMulDiv(
            remainingAssets,
            totalSupply + VIRTUAL_SHARES,
            managed + VIRTUAL_ASSETS,
            Math512.Rounding.Floor
        );
        uint256 supplyHeadroom = type(uint256).max - VIRTUAL_SHARES - totalSupply;
        if (shares > supplyHeadroom) shares = supplyHeadroom;
        return shares == 0 || previewMint(shares) < limits.minDepositAssets ? 0 : shares;
    }

    function maxWithdraw(address shareOwner) public view override returns (uint256) {
        if (
            shareOwner == address(0) || shareOwner == address(this) || mode == Mode.Paused
                || !_pricingAvailable()
        ) return 0;
        uint256 assets = previewRedeem(balanceOf[shareOwner]);
        uint256 available = freeIdleAssets();
        if (assets > available) assets = available;
        uint256 epochCapacity = remainingInstantWithdrawCapacity();
        if (assets > epochCapacity) assets = epochCapacity;
        if (assets < limits.minWithdrawAssets) return 0;
        return assets;
    }

    function maxRedeem(address shareOwner) public view override returns (uint256) {
        if (
            shareOwner == address(0) || shareOwner == address(this) || mode == Mode.Paused
                || !_pricingAvailable()
        ) return 0;
        uint256 available = freeIdleAssets();
        uint256 epochCapacity = remainingInstantWithdrawCapacity();
        if (available > epochCapacity) available = epochCapacity;
        // Largest x such that floor(x * (assets + 1) / (supply + virtualShares)) <= available.
        // A simple convertToShares(available) understates maxRedeem whenever several share units
        // round to the same whole asset unit.
        uint256 shares = (available + 1)
        .mulDiv(totalSupply + VIRTUAL_SHARES, totalAssets() + VIRTUAL_ASSETS, Math512.Rounding.Ceil)
        - 1;
        uint256 owned = balanceOf[shareOwner];
        if (shares > owned) shares = owned;
        if (shares == 0 || previewRedeem(shares) < limits.minWithdrawAssets) return 0;
        return shares;
    }

    function remainingInstantWithdrawCapacity() public view returns (uint256) {
        uint256 currentEpoch = block.timestamp / limits.withdrawEpochDuration;
        if (currentEpoch != withdrawalEpoch) return limits.instantWithdrawCapAssets;
        uint256 used = withdrawnInEpoch;
        return used >= limits.instantWithdrawCapAssets ? 0 : limits.instantWithdrawCapAssets - used;
    }

    function freeIdleAssets() public view returns (uint256) {
        uint256 balance = IERC20(asset).balanceOf(address(this));
        uint256 protectedAssets = withdrawalClaimLiability + rewardLiability;
        if (balance <= protectedAssets) return 0;
        uint256 physicallyFree = balance - protectedAssets;
        return physicallyFree < accountedIdleAssets ? physicallyFree : accountedIdleAssets;
    }

    function unaccountedAssetSurplus() external view returns (uint256) {
        uint256 balance = IERC20(asset).balanceOf(address(this));
        uint256 accounted = accountedIdleAssets + withdrawalClaimLiability + rewardLiability;
        return balance > accounted ? balance - accounted : 0;
    }

    // -------------------------------------------------------------------------
    // Synchronous ERC-4626 lifecycle
    // -------------------------------------------------------------------------

    function deposit(uint256 assets, address receiver)
        external
        override
        nonReentrant
        returns (uint256 shares)
    {
        return _deposit(assets, receiver, 0, type(uint256).max);
    }

    function depositWithBounds(
        uint256 assets,
        address receiver,
        uint256 minShares,
        uint256 deadline
    ) external nonReentrant returns (uint256 shares) {
        return _deposit(assets, receiver, minShares, deadline);
    }

    function mint(uint256 shares, address receiver)
        external
        override
        nonReentrant
        returns (uint256 assets)
    {
        return _mintVault(shares, receiver, type(uint256).max, type(uint256).max);
    }

    function mintWithBounds(uint256 shares, address receiver, uint256 maxAssets, uint256 deadline)
        external
        nonReentrant
        returns (uint256 assets)
    {
        return _mintVault(shares, receiver, maxAssets, deadline);
    }

    function withdraw(uint256 assets, address receiver, address shareOwner)
        external
        override
        nonReentrant
        returns (uint256 shares)
    {
        return _withdraw(assets, receiver, shareOwner, type(uint256).max, type(uint256).max);
    }

    function withdrawWithBounds(
        uint256 assets,
        address receiver,
        address shareOwner,
        uint256 maxShares,
        uint256 deadline
    ) external nonReentrant returns (uint256 shares) {
        return _withdraw(assets, receiver, shareOwner, maxShares, deadline);
    }

    function redeem(uint256 shares, address receiver, address shareOwner)
        external
        override
        nonReentrant
        returns (uint256 assets)
    {
        return _redeem(shares, receiver, shareOwner, 0, type(uint256).max);
    }

    function redeemWithBounds(
        uint256 shares,
        address receiver,
        address shareOwner,
        uint256 minAssets,
        uint256 deadline
    ) external nonReentrant returns (uint256 assets) {
        return _redeem(shares, receiver, shareOwner, minAssets, deadline);
    }

    // -------------------------------------------------------------------------
    // Explicit asynchronous withdrawal lifecycle
    // -------------------------------------------------------------------------

    function requestRedeem(
        uint256 shares,
        address receiver,
        address shareOwner,
        uint256 minAssets,
        uint48 deadline
    ) external nonReentrant returns (uint256 requestId) {
        _requireWithdrawMode();
        if (receiver == address(0) || receiver == address(this) || shareOwner == address(0)) {
            revert ZeroAddress();
        }
        if (block.timestamp > deadline) revert DeadlineExpired(deadline);
        uint256 maximumDeadline = block.timestamp + limits.maxRequestAge;
        if (deadline > maximumDeadline) revert DeadlineTooFar(deadline, maximumDeadline);
        if (shares < limits.minRequestShares) {
            revert AmountBelowMinimum(shares, limits.minRequestShares);
        }
        uint256 newPendingShares = totalPendingRequestShares + shares;
        if (newPendingShares > limits.maxPendingRequestShares) {
            revert ExceededMaximum(newPendingShares, limits.maxPendingRequestShares);
        }

        _spendAllowance(shareOwner, msg.sender, shares);
        _transfer(shareOwner, address(this), shares);

        requestId = nextRequestId++;
        withdrawalRequests[requestId] = WithdrawalRequest({
            owner: shareOwner,
            receiver: receiver,
            shares: shares,
            remainingShares: shares,
            minAssets: minAssets,
            remainingMinAssets: minAssets,
            claimableAssets: 0,
            deadline: deadline,
            status: RequestStatus.Pending
        });
        _enqueuePendingRequest(requestId);
        totalPendingRequestShares = newPendingShares;

        emit WithdrawalRequested(requestId, shareOwner, receiver, shares, minAssets, deadline);
    }

    function cancelWithdrawalRequest(uint256 requestId) external nonReentrant {
        WithdrawalRequest storage request = _pendingRequest(requestId);
        if (msg.sender != request.owner) revert Unauthorized();
        _cancelRequest(requestId, request, CancelReason.User);
    }

    function updateWithdrawalReceiver(uint256 requestId, address newReceiver)
        external
        nonReentrant
    {
        if (newReceiver == address(0) || newReceiver == address(this)) {
            revert ZeroAddress();
        }
        WithdrawalRequest storage request = withdrawalRequests[requestId];
        if (request.status == RequestStatus.None) revert InvalidRequest(requestId);
        if (
            request.status != RequestStatus.Pending
                && request.status != RequestStatus.PartiallySettled
                && request.status != RequestStatus.Claimable
        ) {
            revert InvalidRequestStatus(requestId, request.status);
        }
        if (msg.sender != request.owner) revert Unauthorized();

        address previous = request.receiver;
        request.receiver = newReceiver;
        emit WithdrawalReceiverUpdated(requestId, previous, newReceiver);
    }

    /// @notice Settles a bounded FIFO queue window at one post-loss NAV snapshot.
    /// @dev The head may settle in tranches when free collateral or epoch capacity is insufficient.
    /// FIFO admission with round-robin tranches and proportional slippage floors prevents newly
    /// split requests from overtaking a large request. If rounding leaves no tranche that satisfies
    /// both capacity and the user's bound, the request rotates without weakening that bound. A
    /// pending-only linked queue avoids rescanning terminal tombstones. Expired or out-of-slippage
    /// remainders are cancelled and their escrowed shares returned.
    function settleWithdrawalRequests(uint256 maxRequests)
        external
        nonReentrant
        returns (uint256 scanned, uint256 settled)
    {
        if (maxRequests == 0) revert EmptySettlementBatch();
        _requireWithdrawMode();
        _requireFreshPricing();

        uint256 snapshotAssets = totalAssets();
        uint256 snapshotSupply = totalSupply;
        uint256 remainingIdle = freeIdleAssets();
        uint256 epochCapacity = remainingInstantWithdrawCapacity();
        if (remainingIdle > epochCapacity) remainingIdle = epochCapacity;
        uint256 settledAssetsInBatch;
        uint256 scanLimit =
            maxRequests < totalPendingRequestCount ? maxRequests : totalPendingRequestCount;
        while (scanned < scanLimit) {
            uint256 requestId = nextRequestToSettle;
            WithdrawalRequest storage request = withdrawalRequests[requestId];
            unchecked {
                ++scanned;
            }

            if (block.timestamp > request.deadline) {
                _cancelRequest(requestId, request, CancelReason.Expired);
            } else {
                (uint256 assets, bool meetsBounds) =
                    _quoteRemainingRequest(request, snapshotAssets, snapshotSupply);
                if (!meetsBounds) {
                    _cancelRequest(requestId, request, CancelReason.Slippage);
                } else if (assets <= remainingIdle) {
                    _settleRequest(requestId, request, assets);
                    remainingIdle -= assets;
                    settledAssetsInBatch += assets;
                    unchecked {
                        ++settled;
                    }
                } else {
                    (PartialSettlementResult result, SettlementTranche memory tranche) = _quotePartialSettlement(
                        request, remainingIdle, snapshotAssets, snapshotSupply
                    );
                    if (result == PartialSettlementResult.Blocked) break;
                    if (result == PartialSettlementResult.Rotate) {
                        _rotatePendingHeadToTail();
                        continue;
                    }

                    _partiallySettleRequest(
                        requestId, request, tranche.shares, tranche.assets, tranche.minimumAssets
                    );
                    remainingIdle -= tranche.assets;
                    settledAssetsInBatch += tranche.assets;
                    unchecked {
                        ++settled;
                    }
                    // Round-robin only among requests that were already pending at batch entry.
                    // Newly appended split requests cannot overtake this remainder.
                    _rotatePendingHeadToTail();
                }
            }
        }

        if (settledAssetsInBatch != 0) {
            _consumeInstantWithdrawCapacity(settledAssetsInBatch);
        }
    }

    /// @notice Transfers a fully reserved claim. Anyone may execute it, but payment can only go to
    /// the receiver selected by the owner. The owner can replace an unusable receiver before claim.
    function claimWithdrawal(uint256 requestId) external nonReentrant returns (uint256 assets) {
        WithdrawalRequest storage request = withdrawalRequests[requestId];
        if (request.status != RequestStatus.Claimable) {
            if (request.status == RequestStatus.None) revert InvalidRequest(requestId);
            revert InvalidRequestStatus(requestId, request.status);
        }

        _requireProtectedBacking();
        assets = request.claimableAssets;
        request.claimableAssets = 0;
        request.status = RequestStatus.Claimed;
        withdrawalClaimLiability -= assets;

        _pushExact(request.receiver, assets);

        emit WithdrawalClaimed(requestId, request.receiver, assets);
    }

    // -------------------------------------------------------------------------
    // Accounting and protected reward-liability boundaries
    // -------------------------------------------------------------------------

    /// @notice Caches the accounting provider's latest report. Incomplete/in-flight reports lock
    /// pricing without changing NAV; only a later complete report can unlock lifecycle mutations.
    /// Priced lifecycle calls also require the provider's latest digest to match this checkpoint,
    /// so an operator must checkpoint each new report before deposits or exits can execute.
    function checkpointAccounting() external nonReentrant {
        _refreshAccounting();
    }

    /// @notice Locks pricing before the settlement adapter enqueues a Core liquidity return.
    /// @dev The authorized manager must call this from the same transaction that submits the real
    /// Core action. A complete provider report for the returned nonce cannot unlock pricing until
    /// the exact EVM receipt has been recognized. Returns are aggregate vault liquidity rather than
    /// request-owned funds: cancelling a pending user request while Core is in flight safely leaves
    /// the eventual receipt in the idle bucket for other exits.
    function beginManagedLiquidityReturn(uint256 requestedAssets)
        external
        onlyLiquidityManager
        nonReentrant
        returns (uint64 transferNonce)
    {
        _requireWithdrawMode();
        _refreshAccounting();
        if (activeLiquidityTransferNonce != 0 || transferInFlight) {
            revert TransferAlreadyInFlight(activeLiquidityTransferNonce);
        }
        _requireFreshPricing();
        if (requestedAssets == 0) revert AmountBelowMinimum(0, 1);
        if (requestedAssets > remoteManagedAssets) {
            revert InsufficientRemoteAssets(requestedAssets, remoteManagedAssets);
        }

        transferNonce = lastSettledLiquidityTransferNonce + 1;
        activeLiquidityTransferNonce = transferNonce;
        requestedLiquidityTransferAssets = requestedAssets;
        recognizedLiquidityTransferAssets = 0;
        pricingLocked = true;
        transferInFlight = true;
        emit ManagedLiquidityReturnStarted(transferNonce, requestedAssets, msg.sender);
    }

    /// @notice Reclassifies an actually received, previously remote asset as idle without changing
    /// NAV. It cannot recognize more than both the cached remote bucket and raw unaccounted USDC.
    function recognizeManagedLiquidity(uint256 assets) external onlyLiquidityManager nonReentrant {
        if (!pricingLocked || !transferInFlight || activeLiquidityTransferNonce == 0) {
            revert NoTransferInFlight();
        }
        if (assets == 0) revert AmountBelowMinimum(0, 1);
        uint256 remaining = requestedLiquidityTransferAssets - recognizedLiquidityTransferAssets;
        if (assets > remaining) revert ExceededMaximum(assets, remaining);
        if (assets > remoteManagedAssets) {
            revert InsufficientRemoteAssets(assets, remoteManagedAssets);
        }

        uint256 balance = IERC20(asset).balanceOf(address(this));
        uint256 accounted = accountedIdleAssets + withdrawalClaimLiability + rewardLiability;
        uint256 available = balance > accounted ? balance - accounted : 0;
        if (assets > available) revert InsufficientBacking(assets, available);

        remoteManagedAssets -= assets;
        accountedIdleAssets += assets;
        recognizedLiquidityTransferAssets += assets;
        emit ManagedLiquidityRecognized(assets, accountedIdleAssets, remoteManagedAssets);
    }

    function fundRewardLiability(uint256 assets) external nonReentrant {
        if (assets == 0) revert AmountBelowMinimum(0, 1);
        _pullExact(msg.sender, assets);
        rewardLiability += assets;
        emit RewardLiabilityFunded(msg.sender, assets);
    }

    function payRewardLiability(address receiver, uint256 assets)
        external
        onlyRewardManager
        nonReentrant
    {
        if (receiver == address(0) || receiver == address(this)) {
            revert ZeroAddress();
        }
        if (assets == 0) revert AmountBelowMinimum(0, 1);
        if (assets > rewardLiability) revert ExceededMaximum(assets, rewardLiability);
        _requireProtectedBacking();

        rewardLiability -= assets;
        _pushExact(receiver, assets);
        emit RewardLiabilityPaid(receiver, assets);
    }

    // -------------------------------------------------------------------------
    // Administration
    // -------------------------------------------------------------------------

    function setMode(Mode newMode) external onlyOwner {
        _setMode(newMode);
    }

    /// @notice Guardian transitions are one-way toward greater restriction.
    function tightenMode(Mode newMode) external onlyGuardian {
        if (uint8(newMode) <= uint8(mode)) revert InvalidModeTransition();
        _setMode(newMode);
    }

    function setLimits(Limits calldata newLimits) external onlyOwner {
        _validateLimits(newLimits);
        limits = newLimits;
        emit LimitsChanged(newLimits);
    }

    function setGuardian(address newGuardian) external onlyOwner {
        if (newGuardian == address(0)) revert ZeroAddress();
        address previous = guardian;
        guardian = newGuardian;
        emit GuardianChanged(previous, newGuardian);
    }

    function setLiquidityManager(address newManager) external onlyOwner {
        if (newManager == address(0)) revert ZeroAddress();
        address previous = liquidityManager;
        liquidityManager = newManager;
        emit LiquidityManagerChanged(previous, newManager);
    }

    function setRewardManager(address newManager) external onlyOwner {
        if (newManager == address(0)) revert ZeroAddress();
        address previous = rewardManager;
        rewardManager = newManager;
        emit RewardManagerChanged(previous, newManager);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert Unauthorized();
        address previous = owner;
        owner = msg.sender;
        pendingOwner = address(0);
        emit OwnershipTransferred(previous, msg.sender);
    }

    // -------------------------------------------------------------------------
    // Internal lifecycle
    // -------------------------------------------------------------------------

    function _deposit(uint256 assets, address receiver, uint256 minShares, uint256 deadline)
        internal
        returns (uint256 shares)
    {
        _requireDepositMode();
        _requireFreshPricing();
        _checkDeadline(deadline);
        if (receiver == address(0) || receiver == address(this)) revert ZeroAddress();
        if (assets < limits.minDepositAssets) {
            revert AmountBelowMinimum(assets, limits.minDepositAssets);
        }
        uint256 maximum = maxDeposit(receiver);
        if (assets > maximum) revert ExceededMaximum(assets, maximum);

        shares = previewDeposit(assets);
        if (shares == 0) revert AmountBelowMinimum(0, 1);
        if (shares < minShares) revert SlippageExceeded(shares, minShares);

        _pullExact(msg.sender, assets);
        accountedIdleAssets += assets;
        _mint(receiver, shares);

        emit Deposit(msg.sender, receiver, assets, shares);
    }

    function _mintVault(uint256 shares, address receiver, uint256 maxAssets, uint256 deadline)
        internal
        returns (uint256 assets)
    {
        _requireDepositMode();
        _requireFreshPricing();
        _checkDeadline(deadline);
        if (receiver == address(0) || receiver == address(this)) revert ZeroAddress();
        if (shares == 0) revert AmountBelowMinimum(0, 1);

        assets = previewMint(shares);
        if (assets < limits.minDepositAssets) {
            revert AmountBelowMinimum(assets, limits.minDepositAssets);
        }
        if (shares > maxMint(receiver)) revert ExceededMaximum(shares, maxMint(receiver));
        if (assets > maxAssets) revert SlippageExceeded(assets, maxAssets);

        _pullExact(msg.sender, assets);
        accountedIdleAssets += assets;
        _mint(receiver, shares);

        emit Deposit(msg.sender, receiver, assets, shares);
    }

    function _withdraw(
        uint256 assets,
        address receiver,
        address shareOwner,
        uint256 maxShares,
        uint256 deadline
    ) internal returns (uint256 shares) {
        _requireWithdrawMode();
        _requireFreshPricing();
        _checkDeadline(deadline);
        if (receiver == address(0) || receiver == address(this) || shareOwner == address(0)) {
            revert ZeroAddress();
        }
        if (assets < limits.minWithdrawAssets) {
            revert AmountBelowMinimum(assets, limits.minWithdrawAssets);
        }
        uint256 maximum = maxWithdraw(shareOwner);
        if (assets > maximum) revert ExceededMaximum(assets, maximum);

        shares = previewWithdraw(assets);
        if (shares > maxShares) revert SlippageExceeded(shares, maxShares);
        uint256 physicalLiquidity = freeIdleAssets();
        if (assets > physicalLiquidity) revert InsufficientBacking(assets, physicalLiquidity);

        _spendAllowance(shareOwner, msg.sender, shares);
        _consumeInstantWithdrawCapacity(assets);
        _burn(shareOwner, shares);
        accountedIdleAssets -= assets;
        _pushExact(receiver, assets);

        emit Withdraw(msg.sender, receiver, shareOwner, assets, shares);
    }

    function _redeem(
        uint256 shares,
        address receiver,
        address shareOwner,
        uint256 minAssets,
        uint256 deadline
    ) internal returns (uint256 assets) {
        _requireWithdrawMode();
        _requireFreshPricing();
        _checkDeadline(deadline);
        if (receiver == address(0) || receiver == address(this) || shareOwner == address(0)) {
            revert ZeroAddress();
        }
        if (shares == 0) revert AmountBelowMinimum(0, 1);
        uint256 maximum = maxRedeem(shareOwner);
        if (shares > maximum) revert ExceededMaximum(shares, maximum);

        assets = previewRedeem(shares);
        if (assets < limits.minWithdrawAssets) {
            revert AmountBelowMinimum(assets, limits.minWithdrawAssets);
        }
        if (assets < minAssets) revert SlippageExceeded(assets, minAssets);
        uint256 physicalLiquidity = freeIdleAssets();
        if (assets > physicalLiquidity) revert InsufficientBacking(assets, physicalLiquidity);

        _spendAllowance(shareOwner, msg.sender, shares);
        _consumeInstantWithdrawCapacity(assets);
        _burn(shareOwner, shares);
        accountedIdleAssets -= assets;
        _pushExact(receiver, assets);

        emit Withdraw(msg.sender, receiver, shareOwner, assets, shares);
    }

    function _settleRequest(uint256 requestId, WithdrawalRequest storage request, uint256 assets)
        internal
    {
        uint256 shares = request.remainingShares;
        _removePendingRequest(requestId);
        request.remainingShares = 0;
        request.remainingMinAssets = 0;
        request.claimableAssets += assets;
        request.status = RequestStatus.Claimable;
        totalPendingRequestShares -= shares;

        _burn(address(this), shares);
        accountedIdleAssets -= assets;
        withdrawalClaimLiability += assets;

        emit WithdrawalSettled(
            requestId, request.owner, request.receiver, request.shares, request.claimableAssets
        );
    }

    function _partiallySettleRequest(
        uint256 requestId,
        WithdrawalRequest storage request,
        uint256 shares,
        uint256 assets,
        uint256 minimumAssets
    ) internal {
        request.remainingShares -= shares;
        request.remainingMinAssets -= minimumAssets;
        request.claimableAssets += assets;
        request.status = RequestStatus.PartiallySettled;
        totalPendingRequestShares -= shares;

        _burn(address(this), shares);
        accountedIdleAssets -= assets;
        withdrawalClaimLiability += assets;

        emit WithdrawalPartiallySettled(
            requestId,
            request.owner,
            request.receiver,
            shares,
            assets,
            request.remainingShares,
            request.remainingMinAssets
        );
    }

    function _cancelRequest(
        uint256 requestId,
        WithdrawalRequest storage request,
        CancelReason reason
    ) internal {
        uint256 shares = request.remainingShares;
        _removePendingRequest(requestId);
        request.remainingShares = 0;
        request.remainingMinAssets = 0;
        request.status =
            request.claimableAssets == 0 ? RequestStatus.Cancelled : RequestStatus.Claimable;
        totalPendingRequestShares -= shares;
        _transfer(address(this), request.owner, shares);
        emit WithdrawalCancelled(requestId, request.owner, shares, reason);
    }

    function _pendingRequest(uint256 requestId)
        internal
        view
        returns (WithdrawalRequest storage request)
    {
        request = withdrawalRequests[requestId];
        if (request.status == RequestStatus.None) revert InvalidRequest(requestId);
        if (
            request.status != RequestStatus.Pending
                && request.status != RequestStatus.PartiallySettled
        ) {
            revert InvalidRequestStatus(requestId, request.status);
        }
    }

    function _enqueuePendingRequest(uint256 requestId) internal {
        uint256 tail = lastPendingRequest;
        if (tail == 0) {
            nextRequestToSettle = requestId;
        } else {
            nextPendingRequest[tail] = requestId;
            previousPendingRequest[requestId] = tail;
        }
        lastPendingRequest = requestId;
        unchecked {
            ++totalPendingRequestCount;
        }
    }

    function _removePendingRequest(uint256 requestId) internal {
        uint256 previous = previousPendingRequest[requestId];
        uint256 next = nextPendingRequest[requestId];
        if (previous == 0) {
            nextRequestToSettle = next;
        } else {
            nextPendingRequest[previous] = next;
        }
        if (next == 0) {
            lastPendingRequest = previous;
        } else {
            previousPendingRequest[next] = previous;
        }
        delete previousPendingRequest[requestId];
        delete nextPendingRequest[requestId];
        unchecked {
            --totalPendingRequestCount;
        }
    }

    function _rotatePendingHeadToTail() internal {
        uint256 head = nextRequestToSettle;
        uint256 tail = lastPendingRequest;
        if (head == tail) return;

        uint256 newHead = nextPendingRequest[head];
        previousPendingRequest[newHead] = 0;
        nextRequestToSettle = newHead;

        nextPendingRequest[tail] = head;
        previousPendingRequest[head] = tail;
        delete nextPendingRequest[head];
        lastPendingRequest = head;
    }

    // -------------------------------------------------------------------------
    // Internal accounting, token, and access helpers
    // -------------------------------------------------------------------------

    function _convertToShares(uint256 assets, Math512.Rounding rounding)
        internal
        view
        returns (uint256)
    {
        return assets.mulDiv(totalSupply + VIRTUAL_SHARES, totalAssets() + VIRTUAL_ASSETS, rounding);
    }

    function _convertToAssets(uint256 shares, Math512.Rounding rounding)
        internal
        view
        returns (uint256)
    {
        return _convertToAssetsAt(shares, totalAssets(), totalSupply, rounding);
    }

    function _convertToAssetsAt(
        uint256 shares,
        uint256 assets,
        uint256 supply,
        Math512.Rounding rounding
    ) internal pure returns (uint256) {
        return shares.mulDiv(assets + VIRTUAL_ASSETS, supply + VIRTUAL_SHARES, rounding);
    }

    function _maxAssetsForDepositShares(uint256 shares) internal view returns (uint256) {
        uint256 firstRejected = Math512.saturatingMulDiv(
            shares + 1,
            totalAssets() + VIRTUAL_ASSETS,
            totalSupply + VIRTUAL_SHARES,
            Math512.Rounding.Ceil
        );
        // depositCapAssets is always below uint256.max, so this saturated upper bound is safe.
        return firstRejected == type(uint256).max ? firstRejected : firstRejected - 1;
    }

    function _quotePartialSettlement(
        WithdrawalRequest storage request,
        uint256 capacity,
        uint256 snapshotAssets,
        uint256 snapshotSupply
    ) internal view returns (PartialSettlementResult result, SettlementTranche memory tranche) {
        uint256 remainingShares = request.remainingShares;
        tranche.shares = _maxRedeemSharesAt(capacity, snapshotAssets, snapshotSupply);
        if (tranche.shares > remainingShares) tranche.shares = remainingShares;
        tranche.assets = _convertToAssetsAt(
            tranche.shares, snapshotAssets, snapshotSupply, Math512.Rounding.Floor
        );
        // No request can form a protocol-minimum tranche at this price and capacity.
        if (tranche.shares == 0 || tranche.assets < limits.minWithdrawAssets) {
            return (PartialSettlementResult.Blocked, tranche);
        }

        uint256 remainingMinimum = request.remainingMinAssets;
        if (remainingMinimum != 0) {
            uint256 minBoundShares = Math512.saturatingMulDiv(
                capacity, remainingShares, remainingMinimum, Math512.Rounding.Floor
            );
            if (tranche.shares > minBoundShares) tranche.shares = minBoundShares;
        }

        if (!_settlementTrancheMeetsBounds(request, tranche, snapshotAssets, snapshotSupply)) {
            if (remainingMinimum == 0) return (PartialSettlementResult.Rotate, tranche);
            // Tight minimum rates can require an exactly proportional share split. Aligning to
            // R / gcd(R, M) makes both the tranche and remainder minimum budgets integral.
            uint256 alignment =
                remainingShares / _greatestCommonDivisor(remainingShares, remainingMinimum);
            tranche.shares = tranche.shares / alignment * alignment;
            if (!_settlementTrancheMeetsBounds(request, tranche, snapshotAssets, snapshotSupply)) {
                return (PartialSettlementResult.Rotate, tranche);
            }
        }
        return (PartialSettlementResult.Settled, tranche);
    }

    function _settlementTrancheMeetsBounds(
        WithdrawalRequest storage request,
        SettlementTranche memory tranche,
        uint256 snapshotAssets,
        uint256 snapshotSupply
    ) internal view returns (bool) {
        if (tranche.shares == 0) return false;
        tranche.assets = _convertToAssetsAt(
            tranche.shares, snapshotAssets, snapshotSupply, Math512.Rounding.Floor
        );
        tranche.minimumAssets = _proportionalRequestMinimum(request, tranche.shares);
        uint256 residualQuote = _convertToAssetsAt(
            request.remainingShares - tranche.shares,
            snapshotAssets,
            snapshotSupply,
            Math512.Rounding.Floor
        );
        return tranche.assets >= limits.minWithdrawAssets && tranche.assets >= tranche.minimumAssets
            && residualQuote >= request.remainingMinAssets - tranche.minimumAssets;
    }

    function _greatestCommonDivisor(uint256 a, uint256 b) internal pure returns (uint256) {
        while (b != 0) {
            (a, b) = (b, a % b);
        }
        return a;
    }

    function _quoteRemainingRequest(
        WithdrawalRequest storage request,
        uint256 snapshotAssets,
        uint256 snapshotSupply
    ) internal view returns (uint256 assets, bool meetsBounds) {
        uint256 remainingShares = request.remainingShares;
        assets = _convertToAssetsAt(
            remainingShares, snapshotAssets, snapshotSupply, Math512.Rounding.Floor
        );
        uint256 proportionalMinimum = _proportionalRequestMinimum(request, remainingShares);
        meetsBounds = assets != 0 && assets >= proportionalMinimum
            && request.claimableAssets + assets >= limits.minWithdrawAssets;
    }

    function _maxRedeemSharesAt(uint256 assets, uint256 snapshotAssets, uint256 snapshotSupply)
        internal
        pure
        returns (uint256)
    {
        uint256 firstRejected = Math512.saturatingMulDiv(
            assets + 1,
            snapshotSupply + VIRTUAL_SHARES,
            snapshotAssets + VIRTUAL_ASSETS,
            Math512.Rounding.Ceil
        );
        return firstRejected == 0 ? 0 : firstRejected - 1;
    }

    function _proportionalRequestMinimum(WithdrawalRequest storage request, uint256 shares)
        internal
        view
        returns (uint256)
    {
        return shares.mulDiv(
            request.remainingMinAssets, request.remainingShares, Math512.Rounding.Ceil
        );
    }

    function _refreshAccounting() internal {
        ICakeAccountingProvider.Accounting memory report = accountingProvider.latestAccounting();
        bytes32 digest = keccak256(abi.encode(report));

        if (lastObservedAt != 0) {
            if (report.sequence < lastAccountingSequence) {
                revert AccountingSequenceNotIncreasing(lastAccountingSequence, report.sequence);
            }
            if (report.sequence == lastAccountingSequence) {
                if (digest != lastAccountingDigest) revert InvalidAccountingReport();
                return;
            }
        }
        if (report.observedAt == 0 || report.observedAt > block.timestamp) {
            revert InvalidAccountingReport();
        }
        if (report.coreBlock < lastObservedCoreBlock) {
            revert CoreBlockWentBackwards(lastObservedCoreBlock, report.coreBlock);
        }
        if (report.observedAt < lastObservedAt) revert InvalidAccountingReport();

        bool accepted = report.complete && !report.transferInFlight;
        uint64 activeNonce = activeLiquidityTransferNonce;
        if (activeNonce != 0) {
            if (report.transferNonce != activeNonce) {
                revert TransferNonceMismatch(activeNonce, report.transferNonce);
            }
            if (accepted) {
                if (report.receivedTransferAssets != recognizedLiquidityTransferAssets) {
                    revert InvalidAccountingReport();
                }
                uint256 requestedAssets = requestedLiquidityTransferAssets;
                uint256 receivedAssets = recognizedLiquidityTransferAssets;
                lastSettledLiquidityTransferNonce = activeNonce;
                activeLiquidityTransferNonce = 0;
                requestedLiquidityTransferAssets = 0;
                recognizedLiquidityTransferAssets = 0;
                emit ManagedLiquidityReturnCompleted(activeNonce, requestedAssets, receivedAssets);
            } else if (!report.transferInFlight) {
                revert InvalidAccountingReport();
            }
        } else {
            if (report.transferNonce != lastSettledLiquidityTransferNonce) {
                revert TransferNonceMismatch(
                    lastSettledLiquidityTransferNonce, report.transferNonce
                );
            }
            if (report.transferInFlight || report.receivedTransferAssets != 0) {
                revert InvalidAccountingReport();
            }
        }

        lastAccountingSequence = report.sequence;
        lastObservedCoreBlock = report.coreBlock;
        lastObservedAt = report.observedAt;
        lastAccountingDigest = digest;
        transferInFlight = report.transferInFlight;

        if (accepted) {
            if (report.settledRemoteAssets >= type(uint256).max - accountedIdleAssets) {
                revert InvalidAccountingReport();
            }
            remoteManagedAssets = report.settledRemoteAssets;
            lastCompleteCoreBlock = report.coreBlock;
            lastCompleteReportAt = report.observedAt;
            pricingLocked = false;
        } else {
            pricingLocked = true;
        }

        emit AccountingCheckpoint(
            report.sequence,
            report.coreBlock,
            report.observedAt,
            report.settledRemoteAssets,
            report.complete,
            report.transferInFlight,
            accepted
        );
    }

    function _pricingAvailable() internal view returns (bool) {
        if (pricingLocked || lastCompleteReportAt == 0) return false;
        if (block.timestamp > uint256(lastCompleteReportAt) + limits.maxReportAge) return false;
        return _latestAccountingMatchesCache();
    }

    function _latestAccountingMatchesCache() internal view returns (bool) {
        try accountingProvider.latestAccounting() returns (
            ICakeAccountingProvider.Accounting memory report
        ) {
            return report.sequence == lastAccountingSequence
                && keccak256(abi.encode(report)) == lastAccountingDigest;
        } catch {
            return false;
        }
    }

    function _requireFreshPricing() internal view {
        if (pricingLocked || lastCompleteReportAt == 0) revert PricingUnavailable();
        if (block.timestamp > uint256(lastCompleteReportAt) + limits.maxReportAge) {
            revert StaleAccounting(lastCompleteReportAt, limits.maxReportAge);
        }
        if (!_latestAccountingMatchesCache()) revert PricingUnavailable();
    }

    function _requireDepositMode() internal view {
        if (mode != Mode.Active) revert InvalidModeTransition();
    }

    function _requireWithdrawMode() internal view {
        if (mode == Mode.Paused) revert InvalidModeTransition();
    }

    function _checkDeadline(uint256 deadline) internal view {
        if (block.timestamp > deadline) revert DeadlineExpired(deadline);
    }

    function _consumeInstantWithdrawCapacity(uint256 assets) internal {
        uint256 currentEpoch = block.timestamp / limits.withdrawEpochDuration;
        if (currentEpoch != withdrawalEpoch) {
            withdrawalEpoch = currentEpoch;
            withdrawnInEpoch = assets;
        } else {
            withdrawnInEpoch += assets;
        }
    }

    function _pullExact(address from, uint256 assets) internal {
        uint256 beforeBalance = IERC20(asset).balanceOf(address(this));
        _callAsset(abi.encodeCall(IERC20.transferFrom, (from, address(this), assets)));
        uint256 afterBalance = IERC20(asset).balanceOf(address(this));
        uint256 received = afterBalance >= beforeBalance ? afterBalance - beforeBalance : 0;
        if (received != assets) revert UnsupportedTransferBehavior(assets, received);
    }

    function _pushExact(address receiver, uint256 assets) internal {
        uint256 beforeBalance = IERC20(asset).balanceOf(address(this));
        uint256 receiverBefore = IERC20(asset).balanceOf(receiver);
        _callAsset(abi.encodeCall(IERC20.transfer, (receiver, assets)));
        uint256 afterBalance = IERC20(asset).balanceOf(address(this));
        uint256 receiverAfter = IERC20(asset).balanceOf(receiver);
        uint256 spent = beforeBalance >= afterBalance ? beforeBalance - afterBalance : 0;
        uint256 received = receiverAfter >= receiverBefore ? receiverAfter - receiverBefore : 0;
        if (spent != assets || received != assets) {
            revert UnsupportedTransferBehavior(assets, received);
        }
    }

    function _callAsset(bytes memory data) internal {
        (bool success, bytes memory returnData) = asset.call(data);
        if (!success) revert AssetTransferFailed();
        if (returnData.length != 0) {
            if (returnData.length < 32 || !abi.decode(returnData, (bool))) {
                revert AssetTransferFailed();
            }
        }
    }

    function _requireProtectedBacking() internal view {
        uint256 required = withdrawalClaimLiability + rewardLiability;
        uint256 available = IERC20(asset).balanceOf(address(this));
        if (available < required) revert InsufficientBacking(required, available);
    }

    function _transfer(address from, address to, uint256 value) internal {
        if (from == address(0) || to == address(0)) revert ZeroAddress();
        uint256 fromBalance = balanceOf[from];
        if (fromBalance < value) revert InsufficientBalance(fromBalance, value);
        unchecked {
            balanceOf[from] = fromBalance - value;
            balanceOf[to] += value;
        }
        emit Transfer(from, to, value);
    }

    function _mint(address to, uint256 value) internal {
        if (to == address(0)) revert ZeroAddress();
        uint256 maximum = type(uint256).max - VIRTUAL_SHARES - totalSupply;
        if (value > maximum) revert ExceededMaximum(value, maximum);
        totalSupply += value;
        unchecked {
            balanceOf[to] += value;
        }
        emit Transfer(address(0), to, value);
    }

    function _burn(address from, uint256 value) internal {
        uint256 fromBalance = balanceOf[from];
        if (fromBalance < value) revert InsufficientBalance(fromBalance, value);
        unchecked {
            balanceOf[from] = fromBalance - value;
            totalSupply -= value;
        }
        emit Transfer(from, address(0), value);
    }

    function _spendAllowance(address shareOwner, address spender, uint256 value) internal {
        if (spender == shareOwner) return;
        uint256 current = allowance[shareOwner][spender];
        if (current != type(uint256).max) {
            if (current < value) revert InsufficientAllowance(current, value);
            unchecked {
                allowance[shareOwner][spender] = current - value;
            }
            emit Approval(shareOwner, spender, allowance[shareOwner][spender]);
        }
    }

    function _setMode(Mode newMode) internal {
        Mode previous = mode;
        mode = newMode;
        emit ModeChanged(previous, newMode, msg.sender);
    }

    function _validateAsset(address asset_) internal view {
        if (asset_ == address(0) || asset_.code.length == 0) revert InvalidAsset(asset_);
        if (block.chainid == HYPEREVM_MAINNET_CHAIN_ID && asset_ != HYPEREVM_MAINNET_USDC) {
            revert InvalidAsset(asset_);
        }
        if (block.chainid == HYPEREVM_TESTNET_CHAIN_ID && asset_ != HYPEREVM_TESTNET_USDC) {
            revert InvalidAsset(asset_);
        }

        (bool success, bytes memory data) =
            asset_.staticcall(abi.encodeCall(IERC20Metadata.decimals, ()));
        if (!success || data.length < 32 || abi.decode(data, (uint8)) != 6) {
            revert InvalidAsset(asset_);
        }
    }

    function _validateLimits(Limits memory candidate) internal pure {
        if (
            candidate.depositCapAssets == 0 || candidate.depositCapAssets == type(uint256).max
                || candidate.minDepositAssets == 0 || candidate.minWithdrawAssets == 0
                || candidate.minRequestShares == 0
                || candidate.depositCapAssets < candidate.minDepositAssets
                || candidate.instantWithdrawCapAssets < candidate.minWithdrawAssets
                || candidate.maxPendingRequestShares < candidate.minRequestShares
                || candidate.maxReportAge == 0 || candidate.maxRequestAge == 0
                || candidate.withdrawEpochDuration == 0
        ) revert InvalidLimits();
    }
}
