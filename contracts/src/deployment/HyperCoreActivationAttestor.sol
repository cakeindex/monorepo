// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Records HyperCore account-existence observations in ordinary, receipt-backed EVM logs.
/// @dev HyperCore read precompiles are raw-ABI endpoints: calldata contains ABI-encoded arguments without a selector.
/// The contract is deliberately permissionless and immutable. Authenticity comes from verifying its creation
/// transaction against the reviewed creation bytecode, not from trusting the caller that submits an observation.
contract HyperCoreActivationAttestor {
    address public constant L1_BLOCK_NUMBER_PRECOMPILE = 0x0000000000000000000000000000000000000809;
    address public constant CORE_USER_EXISTS_PRECOMPILE = 0x0000000000000000000000000000000000000810;

    event HyperCoreActivationObserved(
        address indexed target, address indexed observer, bool active, uint64 l1BlockNumber
    );

    error ActivationTargetHasNoCode(address target);
    error InvalidActivationTarget();
    error MalformedCoreUserExistsResponse(bytes response);
    error MalformedL1BlockNumberResponse(bytes response);
    error PrecompileCallFailed(address precompile);

    /// @notice Atomically reads both HyperCore precompiles and commits the result to the transaction receipt.
    function observe(address target) external returns (bool active, uint64 l1BlockNumber) {
        if (target == address(0)) revert InvalidActivationTarget();
        if (target.code.length == 0) revert ActivationTargetHasNoCode(target);

        (bool existsSuccess, bytes memory existsData) = CORE_USER_EXISTS_PRECOMPILE.staticcall(abi.encode(target));
        if (!existsSuccess) revert PrecompileCallFailed(CORE_USER_EXISTS_PRECOMPILE);
        if (existsData.length != 32) revert MalformedCoreUserExistsResponse(existsData);
        uint256 existsWord = abi.decode(existsData, (uint256));
        if (existsWord > 1) revert MalformedCoreUserExistsResponse(existsData);
        active = existsWord == 1;

        (bool l1Success, bytes memory l1Data) = L1_BLOCK_NUMBER_PRECOMPILE.staticcall("");
        if (!l1Success) revert PrecompileCallFailed(L1_BLOCK_NUMBER_PRECOMPILE);
        if (l1Data.length != 32) revert MalformedL1BlockNumberResponse(l1Data);
        uint256 l1Word = abi.decode(l1Data, (uint256));
        if (l1Word == 0 || l1Word > type(uint64).max) revert MalformedL1BlockNumberResponse(l1Data);
        // The value is explicitly bounded to uint64 immediately above.
        // forge-lint: disable-next-line(unsafe-typecast)
        l1BlockNumber = uint64(l1Word);

        emit HyperCoreActivationObserved(target, msg.sender, active, l1BlockNumber);
    }
}
