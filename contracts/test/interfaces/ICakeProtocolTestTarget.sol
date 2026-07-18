// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Minimal protocol surface exercised by the issue #13 test suite.
/// @dev Production contracts can be substituted by overriding ProtocolFixture's
///      deployment factory and adapting their modules to this test-only facade.
interface ICakeProtocolTestTarget {
    struct AssetConfig {
        address token;
        uint32 coreAssetId;
        uint8 tokenDecimals;
        uint16 allocationCapBps;
        uint256 anchorPriceWad;
        bool enabled;
    }

    struct Vote {
        uint64 epoch;
        uint192 recordedPower;
        uint16[5] allocations;
        bool active;
    }

    enum PlanState {
        None,
        Queued,
        Executing,
        Completed,
        Cancelled
    }

    error Unauthorized();
    error ZeroAddress();
    error ZeroAmount();
    error Paused();
    error NotPaused();
    error Reentrancy();
    error TransferFailed();
    error InsufficientBalance();
    error InsufficientAllowance();
    error Insolvent();
    error DepositCapExceeded();
    error ZeroShares();
    error TooManyAssets();
    error DuplicateAsset();
    error DuplicateCoreAsset();
    error InvalidDecimals(uint8 value);
    error InvalidConfiguration();
    error InvalidVoteSum(uint256 sum);
    error InactiveAsset(uint256 index);
    error PlanInProgress();
    error NoExecutablePlan();
    error PlanDelayActive();
    error PlanExpired();
    error RiskLimitExceeded();
    error InsufficientCollateral();
    error OracleReadFailed(uint256 assetIndex);
    error MalformedOracleRead(uint256 assetIndex, uint256 length);
    error InvalidOraclePrice(uint256 assetIndex);
    error StaleOraclePrice(uint256 assetIndex, uint256 updatedAt);
    error ManipulatedOraclePrice(uint256 assetIndex, uint256 price);
    error MalformedCoreRead(uint256 assetIndex, uint256 length);
    error InconsistentCoreRead(uint256 assetIndex);
    error RetryLimitExceeded(uint256 assetIndex);
    error OpenOrdersRemain();

    function owner() external view returns (address);
    function keeper() external view returns (address);
    function guardian() external view returns (address);
    function paused() external view returns (bool);
    function setRoles(address keeper_, address guardian_) external;
    function transferOwnership(address newOwner) external;
    function pause() external;
    function unpause() external;
    function setRiskControls(
        uint256 depositCap_,
        uint256 maxOrderSize_,
        uint256 maxTotalOrderSize_,
        uint256 oracleMaxAge_,
        uint256 maxPriceDeviationBps_,
        uint256 maxCollateralUseBps_
    ) external;

    function assetCount() external view returns (uint8);
    function registeredToken(address token) external view returns (bool);
    function registeredCoreAsset(uint32 coreAssetId) external view returns (bool);
    function registerAsset(
        address token,
        uint32 coreAssetId,
        uint8 tokenDecimals,
        uint16 allocationCapBps,
        uint256 anchorPriceWad
    ) external returns (uint8);
    function setAssetConfig(uint8 index, uint16 allocationCapBps, uint256 anchorPriceWad, bool enabled) external;
    function assetConfig(uint8 index) external view returns (AssetConfig memory);

    function totalSupply() external view returns (uint256);
    function balanceOf(address account) external view returns (uint256);
    function allowance(address accountOwner, address spender) external view returns (uint256);
    function approve(address spender, uint256 amount) external returns (bool);
    function transfer(address to, uint256 shares) external returns (bool);
    function transferFrom(address from, address to, uint256 shares) external returns (bool);
    function totalAssets() external view returns (uint256);
    function convertToShares(uint256 assets) external view returns (uint256);
    function convertToAssets(uint256 shares) external view returns (uint256);
    function previewDeposit(uint256 assets) external view returns (uint256);
    function previewMint(uint256 shares) external view returns (uint256);
    function previewWithdraw(uint256 assets) external view returns (uint256);
    function previewRedeem(uint256 shares) external view returns (uint256);
    function maxWithdraw(address account) external view returns (uint256);
    function maxRedeem(address account) external view returns (uint256);
    function deposit(uint256 assets, address receiver) external returns (uint256 shares);
    function mint(uint256 shares, address receiver) external returns (uint256 assets);
    function withdraw(uint256 assets, address receiver, address accountOwner) external returns (uint256 shares);
    function redeem(uint256 shares, address receiver, address accountOwner) external returns (uint256 assets);

    function rewardIndex() external view returns (uint256);
    function rewardUndistributed() external view returns (uint256);
    function rewardRoundingDust() external view returns (uint256);
    function totalRewardsFunded() external view returns (uint256);
    function totalRewardsClaimed() external view returns (uint256);
    function userRewardIndex(address account) external view returns (uint256);
    function storedRewards(address account) external view returns (uint256);
    function userRewardRemainder(address account) external view returns (uint256);
    function fundRewards(uint256 amount) external;
    function claimRewards(address receiver) external returns (uint256 amount);
    function claimableRewards(address account) external view returns (uint256);

    function currentEpoch() external view returns (uint64);
    function castVote(uint16[5] calldata allocations) external;
    function cancelVote() external;
    function voteOf(address account) external view returns (Vote memory);
    function weightedVote(uint64 epoch, uint8 assetIndex) external view returns (uint256);
    function epochVotedPower(uint64 epoch) external view returns (uint256);

    function depositCap() external view returns (uint256);
    function maxOrderSize() external view returns (uint256);
    function maxTotalOrderSize() external view returns (uint256);
    function oracleMaxAge() external view returns (uint256);
    function maxPriceDeviationBps() external view returns (uint256);
    function maxCollateralUseBps() external view returns (uint256);
    function EPOCH_DURATION() external view returns (uint256);
    function PLAN_DELAY() external view returns (uint256);
    function PLAN_EXPIRY() external view returns (uint256);
    function MAX_RETRIES() external view returns (uint256);
    function planState() external view returns (PlanState);
    function nextPlanNonce() external view returns (uint64);
    function planQueuedAt() external view returns (uint64);
    function activePlanId() external view returns (bytes32);
    function queueRebalance(int256[5] calldata requestedSizes) external returns (bytes32 planId);
    function executeRebalance() external;
    function syncRebalance() external;
    function cancelQueuedPlan() external;
    function requestedSize(uint8 index) external view returns (int256);
    function executedSize(uint8 index) external view returns (int256);
    function currentCloid(uint8 index) external view returns (uint128);
    function orderOpen(uint8 index) external view returns (bool);
    function attempts(uint8 index) external view returns (uint8);
}
