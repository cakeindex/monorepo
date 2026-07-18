// SPDX-License-Identifier: MIT
pragma solidity ^0.8.19;

/// @title ICheckpointedShares
/// @notice Minimal ownership-checkpoint interface required by crowd voting.
/// @dev `getPastBalance` MUST report share ownership, not delegated voting power. Historical values MUST be
///      immutable once `timepoint < clock()`. These guarantees make a single share incapable of voting from both
///      sides of a post-checkpoint transfer in the same ballot scope.
interface ICheckpointedShares {
    /// @notice Returns the share token's current EIP-6372-style timepoint.
    function clock() external view returns (uint48);

    /// @notice Returns `account`'s owned shares at a completed historical timepoint.
    function getPastBalance(address account, uint48 timepoint) external view returns (uint256);

    /// @notice Returns total share supply at a completed historical timepoint.
    function getPastTotalSupply(uint48 timepoint) external view returns (uint256);
}

