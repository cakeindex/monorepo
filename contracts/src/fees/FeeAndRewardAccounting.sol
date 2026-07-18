// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @dev Full-precision multiplication and division. The implementation is the
/// same Newton-Raphson construction used by established Solidity math libraries,
/// kept local so this module does not impose a dependency on the future vault.
library CakeFullMath {
    error DivisionByZero();
    error MulDivOverflow();

    function mulDiv(uint256 x, uint256 y, uint256 denominator) internal pure returns (uint256 result) {
        if (denominator == 0) revert DivisionByZero();

        unchecked {
            uint256 productLow;
            uint256 productHigh;
            assembly ("memory-safe") {
                let mm := mulmod(x, y, not(0))
                productLow := mul(x, y)
                productHigh := sub(sub(mm, productLow), lt(mm, productLow))
            }

            if (productHigh == 0) return productLow / denominator;
            if (denominator <= productHigh) revert MulDivOverflow();

            uint256 remainder;
            assembly ("memory-safe") {
                remainder := mulmod(x, y, denominator)
                productHigh := sub(productHigh, gt(remainder, productLow))
                productLow := sub(productLow, remainder)
            }

            uint256 powerOfTwo = denominator & (0 - denominator);
            assembly ("memory-safe") {
                denominator := div(denominator, powerOfTwo)
                productLow := div(productLow, powerOfTwo)
                powerOfTwo := add(div(sub(0, powerOfTwo), powerOfTwo), 1)
            }

            productLow |= productHigh * powerOfTwo;

            uint256 inverse = (3 * denominator) ^ 2;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;

            result = productLow * inverse;
        }
    }
}

