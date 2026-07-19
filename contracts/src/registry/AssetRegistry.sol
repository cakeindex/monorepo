// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { AssetRegistryTypes as T } from "./AssetRegistryTypes.sol";

/// @title CAKE Asset Registry
/// @notice Immutable instrument identity with atomic, delayed target and risk updates.
/// @dev Production construction is restricted further by `CakeAssetRegistry`, which uses
/// generated data committed to a checked official-metadata manifest.
abstract contract AssetRegistry {
    uint32 public constant BPS = 10_000;
    uint32 public constant MIN_LEVERAGE_BPS = 10_000;
    uint32 public constant HARD_MAX_LEVERAGE_BPS = 10_000;
    uint16 public constant HARD_MAX_ASSET_WEIGHT_BPS = 10_000;
    uint16 public constant HARD_MAX_SLIPPAGE_BPS = 500;
    uint64 public constant HARD_MAX_GROSS_TARGET_BPS = 10_000;
    /// @notice A layer may hold at most this many assets with a nonzero target weight.
    /// Zero-weight assets stay registered as voter-eligible candidates.
    uint8 public constant MAX_ACTIVE_PER_LAYER = 2;
    uint48 public constant MIN_UPDATE_DELAY = 48 hours;
    uint48 public constant MAX_UPDATE_DELAY = 30 days;
    uint48 public constant EXECUTION_WINDOW = 7 days;

    uint32 internal constant CORE_ASSET_OFFSET = 100_000;
    uint32 internal constant PERP_DEX_ASSET_STRIDE = 10_000;
    bytes32 internal constant OPERATION_DOMAIN = keccak256("CAKE_ASSET_REGISTRY_OPERATION_V1");
    bytes32 internal constant MANIFEST_DOMAIN = keccak256("CAKE_ASSET_MANIFEST_V2");

    enum UpdateKind {
        RISK,
        TARGET_WEIGHTS
    }

    error AssetCountMismatch(uint256 actual, uint256 expected);
    error AssetCountExceedsUint16(uint256 actual);
    error AssetNotFound(uint16 id);
    error DelistedMarket(uint16 id);
    error DuplicateDisplayName(string displayName);
    error DuplicatePerpIndex(uint16 perpIndex);
    error DuplicateReadPerpIndex(uint32 readPerpIndex);
    error DuplicateSymbol(string symbol);
    error DuplicateVenueSymbol(string venueSymbol);
    error EmptyManifestRoot();
    error EmptyString(uint16 id, uint8 field);
    error ExposureLimitExceeded(uint256 grossExposureBps);
    error IncorrectAssetId(uint16 actual, uint16 expected);
    error InvalidDecimals(uint16 id, uint8 sizeDecimals, uint8 maxPriceDecimals);
    error InvalidLayer(uint16 id, uint8 layer);
    error InvalidLeverageBand(uint16 id, uint32 minimumBps, uint32 maximumBps);
    error InvalidManifestRoot(bytes32 computed, bytes32 expected);
    error InvalidMarginConfiguration(uint16 id, bool onlyIsolated, uint8 marginMode);
    error InvalidPerpDexIndex(uint16 id, uint8 actual, uint8 expected);
    error InvalidPerpIndex(uint16 id, uint16 perpIndex, uint16 universeLength);
    error InvalidReadPerpIndex(uint16 id, uint32 actual, uint32 expected);
    error InvalidRiskParameters(uint16 id);
    error InvalidStringLength(uint16 id, uint8 field, uint256 length);
    error InvalidUpdateDelay(uint48 delay);
    error InvalidVenuePrefix(string venuePrefix);
    error InvalidVenueSymbol(uint16 id, string venueSymbol);
    error MarketDisabledWithTarget(uint16 id, int32 targetWeightBps);
    error NonDeterministicOrder(uint16 previousId, uint16 currentId);
    error OperationAlreadyScheduled(bytes32 operationId);
    error OperationExpired(bytes32 operationId, uint48 expiresAt);
    error OperationNotPending(bytes32 operationId);
    error OperationNotReady(bytes32 operationId, uint48 executeAfter);
    error StaleOperation(bytes32 operationId);
    error TooManyActiveAssetsInLayer(T.Layer layer, uint256 count);
    error Unauthorized(address caller);
    error UnsupportedChain(uint256 actual, uint256 expected);
    error UnsupportedCollateralToken(uint64 collateralToken);
    error WeightExceedsAssetLimit(uint16 id, int32 targetWeightBps, uint16 maximumBps);
    error WrongTargetVectorLength(uint256 actual, uint256 expected);
    error ZeroAddress();
    error ZeroUniverseLength();

    event UpdateScheduled(
        bytes32 indexed operationId,
        UpdateKind indexed kind,
        uint16 indexed scope,
        bytes32 payloadHash,
        uint48 executeAfter,
        uint48 expiresAt
    );
    event UpdateCancelled(bytes32 indexed operationId, UpdateKind indexed kind, uint16 indexed scope);
    event RiskParametersUpdated(
        bytes32 indexed operationId, uint16 indexed id, bytes32 oldRiskHash, bytes32 newRiskHash
    );
    event TargetWeightUpdated(bytes32 indexed operationId, uint16 indexed id, int32 oldWeightBps, int32 newWeightBps);
    event TargetWeightsActivated(bytes32 indexed operationId, uint64 grossExposureBps, int64 netExposureBps);

    struct PendingOperation {
        uint48 executeAfter;
        UpdateKind kind;
        uint16 scope;
    }

    struct ManifestContext {
        uint256 deploymentChainId;
        string venuePrefix;
        bytes32 dexNameHash;
        bytes32 venuePrefixHash;
        uint8 perpDexIndex;
        uint16 universeLength;
        uint64 collateralToken;
        bytes32 sourceMetadataSha256;
    }

    struct ManifestRow {
        uint16 id;
        uint8 layer;
        uint8 perpDexIndex;
        uint16 perpIndex;
        uint32 readPerpIndex;
        uint32 coreId;
        uint32 marginTableId;
        uint64 collateralToken;
        uint8 sizeDecimals;
        uint8 maxPriceDecimals;
        uint8 venueMaxLeverage;
        uint8 marginMode;
        bool onlyIsolated;
        bool isDelisted;
        bytes32 dexNameHash;
        bytes32 displayNameHash;
        bytes32 symbolHash;
        bytes32 venueSymbolHash;
        bytes32 sourceMetadataSha256;
        bytes32 riskHash;
        int32 targetWeightBps;
    }

    address public immutable admin;
    uint256 public immutable deploymentChainId;
    uint48 public immutable updateDelay;
    uint8 public immutable perpDexIndex;
    uint16 public immutable universeLength;
    uint64 public immutable collateralToken;
    bytes32 public immutable manifestRoot;
    bytes32 public immutable sourceMetadataSha256;

    string public dexName;
    string public venuePrefix;

    T.Asset[] internal _assets;
    mapping(bytes32 => uint16) internal _idPlusOneForKey;
    mapping(bytes32 => uint16) internal _idPlusOneForDisplayName;
    mapping(bytes32 => uint16) internal _idPlusOneForSymbol;
    mapping(bytes32 => uint16) internal _idPlusOneForVenueSymbol;
    mapping(bytes32 => uint16) internal _idPlusOneForPerpIndex;
    mapping(bytes32 => uint16) internal _idPlusOneForReadPerpIndex;

    mapping(bytes32 => PendingOperation) public pendingOperations;
    mapping(uint16 => bytes32) public pendingRiskOperation;
    bytes32 public pendingTargetOperation;

    uint64 internal _grossExposureBps;
    int64 internal _netExposureBps;
    uint64[5] internal _layerGrossExposureBps;
    int64[5] internal _layerNetExposureBps;

    modifier onlyAdmin() {
        if (msg.sender != admin) revert Unauthorized(msg.sender);
        _;
    }

    constructor(
        address admin_,
        uint256 deploymentChainId_,
        uint48 updateDelay_,
        string memory dexName_,
        string memory venuePrefix_,
        uint8 perpDexIndex_,
        uint16 universeLength_,
        uint64 collateralToken_,
        bytes32 expectedManifestRoot_,
        bytes32 sourceMetadataSha256_,
        T.AssetInit[] memory initialAssets_
    ) {
        if (admin_ == address(0)) revert ZeroAddress();
        if (block.chainid != deploymentChainId_) {
            revert UnsupportedChain(block.chainid, deploymentChainId_);
        }
        if (updateDelay_ < MIN_UPDATE_DELAY || updateDelay_ > MAX_UPDATE_DELAY) {
            revert InvalidUpdateDelay(updateDelay_);
        }
        if (universeLength_ == 0 || universeLength_ > PERP_DEX_ASSET_STRIDE) {
            revert ZeroUniverseLength();
        }
        if (expectedManifestRoot_ == bytes32(0) || sourceMetadataSha256_ == bytes32(0)) {
            revert EmptyManifestRoot();
        }
        if (bytes(dexName_).length == 0 || bytes(dexName_).length > 15) {
            revert InvalidStringLength(0, 3, bytes(dexName_).length);
        }
        if (
            bytes(venuePrefix_).length == 0 || bytes(venuePrefix_).length > 16
                || !_sameString(venuePrefix_, string.concat(dexName_, ":"))
        ) {
            revert InvalidVenuePrefix(venuePrefix_);
        }
        if (collateralToken_ != 0) revert UnsupportedCollateralToken(collateralToken_);
        // IDs use zero as a valid value and lookups store `id + 1`, so at most 65,535 rows fit.
        if (initialAssets_.length > type(uint16).max) {
            revert AssetCountExceedsUint16(initialAssets_.length);
        }

        admin = admin_;
        deploymentChainId = deploymentChainId_;
        updateDelay = updateDelay_;
        dexName = dexName_;
        venuePrefix = venuePrefix_;
        perpDexIndex = perpDexIndex_;
        universeLength = universeLength_;
        collateralToken = collateralToken_;
        sourceMetadataSha256 = sourceMetadataSha256_;

        ManifestContext memory context;
        context.deploymentChainId = deploymentChainId_;
        context.venuePrefix = venuePrefix_;
        context.dexNameHash = keccak256(bytes(dexName_));
        context.venuePrefixHash = keccak256(bytes(venuePrefix_));
        context.perpDexIndex = perpDexIndex_;
        context.universeLength = universeLength_;
        context.collateralToken = collateralToken_;
        context.sourceMetadataSha256 = sourceMetadataSha256_;

        (bytes32 rollingRoot, uint64 gross, int64 net) = _initializeAssets(initialAssets_, context);
        if (gross > HARD_MAX_GROSS_TARGET_BPS) revert ExposureLimitExceeded(gross);
        if (rollingRoot != expectedManifestRoot_) {
            revert InvalidManifestRoot(rollingRoot, expectedManifestRoot_);
        }

        _grossExposureBps = gross;
        _netExposureBps = net;
        manifestRoot = rollingRoot;
    }

    /// @dev Kept out of the constructor to avoid exhausting the legacy code generator's stack.
    function _initializeAssets(T.AssetInit[] memory initialAssets_, ManifestContext memory context)
        private
        returns (bytes32 rollingRoot, uint64 gross, int64 net)
    {
        rollingRoot = keccak256(
            abi.encode(
                MANIFEST_DOMAIN,
                context.deploymentChainId,
                context.dexNameHash,
                context.venuePrefixHash,
                context.perpDexIndex,
                context.universeLength,
                context.collateralToken,
                context.sourceMetadataSha256,
                initialAssets_.length
            )
        );

        uint256[5] memory activePerLayer;
        for (uint16 i; i < initialAssets_.length; ++i) {
            T.AssetInit memory item = initialAssets_[i];
            _validateIdentity(item, i, context.venuePrefix, context.perpDexIndex, context.universeLength);
            _validateRiskAndWeight(item.id, item.venueMaxLeverage, item.risk, item.targetWeightBps);
            if (item.targetWeightBps != 0) {
                activePerLayer[item.layer] += 1;
                if (activePerLayer[item.layer] > MAX_ACTIVE_PER_LAYER) {
                    revert TooManyActiveAssetsInLayer(T.Layer(item.layer), activePerLayer[item.layer]);
                }
            }

            bytes32 key = assetKey(item.perpDexIndex, item.venueSymbol);
            _writeUniqueLookups(item, key);
            _validateOrder(item, i);

            uint32 coreId = _coreAssetId(item.perpDexIndex, item.perpIndex);
            _assets.push(
                T.Asset({
                    key: key,
                    id: item.id,
                    layer: T.Layer(item.layer),
                    perpDexIndex: item.perpDexIndex,
                    perpIndex: item.perpIndex,
                    readPerpIndex: item.readPerpIndex,
                    actionAssetId: coreId,
                    marginTableId: item.marginTableId,
                    sizeDecimals: item.sizeDecimals,
                    maxPriceDecimals: item.maxPriceDecimals,
                    venueMaxLeverage: item.venueMaxLeverage,
                    marginMode: T.MarginMode(item.marginMode),
                    onlyIsolated: item.onlyIsolated,
                    isDelisted: item.isDelisted,
                    displayName: item.displayName,
                    symbol: item.symbol,
                    venueSymbol: item.venueSymbol,
                    risk: item.risk,
                    targetWeightBps: item.targetWeightBps
                })
            );

            (uint64 absoluteWeight, int64 signedWeight) = _weightParts(item.targetWeightBps);
            gross += absoluteWeight;
            net += signedWeight;
            _layerGrossExposureBps[item.layer] += absoluteWeight;
            _layerNetExposureBps[item.layer] += signedWeight;

            bytes32 rowHash = _manifestRowHash(item, coreId, context);
            rollingRoot = keccak256(abi.encode(rollingRoot, rowHash));
        }
    }

    /// @dev Preserves the manifest's exact field order and ABI encoding.
    function _manifestRowHash(T.AssetInit memory item, uint32 coreId, ManifestContext memory context)
        private
        pure
        returns (bytes32)
    {
        bytes32 riskHash = keccak256(
            abi.encode(
                item.risk.maxAbsWeightBps,
                item.risk.minLeverageBps,
                item.risk.maxLeverageBps,
                item.risk.maxSlippageBps,
                item.risk.enabled
            )
        );
        ManifestRow memory row;
        row.id = item.id;
        row.layer = item.layer;
        row.perpDexIndex = item.perpDexIndex;
        row.perpIndex = item.perpIndex;
        row.readPerpIndex = item.readPerpIndex;
        row.coreId = coreId;
        row.marginTableId = item.marginTableId;
        row.collateralToken = context.collateralToken;
        row.sizeDecimals = item.sizeDecimals;
        row.maxPriceDecimals = item.maxPriceDecimals;
        row.venueMaxLeverage = item.venueMaxLeverage;
        row.marginMode = item.marginMode;
        row.onlyIsolated = item.onlyIsolated;
        row.isDelisted = item.isDelisted;
        row.dexNameHash = context.dexNameHash;
        row.displayNameHash = keccak256(bytes(item.displayName));
        row.symbolHash = keccak256(bytes(item.symbol));
        row.venueSymbolHash = keccak256(bytes(item.venueSymbol));
        row.sourceMetadataSha256 = context.sourceMetadataSha256;
        row.riskHash = riskHash;
        row.targetWeightBps = item.targetWeightBps;
        return keccak256(abi.encode(row));
    }

    /// @notice Returns the number of canonical instruments.
    function assetCount() public view returns (uint16) {
        // The constructor rejects arrays longer than uint16 can represent.
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint16(_assets.length);
    }

    /// @notice Returns one full registry record by stable CAKE ID.
    function getAsset(uint16 id) public view returns (T.Asset memory) {
        _requireAsset(id);
        return _assets[id];
    }

    /// @notice Stable key for a venue-qualified instrument.
    function assetKey(uint8 dexIndex, string memory venueSymbol) public pure returns (bytes32) {
        return keccak256(abi.encode(dexIndex, venueSymbol));
    }

    /// @notice Resolves a stable key to its CAKE ID.
    function idForKey(bytes32 key) external view returns (uint16) {
        return _lookup(_idPlusOneForKey[key]);
    }

    /// @notice Resolves an unqualified display symbol to its CAKE ID.
    function idForSymbol(string calldata symbol) external view returns (uint16) {
        return _lookup(_idPlusOneForSymbol[keccak256(bytes(symbol))]);
    }

    /// @notice Resolves a venue-qualified symbol to its CAKE ID.
    function idForVenueSymbol(string calldata venueSymbol) external view returns (uint16) {
        return _lookup(_idPlusOneForVenueSymbol[keccak256(bytes(venueSymbol))]);
    }

    /// @notice Resolves the selected venue's uint16 metadata index to its CAKE ID.
    function idForPerpIndex(uint16 localPerpIndex) external view returns (uint16) {
        return _lookup(_idPlusOneForPerpIndex[bytes32(uint256(localPerpIndex))]);
    }

    /// @notice Resolves a uint32 HyperEVM L1Read perp index to its CAKE ID.
    function idForReadPerpIndex(uint32 readPrecompileIndex) external view returns (uint16) {
        return _lookup(_idPlusOneForReadPerpIndex[bytes32(uint256(readPrecompileIndex))]);
    }

    /// @notice Returns the CoreWriter/API action asset ID, not either read index.
    function actionAssetId(uint16 id) external view returns (uint32) {
        _requireAsset(id);
        return _assets[id].actionAssetId;
    }

    /// @notice Current signed target allocation for an instrument, in basis points.
    function targetWeightBps(uint16 id) external view returns (int32) {
        _requireAsset(id);
        return _assets[id].targetWeightBps;
    }

    /// @notice Current aggregate absolute and signed target allocations.
    function totalExposureBps() external view returns (uint64 gross, int64 net) {
        return (_grossExposureBps, _netExposureBps);
    }

    /// @notice Current aggregate absolute and signed target allocations for one layer.
    function layerExposureBps(uint8 layer) external view returns (uint64 gross, int64 net) {
        if (layer >= 5) revert InvalidLayer(0, layer);
        return (_layerGrossExposureBps[layer], _layerNetExposureBps[layer]);
    }

    /// @notice Schedules a bounded risk-parameter update. There is no immediate setter.
    function scheduleRiskUpdate(uint16 id, T.RiskParameters calldata next, bytes32 salt)
        external
        onlyAdmin
        returns (bytes32 operationId)
    {
        _requireAsset(id);
        T.Asset storage item = _assets[id];
        _validateRiskAndWeight(id, item.venueMaxLeverage, next, item.targetWeightBps);
        bytes32 payloadHash = keccak256(abi.encode(next));
        operationId = _operationId(UpdateKind.RISK, id, payloadHash, salt);

        bytes32 stale = pendingRiskOperation[id];
        if (stale != bytes32(0)) _cancel(stale);
        pendingRiskOperation[id] = operationId;
        _schedule(operationId, UpdateKind.RISK, id, payloadHash);
    }

    /// @notice Executes a matured risk update. Anyone may execute an approved payload.
    function executeRiskUpdate(uint16 id, T.RiskParameters calldata next, bytes32 salt) external {
        _requireAsset(id);
        T.Asset storage item = _assets[id];
        _validateRiskAndWeight(id, item.venueMaxLeverage, next, item.targetWeightBps);
        bytes32 payloadHash = keccak256(abi.encode(next));
        bytes32 operationId = _operationId(UpdateKind.RISK, id, payloadHash, salt);
        if (pendingRiskOperation[id] != operationId) revert StaleOperation(operationId);
        _consume(operationId);
        delete pendingRiskOperation[id];

        bytes32 oldHash = keccak256(abi.encode(item.risk));
        item.risk = next;
        emit RiskParametersUpdated(operationId, id, oldHash, payloadHash);
    }

    /// @notice Schedules one atomic vector covering every target weight.
    function scheduleTargetWeights(int32[] calldata weights, bytes32 salt)
        external
        onlyAdmin
        returns (bytes32 operationId)
    {
        _validateTargetVector(weights);
        bytes32 payloadHash = keccak256(abi.encode(weights));
        operationId = _operationId(UpdateKind.TARGET_WEIGHTS, 0, payloadHash, salt);

        bytes32 stale = pendingTargetOperation;
        if (stale != bytes32(0)) _cancel(stale);
        pendingTargetOperation = operationId;
        _schedule(operationId, UpdateKind.TARGET_WEIGHTS, 0, payloadHash);
    }

    /// @notice Activates a matured target vector atomically and refreshes all aggregates.
    function executeTargetWeights(int32[] calldata weights, bytes32 salt) external {
        (uint64 gross, int64 net, uint64[5] memory layerGross, int64[5] memory layerNet) =
            _validateTargetVector(weights);
        bytes32 payloadHash = keccak256(abi.encode(weights));
        bytes32 operationId = _operationId(UpdateKind.TARGET_WEIGHTS, 0, payloadHash, salt);
        if (pendingTargetOperation != operationId) revert StaleOperation(operationId);
        _consume(operationId);
        delete pendingTargetOperation;

        for (uint16 i; i < weights.length; ++i) {
            int32 oldWeight = _assets[i].targetWeightBps;
            int32 nextWeight = weights[i];
            if (oldWeight != nextWeight) {
                _assets[i].targetWeightBps = nextWeight;
                emit TargetWeightUpdated(operationId, i, oldWeight, nextWeight);
            }
        }
        _grossExposureBps = gross;
        _netExposureBps = net;
        _layerGrossExposureBps = layerGross;
        _layerNetExposureBps = layerNet;
        emit TargetWeightsActivated(operationId, gross, net);
    }

    /// @notice Cancels the latest operation for its scope.
    function cancelOperation(bytes32 operationId) external onlyAdmin {
        PendingOperation memory pending = pendingOperations[operationId];
        if (pending.executeAfter == 0) revert OperationNotPending(operationId);
        if (pending.kind == UpdateKind.RISK) {
            if (pendingRiskOperation[pending.scope] != operationId) {
                revert StaleOperation(operationId);
            }
            delete pendingRiskOperation[pending.scope];
        } else {
            if (pendingTargetOperation != operationId) revert StaleOperation(operationId);
            delete pendingTargetOperation;
        }
        _cancel(operationId);
    }

    /// @notice Computes an operation ID for off-chain proposal tooling.
    function computeOperationId(UpdateKind kind, uint16 scope, bytes32 payloadHash, bytes32 salt)
        external
        view
        returns (bytes32)
    {
        return _operationId(kind, scope, payloadHash, salt);
    }

    function _validateIdentity(
        T.AssetInit memory item,
        uint16 expectedId,
        string memory expectedVenuePrefix,
        uint8 expectedPerpDexIndex,
        uint16 expectedUniverseLength
    ) internal pure {
        if (item.id != expectedId) {
            revert IncorrectAssetId(item.id, expectedId);
        }
        if (item.layer >= 5) revert InvalidLayer(item.id, item.layer);
        if (item.perpDexIndex != expectedPerpDexIndex) {
            revert InvalidPerpDexIndex(item.id, item.perpDexIndex, expectedPerpDexIndex);
        }
        if (item.perpIndex >= expectedUniverseLength || item.perpIndex >= PERP_DEX_ASSET_STRIDE) {
            revert InvalidPerpIndex(item.id, item.perpIndex, expectedUniverseLength);
        }
        uint32 expectedReadIndex = uint32(item.perpDexIndex) * PERP_DEX_ASSET_STRIDE + uint32(item.perpIndex);
        if (item.readPerpIndex != expectedReadIndex) {
            revert InvalidReadPerpIndex(item.id, item.readPerpIndex, expectedReadIndex);
        }
        if (item.isDelisted) revert DelistedMarket(item.id);
        if (item.sizeDecimals > 6 || item.maxPriceDecimals != 6 - item.sizeDecimals) {
            revert InvalidDecimals(item.id, item.sizeDecimals, item.maxPriceDecimals);
        }

        _validateString(item.id, 0, item.displayName, 64);
        _validateString(item.id, 1, item.symbol, 16);
        _validateString(item.id, 2, item.venueSymbol, 32);
        if (!_isVenueSymbol(item.venueSymbol, expectedVenuePrefix, item.symbol)) {
            revert InvalidVenueSymbol(item.id, item.venueSymbol);
        }
        if (item.marginTableId == 0 || !_isValidMarginMode(item.onlyIsolated, item.marginMode)) {
            revert InvalidMarginConfiguration(item.id, item.onlyIsolated, item.marginMode);
        }
    }

    function _validateOrder(T.AssetInit memory item, uint16 expectedId) internal view {
        if (expectedId == 0) return;
        T.Asset storage previous = _assets[expectedId - 1];
        if (item.layer < uint8(previous.layer)) {
            revert NonDeterministicOrder(expectedId - 1, expectedId);
        }
        if (item.layer == uint8(previous.layer) && !_lexicographicallyLess(previous.venueSymbol, item.venueSymbol)) {
            revert NonDeterministicOrder(expectedId - 1, expectedId);
        }
    }

    function _validateRiskAndWeight(uint16 id, uint8 venueMaxLeverage, T.RiskParameters memory risk, int32 weight)
        internal
        pure
    {
        uint256 maximumVenueLeverageBps = uint256(venueMaxLeverage) * BPS;
        if (
            risk.maxAbsWeightBps == 0 || risk.maxAbsWeightBps > HARD_MAX_ASSET_WEIGHT_BPS
                || risk.maxSlippageBps > HARD_MAX_SLIPPAGE_BPS
        ) revert InvalidRiskParameters(id);
        if (
            risk.minLeverageBps < MIN_LEVERAGE_BPS || risk.minLeverageBps > risk.maxLeverageBps
                || risk.maxLeverageBps > HARD_MAX_LEVERAGE_BPS || risk.maxLeverageBps > maximumVenueLeverageBps
        ) revert InvalidLeverageBand(id, risk.minLeverageBps, risk.maxLeverageBps);
        uint256 absoluteWeight = _abs(weight);
        if (absoluteWeight > risk.maxAbsWeightBps) {
            revert WeightExceedsAssetLimit(id, weight, risk.maxAbsWeightBps);
        }
        if (!risk.enabled && weight != 0) revert MarketDisabledWithTarget(id, weight);
    }

    function _validateTargetVector(int32[] calldata weights)
        internal
        view
        returns (uint64 gross, int64 net, uint64[5] memory layerGross, int64[5] memory layerNet)
    {
        uint256 count = _assets.length;
        if (weights.length != count) revert WrongTargetVectorLength(weights.length, count);
        uint256[5] memory activePerLayer;
        for (uint16 i; i < count; ++i) {
            T.Asset storage item = _assets[i];
            _validateRiskAndWeight(i, item.venueMaxLeverage, item.risk, weights[i]);
            (uint64 absoluteWeight, int64 signedWeight) = _weightParts(weights[i]);
            gross += absoluteWeight;
            net += signedWeight;
            uint8 layer = uint8(item.layer);
            layerGross[layer] += absoluteWeight;
            layerNet[layer] += signedWeight;
            if (weights[i] != 0) {
                activePerLayer[layer] += 1;
                if (activePerLayer[layer] > MAX_ACTIVE_PER_LAYER) {
                    revert TooManyActiveAssetsInLayer(item.layer, activePerLayer[layer]);
                }
            }
        }
        if (gross > HARD_MAX_GROSS_TARGET_BPS) revert ExposureLimitExceeded(gross);
    }

    function _writeUniqueLookups(T.AssetInit memory item, bytes32 key) internal {
        bytes32 displayNameHash = keccak256(bytes(item.displayName));
        bytes32 symbolHash = keccak256(bytes(item.symbol));
        bytes32 venueSymbolHash = keccak256(bytes(item.venueSymbol));
        bytes32 perpIndexKey = bytes32(uint256(item.perpIndex));
        bytes32 readPerpIndexKey = bytes32(uint256(item.readPerpIndex));

        if (_idPlusOneForDisplayName[displayNameHash] != 0) {
            revert DuplicateDisplayName(item.displayName);
        }
        if (_idPlusOneForSymbol[symbolHash] != 0) revert DuplicateSymbol(item.symbol);
        if (_idPlusOneForKey[key] != 0) revert DuplicateVenueSymbol(item.venueSymbol);
        if (_idPlusOneForVenueSymbol[venueSymbolHash] != 0) {
            revert DuplicateVenueSymbol(item.venueSymbol);
        }
        if (_idPlusOneForPerpIndex[perpIndexKey] != 0) {
            revert DuplicatePerpIndex(item.perpIndex);
        }
        if (_idPlusOneForReadPerpIndex[readPerpIndexKey] != 0) {
            revert DuplicateReadPerpIndex(item.readPerpIndex);
        }

        uint16 idPlusOne = item.id + 1;
        _idPlusOneForKey[key] = idPlusOne;
        _idPlusOneForDisplayName[displayNameHash] = idPlusOne;
        _idPlusOneForSymbol[symbolHash] = idPlusOne;
        _idPlusOneForVenueSymbol[venueSymbolHash] = idPlusOne;
        _idPlusOneForPerpIndex[perpIndexKey] = idPlusOne;
        _idPlusOneForReadPerpIndex[readPerpIndexKey] = idPlusOne;
    }

    function _schedule(bytes32 operationId_, UpdateKind kind, uint16 scope, bytes32 payloadHash) internal {
        if (pendingOperations[operationId_].executeAfter != 0) {
            revert OperationAlreadyScheduled(operationId_);
        }
        uint48 executeAfter = uint48(block.timestamp) + updateDelay;
        pendingOperations[operationId_] = PendingOperation({ executeAfter: executeAfter, kind: kind, scope: scope });
        emit UpdateScheduled(operationId_, kind, scope, payloadHash, executeAfter, executeAfter + EXECUTION_WINDOW);
    }

    function _consume(bytes32 operationId_) internal {
        PendingOperation memory pending = pendingOperations[operationId_];
        if (pending.executeAfter == 0) revert OperationNotPending(operationId_);
        if (block.timestamp < pending.executeAfter) {
            revert OperationNotReady(operationId_, pending.executeAfter);
        }
        uint48 expiresAt = pending.executeAfter + EXECUTION_WINDOW;
        if (block.timestamp > expiresAt) revert OperationExpired(operationId_, expiresAt);
        delete pendingOperations[operationId_];
    }

    function _cancel(bytes32 operationId_) internal {
        PendingOperation memory pending = pendingOperations[operationId_];
        if (pending.executeAfter == 0) revert OperationNotPending(operationId_);
        delete pendingOperations[operationId_];
        emit UpdateCancelled(operationId_, pending.kind, pending.scope);
    }

    function _operationId(UpdateKind kind, uint16 scope, bytes32 payloadHash, bytes32 salt)
        internal
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode(OPERATION_DOMAIN, block.chainid, address(this), uint8(kind), scope, payloadHash, salt)
        );
    }

    function _coreAssetId(uint8 dexIndex, uint16 localPerpIndex) internal pure returns (uint32) {
        return CORE_ASSET_OFFSET + uint32(dexIndex) * PERP_DEX_ASSET_STRIDE + uint32(localPerpIndex);
    }

    function _lookup(uint16 idPlusOne) internal pure returns (uint16) {
        if (idPlusOne == 0) revert AssetNotFound(type(uint16).max);
        return idPlusOne - 1;
    }

    function _requireAsset(uint16 id) internal view {
        if (id >= _assets.length) revert AssetNotFound(id);
    }

    function _validateString(uint16 id, uint8 field, string memory value, uint256 maximum) internal pure {
        uint256 length = bytes(value).length;
        if (length == 0) revert EmptyString(id, field);
        if (length > maximum) revert InvalidStringLength(id, field, length);
    }

    function _isVenueSymbol(string memory qualified, string memory expectedPrefix, string memory symbol)
        internal
        pure
        returns (bool)
    {
        bytes memory full = bytes(qualified);
        bytes memory prefix = bytes(expectedPrefix);
        bytes memory suffix = bytes(symbol);
        if (full.length != prefix.length + suffix.length) return false;
        for (uint256 i; i < prefix.length; ++i) {
            if (full[i] != prefix[i]) return false;
        }
        for (uint256 i; i < suffix.length; ++i) {
            if (full[prefix.length + i] != suffix[i]) return false;
        }
        return true;
    }

    function _isValidMarginMode(bool onlyIsolated, uint8 marginMode) internal pure returns (bool) {
        if (!onlyIsolated) return marginMode == uint8(T.MarginMode.CROSS);
        return marginMode == uint8(T.MarginMode.NO_CROSS) || marginMode == uint8(T.MarginMode.STRICT_ISOLATED);
    }

    function _sameString(string memory left, string memory right) internal pure returns (bool) {
        return keccak256(bytes(left)) == keccak256(bytes(right));
    }

    function _lexicographicallyLess(string memory left, string memory right) internal pure returns (bool) {
        bytes memory a = bytes(left);
        bytes memory b = bytes(right);
        uint256 shared = a.length < b.length ? a.length : b.length;
        for (uint256 i; i < shared; ++i) {
            if (a[i] < b[i]) return true;
            if (a[i] > b[i]) return false;
        }
        return a.length < b.length;
    }

    function _weightParts(int32 value) internal pure returns (uint64 absolute, int64 signed) {
        absolute = uint64(_abs(value));
        signed = int64(value);
    }

    function _abs(int32 value) internal pure returns (uint256) {
        int256 promoted = int256(value);
        return uint256(promoted < 0 ? -promoted : promoted);
    }
}
