// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { HyperCoreTypes } from "../HyperCoreTypes.sol";

/// @title Mockable CAKE interface to HyperCore read precompiles
/// @notice Every state read requires a caller-selected minimum L1 block so consumers can
/// reject the pre-write snapshot after queueing an asynchronous CoreWriter action.
interface IHyperCoreRead {
    /// @notice Reports whether an address has a HyperCore account.
    function coreUserExists(address user) external view returns (bool exists);

    /// @notice Reads the signed native-size position for one perp asset.
    function position(address user, uint32 asset) external view returns (int64 szi);

    /// @notice Reads the raw HyperCore oracle price for one perp asset.
    function oraclePx(uint32 asset) external view returns (uint64 price);

    /// @notice Reads the raw best bid and ask for one perp asset.
    function bbo(uint32 asset) external view returns (uint64 bid, uint64 ask);

    /// @notice Reads the HyperCore L1 block represented by the current EVM snapshot.
    function l1BlockNumber() external view returns (uint64 blockNumber);

    /// @notice Reads the native size decimals for one perp asset.
    function perpSzDecimals(uint32 asset) external view returns (uint8 szDecimals);

    /// @notice Returns the L1/EVM context for the current immutable read snapshot.
    /// @param minimumL1Block Oldest acceptable HyperCore L1 block, or zero for no lower bound.
    /// @return context Validated read context.
    function readContext(uint64 minimumL1Block) external view returns (HyperCoreTypes.ReadContext memory context);

    /// @notice Reads signed equity and collateral for one perp-dex account.
    /// @param perpDexIndex Zero for the default perp dex, or a verified HIP-3 dex index.
    /// @param account HyperCore account to inspect.
    /// @param minimumL1Block Oldest acceptable HyperCore L1 block.
    /// @return summary Validated USD6 account summary.
    /// @return context Snapshot from which `summary` was obtained.
    function accountSummary(uint32 perpDexIndex, address account, uint64 minimumL1Block)
        external
        view
        returns (HyperCoreTypes.AccountSummary memory summary, HyperCoreTypes.ReadContext memory context);

    /// @notice Reads withdrawable default-perp collateral.
    /// @param account HyperCore account to inspect.
    /// @param minimumL1Block Oldest acceptable HyperCore L1 block.
    /// @return withdrawableUsd6 Withdrawable collateral in USD6.
    /// @return context Snapshot from which the value was obtained.
    function withdrawableCollateral(address account, uint64 minimumL1Block)
        external
        view
        returns (uint64 withdrawableUsd6, HyperCoreTypes.ReadContext memory context);

    /// @notice Reads a spot-token balance and derives its immediately available amount.
    /// @param account HyperCore account to inspect.
    /// @param token HyperCore token index.
    /// @param minimumL1Block Oldest acceptable HyperCore L1 block.
    /// @return balance Validated spot balance.
    /// @return context Snapshot from which `balance` was obtained.
    function spotBalance(address account, uint64 token, uint64 minimumL1Block)
        external
        view
        returns (HyperCoreTypes.SpotBalance memory balance, HyperCoreTypes.ReadContext memory context);

    /// @notice Reads a uint32-indexed perp position from precompile `0x0813`.
    /// @param account HyperCore account to inspect.
    /// @param perp HyperCore perp asset index.
    /// @param minimumL1Block Oldest acceptable HyperCore L1 block.
    /// @return position Validated position with signed fields preserved.
    /// @return context Snapshot from which `position` was obtained.
    function perpPosition(address account, uint32 perp, uint64 minimumL1Block)
        external
        view
        returns (HyperCoreTypes.PerpPosition memory position, HyperCoreTypes.ReadContext memory context);

    /// @notice Reads nonzero mark/oracle prices and derives their decimals from asset metadata.
    /// @param perp HyperCore perp asset index.
    /// @param minimumL1Block Oldest acceptable HyperCore L1 block.
    /// @return prices Validated mark and oracle prices.
    /// @return context Snapshot from which `prices` was obtained.
    function perpPrices(uint32 perp, uint64 minimumL1Block)
        external
        view
        returns (HyperCoreTypes.PerpPrices memory prices, HyperCoreTypes.ReadContext memory context);

    /// @notice Reads a nonzero spot price and derives its decimals from base-token metadata.
    /// @param spot HyperCore spot-market index.
    /// @param minimumL1Block Oldest acceptable HyperCore L1 block.
    /// @return price Validated spot price.
    /// @return context Snapshot from which `price` was obtained.
    function spotPrice(uint32 spot, uint64 minimumL1Block)
        external
        view
        returns (HyperCoreTypes.SpotPrice memory price, HyperCoreTypes.ReadContext memory context);

    /// @notice Reads validated perp asset metadata.
    /// @param perp HyperCore perp asset index.
    /// @param minimumL1Block Oldest acceptable HyperCore L1 block.
    /// @return asset Validated perp metadata.
    /// @return context Snapshot from which `asset` was obtained.
    function perpAsset(uint32 perp, uint64 minimumL1Block)
        external
        view
        returns (HyperCoreTypes.PerpAsset memory asset, HyperCoreTypes.ReadContext memory context);

    /// @notice Reads validated spot-market metadata.
    /// @param spot HyperCore spot-market index.
    /// @param minimumL1Block Oldest acceptable HyperCore L1 block.
    /// @return market Validated spot-market metadata.
    /// @return context Snapshot from which `market` was obtained.
    function spotMarket(uint32 spot, uint64 minimumL1Block)
        external
        view
        returns (HyperCoreTypes.SpotMarket memory market, HyperCoreTypes.ReadContext memory context);

    /// @notice Reads validated spot-token metadata.
    /// @param token HyperCore token index.
    /// @param minimumL1Block Oldest acceptable HyperCore L1 block.
    /// @return metadata Validated token metadata.
    /// @return context Snapshot from which `metadata` was obtained.
    function tokenMetadata(uint32 token, uint64 minimumL1Block)
        external
        view
        returns (HyperCoreTypes.Token memory metadata, HyperCoreTypes.ReadContext memory context);
}
