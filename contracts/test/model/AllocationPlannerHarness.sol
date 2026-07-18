// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

contract AllocationPlannerHarness {
    uint256 internal constant ASSET_COUNT = 5;
    uint16 public constant WEIGHT_SCALE = 10_000;

    error InvalidWeightSum(uint256 sum);
    error InvalidCap(uint256 asset, uint256 cap);
    error InfeasibleConstraints();

    /// @notice Produces a deterministic feasible allocation nearest to the proposed target.
    /// @dev Each output is bounded by its risk cap and by maxMoveBps from current allocation.
    function plan(uint16[5] calldata current, uint16[5] calldata target, uint16[5] calldata riskCaps, uint16 maxMoveBps)
        external
        pure
        returns (uint16[5] memory planned, int16[5] memory deltas)
    {
        uint256 currentSum;
        uint256 targetSum;
        uint256 lowerSum;
        uint256 upperSum;
        uint16[5] memory lower;
        uint16[5] memory upper;

        for (uint256 i; i < ASSET_COUNT; ++i) {
            currentSum += current[i];
            targetSum += target[i];
            if (riskCaps[i] > WEIGHT_SCALE) revert InvalidCap(i, riskCaps[i]);

            lower[i] = current[i] > maxMoveBps ? current[i] - maxMoveBps : 0;
            uint256 unconstrainedUpper = uint256(current[i]) + maxMoveBps;
            if (unconstrainedUpper > WEIGHT_SCALE) unconstrainedUpper = WEIGHT_SCALE;
            upper[i] = uint16(unconstrainedUpper < riskCaps[i] ? unconstrainedUpper : riskCaps[i]);
            if (lower[i] > upper[i]) revert InfeasibleConstraints();
            lowerSum += lower[i];
            upperSum += upper[i];
        }

        if (currentSum != WEIGHT_SCALE) revert InvalidWeightSum(currentSum);
        if (targetSum != WEIGHT_SCALE) revert InvalidWeightSum(targetSum);
        if (lowerSum > WEIGHT_SCALE || upperSum < WEIGHT_SCALE) revert InfeasibleConstraints();

        uint256 plannedSum;
        for (uint256 i; i < ASSET_COUNT; ++i) {
            uint16 candidate = target[i];
            if (candidate < lower[i]) candidate = lower[i];
            if (candidate > upper[i]) candidate = upper[i];
            planned[i] = candidate;
            plannedSum += candidate;
        }

        if (plannedSum < WEIGHT_SCALE) {
            uint256 missing = WEIGHT_SCALE - plannedSum;
            for (uint256 i; i < ASSET_COUNT && missing != 0; ++i) {
                uint256 room = upper[i] - planned[i];
                uint256 addition = room < missing ? room : missing;
                planned[i] += uint16(addition);
                missing -= addition;
            }
            if (missing != 0) revert InfeasibleConstraints();
        } else if (plannedSum > WEIGHT_SCALE) {
            uint256 excess = plannedSum - WEIGHT_SCALE;
            for (uint256 reverseIndex = ASSET_COUNT; reverseIndex != 0 && excess != 0;) {
                unchecked {
                    --reverseIndex;
                }
                uint256 room = planned[reverseIndex] - lower[reverseIndex];
                uint256 subtraction = room < excess ? room : excess;
                planned[reverseIndex] -= uint16(subtraction);
                excess -= subtraction;
            }
            if (excess != 0) revert InfeasibleConstraints();
        }

        for (uint256 i; i < ASSET_COUNT; ++i) {
            int256 delta = int256(uint256(planned[i])) - int256(uint256(current[i]));
            deltas[i] = int16(delta);
        }
    }
}
