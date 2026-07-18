// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { CakeVault } from "../src/CakeVault.sol";
import { ICakeAccountingProvider } from "../src/interfaces/ICakeAccountingProvider.sol";
import { MockAccountingProvider } from "./mocks/MockAccountingProvider.sol";
import { MockUSDC } from "./mocks/MockUSDC.sol";

struct VmLog {
    bytes32[] topics;
    bytes data;
    address emitter;
}

interface Vm {
    function prank(address sender) external;
    function startPrank(address sender) external;
    function stopPrank() external;
    function expectRevert(bytes4 revertData) external;
    function expectRevert(bytes calldata revertData) external;
    function expectPartialRevert(bytes4 revertData) external;
    function warp(uint256 newTimestamp) external;
    function chainId(uint256 newChainId) external;
    function recordLogs() external;
    function getRecordedLogs() external returns (VmLog[] memory logs);
}

abstract contract CakeVaultTestBase {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    uint256 internal constant USDC = 1e6;
    uint256 internal constant CAKE = 1e18;

    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);
    address internal constant ATTACKER = address(0xBAD);
    address internal constant GUARDIAN = address(0x600D);
    address internal constant LIQUIDITY_MANAGER = address(0x1111);
    address internal constant REWARD_MANAGER = address(0x2222);

    MockUSDC internal usdc;
    MockAccountingProvider internal accounting;
    CakeVault internal vault;
    uint64 internal reportSequence;

    function setUp() public virtual {
        vm.warp(1_000_000);
        usdc = new MockUSDC(6);
        accounting = new MockAccountingProvider();
        vault = new CakeVault(
            address(usdc),
            accounting,
            address(this),
            GUARDIAN,
            LIQUIDITY_MANAGER,
            REWARD_MANAGER,
            defaultLimits()
        );

        usdc.mint(ALICE, 20_000_000 * USDC);
        usdc.mint(BOB, 20_000_000 * USDC);
        usdc.mint(ATTACKER, 20_000_000 * USDC);

        _approve(ALICE);
        _approve(BOB);
        _approve(ATTACKER);
        _report(0, true, false);
    }

    function defaultLimits() internal pure returns (CakeVault.Limits memory) {
        return CakeVault.Limits({
            depositCapAssets: 10_000_000 * USDC,
            minDepositAssets: 1,
            minWithdrawAssets: 1,
            minRequestShares: 1,
            instantWithdrawCapAssets: 10_000_000 * USDC,
            maxPendingRequestShares: 10_000_000 * CAKE,
            maxReportAge: 1 hours,
            maxRequestAge: 7 days,
            withdrawEpochDuration: 1 days
        });
    }

    function _approve(address account) internal {
        vm.prank(account);
        usdc.approve(address(vault), type(uint256).max);
    }

    function _deposit(address account, uint256 assets) internal returns (uint256 shares) {
        vm.prank(account);
        return vault.deposit(assets, account);
    }

    function _request(address account, uint256 shares, uint256 minAssets)
        internal
        returns (uint256 requestId)
    {
        vm.prank(account);
        return vault.requestRedeem(
            shares, account, account, minAssets, uint48(block.timestamp + 1 hours)
        );
    }

    function _report(uint256 remoteAssets, bool complete, bool inFlight) internal {
        _publishReport(remoteAssets, complete, inFlight);
        vault.checkpointAccounting();
    }

    function _publishReport(uint256 remoteAssets, bool complete, bool inFlight) internal {
        uint64 transferNonce = vault.activeLiquidityTransferNonce();
        uint256 receivedTransferAssets;
        if (transferNonce == 0) {
            transferNonce = vault.lastSettledLiquidityTransferNonce();
        } else if (complete && !inFlight) {
            receivedTransferAssets = vault.recognizedLiquidityTransferAssets();
        }
        _publishTransferReport(
            remoteAssets, receivedTransferAssets, transferNonce, complete, inFlight
        );
    }

    function _publishTransferReport(
        uint256 remoteAssets,
        uint256 receivedTransferAssets,
        uint64 transferNonce,
        bool complete,
        bool inFlight
    ) internal {
        unchecked {
            ++reportSequence;
        }
        accounting.setAccounting(
            ICakeAccountingProvider.Accounting({
                settledRemoteAssets: remoteAssets,
                receivedTransferAssets: receivedTransferAssets,
                sequence: reportSequence,
                coreBlock: reportSequence,
                transferNonce: transferNonce,
                observedAt: uint48(block.timestamp),
                complete: complete,
                transferInFlight: inFlight
            })
        );
    }

    function _status(uint256 requestId) internal view returns (CakeVault.RequestStatus status) {
        (,,,,,,,, status) = vault.withdrawalRequests(requestId);
    }

    function _claimable(uint256 requestId) internal view returns (uint256 claimableAssets) {
        (,,,,,, claimableAssets,,) = vault.withdrawalRequests(requestId);
    }

    function _remainingShares(uint256 requestId) internal view returns (uint256 remainingShares) {
        (,,, remainingShares,,,,,) = vault.withdrawalRequests(requestId);
    }

    function _remainingMinAssets(uint256 requestId)
        internal
        view
        returns (uint256 remainingMinAssets)
    {
        (,,,,, remainingMinAssets,,,) = vault.withdrawalRequests(requestId);
    }

    function _ceilDiv(uint256 numerator, uint256 denominator) internal pure returns (uint256) {
        return numerator == 0 ? 0 : (numerator - 1) / denominator + 1;
    }

    function _hasEvent(VmLog[] memory logs, bytes32 signature, address emitter)
        internal
        pure
        returns (bool)
    {
        for (uint256 i; i < logs.length; ++i) {
            if (
                logs[i].emitter == emitter && logs[i].topics.length != 0
                    && logs[i].topics[0] == signature
            ) return true;
        }
        return false;
    }

    function assertEq(uint256 actual, uint256 expected, string memory reason) internal pure {
        if (actual != expected) revert(reason);
    }

    function assertEq(address actual, address expected, string memory reason) internal pure {
        if (actual != expected) revert(reason);
    }

    function assertEq(
        CakeVault.RequestStatus actual,
        CakeVault.RequestStatus expected,
        string memory reason
    ) internal pure {
        if (actual != expected) revert(reason);
    }

    function assertTrue(bool condition, string memory reason) internal pure {
        if (!condition) revert(reason);
    }
}
