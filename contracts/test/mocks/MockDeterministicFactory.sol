// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Test implementation of the canonical 0x4e59 raw `salt || initCode` interface.
contract MockDeterministicFactory {
    error InvalidCalldata();

    fallback() external payable {
        if (msg.data.length <= 32) revert InvalidCalldata();
        assembly ("memory-safe") {
            let salt := calldataload(0)
            let initCodeSize := sub(calldatasize(), 32)
            calldatacopy(0, 32, initCodeSize)
            let deployed := create2(callvalue(), 0, initCodeSize, salt)
            if iszero(deployed) { revert(0, 0) }
            mstore(0, deployed)
            return(0, 32)
        }
    }
}

contract MockConstructedContract {
    uint256 public immutable seed;

    constructor(uint256 seed_) {
        seed = seed_;
    }
}
