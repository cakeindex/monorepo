// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { ProtocolFixture } from "../utils/ProtocolFixture.sol";

/// @dev Dedicated deterministic entry points keep snapshots free of fuzz/invariant noise.
contract CakeGasTest is ProtocolFixture {
    function setUp() public override {
        super.setUp();
        _deposit(alice, 10_000 * ONE_USDC);
    }

    function testGas_DepositExistingVault() external {
        vm.prank(bob);
        protocol.deposit(1_000 * ONE_USDC, bob);
    }

    function testGas_Withdraw() external {
        vm.prank(alice);
        protocol.withdraw(1_000 * ONE_USDC, alice, alice);
    }

    function testGas_FundRewards() external {
        vm.prank(carol);
        protocol.fundRewards(1_000e18);
    }

    function testGas_CastVote() external {
        uint16[5] memory allocation = [uint16(2_000), 2_000, 2_000, 2_000, 2_000];
        vm.prank(alice);
        protocol.castVote(allocation);
    }

    function testGas_QueueAndEmitCoreWriterOrder() external {
        _queueSingleOrder(-int256(ONE_CORE_UNIT));
        _executeQueuedPlan();
    }
}

