// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice CREATE2 helpers for the canonical deterministic deployment proxy at `0x4e59...`.
library DeterministicDeployment {
    error EmptyInitCode();
    error FactoryCallFailed(address factory, bytes32 salt, bytes32 initCodeHash, bytes reason);
    error DeploymentMissing(address expected);

    function predict(address factory, bytes32 salt, bytes32 initCodeHash) internal pure returns (address predicted) {
        predicted = address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), factory, salt, initCodeHash)))));
    }

    function deployIfAbsent(address factory, bytes32 salt, bytes memory initCode)
        internal
        returns (address deployed, bool created)
    {
        if (initCode.length == 0) revert EmptyInitCode();
        bytes32 initCodeHash = keccak256(initCode);
        deployed = predict(factory, salt, initCodeHash);
        if (deployed.code.length != 0) return (deployed, false);

        // The canonical proxy accepts raw `salt || initCode` calldata and returns the CREATE2 address.
        (bool success, bytes memory reason) = factory.call(bytes.concat(salt, initCode));
        if (!success) revert FactoryCallFailed(factory, salt, initCodeHash, reason);
        if (deployed.code.length == 0) revert DeploymentMissing(deployed);
        created = true;
    }
}

