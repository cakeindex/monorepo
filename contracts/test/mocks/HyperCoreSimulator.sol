// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { ICoreWriter } from "../../src/interfaces/ICoreWriter.sol";
import { CoreWriterActions } from "../../src/libraries/CoreWriterActions.sol";
import { HyperCoreTypes } from "../../src/hyperevm/HyperCoreTypes.sol";
import { PrecompileHyperCoreEngine } from "../harness/HyperCoreSimulator.sol";
import { CoreWriterSimulator } from "./CoreWriterSimulator.sol";

/// @notice Deterministic HyperCore simulator for the delayed CoreWriter lifecycle.
/// @dev This is intentionally a test contract. Configuration functions are permissionless so a
///      test can arrange fills, rejects, delays, unavailable markets, and precompile failures.
contract HyperCoreSimulator is ICoreWriter {
    uint16 public constant BPS = 10_000;

    enum ActionStatus {
        Unset,
        Queued,
        Executed,
        Rejected,
        Dropped
    }

    enum RejectReason {
        None,
        Forced,
        UnsupportedAction,
        MalformedAction,
        MarketNotConfigured,
        MarketUnavailable,
        InvalidTimeInForce,
        InvalidLotSize,
        MinTradeNotional,
        NoLiquidity,
        LimitPriceNotMarketable,
        ReduceOnlyViolation,
        PositionOverflow
    }

    struct Market {
        uint64 oraclePx;
        uint64 bid;
        uint64 ask;
        uint16 fillBps;
        uint8 szDecimals;
        bool available;
        bool configured;
    }

    struct QueuedAction {
        address user;
        uint64 executeAtL1Block;
        ActionStatus status;
        bool forceReject;
        bytes data;
    }

    struct LimitOrder {
        uint32 asset;
        bool isBuy;
        uint64 limitPx;
        uint64 size;
        bool reduceOnly;
        uint8 tif;
        uint128 cloid;
    }

    struct CancelOrder {
        uint32 asset;
        uint128 cloid;
    }

    bytes4 private constant LIMIT_ORDER_HEADER = CoreWriterActions.LIMIT_ORDER_HEADER;
    bytes4 private constant CANCEL_BY_CLOID_HEADER = CoreWriterActions.CANCEL_BY_CLOID_HEADER;
    uint8 private constant TIF_IOC = CoreWriterActions.TIF_IOC;

    mapping(uint32 asset => Market market) private _markets;
    mapping(address user => bool exists) private _coreUsers;
    mapping(address user => mapping(uint32 asset => int64 szi)) private _positions;
    mapping(bytes32 orderKey => bool open) private _openCloids;
    mapping(address user => uint256 count) private _openCloidCount;
    mapping(uint256 actionId => QueuedAction action) private _actions;

    uint256 public nextActionId;
    uint256 public pendingActionCount;
    uint64 private _l1BlockNumber = 1;

    uint64 public executionDelayBlocks = 1;
    bool public writerRevert;
    bool public readFailure;
    bool public rejectNext;
    bool public dropNext;

    PrecompileHyperCoreEngine private immutable _precompileEngine;

    error WriterReverted();
    error ReadPrecompileFailed();
    error MarketNotConfigured(uint32 asset);
    error InvalidSizeDecimals(uint8 szDecimals);
    error InvalidFillBps(uint16 fillBps);
    error InvalidOpenCloid();
    error L1BlockRegression(uint64 currentBlock, uint64 requestedBlock);
    error L1BlockOverflow();
    error PriceNormalizationOverflow(uint64 nativePrice, uint8 szDecimals);
    error UnknownAction(uint256 actionId);
    error AlreadyInstalled();
    error FixedAddressSimulatorAlreadyInstalled();
    error NotInstalled();
    error ZeroBlockAdvance();
    error UnsupportedPrecompile(address precompile);
    error InvalidFillPrecision(uint64 fillSizeX8, uint8 sizeDecimals);
    error PositionOverflow(int256 resultingSize);
    error SpotMarketNotConfigured(uint32 spot);
    error InvalidSpotFillPrecision(uint64 fillSizeX8, uint8 weiDecimals);
    error SpotBalanceOverflow(uint64 current, uint64 added);
    error InsufficientSpotBalance(uint64 available, uint64 removed);
    error InvalidReduceOnlyFill(int64 currentPosition, int256 signedDelta);
    error InvalidSeedSpotBalance(uint64 total, uint64 hold, uint64 available);

    constructor() {
        _precompileEngine = new PrecompileHyperCoreEngine();
    }

    event ActionQueued(
        uint256 indexed actionId,
        address indexed user,
        bytes4 indexed header,
        uint64 executeAtL1Block,
        bool forceReject
    );
    event ActionExecuted(uint256 indexed actionId, address indexed user, bytes4 indexed header);
    event ActionRejected(
        uint256 indexed actionId, address indexed user, bytes4 indexed header, RejectReason reason
    );
    event ActionDropped(uint256 indexed actionId, address indexed user, bytes4 indexed header);
    event OrderFilled(
        uint256 indexed actionId,
        address indexed user,
        uint32 indexed asset,
        bool isBuy,
        bool reduceOnly,
        uint64 requestedSizeE8,
        uint64 filledSizeE8,
        int64 resultingPosition
    );
    event CloidSeeded(address indexed user, uint32 indexed asset, uint128 indexed cloid);
    event CloidCancelled(
        uint256 indexed actionId,
        address indexed user,
        uint32 indexed asset,
        uint128 cloid,
        bool existed
    );
    event L1BlockAdvanced(uint64 indexed l1BlockNumber);

    // -------------------------------------------------------------------------
    // Test configuration
    // -------------------------------------------------------------------------

    /// @param oraclePxRaw Oracle price in native HyperCore read precision.
    /// @param bid Best bid in native HyperCore read precision.
    /// @param ask Best ask in native HyperCore read precision.
    function configureMarket(
        uint32 asset,
        uint8 szDecimals,
        uint64 oraclePxRaw,
        uint64 bid,
        uint64 ask,
        uint16 fillBps,
        bool available
    ) external {
        if (szDecimals > 8) revert InvalidSizeDecimals(szDecimals);
        if (fillBps > BPS) revert InvalidFillBps(fillBps);

        // CoreWriter prices are uint64 E8. Reject a fixture that cannot be normalized into that
        // domain, rather than silently making every limit unmarketable through overflow.
        _checkedNormalizePrice(oraclePxRaw, szDecimals);
        _checkedNormalizePrice(bid, szDecimals);
        _checkedNormalizePrice(ask, szDecimals);

        _markets[asset] = Market({
            oraclePx: oraclePxRaw,
            bid: bid,
            ask: ask,
            fillBps: fillBps,
            szDecimals: szDecimals,
            available: available,
            configured: true
        });
    }

    function setMarketPrices(uint32 asset, uint64 oraclePxRaw, uint64 bid, uint64 ask) external {
        Market storage marketConfig = _configuredMarket(asset);
        _checkedNormalizePrice(oraclePxRaw, marketConfig.szDecimals);
        _checkedNormalizePrice(bid, marketConfig.szDecimals);
        _checkedNormalizePrice(ask, marketConfig.szDecimals);
        marketConfig.oraclePx = oraclePxRaw;
        marketConfig.bid = bid;
        marketConfig.ask = ask;
    }

    function setMarketAvailable(uint32 asset, bool available) external {
        _configuredMarket(asset).available = available;
    }

    function setMarketFillBps(uint32 asset, uint16 fillBps) external {
        if (fillBps > BPS) revert InvalidFillBps(fillBps);
        _configuredMarket(asset).fillBps = fillBps;
    }

    function setPosition(address user, uint32 asset, int64 szi) external {
        _configuredMarket(asset);
        _positions[user][asset] = szi;
    }

    function setCoreUserExists(address user, bool exists) external {
        _coreUsers[user] = exists;
    }

    function seedOpenCloid(address user, uint32 asset, uint128 cloid) external {
        _configuredMarket(asset);
        if (cloid == 0) revert InvalidOpenCloid();

        bytes32 key = _orderKey(user, asset, cloid);
        if (!_openCloids[key]) {
            _openCloids[key] = true;
            ++_openCloidCount[user];
            emit CloidSeeded(user, asset, cloid);
        }
    }

    function setExecutionDelayBlocks(uint64 delayBlocks) external {
        executionDelayBlocks = delayBlocks;
    }

    function setWriterRevert(bool enabled) external {
        writerRevert = enabled;
    }

    function setReadFailure(bool enabled) external {
        readFailure = enabled;
    }

    function setRejectNext(bool enabled) external {
        rejectNext = enabled;
    }

    function setDropNext(bool enabled) external {
        dropNext = enabled;
    }

    // -------------------------------------------------------------------------
    // CoreWriter
    // -------------------------------------------------------------------------

    function sendRawAction(bytes calldata data) external {
        if (writerRevert) revert WriterReverted();

        uint256 actionId = nextActionId++;
        bytes memory copiedData = data;
        bytes4 header = _header(copiedData);

        emit RawAction(msg.sender, copiedData);

        if (dropNext) {
            dropNext = false;
            QueuedAction storage dropped = _actions[actionId];
            dropped.user = msg.sender;
            dropped.executeAtL1Block = _l1BlockNumber;
            dropped.status = ActionStatus.Dropped;
            dropped.data = copiedData;
            emit ActionDropped(actionId, msg.sender, header);
            return;
        }

        uint256 executeAt = uint256(_l1BlockNumber) + uint256(executionDelayBlocks);
        if (executeAt > type(uint64).max) revert L1BlockOverflow();
        // The preceding bound check proves this narrowing conversion is lossless.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 executeAtL1Block = uint64(executeAt);

        bool forceReject = rejectNext;
        rejectNext = false;

        _actions[actionId] = QueuedAction({
            user: msg.sender,
            executeAtL1Block: executeAtL1Block,
            status: ActionStatus.Queued,
            forceReject: forceReject,
            data: copiedData
        });
        ++pendingActionCount;

        emit ActionQueued(actionId, msg.sender, header, executeAtL1Block, forceReject);
    }

    // -------------------------------------------------------------------------
    // Delayed HyperCore execution
    // -------------------------------------------------------------------------

    /// @notice Advances exactly one synthetic L1 block and executes every action now due.
    function advanceL1Block() external returns (uint64 newBlockNumber) {
        if (_l1BlockNumber == type(uint64).max) revert L1BlockOverflow();
        newBlockNumber = ++_l1BlockNumber;
        _processDueActions();
        emit L1BlockAdvanced(newBlockNumber);
    }

    /// @notice Sets a future synthetic L1 block and processes each intervening block in order.
    /// @dev Processing block-by-block preserves HyperCore's cancel-before-order ordering per block.
    function advanceToL1Block(uint64 requestedBlock) external {
        if (requestedBlock < _l1BlockNumber) {
            revert L1BlockRegression(_l1BlockNumber, requestedBlock);
        }

        while (_l1BlockNumber < requestedBlock) {
            ++_l1BlockNumber;
            _processDueActions();
            emit L1BlockAdvanced(_l1BlockNumber);
        }
    }

    /// @notice Executes zero-delay actions queued for the current synthetic L1 block.
    function processDueActions() external {
        _processDueActions();
    }

    function _processDueActions() private {
        // HyperCore sorts cancels ahead of GTC/IOC order actions within the same Core block.
        _processDuePass(true);
        _processDuePass(false);
    }

    function _processDuePass(bool cancels) private {
        uint256 actionCount = nextActionId;
        for (uint256 actionId; actionId < actionCount; ++actionId) {
            QueuedAction storage action = _actions[actionId];
            if (
                action.status != ActionStatus.Queued || action.executeAtL1Block > _l1BlockNumber
                    || (_header(action.data) == CANCEL_BY_CLOID_HEADER) != cancels
            ) {
                continue;
            }

            --pendingActionCount;

            bytes4 header = _header(action.data);
            if (action.forceReject) {
                action.status = ActionStatus.Rejected;
                emit ActionRejected(actionId, action.user, header, RejectReason.Forced);
                continue;
            }

            (bool accepted, RejectReason reason) = _executeAction(actionId, action);
            if (accepted) {
                action.status = ActionStatus.Executed;
                emit ActionExecuted(actionId, action.user, header);
            } else {
                action.status = ActionStatus.Rejected;
                emit ActionRejected(actionId, action.user, header, reason);
            }
        }
    }

    function _executeAction(uint256 actionId, QueuedAction storage action)
        private
        returns (bool accepted, RejectReason reason)
    {
        bytes4 header = _header(action.data);
        if (header == LIMIT_ORDER_HEADER) {
            (bool decoded, LimitOrder memory order) = _decodeLimitOrder(action.data);
            if (!decoded) return (false, RejectReason.MalformedAction);
            return _executeLimitOrder(actionId, action.user, order);
        }

        if (header == CANCEL_BY_CLOID_HEADER) {
            (bool decoded, CancelOrder memory order) = _decodeCancelOrder(action.data);
            if (!decoded) return (false, RejectReason.MalformedAction);
            _executeCancel(actionId, action.user, order);
            return (true, RejectReason.None);
        }

        return (false, RejectReason.UnsupportedAction);
    }

    function _executeLimitOrder(uint256 actionId, address user, LimitOrder memory order)
        private
        returns (bool accepted, RejectReason reason)
    {
        Market storage marketConfig = _markets[order.asset];
        if (!marketConfig.configured) return (false, RejectReason.MarketNotConfigured);

        (RejectReason fillReason, uint256 filledNative, uint256 sizeScale) =
            _calculateFill(marketConfig, order);
        if (fillReason != RejectReason.None) return (false, fillReason);

        return _applyPositionFill(actionId, user, order, filledNative, sizeScale);
    }

    function _calculateFill(Market storage marketConfig, LimitOrder memory order)
        private
        view
        returns (RejectReason reason, uint256 filledNative, uint256 sizeScale)
    {
        if (
            !marketConfig.available || marketConfig.bid == 0 || marketConfig.ask == 0
                || marketConfig.bid > marketConfig.ask
        ) {
            return (RejectReason.MarketUnavailable, 0, 0);
        }
        if (order.tif != TIF_IOC) return (RejectReason.InvalidTimeInForce, 0, 0);

        sizeScale = 10 ** (8 - uint256(marketConfig.szDecimals));
        if (order.size == 0 || uint256(order.size) % sizeScale != 0) {
            return (RejectReason.InvalidLotSize, 0, 0);
        }
        if (uint256(order.size) * uint256(order.limitPx) / 1e8 < 10e8) {
            return (RejectReason.MinTradeNotional, 0, 0);
        }

        uint64 marketPx = order.isBuy ? marketConfig.ask : marketConfig.bid;
        uint64 normalizedMarketPx = _checkedNormalizePrice(marketPx, marketConfig.szDecimals);
        bool marketable =
            order.isBuy ? order.limitPx >= normalizedMarketPx : order.limitPx <= normalizedMarketPx;
        if (!marketable) return (RejectReason.LimitPriceNotMarketable, 0, 0);
        if (marketConfig.fillBps == 0) return (RejectReason.NoLiquidity, 0, 0);

        uint256 requestedNative = uint256(order.size) / sizeScale;
        filledNative = requestedNative * uint256(marketConfig.fillBps) / BPS;
        if (filledNative == 0) return (RejectReason.NoLiquidity, 0, 0);

        return (RejectReason.None, filledNative, sizeScale);
    }

    function _applyPositionFill(
        uint256 actionId,
        address user,
        LimitOrder memory order,
        uint256 filledNative,
        uint256 sizeScale
    ) private returns (bool accepted, RejectReason reason) {
        int64 current = _positions[user][order.asset];
        if (order.reduceOnly) {
            if (order.isBuy) {
                if (current >= 0) return (false, RejectReason.ReduceOnlyViolation);
                // This branch proves the negated signed value is strictly positive.
                // forge-lint: disable-next-line(unsafe-typecast)
                uint256 shortSize = uint256(-int256(current));
                if (filledNative > shortSize) filledNative = shortSize;
            } else {
                if (current <= 0) return (false, RejectReason.ReduceOnlyViolation);
                // This branch proves the signed value is strictly positive.
                // forge-lint: disable-next-line(unsafe-typecast)
                uint256 longSize = uint256(int256(current));
                if (filledNative > longSize) filledNative = longSize;
            }
        }

        // filledNative is no larger than the decoded uint64 E8 order size.
        // forge-lint: disable-next-line(unsafe-typecast)
        int256 signedFill = int256(filledNative);
        int256 resulting = order.isBuy ? int256(current) + signedFill : int256(current) - signedFill;
        if (resulting < type(int64).min || resulting > type(int64).max) {
            return (false, RejectReason.PositionOverflow);
        }

        // The preceding range check proves this narrowing conversion is lossless.
        // forge-lint: disable-next-line(unsafe-typecast)
        int64 resultingPosition = int64(resulting);
        _positions[user][order.asset] = resultingPosition;

        uint256 filledE8Value = filledNative * sizeScale;
        // filledNative is at most requestedNative, so this product is at most order.size.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 filledSizeE8 = uint64(filledE8Value);
        _emitOrderFilled(actionId, user, order, filledSizeE8, resultingPosition);
        return (true, RejectReason.None);
    }

    function _emitOrderFilled(
        uint256 actionId,
        address user,
        LimitOrder memory order,
        uint64 filledSizeE8,
        int64 resultingPosition
    ) private {
        emit OrderFilled(
            actionId,
            user,
            order.asset,
            order.isBuy,
            order.reduceOnly,
            order.size,
            filledSizeE8,
            resultingPosition
        );
    }

    function _executeCancel(uint256 actionId, address user, CancelOrder memory order) private {
        bytes32 key = _orderKey(user, order.asset, order.cloid);
        bool existed = _openCloids[key];
        if (existed) {
            delete _openCloids[key];
            --_openCloidCount[user];
        }
        emit CloidCancelled(actionId, user, order.asset, order.cloid, existed);
    }

    // -------------------------------------------------------------------------
    // HyperCore read interface
    // -------------------------------------------------------------------------

    function coreUserExists(address user) external view returns (bool exists) {
        _checkRead();
        return _coreUsers[user];
    }

    function position(address user, uint32 asset) external view returns (int64 szi) {
        _checkRead();
        _requireConfigured(asset);
        return _positions[user][asset];
    }

    function oraclePx(uint32 asset) external view returns (uint64 price) {
        _checkRead();
        _requireConfigured(asset);
        return _markets[asset].oraclePx;
    }

    function bbo(uint32 asset) external view returns (uint64 bid, uint64 ask) {
        _checkRead();
        _requireConfigured(asset);
        Market storage marketConfig = _markets[asset];
        if (!marketConfig.available) return (0, 0);
        return (marketConfig.bid, marketConfig.ask);
    }

    function l1BlockNumber() external view returns (uint64 blockNumber) {
        _checkRead();
        return _l1BlockNumber;
    }

    function perpSzDecimals(uint32 asset) external view returns (uint8 szDecimals) {
        _checkRead();
        _requireConfigured(asset);
        return _markets[asset].szDecimals;
    }

    // -------------------------------------------------------------------------
    // Test inspection
    // -------------------------------------------------------------------------

    function getMarket(uint32 asset) external view returns (Market memory) {
        return _markets[asset];
    }

    function rawPosition(address user, uint32 asset) external view returns (int64) {
        return _positions[user][asset];
    }

    function hasOpenCloid(address user, uint32 asset, uint128 cloid) external view returns (bool) {
        return _openCloids[_orderKey(user, asset, cloid)];
    }

    function openCloidCount(address user) external view returns (uint256) {
        return _openCloidCount[user];
    }

    function getAction(uint256 actionId)
        external
        view
        returns (
            address user,
            uint64 executeAtL1Block,
            ActionStatus status,
            bool forceReject,
            bytes memory data
        )
    {
        if (actionId >= nextActionId) revert UnknownAction(actionId);
        QueuedAction storage action = _actions[actionId];
        return
            (action.user, action.executeAtL1Block, action.status, action.forceReject, action.data);
    }

    // -------------------------------------------------------------------------
    // Fixed-address precompile simulation
    // -------------------------------------------------------------------------

    function install(uint64 initialL1Block) external {
        _precompileEngine.install(initialL1Block);
    }

    function setPrecompileResponse(address precompile, bytes calldata input, bytes calldata output)
        external
    {
        _precompileEngine.setPrecompileResponse(precompile, input, output);
    }

    function setPrecompileGasBurn(address precompile, bytes calldata input) external {
        _precompileEngine.setPrecompileGasBurn(precompile, input);
    }

    function seedPosition(
        address account,
        uint32 perp,
        HyperCoreTypes.PerpPosition calldata seededPosition
    ) external {
        _precompileEngine.seedPosition(account, perp, seededPosition);
    }

    function seedPerpAsset(
        uint32 perp,
        string calldata coin,
        uint8 sizeDecimals,
        uint8 maxLeverage,
        bool onlyIsolated
    ) external {
        _precompileEngine.seedPerpAsset(perp, coin, sizeDecimals, maxLeverage, onlyIsolated);
    }

    function seedSpotMarket(
        uint32 spot,
        string calldata marketName,
        uint64 baseToken,
        uint64 quoteToken,
        string calldata tokenName,
        uint8 sizeDecimals,
        uint8 weiDecimals
    ) external {
        _precompileEngine.seedSpotMarket(
            spot, marketName, baseToken, quoteToken, tokenName, sizeDecimals, weiDecimals
        );
    }

    function seedSpotBalance(
        address account,
        uint64 token,
        HyperCoreTypes.SpotBalance calldata balance
    ) external {
        _precompileEngine.seedSpotBalance(account, token, balance);
    }

    function configureNextWriterAction(
        CoreWriterSimulator.Outcome outcome,
        uint64 delayL1Blocks,
        uint64 partialFillSizeX8,
        uint8 sizeDecimals,
        bool synchronousRevert
    ) external {
        _precompileEngine.configureNextWriterAction(
            outcome, delayL1Blocks, partialFillSizeX8, sizeDecimals, synchronousRevert
        );
    }

    function processWriterAction(uint256 index)
        external
        returns (CoreWriterSimulator.Settlement memory settlement)
    {
        return _precompileEngine.processWriterAction(index);
    }

    function advanceL1(uint64 blocks_) external {
        _precompileEngine.advanceL1(blocks_);
    }

    function corePosition(address account, uint32 perp)
        external
        view
        returns (HyperCoreTypes.PerpPosition memory)
    {
        return _precompileEngine.corePosition(account, perp);
    }

    function coreSpotBalance(address account, uint64 token)
        external
        view
        returns (HyperCoreTypes.SpotBalance memory)
    {
        return _precompileEngine.coreSpotBalance(account, token);
    }

    function writer() external view returns (CoreWriterSimulator) {
        return _precompileEngine.writer();
    }

    function currentL1Block() external view returns (uint64) {
        return _precompileEngine.currentL1Block();
    }

    function installed() external view returns (bool) {
        return _precompileEngine.installed();
    }

    // -------------------------------------------------------------------------
    // Safe fixed-width action decoding
    // -------------------------------------------------------------------------

    function _decodeLimitOrder(bytes memory data)
        private
        pure
        returns (bool valid, LimitOrder memory order)
    {
        // Four header bytes followed by seven 32-byte ABI words.
        if (data.length != 228) return (false, order);

        uint256 assetWord = _word(data, 4);
        uint256 isBuyWord = _word(data, 36);
        uint256 limitPxWord = _word(data, 68);
        uint256 sizeWord = _word(data, 100);
        uint256 reduceOnlyWord = _word(data, 132);
        uint256 tifWord = _word(data, 164);
        uint256 cloidWord = _word(data, 196);

        if (
            assetWord > type(uint32).max || isBuyWord > 1 || limitPxWord > type(uint64).max
                || sizeWord > type(uint64).max || reduceOnlyWord > 1 || tifWord > type(uint8).max
                || cloidWord > type(uint128).max
        ) {
            return (false, order);
        }

        // Every narrowing cast below is protected by the combined bounds check above.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint32 asset = uint32(assetWord);
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 limitPx = uint64(limitPxWord);
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 size = uint64(sizeWord);
        // forge-lint: disable-next-line(unsafe-typecast)
        uint8 tif = uint8(tifWord);
        // forge-lint: disable-next-line(unsafe-typecast)
        uint128 cloid = uint128(cloidWord);

        order = LimitOrder({
            asset: asset,
            isBuy: isBuyWord == 1,
            limitPx: limitPx,
            size: size,
            reduceOnly: reduceOnlyWord == 1,
            tif: tif,
            cloid: cloid
        });
        return (true, order);
    }

    function _decodeCancelOrder(bytes memory data)
        private
        pure
        returns (bool valid, CancelOrder memory order)
    {
        // Four header bytes followed by two 32-byte ABI words.
        if (data.length != 68) return (false, order);

        uint256 assetWord = _word(data, 4);
        uint256 cloidWord = _word(data, 36);
        if (assetWord > type(uint32).max || cloidWord > type(uint128).max) {
            return (false, order);
        }

        // Both narrowing casts are protected by the bounds check above.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint32 asset = uint32(assetWord);
        // forge-lint: disable-next-line(unsafe-typecast)
        uint128 cloid = uint128(cloidWord);
        order = CancelOrder({ asset: asset, cloid: cloid });
        return (true, order);
    }

    function _word(bytes memory data, uint256 offset) private pure returns (uint256 value) {
        assembly ("memory-safe") {
            value := mload(add(add(data, 0x20), offset))
        }
    }

    function _header(bytes memory data) private pure returns (bytes4 header) {
        if (data.length < 4) return bytes4(0);
        assembly ("memory-safe") {
            header := mload(add(data, 0x20))
        }
    }

    // -------------------------------------------------------------------------
    // Internal helpers
    // -------------------------------------------------------------------------

    function _configuredMarket(uint32 asset) private view returns (Market storage marketConfig) {
        marketConfig = _markets[asset];
        if (!marketConfig.configured) revert MarketNotConfigured(asset);
    }

    function _requireConfigured(uint32 asset) private view {
        if (!_markets[asset].configured) revert MarketNotConfigured(asset);
    }

    function _checkRead() private view {
        if (readFailure) revert ReadPrecompileFailed();
    }

    /// @dev Perp read prices use 10^(6-szDecimals), while CoreWriter prices use E8.
    function _checkedNormalizePrice(uint64 nativePrice, uint8 szDecimals)
        private
        pure
        returns (uint64 normalizedPrice)
    {
        uint256 scale = 10 ** (2 + uint256(szDecimals));
        uint256 normalized = uint256(nativePrice) * scale;
        if (normalized > type(uint64).max) {
            revert PriceNormalizationOverflow(nativePrice, szDecimals);
        }
        // The preceding bound check proves this narrowing conversion is lossless.
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64(normalized);
    }

    function _orderKey(address user, uint32 asset, uint128 cloid) private pure returns (bytes32) {
        return keccak256(abi.encode(user, asset, cloid));
    }
}
