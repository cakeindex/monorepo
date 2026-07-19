// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { ICoreWriter } from "../../src/interfaces/ICoreWriter.sol";
import { TestBase } from "../TestBase.sol";
import { Vm } from "forge-std/Vm.sol";

/// @notice Opt-in, pinned-block smoke checks. These execute fork bytecode locally and
///         never claim to reproduce HyperCore's asynchronous processor.
contract HyperEvmForkSmokeTest is TestBase {
    address internal constant CORE_WRITER = 0x3333333333333333333333333333333333333333;
    bytes32 internal constant RAW_ACTION_TOPIC = keccak256("RawAction(address,bytes)");

    function testFork_CoreWriterCodeAndEventAtPinnedBlock() external {
        if (!vm.envOr("RUN_HYPEREVM_FORK", false)) {
            vm.skip(true, "set RUN_HYPEREVM_FORK=true for the isolated smoke profile");
            return;
        }

        string memory rpcUrl = vm.envString("HYPEREVM_RPC_URL");
        uint256 pinnedBlock = vm.envUint("HYPEREVM_FORK_BLOCK");
        assertTrue(pinnedBlock != 0);
        vm.createSelectFork(rpcUrl, pinnedBlock);
        assertTrue(block.chainid == 998 || block.chainid == 999);
        assertTrue(CORE_WRITER.code.length != 0);

        address caller = makeAddr("fork-smoke-caller");
        bytes memory malformedInner = hex"01deadbeef";
        vm.recordLogs();
        vm.prank(caller);
        ICoreWriter(CORE_WRITER).sendRawAction(malformedInner);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(logs.length, 1);
        assertEq(logs[0].emitter, CORE_WRITER);
        assertEq(logs[0].topics[0], RAW_ACTION_TOPIC);
        assertEq(logs[0].topics[1], bytes32(uint256(uint160(caller))));
        assertEq(logs[0].data, abi.encode(malformedInner));
    }
}
