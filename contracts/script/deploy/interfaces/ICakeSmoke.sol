// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface IERC20Smoke {
    function approve(address spender, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

interface ICakeVaultSmoke {
    function asset() external view returns (address);
    function balanceOf(address account) external view returns (uint256);
    function claimWithdrawal(uint256 requestId) external returns (uint256 assets);
    function convertToAssets(uint256 shares) external view returns (uint256 assets);
    function deposit(uint256 assets, address receiver) external returns (uint256 shares);
    function nextRequestId() external view returns (uint256);
    function requestRedeem(uint256 shares, address receiver, address owner, uint256 minAssets, uint48 deadline)
        external
        returns (uint256 requestId);
    function totalAssets() external view returns (uint256);
    function withdrawalRequests(uint256 requestId)
        external
        view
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
        );
}

interface ICrowdVotingSmoke {
    function castLayerVote(uint64 epochId, uint8 layer, int16 biasBps) external;
}

interface ICoreWriterRebalancerSmoke {
    struct LegInput {
        uint32 asset;
        int64 targetSzi;
        uint64 maxOrderSzi;
        uint64 toleranceSzi;
    }

    struct CancellationInput {
        uint32 asset;
        uint128 cloid;
    }

    struct RebalancePlan {
        uint64 deadline;
        uint32 retryDelayL1Blocks;
        uint16 maxSlippageBps;
        uint8 maxAttempts;
        uint8 confirmationL1Blocks;
        LegInput[] legs;
        CancellationInput[] cancellations;
    }

    function advanceRebalance(uint8 actionBudget) external;
    function lastCompletedEpoch() external view returns (uint64);
    function phase() external view returns (uint8);
    function isRebalanceActive() external view returns (bool);
    function startRebalance(RebalancePlan calldata plan) external;
}
