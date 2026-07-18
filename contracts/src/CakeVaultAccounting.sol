// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { IERC20 } from "./interfaces/IERC20.sol";
import { IERC20Metadata } from "./interfaces/IERC20Metadata.sol";
import { IHyperCoreEquitySource } from "./interfaces/IHyperCoreEquitySource.sol";
import { IMarketRegistry } from "./interfaces/IMarketRegistry.sol";
import { FullMath } from "./libraries/FullMath.sol";

/// @notice Conservative equity accounting and ERC-4626 conversion math for CAKE.
/// @dev This module intentionally does not implement ERC-20 transfers or ERC-4626 lifecycle
/// methods. The issue #7 vault inherits it, implements totalSupply/balanceOf, and calls the
/// accounting guards before moving assets or shares.
abstract contract CakeVaultAccounting {
    using FullMath for uint256;

    uint8 public constant ASSET_DECIMALS = 6;
    uint8 public constant SHARE_DECIMALS = 18;
    uint256 public constant VIRTUAL_ASSETS = 1;
    uint256 public constant VIRTUAL_SHARES = 1e12;
    uint256 public constant MAX_MARKETS = 68;
    uint256 public constant MIN_REFRESH_GAS = 10_000_000;

    /// @dev Keeps `totalAssets() + VIRTUAL_ASSETS` representable for conversion math. Reaching
    /// this bound is economically impossible for USDC; the one-atom cap is conservative.
    uint256 internal constant MAX_ACCOUNTED_ASSETS = type(uint256).max - VIRTUAL_ASSETS;

    enum SettlementDirection {
        None,
        EvmToCore,
        CoreToEvm
    }

    struct RemoteSnapshot {
        /// @dev HyperCore spot USDC plus every registered perp-Dex accountValue, in USDC-6.
        int256 equity;
        uint64 l1Block;
        uint64 observedAt;
        uint64 registryVersion;
        uint64 accountingNonce;
        uint16 marketCount;
        uint16 perpDexCount;
        bytes32 registryHash;
        bytes32 positionsDigest;
        bool initialized;
    }

    struct RemoteRead {
        int256 equity;
        uint64 l1Block;
        uint64 registryVersion;
        uint16 marketCount;
        uint16 perpDexCount;
        bytes32 registryHash;
        bytes32 positionsDigest;
    }

    error ZeroAddress();
    error AddressHasNoCode(address target);
    error UnsupportedAssetDecimals(uint256 actual);
    error UnsupportedCoreSpotDecimals(uint8 actual);
    error InvalidMaxSnapshotAge();
    error InsufficientRefreshGas(uint256 available, uint256 required);
    error OnlySelf();
    error TooManyMarkets(uint256 count);
    error TooManyPerpDexes(uint256 count);
    error DuplicateMarket(uint32 assetId);
    error DuplicatePerpDex(uint32 perpDexIndex);
    error UnknownPerpDex(uint32 perpDexIndex);
    error InvalidSizeDecimals(uint32 assetId, uint8 szDecimals);
    error InvalidMarkPrice(uint32 assetId);
    error InvalidSpotBalance(uint64 total, uint64 hold);
    error EquityParityMismatch(uint32 perpDexIndex, int256 expected, int256 actual);
    error InconsistentL1Block(uint64 beforeRead, uint64 afterRead);
    error InvalidL1Block();
    error RegistryChangedDuringRead();
    error L1BlockRegression(uint64 previousBlock, uint64 nextBlock);
    error TimestampOverflow();
    error AccountingNonceOverflow();
    error PendingSettlementExists();
    error NoPendingSettlement();
    error InvalidSettlementDirection();
    error PendingSettlementRefreshFailed();
    error AccountingUnavailable();
    error InsolventVault();
    error ZeroShares();
    error ZeroAssets();
    error DepositLimitExceeded(uint256 assets, uint256 shares);
    error WithdrawalLimitExceeded(uint256 assets, uint256 liquidAssets);
    error ShareSupplyOverflow();

    event AccountingRefreshed(
        int256 remoteEquity,
        uint64 indexed l1Block,
        uint64 indexed registryVersion,
        uint64 indexed accountingNonce,
        bytes32 positionsDigest
    );
    event AccountingRefreshFailed(bytes32 indexed reasonHash);
    event AccountingInvalidated(uint64 indexed accountingNonce);
    event PendingSettlementStarted(uint128 assets, SettlementDirection indexed direction);
    event PendingSettlementFinalized(uint128 assets, SettlementDirection indexed direction);
    event RewardLiabilityUpdated(uint128 previousLiability, uint128 newLiability);
    event OtherLiabilityUpdated(uint128 previousLiability, uint128 newLiability);

    address private immutable _asset;
    IHyperCoreEquitySource public immutable equitySource;
    IMarketRegistry public immutable marketRegistry;
    uint64 public immutable coreUsdcToken;
    uint64 public immutable maxSnapshotAge;
    uint8 public immutable coreUsdcDecimals;

    /// @notice Assets proven debited from one owned bucket but not yet credited to another.
    /// @dev Requested actions are not pending assets. The integration must clear an amount before
    /// a destination bucket containing it is accepted into a refreshed snapshot.
    uint128 public pendingSettlementAssets;
    SettlementDirection public pendingSettlementDirection;

    /// @notice Separately claimable rewards whose backing is already in an owned asset bucket.
    uint128 public rewardLiability;

    /// @notice Other senior claims backed by assets included in total owned equity.
    uint128 public otherLiability;

    uint64 public accountingNonce;
    uint64 public lastRefreshAttempt;
    bool public sourceAvailable;
    bytes32 public lastRefreshFailure;

    RemoteSnapshot internal _remoteSnapshot;

    constructor(
        address asset_,
        IHyperCoreEquitySource equitySource_,
        IMarketRegistry marketRegistry_,
        uint64 coreUsdcToken_,
        uint8 coreUsdcDecimals_,
        uint64 maxSnapshotAge_
    ) {
        if (
            asset_ == address(0) || address(equitySource_) == address(0)
                || address(marketRegistry_) == address(0)
        ) revert ZeroAddress();
        if (asset_.code.length == 0) revert AddressHasNoCode(asset_);
        if (address(equitySource_).code.length == 0) {
            revert AddressHasNoCode(address(equitySource_));
        }
        if (address(marketRegistry_).code.length == 0) {
            revert AddressHasNoCode(address(marketRegistry_));
        }
        if (maxSnapshotAge_ == 0) revert InvalidMaxSnapshotAge();
        if (coreUsdcDecimals_ < ASSET_DECIMALS || coreUsdcDecimals_ > 18) {
            revert UnsupportedCoreSpotDecimals(coreUsdcDecimals_);
        }

        (bool ok, bytes memory data) =
            asset_.staticcall(abi.encodeCall(IERC20Metadata.decimals, ()));
        if (!ok || data.length != 32) revert UnsupportedAssetDecimals(type(uint256).max);
        uint256 assetDecimals_ = abi.decode(data, (uint256));
        if (assetDecimals_ != ASSET_DECIMALS) revert UnsupportedAssetDecimals(assetDecimals_);

        _asset = asset_;
        equitySource = equitySource_;
        marketRegistry = marketRegistry_;
        coreUsdcToken = coreUsdcToken_;
        coreUsdcDecimals = coreUsdcDecimals_;
        maxSnapshotAge = maxSnapshotAge_;
    }

    /// @notice ERC-4626 underlying asset.
    function asset() public view returns (address) {
        return _asset;
    }

    /// @notice ERC-20 supply hook implemented by the parent share token.
    function totalSupply() public view virtual returns (uint256);

    /// @notice ERC-20 balance hook implemented by the parent share token.
    function balanceOf(address owner) public view virtual returns (uint256);

    function remoteSnapshot() external view returns (RemoteSnapshot memory) {
        return _remoteSnapshot;
    }

    /// @notice Current conservative vault equity in USDC atomic units.
    /// @dev This is O(1), never calls HyperCore, and does not revert on a failed ERC-20 balance
    /// read. Failed balance reads exclude idle assets and make accountingHealthy() false.
    ///
    /// Bucket rules:
    /// - live EVM USDC is included exactly once;
    /// - cached HyperCore spot `total` includes `hold`, so hold is never added separately;
    /// - cached accountValue already includes collateral, realized/funding PnL and marked
    ///   positions, so rawUsd/entryNtl/unrealized PnL are never added separately;
    /// - only proven source-debited settlement assets are additive;
    /// - reward and other liabilities are subtracted only when their backing is in an owned bucket.
    function totalAssets() public view returns (uint256) {
        (, uint256 idleAssets, int256 adjustment) = _accountingComponents();

        if (adjustment < 0) {
            uint256 deficit = uint256(-adjustment);
            return idleAssets <= deficit ? 0 : idleAssets - deficit;
        }

        uint256 addition = uint256(adjustment);
        if (idleAssets >= MAX_ACCOUNTED_ASSETS) return MAX_ACCOUNTED_ASSETS;
        if (addition > MAX_ACCOUNTED_ASSETS - idleAssets) return MAX_ACCOUNTED_ASSETS;
        return idleAssets + addition;
    }

    /// @notice Whether a state-changing ERC-4626 operation may use the cached equity.
    /// @dev A stale, failed, uninitialized, or config-mismatched snapshot closes operations, while
    /// totalAssets and conversions continue returning the last-good conservative view.
    function accountingHealthy() public view returns (bool) {
        RemoteSnapshot memory snapshot = _remoteSnapshot;
        if (!snapshot.initialized || !sourceAvailable) return false;
        if (pendingSettlementDirection != SettlementDirection.None) return false;
        if (snapshot.accountingNonce != accountingNonce) return false;
        if (snapshot.observedAt > block.timestamp) return false;
        if (block.timestamp - snapshot.observedAt > maxSnapshotAge) return false;

        (bool balanceOk,) = _tryAssetBalance();
        if (!balanceOk) return false;

        (bool registryOk, uint64 registryVersion_, bytes32 registryHash_) = _tryRegistryMetadata();
        return registryOk && registryVersion_ == snapshot.registryVersion
            && registryHash_ == snapshot.registryHash;
    }

    /// @notice Refreshes and atomically caches a fully audited HyperCore equity read.
    /// @dev Any revert, malformed response, parity mismatch, or registry race keeps the last-good
    /// snapshot unchanged and closes operations until a successful refresh. A high entry gas floor
    /// prevents callers from intentionally starving the child scan while leaving gas for `catch`.
    function refreshAccounting() external returns (bool refreshed) {
        if (pendingSettlementDirection != SettlementDirection.None) return false;
        return _refreshAccounting();
    }

    function _refreshAccounting() internal returns (bool refreshed) {
        if (gasleft() < MIN_REFRESH_GAS) {
            revert InsufficientRefreshGas(gasleft(), MIN_REFRESH_GAS);
        }
        if (block.timestamp > type(uint64).max) revert TimestampOverflow();
        lastRefreshAttempt = uint64(block.timestamp);

        try this.auditRemoteEquity() returns (RemoteRead memory next) {
            RemoteSnapshot memory previous = _remoteSnapshot;
            if (previous.initialized && next.l1Block < previous.l1Block) {
                sourceAvailable = false;
                bytes memory reason = abi.encodeWithSelector(
                    L1BlockRegression.selector, previous.l1Block, next.l1Block
                );
                lastRefreshFailure = keccak256(reason);
                emit AccountingRefreshFailed(lastRefreshFailure);
                return false;
            }

            _remoteSnapshot = RemoteSnapshot({
                equity: next.equity,
                l1Block: next.l1Block,
                observedAt: uint64(block.timestamp),
                registryVersion: next.registryVersion,
                accountingNonce: accountingNonce,
                marketCount: next.marketCount,
                perpDexCount: next.perpDexCount,
                registryHash: next.registryHash,
                positionsDigest: next.positionsDigest,
                initialized: true
            });
            sourceAvailable = true;
            lastRefreshFailure = bytes32(0);
            emit AccountingRefreshed(
                next.equity,
                next.l1Block,
                next.registryVersion,
                accountingNonce,
                next.positionsDigest
            );
            return true;
        } catch (bytes memory reason) {
            sourceAvailable = false;
            lastRefreshFailure = keccak256(reason);
            emit AccountingRefreshFailed(lastRefreshFailure);
            return false;
        }
    }

    /// @notice Scans and reconciles every registered HyperCore position.
    /// @dev External only so refreshAccounting can catch every adapter/registry/decode failure.
    /// Direct callers are rejected. The official raw scales cancel for perps:
    /// `szi[10^szDecimals] * markPx[10^(6-szDecimals)] == markedNotional[USDC-6]`.
    function auditRemoteEquity() external view returns (RemoteRead memory result) {
        if (msg.sender != address(this)) revert OnlySelf();

        uint64 l1BlockBefore = equitySource.l1BlockNumber();
        if (l1BlockBefore == 0) revert InvalidL1Block();

        uint64 registryVersionBefore = marketRegistry.version();
        bytes32 registryHashBefore = marketRegistry.configurationHash();
        uint256 dexCount = marketRegistry.perpDexCount();
        uint256 registeredMarkets = marketRegistry.marketCount();
        if (dexCount > MAX_MARKETS) revert TooManyPerpDexes(dexCount);
        if (registeredMarkets > MAX_MARKETS) revert TooManyMarkets(registeredMarkets);

        uint32[] memory dexIds = new uint32[](dexCount);
        int256[] memory markedByDex = new int256[](dexCount);
        for (uint256 i; i < dexCount; ++i) {
            uint32 dexId = marketRegistry.perpDexAt(i);
            for (uint256 j; j < i; ++j) {
                if (dexIds[j] == dexId) revert DuplicatePerpDex(dexId);
            }
            dexIds[i] = dexId;
        }

        uint32[] memory seenMarkets = new uint32[](registeredMarkets);
        bytes32 positionsDigest = keccak256(
            abi.encode(registryVersionBefore, registryHashBefore, registeredMarkets, dexCount)
        );

        for (uint256 i; i < registeredMarkets; ++i) {
            IMarketRegistry.Market memory market = marketRegistry.marketAt(i);
            if (market.szDecimals > 6) {
                revert InvalidSizeDecimals(market.assetId, market.szDecimals);
            }
            for (uint256 j; j < i; ++j) {
                if (seenMarkets[j] == market.assetId) revert DuplicateMarket(market.assetId);
            }
            seenMarkets[i] = market.assetId;

            (bool dexFound, uint256 dexOffset) = _findDex(dexIds, market.perpDexIndex);
            if (!dexFound) revert UnknownPerpDex(market.perpDexIndex);

            IHyperCoreEquitySource.Position memory position =
                equitySource.position(address(this), market.assetId);
            uint64 markPrice = equitySource.markPx(market.assetId);
            if (markPrice == 0) revert InvalidMarkPrice(market.assetId);

            uint256 absoluteSize =
                position.szi < 0 ? uint256(-int256(position.szi)) : uint256(uint64(position.szi));
            uint256 unsignedMarkedNotional = absoluteSize * uint256(markPrice);
            int256 markedNotional = int256(unsignedMarkedNotional);
            if (position.szi < 0) markedNotional = -markedNotional;
            markedByDex[dexOffset] += markedNotional;

            positionsDigest = keccak256(
                abi.encode(
                    positionsDigest,
                    market.assetId,
                    market.perpDexIndex,
                    market.szDecimals,
                    position,
                    markPrice,
                    markedNotional
                )
            );
        }

        int256 perpEquity;
        for (uint256 i; i < dexCount; ++i) {
            IHyperCoreEquitySource.AccountMarginSummary memory summary =
                equitySource.accountMarginSummary(dexIds[i], address(this));
            int256 expectedAccountValue = int256(summary.rawUsd) + markedByDex[i];
            int256 actualAccountValue = int256(summary.accountValue);
            if (expectedAccountValue != actualAccountValue) {
                revert EquityParityMismatch(dexIds[i], expectedAccountValue, actualAccountValue);
            }
            perpEquity += actualAccountValue;
        }

        IHyperCoreEquitySource.SpotBalance memory spot =
            equitySource.spotBalance(address(this), coreUsdcToken);
        if (spot.hold > spot.total) revert InvalidSpotBalance(spot.total, spot.hold);
        uint256 normalizedSpot = _normalizeCoreUsdc(spot.total);

        uint64 l1BlockAfter = equitySource.l1BlockNumber();
        if (l1BlockAfter != l1BlockBefore) {
            revert InconsistentL1Block(l1BlockBefore, l1BlockAfter);
        }
        if (
            marketRegistry.version() != registryVersionBefore
                || marketRegistry.configurationHash() != registryHashBefore
                || marketRegistry.perpDexCount() != dexCount
                || marketRegistry.marketCount() != registeredMarkets
        ) revert RegistryChangedDuringRead();

        result = RemoteRead({
            equity: perpEquity + int256(normalizedSpot),
            l1Block: l1BlockAfter,
            registryVersion: registryVersionBefore,
            marketCount: uint16(registeredMarkets),
            perpDexCount: uint16(dexCount),
            registryHash: registryHashBefore,
            positionsDigest: positionsDigest
        });
    }

    // -------------------------------------------------------------------------
    // ERC-4626 conversions and limits
    // -------------------------------------------------------------------------

    function convertToShares(uint256 assets) public view returns (uint256) {
        return _convertToShares(assets, FullMath.Rounding.Floor);
    }

    function convertToAssets(uint256 shares) public view returns (uint256) {
        return _convertToAssets(shares, FullMath.Rounding.Floor);
    }

    function previewDeposit(uint256 assets) public view returns (uint256) {
        return _convertToShares(assets, FullMath.Rounding.Floor);
    }

    function previewMint(uint256 shares) public view returns (uint256) {
        return _convertToAssets(shares, FullMath.Rounding.Ceil);
    }

    function previewWithdraw(uint256 assets) public view returns (uint256) {
        return _convertToShares(assets, FullMath.Rounding.Ceil);
    }

    function previewRedeem(uint256 shares) public view returns (uint256) {
        return _convertToAssets(shares, FullMath.Rounding.Floor);
    }

    function maxDeposit(address) public view returns (uint256) {
        if (!_depositsOperational()) return 0;
        uint256 supply = totalSupply();
        if (supply > type(uint256).max - VIRTUAL_SHARES) return 0;

        uint256 remainingShares = type(uint256).max - VIRTUAL_SHARES - supply;
        if (remainingShares == 0) return 0;
        uint256 numerator = supply + VIRTUAL_SHARES;
        uint256 denominator = totalAssets() + VIRTUAL_ASSETS;

        // If even max assets fit under the share-supply ceiling, uint256 is the true limit.
        if (numerator <= denominator) {
            uint256 sharesAtMaxAssets =
                type(uint256).max.mulDiv(numerator, denominator, FullMath.Rounding.Floor);
            if (sharesAtMaxAssets <= remainingShares) return type(uint256).max;
        }

        // First asset amount that would mint remainingShares + 1, less one atom.
        uint256 firstRejectedDeposit =
            (remainingShares + 1).mulDiv(denominator, numerator, FullMath.Rounding.Ceil);
        return firstRejectedDeposit - 1;
    }

    function maxMint(address) public view returns (uint256) {
        if (!_depositsOperational()) return 0;
        uint256 supply = totalSupply();
        if (supply > type(uint256).max - VIRTUAL_SHARES) return 0;

        uint256 remainingShares = type(uint256).max - VIRTUAL_SHARES - supply;
        uint256 numerator = supply + VIRTUAL_SHARES;
        uint256 denominator = totalAssets() + VIRTUAL_ASSETS;
        if (numerator > denominator) return remainingShares;

        uint256 sharesPurchasableWithMaxAssets =
            type(uint256).max.mulDiv(numerator, denominator, FullMath.Rounding.Floor);
        return remainingShares < sharesPurchasableWithMaxAssets
            ? remainingShares
            : sharesPurchasableWithMaxAssets;
    }

    function maxWithdraw(address owner) public view returns (uint256) {
        if (!accountingHealthy() || totalAssets() == 0) return 0;
        uint256 supply = totalSupply();
        uint256 shares = balanceOf(owner);
        if (supply > type(uint256).max - VIRTUAL_SHARES || shares > supply) return 0;
        uint256 ownerAssets = shares.mulDiv(
            totalAssets() + VIRTUAL_ASSETS, supply + VIRTUAL_SHARES, FullMath.Rounding.Floor
        );
        if (ownerAssets == 0) return 0;
        uint256 liquidAssets = availableWithdrawalLiquidity();
        return ownerAssets < liquidAssets ? ownerAssets : liquidAssets;
    }

    function maxRedeem(address owner) public view returns (uint256) {
        if (!accountingHealthy() || totalAssets() == 0) return 0;
        uint256 supply = totalSupply();
        if (supply > type(uint256).max - VIRTUAL_SHARES) return 0;
        uint256 shares = balanceOf(owner);
        if (shares > supply) return 0;

        uint256 ownerAssets = shares.mulDiv(
            totalAssets() + VIRTUAL_ASSETS, supply + VIRTUAL_SHARES, FullMath.Rounding.Floor
        );
        if (ownerAssets == 0) return 0;
        uint256 liquidAssets = availableWithdrawalLiquidity();
        if (liquidAssets == 0) return 0;
        if (ownerAssets <= liquidAssets) return shares;

        // Smallest share amount whose floor-rounded redemption exceeds available liquidity.
        uint256 firstRejectedRedeem = (liquidAssets + 1)
        .mulDiv(supply + VIRTUAL_SHARES, totalAssets() + VIRTUAL_ASSETS, FullMath.Rounding.Ceil);
        return firstRejectedRedeem == 0 ? 0 : firstRejectedRedeem - 1;
    }

    /// @notice Idle EVM USDC not reserved for senior claimants.
    /// @dev HyperCore equity cannot fund a synchronous ERC-4626 withdrawal.
    function availableWithdrawalLiquidity() public view returns (uint256) {
        (bool balanceOk, uint256 idleAssets) = _tryAssetBalance();
        if (!balanceOk) return 0;
        uint256 reserved = uint256(rewardLiability) + uint256(otherLiability);
        return idleAssets <= reserved ? 0 : idleAssets - reserved;
    }

    function _convertToShares(uint256 assets, FullMath.Rounding rounding)
        internal
        view
        returns (uint256)
    {
        uint256 supply = totalSupply();
        if (supply > type(uint256).max - VIRTUAL_SHARES) revert ShareSupplyOverflow();
        return assets.mulDiv(supply + VIRTUAL_SHARES, totalAssets() + VIRTUAL_ASSETS, rounding);
    }

    function _convertToAssets(uint256 shares, FullMath.Rounding rounding)
        internal
        view
        returns (uint256)
    {
        uint256 supply = totalSupply();
        if (supply > type(uint256).max - VIRTUAL_SHARES) revert ShareSupplyOverflow();
        return shares.mulDiv(totalAssets() + VIRTUAL_ASSETS, supply + VIRTUAL_SHARES, rounding);
    }

    /// @dev Must be called by deposit/mint before any asset transfer.
    function _requireDepositAccounting(uint256 assets, uint256 shares) internal view {
        if (!accountingHealthy()) revert AccountingUnavailable();
        if (totalAssets() == 0 && (totalSupply() != 0 || !_isPristine())) {
            revert InsolventVault();
        }
        if (assets != 0 && shares == 0) revert ZeroShares();
        if (assets > maxDeposit(address(0)) || shares > maxMint(address(0))) {
            revert DepositLimitExceeded(assets, shares);
        }
    }

    /// @dev Must be called by withdraw/redeem before any asset or share movement.
    function _requireWithdrawalAccounting(uint256 shares, uint256 assets) internal view {
        if (!accountingHealthy()) revert AccountingUnavailable();
        if (totalAssets() == 0) revert InsolventVault();
        if (shares != 0 && assets == 0) revert ZeroAssets();
        uint256 liquidAssets = availableWithdrawalLiquidity();
        if (assets > liquidAssets) revert WithdrawalLimitExceeded(assets, liquidAssets);
    }

    // -------------------------------------------------------------------------
    // Integration hooks for settlement/reward/safety modules
    // -------------------------------------------------------------------------

    /// @dev Starts tracking only after the source debit is proven. Core->EVM pending assets are
    /// subtracted from the last remote snapshot until the live EVM credit arrives; this can
    /// temporarily undercount but can never count the source and destination simultaneously.
    function _beginPendingSettlement(uint128 assets, SettlementDirection direction) internal {
        if (assets == 0 || direction == SettlementDirection.None) {
            revert InvalidSettlementDirection();
        }
        if (pendingSettlementDirection != SettlementDirection.None) {
            revert PendingSettlementExists();
        }
        pendingSettlementAssets = assets;
        pendingSettlementDirection = direction;
        _invalidateAccounting();
        emit PendingSettlementStarted(assets, direction);
    }

    /// @dev The issue #11 settlement module calls this only after destination credit is proven.
    /// Clearing and rescanning are one transaction; a failed scan reverts the clear as well.
    function _finalizePendingSettlementAndRefresh() internal {
        SettlementDirection direction = pendingSettlementDirection;
        if (direction == SettlementDirection.None) revert NoPendingSettlement();
        uint128 assets = pendingSettlementAssets;
        pendingSettlementAssets = 0;
        pendingSettlementDirection = SettlementDirection.None;
        _invalidateAccounting();
        if (!_refreshAccounting()) revert PendingSettlementRefreshFailed();
        emit PendingSettlementFinalized(assets, direction);
    }

    function _setRewardLiability(uint128 newLiability) internal {
        uint128 previous = rewardLiability;
        if (previous == newLiability) return;
        rewardLiability = newLiability;
        _invalidateAccounting();
        emit RewardLiabilityUpdated(previous, newLiability);
    }

    function _setOtherLiability(uint128 newLiability) internal {
        uint128 previous = otherLiability;
        if (previous == newLiability) return;
        otherLiability = newLiability;
        _invalidateAccounting();
        emit OtherLiabilityUpdated(previous, newLiability);
    }

    function _invalidateAccounting() internal {
        if (accountingNonce == type(uint64).max) revert AccountingNonceOverflow();
        unchecked {
            ++accountingNonce;
        }
        emit AccountingInvalidated(accountingNonce);
    }

    function _depositsOperational() private view returns (bool) {
        if (!accountingHealthy()) return false;
        uint256 supply = totalSupply();
        uint256 assets = totalAssets();
        return assets != 0 || (supply == 0 && _isPristine());
    }

    function _isPristine() private view returns (bool) {
        (bool balanceOk, uint256 idleAssets) = _tryAssetBalance();
        return balanceOk && idleAssets == 0 && _remoteSnapshot.equity == 0
            && pendingSettlementDirection == SettlementDirection.None && rewardLiability == 0
            && otherLiability == 0;
    }

    function _accountingComponents()
        private
        view
        returns (bool balanceOk, uint256 idleAssets, int256 adjustment)
    {
        (balanceOk, idleAssets) = _tryAssetBalance();

        adjustment = _remoteSnapshot.initialized ? _remoteSnapshot.equity : int256(0);
        if (pendingSettlementDirection == SettlementDirection.EvmToCore) {
            adjustment += int256(uint256(pendingSettlementAssets));
        } else if (pendingSettlementDirection == SettlementDirection.CoreToEvm) {
            adjustment -= int256(uint256(pendingSettlementAssets));
        }
        adjustment -= int256(uint256(rewardLiability));
        adjustment -= int256(uint256(otherLiability));
    }

    function _normalizeCoreUsdc(uint64 amount) private view returns (uint256) {
        uint256 divisor = 10 ** uint256(coreUsdcDecimals - ASSET_DECIMALS);
        // Floor intentionally excludes sub-USDC-atom HyperCore dust.
        return uint256(amount) / divisor;
    }

    function _findDex(uint32[] memory dexIds, uint32 wanted)
        private
        pure
        returns (bool found, uint256 offset)
    {
        for (uint256 i; i < dexIds.length; ++i) {
            if (dexIds[i] == wanted) return (true, i);
        }
        return (false, 0);
    }

    function _tryAssetBalance() private view returns (bool ok, uint256 amount) {
        bytes memory data;
        (ok, data) = _asset.staticcall(abi.encodeCall(IERC20.balanceOf, (address(this))));
        if (!ok || data.length != 32) return (false, 0);
        amount = abi.decode(data, (uint256));
    }

    function _tryRegistryMetadata()
        private
        view
        returns (bool ok, uint64 registryVersion_, bytes32 registryHash_)
    {
        bytes memory versionData;
        (ok, versionData) =
            address(marketRegistry).staticcall(abi.encodeCall(IMarketRegistry.version, ()));
        if (!ok || versionData.length != 32) return (false, 0, bytes32(0));
        uint256 wideVersion = abi.decode(versionData, (uint256));
        if (wideVersion > type(uint64).max) return (false, 0, bytes32(0));

        bytes memory hashData;
        (ok, hashData) = address(marketRegistry)
            .staticcall(abi.encodeCall(IMarketRegistry.configurationHash, ()));
        if (!ok || hashData.length != 32) return (false, 0, bytes32(0));
        registryVersion_ = uint64(wideVersion);
        registryHash_ = abi.decode(hashData, (bytes32));
    }
}
