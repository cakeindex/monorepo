// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { HyperCoreActivationAttestor } from "../src/deployment/HyperCoreActivationAttestor.sol";
import { TestBase } from "./TestBase.sol";

interface VmActivationAttestor {
    function expectEmit(bool checkTopic1, bool checkTopic2, bool checkTopic3, bool checkData, address emitter) external;
    function mockCall(address callee, bytes calldata data, bytes calldata returnData) external;
}

contract ActivationTarget { }

contract HyperCoreActivationAttestorTest is TestBase {
    VmActivationAttestor private constant ACTIVATION_VM =
        VmActivationAttestor(address(uint160(uint256(keccak256("hevm cheat code")))));

    event HyperCoreActivationObserved(
        address indexed target, address indexed observer, bool active, uint64 l1BlockNumber
    );

    function testObserveCommitsCanonicalPrecompileResultsToEvent() external {
        HyperCoreActivationAttestor attestor = new HyperCoreActivationAttestor();
        ActivationTarget target = new ActivationTarget();
        address observer = address(this);
        uint64 expectedL1Block = 12_345;

        ACTIVATION_VM.mockCall(
            attestor.CORE_USER_EXISTS_PRECOMPILE(), abi.encode(address(target)), abi.encode(uint256(1))
        );
        ACTIVATION_VM.mockCall(attestor.L1_BLOCK_NUMBER_PRECOMPILE(), "", abi.encode(uint256(expectedL1Block)));
        ACTIVATION_VM.expectEmit(true, true, false, true, address(attestor));
        emit HyperCoreActivationObserved(address(target), observer, true, expectedL1Block);

        (bool active, uint64 l1BlockNumber) = attestor.observe(address(target));
        assertTrue(active, "active observation");
        assertEq(uint256(l1BlockNumber), expectedL1Block, "L1 block observation");
    }

    function testObserveRecordsInactiveAccount() external {
        HyperCoreActivationAttestor attestor = new HyperCoreActivationAttestor();
        ActivationTarget target = new ActivationTarget();
        uint64 expectedL1Block = 12_346;

        ACTIVATION_VM.mockCall(
            attestor.CORE_USER_EXISTS_PRECOMPILE(), abi.encode(address(target)), abi.encode(uint256(0))
        );
        ACTIVATION_VM.mockCall(attestor.L1_BLOCK_NUMBER_PRECOMPILE(), "", abi.encode(uint256(expectedL1Block)));
        ACTIVATION_VM.expectEmit(true, true, false, true, address(attestor));
        emit HyperCoreActivationObserved(address(target), address(this), false, expectedL1Block);

        (bool active, uint64 l1BlockNumber) = attestor.observe(address(target));
        assertFalse(active, "inactive observation");
        assertEq(uint256(l1BlockNumber), expectedL1Block, "inactive L1 block observation");
    }

    function testObserveRejectsNoncanonicalCoreUserResponse() external {
        HyperCoreActivationAttestor attestor = new HyperCoreActivationAttestor();
        ActivationTarget target = new ActivationTarget();
        bytes memory malformedResponse = abi.encode(uint256(2));
        ACTIVATION_VM.mockCall(attestor.CORE_USER_EXISTS_PRECOMPILE(), abi.encode(address(target)), malformedResponse);

        vm.expectRevert(
            abi.encodeWithSelector(
                HyperCoreActivationAttestor.MalformedCoreUserExistsResponse.selector, malformedResponse
            )
        );
        attestor.observe(address(target));
    }

    function testObserveRejectsMissingTargetCode() external {
        HyperCoreActivationAttestor attestor = new HyperCoreActivationAttestor();
        address target = address(0xCAFE);

        vm.expectRevert(abi.encodeWithSelector(HyperCoreActivationAttestor.ActivationTargetHasNoCode.selector, target));
        attestor.observe(target);
    }

    function testObserveRejectsOutOfRangeL1Block() external {
        HyperCoreActivationAttestor attestor = new HyperCoreActivationAttestor();
        ActivationTarget target = new ActivationTarget();
        bytes memory malformedResponse = abi.encode(uint256(type(uint64).max) + 1);
        ACTIVATION_VM.mockCall(
            attestor.CORE_USER_EXISTS_PRECOMPILE(), abi.encode(address(target)), abi.encode(uint256(0))
        );
        ACTIVATION_VM.mockCall(attestor.L1_BLOCK_NUMBER_PRECOMPILE(), "", malformedResponse);

        vm.expectRevert(
            abi.encodeWithSelector(
                HyperCoreActivationAttestor.MalformedL1BlockNumberResponse.selector, malformedResponse
            )
        );
        attestor.observe(address(target));
    }
}
