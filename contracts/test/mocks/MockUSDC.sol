// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { IERC20Metadata } from "../../src/interfaces/IERC20Metadata.sol";

contract MockUSDC is IERC20Metadata {
    string public name = "Mock USDC";
    string public symbol = "USDC";
    uint8 public immutable override decimals;

    uint256 public override totalSupply;
    mapping(address account => uint256) public override balanceOf;
    mapping(address account => mapping(address spender => uint256)) public override allowance;

    uint16 public feeBasisPoints;
    address public callbackTarget;
    bytes public callbackData;
    bool public callbackOnTransferFrom;
    bool public callbackOnTransfer;
    bool public lastCallbackSucceeded;

    constructor(uint8 decimals_) {
        decimals = decimals_;
    }

    function mint(address to, uint256 value) external {
        totalSupply += value;
        balanceOf[to] += value;
        emit Transfer(address(0), to, value);
    }

    function setFeeBasisPoints(uint16 newFeeBasisPoints) external {
        require(newFeeBasisPoints <= 10_000, "fee");
        feeBasisPoints = newFeeBasisPoints;
    }

    function setCallback(address target, bytes calldata data, bool onTransferFrom, bool onTransfer)
        external
    {
        callbackTarget = target;
        callbackData = data;
        callbackOnTransferFrom = onTransferFrom;
        callbackOnTransfer = onTransfer;
        lastCallbackSucceeded = false;
    }

    function approve(address spender, uint256 value) external override returns (bool) {
        allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }

    function transfer(address to, uint256 value) external override returns (bool) {
        _transfer(msg.sender, to, value);
        if (callbackOnTransfer && callbackTarget != address(0)) _callback();
        return true;
    }

    function transferFrom(address from, address to, uint256 value)
        external
        override
        returns (bool)
    {
        uint256 permitted = allowance[from][msg.sender];
        if (permitted != type(uint256).max) {
            require(permitted >= value, "allowance");
            allowance[from][msg.sender] = permitted - value;
            emit Approval(from, msg.sender, allowance[from][msg.sender]);
        }
        _transfer(from, to, value);
        if (callbackOnTransferFrom && callbackTarget != address(0)) _callback();
        return true;
    }

    function _transfer(address from, address to, uint256 value) internal {
        require(to != address(0), "zero");
        uint256 available = balanceOf[from];
        require(available >= value, "balance");
        uint256 fee = value * feeBasisPoints / 10_000;
        uint256 received = value - fee;
        balanceOf[from] = available - value;
        balanceOf[to] += received;
        emit Transfer(from, to, received);
        if (fee != 0) {
            totalSupply -= fee;
            emit Transfer(from, address(0), fee);
        }
    }

    function _callback() internal {
        (lastCallbackSucceeded,) = callbackTarget.call(callbackData);
    }
}

