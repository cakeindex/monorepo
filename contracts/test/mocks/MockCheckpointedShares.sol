// SPDX-License-Identifier: MIT
pragma solidity ^0.8.19;

import { ICheckpointedShares } from "../../src/interfaces/ICheckpointedShares.sol";

/// @dev Test-only ownership checkpoint token. Values written at a timepoint replace that timepoint's prior value.
contract MockCheckpointedShares is ICheckpointedShares {
    struct Checkpoint {
        uint48 timepoint;
        uint256 value;
    }

    uint48 private _clock;
    uint256 public totalSupply;
    mapping(address account => uint256) public balanceOf;
    mapping(address account => Checkpoint[]) private _balanceCheckpoints;
    Checkpoint[] private _supplyCheckpoints;

    error ClockMustIncrease(uint48 currentClock, uint48 requestedClock);
    error TimepointNotPast(uint48 timepoint, uint48 currentClock);
    error ZeroAddress();
    error InsufficientBalance(address account, uint256 balance, uint256 requested);

    constructor(uint48 initialClock) {
        _clock = initialClock;
    }

    function clock() external view override returns (uint48) {
        return _clock;
    }

    function setClock(uint48 newClock) external {
        if (newClock <= _clock) revert ClockMustIncrease(_clock, newClock);
        _clock = newClock;
    }

    function mint(address account, uint256 amount) external {
        if (account == address(0)) revert ZeroAddress();
        balanceOf[account] += amount;
        totalSupply += amount;
        _write(_balanceCheckpoints[account], balanceOf[account]);
        _write(_supplyCheckpoints, totalSupply);
    }

    function burn(address account, uint256 amount) external {
        uint256 balance = balanceOf[account];
        if (amount > balance) revert InsufficientBalance(account, balance, amount);
        balanceOf[account] = balance - amount;
        totalSupply -= amount;
        _write(_balanceCheckpoints[account], balanceOf[account]);
        _write(_supplyCheckpoints, totalSupply);
    }

    function transfer(address from, address to, uint256 amount) external {
        if (to == address(0)) revert ZeroAddress();
        uint256 balance = balanceOf[from];
        if (amount > balance) revert InsufficientBalance(from, balance, amount);
        balanceOf[from] = balance - amount;
        balanceOf[to] += amount;
        _write(_balanceCheckpoints[from], balanceOf[from]);
        _write(_balanceCheckpoints[to], balanceOf[to]);
    }

    function getPastBalance(address account, uint48 timepoint) external view override returns (uint256) {
        _checkPast(timepoint);
        return _lookup(_balanceCheckpoints[account], timepoint);
    }

    function getPastTotalSupply(uint48 timepoint) external view override returns (uint256) {
        _checkPast(timepoint);
        return _lookup(_supplyCheckpoints, timepoint);
    }

    function _checkPast(uint48 timepoint) internal view {
        if (timepoint >= _clock) revert TimepointNotPast(timepoint, _clock);
    }

    function _write(Checkpoint[] storage checkpoints, uint256 value) internal {
        uint256 length = checkpoints.length;
        if (length != 0 && checkpoints[length - 1].timepoint == _clock) {
            checkpoints[length - 1].value = value;
        } else {
            checkpoints.push(Checkpoint({ timepoint: _clock, value: value }));
        }
    }

    function _lookup(Checkpoint[] storage checkpoints, uint48 timepoint) internal view returns (uint256) {
        uint256 low;
        uint256 high = checkpoints.length;
        while (low < high) {
            uint256 mid = (low + high) / 2;
            if (checkpoints[mid].timepoint > timepoint) {
                high = mid;
            } else {
                low = mid + 1;
            }
        }
        return high == 0 ? 0 : checkpoints[high - 1].value;
    }
}

