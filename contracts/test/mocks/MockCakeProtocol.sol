// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { DeploymentTypes } from "../../script/deploy/DeploymentTypes.sol";
import {
    ICakeVaultSmoke,
    ICoreWriterRebalancerSmoke,
    ICrowdVotingSmoke
} from "../../script/deploy/interfaces/ICakeSmoke.sol";

contract MockUSDC {
    string public constant name = "USDC";
    string public constant symbol = "USDC";
    uint8 public constant decimals = 6;

    mapping(address account => uint256) public balanceOf;
    mapping(address owner => mapping(address spender => uint256)) public allowance;

    error InsufficientAllowance();
    error InsufficientBalance();
    error InvalidRecipient();

    function mint(address receiver, uint256 amount) external {
        if (receiver == address(0)) revert InvalidRecipient();
        balanceOf[receiver] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address receiver, uint256 amount) external returns (bool) {
        _transfer(msg.sender, receiver, amount);
        return true;
    }

    function transferFrom(address owner, address receiver, uint256 amount) external returns (bool) {
        uint256 approved = allowance[owner][msg.sender];
        if (approved < amount) revert InsufficientAllowance();
        allowance[owner][msg.sender] = approved - amount;
        _transfer(owner, receiver, amount);
        return true;
    }

    function _transfer(address owner, address receiver, uint256 amount) private {
        if (receiver == address(0)) revert InvalidRecipient();
        uint256 ownerBalance = balanceOf[owner];
        if (ownerBalance < amount) revert InsufficientBalance();
        balanceOf[owner] = ownerBalance - amount;
        balanceOf[receiver] += amount;
    }
}

/// @notice Minimal registry constructor seam used by the deterministic local dry run.
contract MockAssetRegistry {
    uint256 public constant assetCount = 68;
    bytes32 public constant manifestRoot = 0xcb9e0585016d90adac58defd8a6c3a4612286dd51172d12599e41e891307fa74;
    bytes32 public constant sourceMetadataSha256 = 0xfa114fc6f8ade5f334c8fde61607dd71f036c1779ab368dea46956748e7c6a30;

    address public immutable admin;
    uint256 public immutable deploymentChainId;

    constructor(address admin_) {
        admin = admin_;
        deploymentChainId = block.chainid;
    }
}

