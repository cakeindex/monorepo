// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { CoreWriterAdapter } from "../src/hyperevm/CoreWriterAdapter.sol";
import { HyperCoreReadAdapter } from "../src/hyperevm/HyperCoreReadAdapter.sol";
import { HyperCoreTypes } from "../src/hyperevm/HyperCoreTypes.sol";
import { TestBase } from "./TestBase.sol";
import { VaultTradeAccountingHarness } from "./harness/VaultTradeAccountingHarness.sol";
import { CoreWriterSimulator } from "./mocks/CoreWriterSimulator.sol";
import { HyperCoreSimulator } from "./mocks/HyperCoreSimulator.sol";

/// @title End-to-end queued-write semantics tests
contract QueuedWriteSemanticsTest is TestBase {
    uint32 private constant ASSET = 3;

    HyperCoreSimulator private simulator;
    HyperCoreReadAdapter private adapter;
    VaultTradeAccountingHarness private vault;

    /// @notice Installs simulator code, the adapter, metadata, and a zero-position vault account.
    function setUp() public {
        simulator = new HyperCoreSimulator();
        simulator.install(100);
        adapter = new HyperCoreReadAdapter();
        vault = new VaultTradeAccountingHarness(adapter);
        simulator.seedPerpAsset(ASSET, "BTC", 2, 50, false);
        simulator.seedPosition(
            address(vault),
            ASSET,
            HyperCoreTypes.PerpPosition({
                size: 0, entryNotionalUsd6: 0, isolatedRawCollateralUsd6: 0, leverage: 1, isIsolated: false
            })
        );
    }

    /// @notice Proves enqueue, eligibility, Core processing, publication, and completion are distinct.
    function testQueuedWriteIsNeverTreatedAsCompletedTrade() public {
        CoreWriterAdapter.IocOrder memory order = _buyOrder();
        simulator.configureNextWriterAction(CoreWriterSimulator.Outcome.FullFill, 2, 0, order.sizeDecimals, false);

        vault.queueRebalance(order);
        assertEq(uint256(_status()), uint256(VaultTradeAccountingHarness.TradeStatus.Queued), "enqueue completed trade");
        assertEq(vault.observedExposure(), 0, "enqueue changed observed exposure");
        assertEq(vault.lastCompletedExposure(), 0, "enqueue changed completed target");

        vm.expectPartialRevert(HyperCoreReadAdapter.StaleL1Read.selector);
        vault.reconcile();

        simulator.advanceL1(1);
        assertEq(
            uint256(vault.reconcile()), uint256(VaultTradeAccountingHarness.TradeStatus.Queued), "delay became fill"
        );
        vm.expectPartialRevert(CoreWriterSimulator.ActionNotYetEligible.selector);
        simulator.processWriterAction(0);

        simulator.advanceL1(1);
        simulator.processWriterAction(0);
        HyperCoreTypes.PerpPosition memory hidden = simulator.corePosition(address(vault), ASSET);
        assertEq(hidden.size, 100, "Core fill missing");
        assertEq(
            uint256(vault.reconcile()),
            uint256(VaultTradeAccountingHarness.TradeStatus.Queued),
            "same snapshot confirmed fill"
        );
        assertEq(vault.observedExposure(), 0, "unpublished fill changed observed exposure");
        assertEq(vault.lastCompletedExposure(), 0, "unpublished fill changed completed target");

        simulator.advanceL1(1);
        assertEq(
            uint256(_status()), uint256(VaultTradeAccountingHarness.TradeStatus.Queued), "publication auto-completed"
        );
        assertEq(
            uint256(vault.reconcile()),
            uint256(VaultTradeAccountingHarness.TradeStatus.Completed),
            "full fill not confirmed"
        );
        assertEq(vault.observedExposure(), 100, "observed accounting mismatch");
        assertEq(vault.lastCompletedExposure(), 100, "completed accounting mismatch");
    }

    /// @notice A partial fill is observed immediately but never finalizes target accounting.
    function testPartialExecutionRemainsPartial() public {
        CoreWriterAdapter.IocOrder memory order = _buyOrder();
        simulator.configureNextWriterAction(
            CoreWriterSimulator.Outcome.PartialFill, 1, 40_000_000, order.sizeDecimals, false
        );

        vault.queueRebalance(order);
        simulator.advanceL1(1);
        simulator.processWriterAction(0);
        simulator.advanceL1(1);

        assertEq(
            uint256(vault.reconcile()),
            uint256(VaultTradeAccountingHarness.TradeStatus.Partial),
            "partial marked complete"
        );
        assertEq(vault.observedExposure(), 40, "partial exposure was ignored");
        assertEq(vault.lastCompletedExposure(), 0, "partial changed completed target");
        HyperCoreTypes.PerpPosition memory position = simulator.corePosition(address(vault), ASSET);
        assertEq(position.size, 40, "partial Core delta mismatch");
    }

    /// @notice A later rejection with no state delta remains conservatively unresolved.
    function testRejectedExecutionDoesNotMasqueradeAsSuccess() public {
        CoreWriterAdapter.IocOrder memory order = _buyOrder();
        simulator.configureNextWriterAction(CoreWriterSimulator.Outcome.Reject, 1, 0, order.sizeDecimals, false);

        vault.queueRebalance(order);
        simulator.advanceL1(1);
        CoreWriterSimulator.Settlement memory settlement = simulator.processWriterAction(0);
        assertEq(uint256(settlement.outcome), uint256(CoreWriterSimulator.Outcome.Reject), "wrong simulated outcome");
        simulator.advanceL1(1);

        assertEq(
            uint256(vault.reconcile()),
            uint256(VaultTradeAccountingHarness.TradeStatus.Queued),
            "rejection marked success"
        );
        assertEq(vault.observedExposure(), 0, "rejection changed observed exposure");
        assertEq(vault.lastCompletedExposure(), 0, "rejection changed completed target");
    }

    /// @notice A synchronous CoreWriter revert rolls back the vault's pending state entirely.
    function testSynchronousFailureCreatesNoPendingTrade() public {
        CoreWriterAdapter.IocOrder memory order = _buyOrder();
        simulator.configureNextWriterAction(CoreWriterSimulator.Outcome.FullFill, 0, 0, order.sizeDecimals, true);

        vm.expectPartialRevert(CoreWriterAdapter.CoreWriterCallFailed.selector);
        vault.queueRebalance(order);
        assertEq(
            uint256(_status()), uint256(VaultTradeAccountingHarness.TradeStatus.None), "failed call left pending state"
        );
    }

    /// @notice Signed sell execution is confirmed only from its later negative position delta.
    function testSignedSellCompletesFromLaterSnapshot() public {
        simulator.seedPosition(
            address(vault),
            ASSET,
            HyperCoreTypes.PerpPosition({
                size: 20, entryNotionalUsd6: 0, isolatedRawCollateralUsd6: 0, leverage: 1, isIsolated: false
            })
        );
        CoreWriterAdapter.IocOrder memory order = _buyOrder();
        order.isBuy = false;
        order.cloid = 0x5E11;
        simulator.configureNextWriterAction(CoreWriterSimulator.Outcome.FullFill, 1, 0, order.sizeDecimals, false);

        vault.queueRebalance(order);
        simulator.advanceL1(1);
        simulator.processWriterAction(0);
        simulator.advanceL1(1);
        assertEq(
            uint256(vault.reconcile()), uint256(VaultTradeAccountingHarness.TradeStatus.Completed), "sell not confirmed"
        );
        assertEq(vault.lastCompletedExposure(), -80, "signed final position mismatch");
    }

    /// @notice Spot actions settle into balances and still require a later published snapshot.
    function testSpotWriteUsesBalanceReconciliation() public {
        uint32 spot = 4;
        uint64 token = 2;
        simulator.seedSpotMarket(spot, "BTC/USDC", token, 0, "BTC", 5, 8);
        simulator.seedSpotBalance(
            address(vault),
            token,
            HyperCoreTypes.SpotBalance({ total: 2e8, hold: 0, available: 2e8, entryNotionalUsd8: 0 })
        );

        CoreWriterAdapter.IocOrder memory order = CoreWriterAdapter.IocOrder({
            asset: 10_000 + spot,
            isBuy: true,
            limitPriceX8: 65_000 * 1e8,
            sizeX8: 1e8,
            reduceOnly: false,
            cloid: 0x5907,
            sizeDecimals: 5
        });
        simulator.configureNextWriterAction(CoreWriterSimulator.Outcome.FullFill, 1, 0, order.sizeDecimals, false);

        vault.queueSpotRebalance(order, token);
        assertEq(uint256(_status()), uint256(VaultTradeAccountingHarness.TradeStatus.Queued), "spot enqueue completed");
        simulator.advanceL1(1);
        simulator.processWriterAction(0);
        assertEq(vault.observedExposure(), 2e8, "unpublished spot fill changed exposure");
        simulator.advanceL1(1);
        assertEq(
            uint256(vault.reconcile()),
            uint256(VaultTradeAccountingHarness.TradeStatus.Completed),
            "spot fill not confirmed"
        );
        assertEq(vault.observedExposure(), 3e8, "spot balance delta mismatch");
        assertEq(vault.lastCompletedExposure(), 3e8, "spot completed target mismatch");
    }

    /// @notice Simulator rejects a reduce-only fill that would cross through zero.
    function testSimulatorRejectsImpossibleReduceOnlyFill() public {
        simulator.seedPosition(
            address(vault),
            ASSET,
            HyperCoreTypes.PerpPosition({
                size: 50, entryNotionalUsd6: 0, isolatedRawCollateralUsd6: 0, leverage: 1, isIsolated: false
            })
        );
        CoreWriterAdapter.IocOrder memory order = _buyOrder();
        order.isBuy = false;
        order.reduceOnly = true;
        order.cloid = 0x4ED0;
        simulator.configureNextWriterAction(CoreWriterSimulator.Outcome.FullFill, 1, 0, order.sizeDecimals, false);

        vault.queueRebalance(order);
        simulator.advanceL1(1);
        vm.expectPartialRevert(HyperCoreSimulator.InvalidReduceOnlyFill.selector);
        simulator.processWriterAction(0);
    }

    /// @notice Vault binds caller hints to validated metadata before writer enqueue.
    function testRejectsUnboundSizeDecimals() public {
        CoreWriterAdapter.IocOrder memory order = _buyOrder();
        order.sizeDecimals = 3;

        vm.expectRevert(
            abi.encodeWithSelector(
                VaultTradeAccountingHarness.AssetDecimalsMismatch.selector, ASSET, uint8(3), uint8(2)
            )
        );
        vault.queueRebalance(order);
    }

    /// @notice Refuses a second controller because etching does not clear global address storage.
    function testRejectsSecondFixedAddressSimulatorInstall() public {
        HyperCoreSimulator secondSimulator = new HyperCoreSimulator();
        vm.expectPartialRevert(HyperCoreSimulator.FixedAddressSimulatorAlreadyInstalled.selector);
        secondSimulator.install(200);
    }

    /// @notice Returns a one-unit order represented as 100 raw lots at two size decimals.
    /// @return order Canonical buy order.
    function _buyOrder() private pure returns (CoreWriterAdapter.IocOrder memory order) {
        order = CoreWriterAdapter.IocOrder({
            asset: ASSET,
            isBuy: true,
            limitPriceX8: 65_000 * 1e8,
            sizeX8: 1e8,
            reduceOnly: false,
            cloid: 0xCA4E,
            sizeDecimals: 2
        });
    }

    /// @notice Returns the current serialized trade status.
    /// @return status Current vault harness state.
    function _status() private view returns (VaultTradeAccountingHarness.TradeStatus status) {
        status = vault.tradeStatus();
    }
}
