// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @dev Foundry discovers these public getters when selecting invariant targets.
abstract contract InvariantTarget {
    struct FuzzSelector {
        address addr;
        bytes4[] selectors;
    }

    address[] private _targetedContracts;
    FuzzSelector[] private _targetedSelectors;

    function targetContracts() public view returns (address[] memory) {
        return _targetedContracts;
    }

    function targetSelectors() public view returns (FuzzSelector[] memory) {
        return _targetedSelectors;
    }

    function _targetContract(address target) internal {
        _targetedContracts.push(target);
    }

    function _targetSelector(FuzzSelector memory selector) internal {
        _targetedSelectors.push(selector);
    }
}
