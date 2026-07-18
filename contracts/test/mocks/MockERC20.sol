// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

contract MockERC20 {
    uint8 public immutable decimals;
    mapping(address => uint256) internal _balances;
    bool public balanceReadReverts;

    constructor(uint8 decimals_) {
        decimals = decimals_;
    }

    function setBalance(address account, uint256 amount) external {
        _balances[account] = amount;
    }

    function setBalanceReadReverts(bool value) external {
        balanceReadReverts = value;
    }

    function mint(address account, uint256 amount) external {
        _balances[account] += amount;
    }

    function burn(address account, uint256 amount) external {
        _balances[account] -= amount;
    }

    function balanceOf(address account) external view returns (uint256) {
        if (balanceReadReverts) revert("BALANCE_READ");
        return _balances[account];
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _balances[msg.sender] -= amount;
        _balances[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        _balances[from] -= amount;
        _balances[to] += amount;
        return true;
    }
}
