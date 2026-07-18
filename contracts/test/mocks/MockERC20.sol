// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

contract MockERC20 {
    string public name;
    string public symbol;
    uint8 public immutable decimals;
    uint256 public totalSupply;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    address public callbackTarget;
    bytes public callbackData;
    bool public callbackOnTransfer;
    bool public callbackOnTransferFrom;
    bool public callbackMustSucceed;
    bool public returnFalse;
    bool public revertTransfers;

    error InsufficientBalance();
    error InsufficientAllowance();
    error TransferConfiguredToRevert();
    error CallbackFailed(bytes returnData);

    event Transfer(address indexed from, address indexed to, uint256 amount);
    event Approval(address indexed owner, address indexed spender, uint256 amount);

    constructor(string memory name_, string memory symbol_, uint8 decimals_) {
        name = name_;
        symbol = symbol_;
        decimals = decimals_;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        if (revertTransfers) revert TransferConfiguredToRevert();
        if (returnFalse) return false;
        _transfer(msg.sender, to, amount);
        if (callbackOnTransfer) _callback();
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        if (revertTransfers) revert TransferConfiguredToRevert();
        if (returnFalse) return false;
        uint256 permitted = allowance[from][msg.sender];
        if (permitted != type(uint256).max) {
            if (permitted < amount) revert InsufficientAllowance();
            unchecked {
                allowance[from][msg.sender] = permitted - amount;
            }
        }
        _transfer(from, to, amount);
        if (callbackOnTransferFrom) _callback();
        return true;
    }

    function mint(address to, uint256 amount) external {
        totalSupply += amount;
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    function burn(address from, uint256 amount) external {
        uint256 balance = balanceOf[from];
        if (balance < amount) revert InsufficientBalance();
        unchecked {
            balanceOf[from] = balance - amount;
            totalSupply -= amount;
        }
        emit Transfer(from, address(0), amount);
    }

    function configureCallback(
        address target,
        bytes calldata data,
        bool onTransfer,
        bool onTransferFrom,
        bool mustSucceed
    ) external {
        callbackTarget = target;
        callbackData = data;
        callbackOnTransfer = onTransfer;
        callbackOnTransferFrom = onTransferFrom;
        callbackMustSucceed = mustSucceed;
    }

    function configureFailure(bool shouldReturnFalse, bool shouldRevert) external {
        returnFalse = shouldReturnFalse;
        revertTransfers = shouldRevert;
    }

    function _transfer(address from, address to, uint256 amount) private {
        uint256 balance = balanceOf[from];
        if (balance < amount) revert InsufficientBalance();
        unchecked {
            balanceOf[from] = balance - amount;
            balanceOf[to] += amount;
        }
        emit Transfer(from, to, amount);
    }

    function _callback() private {
        if (callbackTarget == address(0)) return;
        (bool ok, bytes memory returnData) = callbackTarget.call(callbackData);
        if (callbackMustSucceed && !ok) revert CallbackFailed(returnData);
    }
}

