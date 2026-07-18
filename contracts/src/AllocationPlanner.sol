// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title AllocationPlanner
/// @notice Pure, deterministic conversion of signed allocations into executable position deltas.
/// @dev All weights, USD values, prices, and leverage values use 18-decimal fixed point (WAD).
///      Position sizes and size increments use the market's native atomic size units.
contract AllocationPlanner {
    uint256 public constant WAD = 1e18;
    uint256 public constant MIN_LEVERAGE_WAD = 1.5e18;
    uint256 public constant MAX_LEVERAGE_WAD = 4e18;
    uint8 public constant MAX_SIZE_DECIMALS = 30;

    uint256 public constant REASON_BIAS_CLAMPED = 1 << 0;
    uint256 public constant REASON_PORTFOLIO_LEVERAGE_CLAMPED = 1 << 1;
    uint256 public constant REASON_EXCHANGE_LEVERAGE_CLAMPED = 1 << 2;
    uint256 public constant REASON_ASSET_CLAMPED = 1 << 3;
    uint256 public constant REASON_CONCENTRATION_CLAMPED = 1 << 4;
    uint256 public constant REASON_LAYER_GROSS_CLAMPED = 1 << 5;
    uint256 public constant REASON_LAYER_NET_CLAMPED = 1 << 6;
    uint256 public constant REASON_GROSS_CLAMPED = 1 << 7;
    uint256 public constant REASON_NET_CLAMPED = 1 << 8;
    uint256 public constant REASON_COLLATERAL_CLAMPED = 1 << 9;
    uint256 public constant REASON_DRAWDOWN_DERISK = 1 << 10;
    uint256 public constant REASON_LOW_MARGIN_DERISK = 1 << 11;
    uint256 public constant REASON_UNDERWATER_EQUITY = 1 << 12;
    uint256 public constant REASON_UNSUPPORTED_MARKET = 1 << 13;
    uint256 public constant REASON_INVALID_PRICE = 1 << 14;
    uint256 public constant REASON_STALE_PRICE = 1 << 15;
    uint256 public constant REASON_PRICE_DEVIATION = 1 << 16;
    uint256 public constant REASON_TARGET_ROUNDED = 1 << 17;
    uint256 public constant REASON_TARGET_DUST = 1 << 18;
    uint256 public constant REASON_ORDER_DUST = 1 << 19;
    uint256 public constant REASON_INCREASE_BLOCKED = 1 << 20;
    uint256 public constant REASON_SIGN_FLIP = 1 << 21;
    uint256 public constant REASON_CRITICAL_DRAWDOWN = 1 << 22;
    uint256 public constant REASON_CRITICAL_MARGIN = 1 << 23;
    uint256 public constant REASON_ALREADY_AT_TARGET = 1 << 24;
    uint256 public constant REASON_EXECUTABLE_CONSTRAINT_STOP = 1 << 25;

    enum RiskMode {
        NORMAL,
        DECREASE_ONLY,
        FLATTEN
    }

    enum DeltaPhase {
        REDUCE,
        INCREASE
    }

    enum ConfigError {
        LEVERAGE_BAND,
        EXPOSURE_LIMIT,
        COLLATERAL_LIMIT,
        DRAWDOWN_LIMIT,
        MARGIN_LIMIT,
        PRICE_LIMIT,
        ACCOUNT_VALUE
    }

    enum MarketError {
        NOT_SORTED,
        UNKNOWN_LAYER,
        SIZE_DECIMALS,
        SIZE_INCREMENT,
        SIGNED_VALUE,
        WEIGHT_LIMIT,
        LEVERAGE_BAND,
        POSITION_SIZE
    }

    error InvalidConfig(ConfigError code);
    error InvalidLayer(uint256 index);
    error InvalidMarket(uint256 index, MarketError code);
    error MathOverflow();

    /// @dev Portfolio leverage scales allocation weights into exposure weights. Exchange leverage
    ///      is deliberately absent: it is configured per market and only affects margin estimates.
    struct PlanConfig {
        uint256 minPortfolioLeverageWad;
        uint256 maxPortfolioLeverageWad;
        uint256 requestedPortfolioLeverageWad;
        uint256 maxGrossExposureWad;
        uint256 maxAbsNetExposureWad;
        uint256 maxConcentrationExposureWad;
        uint256 maxCollateralUtilizationWad;
        uint256 drawdownTriggerWad;
        uint256 criticalDrawdownWad;
        uint256 drawdownRiskFactorWad;
        uint256 minMarginBufferWad;
        uint256 criticalMarginBufferWad;
        uint256 lowMarginRiskFactorWad;
        uint256 maxPriceDeviationWad;
        uint64 nowTimestamp;
        uint64 maxPriceAge;
        uint64 maxFuturePriceSkew;
    }

    /// @dev Two independently supplied equity observations prevent a single optimistic value from
    ///      increasing risk. Collateral and margin values are used only for risk/collateral limits.
    struct AccountState {
        int256 venueEquityUsdWad;
        uint256 vaultEquityUsdWad;
        uint256 collateralUsdWad;
        uint256 reservedCollateralUsdWad;
        uint256 maintenanceMarginUsdWad;
        uint256 peakEquityUsdWad;
    }

    struct LayerLimit {
        uint32 layerId;
        uint256 maxGrossExposureWad;
        uint256 maxAbsNetExposureWad;
    }

    struct MarketInput {
        uint32 marketId;
        uint32 layerId;
        uint8 sizeDecimals;
        bool supported;
        int256 baseWeightWad;
        int256 crowdBiasWad;
        uint256 maxAbsCrowdBiasWad;
        /// @dev Zero disables the corresponding long or short direction.
        uint256 maxLongExposureWad;
        uint256 maxShortExposureWad;
        /// @dev Zero means no additional fixed-USD cap; directional/concentration caps still apply.
        uint256 maxPositionNotionalUsdWad;
        /// @dev Zero means the largest signed size representable by the planner.
        uint256 maxPositionSize;
        uint256 minOrderNotionalUsdWad;
        uint256 sizeIncrement;
        uint256 minExchangeLeverageWad;
        uint256 maxExchangeLeverageWad;
        uint256 requestedExchangeLeverageWad;
        int256 currentSize;
        uint256 markPriceUsdWad;
        uint256 oraclePriceUsdWad;
        uint64 markTimestamp;
        uint64 oracleTimestamp;
    }

    struct Target {
        uint32 marketId;
        int256 requestedWeightWad;
        int256 targetExposureWeightWad;
        /// @dev Ideal constrained notional before discrete size and execution-safety handling.
        int256 targetNotionalUsdWad;
        int256 roundedTargetSize;
        int256 executableTargetSize;
        uint256 exchangeLeverageWad;
        uint256 conservativePriceUsdWad;
        uint256 reasonMask;
    }

    /// @dev REDUCE deltas always precede INCREASE deltas. A sign flip is represented by a full
    ///      reduce-only close followed by an increase with requiresFlat=true. The executor must
    ///      bind the batch to Plan.snapshotHash, abort increases if any reduction fails, and verify
    ///      the live position is flat before a requiresFlat leg.
    struct TradeDelta {
        uint32 marketId;
        int256 sizeDelta;
        bool reduceOnly;
        DeltaPhase phase;
        bool requiresFlat;
    }

    struct Plan {
        /// @dev Hash of the exact config/account/layer/market snapshot used to create this plan.
        bytes32 snapshotHash;
        uint256 conservativeEquityUsdWad;
        uint256 effectivePortfolioLeverageWad;
        /// @dev Conservative margin for executableTargetSize; uint256.max means a frozen position
        ///      cannot be priced or its conservative estimate is not representable.
        uint256 estimatedInitialMarginUsdWad;
        RiskMode riskMode;
        uint256 globalReasonMask;
        Target[] targets;
        TradeDelta[] deltas;
    }

    struct RiskContext {
        RiskMode mode;
        uint256 scaleWad;
        uint256 collateralBudgetUsdWad;
        uint256 reasonMask;
    }

    struct Work {
        int256 requestedWeightWad;
        uint256 notionalUsdWad;
        uint256 highPriceUsdWad;
        uint256 lowPriceUsdWad;
        uint256 exchangeLeverageWad;
        uint256 reasonMask;
        bool negative;
        bool frozen;
        int256 roundedTargetSize;
        int256 executableTargetSize;
    }

    struct ExecutableLimits {
        uint256 equity;
        uint256 grossCap;
        uint256 concentrationCap;
        uint256 collateralBudget;
    }

    struct ExecutableTotals {
        uint256 gross;
        uint256 longHigh;
        uint256 longLow;
        uint256 shortHigh;
        uint256 shortLow;
        uint256 initialMargin;
        uint256[] layerLongHigh;
        uint256[] layerLongLow;
        uint256[] layerShortHigh;
        uint256[] layerShortLow;
    }

    /// @notice Produce a complete plan from immutable snapshots.
    /// @dev Markets and layers must be strictly ascending by ID. This canonicalizes output order and
    ///      makes identical ABI input produce byte-identical output on every chain and caller.
    function plan(
        PlanConfig calldata config,
        AccountState calldata account,
        LayerLimit[] calldata layers,
        MarketInput[] calldata markets
    ) external pure returns (Plan memory result) {
        _validate(config, account, layers, markets);
        result.snapshotHash = keccak256(abi.encode(config, account, layers, markets));

        uint256 equity = _conservativeEquity(account);
        uint256 portfolioLeverage = _clamp(
            config.requestedPortfolioLeverageWad, config.minPortfolioLeverageWad, config.maxPortfolioLeverageWad
        );

        result.conservativeEquityUsdWad = equity;
        result.effectivePortfolioLeverageWad = portfolioLeverage;
        if (portfolioLeverage != config.requestedPortfolioLeverageWad) {
            result.globalReasonMask |= REASON_PORTFOLIO_LEVERAGE_CLAMPED;
        }

        RiskContext memory risk = _riskContext(config, account, equity);
        Work[] memory work = _initializeMarkets(config, markets, equity, portfolioLeverage);

        bool marketSafetyFault;
        bool frozenExposure;
        for (uint256 i; i < work.length; ++i) {
            uint256 safetyReasons = work[i].reasonMask
                & (REASON_UNSUPPORTED_MARKET | REASON_INVALID_PRICE | REASON_STALE_PRICE | REASON_PRICE_DEVIATION);
            if (safetyReasons != 0) {
                marketSafetyFault = true;
                risk.reasonMask |= safetyReasons;
            }
            if (work[i].frozen && markets[i].currentSize != 0) frozenExposure = true;
        }
        if (marketSafetyFault && risk.mode == RiskMode.NORMAL) risk.mode = RiskMode.DECREASE_ONLY;

        _applyRiskScale(work, risk);
        _enforceLayerLimits(work, markets, layers, equity);
        _enforcePortfolioLimits(work, config, equity);
        result.estimatedInitialMarginUsdWad = _enforceCollateral(work, risk.collateralBudgetUsdWad);
        if (!_notionalNetLimitsHold(config, layers, markets, work, equity)) {
            _zeroUnsafeNotionals(work);
            result.estimatedInitialMarginUsdWad = 0;
            if (risk.mode == RiskMode.NORMAL) risk.mode = RiskMode.DECREASE_ONLY;
            risk.reasonMask |= REASON_EXECUTABLE_CONSTRAINT_STOP;
        }
        _sizeTargets(work, markets, risk.mode);
        _finalizeExecutability(work, markets, risk.mode, marketSafetyFault);
        if (
            frozenExposure
                || !_executableConstraintsHold(config, layers, markets, work, equity, risk.collateralBudgetUsdWad)
        ) {
            _stopUnsafeBatch(work, markets);
            if (risk.mode == RiskMode.NORMAL) risk.mode = RiskMode.DECREASE_ONLY;
            risk.reasonMask |= REASON_EXECUTABLE_CONSTRAINT_STOP;
        }
        result.estimatedInitialMarginUsdWad = _estimateExecutableMargin(work, markets);

        result.riskMode = risk.mode;
        result.globalReasonMask |= risk.reasonMask;
        result.targets = _makeTargets(work, markets, equity);
        result.deltas = _makeDeltas(work, markets);

        for (uint256 i; i < work.length; ++i) {
            result.globalReasonMask |= work[i].reasonMask;
        }
    }

    function _validate(
        PlanConfig calldata config,
        AccountState calldata account,
        LayerLimit[] calldata layers,
        MarketInput[] calldata markets
    ) private pure {
        if (
            config.minPortfolioLeverageWad < MIN_LEVERAGE_WAD || config.maxPortfolioLeverageWad > MAX_LEVERAGE_WAD
                || config.minPortfolioLeverageWad > config.maxPortfolioLeverageWad
        ) revert InvalidConfig(ConfigError.LEVERAGE_BAND);
        if (
            config.maxGrossExposureWad > MAX_LEVERAGE_WAD || config.maxAbsNetExposureWad > config.maxGrossExposureWad
                || config.maxConcentrationExposureWad > config.maxGrossExposureWad
        ) revert InvalidConfig(ConfigError.EXPOSURE_LIMIT);
        if (config.maxCollateralUtilizationWad > WAD) revert InvalidConfig(ConfigError.COLLATERAL_LIMIT);
        if (
            config.criticalDrawdownWad > WAD || config.drawdownTriggerWad > config.criticalDrawdownWad
                || config.drawdownRiskFactorWad > WAD
        ) revert InvalidConfig(ConfigError.DRAWDOWN_LIMIT);
        if (
            config.minMarginBufferWad > WAD || config.criticalMarginBufferWad > config.minMarginBufferWad
                || config.lowMarginRiskFactorWad > WAD
        ) revert InvalidConfig(ConfigError.MARGIN_LIMIT);
        if (config.maxPriceDeviationWad > WAD) revert InvalidConfig(ConfigError.PRICE_LIMIT);
        uint256 maximumBatchEquity = uint256(type(int256).max) / 4;
        if (markets.length != 0) {
            maximumBatchEquity = _min(maximumBatchEquity, type(uint256).max / markets.length / 4);
        }
        if (account.vaultEquityUsdWad > maximumBatchEquity) {
            revert InvalidConfig(ConfigError.ACCOUNT_VALUE);
        }

        for (uint256 i; i < layers.length; ++i) {
            LayerLimit calldata layer = layers[i];
            if (
                (i != 0 && layer.layerId <= layers[i - 1].layerId) || layer.maxGrossExposureWad > MAX_LEVERAGE_WAD
                    || layer.maxAbsNetExposureWad > layer.maxGrossExposureWad
            ) revert InvalidLayer(i);
        }

        for (uint256 i; i < markets.length; ++i) {
            MarketInput calldata market = markets[i];
            if (i != 0 && market.marketId <= markets[i - 1].marketId) {
                revert InvalidMarket(i, MarketError.NOT_SORTED);
            }
            if (!_layerExists(layers, market.layerId)) revert InvalidMarket(i, MarketError.UNKNOWN_LAYER);
            if (market.sizeDecimals > MAX_SIZE_DECIMALS) revert InvalidMarket(i, MarketError.SIZE_DECIMALS);
            if (market.sizeIncrement == 0) revert InvalidMarket(i, MarketError.SIZE_INCREMENT);
            if (
                market.baseWeightWad == type(int256).min || market.crowdBiasWad == type(int256).min
                    || market.currentSize == type(int256).min
            ) revert InvalidMarket(i, MarketError.SIGNED_VALUE);
            if (
                _abs(market.baseWeightWad) > MAX_LEVERAGE_WAD || market.maxAbsCrowdBiasWad > MAX_LEVERAGE_WAD
                    || market.maxLongExposureWad > MAX_LEVERAGE_WAD || market.maxShortExposureWad > MAX_LEVERAGE_WAD
            ) revert InvalidMarket(i, MarketError.WEIGHT_LIMIT);
            if (
                market.minExchangeLeverageWad < MIN_LEVERAGE_WAD || market.maxExchangeLeverageWad > MAX_LEVERAGE_WAD
                    || market.minExchangeLeverageWad > market.maxExchangeLeverageWad
            ) revert InvalidMarket(i, MarketError.LEVERAGE_BAND);
            if (market.maxPositionSize > uint256(type(int256).max)) {
                revert InvalidMarket(i, MarketError.POSITION_SIZE);
            }
            if (_abs(market.currentSize) % market.sizeIncrement != 0) {
                revert InvalidMarket(i, MarketError.POSITION_SIZE);
            }
        }
    }

    function _conservativeEquity(AccountState calldata account) private pure returns (uint256) {
        if (account.venueEquityUsdWad <= 0 || account.vaultEquityUsdWad == 0) return 0;
        return _min(uint256(account.venueEquityUsdWad), account.vaultEquityUsdWad);
    }

    function _riskContext(PlanConfig calldata config, AccountState calldata account, uint256 equity)
        private
        pure
        returns (RiskContext memory risk)
    {
        risk.scaleWad = WAD;

        if (equity == 0) {
            risk.mode = RiskMode.FLATTEN;
            risk.scaleWad = 0;
            risk.reasonMask = REASON_UNDERWATER_EQUITY;
            return risk;
        }

        if (account.peakEquityUsdWad > equity) {
            uint256 drawdownWad = _mulDivUp(account.peakEquityUsdWad - equity, WAD, account.peakEquityUsdWad);
            if (drawdownWad >= config.criticalDrawdownWad) {
                risk.mode = RiskMode.FLATTEN;
                risk.scaleWad = 0;
                risk.reasonMask |= REASON_DRAWDOWN_DERISK | REASON_CRITICAL_DRAWDOWN;
            } else if (drawdownWad >= config.drawdownTriggerWad) {
                risk.mode = RiskMode.DECREASE_ONLY;
                risk.scaleWad = _min(risk.scaleWad, config.drawdownRiskFactorWad);
                risk.reasonMask |= REASON_DRAWDOWN_DERISK;
            }
        }

        uint256 collateralBase = _min(account.collateralUsdWad, equity);
        uint256 unreservedCollateral;
        bool criticalMargin;
        if (account.reservedCollateralUsdWad >= collateralBase) {
            criticalMargin = true;
        } else {
            unreservedCollateral = collateralBase - account.reservedCollateralUsdWad;
            if (account.maintenanceMarginUsdWad >= unreservedCollateral) {
                criticalMargin = true;
            } else {
                uint256 buffer = unreservedCollateral - account.maintenanceMarginUsdWad;
                uint256 bufferRatioWad = _mulDivDown(buffer, WAD, equity);
                if (bufferRatioWad <= config.criticalMarginBufferWad) {
                    criticalMargin = true;
                } else if (bufferRatioWad < config.minMarginBufferWad) {
                    if (risk.mode != RiskMode.FLATTEN) risk.mode = RiskMode.DECREASE_ONLY;
                    risk.scaleWad = _min(risk.scaleWad, config.lowMarginRiskFactorWad);
                    risk.reasonMask |= REASON_LOW_MARGIN_DERISK;
                }
            }
        }

        if (criticalMargin) {
            risk.mode = RiskMode.FLATTEN;
            risk.scaleWad = 0;
            risk.reasonMask |= REASON_LOW_MARGIN_DERISK | REASON_CRITICAL_MARGIN;
        }

        if (unreservedCollateral != 0) {
            risk.collateralBudgetUsdWad = _mulDivDown(unreservedCollateral, config.maxCollateralUtilizationWad, WAD);
        }
    }

    function _initializeMarkets(
        PlanConfig calldata config,
        MarketInput[] calldata markets,
        uint256 equity,
        uint256 portfolioLeverage
    ) private pure returns (Work[] memory work) {
        work = new Work[](markets.length);
        for (uint256 i; i < markets.length; ++i) {
            MarketInput calldata market = markets[i];
            Work memory item;

            int256 bias = _clampSignedMagnitude(market.crowdBiasWad, market.maxAbsCrowdBiasWad);
            if (bias != market.crowdBiasWad) item.reasonMask |= REASON_BIAS_CLAMPED;
            item.requestedWeightWad = market.baseWeightWad + bias;
            item.negative = item.requestedWeightWad < 0;

            uint256 exposureWeight = _mulDivDown(_abs(item.requestedWeightWad), portfolioLeverage, WAD);
            uint256 directionalCap = item.negative ? market.maxShortExposureWad : market.maxLongExposureWad;
            if (exposureWeight > directionalCap) {
                exposureWeight = directionalCap;
                item.reasonMask |= REASON_ASSET_CLAMPED;
            }
            if (exposureWeight > config.maxConcentrationExposureWad) {
                exposureWeight = config.maxConcentrationExposureWad;
                item.reasonMask |= REASON_CONCENTRATION_CLAMPED;
            }

            item.notionalUsdWad = _mulDivDown(equity, exposureWeight, WAD);
            if (market.maxPositionNotionalUsdWad != 0 && item.notionalUsdWad > market.maxPositionNotionalUsdWad) {
                item.notionalUsdWad = market.maxPositionNotionalUsdWad;
                item.reasonMask |= REASON_ASSET_CLAMPED;
            }
            if (equity != 0 && exposureWeight != 0 && item.notionalUsdWad == 0) {
                item.reasonMask |= REASON_TARGET_ROUNDED | REASON_TARGET_DUST;
            }

            item.exchangeLeverageWad = _clamp(
                market.requestedExchangeLeverageWad, market.minExchangeLeverageWad, market.maxExchangeLeverageWad
            );
            if (item.exchangeLeverageWad != market.requestedExchangeLeverageWad) {
                item.reasonMask |= REASON_EXCHANGE_LEVERAGE_CLAMPED;
            }

            if (!market.supported) {
                item.frozen = true;
                item.notionalUsdWad = 0;
                item.reasonMask |= REASON_UNSUPPORTED_MARKET;
            } else if (market.markPriceUsdWad == 0 || market.oraclePriceUsdWad == 0) {
                item.frozen = true;
                item.notionalUsdWad = 0;
                item.reasonMask |= REASON_INVALID_PRICE;
            } else {
                item.highPriceUsdWad = _max(market.markPriceUsdWad, market.oraclePriceUsdWad);
                item.lowPriceUsdWad = _min(market.markPriceUsdWad, market.oraclePriceUsdWad);

                if (
                    !_isFresh(market.markTimestamp, config.nowTimestamp, config.maxPriceAge, config.maxFuturePriceSkew)
                        || !_isFresh(
                            market.oracleTimestamp, config.nowTimestamp, config.maxPriceAge, config.maxFuturePriceSkew
                        )
                ) {
                    item.notionalUsdWad = 0;
                    item.reasonMask |= REASON_STALE_PRICE;
                }

                if (_productGreaterThan(
                        item.highPriceUsdWad - item.lowPriceUsdWad,
                        WAD,
                        item.lowPriceUsdWad,
                        config.maxPriceDeviationWad
                    )) {
                    item.notionalUsdWad = 0;
                    item.reasonMask |= REASON_PRICE_DEVIATION;
                }
            }
            work[i] = item;
        }
    }

    function _applyRiskScale(Work[] memory work, RiskContext memory risk) private pure {
        if (risk.reasonMask == 0 && risk.scaleWad == WAD) return;
        uint256 targetReasons = risk.reasonMask
            & (REASON_DRAWDOWN_DERISK
                | REASON_LOW_MARGIN_DERISK
                | REASON_UNDERWATER_EQUITY
                | REASON_CRITICAL_DRAWDOWN
                | REASON_CRITICAL_MARGIN);
        for (uint256 i; i < work.length; ++i) {
            if (!work[i].frozen) work[i].notionalUsdWad = _mulDivDown(work[i].notionalUsdWad, risk.scaleWad, WAD);
            work[i].reasonMask |= targetReasons;
        }
    }

    function _enforceLayerLimits(
        Work[] memory work,
        MarketInput[] calldata markets,
        LayerLimit[] calldata layers,
        uint256 equity
    ) private pure {
        for (uint256 layerIndex; layerIndex < layers.length; ++layerIndex) {
            uint32 layerId = layers[layerIndex].layerId;
            uint256 gross;
            for (uint256 i; i < work.length; ++i) {
                if (markets[i].layerId == layerId) gross += work[i].notionalUsdWad;
            }

            uint256 grossCap = _mulDivDown(equity, layers[layerIndex].maxGrossExposureWad, WAD);
            if (gross > grossCap) {
                for (uint256 i; i < work.length; ++i) {
                    if (markets[i].layerId != layerId) continue;
                    uint256 scaled = _mulDivDown(work[i].notionalUsdWad, grossCap, gross);
                    if (scaled != work[i].notionalUsdWad) work[i].reasonMask |= REASON_LAYER_GROSS_CLAMPED;
                    work[i].notionalUsdWad = scaled;
                }
            }

            uint256 longNotional;
            uint256 shortNotional;
            for (uint256 i; i < work.length; ++i) {
                if (markets[i].layerId != layerId) continue;
                if (work[i].negative) shortNotional += work[i].notionalUsdWad;
                else longNotional += work[i].notionalUsdWad;
            }
            uint256 netCap = _mulDivDown(equity, layers[layerIndex].maxAbsNetExposureWad, WAD);
            _scaleMajoritySide(
                work, markets, layerId, true, longNotional, shortNotional, netCap, REASON_LAYER_NET_CLAMPED
            );
        }
    }

    function _enforcePortfolioLimits(Work[] memory work, PlanConfig calldata config, uint256 equity) private pure {
        uint256 gross;
        for (uint256 i; i < work.length; ++i) {
            gross += work[i].notionalUsdWad;
        }
        uint256 grossCap = _mulDivDown(equity, config.maxGrossExposureWad, WAD);
        if (gross > grossCap) {
            for (uint256 i; i < work.length; ++i) {
                uint256 scaled = _mulDivDown(work[i].notionalUsdWad, grossCap, gross);
                if (scaled != work[i].notionalUsdWad) work[i].reasonMask |= REASON_GROSS_CLAMPED;
                work[i].notionalUsdWad = scaled;
            }
        }

        uint256 longNotional;
        uint256 shortNotional;
        for (uint256 i; i < work.length; ++i) {
            if (work[i].negative) shortNotional += work[i].notionalUsdWad;
            else longNotional += work[i].notionalUsdWad;
        }
        uint256 netCap = _mulDivDown(equity, config.maxAbsNetExposureWad, WAD);
        uint256 absoluteNet = longNotional > shortNotional ? longNotional - shortNotional : shortNotional - longNotional;
        if (absoluteNet > netCap) {
            // Scaling both signs preserves layer ratios in exact arithmetic; the post-collateral
            // net check catches any one-wei residual introduced by per-market floor rounding.
            for (uint256 i; i < work.length; ++i) {
                uint256 scaled = _mulDivDown(work[i].notionalUsdWad, netCap, absoluteNet);
                if (scaled != work[i].notionalUsdWad) work[i].reasonMask |= REASON_NET_CLAMPED;
                work[i].notionalUsdWad = scaled;
            }
        }
    }

    function _scaleMajoritySide(
        Work[] memory work,
        MarketInput[] calldata markets,
        uint32 layerId,
        bool filterLayer,
        uint256 longNotional,
        uint256 shortNotional,
        uint256 netCap,
        uint256 reason
    ) private pure {
        bool scaleLong;
        uint256 majority;
        uint256 allowed;
        if (longNotional > shortNotional && longNotional - shortNotional > netCap) {
            scaleLong = true;
            majority = longNotional;
            allowed = shortNotional + netCap;
        } else if (shortNotional > longNotional && shortNotional - longNotional > netCap) {
            majority = shortNotional;
            allowed = longNotional + netCap;
        } else {
            return;
        }

        for (uint256 i; i < work.length; ++i) {
            if (filterLayer && markets[i].layerId != layerId) continue;
            if ((scaleLong && work[i].negative) || (!scaleLong && !work[i].negative)) continue;
            uint256 scaled = _mulDivDown(work[i].notionalUsdWad, allowed, majority);
            if (scaled != work[i].notionalUsdWad) work[i].reasonMask |= reason;
            work[i].notionalUsdWad = scaled;
        }
    }

    function _enforceCollateral(Work[] memory work, uint256 collateralBudgetUsdWad)
        private
        pure
        returns (uint256 finalMargin)
    {
        uint256 requiredMargin;
        uint256 nonzero;
        for (uint256 i; i < work.length; ++i) {
            if (work[i].notionalUsdWad == 0) continue;
            requiredMargin += _mulDivUp(work[i].notionalUsdWad, WAD, work[i].exchangeLeverageWad);
            ++nonzero;
        }
        if (requiredMargin <= collateralBudgetUsdWad) return requiredMargin;

        uint256 adjustedBudget = collateralBudgetUsdWad > nonzero ? collateralBudgetUsdWad - nonzero : 0;
        for (uint256 i; i < work.length; ++i) {
            uint256 scaled = _mulDivDown(work[i].notionalUsdWad, adjustedBudget, requiredMargin);
            if (scaled != work[i].notionalUsdWad) work[i].reasonMask |= REASON_COLLATERAL_CLAMPED;
            work[i].notionalUsdWad = scaled;
            if (scaled != 0) finalMargin += _mulDivUp(scaled, WAD, work[i].exchangeLeverageWad);
        }
        if (finalMargin > collateralBudgetUsdWad) revert MathOverflow();
    }

    function _notionalNetLimitsHold(
        PlanConfig calldata config,
        LayerLimit[] calldata layers,
        MarketInput[] calldata markets,
        Work[] memory work,
        uint256 equity
    ) private pure returns (bool) {
        uint256[] memory layerLong = new uint256[](layers.length);
        uint256[] memory layerShort = new uint256[](layers.length);
        uint256 longNotional;
        uint256 shortNotional;
        for (uint256 i; i < work.length; ++i) {
            uint256 layerIndex = _layerIndex(layers, markets[i].layerId);
            if (work[i].negative) {
                shortNotional += work[i].notionalUsdWad;
                layerShort[layerIndex] += work[i].notionalUsdWad;
            } else {
                longNotional += work[i].notionalUsdWad;
                layerLong[layerIndex] += work[i].notionalUsdWad;
            }
        }

        uint256 globalNet = longNotional > shortNotional ? longNotional - shortNotional : shortNotional - longNotional;
        if (globalNet > _mulDivDown(equity, config.maxAbsNetExposureWad, WAD)) return false;
        for (uint256 i; i < layers.length; ++i) {
            uint256 layerNet =
                layerLong[i] > layerShort[i] ? layerLong[i] - layerShort[i] : layerShort[i] - layerLong[i];
            if (layerNet > _mulDivDown(equity, layers[i].maxAbsNetExposureWad, WAD)) return false;
        }
        return true;
    }

    function _zeroUnsafeNotionals(Work[] memory work) private pure {
        for (uint256 i; i < work.length; ++i) {
            if (work[i].notionalUsdWad != 0) {
                work[i].notionalUsdWad = 0;
                work[i].reasonMask |= REASON_NET_CLAMPED | REASON_EXECUTABLE_CONSTRAINT_STOP | REASON_INCREASE_BLOCKED;
            }
        }
    }

    function _sizeTargets(Work[] memory work, MarketInput[] calldata markets, RiskMode mode) private pure {
        for (uint256 i; i < work.length; ++i) {
            MarketInput calldata market = markets[i];
            Work memory item = work[i];

            if (item.frozen) {
                item.executableTargetSize = market.currentSize;
                work[i] = item;
                continue;
            }

            uint256 scale = 10 ** uint256(market.sizeDecimals);
            uint256 sizeCap = market.maxPositionSize == 0 ? uint256(type(int256).max) : market.maxPositionSize;
            uint256 rawAtoms;
            if (_productGreaterThan(item.notionalUsdWad, scale, sizeCap, item.highPriceUsdWad)) {
                rawAtoms = sizeCap;
                item.reasonMask |= REASON_ASSET_CLAMPED | REASON_TARGET_ROUNDED;
            } else {
                rawAtoms = _mulDivDown(item.notionalUsdWad, scale, item.highPriceUsdWad);
                if (mulmod(item.notionalUsdWad, scale, item.highPriceUsdWad) != 0) {
                    item.reasonMask |= REASON_TARGET_ROUNDED;
                }
            }
            uint256 roundedAtoms = rawAtoms - (rawAtoms % market.sizeIncrement);
            if (roundedAtoms != rawAtoms) item.reasonMask |= REASON_TARGET_ROUNDED;

            if (item.notionalUsdWad != 0 && roundedAtoms == 0) {
                item.reasonMask |= REASON_TARGET_ROUNDED | REASON_TARGET_DUST;
            } else if (
                roundedAtoms != 0
                    && !_meetsMinimumNotional(roundedAtoms, item.lowPriceUsdWad, scale, market.minOrderNotionalUsdWad)
            ) {
                roundedAtoms = 0;
                item.reasonMask |= REASON_TARGET_DUST;
            }

            int256 roundedTarget = _fromMagnitude(roundedAtoms, item.negative);
            item.roundedTargetSize = roundedTarget;
            bool blocked;
            (item.executableTargetSize, blocked) = _riskLimitedTarget(market.currentSize, roundedTarget, mode);
            if (blocked) item.reasonMask |= REASON_INCREASE_BLOCKED;
            work[i] = item;
        }
    }

    function _riskLimitedTarget(int256 current, int256 target, RiskMode mode)
        private
        pure
        returns (int256 limitedTarget, bool blocked)
    {
        if (mode == RiskMode.NORMAL) return (target, false);
        if (mode == RiskMode.FLATTEN || target == 0) return (0, false);
        if (current == 0) return (0, true);
        if (_differentSigns(current, target)) return (0, true);
        if (_abs(target) > _abs(current)) return (current, true);
        return (target, false);
    }

    function _finalizeExecutability(
        Work[] memory work,
        MarketInput[] calldata markets,
        RiskMode mode,
        bool marketSafetyFault
    ) private pure {
        bool blockIncreases = marketSafetyFault || mode != RiskMode.NORMAL;

        for (uint256 i; i < work.length; ++i) {
            int256 current = markets[i].currentSize;
            int256 target = work[i].executableTargetSize;
            if (!_needsReduction(current, target)) continue;
            int256 reduction = _differentSigns(current, target) ? -current : target - current;
            if (!_meetsMinimumOrder(reduction, markets[i], work[i])) {
                work[i].executableTargetSize = current;
                work[i].reasonMask |= REASON_ORDER_DUST;
                blockIncreases = true;
            }
        }

        for (uint256 i; i < work.length; ++i) {
            int256 current = markets[i].currentSize;
            int256 target = work[i].executableTargetSize;
            if (!_needsIncrease(current, target)) continue;

            if (blockIncreases) {
                work[i].executableTargetSize = _differentSigns(current, target) ? int256(0) : current;
                work[i].reasonMask |= REASON_INCREASE_BLOCKED;
                continue;
            }

            int256 increase = _differentSigns(current, target) ? target : target - current;
            if (!_meetsMinimumOrder(increase, markets[i], work[i])) {
                work[i].executableTargetSize = _differentSigns(current, target) ? int256(0) : current;
                work[i].reasonMask |= REASON_ORDER_DUST;
            }
        }

        for (uint256 i; i < work.length; ++i) {
            if (_differentSigns(markets[i].currentSize, work[i].executableTargetSize)) {
                work[i].reasonMask |= REASON_SIGN_FLIP;
            }
            if (markets[i].currentSize == work[i].executableTargetSize) {
                work[i].reasonMask |= REASON_ALREADY_AT_TARGET;
            }
        }
    }

    /// @dev Discrete lots, decrease-only clipping, or an unexecutable dust order can change net
    ///      exposure after ideal-notional limits have run. Validate the positions the executor can
    ///      actually reach; an indivisible unsafe batch is stopped atomically by the caller.
    function _executableConstraintsHold(
        PlanConfig calldata config,
        LayerLimit[] calldata layers,
        MarketInput[] calldata markets,
        Work[] memory work,
        uint256 equity,
        uint256 collateralBudgetUsdWad
    ) private pure returns (bool) {
        ExecutableLimits memory limits = ExecutableLimits({
            equity: equity,
            grossCap: _mulDivDown(equity, config.maxGrossExposureWad, WAD),
            concentrationCap: _mulDivDown(equity, config.maxConcentrationExposureWad, WAD),
            collateralBudget: collateralBudgetUsdWad
        });
        ExecutableTotals memory totals;
        totals.layerLongHigh = new uint256[](layers.length);
        totals.layerLongLow = new uint256[](layers.length);
        totals.layerShortHigh = new uint256[](layers.length);
        totals.layerShortLow = new uint256[](layers.length);

        for (uint256 i; i < work.length; ++i) {
            uint256 layerIndex = _layerIndex(layers, markets[i].layerId);
            if (!_accumulateExecutableMarket(markets[i], work[i], layerIndex, limits, totals)) return false;
        }

        return _executableTotalsHold(config, layers, totals, equity);
    }

    function _executableTotalsHold(
        PlanConfig calldata config,
        LayerLimit[] calldata layers,
        ExecutableTotals memory totals,
        uint256 equity
    ) private pure returns (bool) {
        uint256 netCap = _mulDivDown(equity, config.maxAbsNetExposureWad, WAD);
        if (
            (totals.longHigh > totals.shortLow && totals.longHigh - totals.shortLow > netCap)
                || (totals.shortHigh > totals.longLow && totals.shortHigh - totals.longLow > netCap)
        ) return false;
        for (uint256 i; i < layers.length; ++i) {
            uint256 layerGross = totals.layerLongHigh[i] + totals.layerShortHigh[i];
            uint256 layerPositiveNet = totals.layerLongHigh[i] > totals.layerShortLow[i]
                ? totals.layerLongHigh[i] - totals.layerShortLow[i]
                : 0;
            uint256 layerNegativeNet = totals.layerShortHigh[i] > totals.layerLongLow[i]
                ? totals.layerShortHigh[i] - totals.layerLongLow[i]
                : 0;
            uint256 layerNetCap = _mulDivDown(equity, layers[i].maxAbsNetExposureWad, WAD);
            if (
                layerGross > _mulDivDown(equity, layers[i].maxGrossExposureWad, WAD) || layerPositiveNet > layerNetCap
                    || layerNegativeNet > layerNetCap
            ) return false;
        }
        return true;
    }

    function _accumulateExecutableMarket(
        MarketInput calldata market,
        Work memory item,
        uint256 layerIndex,
        ExecutableLimits memory limits,
        ExecutableTotals memory totals
    ) private pure returns (bool) {
        // Frozen positions cannot be made enforceable here; all other increases remain blocked.
        if (item.frozen || item.executableTargetSize == 0) return true;

        uint256 scale = 10 ** uint256(market.sizeDecimals);
        uint256 magnitude = _abs(item.executableTargetSize);
        if (_productGreaterThan(magnitude, item.highPriceUsdWad, limits.grossCap, scale)) return false;
        uint256 highNotional = _mulDivUp(magnitude, item.highPriceUsdWad, scale);
        uint256 lowNotional = _mulDivDown(magnitude, item.lowPriceUsdWad, scale);

        uint256 directionalWeight =
            item.executableTargetSize < 0 ? market.maxShortExposureWad : market.maxLongExposureWad;
        uint256 directionalCap = _mulDivDown(limits.equity, directionalWeight, WAD);
        if (
            highNotional > directionalCap || highNotional > limits.concentrationCap
                || (market.maxPositionNotionalUsdWad != 0 && highNotional > market.maxPositionNotionalUsdWad)
                || (market.maxPositionSize != 0 && magnitude > market.maxPositionSize)
                || highNotional > limits.grossCap - totals.gross
        ) return false;
        totals.gross += highNotional;

        if (item.executableTargetSize < 0) {
            totals.shortHigh += highNotional;
            totals.shortLow += lowNotional;
            totals.layerShortHigh[layerIndex] += highNotional;
            totals.layerShortLow[layerIndex] += lowNotional;
        } else {
            totals.longHigh += highNotional;
            totals.longLow += lowNotional;
            totals.layerLongHigh[layerIndex] += highNotional;
            totals.layerLongLow[layerIndex] += lowNotional;
        }

        uint256 margin = _mulDivUp(highNotional, WAD, item.exchangeLeverageWad);
        if (totals.initialMargin > limits.collateralBudget || margin > limits.collateralBudget - totals.initialMargin) {
            return false;
        }
        totals.initialMargin += margin;
        return true;
    }

    function _stopUnsafeBatch(Work[] memory work, MarketInput[] calldata markets) private pure {
        for (uint256 i; i < work.length; ++i) {
            work[i].executableTargetSize = markets[i].currentSize;
            work[i].reasonMask |= REASON_EXECUTABLE_CONSTRAINT_STOP | REASON_INCREASE_BLOCKED;
        }
    }

    function _estimateExecutableMargin(Work[] memory work, MarketInput[] calldata markets)
        private
        pure
        returns (uint256 totalMargin)
    {
        for (uint256 i; i < work.length; ++i) {
            uint256 magnitude = _abs(work[i].executableTargetSize);
            if (magnitude == 0) continue;
            if (work[i].highPriceUsdWad == 0) return type(uint256).max;

            uint256 scale = 10 ** uint256(markets[i].sizeDecimals);
            if (_productGreaterThan(magnitude, work[i].highPriceUsdWad, type(uint256).max, scale)) {
                return type(uint256).max;
            }
            uint256 notional = _mulDivUp(magnitude, work[i].highPriceUsdWad, scale);
            uint256 margin = _mulDivUp(notional, WAD, work[i].exchangeLeverageWad);
            if (margin > type(uint256).max - totalMargin) return type(uint256).max;
            totalMargin += margin;
        }
    }

    function _makeTargets(Work[] memory work, MarketInput[] calldata markets, uint256 equity)
        private
        pure
        returns (Target[] memory targets)
    {
        targets = new Target[](work.length);
        for (uint256 i; i < work.length; ++i) {
            int256 notional = _fromMagnitude(work[i].notionalUsdWad, work[i].negative);
            int256 exposureWeight;
            if (equity != 0) {
                exposureWeight = _fromMagnitude(_mulDivDown(work[i].notionalUsdWad, WAD, equity), work[i].negative);
            }
            targets[i] = Target({
                marketId: markets[i].marketId,
                requestedWeightWad: work[i].requestedWeightWad,
                targetExposureWeightWad: exposureWeight,
                targetNotionalUsdWad: notional,
                roundedTargetSize: work[i].roundedTargetSize,
                executableTargetSize: work[i].executableTargetSize,
                exchangeLeverageWad: work[i].exchangeLeverageWad,
                conservativePriceUsdWad: work[i].highPriceUsdWad,
                reasonMask: work[i].reasonMask
            });
        }
    }

    function _makeDeltas(Work[] memory work, MarketInput[] calldata markets)
        private
        pure
        returns (TradeDelta[] memory deltas)
    {
        uint256 count;
        for (uint256 i; i < work.length; ++i) {
            int256 current = markets[i].currentSize;
            int256 target = work[i].executableTargetSize;
            if (_needsReduction(current, target)) ++count;
            if (_needsIncrease(current, target)) ++count;
        }
        deltas = new TradeDelta[](count);

        uint256 cursor;
        for (uint256 i; i < work.length; ++i) {
            int256 current = markets[i].currentSize;
            int256 target = work[i].executableTargetSize;
            if (!_needsReduction(current, target)) continue;
            bool flip = _differentSigns(current, target);
            deltas[cursor++] = TradeDelta({
                marketId: markets[i].marketId,
                sizeDelta: flip ? -current : target - current,
                reduceOnly: true,
                phase: DeltaPhase.REDUCE,
                requiresFlat: false
            });
        }
        for (uint256 i; i < work.length; ++i) {
            int256 current = markets[i].currentSize;
            int256 target = work[i].executableTargetSize;
            if (!_needsIncrease(current, target)) continue;
            bool flip = _differentSigns(current, target);
            deltas[cursor++] = TradeDelta({
                marketId: markets[i].marketId,
                sizeDelta: flip ? target : target - current,
                reduceOnly: false,
                phase: DeltaPhase.INCREASE,
                requiresFlat: flip
            });
        }
    }

    function _meetsMinimumOrder(int256 delta, MarketInput calldata market, Work memory item)
        private
        pure
        returns (bool)
    {
        if (delta == 0) return true;
        uint256 scale = 10 ** uint256(market.sizeDecimals);
        return _meetsMinimumNotional(_abs(delta), item.lowPriceUsdWad, scale, market.minOrderNotionalUsdWad);
    }

    function _meetsMinimumNotional(uint256 size, uint256 price, uint256 scale, uint256 minimumNotional)
        private
        pure
        returns (bool)
    {
        return !_productGreaterThan(minimumNotional, scale, size, price);
    }

    function _needsReduction(int256 current, int256 target) private pure returns (bool) {
        if (current == 0) return false;
        if (target == 0 || _differentSigns(current, target)) return true;
        return _abs(target) < _abs(current);
    }

    function _needsIncrease(int256 current, int256 target) private pure returns (bool) {
        if (target == 0) return false;
        if (current == 0 || _differentSigns(current, target)) return true;
        return _abs(target) > _abs(current);
    }

    function _differentSigns(int256 a, int256 b) private pure returns (bool) {
        return a != 0 && b != 0 && ((a < 0) != (b < 0));
    }

    function _layerExists(LayerLimit[] calldata layers, uint32 layerId) private pure returns (bool) {
        for (uint256 i; i < layers.length; ++i) {
            if (layers[i].layerId == layerId) return true;
            if (layers[i].layerId > layerId) return false;
        }
        return false;
    }

    function _layerIndex(LayerLimit[] calldata layers, uint32 layerId) private pure returns (uint256) {
        for (uint256 i; i < layers.length; ++i) {
            if (layers[i].layerId == layerId) return i;
        }
        // Validation proves every market layer exists before planning begins.
        revert MathOverflow();
    }

    function _isFresh(uint64 timestamp, uint64 nowTimestamp, uint64 maxAge, uint64 maxFutureSkew)
        private
        pure
        returns (bool)
    {
        if (timestamp > nowTimestamp) return timestamp - nowTimestamp <= maxFutureSkew;
        return nowTimestamp - timestamp <= maxAge;
    }

    function _clampSignedMagnitude(int256 value, uint256 maximum) private pure returns (int256) {
        uint256 magnitude = _abs(value);
        if (magnitude <= maximum) return value;
        return _fromMagnitude(maximum, value < 0);
    }

    function _fromMagnitude(uint256 magnitude, bool negative) private pure returns (int256) {
        if (magnitude > uint256(type(int256).max)) revert MathOverflow();
        // The preceding bound proves the uint256 value is representable as int256.
        // forge-lint: disable-next-line(unsafe-typecast)
        int256 signedMagnitude = int256(magnitude);
        return negative ? -signedMagnitude : signedMagnitude;
    }

    function _abs(int256 value) private pure returns (uint256) {
        if (value == type(int256).min) revert MathOverflow();
        return uint256(value < 0 ? -value : value);
    }

    function _clamp(uint256 value, uint256 minimum, uint256 maximum) private pure returns (uint256) {
        return value < minimum ? minimum : (value > maximum ? maximum : value);
    }

    function _min(uint256 a, uint256 b) private pure returns (uint256) {
        return a < b ? a : b;
    }

    function _max(uint256 a, uint256 b) private pure returns (uint256) {
        return a > b ? a : b;
    }

    /// @dev Compare two 512-bit products without truncating either side.
    function _productGreaterThan(uint256 leftA, uint256 leftB, uint256 rightA, uint256 rightB)
        private
        pure
        returns (bool)
    {
        (uint256 leftHigh, uint256 leftLow) = _fullProduct(leftA, leftB);
        (uint256 rightHigh, uint256 rightLow) = _fullProduct(rightA, rightB);
        return leftHigh > rightHigh || (leftHigh == rightHigh && leftLow > rightLow);
    }

    function _fullProduct(uint256 a, uint256 b) private pure returns (uint256 high, uint256 low) {
        assembly {
            let mm := mulmod(a, b, not(0))
            low := mul(a, b)
            high := sub(sub(mm, low), lt(mm, low))
        }
    }

    /// @dev Full-precision floor(x*y/denominator), adapted from the standard 512-bit mulDiv method.
    function _mulDivDown(uint256 x, uint256 y, uint256 denominator) private pure returns (uint256 result) {
        if (denominator == 0) revert MathOverflow();
        unchecked {
            uint256 prod0;
            uint256 prod1;
            assembly {
                let mm := mulmod(x, y, not(0))
                prod0 := mul(x, y)
                prod1 := sub(sub(mm, prod0), lt(mm, prod0))
            }
            if (prod1 == 0) return prod0 / denominator;
            if (denominator <= prod1) revert MathOverflow();

            uint256 remainder;
            assembly {
                remainder := mulmod(x, y, denominator)
                prod1 := sub(prod1, gt(remainder, prod0))
                prod0 := sub(prod0, remainder)
            }

            uint256 twos = denominator & (0 - denominator);
            assembly {
                denominator := div(denominator, twos)
                prod0 := div(prod0, twos)
                twos := add(div(sub(0, twos), twos), 1)
            }
            prod0 |= prod1 * twos;

            uint256 inverse = (3 * denominator) ^ 2;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            result = prod0 * inverse;
        }
    }

    function _mulDivUp(uint256 x, uint256 y, uint256 denominator) private pure returns (uint256) {
        uint256 result = _mulDivDown(x, y, denominator);
        if (mulmod(x, y, denominator) != 0) {
            if (result == type(uint256).max) revert MathOverflow();
            ++result;
        }
        return result;
    }
}
