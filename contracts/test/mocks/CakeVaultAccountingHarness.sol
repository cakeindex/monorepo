// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { CakeVaultAccounting } from "../../src/CakeVaultAccounting.sol";
import { IHyperCoreEquitySource } from "../../src/interfaces/IHyperCoreEquitySource.sol";
import { IMarketRegistry } from "../../src/interfaces/IMarketRegistry.sol";

interface ITestAsset {
    function transfer(address to, uint256 amount) external returns (bool);

    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

contract CakeVaultAccountingHarness is CakeVaultAccounting {
    uint256 internal _supply;
    mapping(address => uint256) internal _balances;

    constructor(
        address asset_,
        IHyperCoreEquitySource equitySource_,
        IMarketRegistry marketRegistry_,
        uint64 coreUsdcToken_,
        uint8 coreUsdcDecimals_,
        uint64 maxSnapshotAge_
    )
        CakeVaultAccounting(
            asset_,
            equitySource_,
            marketRegistry_,
            coreUsdcToken_,
            coreUsdcDecimals_,
            maxSnapshotAge_
        )
    { }

    function totalSupply() public view override returns (uint256) {
        return _supply;
    }

    function balanceOf(address owner) public view override returns (uint256) {
        return _balances[owner];
    }

    function setSupply(uint256 supply_) external {
        _supply = supply_;
    }

    function setShareBalance(address owner, uint256 shares) external {
        _balances[owner] = shares;
    }

    function beginPendingSettlement(uint128 assets, SettlementDirection direction) external {
        _beginPendingSettlement(assets, direction);
    }

    function finalizePendingSettlementAndRefresh() external {
        _finalizePendingSettlementAndRefresh();
    }

    function setRewardLiability(uint128 liability) external {
        _setRewardLiability(liability);
    }

    function setOtherLiability(uint128 liability) external {
        _setOtherLiability(liability);
    }

    function invalidateAccounting() external {
        _invalidateAccounting();
    }

    function requireDepositAccounting(uint256 assets, uint256 shares) external view {
        _requireDepositAccounting(assets, shares);
    }

    function requireWithdrawalAccounting(uint256 shares, uint256 assets) external view {
        _requireWithdrawalAccounting(shares, assets);
    }

    function deposit(uint256 assets, address receiver) external returns (uint256 shares) {
        shares = previewDeposit(assets);
        _requireDepositAccounting(assets, shares);
        require(ITestAsset(asset()).transferFrom(msg.sender, address(this), assets));
        _supply += shares;
        _balances[receiver] += shares;
    }

    function redeem(uint256 shares, address receiver) external returns (uint256 assets) {
        assets = previewRedeem(shares);
        _requireWithdrawalAccounting(shares, assets);
        _balances[msg.sender] -= shares;
        _supply -= shares;
        require(ITestAsset(asset()).transfer(receiver, assets));
    }
}