/// @title FeeAndRewardAccounting
/// @notice Fee dilution and non-dilutive reward accounting for the CAKE vault.
/// @dev This contract is deliberately an abstract integration module: the ERC4626
/// vault, canonical rebalance interval/base, and governance authorization are owned
/// by issues #2, #6, and #7.
///
/// MANAGEMENT FEE MODEL
/// ====================
/// No portfolio asset is removed to pay management fees. At every vault accounting
/// checkpoint, for pre-accrual supply S, backing AUM A, elapsed seconds t, and rate r
/// in basis points, the module mints
///
///     M = floor(S * (r * t) / (10_000 * 365 days - r * t)).
///
/// Before rounding, M is worth exactly A * r * t / (10_000 * 365 days) after
/// dilution. Thus 3 bps is an AUM fee represented by newly minted shares, while
/// portfolio assets remain invested. `_feeBackingAssets()` MUST exclude all reward
/// reserves. Checkpoints make the model piecewise-linear in time and AUM; the vault
/// MUST checkpoint immediately before each deposit, mint, withdrawal, redemption,
/// rebalance, or other backing/supply mutation. Fractional shares use 1e36 precision
/// and remain assigned to the recipient and supply epoch that earned them.
///
/// HOLDER REWARD MODEL
/// ===================
/// Rewards are newly funded tokens and never dilution. Each account receives changes
/// in `rewardPerShare` using its balance before a mint, burn, or transfer. Global and
/// per-account division remainders are retained at 1e36 precision. A global remainder
/// is valid only while share ownership is unchanged; a mutation retires it to a
/// segregated rounding-dust reserve so a late owner can never inherit old rewards.
/// Account remainders remain with the account after a complete exit.
/// Reward funding requires supply <= 1e36 share-wei, bounding one global remainder
/// below one smallest reward-token unit.
///
/// If `rewardToken` is also the ERC4626 asset, the integrating vault MUST define
/// totalAssets as gross managed assets minus `reservedRewardAssets()`. It must also
/// prevent any backing outflow from reducing the raw reward-token balance below that
/// reserve.
abstract contract FeeAndRewardAccounting {
    using CakeFullMath for uint256;

    uint256 public constant BPS_DENOMINATOR = 10_000;
    uint256 public constant MANAGEMENT_FEE_DENOMINATOR = BPS_DENOMINATOR * 365 days;
    uint256 public constant REWARD_SCALE = 1e36;

    uint16 public constant MAX_MANAGEMENT_FEE_BPS = 3;
    uint16 public constant MAX_REBALANCE_FEE_BPS = 10;
    uint48 public constant MIN_FEE_CONFIG_DELAY = 2 days;

    error InvalidRewardToken();
    error InvalidFeeRecipient();
    error InvalidFeeConfigDelay(uint48 supplied, uint48 minimum);
    error FeeRateExceedsCap(uint16 managementFeeBps, uint16 rebalanceFeeBps);
    error FeeConfigAlreadyPending(uint64 nonce);
    error NoPendingFeeConfig();
    error FeeConfigDelayNotElapsed(uint48 executeAfter);
    error TimestampOverflow();
    error ManagementAccrualTooLong(uint256 elapsed);
    error RebalanceFeeAlreadyCharged(bytes32 intervalId);
    error FeeExceedsBacking(uint256 feeAssets, uint256 backingAssets);
    error RewardsRequireShareSupply();
    error RewardShareSupplyTooLarge(uint256 supply, uint256 maximum);
    error RewardTransferMismatch(uint256 requested, uint256 received);
    error RewardTokenCallFailed();
    error RewardReserveInsolvent(uint256 balance, uint256 reserved);
    error RewardAccountingInvariant();
    error RewardIndexOverflow();
    error InvalidRewardRemainder(uint256 remainder, uint256 supply);
    error ReentrantCall();
    error ShareMutationDuringRewardCall();

    struct FeeConfig {
        address managementFeeRecipient;
        address rebalanceFeeRecipient;
        uint16 managementFeeBps;
        uint16 rebalanceFeeBps;
    }

    struct PendingFeeConfig {
        address managementFeeRecipient;
        address rebalanceFeeRecipient;
        uint16 managementFeeBps;
        uint16 rebalanceFeeBps;
        uint48 executeAfter;
        uint64 nonce;
    }

    event ManagementFeeAccrued(
        address indexed recipient,
        uint256 indexed fromTimestamp,
        uint256 indexed toTimestamp,
        uint16 rateBps,
        uint256 backingAssets,
        uint256 assetEquivalent,
        uint256 sharesMinted
    );
    event RebalanceFeeCharged(
        bytes32 indexed intervalId,
        address indexed recipient,
        uint256 approvedFeeBaseAssets,
        uint16 rateBps,
        uint256 feeAssets,
        uint256 sharesMinted
    );
    event RewardsAccrued(
        address indexed funder, uint256 amount, uint256 rewardPerShareIncrease, uint256 rewardPerShare
    );
    event AccountRewardAccrued(address indexed account, uint256 amount, uint256 scaledRemainder);
    event RewardClaimed(address indexed account, uint256 amount);
    event RewardRemainderRetired(
        uint256 activeScaledRemainder, uint256 wholeTokensMovedToDust, uint256 orphanedScaledRemainder
    );
    event FeeConfigScheduled(
        uint64 indexed nonce,
        address managementFeeRecipient,
        address rebalanceFeeRecipient,
        uint16 managementFeeBps,
        uint16 rebalanceFeeBps,
        uint48 executeAfter
    );
    event FeeConfigCancelled(uint64 indexed nonce);
    event FeeConfigActivated(
        uint64 indexed nonce,
        address oldManagementFeeRecipient,
        address newManagementFeeRecipient,
        address oldRebalanceFeeRecipient,
        address newRebalanceFeeRecipient,
        uint16 oldManagementFeeBps,
        uint16 newManagementFeeBps,
        uint16 oldRebalanceFeeBps,
        uint16 newRebalanceFeeBps
    );

    address public immutable rewardToken;
    uint48 public immutable feeConfigDelay;

    uint48 public lastManagementFeeTimestamp;
    uint64 public feeConfigNonce;
    uint64 public supplyEpoch;

    uint256 public rewardPerShare;
    uint256 public activeRewardRemainder;
    uint256 public orphanedRewardRemainder;
    uint256 public claimantRewardLiability;
    uint256 public roundingDustReserve;
    uint256 public totalRewardsReceived;
    uint256 public totalRewardsClaimed;

    PendingFeeConfig public pendingFeeConfig;
    FeeConfig internal _activeFeeConfig;

    mapping(bytes32 intervalId => bool charged) public rebalanceFeeCharged;
    mapping(address account => uint256 checkpoint) public accountRewardPerShare;
    mapping(address account => uint256 amount) public accruedRewards;
    mapping(address account => uint256 scaledRemainder) public accountRewardRemainder;

    mapping(address recipient => uint256 scaledShares) public managementFeeShareRemainder;
    mapping(address recipient => uint64 epoch) public managementFeeRemainderEpoch;
    mapping(address recipient => uint256 assetNumerator) public rebalanceFeeAssetRemainder;
    mapping(address recipient => uint256 scaledShares) public rebalanceFeeShareRemainder;
    mapping(address recipient => uint64 epoch) public rebalanceFeeRemainderEpoch;

    uint256 private _rewardCallStatus;

    constructor(
        address rewardToken_,
        address managementFeeRecipient_,
        address rebalanceFeeRecipient_,
        uint48 feeConfigDelay_
    ) {
        if (rewardToken_ == address(0) || rewardToken_.code.length == 0) {
            revert InvalidRewardToken();
        }
        if (managementFeeRecipient_ == address(0) || rebalanceFeeRecipient_ == address(0)) {
            revert InvalidFeeRecipient();
        }
        if (feeConfigDelay_ < MIN_FEE_CONFIG_DELAY) {
            revert InvalidFeeConfigDelay(feeConfigDelay_, MIN_FEE_CONFIG_DELAY);
        }

        rewardToken = rewardToken_;
        feeConfigDelay = feeConfigDelay_;
        lastManagementFeeTimestamp = _timestamp();
        _rewardCallStatus = 1;

        _activeFeeConfig = FeeConfig({
            managementFeeRecipient: managementFeeRecipient_,
            rebalanceFeeRecipient: rebalanceFeeRecipient_,
            managementFeeBps: MAX_MANAGEMENT_FEE_BPS,
            rebalanceFeeBps: MAX_REBALANCE_FEE_BPS
        });
    }

    modifier nonReentrantRewardCall() {
        _enterRewardCall();
        _;
        _exitRewardCall();
    }

    function _enterRewardCall() private {
        if (_rewardCallStatus != 1) revert ReentrantCall();
        _rewardCallStatus = 2;
    }

    function _exitRewardCall() private {
        _rewardCallStatus = 1;
    }

    /// @notice Returns the currently active, governance-capped fee configuration.
    function feeConfig() external view returns (FeeConfig memory) {
        return _activeFeeConfig;
    }

    /// @notice Total reward tokens unavailable to the ERC4626 backing pool.
    function reservedRewardAssets() public view returns (uint256) {
        return claimantRewardLiability + roundingDustReserve;
    }

    /// @notice Whole reward tokens currently claimable after a view-only checkpoint.
    function claimableReward(address account) public view returns (uint256) {
        uint256 delta = rewardPerShare - accountRewardPerShare[account];
        uint256 balance = _feeShareBalance(account);
        (uint256 newlyAccrued, uint256 nextRemainder) =
            _scaledAccountAccrual(balance, delta, accountRewardRemainder[account]);

        if (balance != 0 && balance == _feeTotalSupply()) {
            uint256 globalRemainder = activeRewardRemainder;
            newlyAccrued += globalRemainder / REWARD_SCALE;
            if (nextRemainder + (globalRemainder % REWARD_SCALE) >= REWARD_SCALE) {
                ++newlyAccrued;
            }
        }
        return accruedRewards[account] + newlyAccrued;
    }

    /// @notice Preview management dilution through the current block timestamp.
    /// @dev The integrating vault should use an equivalent preview when ERC4626
    /// preview methods must reflect pending dilution.
    function pendingManagementFee()
        external
        view
        returns (uint256 sharesToMint, uint256 assetEquivalent, uint256 elapsed)
    {
        uint48 currentTimestamp = _timestamp();
        uint48 previousTimestamp = lastManagementFeeTimestamp;
        if (currentTimestamp <= previousTimestamp) return (0, 0, 0);

        elapsed = currentTimestamp - previousTimestamp;
        uint256 supply = _feeTotalSupply();
        uint256 backingAssets = _feeBackingAssets();
        uint16 rate = _activeFeeConfig.managementFeeBps;
        if (supply == 0 || backingAssets == 0 || rate == 0) return (0, 0, elapsed);

        sharesToMint = _previewManagementShares(supply, rate, elapsed, _activeFeeConfig.managementFeeRecipient);
        if (sharesToMint != 0) {
            assetEquivalent = backingAssets.mulDiv(sharesToMint, supply + sharesToMint);
        }
    }

    /// @notice Fund a non-dilutive holder reward.
    /// @dev The token must be standard, non-rebasing, and transfer the exact amount.
    /// Fee-on-transfer behavior is rejected so liabilities always equal reserves.
    function accrueRewards(uint256 amount) external nonReentrantRewardCall returns (uint256) {
        if (amount == 0) {
            emit RewardsAccrued(msg.sender, 0, 0, rewardPerShare);
            return 0;
        }

        uint256 supply = _feeTotalSupply();
        if (supply == 0) revert RewardsRequireShareSupply();
        // With supply at most the 1e36 index scale, a single global division
        // remainder is always less than one smallest reward-token unit. This
        // bounds ownership-change dust while remaining far above any feasible
        // 18-decimal CAKE supply.
        if (supply > REWARD_SCALE) revert RewardShareSupplyTooLarge(supply, REWARD_SCALE);

        uint256 balanceBefore = _rewardTokenBalance();
        _safeTransferFrom(rewardToken, msg.sender, address(this), amount);
        uint256 balanceAfter = _rewardTokenBalance();
        uint256 received = balanceAfter >= balanceBefore ? balanceAfter - balanceBefore : 0;
        if (received != amount) revert RewardTransferMismatch(amount, received);

        uint256 indexIncrease = amount.mulDiv(REWARD_SCALE, supply);
        uint256 nextRemainder = mulmod(amount, REWARD_SCALE, supply);
        uint256 carriedRemainder = activeRewardRemainder;
        if (carriedRemainder >= supply) revert InvalidRewardRemainder(carriedRemainder, supply);

        if (carriedRemainder != 0) {
            uint256 distanceToNext = supply - nextRemainder;
            if (carriedRemainder >= distanceToNext) {
                if (indexIncrease == type(uint256).max) revert RewardIndexOverflow();
                ++indexIncrease;
                nextRemainder = carriedRemainder - distanceToNext;
            } else {
                nextRemainder += carriedRemainder;
            }
        }

        if (indexIncrease > type(uint256).max - rewardPerShare) revert RewardIndexOverflow();
        rewardPerShare += indexIncrease;
        activeRewardRemainder = nextRemainder;
        claimantRewardLiability += amount;
        totalRewardsReceived += amount;

        uint256 reserved = reservedRewardAssets();
        if (balanceAfter < reserved) revert RewardReserveInsolvent(balanceAfter, reserved);

        emit RewardsAccrued(msg.sender, amount, indexIncrease, rewardPerShare);
        return amount;
    }

    /// @notice Claim the caller's whole-token rewards without redeeming CAKE shares.
    /// @dev Checkpoint and liability effects happen before the token interaction.
    /// A zero/dust-only claim emits an event and deliberately skips the token call.
    function claim() external nonReentrantRewardCall returns (uint256 amount) {
        _checkpointReward(msg.sender);
        amount = accruedRewards[msg.sender];

        uint256 balance = _rewardTokenBalance();
        uint256 reserved = reservedRewardAssets();
        if (balance < reserved) revert RewardReserveInsolvent(balance, reserved);

        if (amount == 0) {
            emit RewardClaimed(msg.sender, 0);
            return 0;
        }

        accruedRewards[msg.sender] = 0;
        claimantRewardLiability -= amount;
        totalRewardsClaimed += amount;

        _safeTransfer(rewardToken, msg.sender, amount);
        emit RewardClaimed(msg.sender, amount);
    }

    /// @notice Queue a complete replacement fee configuration.
    /// @dev Scheduling/cancellation authorization is delegated to the vault's
    /// governance implementation. Activation is permissionless after the delay.
    function scheduleFeeConfig(
        address managementFeeRecipient,
        address rebalanceFeeRecipient,
        uint16 managementFeeBps,
        uint16 rebalanceFeeBps
    ) external returns (uint64 nonce, uint48 executeAfter) {
        _checkFeeGovernance(msg.sender);
        _validateFeeConfig(managementFeeRecipient, rebalanceFeeRecipient, managementFeeBps, rebalanceFeeBps);

        uint64 pendingNonce = pendingFeeConfig.nonce;
        if (pendingNonce != 0) revert FeeConfigAlreadyPending(pendingNonce);

        uint256 eta = block.timestamp + feeConfigDelay;
        if (eta > type(uint48).max) revert TimestampOverflow();
        // The preceding bound proves the cast cannot truncate.
        // forge-lint: disable-next-line(unsafe-typecast)
        executeAfter = uint48(eta);
        nonce = ++feeConfigNonce;

        pendingFeeConfig = PendingFeeConfig({
            managementFeeRecipient: managementFeeRecipient,
            rebalanceFeeRecipient: rebalanceFeeRecipient,
            managementFeeBps: managementFeeBps,
            rebalanceFeeBps: rebalanceFeeBps,
            executeAfter: executeAfter,
            nonce: nonce
        });

        emit FeeConfigScheduled(
            nonce, managementFeeRecipient, rebalanceFeeRecipient, managementFeeBps, rebalanceFeeBps, executeAfter
        );
    }

    /// @notice Cancel the currently queued fee configuration.
    function cancelFeeConfig() external {
        _checkFeeGovernance(msg.sender);
        uint64 nonce = pendingFeeConfig.nonce;
        if (nonce == 0) revert NoPendingFeeConfig();
        delete pendingFeeConfig;
        emit FeeConfigCancelled(nonce);
    }

    /// @notice Activate a matured configuration after crystallizing the old fee.
    function activateFeeConfig() external {
        PendingFeeConfig memory pending = pendingFeeConfig;
        if (pending.nonce == 0) revert NoPendingFeeConfig();
        if (block.timestamp < pending.executeAfter) {
            revert FeeConfigDelayNotElapsed(pending.executeAfter);
        }

        _validateFeeConfig(
            pending.managementFeeRecipient,
            pending.rebalanceFeeRecipient,
            pending.managementFeeBps,
            pending.rebalanceFeeBps
        );
        _accrueManagementFee();

        FeeConfig memory oldConfig = _activeFeeConfig;
        delete pendingFeeConfig;
        _activeFeeConfig = FeeConfig({
            managementFeeRecipient: pending.managementFeeRecipient,
            rebalanceFeeRecipient: pending.rebalanceFeeRecipient,
            managementFeeBps: pending.managementFeeBps,
            rebalanceFeeBps: pending.rebalanceFeeBps
        });

        emit FeeConfigActivated(
            pending.nonce,
            oldConfig.managementFeeRecipient,
            pending.managementFeeRecipient,
            oldConfig.rebalanceFeeRecipient,
            pending.rebalanceFeeRecipient,
            oldConfig.managementFeeBps,
            pending.managementFeeBps,
            oldConfig.rebalanceFeeBps,
            pending.rebalanceFeeBps
        );
    }

    /// @dev Accrue elapsed management dilution. The vault must call this before
    /// every backing or share-supply mutation and before its conversion math.
    function _accrueManagementFee() internal returns (uint256 sharesMinted, uint256 assetEquivalent) {
        uint48 currentTimestamp = _timestamp();
        uint48 previousTimestamp = lastManagementFeeTimestamp;
        if (currentTimestamp <= previousTimestamp) return (0, 0);

        lastManagementFeeTimestamp = currentTimestamp;
        uint256 elapsed = currentTimestamp - previousTimestamp;
        uint256 supply = _feeTotalSupply();
        uint256 backingAssets = _feeBackingAssets();
        FeeConfig memory config = _activeFeeConfig;

        if (supply != 0 && backingAssets != 0 && config.managementFeeBps != 0) {
            sharesMinted = _managementShares(supply, config.managementFeeBps, elapsed, config.managementFeeRecipient);

            if (sharesMinted != 0) {
                _beforeShareTransfer(address(0), config.managementFeeRecipient, sharesMinted);
                _mintFeeShares(config.managementFeeRecipient, sharesMinted);
                assetEquivalent = backingAssets.mulDiv(sharesMinted, supply + sharesMinted);
            }
        }

        emit ManagementFeeAccrued(
            config.managementFeeRecipient,
            previousTimestamp,
            currentTimestamp,
            config.managementFeeBps,
            backingAssets,
            assetEquivalent,
            sharesMinted
        );
    }

    /// @dev Charge the #2-approved asset-denominated fee base once for a canonical
    /// rebalance interval. The trusted rebalance finalizer must be the only path to
    /// this internal function. This module intentionally does not define the base.
    function _chargeRebalanceFee(bytes32 intervalId, uint256 approvedFeeBaseAssets)
        internal
        returns (uint256 feeAssets, uint256 sharesMinted)
    {
        _accrueManagementFee();
        if (rebalanceFeeCharged[intervalId]) revert RebalanceFeeAlreadyCharged(intervalId);

        // Written before minting so even a zero/dust fee consumes the interval.
        // Any later revert rolls this write back atomically.
        rebalanceFeeCharged[intervalId] = true;

        FeeConfig memory config = _activeFeeConfig;
        address recipient = config.rebalanceFeeRecipient;
        _prepareRebalanceRemainders(recipient);
        feeAssets = _rebalanceFeeAssets(recipient, approvedFeeBaseAssets, config.rebalanceFeeBps);

        if (feeAssets != 0) {
            sharesMinted = _rebalanceDilutionShares(recipient, feeAssets);
            if (sharesMinted != 0) {
                _beforeShareTransfer(address(0), recipient, sharesMinted);
                _mintFeeShares(recipient, sharesMinted);
            }
        }

        emit RebalanceFeeCharged(
            intervalId, recipient, approvedFeeBaseAssets, config.rebalanceFeeBps, feeAssets, sharesMinted
        );
    }

    function _prepareRebalanceRemainders(address recipient) private {
        uint64 epoch = supplyEpoch;
        if (rebalanceFeeRemainderEpoch[recipient] == epoch) return;

        rebalanceFeeRemainderEpoch[recipient] = epoch;
        rebalanceFeeAssetRemainder[recipient] = 0;
        rebalanceFeeShareRemainder[recipient] = 0;
    }

    function _rebalanceFeeAssets(address recipient, uint256 approvedBase, uint16 rate)
        private
        returns (uint256 feeAssets)
    {
        feeAssets = approvedBase.mulDiv(rate, BPS_DENOMINATOR);
        uint256 combinedRemainder = mulmod(approvedBase, rate, BPS_DENOMINATOR) + rebalanceFeeAssetRemainder[recipient];
        if (combinedRemainder >= BPS_DENOMINATOR) {
            ++feeAssets;
            combinedRemainder -= BPS_DENOMINATOR;
        }
        rebalanceFeeAssetRemainder[recipient] = combinedRemainder;
    }

    function _rebalanceDilutionShares(address recipient, uint256 feeAssets) private returns (uint256 shares) {
        uint256 supply = _feeTotalSupply();
        uint256 backingAssets = _feeBackingAssets();
        if (supply == 0 || backingAssets == 0 || feeAssets >= backingAssets) {
            revert FeeExceedsBacking(feeAssets, backingAssets);
        }

        uint256 denominator = backingAssets - feeAssets;
        shares = supply.mulDiv(feeAssets, denominator);
        uint256 divisionRemainder = mulmod(supply, feeAssets, denominator);
        uint256 combinedRemainder =
            divisionRemainder.mulDiv(REWARD_SCALE, denominator) + rebalanceFeeShareRemainder[recipient];
        if (combinedRemainder >= REWARD_SCALE) {
            ++shares;
            combinedRemainder -= REWARD_SCALE;
        }
        rebalanceFeeShareRemainder[recipient] = combinedRemainder;
    }

    /// @dev Must be called immediately before every nonzero share mint, burn, or
    /// transfer, using balances and supply from before the mutation. This includes
    /// fee-share mints. Zero-value and self-transfers do not change ownership.
    function _beforeShareTransfer(address from, address to, uint256 amount) internal {
        // Reward funding snapshots supply before calling the token. Claims also
        // interact with it after reducing liabilities. Blocking every hooked share
        // mutation during either interaction prevents a callback token from making
        // the distribution denominator stale or crossing accounting phases.
        if (_rewardCallStatus == 2) revert ShareMutationDuringRewardCall();
        if (amount == 0 || from == to) return;

        uint256 supply = _feeTotalSupply();
        bool soleHolderWillCheckpoint = (from != address(0) && _feeShareBalance(from) == supply)
            || (to != address(0) && _feeShareBalance(to) == supply);
        if (!soleHolderWillCheckpoint) _retireActiveRewardRemainder();

        if (from != address(0)) _checkpointReward(from);
        if (to != address(0) && to != from) _checkpointReward(to);

        if (to == address(0) && amount == supply) {
            ++supplyEpoch;
        }
    }

    function _checkpointReward(address account) internal {
        uint256 currentIndex = rewardPerShare;
        uint256 paidIndex = accountRewardPerShare[account];
        uint256 balance = _feeShareBalance(account);
        uint256 supply = _feeTotalSupply();
        bool receivesGlobalRemainder = balance != 0 && balance == supply && activeRewardRemainder != 0;
        if (currentIndex == paidIndex && !receivesGlobalRemainder) return;

        (uint256 newlyAccrued, uint256 nextRemainder) =
            _scaledAccountAccrual(balance, currentIndex - paidIndex, accountRewardRemainder[account]);

        // When one account owns the entire supply, the global division remainder
        // belongs unambiguously to that account. Combining it with the account's
        // own fractional carry makes every whole token claimable before an exit.
        if (receivesGlobalRemainder) {
            uint256 globalRemainder = activeRewardRemainder;
            activeRewardRemainder = 0;
            newlyAccrued += globalRemainder / REWARD_SCALE;
            uint256 combinedRemainder = nextRemainder + (globalRemainder % REWARD_SCALE);
            if (combinedRemainder >= REWARD_SCALE) {
                ++newlyAccrued;
                combinedRemainder -= REWARD_SCALE;
            }
            nextRemainder = combinedRemainder;
        }

        accountRewardPerShare[account] = currentIndex;
        accountRewardRemainder[account] = nextRemainder;
        if (newlyAccrued != 0) accruedRewards[account] += newlyAccrued;

        emit AccountRewardAccrued(account, newlyAccrued, nextRemainder);
    }

    function _retireActiveRewardRemainder() internal {
        uint256 retired = activeRewardRemainder;
        if (retired == 0) return;
        activeRewardRemainder = 0;

        uint256 wholeDust = retired / REWARD_SCALE;
        uint256 fractionalDust = retired % REWARD_SCALE;
        uint256 combinedFraction = orphanedRewardRemainder + fractionalDust;
        if (combinedFraction >= REWARD_SCALE) {
            ++wholeDust;
            combinedFraction -= REWARD_SCALE;
        }

        if (wholeDust > claimantRewardLiability) revert RewardAccountingInvariant();
        claimantRewardLiability -= wholeDust;
        roundingDustReserve += wholeDust;
        orphanedRewardRemainder = combinedFraction;

        emit RewardRemainderRetired(retired, wholeDust, combinedFraction);
    }

    function _managementShares(uint256 supply, uint16 rate, uint256 elapsed, address recipient)
        internal
        returns (uint256 shares)
    {
        uint256 scaledRemainder;
        if (managementFeeRemainderEpoch[recipient] == supplyEpoch) {
            scaledRemainder = managementFeeShareRemainder[recipient];
        }

        (shares, scaledRemainder) = _managementShareCalculation(supply, rate, elapsed, scaledRemainder);
        managementFeeRemainderEpoch[recipient] = supplyEpoch;
        managementFeeShareRemainder[recipient] = scaledRemainder;
    }

    function _previewManagementShares(uint256 supply, uint16 rate, uint256 elapsed, address recipient)
        internal
        view
        returns (uint256 shares)
    {
        uint256 scaledRemainder;
        if (managementFeeRemainderEpoch[recipient] == supplyEpoch) {
            scaledRemainder = managementFeeShareRemainder[recipient];
        }
        (shares,) = _managementShareCalculation(supply, rate, elapsed, scaledRemainder);
    }

    function _managementShareCalculation(uint256 supply, uint16 rate, uint256 elapsed, uint256 priorScaledRemainder)
        internal
        pure
        returns (uint256 shares, uint256 nextScaledRemainder)
    {
        uint256 timeRate = uint256(rate) * elapsed;
        if (timeRate >= MANAGEMENT_FEE_DENOMINATOR) {
            revert ManagementAccrualTooLong(elapsed);
        }

        uint256 dilutionDenominator = MANAGEMENT_FEE_DENOMINATOR - timeRate;
        shares = supply.mulDiv(timeRate, dilutionDenominator);
        uint256 divisionRemainder = mulmod(supply, timeRate, dilutionDenominator);
        uint256 fractionalShares = divisionRemainder.mulDiv(REWARD_SCALE, dilutionDenominator);
        uint256 combinedRemainder = fractionalShares + priorScaledRemainder;
        if (combinedRemainder >= REWARD_SCALE) {
            ++shares;
            combinedRemainder -= REWARD_SCALE;
        }
        nextScaledRemainder = combinedRemainder;
    }

    function _scaledAccountAccrual(uint256 balance, uint256 indexDelta, uint256 priorRemainder)
        internal
        pure
        returns (uint256 wholeTokens, uint256 nextRemainder)
    {
        wholeTokens = balance.mulDiv(indexDelta, REWARD_SCALE);
        uint256 productRemainder = mulmod(balance, indexDelta, REWARD_SCALE);
        uint256 combinedRemainder = productRemainder + priorRemainder;
        if (combinedRemainder >= REWARD_SCALE) {
            ++wholeTokens;
            combinedRemainder -= REWARD_SCALE;
        }
        nextRemainder = combinedRemainder;
    }

    function _validateFeeConfig(
        address managementFeeRecipient,
        address rebalanceFeeRecipient,
        uint16 managementFeeBps,
        uint16 rebalanceFeeBps
    ) internal pure {
        if (managementFeeRecipient == address(0) || rebalanceFeeRecipient == address(0)) {
            revert InvalidFeeRecipient();
        }
        if (managementFeeBps > MAX_MANAGEMENT_FEE_BPS || rebalanceFeeBps > MAX_REBALANCE_FEE_BPS) {
            revert FeeRateExceedsCap(managementFeeBps, rebalanceFeeBps);
        }
    }

    function _timestamp() internal view returns (uint48 timestamp) {
        if (block.timestamp > type(uint48).max) revert TimestampOverflow();
        timestamp = uint48(block.timestamp);
    }

    function _rewardTokenBalance() internal view returns (uint256 balance) {
        (bool success, bytes memory returnData) =
            rewardToken.staticcall(abi.encodeWithSelector(bytes4(keccak256("balanceOf(address)")), address(this)));
        if (!success || returnData.length < 32) revert RewardTokenCallFailed();
        balance = abi.decode(returnData, (uint256));
    }

    function _safeTransfer(address token, address to, uint256 amount) private {
        _callOptionalReturn(token, abi.encodeWithSelector(bytes4(keccak256("transfer(address,uint256)")), to, amount));
    }

    function _safeTransferFrom(address token, address from, address to, uint256 amount) private {
        _callOptionalReturn(
            token, abi.encodeWithSelector(bytes4(keccak256("transferFrom(address,address,uint256)")), from, to, amount)
        );
    }

    function _callOptionalReturn(address token, bytes memory callData) private {
        (bool success, bytes memory returnData) = token.call(callData);
        if (!success || (returnData.length != 0 && (returnData.length < 32 || !abi.decode(returnData, (bool))))) {
            revert RewardTokenCallFailed();
        }
    }

    /// @dev Return the ERC4626 share supply before the current mutation.
    function _feeTotalSupply() internal view virtual returns (uint256);

    /// @dev Return an account's share balance before the current mutation.
    function _feeShareBalance(address account) internal view virtual returns (uint256);

    /// @dev Return AUM backing CAKE shares, explicitly excluding reward reserves.
    function _feeBackingAssets() internal view virtual returns (uint256);

    /// @dev Mint fee shares. This function must not perform any external interaction.
    /// `_beforeShareTransfer` has already checkpointed the recipient.
    function _mintFeeShares(address recipient, uint256 shares) internal virtual;

    /// @dev Revert unless `caller` is authorized by the issue #7 governance layer.
    function _checkFeeGovernance(address caller) internal view virtual;
}
