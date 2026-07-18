// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {CoreWriterAdapter} from "../src/hyperevm/CoreWriterAdapter.sol";
import {CoreWriterSimulator} from "./harness/CoreWriterSimulator.sol";
import {HyperCoreSimulator} from "./harness/HyperCoreSimulator.sol";
import {TestBase} from "./harness/TestBase.sol";

/// @title Vault-context caller for the internal CoreWriter adapter
contract CoreWriterCallerHarness {
    /// @notice Queues an IOC from this contract's HyperCore identity.
    /// @param order Validated order.
    /// @return actionHash Hash of the queued payload.
    function queue(CoreWriterAdapter.IocOrder calldata order) external returns (bytes32 actionHash) {
        actionHash = CoreWriterAdapter.queueIocOrder(order);
    }
}

/// @title Adversarial writer that violates the official empty-return ABI
contract ReturningCoreWriter {
    /// @notice Returns an unexpected word for the official selector.
    /// @return unexpected Deliberately invalid return word.
    function sendRawAction(bytes calldata) external pure returns (uint256 unexpected) {
        unexpected = 1;
    }
}

/// @title Adversarial writer that consumes its entire bounded child-call stipend
contract GasBurningCoreWriter {
    /// @notice Burns all gas forwarded to the system-call frame.
    function sendRawAction(bytes calldata) external pure {
        assembly ("memory-safe") {
            invalid()
        }
    }
}

