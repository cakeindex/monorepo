// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { TestBase } from "../TestBase.sol";
import { HyperCoreOraclePxAdapter } from "../model/HyperCoreOraclePxAdapter.sol";

contract HyperCoreOraclePxAdapterTest is TestBase {
    address internal constant ORACLE_PX = 0x0000000000000000000000000000000000000807;
    HyperCoreOraclePxAdapter internal adapter;

    function setUp() public {
        adapter = new HyperCoreOraclePxAdapter();
    }

    function test_OraclePxUsesRawUint32InputWithoutFunctionSelector() external {
        uint32 coreAssetId = 17;
        uint64 expectedPrice = 63_456_789e8;
        bytes memory rawInput = abi.encode(coreAssetId);
        vm.mockCall(ORACLE_PX, rawInput, abi.encode(expectedPrice));
        vm.expectCall(ORACLE_PX, rawInput);

        assertEq(uint256(adapter.read(coreAssetId)), uint256(expectedPrice));
    }

    function testFuzz_OraclePxRejectsEveryNonWordReturnLength(uint8 lengthSeed) external {
        uint256 length = bound(lengthSeed, 0, 64);
        if (length == 32) length = 31;
        bytes memory malformed = new bytes(length);
        vm.mockCall(ORACLE_PX, abi.encode(uint32(0)), malformed);
        vm.expectRevert(abi.encodeWithSelector(HyperCoreOraclePxAdapter.MalformedOraclePxReturn.selector, length));
        adapter.read(0);
    }

    function test_OraclePxRejectsRevertAndNonCanonicalUint64Word() external {
        bytes memory rawInput = abi.encode(uint32(9));
        vm.mockCallRevert(ORACLE_PX, rawInput, hex"deadbeef");
        vm.expectRevert(abi.encodeWithSelector(HyperCoreOraclePxAdapter.OraclePxReadFailed.selector, uint32(9)));
        adapter.read(9);

        vm.clearMockedCalls();
        vm.mockCall(ORACLE_PX, rawInput, abi.encode(uint256(type(uint64).max) + 1));
        vm.expectRevert(
            abi.encodeWithSelector(
                HyperCoreOraclePxAdapter.OraclePxWordOutOfRange.selector, uint256(type(uint64).max) + 1
            )
        );
        adapter.read(9);
    }
}
