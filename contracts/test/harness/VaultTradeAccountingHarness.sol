// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { CoreWriterAdapter } from "../../src/hyperevm/CoreWriterAdapter.sol";
import { HyperCoreTypes } from "../../src/hyperevm/HyperCoreTypes.sol";
import { IHyperCoreRead } from "../../src/hyperevm/interfaces/IHyperCoreRead.sol";

/// @title Minimal vault integration harness for asynchronous trade accounting
/// @notice Stands in only for the vault owned by blocking issues #2/#3. It serializes every
/// position-changing path, binds order decimals to validated metadata, observes partial exposure,
/// and proves that enqueue acknowledgement alone can never finalize a rebalance.
contract VaultTradeAccountingHarness {
    uint32 private constant FIRST_SPOT_ASSET_ID = 10_000;
    uint32 private constant MAX_SPOT_ASSET_ID = 100_000;

    /// @notice Conservative state of one in-flight vault rebalance.
    enum TradeStatus {
        None,
        Queued,
        Partial,
        Completed
    }

    /// @notice Read plane used to reconcile the order.
    enum ExposureKind {
        PerpPosition,
        SpotBalance
    }

    /// @notice One globally serialized in-flight rebalance record.
    struct PendingTrade {
        ExposureKind exposureKind;
        uint32 asset;
        uint64 spotToken;
        int256 startingExposure;
        int256 requestedDelta;
        uint64 queuedAtL1Block;
        uint128 cloid;
        bytes32 actionHash;
        TradeStatus status;
    }

    /// @notice Defensive HyperCore read boundary.
    // Lowercase preserves the natural mock interface name in this integration harness.
    // forge-lint: disable-next-line(screaming-snake-case-immutable)
    IHyperCoreRead public immutable reader;
    /// @notice Current in-flight trade record.
    PendingTrade public pendingTrade;
    /// @notice Latest exposure observed from a fresh snapshot, including partial fills.
    int256 public observedExposure;
    /// @notice Exposure at the most recently completed rebalance target.
    int256 public lastCompletedExposure;

    mapping(uint128 cloid => bool used) private _usedCloid;

    /// @notice A second action cannot be queued while execution remains unresolved.
    /// @param status Current in-flight state.
    error TradeAlreadyPending(TradeStatus status);
    /// @notice Reconciliation was requested with no unresolved action.
    error NoPendingTrade();
    /// @notice No strictly newer uint64 L1 block can exist after the queue snapshot.
    error L1BlockOverflow();
    /// @notice Observed execution moved opposite the request or exceeded it.
    /// @param observedDelta Signed observed exposure delta.
    /// @param requestedDelta Signed requested exposure delta.
    error UnexpectedExecution(int256 observedDelta, int256 requestedDelta);
    /// @notice Caller-supplied decimals did not match fresh validated metadata.
    /// @param asset HyperCore order asset ID.
    /// @param supplied Caller-supplied decimals.
    /// @param actual Metadata decimals.
    error AssetDecimalsMismatch(uint32 asset, uint8 supplied, uint8 actual);
    /// @notice A perp queue function received a spot ID or vice versa.
    /// @param asset Rejected HyperCore asset ID.
    /// @param expected Expected read plane.
    error WrongExposureKind(uint32 asset, ExposureKind expected);
    /// @notice Supplied spot base token did not match validated market metadata.
    /// @param supplied Supplied token index.
    /// @param actual Metadata base-token index.
    error SpotBaseTokenMismatch(uint64 supplied, uint64 actual);
    /// @notice A base-token index cannot be passed to the official uint32 metadata ABI.
    /// @param token Rejected token index.
    error TokenIndexOutOfRange(uint64 token);
    /// @notice A spot order size cannot be represented in Core wei without truncation.
    /// @param sizeX8 Order size scaled by 1e8.
    /// @param weiDecimals Base-token Core-wei decimals.
    error InvalidSpotSize(uint64 sizeX8, uint8 weiDecimals);
    /// @notice A client order ID was already used by this serialized vault writer.
    /// @param cloid Reused client order ID.
    error DuplicateCloid(uint128 cloid);

    /// @notice Creates the vault accounting harness.
    /// @param readAdapter Mockable defensive read implementation.
    constructor(IHyperCoreRead readAdapter) {
        reader = readAdapter;
    }

    /// @notice Queues one default-perp IOC while leaving completion state unchanged.
    /// @param order Validated CoreWriter IOC order with metadata-derived decimals.
    /// @return actionHash Enqueued action hash, never an execution receipt.
    function queueRebalance(CoreWriterAdapter.IocOrder calldata order) external returns (bytes32 actionHash) {
        _requireCanQueue(order.cloid);
        if (order.asset >= FIRST_SPOT_ASSET_ID) {
            revert WrongExposureKind(order.asset, ExposureKind.PerpPosition);
        }
        (int256 startingExposure, int256 requestedDelta, uint64 queuedAtL1Block) = _validatedPerpState(order);
        actionHash = CoreWriterAdapter.queueIocOrder(order);
        PendingTrade memory trade;
        trade.exposureKind = ExposureKind.PerpPosition;
        trade.asset = order.asset;
        trade.startingExposure = startingExposure;
        trade.requestedDelta = requestedDelta;
        trade.queuedAtL1Block = queuedAtL1Block;
        trade.cloid = order.cloid;
        trade.actionHash = actionHash;
        _recordQueuedTrade(trade);
    }

    /// @notice Queues one spot IOC and binds market/token decimals to validated reads.
    /// @param order Validated CoreWriter IOC order using asset ID `10_000 + spot index`.
    /// @param baseToken Expected HyperCore base-token index from vault allocation config.
    /// @return actionHash Enqueued action hash, never an execution receipt.
    function queueSpotRebalance(CoreWriterAdapter.IocOrder calldata order, uint64 baseToken)
        external
        returns (bytes32 actionHash)
    {
        _requireCanQueue(order.cloid);
        if (order.asset < FIRST_SPOT_ASSET_ID || order.asset >= MAX_SPOT_ASSET_ID) {
            revert WrongExposureKind(order.asset, ExposureKind.SpotBalance);
        }

        (int256 startingExposure, int256 requestedDelta, uint64 queuedAtL1Block) = _validatedSpotState(order, baseToken);
        actionHash = CoreWriterAdapter.queueIocOrder(order);
        PendingTrade memory trade;
        trade.exposureKind = ExposureKind.SpotBalance;
        trade.asset = order.asset;
        trade.spotToken = baseToken;
        trade.startingExposure = startingExposure;
        trade.requestedDelta = requestedDelta;
        trade.queuedAtL1Block = queuedAtL1Block;
        trade.cloid = order.cloid;
        trade.actionHash = actionHash;
        _recordQueuedTrade(trade);
    }

    /// @notice Reconciles only against an exposure snapshot strictly newer than enqueue.
    /// @return status Queued, partial, or completed state after observation.
    function reconcile() external returns (TradeStatus status) {
        PendingTrade memory pending = pendingTrade;
        if (pending.status != TradeStatus.Queued && pending.status != TradeStatus.Partial) {
            revert NoPendingTrade();
        }

        int256 currentExposure;
        if (pending.exposureKind == ExposureKind.PerpPosition) {
            (HyperCoreTypes.PerpPosition memory position,) =
                reader.perpPosition(address(this), pending.asset, pending.queuedAtL1Block + 1);
            currentExposure = int256(position.size);
        } else {
            (HyperCoreTypes.SpotBalance memory balance,) =
                reader.spotBalance(address(this), pending.spotToken, pending.queuedAtL1Block + 1);
            currentExposure = int256(uint256(balance.total));
        }

        observedExposure = currentExposure;
        int256 observedDelta = currentExposure - pending.startingExposure;
        if (observedDelta == pending.requestedDelta) {
            pendingTrade.status = TradeStatus.Completed;
            lastCompletedExposure = currentExposure;
        } else if (observedDelta == 0) {
            // A zero delta cannot distinguish continued delay from rejection.
        } else if (
            _sameDirection(observedDelta, pending.requestedDelta)
                && _magnitude(observedDelta) < _magnitude(pending.requestedDelta)
        ) {
            pendingTrade.status = TradeStatus.Partial;
        } else {
            revert UnexpectedExecution(observedDelta, pending.requestedDelta);
        }
        status = pendingTrade.status;
    }

    /// @notice Returns the current serialized trade status without tuple decoding.
    /// @return status Current vault harness state.
    function tradeStatus() external view returns (TradeStatus status) {
        status = pendingTrade.status;
    }

    /// @notice Rejects concurrent actions and reused client order IDs.
    /// @param cloid Candidate unique client order ID.
    function _requireCanQueue(uint128 cloid) private view {
        TradeStatus status = pendingTrade.status;
        if (status == TradeStatus.Queued || status == TradeStatus.Partial) revert TradeAlreadyPending(status);
        if (_usedCloid[cloid]) revert DuplicateCloid(cloid);
    }

    /// @notice Binds a default-perp order to fresh metadata and starting exposure.
    /// @param order Candidate perp IOC.
    /// @return startingExposure Signed raw starting position.
    /// @return requestedDelta Signed raw requested position delta.
    /// @return queuedAtL1Block Snapshot block observed before enqueue.
    function _validatedPerpState(CoreWriterAdapter.IocOrder calldata order)
        private
        view
        returns (int256 startingExposure, int256 requestedDelta, uint64 queuedAtL1Block)
    {
        (HyperCoreTypes.PerpAsset memory asset, HyperCoreTypes.ReadContext memory metadataContext) =
            reader.perpAsset(order.asset, 0);
        if (order.sizeDecimals != asset.sizeDecimals) {
            revert AssetDecimalsMismatch(order.asset, order.sizeDecimals, asset.sizeDecimals);
        }
        (HyperCoreTypes.PerpPosition memory position, HyperCoreTypes.ReadContext memory positionContext) =
            reader.perpPosition(address(this), order.asset, metadataContext.l1BlockNumber);

        uint64 lotMultiple = uint64(10 ** (8 - order.sizeDecimals));
        uint64 rawLots = order.sizeX8 / lotMultiple;
        startingExposure = int256(position.size);
        requestedDelta = order.isBuy ? int256(uint256(rawLots)) : -int256(uint256(rawLots));
        queuedAtL1Block = positionContext.l1BlockNumber;
    }

    /// @notice Binds a spot order to fresh market/token metadata and starting balance.
    /// @param order Candidate spot IOC.
    /// @param baseToken Expected allocation base-token index.
    /// @return startingExposure Unsigned total balance widened to int256.
    /// @return requestedDelta Signed requested Core-wei delta.
    /// @return queuedAtL1Block Snapshot block observed before enqueue.
    function _validatedSpotState(CoreWriterAdapter.IocOrder calldata order, uint64 baseToken)
        private
        view
        returns (int256 startingExposure, int256 requestedDelta, uint64 queuedAtL1Block)
    {
        uint32 spot = order.asset - FIRST_SPOT_ASSET_ID;
        (HyperCoreTypes.SpotMarket memory market, HyperCoreTypes.ReadContext memory marketContext) =
            reader.spotMarket(spot, 0);
        if (market.baseToken != baseToken) revert SpotBaseTokenMismatch(baseToken, market.baseToken);
        if (baseToken > type(uint32).max) revert TokenIndexOutOfRange(baseToken);

        // The explicit uint32 bound above makes this narrowing lossless.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint32 baseTokenIndex = uint32(baseToken);
        (HyperCoreTypes.Token memory token, HyperCoreTypes.ReadContext memory tokenContext) =
            reader.tokenMetadata(baseTokenIndex, marketContext.l1BlockNumber);
        if (order.sizeDecimals != token.sizeDecimals) {
            revert AssetDecimalsMismatch(order.asset, order.sizeDecimals, token.sizeDecimals);
        }
        (HyperCoreTypes.SpotBalance memory balance, HyperCoreTypes.ReadContext memory balanceContext) =
            reader.spotBalance(address(this), baseToken, tokenContext.l1BlockNumber);

        uint64 coreWeiMultiple = uint64(10 ** (8 - token.weiDecimals));
        if (order.sizeX8 % coreWeiMultiple != 0) revert InvalidSpotSize(order.sizeX8, token.weiDecimals);
        uint64 coreWeiDelta = order.sizeX8 / coreWeiMultiple;
        startingExposure = int256(uint256(balance.total));
        requestedDelta = order.isBuy ? int256(uint256(coreWeiDelta)) : -int256(uint256(coreWeiDelta));
        queuedAtL1Block = balanceContext.l1BlockNumber;
    }

    /// @notice Stores a successful EVM enqueue without changing completion status.
    /// @param trade Validated in-flight record with a successful enqueue hash.
    function _recordQueuedTrade(PendingTrade memory trade) private {
        if (trade.queuedAtL1Block == type(uint64).max) revert L1BlockOverflow();
        trade.status = TradeStatus.Queued;
        pendingTrade = trade;
        _usedCloid[trade.cloid] = true;
        observedExposure = trade.startingExposure;
        lastCompletedExposure = trade.startingExposure;
    }

    /// @notice Checks whether two nonzero signed deltas point in the same direction.
    /// @param left First signed delta.
    /// @param right Second signed delta.
    /// @return same True only when signs match.
    function _sameDirection(int256 left, int256 right) private pure returns (bool same) {
        same = (left > 0 && right > 0) || (left < 0 && right < 0);
    }

    /// @notice Computes magnitude without overflowing on `int256.min`.
    /// @param value Signed value.
    /// @return magnitude Absolute magnitude as uint256.
    function _magnitude(int256 value) private pure returns (uint256 magnitude) {
        // The nonnegative branch proves the signed-to-unsigned conversion is lossless.
        // forge-lint: disable-next-line(unsafe-typecast)
        magnitude = value >= 0 ? uint256(value) : uint256(-(value + 1)) + 1;
    }
}
