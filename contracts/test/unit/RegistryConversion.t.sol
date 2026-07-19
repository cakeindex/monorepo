// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { ICakeProtocolTestTarget } from "../interfaces/ICakeProtocolTestTarget.sol";
import { IConversionTestTarget } from "../interfaces/IConversionTestTarget.sol";
import { CoreWriterSimulator } from "../mocks/CoreWriterSimulator.sol";
import { MockERC20 } from "../mocks/MockERC20.sol";
import { ConversionHarness } from "../model/ConversionHarness.sol";
import { ProtocolHarness } from "../model/ProtocolHarness.sol";
import { ProtocolFixture } from "../utils/ProtocolFixture.sol";

contract RegistryConversionTest is ProtocolFixture {
    IConversionTestTarget internal conversion;

    function setUp() public override {
        super.setUp();
        conversion = _deployConversionTarget();
    }

    function test_Registry_EnumeratesUniqueValidatedAssets() external view {
        assertEq(protocol.assetCount(), 5);
        for (uint8 i; i < 5; ++i) {
            ICakeProtocolTestTarget.AssetConfig memory config = protocol.assetConfig(i);
            assertEq(config.token, address(registryTokens[i]));
            assertEq(uint256(config.coreAssetId), 100 + uint256(i) * 7);
            assertEq(uint256(config.tokenDecimals), registryTokens[i].decimals());
            assertEq(uint256(config.allocationCapBps), 4_000);
            assertEq(config.anchorPriceWad, ONE_WAD);
            assertTrue(config.enabled);
            assertTrue(protocol.registeredToken(config.token));
            for (uint8 j; j < i; ++j) {
                assertFalse(config.token == protocol.assetConfig(j).token);
            }
        }
    }

    function test_Registry_OnlyOwnerCanUpdateConfiguration() external {
        vm.prank(attacker);
        vm.expectRevert(ICakeProtocolTestTarget.Unauthorized.selector);
        protocol.setAssetConfig(0, 2_000, ONE_WAD, false);

        protocol.setAssetConfig(0, 2_000, 2 * ONE_WAD, false);
        ICakeProtocolTestTarget.AssetConfig memory config = protocol.assetConfig(0);
        assertEq(uint256(config.allocationCapBps), 2_000);
        assertEq(config.anchorPriceWad, 2 * ONE_WAD);
        assertFalse(config.enabled);
    }

    function test_Registry_RejectsZeroDuplicateUnsupportedDecimalsAndExcessAssets() external {
        ICakeProtocolTestTarget empty = _newEmptyProtocolTarget();
        MockERC20 token = new MockERC20("Asset", "AST", 18);

        vm.expectRevert(ICakeProtocolTestTarget.ZeroAddress.selector);
        empty.registerAsset(address(0), 1, 18, 1_000, ONE_WAD);

        empty.registerAsset(address(token), 1, 18, 1_000, ONE_WAD);
        vm.expectRevert(ICakeProtocolTestTarget.DuplicateAsset.selector);
        empty.registerAsset(address(token), 2, 18, 1_000, ONE_WAD);

        MockERC20 duplicateMarket = new MockERC20("Duplicate market", "DUP", 18);
        vm.expectRevert(ICakeProtocolTestTarget.DuplicateCoreAsset.selector);
        empty.registerAsset(address(duplicateMarket), 1, 18, 1_000, ONE_WAD);

        MockERC20 unsupported = new MockERC20("Unsupported", "BAD", 37);
        vm.expectRevert(abi.encodeWithSelector(ICakeProtocolTestTarget.InvalidDecimals.selector, uint8(37)));
        empty.registerAsset(address(unsupported), 2, 37, 1_000, ONE_WAD);

        for (uint8 i = 1; i < 5; ++i) {
            MockERC20 extra = new MockERC20("Extra", "EXT", i);
            empty.registerAsset(address(extra), uint32(i + 2), i, 1_000, ONE_WAD);
        }
        MockERC20 sixth = new MockERC20("Sixth", "SIX", 18);
        vm.expectRevert(ICakeProtocolTestTarget.TooManyAssets.selector);
        empty.registerAsset(address(sixth), 99, 18, 1_000, ONE_WAD);
    }

    function test_DisabledAssetBlocksBuyButAllowsRiskReducingSell() external {
        _deposit(alice, 1_000_000 * ONE_USDC);
        protocol.setAssetConfig(0, 4_000, ONE_WAD, false);

        int256[5] memory buy;
        buy[0] = int256(ONE_CORE_UNIT);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(ICakeProtocolTestTarget.InactiveAsset.selector, uint256(0)));
        protocol.queueRebalance(buy);

        int256[5] memory sell;
        sell[0] = -int256(ONE_CORE_UNIT);
        vm.prank(keeper);
        protocol.queueRebalance(sell);
        assertEq(uint256(protocol.planState()), uint256(ICakeProtocolTestTarget.PlanState.Queued));

        _executeQueuedPlan();
        CoreWriterSimulator.DecodedOrder memory order = writer.decodeOrder(writer.getSubmission(0).rawAction);
        assertFalse(order.isBuy);
        assertTrue(order.reduceOnly);
        assertEq(uint256(order.asset), uint256(protocol.assetConfig(0).coreAssetId));
    }

    function testFuzz_Conversion_DecimalsMatchesIndependentArithmetic(uint256 amountSeed, uint8 decimalsSeed)
        external
        view
    {
        uint8 tokenDecimals = uint8(bound(decimalsSeed, 0, 36));
        uint256 expected;
        uint256 actual;
        if (tokenDecimals <= 18) {
            uint256 multiplier = 10 ** (18 - tokenDecimals);
            uint256 amount = bound(amountSeed, 0, type(uint256).max / multiplier);
            expected = amount * multiplier;
            actual = conversion.toWad(amount, tokenDecimals, false);
        } else {
            uint256 divisor = 10 ** (tokenDecimals - 18);
            expected = amountSeed / divisor;
            actual = conversion.toWad(amountSeed, tokenDecimals, false);
        }
        assertEq(actual, expected);
    }

    function testFuzz_Conversion_DecimalRoundTripNeverCreatesValue(uint256 amountSeed, uint8 decimalsSeed)
        external
        view
    {
        uint8 tokenDecimals = uint8(bound(decimalsSeed, 0, 36));
        uint256 amount = amountSeed;
        if (tokenDecimals < 18) {
            uint256 multiplier = 10 ** (18 - tokenDecimals);
            amount = bound(amountSeed, 0, type(uint256).max / multiplier);
        }

        uint256 wadAmount = conversion.toWad(amount, tokenDecimals, false);
        uint256 roundTrip = conversion.fromWad(wadAmount, tokenDecimals, false);
        assertLe(roundTrip, amount);
        if (tokenDecimals <= 18) {
            assertEq(roundTrip, amount);
        } else {
            assertTrue(amount - roundTrip < 10 ** (tokenDecimals - 18));
        }
    }

    function testFuzz_Conversion_SignedPnlFloorsInsolvencyWithoutWrap(uint128 principalSeed, int256 pnl) external view {
        uint256 principal = principalSeed;
        (uint256 equity, bool insolvent) = conversion.applySignedPnl(principal, pnl);
        if (pnl >= 0) {
            assertEq(equity, principal + uint256(pnl));
            assertFalse(insolvent);
        } else {
            uint256 loss = abs(pnl);
            if (loss > principal) {
                assertEq(equity, 0);
                assertTrue(insolvent);
            } else {
                assertEq(equity, principal - loss);
                assertFalse(insolvent);
            }
        }
    }

    function test_Conversion_HandlesMaxValuesDustAndExplicitOverflow() external {
        assertEq(conversion.mulDiv(type(uint256).max, type(uint256).max, type(uint256).max, false), type(uint256).max);
        assertEq(conversion.valueWad(1, 36, ONE_WAD, false), 0);
        assertEq(conversion.valueWad(1, 36, ONE_WAD, true), 1);
        assertEq(conversion.toWad(type(uint256).max, 36, true), type(uint256).max / 1e18 + 1);

        vm.expectRevert(IConversionTestTarget.ConversionOverflow.selector);
        conversion.toWad(type(uint256).max, 0, false);
        vm.expectRevert(IConversionTestTarget.ConversionOverflow.selector);
        conversion.applySignedPnl(type(uint256).max, 1);
        vm.expectRevert(abi.encodeWithSelector(IConversionTestTarget.UnsupportedDecimals.selector, uint8(37)));
        conversion.toWad(1, 37, false);
    }

    function test_Conversion_IntMinIsHandledWithoutNegationOverflow() external view {
        (uint256 equity, bool insolvent) = conversion.applySignedPnl(type(uint256).max, type(int256).min);
        assertEq(equity, type(uint256).max - (uint256(type(int256).max) + 1));
        assertFalse(insolvent);
    }

    function _deployConversionTarget() internal virtual returns (IConversionTestTarget target) {
        target = IConversionTestTarget(address(new ConversionHarness()));
    }

    function _newEmptyProtocolTarget() internal virtual returns (ICakeProtocolTestTarget target) {
        target = ICakeProtocolTestTarget(
            address(new ProtocolHarness(address(baseAsset), address(rewardAsset), address(oracle), address(writer)))
        );
    }
}
