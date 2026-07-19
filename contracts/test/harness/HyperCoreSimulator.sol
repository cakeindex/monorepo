// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { HyperCoreTypes } from "../../src/hyperevm/HyperCoreTypes.sol";
import { HyperliquidPrecompiles } from "../../src/hyperevm/vendor/HyperliquidSystem.sol";
import { CoreWriterSimulator } from "../mocks/CoreWriterSimulator.sol";
import { ConfigurablePrecompile } from "./ConfigurablePrecompile.sol";
import { Vm } from "forge-std/Vm.sol";

/// @title Fixed-address HyperCore precompile simulator engine
/// @notice Etches raw precompile and CoreWriter implementations at official addresses. Core
/// settlement mutates hidden Core state; a separate later L1 advance publishes it to reads.
contract PrecompileHyperCoreEngine {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    /// @notice Official CoreWriter system-contract address.
    address internal constant CORE_WRITER = 0x3333333333333333333333333333333333333333;
    /// @notice First official spot asset ID (`10_000 + spot index`).
    uint32 internal constant FIRST_SPOT_ASSET_ID = 10_000;
    /// @notice Exclusive upper bound of CAKE's supported spot namespace.
    uint32 internal constant MAX_SPOT_ASSET_ID = 100_000;

    /// @notice Tracked account/perp pair published by the position precompile.
    struct PositionKey {
        address account;
        uint32 perp;
    }

    /// @notice Tracked account/token pair published by the spot-balance precompile.
    struct SpotBalanceKey {
        address account;
        uint64 token;
    }

    /// @notice Metadata needed to apply a simulated spot fill to its base token.
    struct SpotMarketConfig {
        uint64 baseToken;
        uint8 weiDecimals;
        bool configured;
    }

    /// @notice Exact dynamic tuple layout returned by official perp metadata.
    struct RawPerpAsset {
        string coin;
        uint32 marginTableId;
        uint8 sizeDecimals;
        uint8 maxLeverage;
        bool onlyIsolated;
    }

    /// @notice Exact dynamic tuple layout returned by official spot metadata.
    struct RawSpotMarket {
        string name;
        uint64[2] tokens;
    }

    /// @notice Exact dynamic tuple layout returned by official token metadata.
    struct RawToken {
        string name;
        uint64[] spots;
        uint64 deployerTradingFeeShare;
        address deployer;
        address evmContract;
        uint8 sizeDecimals;
        uint8 weiDecimals;
        int8 evmExtraWeiDecimals;
    }

    mapping(bytes32 key => HyperCoreTypes.PerpPosition position) private _corePositions;
    mapping(bytes32 key => bool known) private _knownPosition;
    PositionKey[] private _positionKeys;
    mapping(uint32 spot => SpotMarketConfig config) private _spotMarkets;
    mapping(bytes32 key => HyperCoreTypes.SpotBalance balance) private _coreSpotBalances;
    mapping(bytes32 key => bool known) private _knownSpotBalance;
    SpotBalanceKey[] private _spotBalanceKeys;

    /// @notice L1 block currently published through precompile `0x0809`.
    uint64 public currentL1Block;
    /// @notice Whether fixed-address simulator code has been installed.
    bool public installed;

    /// @notice Simulator installation was attempted more than once.
    error AlreadyInstalled();
    /// @notice Simulator runtime code already occupies the global fixed writer address.
    error FixedAddressSimulatorAlreadyInstalled();
    /// @notice A state operation was attempted before installation.
    error NotInstalled();
    /// @notice A zero-block advance cannot publish a newer snapshot.
    error ZeroBlockAdvance();
    /// @notice Simulated L1 height addition would overflow uint64.
    error L1BlockOverflow();
    /// @notice An address outside the CAKE precompile subset was supplied.
    /// @param precompile Rejected address.
    error UnsupportedPrecompile(address precompile);
    /// @notice Filled x8 size was incompatible with the configured position decimals.
    /// @param fillSizeX8 Filled size.
    /// @param sizeDecimals Position decimals.
    error InvalidFillPrecision(uint64 fillSizeX8, uint8 sizeDecimals);
    /// @notice Applying a fill would exceed HyperCore's signed int64 position range.
    /// @param resultingSize Candidate signed raw position size.
    error PositionOverflow(int256 resultingSize);
    /// @notice A spot order referenced metadata not seeded into the simulator.
    /// @param spot HyperCore spot-market index.
    error SpotMarketNotConfigured(uint32 spot);
    /// @notice A spot fill cannot be represented in the configured Core-wei precision.
    /// @param fillSizeX8 Filled x8 size.
    /// @param weiDecimals Base-token Core-wei decimals.
    error InvalidSpotFillPrecision(uint64 fillSizeX8, uint8 weiDecimals);
    /// @notice Applying a buy would overflow the base token's uint64 Core balance.
    /// @param current Current total Core wei.
    /// @param added Filled Core wei.
    error SpotBalanceOverflow(uint64 current, uint64 added);
    /// @notice Applying a sell would consume more than the available base-token balance.
    /// @param available Available Core wei.
    /// @param removed Requested filled Core wei.
    error InsufficientSpotBalance(uint64 available, uint64 removed);
    /// @notice A configured reduce-only perp fill would open, increase, or cross exposure.
    /// @param currentPosition Position before the fill.
    /// @param signedDelta Configured signed fill delta.
    error InvalidReduceOnlyFill(int64 currentPosition, int256 signedDelta);
    /// @notice A seeded spot balance did not satisfy `hold <= total` and `available = total - hold`.
    /// @param total Supplied total Core wei.
    /// @param hold Supplied held Core wei.
    /// @param available Supplied available Core wei.
    error InvalidSeedSpotBalance(uint64 total, uint64 hold, uint64 available);

    /// @notice Installs simulator runtime code at every CAKE system/precompile address.
    /// @param initialL1Block Initial published HyperCore block number.
    function install(uint64 initialL1Block) external {
        if (installed) revert AlreadyInstalled();

        ConfigurablePrecompile precompileTemplate = new ConfigurablePrecompile();
        CoreWriterSimulator writerTemplate = new CoreWriterSimulator();
        bytes memory writerCode = address(writerTemplate).code;
        if (CORE_WRITER.codehash == keccak256(writerCode)) revert FixedAddressSimulatorAlreadyInstalled();

        bytes memory precompileCode = address(precompileTemplate).code;
        _etchPrecompile(HyperliquidPrecompiles.SPOT_BALANCE, precompileCode);
        _etchPrecompile(HyperliquidPrecompiles.WITHDRAWABLE, precompileCode);
        _etchPrecompile(HyperliquidPrecompiles.MARK_PRICE, precompileCode);
        _etchPrecompile(HyperliquidPrecompiles.ORACLE_PRICE, precompileCode);
        _etchPrecompile(HyperliquidPrecompiles.SPOT_PRICE, precompileCode);
        _etchPrecompile(HyperliquidPrecompiles.L1_BLOCK_NUMBER, precompileCode);
        _etchPrecompile(HyperliquidPrecompiles.PERP_ASSET_INFO, precompileCode);
        _etchPrecompile(HyperliquidPrecompiles.SPOT_INFO, precompileCode);
        _etchPrecompile(HyperliquidPrecompiles.TOKEN_INFO, precompileCode);
        _etchPrecompile(HyperliquidPrecompiles.ACCOUNT_MARGIN_SUMMARY, precompileCode);
        _etchPrecompile(HyperliquidPrecompiles.POSITION, precompileCode);

        VM.etch(CORE_WRITER, writerCode);

        installed = true;
        currentL1Block = initialL1Block;
        CoreWriterSimulator(CORE_WRITER).setL1Block(initialL1Block);
        _setResponse(HyperliquidPrecompiles.L1_BLOCK_NUMBER, bytes(""), abi.encode(initialL1Block));
    }

    /// @notice Configures arbitrary return data for one exact selector-less precompile input.
    /// @param precompile Official read-precompile address.
    /// @param input Exact raw input.
    /// @param output Arbitrary simulated output.
    function setPrecompileResponse(address precompile, bytes calldata input, bytes calldata output) external {
        _requireInstalled();
        _requireSupportedPrecompile(precompile);
        _setResponse(precompile, input, output);
    }

    /// @notice Configures an exact input to consume its full child-call gas stipend.
    /// @param precompile Official read-precompile address.
    /// @param input Exact raw input.
    function setPrecompileGasBurn(address precompile, bytes calldata input) external {
        _requireInstalled();
        _requireSupportedPrecompile(precompile);
        ConfigurablePrecompile(payable(precompile)).setGasBurn(input);
    }

    /// @notice Seeds a Core position and publishes it in the current EVM snapshot.
    /// @param account HyperCore account.
    /// @param perp HyperCore perp asset index.
    /// @param position Complete raw position state.
    function seedPosition(address account, uint32 perp, HyperCoreTypes.PerpPosition calldata position) external {
        _requireInstalled();
        bytes32 key = _positionKey(account, perp);
        _trackPosition(key, account, perp);
        _corePositions[key] = position;
        _publishPosition(account, perp, position);
    }

    /// @notice Seeds canonical perp metadata for adapter-bound order validation.
    /// @param perp HyperCore default-perp index.
    /// @param coin Human-readable asset name.
    /// @param sizeDecimals Position lot decimals.
    /// @param maxLeverage Maximum leverage.
    /// @param onlyIsolated Whether the perp only supports isolated margin.
    function seedPerpAsset(uint32 perp, string calldata coin, uint8 sizeDecimals, uint8 maxLeverage, bool onlyIsolated)
        external
    {
        _requireInstalled();
        RawPerpAsset memory metadata = RawPerpAsset({
            coin: coin,
            marginTableId: 0,
            sizeDecimals: sizeDecimals,
            maxLeverage: maxLeverage,
            onlyIsolated: onlyIsolated
        });
        _setResponse(HyperliquidPrecompiles.PERP_ASSET_INFO, abi.encode(perp), abi.encode(metadata));
    }

    /// @notice Seeds spot/base-token metadata used by reads and later fill application.
    /// @param spot HyperCore spot-market index (writer asset ID is `10_000 + spot`).
    /// @param marketName Human-readable market name.
    /// @param baseToken HyperCore base-token index.
    /// @param quoteToken HyperCore quote-token index.
    /// @param tokenName Human-readable base-token name.
    /// @param sizeDecimals Spot order-size decimals.
    /// @param weiDecimals Base-token Core-balance decimals.
    function seedSpotMarket(
        uint32 spot,
        string calldata marketName,
        uint64 baseToken,
        uint64 quoteToken,
        string calldata tokenName,
        uint8 sizeDecimals,
        uint8 weiDecimals
    ) external {
        _requireInstalled();
        _spotMarkets[spot] = SpotMarketConfig({ baseToken: baseToken, weiDecimals: weiDecimals, configured: true });

        uint64[2] memory tokens = [baseToken, quoteToken];
        RawSpotMarket memory market = RawSpotMarket({ name: marketName, tokens: tokens });
        _setResponse(HyperliquidPrecompiles.SPOT_INFO, abi.encode(spot), abi.encode(market));

        uint64[] memory spots = new uint64[](1);
        spots[0] = spot;
        RawToken memory token = RawToken({
            name: tokenName,
            spots: spots,
            deployerTradingFeeShare: 0,
            deployer: address(0),
            evmContract: address(0),
            sizeDecimals: sizeDecimals,
            weiDecimals: weiDecimals,
            evmExtraWeiDecimals: 0
        });
        if (baseToken > type(uint32).max) revert SpotMarketNotConfigured(spot);
        // The explicit uint32 bound above makes this narrowing lossless.
        // forge-lint: disable-next-line(unsafe-typecast)
        _setResponse(HyperliquidPrecompiles.TOKEN_INFO, abi.encode(uint32(baseToken)), abi.encode(token));
    }

    /// @notice Seeds a Core spot balance and publishes it in the current EVM snapshot.
    /// @param account HyperCore account.
    /// @param token HyperCore token index.
    /// @param balance Complete typed balance state.
    function seedSpotBalance(address account, uint64 token, HyperCoreTypes.SpotBalance calldata balance) external {
        _requireInstalled();
        if (balance.hold > balance.total || balance.available != balance.total - balance.hold) {
            revert InvalidSeedSpotBalance(balance.total, balance.hold, balance.available);
        }
        bytes32 key = _spotBalanceKey(account, token);
        _trackSpotBalance(key, account, token);
        _coreSpotBalances[key] = balance;
        _publishSpotBalance(account, token, balance);
    }

    /// @notice Configures the independently processed outcome for the next enqueue.
    /// @param outcome Later HyperCore result.
    /// @param delayL1Blocks L1 blocks before processing becomes eligible.
    /// @param partialFillSizeX8 Filled x8 size for partial execution.
    /// @param sizeDecimals Position lot decimals.
    /// @param synchronousRevert Whether enqueue itself should fail.
    function configureNextWriterAction(
        CoreWriterSimulator.Outcome outcome,
        uint64 delayL1Blocks,
        uint64 partialFillSizeX8,
        uint8 sizeDecimals,
        bool synchronousRevert
    ) external {
        _requireInstalled();
        CoreWriterSimulator(CORE_WRITER)
            .configureNext(outcome, delayL1Blocks, partialFillSizeX8, sizeDecimals, synchronousRevert);
    }

    /// @notice Processes an eligible action into hidden Core state without updating reads.
    /// @dev Call `advanceL1` afterwards to model construction of a later EVM snapshot.
    /// @param index Zero-based writer queue index.
    /// @return settlement Simulated HyperCore result.
    function processWriterAction(uint256 index) external returns (CoreWriterSimulator.Settlement memory settlement) {
        _requireInstalled();
        settlement = CoreWriterSimulator(CORE_WRITER).settle(index);
        if (settlement.outcome == CoreWriterSimulator.Outcome.Reject) return settlement;

        if (settlement.asset >= FIRST_SPOT_ASSET_ID && settlement.asset < MAX_SPOT_ASSET_ID) {
            _applySpotSettlement(settlement);
        } else {
            _applyPerpSettlement(settlement);
        }
    }

    /// @notice Applies a non-rejected settlement to hidden signed perp state.
    /// @param settlement Decoded writer result.
    function _applyPerpSettlement(CoreWriterSimulator.Settlement memory settlement) private {
        uint64 lotMultiple = settlement.sizeDecimals <= 8 ? uint64(10 ** (8 - settlement.sizeDecimals)) : 0;
        if (lotMultiple == 0 || settlement.filledSizeX8 % lotMultiple != 0) {
            revert InvalidFillPrecision(settlement.filledSizeX8, settlement.sizeDecimals);
        }
        uint64 rawLots = settlement.filledSizeX8 / lotMultiple;
        if (rawLots > uint64(type(int64).max)) {
            revert PositionOverflow(int256(uint256(rawLots)));
        }

        bytes32 key = _positionKey(settlement.user, settlement.asset);
        _trackPosition(key, settlement.user, settlement.asset);
        int256 signedDelta = settlement.isBuy ? int256(uint256(rawLots)) : -int256(uint256(rawLots));
        int64 currentPosition = _corePositions[key].size;
        if (settlement.reduceOnly && !_isValidReduction(currentPosition, signedDelta)) {
            revert InvalidReduceOnlyFill(currentPosition, signedDelta);
        }
        int256 resultingSize = int256(currentPosition) + signedDelta;
        if (resultingSize < type(int64).min || resultingSize > type(int64).max) {
            revert PositionOverflow(resultingSize);
        }
        // The explicit int64 range check above makes this narrowing lossless.
        // forge-lint: disable-next-line(unsafe-typecast)
        _corePositions[key].size = int64(resultingSize);
    }

    /// @notice Applies a non-rejected settlement to hidden base-token spot state.
    /// @param settlement Decoded writer result.
    function _applySpotSettlement(CoreWriterSimulator.Settlement memory settlement) private {
        uint32 spot = settlement.asset - FIRST_SPOT_ASSET_ID;
        SpotMarketConfig memory market = _spotMarkets[spot];
        if (!market.configured) revert SpotMarketNotConfigured(spot);

        uint64 balanceMultiple = market.weiDecimals <= 8 ? uint64(10 ** (8 - market.weiDecimals)) : 0;
        if (balanceMultiple == 0 || settlement.filledSizeX8 % balanceMultiple != 0) {
            revert InvalidSpotFillPrecision(settlement.filledSizeX8, market.weiDecimals);
        }
        uint64 balanceDelta = settlement.filledSizeX8 / balanceMultiple;

        bytes32 key = _spotBalanceKey(settlement.user, market.baseToken);
        _trackSpotBalance(key, settlement.user, market.baseToken);
        HyperCoreTypes.SpotBalance storage balance = _coreSpotBalances[key];
        if (settlement.isBuy) {
            if (type(uint64).max - balance.total < balanceDelta) {
                revert SpotBalanceOverflow(balance.total, balanceDelta);
            }
            balance.total += balanceDelta;
        } else {
            uint64 available = balance.total - balance.hold;
            if (available < balanceDelta) revert InsufficientSpotBalance(available, balanceDelta);
            balance.total -= balanceDelta;
        }
        balance.available = balance.total - balance.hold;
    }

    /// @notice Publishes current hidden Core state in a strictly newer simulated L1 snapshot.
    /// @param blocks Number of L1 blocks to advance.
    function advanceL1(uint64 blocks) external {
        _requireInstalled();
        if (blocks == 0) revert ZeroBlockAdvance();
        if (type(uint64).max - currentL1Block < blocks) revert L1BlockOverflow();
        currentL1Block += blocks;
        CoreWriterSimulator(CORE_WRITER).setL1Block(currentL1Block);
        _setResponse(HyperliquidPrecompiles.L1_BLOCK_NUMBER, bytes(""), abi.encode(currentL1Block));

        for (uint256 i; i < _positionKeys.length; ++i) {
            PositionKey memory key = _positionKeys[i];
            _publishPosition(key.account, key.perp, _corePositions[_positionKey(key.account, key.perp)]);
        }
        for (uint256 i; i < _spotBalanceKeys.length; ++i) {
            SpotBalanceKey memory key = _spotBalanceKeys[i];
            _publishSpotBalance(key.account, key.token, _coreSpotBalances[_spotBalanceKey(key.account, key.token)]);
        }
    }

    /// @notice Returns hidden Core position state, which may be newer than published reads.
    /// @param account HyperCore account.
    /// @param perp HyperCore perp asset index.
    /// @return position Current hidden Core state.
    function corePosition(address account, uint32 perp)
        external
        view
        returns (HyperCoreTypes.PerpPosition memory position)
    {
        position = _corePositions[_positionKey(account, perp)];
    }

    /// @notice Returns hidden Core spot state, which may be newer than published reads.
    /// @param account HyperCore account.
    /// @param token HyperCore token index.
    /// @return balance Current hidden Core balance.
    function coreSpotBalance(address account, uint64 token)
        external
        view
        returns (HyperCoreTypes.SpotBalance memory balance)
    {
        balance = _coreSpotBalances[_spotBalanceKey(account, token)];
    }

    /// @notice Returns the fixed-address writer simulator.
    /// @return writerSimulator Typed writer simulator at the official address.
    function writer() external pure returns (CoreWriterSimulator writerSimulator) {
        writerSimulator = CoreWriterSimulator(CORE_WRITER);
    }

    /// @notice Etches one raw precompile implementation.
    /// @param precompile Target official address.
    /// @param runtimeCode Simulator runtime code.
    function _etchPrecompile(address precompile, bytes memory runtimeCode) private {
        VM.etch(precompile, runtimeCode);
    }

    /// @notice Publishes one exact raw-input response.
    /// @param precompile Target official address.
    /// @param input Exact selector-less calldata.
    /// @param output ABI or adversarial output bytes.
    function _setResponse(address precompile, bytes memory input, bytes memory output) private {
        ConfigurablePrecompile(payable(precompile)).setResponse(input, output);
    }

    /// @notice Publishes a position through the exact official raw ABI.
    /// @param account HyperCore account.
    /// @param perp HyperCore perp index.
    /// @param position Position to publish.
    function _publishPosition(address account, uint32 perp, HyperCoreTypes.PerpPosition memory position) private {
        _setResponse(HyperliquidPrecompiles.POSITION, abi.encode(account, perp), abi.encode(position));
    }

    /// @notice Publishes a spot balance through the exact official raw ABI.
    /// @param account HyperCore account.
    /// @param token HyperCore token index.
    /// @param balance Balance to publish.
    function _publishSpotBalance(address account, uint64 token, HyperCoreTypes.SpotBalance memory balance) private {
        _setResponse(
            HyperliquidPrecompiles.SPOT_BALANCE,
            abi.encode(account, token),
            abi.encode(balance.total, balance.hold, balance.entryNotionalUsd8)
        );
    }

    /// @notice Tracks a position key once so later snapshots can publish all known positions.
    /// @param key Hash key for the account/perp pair.
    /// @param account HyperCore account.
    /// @param perp HyperCore perp index.
    function _trackPosition(bytes32 key, address account, uint32 perp) private {
        if (_knownPosition[key]) return;
        _knownPosition[key] = true;
        _positionKeys.push(PositionKey({ account: account, perp: perp }));
    }

    /// @notice Tracks a spot-balance key once for later snapshot publication.
    /// @param key Hash key for the account/token pair.
    /// @param account HyperCore account.
    /// @param token HyperCore token index.
    function _trackSpotBalance(bytes32 key, address account, uint64 token) private {
        if (_knownSpotBalance[key]) return;
        _knownSpotBalance[key] = true;
        _spotBalanceKeys.push(SpotBalanceKey({ account: account, token: token }));
    }

    /// @notice Hashes an account/perp pair for simulator storage.
    /// @param account HyperCore account.
    /// @param perp HyperCore perp index.
    /// @return key Mapping key.
    function _positionKey(address account, uint32 perp) private pure returns (bytes32 key) {
        key = keccak256(abi.encode(account, perp));
    }

    /// @notice Hashes an account/token pair for simulator storage.
    /// @param account HyperCore account.
    /// @param token HyperCore token index.
    /// @return key Mapping key.
    function _spotBalanceKey(address account, uint64 token) private pure returns (bytes32 key) {
        key = keccak256(abi.encode(account, token));
    }

    /// @notice Checks that a signed fill strictly reduces without crossing a perp position.
    /// @param current Current signed position.
    /// @param delta Candidate signed fill delta.
    /// @return valid True only for a non-crossing reduction.
    function _isValidReduction(int64 current, int256 delta) private pure returns (bool valid) {
        if (current > 0 && delta < 0) return -delta <= int256(current);
        if (current < 0 && delta > 0) return delta <= -int256(current);
        return false;
    }

    /// @notice Requires installation before state configuration.
    function _requireInstalled() private view {
        if (!installed) revert NotInstalled();
    }

    /// @notice Restricts configuration to the adapter's official read subset.
    /// @param precompile Candidate fixed address.
    function _requireSupportedPrecompile(address precompile) private pure {
        if (
            precompile != HyperliquidPrecompiles.SPOT_BALANCE && precompile != HyperliquidPrecompiles.WITHDRAWABLE
                && precompile != HyperliquidPrecompiles.MARK_PRICE && precompile != HyperliquidPrecompiles.ORACLE_PRICE
                && precompile != HyperliquidPrecompiles.SPOT_PRICE
                && precompile != HyperliquidPrecompiles.L1_BLOCK_NUMBER
                && precompile != HyperliquidPrecompiles.PERP_ASSET_INFO
                && precompile != HyperliquidPrecompiles.SPOT_INFO && precompile != HyperliquidPrecompiles.TOKEN_INFO
                && precompile != HyperliquidPrecompiles.ACCOUNT_MARGIN_SUMMARY
                && precompile != HyperliquidPrecompiles.POSITION
        ) revert UnsupportedPrecompile(precompile);
    }
}
