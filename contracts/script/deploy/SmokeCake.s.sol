// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { ScriptBase } from "./ScriptBase.sol";
import {
    ICakeVaultSmoke,
    ICoreWriterRebalancerSmoke,
    ICrowdVotingSmoke,
    IERC20Smoke
} from "./interfaces/ICakeSmoke.sol";

/// @notice Resumable chain-998 smoke phases. Each invocation sends at most the bounded phase actions.
/// @dev The testnet manifest currently blocks real deployment because it lacks 23 canonical markets; this script is
/// ready for use only after a reviewed parity snapshot flips that gate.
contract SmokeCake is ScriptBase {
    uint256 private constant TESTNET_CHAIN_ID = 998;
    uint8 private constant REBALANCE_PHASE_IDLE = 0;
    uint8 private constant REBALANCE_PHASE_FAILED = 10;
    uint8 private constant REBALANCE_PHASE_COMPLETED = 11;

    error AccountingReadFailed();
    error ActivationEvidenceMismatch();
    error AlreadyRequestedOrInsufficientShares(uint256 available, uint256 requested);
    error InvalidSmokeInput(bytes32 field);
    error NotClaimable(uint256 requestId, uint8 status);
    error UnsupportedSmokeChain(uint256 chainId);
    error UnknownSmokePhase(string phase);

    function run() external {
        if (block.chainid != TESTNET_CHAIN_ID) revert UnsupportedSmokeChain(block.chainid);
        address vaultAddress = vm.envAddress("CAKE_VAULT");
        address actor = vm.envAddress("CAKE_SMOKE_ACTOR");
        _requireActivationEvidence(vaultAddress);

        string memory phaseName = vm.envString("CAKE_SMOKE_PHASE");
        bytes32 selected = keccak256(bytes(phaseName));
        if (selected == keccak256("deposit-vote")) {
            _depositAndVote(ICakeVaultSmoke(vaultAddress), actor);
        } else if (selected == keccak256("rebalance")) {
            _rebalance(actor);
        } else if (selected == keccak256("request-withdrawal")) {
            _requestWithdrawal(ICakeVaultSmoke(vaultAddress), actor);
        } else if (selected == keccak256("claim")) {
            _claim(ICakeVaultSmoke(vaultAddress), actor);
        } else {
            revert UnknownSmokePhase(phaseName);
        }
    }

    function _depositAndVote(ICakeVaultSmoke vault, address actor) private {
        uint256 amount = vm.envUint("CAKE_SMOKE_DEPOSIT_ASSETS");
        if (amount == 0) revert InvalidSmokeInput("depositAssets");
        uint256 voteEpoch = vm.envUint("CAKE_SMOKE_VOTE_EPOCH");
        uint256 voteLayer = vm.envUint("CAKE_SMOKE_VOTE_LAYER");
        int256 voteBias = vm.envInt("CAKE_SMOKE_VOTE_BIAS_BPS");
        if (voteEpoch > type(uint64).max) revert InvalidSmokeInput("voteEpoch");
        if (voteLayer > 4) revert InvalidSmokeInput("voteLayer");
        if (voteBias < type(int16).min || voteBias > type(int16).max) {
            revert InvalidSmokeInput("voteBiasBps");
        }
        // Bounds for each narrowing conversion are checked immediately above.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 checkedVoteEpoch = uint64(voteEpoch);
        // forge-lint: disable-next-line(unsafe-typecast)
        uint8 checkedVoteLayer = uint8(voteLayer);
        // forge-lint: disable-next-line(unsafe-typecast)
        int16 checkedVoteBias = int16(voteBias);
        vm.startBroadcast(actor);
        IERC20Smoke token = IERC20Smoke(vault.asset());
        if (!token.approve(address(vault), amount)) revert InvalidSmokeInput("approval");
        uint256 mintedShares = vault.deposit(amount, actor);
        ICrowdVotingSmoke(vm.envAddress("CAKE_VOTING"))
            .castLayerVote(checkedVoteEpoch, checkedVoteLayer, checkedVoteBias);
        vm.stopBroadcast();

        uint256 sharesAfter = vault.balanceOf(actor);
        uint256 totalAssets = vault.totalAssets();
        if (sharesAfter == 0 || totalAssets == 0 || vault.convertToAssets(sharesAfter) == 0) {
            revert AccountingReadFailed();
        }
        _writeEvidence("deposit-vote", "deposit-and-vote", address(vault), true, mintedShares, totalAssets);
    }

    function _rebalance(address actor) private {
        ICoreWriterRebalancerSmoke rebalancer = ICoreWriterRebalancerSmoke(vm.envAddress("CAKE_REBALANCER"));
        uint8 phaseBefore = rebalancer.phase();
        uint64 lastCompletedEpoch = rebalancer.lastCompletedEpoch();
        if (phaseBefore == REBALANCE_PHASE_FAILED) revert InvalidSmokeInput("failedRebalance");
        if (phaseBefore == REBALANCE_PHASE_COMPLETED) {
            if (rebalancer.isRebalanceActive()) revert InvalidSmokeInput("completedRebalanceStillActive");
            _writeEvidence(
                "rebalance", "already-complete", vm.envAddress("CAKE_VAULT"), false, phaseBefore, lastCompletedEpoch
            );
            return;
        }

        bool started;
        vm.startBroadcast(actor);
        if (phaseBefore == REBALANCE_PHASE_IDLE) {
            ICoreWriterRebalancerSmoke.LegInput[] memory legs = new ICoreWriterRebalancerSmoke.LegInput[](1);
            int256 target = vm.envInt("CAKE_SMOKE_TARGET_SZI");
            uint256 asset = vm.envUint("CAKE_SMOKE_REBALANCE_ASSET");
            uint256 maxOrderSzi = vm.envUint("CAKE_SMOKE_MAX_ORDER_SZI");
            uint256 toleranceSzi = vm.envUint("CAKE_SMOKE_TOLERANCE_SZI");
            if (target < type(int64).min || target > type(int64).max) {
                revert InvalidSmokeInput("targetSzi");
            }
            if (asset > type(uint32).max) revert InvalidSmokeInput("rebalanceAsset");
            if (maxOrderSzi == 0 || maxOrderSzi > type(uint64).max) {
                revert InvalidSmokeInput("maxOrderSzi");
            }
            if (toleranceSzi > type(uint64).max) revert InvalidSmokeInput("toleranceSzi");
            if (block.timestamp > type(uint64).max - 12 hours) revert InvalidSmokeInput("deadline");
            // Bounds for each narrowing conversion are checked immediately above.
            // forge-lint: disable-next-line(unsafe-typecast)
            uint32 checkedAsset = uint32(asset);
            // forge-lint: disable-next-line(unsafe-typecast)
            int64 checkedTarget = int64(target);
            // forge-lint: disable-next-line(unsafe-typecast)
            uint64 checkedMaxOrderSzi = uint64(maxOrderSzi);
            // forge-lint: disable-next-line(unsafe-typecast)
            uint64 checkedToleranceSzi = uint64(toleranceSzi);
            legs[0] = ICoreWriterRebalancerSmoke.LegInput({
                asset: checkedAsset,
                targetSzi: checkedTarget,
                maxOrderSzi: checkedMaxOrderSzi,
                toleranceSzi: checkedToleranceSzi
            });
            ICoreWriterRebalancerSmoke.CancellationInput[] memory cancellations =
                new ICoreWriterRebalancerSmoke.CancellationInput[](0);
            rebalancer.startRebalance(
                ICoreWriterRebalancerSmoke.RebalancePlan({
                    deadline: uint64(block.timestamp + 12 hours),
                    retryDelayL1Blocks: 5,
                    maxSlippageBps: 100,
                    maxAttempts: 2,
                    confirmationL1Blocks: 5,
                    legs: legs,
                    cancellations: cancellations
                })
            );
            started = true;
        } else {
            rebalancer.advanceRebalance(1);
        }
        vm.stopBroadcast();
        uint8 phaseAfter = rebalancer.phase();
        if (phaseAfter == REBALANCE_PHASE_FAILED) revert InvalidSmokeInput("failedRebalance");
        if (phaseAfter == REBALANCE_PHASE_COMPLETED && rebalancer.isRebalanceActive()) {
            revert InvalidSmokeInput("completedRebalanceStillActive");
        }
        _writeEvidence(
            "rebalance",
            started ? "start" : "advance",
            vm.envAddress("CAKE_VAULT"),
            true,
            phaseAfter,
            rebalancer.lastCompletedEpoch()
        );
    }

    function _requestWithdrawal(ICakeVaultSmoke vault, address actor) private {
        uint256 shares = vm.envUint("CAKE_SMOKE_WITHDRAWAL_SHARES");
        uint256 expectedRequestId = vm.envUint("CAKE_SMOKE_REQUEST_ID");
        uint256 nextRequestId = vault.nextRequestId();
        if (nextRequestId > expectedRequestId) {
            (address owner, address receiver, uint256 existingShares,,,,,,) =
                vault.withdrawalRequests(expectedRequestId);
            if (owner != actor || receiver != actor || existingShares != shares) {
                revert InvalidSmokeInput("existingRequest");
            }
            _writeEvidence("request-withdrawal", "already-requested", address(vault), false, expectedRequestId, shares);
            return;
        }
        if (nextRequestId < expectedRequestId) revert InvalidSmokeInput("requestSequence");
        uint256 available = vault.balanceOf(actor);
        uint256 deadlineSeconds = vm.envOr("CAKE_SMOKE_WITHDRAWAL_DEADLINE_SECONDS", uint256(3 days));
        if (shares == 0) revert InvalidSmokeInput("withdrawalShares");
        if (available < shares) revert AlreadyRequestedOrInsufficientShares(available, shares);
        if (deadlineSeconds < 24 hours || deadlineSeconds > 7 days) {
            revert InvalidSmokeInput("withdrawalDeadlineSeconds");
        }
        if (block.timestamp > type(uint48).max - deadlineSeconds) revert InvalidSmokeInput("withdrawalDeadline");
        // The timestamp sum is checked against uint48 above.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint48 checkedDeadline = uint48(block.timestamp + deadlineSeconds);

        vm.startBroadcast(actor);
        uint256 requestId = vault.requestRedeem(
            shares, actor, actor, vm.envUint("CAKE_SMOKE_MIN_WITHDRAWAL_ASSETS"), checkedDeadline
        );
        vm.stopBroadcast();
        if (requestId != expectedRequestId) revert InvalidSmokeInput("requestId");
        _writeEvidence("request-withdrawal", "request", address(vault), true, requestId, shares);
    }

    function _claim(ICakeVaultSmoke vault, address actor) private {
        uint256 requestId = vm.envUint("CAKE_SMOKE_REQUEST_ID");
        (,,,,,, uint256 claimableAssets,, uint8 status) = vault.withdrawalRequests(requestId);
        uint256 claimedStatus = vm.envUint("CAKE_SMOKE_CLAIMED_STATUS");
        if (claimedStatus > type(uint8).max) revert InvalidSmokeInput("claimedStatus");
        // The enum value is owned by the withdrawal implementation; its width is checked above.
        // forge-lint: disable-next-line(unsafe-typecast)
        if (status == uint8(claimedStatus)) {
            _writeEvidence("claim", "already-claimed", address(vault), false, requestId, 0);
            return;
        }
        if (claimableAssets == 0) revert NotClaimable(requestId, status);
        vm.startBroadcast(actor);
        uint256 claimed = vault.claimWithdrawal(requestId);
        vm.stopBroadcast();
        if (claimed == 0) revert NotClaimable(requestId, status);
        _writeEvidence("claim", "claim", address(vault), true, requestId, claimed);
    }

    function _requireActivationEvidence(address vault) private view {
        // forge-lint: disable-next-line(unsafe-cheatcode)
        string memory json = vm.readFile(vm.envString("CAKE_ACTIVATION_EVIDENCE"));
        if (
            !vm.parseJsonBool(json, ".active") || vm.parseJsonUint(json, ".chainId") != TESTNET_CHAIN_ID
                || vm.parseJsonAddress(json, ".vault") != vault
        ) revert ActivationEvidenceMismatch();
    }

    function _writeEvidence(
        string memory phase,
        string memory operation,
        address vault,
        bool transactionSent,
        uint256 resultA,
        uint256 resultB
    ) private {
        string memory objectKey = "cakeSmokeEvidence";
        vm.serializeUint(objectKey, "schemaVersion", 1);
        vm.serializeString(objectKey, "network", "hyperevm-testnet");
        vm.serializeUint(objectKey, "chainId", TESTNET_CHAIN_ID);
        vm.serializeAddress(objectKey, "vault", vault);
        vm.serializeAddress(objectKey, "actor", vm.envAddress("CAKE_SMOKE_ACTOR"));
        vm.serializeAddress(objectKey, "voting", vm.envAddress("CAKE_VOTING"));
        vm.serializeAddress(objectKey, "rebalancer", vm.envAddress("CAKE_REBALANCER"));
        vm.serializeString(objectKey, "phase", phase);
        vm.serializeString(objectKey, "operation", operation);
        vm.serializeBool(objectKey, "transactionSent", transactionSent);
        vm.serializeUint(objectKey, "resultA", resultA);
        vm.serializeUint(objectKey, "resultB", resultB);
        string memory json = vm.serializeBool(objectKey, "passed", true);
        string memory evidencePath =
            vm.envOr("CAKE_SMOKE_EVIDENCE", string.concat("deployments/staging/smoke-", phase, ".json"));
        if (vm.exists(evidencePath)) revert InvalidSmokeInput("evidenceExists");
        vm.writeJson(json, evidencePath);
    }
}
