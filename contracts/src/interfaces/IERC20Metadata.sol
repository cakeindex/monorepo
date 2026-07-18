// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @dev The subset of ERC-20 metadata and balance accounting used by CAKE accounting.
interface IERC20Metadata {
    function balanceOf(address account) external view returns (uint256);

    function decimals() external view returns (uint8);
}

