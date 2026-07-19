// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { ICoreWriter } from "../../src/interfaces/ICoreWriter.sol";
import { FullMath } from "../../src/libraries/FullMath.sol";

interface IERC20Harness {
    function decimals() external view returns (uint8);
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface IOracleSimulatorReader {
    function read(uint8 asset) external view returns (bytes memory);
}

interface ICoreStateSimulatorReader {
    function readOrder(address account, uint128 cloid) external view returns (bytes memory);
}

/// @notice Executable protocol specification used until issues #4 and #6-#12 land.
/// @dev Proprietary surfaces are intentionally isolated in this test-only harness.
contract ProtocolHarness {
    string public constant name = "CAKE Reference Share";
    string public constant symbol = "tCAKE";
    uint8 public constant decimals = 18;
    uint256 public constant BPS = 10_000;
    uint256 public constant MAX_ASSETS = 5;
    uint256 public constant REWARD_SCALE = 1e27;
    uint256 public constant EPOCH_DURATION = 7 days;
    uint256 public constant PLAN_DELAY = 1 hours;
    uint256 public constant PLAN_EXPIRY = 6 hours;
    uint256 public constant MAX_RETRIES = 8;
    uint256 public constant PRICE_WAD_TO_CORE = 1e10;
    uint256 public constant CORE_PRICE_SCALE = 1e8;
    address public constant CORE_WRITER = 0x3333333333333333333333333333333333333333;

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

    IERC20Harness public immutable asset;
    IERC20Harness public immutable rewardToken;
    IOracleSimulatorReader public immutable oracle;
    ICoreStateSimulatorReader public immutable coreStateReader;
    uint256 public immutable VIRTUAL_SHARES;

    address public owner;
    address public keeper;
    address public guardian;
    bool public paused;

    uint256 public depositCap = type(uint256).max;
    uint256 public maxOrderSize = 1_000_000e8;
    uint256 public maxTotalOrderSize = 2_000_000e8;
    uint256 public oracleMaxAge = 30 minutes;
    uint256 public maxPriceDeviationBps = 1_000;
    uint256 public maxCollateralUseBps = 8_000;

    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    uint256 public rewardIndex;
    uint256 public rewardUndistributed;
    /// @notice Cumulative whole-token gap between each index increment and its
    ///         immediately realizable amount. This is a diagnostic upper bound,
    ///         not a sweepable conservation bucket: per-user scaled remainders can
    ///         realize part of an earlier gap after subsequent increments.
    uint256 public rewardRoundingDust;
    uint256 public totalRewardsFunded;
    uint256 public totalRewardsClaimed;
    mapping(address => uint256) public userRewardIndex;
    mapping(address => uint256) public storedRewards;
    mapping(address => uint256) public userRewardRemainder;

    AssetConfig[5] private _assets;
    uint8 public assetCount;
    mapping(address => bool) public registeredToken;
    mapping(uint32 => bool) public registeredCoreAsset;

    mapping(address => Vote) private _votes;
    mapping(uint64 => uint256[5]) private _epochWeightedVotes;
    mapping(uint64 => uint256) public epochVotedPower;

    PlanState public planState;
    uint64 public nextPlanNonce;
    uint64 public planQueuedAt;
    bytes32 public activePlanId;
    int256[5] private _requestedSize;
    int256[5] private _executedSize;
    uint64[5] private _limitPrice;
    uint64[5] private _submittedSize;
    uint64[5] private _observedCurrentFill;
    uint128[5] private _currentCloid;
    uint8[5] private _attempts;
    bool[5] private _orderOpen;

    uint256 private _entered = 1;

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

    event Transfer(address indexed from, address indexed to, uint256 amount);
    event Approval(address indexed accountOwner, address indexed spender, uint256 amount);
    event Deposit(address indexed caller, address indexed receiver, uint256 assets, uint256 shares);
    event Withdraw(
        address indexed caller, address indexed receiver, address indexed accountOwner, uint256 assets, uint256 shares
    );
    event RewardsFunded(address indexed funder, uint256 amount, uint256 index);
    event RewardsClaimed(address indexed account, address indexed receiver, uint256 amount);
    event VoteCast(address indexed voter, uint64 indexed epoch, uint256 power);
    event PlanQueued(bytes32 indexed planId, uint64 indexed nonce);
    event OrderSubmitted(bytes32 indexed planId, uint8 indexed assetIndex, uint128 cloid, uint64 size);
    event PlanCompleted(bytes32 indexed planId);

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier onlyKeeper() {
        if (msg.sender != keeper) revert Unauthorized();
        _;
    }

    modifier onlyGuardianOrOwner() {
        if (msg.sender != guardian && msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier nonReentrant() {
        if (_entered != 1) revert Reentrancy();
        _entered = 2;
        _;
        _entered = 1;
    }

    constructor(address asset_, address rewardToken_, address oracle_, address coreStateReader_) {
        if (
            asset_ == address(0) || rewardToken_ == address(0) || oracle_ == address(0)
                || coreStateReader_ == address(0)
        ) {
            revert ZeroAddress();
        }
        asset = IERC20Harness(asset_);
        rewardToken = IERC20Harness(rewardToken_);
        oracle = IOracleSimulatorReader(oracle_);
        coreStateReader = ICoreStateSimulatorReader(coreStateReader_);
        uint8 assetDecimals = IERC20Harness(asset_).decimals();
        if (assetDecimals > decimals) revert InvalidDecimals(assetDecimals);
        VIRTUAL_SHARES = FullMath.pow10(decimals - assetDecimals);
        owner = msg.sender;
        keeper = msg.sender;
        guardian = msg.sender;
    }

    // -------------------------------------------------------------------------
    // Roles, controls, and registry
    // -------------------------------------------------------------------------

    function setRoles(address keeper_, address guardian_) external onlyOwner {
        if (keeper_ == address(0) || guardian_ == address(0)) revert ZeroAddress();
        keeper = keeper_;
        guardian = guardian_;
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        owner = newOwner;
    }

    function pause() external onlyGuardianOrOwner {
        paused = true;
    }

    function unpause() external onlyOwner {
        if (!paused) revert NotPaused();
        paused = false;
    }

    function setRiskControls(
        uint256 depositCap_,
        uint256 maxOrderSize_,
        uint256 maxTotalOrderSize_,
        uint256 oracleMaxAge_,
        uint256 maxPriceDeviationBps_,
        uint256 maxCollateralUseBps_
    ) external onlyOwner {
        if (
            maxOrderSize_ == 0 || maxTotalOrderSize_ < maxOrderSize_ || oracleMaxAge_ == 0
                || maxPriceDeviationBps_ > BPS || maxCollateralUseBps_ > BPS
        ) revert InvalidConfiguration();
        depositCap = depositCap_;
        maxOrderSize = maxOrderSize_;
        maxTotalOrderSize = maxTotalOrderSize_;
        oracleMaxAge = oracleMaxAge_;
        maxPriceDeviationBps = maxPriceDeviationBps_;
        maxCollateralUseBps = maxCollateralUseBps_;
    }

    function registerAsset(
        address token,
        uint32 coreAssetId,
        uint8 tokenDecimals,
        uint16 allocationCapBps,
        uint256 anchorPriceWad
    ) external onlyOwner returns (uint8 index) {
        if (token == address(0)) revert ZeroAddress();
        if (registeredToken[token]) revert DuplicateAsset();
        if (registeredCoreAsset[coreAssetId]) revert DuplicateCoreAsset();
        if (assetCount == MAX_ASSETS) revert TooManyAssets();
        if (tokenDecimals > 36) revert InvalidDecimals(tokenDecimals);
        if (allocationCapBps > BPS || anchorPriceWad == 0) revert InvalidConfiguration();
        index = assetCount++;
        _assets[index] = AssetConfig({
            token: token,
            coreAssetId: coreAssetId,
            tokenDecimals: tokenDecimals,
            allocationCapBps: allocationCapBps,
            anchorPriceWad: anchorPriceWad,
            enabled: true
        });
        registeredToken[token] = true;
        registeredCoreAsset[coreAssetId] = true;
    }

    function setAssetConfig(uint8 index, uint16 allocationCapBps, uint256 anchorPriceWad, bool enabled)
        external
        onlyOwner
    {
        if (index >= assetCount || allocationCapBps > BPS || anchorPriceWad == 0) {
            revert InvalidConfiguration();
        }
        AssetConfig storage config = _assets[index];
        config.allocationCapBps = allocationCapBps;
        config.anchorPriceWad = anchorPriceWad;
        config.enabled = enabled;
    }

    function assetConfig(uint8 index) external view returns (AssetConfig memory) {
        return _assets[index];
    }

    // -------------------------------------------------------------------------
    // ERC-4626-like share lifecycle and reward checkpoints
    // -------------------------------------------------------------------------

    function totalAssets() public view returns (uint256) {
        return asset.balanceOf(address(this));
    }

    function convertToShares(uint256 assets) public view returns (uint256) {
        return FullMath.mulDivDown(assets, totalSupply + VIRTUAL_SHARES, totalAssets() + 1);
    }

    function convertToAssets(uint256 shares) public view returns (uint256) {
        return FullMath.mulDivDown(shares, totalAssets() + 1, totalSupply + VIRTUAL_SHARES);
    }

    function previewDeposit(uint256 assets) public view returns (uint256) {
        return convertToShares(assets);
    }

    function previewMint(uint256 shares) public view returns (uint256) {
        return FullMath.mulDivUp(shares, totalAssets() + 1, totalSupply + VIRTUAL_SHARES);
    }

    function previewWithdraw(uint256 assets) public view returns (uint256) {
        return FullMath.mulDivUp(assets, totalSupply + VIRTUAL_SHARES, totalAssets() + 1);
    }

    function previewRedeem(uint256 shares) public view returns (uint256) {
        return convertToAssets(shares);
    }

    function maxWithdraw(address account) external view returns (uint256) {
        uint256 claim = convertToAssets(balanceOf[account]);
        uint256 liquid = totalAssets();
        return claim < liquid ? claim : liquid;
    }

    function maxRedeem(address account) external view returns (uint256) {
        return balanceOf[account];
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 shares) external returns (bool) {
        _transferShares(msg.sender, to, shares);
        return true;
    }

    function transferFrom(address from, address to, uint256 shares) external returns (bool) {
        _spendAllowance(from, msg.sender, shares);
        _transferShares(from, to, shares);
        return true;
    }

    function deposit(uint256 assets, address receiver) external nonReentrant returns (uint256 shares) {
        _requireRiskIncreasingAllowed();
        if (assets == 0) revert ZeroAmount();
        if (receiver == address(0)) revert ZeroAddress();
        uint256 assetsBefore = totalAssets();
        if (totalSupply != 0 && assetsBefore == 0) revert Insolvent();
        if (assetsBefore > depositCap || assets > depositCap - assetsBefore) revert DepositCapExceeded();
        shares = FullMath.mulDivDown(assets, totalSupply + VIRTUAL_SHARES, assetsBefore + 1);
        if (shares == 0) revert ZeroShares();
        _checkpoint(receiver);
        _safeTransferFrom(asset, msg.sender, address(this), assets);
        _mintShares(receiver, shares);
        emit Deposit(msg.sender, receiver, assets, shares);
    }

    function mint(uint256 shares, address receiver) external nonReentrant returns (uint256 assets) {
        _requireRiskIncreasingAllowed();
        if (shares == 0) revert ZeroAmount();
        if (receiver == address(0)) revert ZeroAddress();
        uint256 assetsBefore = totalAssets();
        if (totalSupply != 0 && assetsBefore == 0) revert Insolvent();
        assets = FullMath.mulDivUp(shares, assetsBefore + 1, totalSupply + VIRTUAL_SHARES);
        if (assets == 0) revert ZeroAmount();
        if (assetsBefore > depositCap || assets > depositCap - assetsBefore) revert DepositCapExceeded();
        _checkpoint(receiver);
        _safeTransferFrom(asset, msg.sender, address(this), assets);
        _mintShares(receiver, shares);
        emit Deposit(msg.sender, receiver, assets, shares);
    }

    function withdraw(uint256 assets, address receiver, address accountOwner)
        external
        nonReentrant
        returns (uint256 shares)
    {
        if (assets == 0) revert ZeroAmount();
        if (receiver == address(0)) revert ZeroAddress();
        shares = previewWithdraw(assets);
        if (msg.sender != accountOwner) _spendAllowance(accountOwner, msg.sender, shares);
        _checkpoint(accountOwner);
        _burnShares(accountOwner, shares);
        _safeTransfer(asset, receiver, assets);
        emit Withdraw(msg.sender, receiver, accountOwner, assets, shares);
    }

    function redeem(uint256 shares, address receiver, address accountOwner)
        external
        nonReentrant
        returns (uint256 assets)
    {
        if (shares == 0) revert ZeroAmount();
        if (receiver == address(0)) revert ZeroAddress();
        if (msg.sender != accountOwner) _spendAllowance(accountOwner, msg.sender, shares);
        assets = previewRedeem(shares);
        _checkpoint(accountOwner);
        _burnShares(accountOwner, shares);
        _safeTransfer(asset, receiver, assets);
        emit Withdraw(msg.sender, receiver, accountOwner, assets, shares);
    }

    function fundRewards(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        uint256 balanceBefore = rewardToken.balanceOf(address(this));
        _safeTransferFrom(rewardToken, msg.sender, address(this), amount);
        uint256 received = rewardToken.balanceOf(address(this)) - balanceBefore;
        if (received != amount) revert TransferFailed();
        totalRewardsFunded += received;

        uint256 distributable = received + rewardUndistributed;
        if (totalSupply == 0) {
            rewardUndistributed = distributable;
        } else {
            uint256 increment = FullMath.mulDivDown(distributable, REWARD_SCALE, totalSupply);
            uint256 indexedAmount = FullMath.mulDivDown(increment, totalSupply, REWARD_SCALE);
            // Never re-index an already considered fractional remainder: fractions
            // combine across index updates and reusing them can over-allocate by dust.
            rewardUndistributed = 0;
            rewardRoundingDust += distributable - indexedAmount;
            rewardIndex += increment;
        }
        emit RewardsFunded(msg.sender, received, rewardIndex);
    }

    function claimRewards(address receiver) external nonReentrant returns (uint256 amount) {
        if (receiver == address(0)) revert ZeroAddress();
        _checkpoint(msg.sender);
        amount = storedRewards[msg.sender];
        storedRewards[msg.sender] = 0;
        totalRewardsClaimed += amount;
        if (amount != 0) _safeTransfer(rewardToken, receiver, amount);
        emit RewardsClaimed(msg.sender, receiver, amount);
    }

    function claimableRewards(address account) public view returns (uint256) {
        uint256 indexDelta = rewardIndex - userRewardIndex[account];
        uint256 accrued = FullMath.mulDivDown(balanceOf[account], indexDelta, REWARD_SCALE);
        uint256 remainder = mulmod(balanceOf[account], indexDelta, REWARD_SCALE) + userRewardRemainder[account];
        accrued += remainder / REWARD_SCALE;
        return storedRewards[account] + accrued;
    }

    // -------------------------------------------------------------------------
    // Voting
    // -------------------------------------------------------------------------

    function currentEpoch() public view returns (uint64) {
        return uint64(block.timestamp / EPOCH_DURATION);
    }

    function castVote(uint16[5] calldata allocations) external {
        _requireRiskIncreasingAllowed();
        uint256 sum;
        for (uint256 i; i < MAX_ASSETS; ++i) {
            if (i >= assetCount && allocations[i] != 0) revert InactiveAsset(i);
            sum += allocations[i];
        }
        if (sum != BPS) revert InvalidVoteSum(sum);

        uint64 epoch = currentEpoch();
        _removeVoteIfCurrent(msg.sender, epoch);
        uint256 power = balanceOf[msg.sender];
        Vote storage vote = _votes[msg.sender];
        vote.epoch = epoch;
        vote.active = true;
        if (power > type(uint192).max) revert RiskLimitExceeded();
        vote.recordedPower = uint192(power);
        for (uint256 i; i < MAX_ASSETS; ++i) {
            vote.allocations[i] = allocations[i];
            _epochWeightedVotes[epoch][i] += power * allocations[i];
        }
        epochVotedPower[epoch] += power;
        emit VoteCast(msg.sender, epoch, power);
    }

    function cancelVote() external {
        _removeVoteIfCurrent(msg.sender, currentEpoch());
    }

    function voteOf(address account) external view returns (Vote memory) {
        return _votes[account];
    }

    function weightedVote(uint64 epoch, uint8 assetIndex) external view returns (uint256) {
        return _epochWeightedVotes[epoch][assetIndex];
    }

    // -------------------------------------------------------------------------
    // Rebalancing through exact CoreWriter payloads and async readback
    // -------------------------------------------------------------------------

    function queueRebalance(int256[5] calldata requestedSizes)
        external
        onlyKeeper
        nonReentrant
        returns (bytes32 planId)
    {
        _requireRiskIncreasingAllowed();
        if (planState == PlanState.Queued || planState == PlanState.Executing) revert PlanInProgress();

        uint256 grossSize;
        uint256 buyNotional;
        for (uint8 i; i < MAX_ASSETS; ++i) {
            int256 requested = requestedSizes[i];
            uint256 magnitude = FullMath.abs(requested);
            if (magnitude > maxOrderSize) revert RiskLimitExceeded();
            grossSize += magnitude;
            if (requested == 0) continue;
            if (i >= assetCount) revert InactiveAsset(i);
            if (requested > 0 && !_assets[i].enabled) revert InactiveAsset(i);

            uint256 priceWad = _validatedPrice(i);
            uint256 corePrice = priceWad / PRICE_WAD_TO_CORE;
            if (corePrice == 0 || corePrice > type(uint64).max) revert InvalidOraclePrice(i);
            _limitPrice[i] = uint64(corePrice);
            if (requested > 0) {
                buyNotional += FullMath.mulDivUp(corePrice, magnitude, CORE_PRICE_SCALE);
            }
        }
        if (grossSize == 0 || grossSize > maxTotalOrderSize) revert RiskLimitExceeded();

        _requireSufficientCollateral(buyNotional);

        delete _requestedSize;
        delete _executedSize;
        delete _submittedSize;
        delete _observedCurrentFill;
        delete _currentCloid;
        delete _attempts;
        delete _orderOpen;
        for (uint256 i; i < MAX_ASSETS; ++i) {
            _requestedSize[i] = requestedSizes[i];
        }

        uint64 nonce = nextPlanNonce++;
        planId = keccak256(abi.encode(block.chainid, address(this), nonce, requestedSizes));
        activePlanId = planId;
        planQueuedAt = uint64(block.timestamp);
        planState = PlanState.Queued;
        emit PlanQueued(planId, nonce);
    }

    function executeRebalance() external onlyKeeper nonReentrant {
        _requireRiskIncreasingAllowed();
        if (planState != PlanState.Queued && planState != PlanState.Executing) revert NoExecutablePlan();
        if (block.timestamp < uint256(planQueuedAt) + PLAN_DELAY) revert PlanDelayActive();
        if (block.timestamp > uint256(planQueuedAt) + PLAN_EXPIRY) revert PlanExpired();
        _refreshExecutionPricesAndCheckCollateral();
        planState = PlanState.Executing;

        for (uint8 i; i < MAX_ASSETS; ++i) {
            if (_orderOpen[i]) continue;
            int256 remaining = _requestedSize[i] - _executedSize[i];
            if (remaining == 0) continue;
            if (_attempts[i] >= MAX_RETRIES) revert RetryLimitExceeded(i);
            uint256 magnitude = FullMath.abs(remaining);
            if (magnitude > type(uint64).max) revert RiskLimitExceeded();
            uint8 attempt = ++_attempts[i];
            uint128 cloid = uint128(uint256(keccak256(abi.encode(activePlanId, i, attempt))));
            if (cloid == 0) cloid = 1;
            uint64 size = uint64(magnitude);

            _currentCloid[i] = cloid;
            _submittedSize[i] = size;
            _observedCurrentFill[i] = 0;
            _orderOpen[i] = true;

            bytes memory rawAction = bytes.concat(
                bytes4(0x01000001),
                abi.encode(_assets[i].coreAssetId, remaining > 0, _limitPrice[i], size, remaining < 0, uint8(2), cloid)
            );
            ICoreWriter(CORE_WRITER).sendRawAction(rawAction);
            emit OrderSubmitted(activePlanId, i, cloid, size);
        }
    }

    function syncRebalance() external nonReentrant {
        if (planState != PlanState.Executing) revert NoExecutablePlan();
        bool complete = true;

        for (uint8 i; i < MAX_ASSETS; ++i) {
            if (!_orderOpen[i]) {
                if (_executedSize[i] != _requestedSize[i]) complete = false;
                continue;
            }

            bytes memory raw;
            try coreStateReader.readOrder(address(this), _currentCloid[i]) returns (bytes memory response) {
                raw = response;
            } catch {
                revert MalformedCoreRead(i, 0);
            }
            if (raw.length != 96) revert MalformedCoreRead(i, raw.length);
            (uint8 status, uint64 requested, uint64 filled) = abi.decode(raw, (uint8, uint64, uint64));
            if (status == 0 || status > 5 || requested != _submittedSize[i] || filled > requested) {
                revert InconsistentCoreRead(i);
            }
            uint64 previouslyObserved = _observedCurrentFill[i];
            if (filled < previouslyObserved) revert InconsistentCoreRead(i);
            uint64 newFill = filled - previouslyObserved;
            if (newFill != 0) {
                int256 signedFill = int256(uint256(newFill));
                if (_requestedSize[i] < 0) signedFill = -signedFill;
                _executedSize[i] += signedFill;
                _observedCurrentFill[i] = filled;
                if (FullMath.abs(_executedSize[i]) > FullMath.abs(_requestedSize[i])) {
                    revert InconsistentCoreRead(i);
                }
            }

            // Filled, rejected, and cancelled orders are terminal. Partial GTC orders
            // remain open until HyperCore fills them or the simulator observes cancel.
            if (status == 3 || status == 4 || status == 5) {
                _orderOpen[i] = false;
            } else {
                complete = false;
            }
            if (_executedSize[i] != _requestedSize[i]) complete = false;
        }

        if (complete) {
            planState = PlanState.Completed;
            emit PlanCompleted(activePlanId);
        }
    }

    function cancelQueuedPlan() external onlyGuardianOrOwner {
        if (planState != PlanState.Queued && planState != PlanState.Executing) revert NoExecutablePlan();
        for (uint8 i; i < MAX_ASSETS; ++i) {
            if (_orderOpen[i]) revert OpenOrdersRemain();
        }
        planState = PlanState.Cancelled;
    }

    function requestedSize(uint8 index) external view returns (int256) {
        return _requestedSize[index];
    }

    function executedSize(uint8 index) external view returns (int256) {
        return _executedSize[index];
    }

    function currentCloid(uint8 index) external view returns (uint128) {
        return _currentCloid[index];
    }

    function orderOpen(uint8 index) external view returns (bool) {
        return _orderOpen[index];
    }

    function attempts(uint8 index) external view returns (uint8) {
        return _attempts[index];
    }

    // -------------------------------------------------------------------------
    // Internal accounting
    // -------------------------------------------------------------------------

    function _validatedPrice(uint8 index) private view returns (uint256 priceWad) {
        bytes memory raw;
        try oracle.read(index) returns (bytes memory response) {
            raw = response;
        } catch {
            revert OracleReadFailed(index);
        }
        if (raw.length != 64) revert MalformedOracleRead(index, raw.length);
        uint256 updatedAt;
        (priceWad, updatedAt) = abi.decode(raw, (uint256, uint256));
        if (priceWad == 0 || updatedAt > block.timestamp) revert InvalidOraclePrice(index);
        if (block.timestamp - updatedAt > oracleMaxAge) revert StaleOraclePrice(index, updatedAt);

        uint256 anchor = _assets[index].anchorPriceWad;
        uint256 difference = priceWad > anchor ? priceWad - anchor : anchor - priceWad;
        if (FullMath.mulDivUp(difference, BPS, anchor) > maxPriceDeviationBps) {
            revert ManipulatedOraclePrice(index, priceWad);
        }
    }

    function _checkpoint(address account) private {
        uint256 previousIndex = userRewardIndex[account];
        if (previousIndex != rewardIndex) {
            uint256 indexDelta = rewardIndex - previousIndex;
            uint256 newlyAccrued = FullMath.mulDivDown(balanceOf[account], indexDelta, REWARD_SCALE);
            uint256 remainder = mulmod(balanceOf[account], indexDelta, REWARD_SCALE) + userRewardRemainder[account];
            newlyAccrued += remainder / REWARD_SCALE;
            userRewardRemainder[account] = remainder % REWARD_SCALE;
            storedRewards[account] += newlyAccrued;
            userRewardIndex[account] = rewardIndex;
        }
    }

    function _transferShares(address from, address to, uint256 shares) private {
        if (to == address(0)) revert ZeroAddress();
        if (shares == 0) {
            emit Transfer(from, to, 0);
            return;
        }
        uint256 fromBalance = balanceOf[from];
        if (fromBalance < shares) revert InsufficientBalance();
        if (from == to) return;
        _checkpoint(from);
        _checkpoint(to);
        unchecked {
            balanceOf[from] = fromBalance - shares;
            balanceOf[to] += shares;
        }
        _syncVotePower(from);
        _syncVotePower(to);
        emit Transfer(from, to, shares);
    }

    function _mintShares(address to, uint256 shares) private {
        totalSupply += shares;
        balanceOf[to] += shares;
        _syncVotePower(to);
        emit Transfer(address(0), to, shares);
    }

    function _burnShares(address from, uint256 shares) private {
        uint256 balance = balanceOf[from];
        if (balance < shares) revert InsufficientBalance();
        unchecked {
            balanceOf[from] = balance - shares;
            totalSupply -= shares;
        }
        _syncVotePower(from);
        emit Transfer(from, address(0), shares);
    }

    function _spendAllowance(address accountOwner, address spender, uint256 shares) private {
        uint256 permitted = allowance[accountOwner][spender];
        if (permitted != type(uint256).max) {
            if (permitted < shares) revert InsufficientAllowance();
            unchecked {
                allowance[accountOwner][spender] = permitted - shares;
            }
        }
    }

    function _removeVoteIfCurrent(address account, uint64 epoch) private {
        Vote storage vote = _votes[account];
        if (vote.epoch != epoch || !vote.active) return;
        uint256 power = vote.recordedPower;
        for (uint256 i; i < MAX_ASSETS; ++i) {
            _epochWeightedVotes[epoch][i] -= power * vote.allocations[i];
        }
        epochVotedPower[epoch] -= power;
        vote.recordedPower = 0;
        vote.active = false;
    }

    function _syncVotePower(address account) private {
        Vote storage vote = _votes[account];
        uint64 epoch = currentEpoch();
        if (vote.epoch != epoch || !vote.active) return;
        uint256 oldPower = vote.recordedPower;
        uint256 newPower = balanceOf[account];
        if (oldPower == newPower) return;
        if (newPower > type(uint192).max) revert RiskLimitExceeded();
        for (uint256 i; i < MAX_ASSETS; ++i) {
            uint256 oldWeighted = oldPower * vote.allocations[i];
            uint256 newWeighted = newPower * vote.allocations[i];
            if (newWeighted >= oldWeighted) {
                _epochWeightedVotes[epoch][i] += newWeighted - oldWeighted;
            } else {
                _epochWeightedVotes[epoch][i] -= oldWeighted - newWeighted;
            }
        }
        if (newPower >= oldPower) epochVotedPower[epoch] += newPower - oldPower;
        else epochVotedPower[epoch] -= oldPower - newPower;
        vote.recordedPower = uint192(newPower);
    }

    function _safeTransfer(IERC20Harness token, address to, uint256 amount) private {
        (bool ok, bytes memory returnData) = address(token).call(abi.encodeCall(token.transfer, (to, amount)));
        if (!ok || returnData.length != 32 || !abi.decode(returnData, (bool))) revert TransferFailed();
    }

    function _safeTransferFrom(IERC20Harness token, address from, address to, uint256 amount) private {
        (bool ok, bytes memory returnData) = address(token).call(abi.encodeCall(token.transferFrom, (from, to, amount)));
        if (!ok || returnData.length != 32 || !abi.decode(returnData, (bool))) revert TransferFailed();
    }

    function _requireRiskIncreasingAllowed() private view {
        if (paused) revert Paused();
    }

    function _refreshExecutionPricesAndCheckCollateral() private {
        uint256 buyNotional;
        for (uint8 i; i < MAX_ASSETS; ++i) {
            int256 remaining = _requestedSize[i] - _executedSize[i];
            if (remaining == 0 || _orderOpen[i]) continue;
            if (remaining > 0 && !_assets[i].enabled) revert InactiveAsset(i);
            uint256 priceWad = _validatedPrice(i);
            uint256 corePrice = priceWad / PRICE_WAD_TO_CORE;
            if (corePrice == 0 || corePrice > type(uint64).max) revert InvalidOraclePrice(i);
            _limitPrice[i] = uint64(corePrice);
            if (remaining > 0) {
                buyNotional += FullMath.mulDivUp(corePrice, FullMath.abs(remaining), CORE_PRICE_SCALE);
            }
        }
        _requireSufficientCollateral(buyNotional);
    }

    function _requireSufficientCollateral(uint256 buyNotional) private view {
        uint256 baseScale = FullMath.pow10(asset.decimals());
        uint256 collateralCoreUsd = FullMath.mulDivDown(totalAssets(), CORE_PRICE_SCALE, baseScale);
        if (buyNotional > FullMath.mulDivDown(collateralCoreUsd, maxCollateralUseBps, BPS)) {
            revert InsufficientCollateral();
        }
    }
}
