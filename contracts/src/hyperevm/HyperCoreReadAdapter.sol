// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { HyperCoreTypes } from "./HyperCoreTypes.sol";
import { IHyperCoreRead } from "./interfaces/IHyperCoreRead.sol";
import { HyperliquidPrecompiles } from "./vendor/HyperliquidSystem.sol";

/// @title Defensive HyperCore read adapter
/// @notice Wraps the official raw precompiles with typed units, capped call gas, bounded
/// return-data copying, canonical ABI validation, and caller-selected L1 freshness.
contract HyperCoreReadAdapter is IHyperCoreRead {
    struct Position {
        int64 szi;
        uint64 entryNtl;
        int64 isolatedRawUsd;
        uint32 leverage;
        bool isIsolated;
    }

    struct PerpAssetInfo {
        string coin;
        uint32 marginTableId;
        uint8 szDecimals;
        uint8 maxLeverage;
        bool onlyIsolated;
    }

    struct Bbo {
        uint64 bid;
        uint64 ask;
    }

    address public constant POSITION2_PRECOMPILE = address(0x0813);
    address public constant ORACLE_PX_PRECOMPILE = address(0x0807);
    address public constant L1_BLOCK_NUMBER_PRECOMPILE = address(0x0809);
    address public constant PERP_ASSET_INFO_PRECOMPILE = address(0x080a);
    address public constant BBO_PRECOMPILE = address(0x080e);
    address public constant CORE_USER_EXISTS_PRECOMPILE = address(0x0810);

    uint256 internal constant PRECOMPILE_GAS_LIMIT = 500_000;
    uint256 private constant PRECOMPILE_CALL_OVERHEAD_GAS = 10_000;
    uint256 private constant PRECOMPILE_GAS_PER_BYTE = 65;
    uint256 private constant MAX_DYNAMIC_RETURN_BYTES = 4096;
    uint256 private constant MAX_NAME_BYTES = 64;
    uint256 private constant MAX_SPOT_MARKETS_PER_TOKEN = 64;

    /// @notice A precompile reverted, ran out of its bounded gas stipend, or was unavailable.
    /// @param precompile Official precompile address that failed.
    error PrecompileCallFailed(address precompile);

    /// @notice A compatibility read precompile returned malformed ABI data.
    /// @param precompile Official precompile address queried.
    error MalformedPrecompileResponse(address precompile);

    /// @notice Return data did not satisfy the exact or bounded ABI length requirement.
    /// @param precompile Official precompile address queried.
    /// @param actual Actual number of returned bytes.
    /// @param minimum Minimum permitted number of bytes.
    /// @param maximum Maximum permitted number of bytes.
    error InvalidReturnDataLength(address precompile, uint256 actual, uint256 minimum, uint256 maximum);

    /// @notice A dynamic precompile attempted to return more bytes than CAKE will copy.
    /// @param precompile Official precompile address queried.
    /// @param actual Actual return-data size.
    /// @param maximum Configured copy limit.
    error ReturnDataTooLarge(address precompile, uint256 actual, uint256 maximum);

    /// @notice One ABI word had noncanonical padding or did not fit its declared type.
    /// @param precompile Official precompile address queried.
    /// @param wordIndex Zero-based ABI word index.
    /// @param value Rejected 32-byte word.
    error MalformedReturnWord(address precompile, uint256 wordIndex, bytes32 value);

    /// @notice Dynamic ABI offsets, total length, or right-padding were noncanonical.
    /// @param precompile Official precompile address queried.
    /// @param byteOffset First byte offset at which canonical encoding was violated.
    error NonCanonicalReturnData(address precompile, uint256 byteOffset);

    /// @notice A metadata name exceeded CAKE's bounded decoder policy.
    /// @param precompile Official metadata precompile queried.
    /// @param actual Actual byte length.
    /// @param maximum Maximum accepted byte length.
    error MetadataNameTooLong(address precompile, uint256 actual, uint256 maximum);

    /// @notice A token advertised more spot markets than CAKE's bounded decoder accepts.
    /// @param token HyperCore token index.
    /// @param actual Advertised spot-market count.
    /// @param maximum Maximum accepted count.
    error TooManySpotMarkets(uint32 token, uint256 actual, uint256 maximum);

    /// @notice The current read snapshot is older than the caller's safety bound.
    /// @param actual L1 block represented by the current EVM snapshot.
    /// @param minimum Oldest acceptable L1 block.
    error StaleL1Read(uint64 actual, uint64 minimum);

    /// @notice HyperEVM time cannot be represented by the adapter's uint64 context field.
    /// @param timestamp Current HyperEVM timestamp.
    error EvmTimestampOverflow(uint256 timestamp);

    /// @notice A zero account was supplied where CAKE requires an owned HyperCore account.
    error ZeroAccount();

    /// @notice Returned metadata identifies no usable asset.
    /// @param asset HyperCore asset, market, or token index.
    /// @param precompile Metadata precompile that returned the unusable record.
    error AssetUnavailable(uint256 asset, address precompile);

    /// @notice Metadata decimals exceed HyperCore's documented range used by CAKE.
    /// @param asset HyperCore asset or token index.
    /// @param actual Returned decimals.
    /// @param maximum Maximum supported decimals.
    error UnsupportedDecimals(uint256 asset, uint8 actual, uint8 maximum);

    /// @notice Token metadata returned an undocumented EVM decimal adjustment.
    /// @param token HyperCore token index.
    /// @param actual Returned signed adjustment.
    error UnsupportedEvmDecimalAdjustment(uint32 token, int8 actual);

    /// @notice Core wei precision cannot represent the advertised order-size precision.
    /// @param token HyperCore token index.
    /// @param sizeDecimals Advertised spot order-size decimals.
    /// @param weiDecimals Advertised Core-balance decimals.
    error InconsistentTokenDecimals(uint32 token, uint8 sizeDecimals, uint8 weiDecimals);

    /// @notice A price precompile returned zero, which CAKE treats as unavailable.
    /// @param asset HyperCore perp or spot-market index.
    /// @param precompile Price precompile that returned zero.
    error PriceUnavailable(uint32 asset, address precompile);

    /// @notice A spot balance claimed more held funds than total funds.
    /// @param total Total Core-wei balance.
    /// @param hold Core wei held by orders.
    error InvalidSpotBalance(uint64 total, uint64 hold);

    /// @notice A uint64 base-token index cannot be passed to the official uint32 metadata ABI.
    /// @param token Returned HyperCore token index.
    error TokenIndexOutOfRange(uint64 token);

    /// @inheritdoc IHyperCoreRead
    function coreUserExists(address user) external view returns (bool exists) {
        bytes memory result = _read(CORE_USER_EXISTS_PRECOMPILE, abi.encode(user));
        if (result.length != 32) {
            revert MalformedPrecompileResponse(CORE_USER_EXISTS_PRECOMPILE);
        }
        return abi.decode(result, (bool));
    }

    /// @inheritdoc IHyperCoreRead
    function position(address user, uint32 asset) external view returns (int64 szi) {
        bytes memory result = _read(POSITION2_PRECOMPILE, abi.encode(user, asset));
        if (result.length < 160) revert MalformedPrecompileResponse(POSITION2_PRECOMPILE);
        return abi.decode(result, (Position)).szi;
    }

    /// @inheritdoc IHyperCoreRead
    function oraclePx(uint32 asset) external view returns (uint64 price) {
        bytes memory result = _read(ORACLE_PX_PRECOMPILE, abi.encode(asset));
        if (result.length != 32) revert MalformedPrecompileResponse(ORACLE_PX_PRECOMPILE);
        return abi.decode(result, (uint64));
    }

    /// @inheritdoc IHyperCoreRead
    function bbo(uint32 asset) external view returns (uint64 bid, uint64 ask) {
        bytes memory result = _read(BBO_PRECOMPILE, abi.encode(asset));
        if (result.length < 64) revert MalformedPrecompileResponse(BBO_PRECOMPILE);
        Bbo memory value = abi.decode(result, (Bbo));
        return (value.bid, value.ask);
    }

    /// @inheritdoc IHyperCoreRead
    function l1BlockNumber() external view returns (uint64 blockNumber) {
        bytes memory result = _read(L1_BLOCK_NUMBER_PRECOMPILE, bytes(""));
        if (result.length != 32) {
            revert MalformedPrecompileResponse(L1_BLOCK_NUMBER_PRECOMPILE);
        }
        return abi.decode(result, (uint64));
    }

    /// @inheritdoc IHyperCoreRead
    function perpSzDecimals(uint32 asset) external view returns (uint8 szDecimals) {
        bytes memory result = _read(PERP_ASSET_INFO_PRECOMPILE, abi.encode(asset));
        if (result.length < 160) {
            revert MalformedPrecompileResponse(PERP_ASSET_INFO_PRECOMPILE);
        }
        return abi.decode(result, (PerpAssetInfo)).szDecimals;
    }

    /// @inheritdoc IHyperCoreRead
    function readContext(uint64 minimumL1Block) external view returns (HyperCoreTypes.ReadContext memory context) {
        context = _readContext(minimumL1Block);
    }

    /// @inheritdoc IHyperCoreRead
    function accountSummary(uint32 perpDexIndex, address account, uint64 minimumL1Block)
        external
        view
        returns (HyperCoreTypes.AccountSummary memory summary, HyperCoreTypes.ReadContext memory context)
    {
        _requireAccount(account);
        context = _readContext(minimumL1Block);
        bytes memory result =
            _fixedCall(HyperliquidPrecompiles.ACCOUNT_MARGIN_SUMMARY, abi.encode(perpDexIndex, account), 128);
        summary = HyperCoreTypes.AccountSummary({
            accountValueUsd6: _asInt64(result, 0, HyperliquidPrecompiles.ACCOUNT_MARGIN_SUMMARY),
            marginUsedUsd6: _asUint64(result, 1, HyperliquidPrecompiles.ACCOUNT_MARGIN_SUMMARY),
            notionalPositionUsd6: _asUint64(result, 2, HyperliquidPrecompiles.ACCOUNT_MARGIN_SUMMARY),
            rawCollateralUsd6: _asInt64(result, 3, HyperliquidPrecompiles.ACCOUNT_MARGIN_SUMMARY)
        });
    }

    /// @inheritdoc IHyperCoreRead
    function withdrawableCollateral(address account, uint64 minimumL1Block)
        external
        view
        returns (uint64 withdrawableUsd6, HyperCoreTypes.ReadContext memory context)
    {
        _requireAccount(account);
        context = _readContext(minimumL1Block);
        bytes memory result = _fixedCall(HyperliquidPrecompiles.WITHDRAWABLE, abi.encode(account), 32);
        withdrawableUsd6 = _asUint64(result, 0, HyperliquidPrecompiles.WITHDRAWABLE);
    }

    /// @inheritdoc IHyperCoreRead
    function spotBalance(address account, uint64 token, uint64 minimumL1Block)
        external
        view
        returns (HyperCoreTypes.SpotBalance memory balance, HyperCoreTypes.ReadContext memory context)
    {
        _requireAccount(account);
        context = _readContext(minimumL1Block);
        bytes memory result = _fixedCall(HyperliquidPrecompiles.SPOT_BALANCE, abi.encode(account, token), 96);
        uint64 total = _asUint64(result, 0, HyperliquidPrecompiles.SPOT_BALANCE);
        uint64 hold = _asUint64(result, 1, HyperliquidPrecompiles.SPOT_BALANCE);
        if (hold > total) revert InvalidSpotBalance(total, hold);
        balance = HyperCoreTypes.SpotBalance({
            total: total,
            hold: hold,
            available: total - hold,
            entryNotionalUsd8: _asUint64(result, 2, HyperliquidPrecompiles.SPOT_BALANCE)
        });
    }

    /// @inheritdoc IHyperCoreRead
    function perpPosition(address account, uint32 perp, uint64 minimumL1Block)
        external
        view
        returns (HyperCoreTypes.PerpPosition memory position, HyperCoreTypes.ReadContext memory context)
    {
        _requireAccount(account);
        context = _readContext(minimumL1Block);
        bytes memory result = _fixedCall(HyperliquidPrecompiles.POSITION, abi.encode(account, perp), 160);
        position = HyperCoreTypes.PerpPosition({
            size: _asInt64(result, 0, HyperliquidPrecompiles.POSITION),
            entryNotionalUsd6: _asUint64(result, 1, HyperliquidPrecompiles.POSITION),
            isolatedRawCollateralUsd6: _asInt64(result, 2, HyperliquidPrecompiles.POSITION),
            leverage: _asUint32(result, 3, HyperliquidPrecompiles.POSITION),
            isIsolated: _asBool(result, 4, HyperliquidPrecompiles.POSITION)
        });
    }

    /// @inheritdoc IHyperCoreRead
    function perpPrices(uint32 perp, uint64 minimumL1Block)
        external
        view
        returns (HyperCoreTypes.PerpPrices memory prices, HyperCoreTypes.ReadContext memory context)
    {
        context = _readContext(minimumL1Block);
        HyperCoreTypes.PerpAsset memory asset = _readPerpAsset(perp);
        uint64 mark = _readPrice(HyperliquidPrecompiles.MARK_PRICE, perp);
        uint64 oracle = _readPrice(HyperliquidPrecompiles.ORACLE_PRICE, perp);
        prices = HyperCoreTypes.PerpPrices({ mark: mark, oracle: oracle, decimals: asset.priceDecimals });
    }

    /// @inheritdoc IHyperCoreRead
    function spotPrice(uint32 spot, uint64 minimumL1Block)
        external
        view
        returns (HyperCoreTypes.SpotPrice memory price, HyperCoreTypes.ReadContext memory context)
    {
        context = _readContext(minimumL1Block);
        HyperCoreTypes.SpotMarket memory market = _readSpotMarket(spot);
        if (market.baseToken > type(uint32).max) revert TokenIndexOutOfRange(market.baseToken);
        HyperCoreTypes.Token memory baseToken = _readTokenMetadata(uint32(market.baseToken));
        uint64 rawPrice = _readPrice(HyperliquidPrecompiles.SPOT_PRICE, spot);
        price = HyperCoreTypes.SpotPrice({ price: rawPrice, decimals: 8 - baseToken.sizeDecimals });
    }

    /// @inheritdoc IHyperCoreRead
    function perpAsset(uint32 perp, uint64 minimumL1Block)
        external
        view
        returns (HyperCoreTypes.PerpAsset memory asset, HyperCoreTypes.ReadContext memory context)
    {
        context = _readContext(minimumL1Block);
        asset = _readPerpAsset(perp);
    }

    /// @inheritdoc IHyperCoreRead
    function spotMarket(uint32 spot, uint64 minimumL1Block)
        external
        view
        returns (HyperCoreTypes.SpotMarket memory market, HyperCoreTypes.ReadContext memory context)
    {
        context = _readContext(minimumL1Block);
        market = _readSpotMarket(spot);
    }

    /// @inheritdoc IHyperCoreRead
    function tokenMetadata(uint32 token, uint64 minimumL1Block)
        external
        view
        returns (HyperCoreTypes.Token memory metadata, HyperCoreTypes.ReadContext memory context)
    {
        context = _readContext(minimumL1Block);
        metadata = _readTokenMetadata(token);
    }

    /// @notice Reads and validates the snapshot identity.
    /// @param minimumL1Block Caller-selected oldest acceptable L1 block.
    /// @return context Validated read context.
    function _readContext(uint64 minimumL1Block) private view returns (HyperCoreTypes.ReadContext memory context) {
        bytes memory result = _fixedCall(HyperliquidPrecompiles.L1_BLOCK_NUMBER, bytes(""), 32);
        uint64 l1BlockNumber = _asUint64(result, 0, HyperliquidPrecompiles.L1_BLOCK_NUMBER);
        if (l1BlockNumber < minimumL1Block) revert StaleL1Read(l1BlockNumber, minimumL1Block);
        if (block.timestamp > type(uint64).max) revert EvmTimestampOverflow(block.timestamp);
        context = HyperCoreTypes.ReadContext({
            l1BlockNumber: l1BlockNumber, evmBlockNumber: block.number, evmBlockTimestamp: uint64(block.timestamp)
        });
    }

    /// @notice Reads a nonzero uint64 price.
    /// @param precompile Official price precompile.
    /// @param asset HyperCore asset or market index.
    /// @return price Validated nonzero raw price.
    function _readPrice(address precompile, uint32 asset) private view returns (uint64 price) {
        bytes memory result = _fixedCall(precompile, abi.encode(asset), 32);
        price = _asUint64(result, 0, precompile);
        if (price == 0) revert PriceUnavailable(asset, precompile);
    }

    /// @notice Reads and canonically decodes perp metadata.
    /// @param perp HyperCore perp index.
    /// @return asset Validated metadata.
    function _readPerpAsset(uint32 perp) private view returns (HyperCoreTypes.PerpAsset memory asset) {
        address precompile = HyperliquidPrecompiles.PERP_ASSET_INFO;
        bytes memory result = _dynamicCall(precompile, abi.encode(perp), 224);

        _requireWord(result, 0, 32, precompile);
        _requireWord(result, 1, 160, precompile);
        uint256 nameLength = _word(result, 6);
        uint256 paddedNameLength = _validatedNameLength(precompile, nameLength);
        uint256 expectedLength = 224 + paddedNameLength;
        if (result.length != expectedLength) {
            revert InvalidReturnDataLength(precompile, result.length, expectedLength, expectedLength);
        }

        string memory coin = _copyString(result, 224, nameLength, precompile);
        uint8 sizeDecimals = _asUint8(result, 3, precompile);
        uint8 maxLeverage = _asUint8(result, 4, precompile);
        if (nameLength == 0 || maxLeverage == 0) revert AssetUnavailable(perp, precompile);
        if (sizeDecimals > 6) revert UnsupportedDecimals(perp, sizeDecimals, 6);

        asset = HyperCoreTypes.PerpAsset({
            coin: coin,
            marginTableId: _asUint32(result, 2, precompile),
            sizeDecimals: sizeDecimals,
            priceDecimals: 6 - sizeDecimals,
            maxLeverage: maxLeverage,
            onlyIsolated: _asBool(result, 5, precompile)
        });
    }

    /// @notice Reads and canonically decodes spot-market metadata.
    /// @param spot HyperCore spot-market index.
    /// @return market Validated metadata.
    function _readSpotMarket(uint32 spot) private view returns (HyperCoreTypes.SpotMarket memory market) {
        address precompile = HyperliquidPrecompiles.SPOT_INFO;
        bytes memory result = _dynamicCall(precompile, abi.encode(spot), 160);

        _requireWord(result, 0, 32, precompile);
        _requireWord(result, 1, 96, precompile);
        uint256 nameLength = _word(result, 4);
        uint256 paddedNameLength = _validatedNameLength(precompile, nameLength);
        uint256 expectedLength = 160 + paddedNameLength;
        if (result.length != expectedLength) {
            revert InvalidReturnDataLength(precompile, result.length, expectedLength, expectedLength);
        }
        if (nameLength == 0) revert AssetUnavailable(spot, precompile);

        market = HyperCoreTypes.SpotMarket({
            name: _copyString(result, 160, nameLength, precompile),
            baseToken: _asUint64(result, 2, precompile),
            quoteToken: _asUint64(result, 3, precompile)
        });
    }

    /// @notice Reads and canonically decodes spot-token metadata.
    /// @param token HyperCore token index.
    /// @return metadata Validated token metadata.
    function _readTokenMetadata(uint32 token) private view returns (HyperCoreTypes.Token memory metadata) {
        address precompile = HyperliquidPrecompiles.TOKEN_INFO;
        bytes memory result = _dynamicCall(precompile, abi.encode(token), 352);
        (uint256 nameLength, uint256 spotsLengthWord, uint256 spotCount) =
            _validateTokenEnvelope(result, token, precompile);

        metadata.name = _copyString(result, 320, nameLength, precompile);
        metadata.spotMarkets = _decodeSpotMarkets(result, spotsLengthWord, spotCount, precompile);
        metadata.deployerTradingFeeShare = _asUint64(result, 3, precompile);
        metadata.deployer = _asAddress(result, 4, precompile);
        metadata.evmContract = _asAddress(result, 5, precompile);
        metadata.sizeDecimals = _asUint8(result, 6, precompile);
        metadata.weiDecimals = _asUint8(result, 7, precompile);
        metadata.evmExtraWeiDecimals = _asInt8(result, 8, precompile);

        if (metadata.sizeDecimals > 8) revert UnsupportedDecimals(token, metadata.sizeDecimals, 8);
        if (metadata.weiDecimals > 8) revert UnsupportedDecimals(token, metadata.weiDecimals, 8);
        if (metadata.sizeDecimals > metadata.weiDecimals) {
            revert InconsistentTokenDecimals(token, metadata.sizeDecimals, metadata.weiDecimals);
        }
        if (metadata.evmExtraWeiDecimals < -2 || metadata.evmExtraWeiDecimals > 18) {
            revert UnsupportedEvmDecimalAdjustment(token, metadata.evmExtraWeiDecimals);
        }
    }

    /// @notice Validates canonical token dynamic offsets and total return length.
    /// @param result Complete token-info return data.
    /// @param token HyperCore token index.
    /// @param precompile Official token-info precompile.
    /// @return nameLength Token name byte length.
    /// @return spotsLengthWord Word containing the spot-array length.
    /// @return spotCount Number of spot-market entries.
    function _validateTokenEnvelope(bytes memory result, uint32 token, address precompile)
        private
        pure
        returns (uint256 nameLength, uint256 spotsLengthWord, uint256 spotCount)
    {
        _requireWord(result, 0, 32, precompile);
        _requireWord(result, 1, 256, precompile);
        nameLength = _word(result, 9);
        uint256 expectedSpotsOffset = 288 + _validatedNameLength(precompile, nameLength);
        _requireWord(result, 2, expectedSpotsOffset, precompile);

        uint256 spotsAbsoluteOffset = 32 + expectedSpotsOffset;
        uint256 minimumEnvelopeLength = spotsAbsoluteOffset + 32;
        if (result.length < minimumEnvelopeLength) {
            revert InvalidReturnDataLength(precompile, result.length, minimumEnvelopeLength, MAX_DYNAMIC_RETURN_BYTES);
        }
        spotsLengthWord = spotsAbsoluteOffset / 32;
        spotCount = _word(result, spotsLengthWord);
        if (spotCount > MAX_SPOT_MARKETS_PER_TOKEN) {
            revert TooManySpotMarkets(token, spotCount, MAX_SPOT_MARKETS_PER_TOKEN);
        }
        uint256 expectedLength = spotsAbsoluteOffset + 32 + (spotCount * 32);
        if (result.length != expectedLength) {
            revert InvalidReturnDataLength(precompile, result.length, expectedLength, expectedLength);
        }
        if (nameLength == 0) revert AssetUnavailable(token, precompile);
    }

    /// @notice Decodes a previously bounded array of uint64 spot-market indices.
    /// @param result Complete token-info return data.
    /// @param spotsLengthWord Word containing the array length.
    /// @param spotCount Validated array element count.
    /// @param precompile Official token-info precompile.
    /// @return markets Canonically decoded spot-market indices.
    function _decodeSpotMarkets(bytes memory result, uint256 spotsLengthWord, uint256 spotCount, address precompile)
        private
        pure
        returns (uint64[] memory markets)
    {
        markets = new uint64[](spotCount);
        for (uint256 i; i < spotCount; ++i) {
            markets[i] = _asUint64(result, spotsLengthWord + 1 + i, precompile);
        }
    }

    /// @notice Calls a fixed-width precompile and enforces its exact return size.
    /// @param precompile Official precompile address.
    /// @param input Raw ABI arguments without a selector.
    /// @param expectedLength Exact ABI return length.
    /// @return result Bounded return data.
    function _fixedCall(address precompile, bytes memory input, uint256 expectedLength)
        private
        view
        returns (bytes memory result)
    {
        result = _rawCall(precompile, input, expectedLength);
        if (result.length != expectedLength) {
            revert InvalidReturnDataLength(precompile, result.length, expectedLength, expectedLength);
        }
    }

    /// @notice Calls a dynamic-width precompile and enforces coarse size/alignment bounds.
    /// @param precompile Official precompile address.
    /// @param input Raw ABI arguments without a selector.
    /// @param minimumLength Smallest structurally possible ABI result.
    /// @return result Bounded return data for field-level canonical validation.
    function _dynamicCall(address precompile, bytes memory input, uint256 minimumLength)
        private
        view
        returns (bytes memory result)
    {
        result = _rawCall(precompile, input, MAX_DYNAMIC_RETURN_BYTES);
        if (result.length < minimumLength || result.length % 32 != 0) {
            revert InvalidReturnDataLength(precompile, result.length, minimumLength, MAX_DYNAMIC_RETURN_BYTES);
        }
    }

    /// @notice Makes a no-output-buffer staticcall, checks returndata size, then copies it.
    /// @dev Invalid official inputs consume the entire child-call stipend, not all caller gas.
    /// @param precompile Official precompile address.
    /// @param input Raw ABI arguments without a selector.
    /// @param maximumLength Maximum bytes CAKE will copy.
    /// @return result Safely bounded return data.
    function _rawCall(address precompile, bytes memory input, uint256 maximumLength)
        private
        view
        returns (bytes memory result)
    {
        uint256 gasStipend = PRECOMPILE_CALL_OVERHEAD_GAS + PRECOMPILE_GAS_PER_BYTE * (input.length + maximumLength);
        bool success;
        uint256 returnDataLength;
        assembly ("memory-safe") {
            success := staticcall(gasStipend, precompile, add(input, 0x20), mload(input), 0, 0)
            returnDataLength := returndatasize()
        }
        if (!success) revert PrecompileCallFailed(precompile);
        if (returnDataLength > maximumLength) {
            revert ReturnDataTooLarge(precompile, returnDataLength, maximumLength);
        }

        result = new bytes(returnDataLength);
        assembly ("memory-safe") {
            returndatacopy(add(result, 0x20), 0, returnDataLength)
        }
    }

    /// @notice Rejects the zero account before forwarding gas to a precompile.
    /// @param account Candidate HyperCore account.
    function _requireAccount(address account) private pure {
        if (account == address(0)) revert ZeroAccount();
    }

    /// @notice Validates a metadata name length and returns its padded byte length.
    /// @param precompile Metadata precompile being decoded.
    /// @param nameLength Unpadded string byte length.
    /// @return paddedLength Length rounded up to an ABI word.
    function _validatedNameLength(address precompile, uint256 nameLength) private pure returns (uint256 paddedLength) {
        if (nameLength > MAX_NAME_BYTES) {
            revert MetadataNameTooLong(precompile, nameLength, MAX_NAME_BYTES);
        }
        paddedLength = (nameLength + 31) & ~uint256(31);
    }

    /// @notice Copies a bounded ABI string and rejects nonzero right-padding.
    /// @param data Complete precompile return data.
    /// @param start Absolute byte offset of string contents.
    /// @param length Unpadded string length.
    /// @param precompile Metadata precompile being decoded.
    /// @return value Copied Solidity string.
    function _copyString(bytes memory data, uint256 start, uint256 length, address precompile)
        private
        pure
        returns (string memory value)
    {
        bytes memory output = new bytes(length);
        for (uint256 i; i < length; ++i) {
            output[i] = data[start + i];
        }
        uint256 paddedEnd = start + ((length + 31) & ~uint256(31));
        for (uint256 i = start + length; i < paddedEnd; ++i) {
            if (data[i] != 0) revert NonCanonicalReturnData(precompile, i);
        }
        value = string(output);
    }

    /// @notice Loads one ABI word from already length-checked data.
    /// @param data ABI return data.
    /// @param index Zero-based word index.
    /// @return value Loaded word as uint256.
    function _word(bytes memory data, uint256 index) private pure returns (uint256 value) {
        assembly ("memory-safe") {
            value := mload(add(add(data, 0x20), mul(index, 0x20)))
        }
    }

    /// @notice Requires an ABI offset/length word to equal its canonical value.
    /// @param data ABI return data.
    /// @param index Zero-based word index.
    /// @param expected Required word value.
    /// @param precompile Precompile being decoded.
    function _requireWord(bytes memory data, uint256 index, uint256 expected, address precompile) private pure {
        uint256 value = _word(data, index);
        if (value != expected) revert MalformedReturnWord(precompile, index, bytes32(value));
    }

    /// @notice Decodes a canonically padded uint64 ABI word.
    /// @param data ABI return data.
    /// @param index Zero-based word index.
    /// @param precompile Precompile being decoded.
    /// @return value Validated uint64.
    function _asUint64(bytes memory data, uint256 index, address precompile) private pure returns (uint64 value) {
        uint256 wordValue = _word(data, index);
        if (wordValue > type(uint64).max) {
            revert MalformedReturnWord(precompile, index, bytes32(wordValue));
        }
        // The explicit upper-bound check makes this narrowing lossless.
        // forge-lint: disable-next-line(unsafe-typecast)
        value = uint64(wordValue);
    }

    /// @notice Decodes a canonically padded uint32 ABI word.
    /// @param data ABI return data.
    /// @param index Zero-based word index.
    /// @param precompile Precompile being decoded.
    /// @return value Validated uint32.
    function _asUint32(bytes memory data, uint256 index, address precompile) private pure returns (uint32 value) {
        uint256 wordValue = _word(data, index);
        if (wordValue > type(uint32).max) {
            revert MalformedReturnWord(precompile, index, bytes32(wordValue));
        }
        // The explicit upper-bound check makes this narrowing lossless.
        // forge-lint: disable-next-line(unsafe-typecast)
        value = uint32(wordValue);
    }

    /// @notice Decodes a canonically padded uint8 ABI word.
    /// @param data ABI return data.
    /// @param index Zero-based word index.
    /// @param precompile Precompile being decoded.
    /// @return value Validated uint8.
    function _asUint8(bytes memory data, uint256 index, address precompile) private pure returns (uint8 value) {
        uint256 wordValue = _word(data, index);
        if (wordValue > type(uint8).max) {
            revert MalformedReturnWord(precompile, index, bytes32(wordValue));
        }
        // The explicit upper-bound check makes this narrowing lossless.
        // forge-lint: disable-next-line(unsafe-typecast)
        value = uint8(wordValue);
    }

    /// @notice Decodes a canonically sign-extended int64 ABI word.
    /// @param data ABI return data.
    /// @param index Zero-based word index.
    /// @param precompile Precompile being decoded.
    /// @return value Validated signed int64.
    function _asInt64(bytes memory data, uint256 index, address precompile) private pure returns (int64 value) {
        int256 signedValue;
        assembly ("memory-safe") {
            signedValue := mload(add(add(data, 0x20), mul(index, 0x20)))
        }
        if (signedValue < type(int64).min || signedValue > type(int64).max) {
            revert MalformedReturnWord(precompile, index, bytes32(_word(data, index)));
        }
        // The explicit signed range check makes this narrowing lossless.
        // forge-lint: disable-next-line(unsafe-typecast)
        value = int64(signedValue);
    }

    /// @notice Decodes a canonically sign-extended int8 ABI word.
    /// @param data ABI return data.
    /// @param index Zero-based word index.
    /// @param precompile Precompile being decoded.
    /// @return value Validated signed int8.
    function _asInt8(bytes memory data, uint256 index, address precompile) private pure returns (int8 value) {
        int256 signedValue;
        assembly ("memory-safe") {
            signedValue := mload(add(add(data, 0x20), mul(index, 0x20)))
        }
        if (signedValue < type(int8).min || signedValue > type(int8).max) {
            revert MalformedReturnWord(precompile, index, bytes32(_word(data, index)));
        }
        // The explicit signed range check makes this narrowing lossless.
        // forge-lint: disable-next-line(unsafe-typecast)
        value = int8(signedValue);
    }

    /// @notice Decodes a canonical ABI bool word.
    /// @param data ABI return data.
    /// @param index Zero-based word index.
    /// @param precompile Precompile being decoded.
    /// @return value Validated boolean.
    function _asBool(bytes memory data, uint256 index, address precompile) private pure returns (bool value) {
        uint256 wordValue = _word(data, index);
        if (wordValue > 1) revert MalformedReturnWord(precompile, index, bytes32(wordValue));
        value = wordValue == 1;
    }

    /// @notice Decodes a canonically padded address ABI word.
    /// @param data ABI return data.
    /// @param index Zero-based word index.
    /// @param precompile Precompile being decoded.
    /// @return value Validated address.
    function _asAddress(bytes memory data, uint256 index, address precompile) private pure returns (address value) {
        uint256 wordValue = _word(data, index);
        if (wordValue >> 160 != 0) {
            revert MalformedReturnWord(precompile, index, bytes32(wordValue));
        }
        // The high-bit check proves this canonical address narrowing is lossless.
        // forge-lint: disable-next-line(unsafe-typecast)
        value = address(uint160(wordValue));
    }

    function _read(address precompile, bytes memory input) private view returns (bytes memory result) {
        bool success;
        (success, result) = precompile.staticcall{ gas: PRECOMPILE_GAS_LIMIT }(input);
        if (!success) revert PrecompileCallFailed(precompile);
    }
}