/// @notice Stateful lifecycle double for deployment-script smoke coverage.
contract MockCakeProtocol is ICakeVaultSmoke, ICrowdVotingSmoke, ICoreWriterRebalancerSmoke {
    uint8 internal constant PHASE_IDLE = 0;
    uint8 internal constant PHASE_CANCELING = 1;
    uint8 internal constant PHASE_PLACING_ORDERS = 2;
    uint8 internal constant PHASE_CONFIRMING = 3;

    struct WithdrawalRequest {
        address owner;
        address receiver;
        uint256 shares;
        uint256 remainingShares;
        uint256 minAssets;
        uint256 remainingMinAssets;
        uint256 claimableAssets;
        uint48 requestedAt;
        uint48 deadline;
        uint8 status;
    }

    address public immutable override asset;
    address public immutable assetRegistry;
    address public immutable manager;
    address public immutable keeper;
    uint48 public immutable rebalanceCooldown;
    uint48 public immutable withdrawalCooldown;
    bytes32 public immutable deploymentConfigHash;

    mapping(address account => uint256) public override balanceOf;
    mapping(uint64 epochId => mapping(address voter => mapping(uint8 layer => int16 biasBps))) public layerVotes;

    uint256 public totalSupply;
    uint256 public override nextRequestId = 1;
    uint8 public override phase;
    bool public override isRebalanceActive;
    uint64 public override lastCompletedEpoch;
    uint48 public lastRebalanceCompletedAt;
    uint256 public lastRebalanceLegCount;
    uint256 public lastRebalanceCancellationCount;

    mapping(uint256 requestId => WithdrawalRequest) private _withdrawalRequests;

    error ActionBudgetRequired();
    error ActiveRebalance();
    error BiasOutOfBounds();
    error ClaimDeadlineExpired();
    error InsufficientShares();
    error InvalidLayer();
    error InvalidPlan();
    error InvalidReceiver();
    error InvalidWithdrawalDeadline();
    error NoActiveRebalance();
    error RebalanceCooldownActive(uint256 eligibleAt);
    error SharesRequired();
    error SlippageExceeded(uint256 assets, uint256 minimum);
    error TokenTransferFailed();
    error Unauthorized(address caller);
    error WithdrawalCooldownActive(uint256 eligibleAt);
    error WithdrawalNotPending();

    constructor(DeploymentTypes.VaultConfig memory config) {
        asset = config.asset;
        assetRegistry = config.assetRegistry;
        manager = config.roles.manager;
        keeper = config.roles.keeper;
        rebalanceCooldown = config.rebalanceCooldownSeconds;
        withdrawalCooldown = config.withdrawalCooldownSeconds;
        deploymentConfigHash = DeploymentTypes.hashVaultConfig(config);
    }

    function totalAssets() public view override returns (uint256) {
        return MockUSDC(asset).balanceOf(address(this));
    }

    function convertToAssets(uint256 shares) public view override returns (uint256 assets) {
        uint256 supply = totalSupply;
        if (supply == 0) return shares;
        return shares * totalAssets() / supply;
    }

    function deposit(uint256 assets, address receiver) external override returns (uint256 shares) {
        if (receiver == address(0)) revert InvalidReceiver();
        if (assets == 0) revert SharesRequired();
        uint256 assetsBefore = totalAssets();
        shares = totalSupply == 0 ? assets : assets * totalSupply / assetsBefore;
        if (shares == 0) revert SharesRequired();
        if (!MockUSDC(asset).transferFrom(msg.sender, address(this), assets)) revert TokenTransferFailed();
        totalSupply += shares;
        balanceOf[receiver] += shares;
    }

    function castLayerVote(uint64 epochId, uint8 layer, int16 biasBps) external override {
        if (layer >= 5) revert InvalidLayer();
        if (biasBps < -10_000 || biasBps > 10_000) revert BiasOutOfBounds();
        if (balanceOf[msg.sender] == 0) revert SharesRequired();
        layerVotes[epochId][msg.sender][layer] = biasBps;
    }

    function startRebalance(RebalancePlan calldata plan) external override {
        if (msg.sender != manager) revert Unauthorized(msg.sender);
        if (isRebalanceActive) revert ActiveRebalance();
        if (plan.deadline <= block.timestamp || plan.legs.length == 0 || plan.maxAttempts == 0) revert InvalidPlan();
        if (lastRebalanceCompletedAt != 0 && block.timestamp < uint256(lastRebalanceCompletedAt) + rebalanceCooldown) {
            revert RebalanceCooldownActive(uint256(lastRebalanceCompletedAt) + rebalanceCooldown);
        }

        lastRebalanceLegCount = plan.legs.length;
        lastRebalanceCancellationCount = plan.cancellations.length;
        isRebalanceActive = true;
        phase = plan.cancellations.length == 0 ? PHASE_PLACING_ORDERS : PHASE_CANCELING;
    }

    function advanceRebalance(uint8 actionBudget) external override {
        if (msg.sender != keeper) revert Unauthorized(msg.sender);
        if (!isRebalanceActive) revert NoActiveRebalance();
        if (actionBudget == 0) revert ActionBudgetRequired();

        if (phase == PHASE_CANCELING) {
            phase = PHASE_PLACING_ORDERS;
        } else if (phase == PHASE_PLACING_ORDERS) {
            phase = PHASE_CONFIRMING;
        } else {
            phase = 11;
            isRebalanceActive = false;
            lastRebalanceCompletedAt = uint48(block.timestamp);
            ++lastCompletedEpoch;
        }
    }

    function requestRedeem(uint256 shares, address receiver, address owner, uint256 minAssets, uint48 deadline)
        external
        override
        returns (uint256 requestId)
    {
        if (msg.sender != owner) revert Unauthorized(msg.sender);
        if (receiver == address(0)) revert InvalidReceiver();
        if (shares == 0) revert SharesRequired();
        if (balanceOf[owner] < shares) revert InsufficientShares();
        if (deadline < block.timestamp + withdrawalCooldown) revert InvalidWithdrawalDeadline();

        balanceOf[owner] -= shares;
        balanceOf[address(this)] += shares;
        requestId = nextRequestId++;
        _withdrawalRequests[requestId] = WithdrawalRequest({
            owner: owner,
            receiver: receiver,
            shares: shares,
            remainingShares: shares,
            minAssets: minAssets,
            remainingMinAssets: minAssets,
            claimableAssets: 0,
            requestedAt: uint48(block.timestamp),
            deadline: deadline,
            status: 1
        });
    }

    function claimWithdrawal(uint256 requestId) external override returns (uint256 assets) {
        WithdrawalRequest storage request = _withdrawalRequests[requestId];
        if (request.status != 1) revert WithdrawalNotPending();
        if (msg.sender != request.owner) revert Unauthorized(msg.sender);
        uint256 eligibleAt = uint256(request.requestedAt) + withdrawalCooldown;
        if (block.timestamp < eligibleAt) revert WithdrawalCooldownActive(eligibleAt);
        if (block.timestamp > request.deadline) revert ClaimDeadlineExpired();

        assets = convertToAssets(request.remainingShares);
        if (assets < request.remainingMinAssets) revert SlippageExceeded(assets, request.remainingMinAssets);
        uint256 shares = request.remainingShares;
        request.remainingShares = 0;
        request.remainingMinAssets = 0;
        request.claimableAssets = assets;
        request.status = 2;
        balanceOf[address(this)] -= shares;
        totalSupply -= shares;
        if (!MockUSDC(asset).transfer(request.receiver, assets)) revert TokenTransferFailed();
    }

    function withdrawalRequests(uint256 requestId)
        external
        view
        override
        returns (
            address owner,
            address receiver,
            uint256 shares,
            uint256 remainingShares,
            uint256 minAssets,
            uint256 remainingMinAssets,
            uint256 claimableAssets,
            uint48 deadline,
            uint8 status
        )
    {
        WithdrawalRequest storage request = _withdrawalRequests[requestId];
        return (
            request.owner,
            request.receiver,
            request.shares,
            request.remainingShares,
            request.minAssets,
            request.remainingMinAssets,
            request.claimableAssets,
            request.deadline,
            request.status
        );
    }
}