/// @title CoreWriter adapter encoding and safety tests
contract CoreWriterAdapterTest is TestBase {
    address private constant CORE_WRITER = 0x3333333333333333333333333333333333333333;

    HyperCoreSimulator private simulator;
    CoreWriterSimulator private writerSimulator;
    CoreWriterCallerHarness private caller;

    /// @notice Installs the fixed-address writer for each isolated test.
    function setUp() public {
        simulator = new HyperCoreSimulator();
        simulator.install(100);
        writerSimulator = CoreWriterSimulator(CORE_WRITER);
        caller = new CoreWriterCallerHarness();
    }

    /// @notice Encodes exactly version 1/action 1/IOC and preserves the vault as action owner.
    function testQueuesExactIocPayloadFromVaultIdentity() public {
        CoreWriterAdapter.IocOrder memory order = _validOrder();
        simulator.configureNextWriterAction(CoreWriterSimulator.Outcome.FullFill, 2, 0, order.sizeDecimals, false);

        bytes32 actionHash = caller.queue(order);
        bytes memory expected = abi.encodePacked(
            uint8(1),
            uint24(1),
            abi.encode(
                order.asset, order.isBuy, order.limitPriceX8, order.sizeX8, order.reduceOnly, uint8(3), order.cloid
            )
        );

        assertEq(writerSimulator.queueLength(), 1, "enqueue missing");
        assertEq(writerSimulator.rawAction(0), expected, "payload differs from official ABI");
        assertEq(actionHash, keccak256(expected), "wrong action hash");

        CoreWriterSimulator.QueuedAction memory queued = writerSimulator.queuedAction(0);
        assertEq(queued.user, address(caller), "adapter stole HyperCore identity");
        assertEq(queued.queuedAtL1Block, 100, "wrong queue block");
        assertFalse(queued.processed, "enqueue marked processed");
    }

    /// @notice Rejects zero price, size, and cloid before touching CoreWriter.
    function testRejectsZeroRequiredOrderValues() public {
        CoreWriterAdapter.IocOrder memory order = _validOrder();
        order.limitPriceX8 = 0;
        vm.expectPartialRevert(CoreWriterAdapter.ZeroOrderValue.selector);
        caller.queue(order);

        order = _validOrder();
        order.sizeX8 = 0;
        vm.expectPartialRevert(CoreWriterAdapter.ZeroOrderValue.selector);
        caller.queue(order);

        order = _validOrder();
        order.cloid = 0;
        vm.expectPartialRevert(CoreWriterAdapter.ZeroOrderValue.selector);
        caller.queue(order);
        assertEq(writerSimulator.queueLength(), 0, "invalid action reached writer");
    }

    /// @notice Rejects sub-lot sizes and unsupported decimal precision.
    function testRejectsMisalignedSizeAndDecimals() public {
        CoreWriterAdapter.IocOrder memory order = _validOrder();
        order.sizeX8 += 1;
        vm.expectPartialRevert(CoreWriterAdapter.MisalignedOrderSize.selector);
        caller.queue(order);

        order = _validOrder();
        order.sizeDecimals = 9;
        vm.expectPartialRevert(CoreWriterAdapter.UnsupportedSizeDecimals.selector);
        caller.queue(order);
    }

    /// @notice Rejects prices violating official tick and significant-figure rules.
    function testRejectsInvalidHyperCorePrices() public {
        CoreWriterAdapter.IocOrder memory order = _validOrder();
        order.limitPriceX8 = 1;
        vm.expectPartialRevert(CoreWriterAdapter.MisalignedLimitPrice.selector);
        caller.queue(order);

        order = _validOrder();
        order.limitPriceX8 = 123_456 * 1e6; // 1234.56 has six significant figures.
        vm.expectPartialRevert(CoreWriterAdapter.TooManyPriceSignificantFigures.selector);
        caller.queue(order);
    }

    /// @notice Rejects unsupported namespaces, spot reduce-only, and unrepresentable raw size.
    function testRejectsUnsupportedAssetSemantics() public {
        CoreWriterAdapter.IocOrder memory order = _validOrder();
        order.asset = 100_000;
        vm.expectPartialRevert(CoreWriterAdapter.UnsupportedAssetId.selector);
        caller.queue(order);

        order = _validOrder();
        order.asset = 10_004;
        order.reduceOnly = true;
        vm.expectPartialRevert(CoreWriterAdapter.ReduceOnlySpotOrder.selector);
        caller.queue(order);

        order = _validOrder();
        order.asset = 10_004;
        order.sizeDecimals = 8;
        order.sizeX8 = type(uint64).max;
        vm.expectPartialRevert(CoreWriterAdapter.PositionSizeOverflow.selector);
        caller.queue(order);
    }

    /// @notice A synchronous system failure becomes a typed adapter error and queues nothing.
    function testSurfacesSynchronousWriterFailure() public {
        CoreWriterAdapter.IocOrder memory order = _validOrder();
        simulator.configureNextWriterAction(CoreWriterSimulator.Outcome.FullFill, 0, 0, order.sizeDecimals, true);

        vm.expectRevert(abi.encodeWithSelector(CoreWriterAdapter.CoreWriterCallFailed.selector, CORE_WRITER));
        caller.queue(order);
        assertEq(writerSimulator.queueLength(), 0, "failed enqueue persisted");
    }

    /// @notice Refuses to treat an empty-code address as a successful system contract.
    function testRejectsUnavailableCoreWriter() public {
        vm.etch(CORE_WRITER, bytes(""));

        vm.expectRevert(abi.encodeWithSelector(CoreWriterAdapter.CoreWriterUnavailable.selector, CORE_WRITER));
        caller.queue(_validOrder());
    }

    /// @notice Rejects unexpected return bytes from a system contract with the same selector.
    function testRejectsUnexpectedWriterReturnData() public {
        ReturningCoreWriter returningWriter = new ReturningCoreWriter();
        vm.etch(CORE_WRITER, address(returningWriter).code);

        vm.expectRevert(abi.encodeWithSelector(CoreWriterAdapter.UnexpectedCoreWriterReturnData.selector, uint256(32)));
        caller.queue(_validOrder());
    }

    /// @notice A gas-burning writer cannot exhaust the caller and becomes a typed error.
    function testCapsGasForwardedToCoreWriter() public {
        GasBurningCoreWriter gasBurner = new GasBurningCoreWriter();
        vm.etch(CORE_WRITER, address(gasBurner).code);

        vm.expectRevert(abi.encodeWithSelector(CoreWriterAdapter.CoreWriterCallFailed.selector, CORE_WRITER));
        caller.queue(_validOrder());
    }

    /// @notice Returns one canonical whole-lot IOC order.
    /// @return order Valid test order.
    function _validOrder() private pure returns (CoreWriterAdapter.IocOrder memory order) {
        order = CoreWriterAdapter.IocOrder({
            asset: 3,
            isBuy: true,
            limitPriceX8: 65_000 * 1e8,
            sizeX8: 1e8,
            reduceOnly: false,
            cloid: 0xCA4E,
            sizeDecimals: 2
        });
    }
}
