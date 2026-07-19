// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { HyperCoreReadAdapter } from "../src/hyperevm/HyperCoreReadAdapter.sol";
import { HyperCoreTypes } from "../src/hyperevm/HyperCoreTypes.sol";
import { HyperliquidPrecompiles } from "../src/hyperevm/vendor/HyperliquidSystem.sol";
import { TestBase } from "./TestBase.sol";
import { HyperCoreSimulator } from "./mocks/HyperCoreSimulator.sol";

/// @title Defensive read-adapter tests
contract HyperCoreReadAdapterTest is TestBase {
    address private constant ACCOUNT = address(0xCA4E);

    struct RawPerpAsset {
        string coin;
        uint32 marginTableId;
        uint8 sizeDecimals;
        uint8 maxLeverage;
        bool onlyIsolated;
    }

    struct RawSpotMarket {
        string name;
        uint64[2] tokens;
    }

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

    HyperCoreSimulator private simulator;
    HyperCoreReadAdapter private adapter;

    /// @notice Installs fixed-address precompiles for each isolated test.
    function setUp() public {
        simulator = new HyperCoreSimulator();
        simulator.install(100);
        adapter = new HyperCoreReadAdapter();
    }

    /// @notice Reads L1 block identity and labels EVM time separately.
    function testReadContextReturnsTypedSnapshot() public view {
        HyperCoreTypes.ReadContext memory context = adapter.readContext(100);
        assertEq(context.l1BlockNumber, 100, "wrong L1 block");
        assertEq(context.evmBlockNumber, block.number, "wrong EVM block");
        assertEq(context.evmBlockTimestamp, block.timestamp, "wrong EVM timestamp");
    }

    /// @notice Rejects a snapshot below the caller's required post-queue L1 block.
    function testRejectsStaleL1Snapshot() public {
        vm.expectRevert(abi.encodeWithSelector(HyperCoreReadAdapter.StaleL1Read.selector, uint64(100), uint64(101)));
        adapter.readContext(101);
    }

    /// @notice Preserves canonical negative equity, collateral, and int64 minimum values.
    function testAccountSummaryPreservesSignedValues() public {
        bytes memory input = abi.encode(uint32(0), ACCOUNT);
        simulator.setPrecompileResponse(
            HyperliquidPrecompiles.ACCOUNT_MARGIN_SUMMARY,
            input,
            abi.encode(int64(-25_000_000), uint64(5_000_000), uint64(40_000_000), type(int64).min)
        );

        (HyperCoreTypes.AccountSummary memory summary, HyperCoreTypes.ReadContext memory context) =
            adapter.accountSummary(0, ACCOUNT, 100);
        assertEq(summary.accountValueUsd6, -25_000_000, "signed equity changed");
        assertEq(summary.marginUsedUsd6, 5_000_000, "margin mismatch");
        assertEq(summary.notionalPositionUsd6, 40_000_000, "notional mismatch");
        assertEq(summary.rawCollateralUsd6, type(int64).min, "int64 minimum changed");
        assertEq(context.l1BlockNumber, 100, "summary context mismatch");
    }

    /// @notice Rejects a non-sign-extended int64 instead of silently truncating it.
    function testRejectsMalformedSignedWord() public {
        simulator.setPrecompileResponse(
            HyperliquidPrecompiles.ACCOUNT_MARGIN_SUMMARY,
            abi.encode(uint32(0), ACCOUNT),
            abi.encode(uint64(type(uint64).max), uint64(0), uint64(0), int64(0))
        );

        vm.expectPartialRevert(HyperCoreReadAdapter.MalformedReturnWord.selector);
        adapter.accountSummary(0, ACCOUNT, 100);
    }

    /// @notice Rejects noncanonical bool words in otherwise correctly sized positions.
    function testRejectsMalformedPositionBool() public {
        simulator.setPrecompileResponse(
            HyperliquidPrecompiles.POSITION,
            abi.encode(ACCOUNT, uint32(7)),
            abi.encode(int64(-3), uint64(4), int64(-5), uint32(2), uint256(2))
        );

        vm.expectPartialRevert(HyperCoreReadAdapter.MalformedReturnWord.selector);
        adapter.perpPosition(ACCOUNT, 7, 100);
    }

    /// @notice Rejects short fixed-width returndata before attempting a decode.
    function testRejectsWrongFixedReturnLength() public {
        simulator.setPrecompileResponse(HyperliquidPrecompiles.WITHDRAWABLE, abi.encode(ACCOUNT), new bytes(31));

        vm.expectRevert(
            abi.encodeWithSelector(
                HyperCoreReadAdapter.InvalidReturnDataLength.selector,
                HyperliquidPrecompiles.WITHDRAWABLE,
                uint256(31),
                uint256(32),
                uint256(32)
            )
        );
        adapter.withdrawableCollateral(ACCOUNT, 100);
    }

    /// @notice Converts a child-frame gas burn into a typed error while preserving caller gas.
    function testCapsGasForFailingPrecompile() public {
        simulator.setPrecompileGasBurn(HyperliquidPrecompiles.L1_BLOCK_NUMBER, bytes(""));

        vm.expectRevert(
            abi.encodeWithSelector(
                HyperCoreReadAdapter.PrecompileCallFailed.selector, HyperliquidPrecompiles.L1_BLOCK_NUMBER
            )
        );
        adapter.readContext(0);
    }

    /// @notice Rejects held spot funds greater than total funds.
    function testRejectsImpossibleSpotBalance() public {
        simulator.setPrecompileResponse(
            HyperliquidPrecompiles.SPOT_BALANCE,
            abi.encode(ACCOUNT, uint64(4)),
            abi.encode(uint64(10), uint64(11), uint64(12))
        );

        vm.expectRevert(
            abi.encodeWithSelector(HyperCoreReadAdapter.InvalidSpotBalance.selector, uint64(10), uint64(11))
        );
        adapter.spotBalance(ACCOUNT, 4, 100);
    }

    /// @notice Reads canonical perp metadata and nonzero mark/oracle prices with derived decimals.
    function testReadsPerpMetadataAndPrices() public {
        _setPerpAsset(3, "BTC", 5, 50, false);
        simulator.setPrecompileResponse(
            HyperliquidPrecompiles.MARK_PRICE, abi.encode(uint32(3)), abi.encode(uint64(650_123))
        );
        simulator.setPrecompileResponse(
            HyperliquidPrecompiles.ORACLE_PRICE, abi.encode(uint32(3)), abi.encode(uint64(650_000))
        );

        (HyperCoreTypes.PerpPrices memory prices,) = adapter.perpPrices(3, 100);
        assertEq(prices.mark, 650_123, "mark mismatch");
        assertEq(prices.oracle, 650_000, "oracle mismatch");
        assertEq(prices.decimals, 1, "perp price decimals mismatch");

        (HyperCoreTypes.PerpAsset memory asset,) = adapter.perpAsset(3, 100);
        assertEq(asset.coin, "BTC", "coin mismatch");
        assertEq(asset.sizeDecimals, 5, "size decimals mismatch");
        assertEq(asset.maxLeverage, 50, "leverage mismatch");
        assertFalse(asset.onlyIsolated, "isolation mismatch");
    }

    /// @notice Decodes a frozen official tuple fixture independently of mirror-struct encoding.
    function testDecodesPinnedRawPerpMetadataFixture() public {
        bytes memory fixture = bytes.concat(
            hex"0000000000000000000000000000000000000000000000000000000000000020",
            hex"00000000000000000000000000000000000000000000000000000000000000a0",
            hex"0000000000000000000000000000000000000000000000000000000000000000",
            hex"0000000000000000000000000000000000000000000000000000000000000005",
            hex"0000000000000000000000000000000000000000000000000000000000000032",
            hex"0000000000000000000000000000000000000000000000000000000000000000",
            hex"0000000000000000000000000000000000000000000000000000000000000003",
            hex"4254430000000000000000000000000000000000000000000000000000000000"
        );
        simulator.setPrecompileResponse(HyperliquidPrecompiles.PERP_ASSET_INFO, abi.encode(uint32(3)), fixture);

        (HyperCoreTypes.PerpAsset memory asset,) = adapter.perpAsset(3, 100);
        assertEq(asset.coin, "BTC", "frozen symbol mismatch");
        assertEq(asset.sizeDecimals, 5, "frozen decimals mismatch");
        assertEq(asset.priceDecimals, 1, "frozen price decimals mismatch");
    }

    /// @notice Treats a zero mark as unavailable rather than as a valid valuation.
    function testRejectsZeroPrice() public {
        _setPerpAsset(3, "BTC", 5, 50, false);
        simulator.setPrecompileResponse(HyperliquidPrecompiles.MARK_PRICE, abi.encode(uint32(3)), abi.encode(uint64(0)));
        simulator.setPrecompileResponse(
            HyperliquidPrecompiles.ORACLE_PRICE, abi.encode(uint32(3)), abi.encode(uint64(650_000))
        );

        vm.expectRevert(
            abi.encodeWithSelector(
                HyperCoreReadAdapter.PriceUnavailable.selector, uint32(3), HyperliquidPrecompiles.MARK_PRICE
            )
        );
        adapter.perpPrices(3, 100);
    }

    /// @notice Rejects perp decimals that would make the documented price exponent negative.
    function testRejectsUnsupportedPerpDecimals() public {
        _setPerpAsset(3, "BTC", 7, 50, false);

        vm.expectRevert(
            abi.encodeWithSelector(HyperCoreReadAdapter.UnsupportedDecimals.selector, uint256(3), uint8(7), uint8(6))
        );
        adapter.perpAsset(3, 100);
    }

    /// @notice Rejects empty metadata even when a mock returns a canonical ABI record.
    function testRejectsUnavailableAssetMetadata() public {
        _setPerpAsset(99, "", 5, 50, false);

        vm.expectRevert(
            abi.encodeWithSelector(
                HyperCoreReadAdapter.AssetUnavailable.selector, uint256(99), HyperliquidPrecompiles.PERP_ASSET_INFO
            )
        );
        adapter.perpAsset(99, 100);
    }

    /// @notice Rejects a noncanonical dynamic tuple offset before decoding its string.
    function testRejectsMalformedDynamicOffset() public {
        bytes memory malformed = abi.encode(
            RawPerpAsset({ coin: "BTC", marginTableId: 0, sizeDecimals: 5, maxLeverage: 50, onlyIsolated: false })
        );
        assembly ("memory-safe") {
            mstore(add(malformed, 0x40), 0xc0)
        }
        simulator.setPrecompileResponse(HyperliquidPrecompiles.PERP_ASSET_INFO, abi.encode(uint32(3)), malformed);

        vm.expectPartialRevert(HyperCoreReadAdapter.MalformedReturnWord.selector);
        adapter.perpAsset(3, 100);
    }

    /// @notice Rejects nonzero ABI string right-padding.
    function testRejectsNoncanonicalStringPadding() public {
        bytes memory malformed = abi.encode(
            RawPerpAsset({ coin: "BTC", marginTableId: 0, sizeDecimals: 5, maxLeverage: 50, onlyIsolated: false })
        );
        malformed[malformed.length - 1] = 0x01;
        simulator.setPrecompileResponse(HyperliquidPrecompiles.PERP_ASSET_INFO, abi.encode(uint32(3)), malformed);

        vm.expectPartialRevert(HyperCoreReadAdapter.NonCanonicalReturnData.selector);
        adapter.perpAsset(3, 100);
    }

    /// @notice Refuses to copy unbounded metadata returndata.
    function testRejectsOversizedDynamicReturnData() public {
        simulator.setPrecompileResponse(HyperliquidPrecompiles.PERP_ASSET_INFO, abi.encode(uint32(3)), new bytes(4097));

        (bool success, bytes memory returnData) =
            address(adapter).staticcall(abi.encodeCall(HyperCoreReadAdapter.perpAsset, (uint32(3), uint64(100))));
        assertFalse(success, "oversized returndata accepted");
        assertGe(returnData.length, 4, "missing revert selector");

        bytes4 selector = bytes4(returnData);
        assertTrue(
            selector == HyperCoreReadAdapter.ReturnDataTooLarge.selector
                || selector == HyperCoreReadAdapter.PrecompileCallFailed.selector,
            "unexpected oversized-returndata rejection"
        );
    }

    /// @notice Decodes token metadata, signed decimal adjustment, and a valid unlinked token.
    function testReadsTokenMetadataWithZeroEvmContract() public {
        uint64[] memory spots = new uint64[](2);
        spots[0] = 4;
        spots[1] = 7;
        RawToken memory raw = RawToken({
            name: "BTC",
            spots: spots,
            deployerTradingFeeShare: 11,
            deployer: address(0xD3),
            evmContract: address(0),
            sizeDecimals: 5,
            weiDecimals: 8,
            evmExtraWeiDecimals: -2
        });
        simulator.setPrecompileResponse(HyperliquidPrecompiles.TOKEN_INFO, abi.encode(uint32(2)), abi.encode(raw));

        (HyperCoreTypes.Token memory token,) = adapter.tokenMetadata(2, 100);
        assertEq(token.name, "BTC", "token name mismatch");
        assertEq(token.spotMarkets.length, 2, "spot count mismatch");
        assertEq(token.spotMarkets[1], 7, "spot index mismatch");
        assertEq(token.evmContract, address(0), "unlinked token rejected");
        assertEq(token.evmExtraWeiDecimals, -2, "signed decimal adjustment changed");
    }

    /// @notice Rejects token metadata whose Core wei cannot represent one advertised lot.
    function testRejectsInconsistentTokenDecimals() public {
        uint64[] memory spots = new uint64[](0);
        RawToken memory raw = RawToken({
            name: "BAD",
            spots: spots,
            deployerTradingFeeShare: 0,
            deployer: address(0),
            evmContract: address(0),
            sizeDecimals: 8,
            weiDecimals: 2,
            evmExtraWeiDecimals: 0
        });
        simulator.setPrecompileResponse(HyperliquidPrecompiles.TOKEN_INFO, abi.encode(uint32(9)), abi.encode(raw));

        vm.expectRevert(
            abi.encodeWithSelector(
                HyperCoreReadAdapter.InconsistentTokenDecimals.selector, uint32(9), uint8(8), uint8(2)
            )
        );
        adapter.tokenMetadata(9, 100);
    }

    /// @notice Rejects an overlapping token array offset before copying dynamic fields.
    function testRejectsMalformedTokenArrayOffset() public {
        uint64[] memory spots = new uint64[](1);
        spots[0] = 4;
        bytes memory malformed = abi.encode(
            RawToken({
                name: "BTC",
                spots: spots,
                deployerTradingFeeShare: 0,
                deployer: address(0),
                evmContract: address(0),
                sizeDecimals: 5,
                weiDecimals: 8,
                evmExtraWeiDecimals: 0
            })
        );
        assembly ("memory-safe") {
            mstore(add(malformed, 0x60), 0x100)
        }
        simulator.setPrecompileResponse(HyperliquidPrecompiles.TOKEN_INFO, abi.encode(uint32(2)), malformed);

        vm.expectPartialRevert(HyperCoreReadAdapter.MalformedReturnWord.selector);
        adapter.tokenMetadata(2, 100);
    }

    /// @notice Derives spot-price decimals from canonical market and base-token metadata.
    function testReadsSpotPriceWithDerivedDecimals() public {
        uint64[2] memory tokenPair = [uint64(2), uint64(0)];
        RawSpotMarket memory market = RawSpotMarket({ name: "BTC/USDC", tokens: tokenPair });
        simulator.setPrecompileResponse(HyperliquidPrecompiles.SPOT_INFO, abi.encode(uint32(4)), abi.encode(market));

        uint64[] memory spots = new uint64[](1);
        spots[0] = 4;
        RawToken memory token = RawToken({
            name: "BTC",
            spots: spots,
            deployerTradingFeeShare: 0,
            deployer: address(0xD3),
            evmContract: address(0xB7C),
            sizeDecimals: 5,
            weiDecimals: 8,
            evmExtraWeiDecimals: 0
        });
        simulator.setPrecompileResponse(HyperliquidPrecompiles.TOKEN_INFO, abi.encode(uint32(2)), abi.encode(token));
        simulator.setPrecompileResponse(
            HyperliquidPrecompiles.SPOT_PRICE, abi.encode(uint32(4)), abi.encode(uint64(65_000_000))
        );

        (HyperCoreTypes.SpotPrice memory price,) = adapter.spotPrice(4, 100);
        assertEq(price.price, 65_000_000, "spot price mismatch");
        assertEq(price.decimals, 3, "spot price decimals mismatch");
    }

    /// @notice Configures canonical raw perp metadata for one index.
    /// @param perp HyperCore perp index.
    /// @param coin Asset identifier.
    /// @param sizeDecimals Position decimals.
    /// @param maxLeverage Maximum leverage.
    /// @param onlyIsolated Isolation policy.
    function _setPerpAsset(uint32 perp, string memory coin, uint8 sizeDecimals, uint8 maxLeverage, bool onlyIsolated)
        private
    {
        RawPerpAsset memory raw = RawPerpAsset({
            coin: coin,
            marginTableId: 0,
            sizeDecimals: sizeDecimals,
            maxLeverage: maxLeverage,
            onlyIsolated: onlyIsolated
        });
        simulator.setPrecompileResponse(HyperliquidPrecompiles.PERP_ASSET_INFO, abi.encode(perp), abi.encode(raw));
    }
}
