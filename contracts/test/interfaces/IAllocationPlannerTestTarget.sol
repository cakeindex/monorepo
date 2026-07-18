// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface IAllocationPlannerTestTarget {
    error InvalidWeightSum(uint256 sum);
    error InvalidCap(uint256 asset, uint256 cap);
    error InfeasibleConstraints();

    function plan(uint16[5] calldata current, uint16[5] calldata target, uint16[5] calldata riskCaps, uint16 maxMoveBps)
        external
        pure
        returns (uint16[5] memory planned, int16[5] memory deltas);
}
