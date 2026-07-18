// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title CAKE HyperCore read types
/// @notice Typed, unit-explicit values returned by `IHyperCoreRead`.
library HyperCoreTypes {
    /// @notice Identifies the immutable HyperCore snapshot exposed to one EVM block.
    struct ReadContext {
        /// @notice HyperCore L1 block number returned by precompile `0x0809`.
        uint64 l1BlockNumber;
        /// @notice HyperEVM block number in which the read occurs.
        uint256 evmBlockNumber;
        /// @notice HyperEVM `block.timestamp` in seconds; this is not an L1-time precompile.
        uint64 evmBlockTimestamp;
    }

    /// @notice Perp-dex equity and collateral values, all denominated in USD with 6 decimals.
    struct AccountSummary {
        /// @notice Signed account equity in USD6.
        int64 accountValueUsd6;
        /// @notice Margin currently used in USD6.
        uint64 marginUsedUsd6;
        /// @notice Absolute position notional in USD6.
        uint64 notionalPositionUsd6;
        /// @notice Signed raw collateral balance in USD6.
        int64 rawCollateralUsd6;
    }

    /// @notice A HyperCore spot-token balance.
    struct SpotBalance {
        /// @notice Total balance in Core wei (`10 ** token.weiDecimals`).
        uint64 total;
        /// @notice Balance held by open orders in Core wei.
        uint64 hold;
        /// @notice Immediately available balance in Core wei.
        uint64 available;
        /// @notice Entry notional in USD with 8 decimals.
        uint64 entryNotionalUsd8;
    }

    /// @notice A uint32-indexed HyperCore perp position.
    struct PerpPosition {
        /// @notice Signed position size with the asset's `sizeDecimals`.
        int64 size;
        /// @notice Entry notional in USD6.
        uint64 entryNotionalUsd6;
        /// @notice Signed isolated-margin collateral in USD6.
        int64 isolatedRawCollateralUsd6;
        /// @notice Leverage encoded by HyperCore.
        uint32 leverage;
        /// @notice Whether the position uses isolated margin.
        bool isIsolated;
    }

    /// @notice Mark and oracle prices for a perp asset.
    struct PerpPrices {
        /// @notice Raw mark price with `decimals` decimal places.
        uint64 mark;
        /// @notice Raw oracle price with `decimals` decimal places.
        uint64 oracle;
        /// @notice Decimal places for both prices (`6 - sizeDecimals`).
        uint8 decimals;
    }

    /// @notice Mid price for a spot market.
    struct SpotPrice {
        /// @notice Raw spot price with `decimals` decimal places.
        uint64 price;
        /// @notice Decimal places for the price (`8 - baseToken.sizeDecimals`).
        uint8 decimals;
    }

    /// @notice Metadata for a perp asset.
    struct PerpAsset {
        /// @notice Human-readable HyperCore coin identifier.
        string coin;
        /// @notice HyperCore margin-table identifier.
        uint32 marginTableId;
        /// @notice Decimal places used by signed position sizes.
        uint8 sizeDecimals;
        /// @notice Decimal places used by raw mark and oracle prices.
        uint8 priceDecimals;
        /// @notice Maximum supported leverage.
        uint8 maxLeverage;
        /// @notice Whether the asset only supports isolated margin.
        bool onlyIsolated;
    }

    /// @notice Metadata for a HyperCore spot market.
    struct SpotMarket {
        /// @notice Human-readable market name.
        string name;
        /// @notice HyperCore base-token index.
        uint64 baseToken;
        /// @notice HyperCore quote-token index.
        uint64 quoteToken;
    }

    /// @notice Metadata for a HyperCore spot token.
    struct Token {
        /// @notice Human-readable token name.
        string name;
        /// @notice Registered/base spot-market indices returned by HyperCore; not exhaustive quote usage.
        uint64[] spotMarkets;
        /// @notice Token deployer's trading-fee share in HyperCore's native encoding.
        uint64 deployerTradingFeeShare;
        /// @notice HyperCore token deployer.
        address deployer;
        /// @notice Linked EVM token, or zero when the Core token is not EVM-linked.
        address evmContract;
        /// @notice Decimal places used by spot order sizes.
        uint8 sizeDecimals;
        /// @notice Decimal places used by Core wei balances.
        uint8 weiDecimals;
        /// @notice Signed decimal adjustment between Core and EVM wei representations.
        int8 evmExtraWeiDecimals;
    }
}
