// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { CanonicalDeploymentAssets } from "../script/deploy/CanonicalDeploymentAssets.sol";
import { DeploymentTypes } from "../script/deploy/DeploymentTypes.sol";
import { DeterministicDeployment } from "../script/deploy/DeterministicDeployment.sol";
import { NetworkConfiguration } from "../script/deploy/NetworkConfiguration.sol";
import { ICoreWriterRebalancerSmoke } from "../script/deploy/interfaces/ICakeSmoke.sol";
import { TestBase } from "./TestBase.sol";
import { MockAssetRegistry, MockCakeProtocol, MockUSDC } from "./mocks/MockCakeProtocol.sol";
import { MockDeterministicFactory } from "./mocks/MockDeterministicFactory.sol";

contract LocalDeploymentSmokeTest is TestBase {
    address private constant ADMIN = address(0xA11CE);
    address private constant MANAGER = address(0xB055);
    address private constant KEEPER = address(0xC0FFEE);
    address private constant PAUSER = address(0xD00D);
    address private constant FEE_RECIPIENT = address(0xFEE);
    address private constant INVESTOR = address(0xCAFE);

    uint48 private constant REBALANCE_COOLDOWN = 1 days;
    uint48 private constant WITHDRAWAL_COOLDOWN = 1 days;

    function testLocalDeterministicDryRunAndFullPostDeploySmoke() external {
        MockDeterministicFactory factory = new MockDeterministicFactory();
        MockUSDC usdc = new MockUSDC();

        bytes32 registrySalt = keccak256(abi.encode("CAKE_ASSET_REGISTRY_V1", block.chainid));
        bytes memory registryInitCode = abi.encodePacked(type(MockAssetRegistry).creationCode, abi.encode(ADMIN));
        (address registryAddress, bool registryCreated) =
            DeterministicDeployment.deployIfAbsent(address(factory), registrySalt, registryInitCode);
        assertTrue(registryCreated, "registry dry run did not deploy");
        assertEq(MockAssetRegistry(registryAddress).assetCount(), 68, "registry did not commit all assets");
        assertEq(
            MockAssetRegistry(registryAddress).manifestRoot(),
            CanonicalDeploymentAssets.MANIFEST_ROOT,
            "registry manifest mismatch"
        );

        DeploymentTypes.VaultConfig memory config = _vaultConfig(address(usdc), registryAddress);
        bytes32 vaultSalt = keccak256(abi.encode("CAKE_VAULT_V1", block.chainid));
        bytes memory vaultInitCode = abi.encodePacked(type(MockCakeProtocol).creationCode, abi.encode(config));
        address predicted = DeterministicDeployment.predict(address(factory), vaultSalt, keccak256(vaultInitCode));
        (address vaultAddress, bool vaultCreated) =
            DeterministicDeployment.deployIfAbsent(address(factory), vaultSalt, vaultInitCode);
        assertTrue(vaultCreated, "vault dry run did not deploy");
        assertEq(vaultAddress, predicted, "vault prediction mismatch");

        MockCakeProtocol vault = MockCakeProtocol(vaultAddress);
        assertEq(vault.asset(), address(usdc), "wrong accounting asset");
        assertEq(vault.assetRegistry(), registryAddress, "wrong asset registry");
        assertEq(vault.deploymentConfigHash(), DeploymentTypes.hashVaultConfig(config), "config hash mismatch");

        _smokeDepositAccountingAndVote(usdc, vault);
        _smokeControlledRebalance(vault);
        _smokeWithdrawalAndClaim(usdc, vault);

        (address sameVault, bool createdAgain) =
            DeterministicDeployment.deployIfAbsent(address(factory), vaultSalt, vaultInitCode);
        assertEq(sameVault, vaultAddress, "repeat dry run resolved a different vault");
        assertFalse(createdAgain, "repeat dry run redeployed vault");
    }

    function _smokeDepositAccountingAndVote(MockUSDC usdc, MockCakeProtocol vault) private {
        usdc.mint(INVESTOR, 1_000_000_000);
        vm.prank(INVESTOR);
        usdc.approve(address(vault), 600_000_000);
        vm.prank(INVESTOR);
        uint256 shares = vault.deposit(600_000_000, INVESTOR);

        assertEq(shares, 600_000_000, "unexpected initial shares");
        assertEq(vault.balanceOf(INVESTOR), shares, "share balance mismatch");
        assertEq(vault.totalAssets(), 600_000_000, "asset accounting mismatch");
        assertEq(vault.convertToAssets(shares), 600_000_000, "share conversion mismatch");

        vm.prank(INVESTOR);
        vault.castLayerVote(7, 2, 750);
        assertEq(int256(vault.layerVotes(7, INVESTOR, 2)), 750, "vote was not recorded");
    }

    function _smokeControlledRebalance(MockCakeProtocol vault) private {
        ICoreWriterRebalancerSmoke.LegInput[] memory legs = new ICoreWriterRebalancerSmoke.LegInput[](2);
        legs[0] =
            ICoreWriterRebalancerSmoke.LegInput({ asset: 110_090, targetSzi: 10, maxOrderSzi: 5, toleranceSzi: 1 });
        legs[1] =
            ICoreWriterRebalancerSmoke.LegInput({ asset: 110_049, targetSzi: -5, maxOrderSzi: 5, toleranceSzi: 1 });
        ICoreWriterRebalancerSmoke.CancellationInput[] memory cancellations =
            new ICoreWriterRebalancerSmoke.CancellationInput[](1);
        cancellations[0] = ICoreWriterRebalancerSmoke.CancellationInput({ asset: 110_090, cloid: 123 });
        ICoreWriterRebalancerSmoke.RebalancePlan memory plan = ICoreWriterRebalancerSmoke.RebalancePlan({
            deadline: uint64(block.timestamp + 1 hours),
            retryDelayL1Blocks: 2,
            maxSlippageBps: 100,
            maxAttempts: 3,
            confirmationL1Blocks: 2,
            legs: legs,
            cancellations: cancellations
        });

        vm.prank(MANAGER);
        vault.startRebalance(plan);
        assertTrue(vault.isRebalanceActive(), "rebalance did not become active");
        assertEq(uint256(vault.phase()), 1, "rebalance did not start with cancellations");
        assertEq(vault.lastRebalanceLegCount(), 2, "rebalance legs changed");

        vm.expectRevert(abi.encodeWithSelector(MockCakeProtocol.Unauthorized.selector, address(this)));
        vault.advanceRebalance(1);

        vm.prank(KEEPER);
        vault.advanceRebalance(1);
        assertEq(uint256(vault.phase()), 2, "rebalance did not reach order placement");
        vm.prank(KEEPER);
        vault.advanceRebalance(1);
        assertEq(uint256(vault.phase()), 3, "rebalance did not reach confirmation");
        vm.prank(KEEPER);
        vault.advanceRebalance(1);
        assertEq(uint256(vault.phase()), 11, "rebalance did not reach completed");
        assertFalse(vault.isRebalanceActive(), "rebalance remained active after confirmation");
        assertEq(uint256(vault.lastCompletedEpoch()), 1, "completed epoch was not recorded");

        plan.deadline = uint64(block.timestamp + 1 hours);
        vm.expectRevert(
            abi.encodeWithSelector(
                MockCakeProtocol.RebalanceCooldownActive.selector, block.timestamp + REBALANCE_COOLDOWN
            )
        );
        vm.prank(MANAGER);
        vault.startRebalance(plan);
    }

    function _smokeWithdrawalAndClaim(MockUSDC usdc, MockCakeProtocol vault) private {
        uint256 requestId = vault.nextRequestId();
        uint48 deadline = uint48(block.timestamp + WITHDRAWAL_COOLDOWN + 1 days);
        vm.prank(INVESTOR);
        uint256 returnedRequestId = vault.requestRedeem(200_000_000, INVESTOR, INVESTOR, 199_000_000, deadline);
        assertEq(returnedRequestId, requestId, "withdrawal request id changed");
        assertEq(vault.balanceOf(INVESTOR), 400_000_000, "requested shares not escrowed");

        (
            address owner,
            address receiver,
            uint256 requestedShares,
            uint256 remainingShares,
            uint256 minAssets,,,
            uint48 storedDeadline,
            uint8 status
        ) = vault.withdrawalRequests(requestId);
        assertEq(owner, INVESTOR, "withdrawal owner mismatch");
        assertEq(receiver, INVESTOR, "withdrawal receiver mismatch");
        assertEq(requestedShares, 200_000_000, "withdrawal shares mismatch");
        assertEq(remainingShares, requestedShares, "withdrawal remaining shares mismatch");
        assertEq(minAssets, 199_000_000, "withdrawal slippage floor mismatch");
        assertEq(uint256(storedDeadline), deadline, "withdrawal deadline mismatch");
        assertEq(uint256(status), 1, "withdrawal is not pending");

        vm.expectRevert(
            abi.encodeWithSelector(
                MockCakeProtocol.WithdrawalCooldownActive.selector, block.timestamp + WITHDRAWAL_COOLDOWN
            )
        );
        vm.prank(INVESTOR);
        vault.claimWithdrawal(requestId);

        vm.warp(block.timestamp + WITHDRAWAL_COOLDOWN);
        vm.prank(INVESTOR);
        uint256 claimedAssets = vault.claimWithdrawal(requestId);
        assertEq(claimedAssets, 200_000_000, "claim assets mismatch");
        assertEq(usdc.balanceOf(INVESTOR), 600_000_000, "claim was not transferred");
        assertEq(vault.totalAssets(), 400_000_000, "post-claim total assets mismatch");
        assertEq(vault.convertToAssets(vault.balanceOf(INVESTOR)), 400_000_000, "post-claim accounting mismatch");

        (,,,, uint256 finalRemainingShares,, uint256 claimableAssets,, uint8 finalStatus) =
            _compactRequest(vault, requestId);
        assertEq(finalRemainingShares, 0, "claimed request retained shares");
        assertEq(claimableAssets, claimedAssets, "claim evidence mismatch");
        assertEq(uint256(finalStatus), 2, "withdrawal was not marked claimed");
    }

    function _compactRequest(MockCakeProtocol vault, uint256 requestId)
        private
        view
        returns (
            address owner,
            address receiver,
            uint256 shares,
            uint256 minAssets,
            uint256 remainingShares,
            uint256 remainingMinAssets,
            uint256 claimableAssets,
            uint48 deadline,
            uint8 status
        )
    {
        // Split across two reads: destructuring all nine members at once exceeds the stack
        // depth limit under the repository-wide non-via-IR profile.
        (owner, receiver, shares, remainingShares,,,,,) = vault.withdrawalRequests(requestId);
        (,,,, minAssets, remainingMinAssets, claimableAssets, deadline, status) =
            vault.withdrawalRequests(requestId);
    }

    function _vaultConfig(address usdc, address registry)
        private
        pure
        returns (DeploymentTypes.VaultConfig memory config)
    {
        NetworkConfiguration.Network memory testnet = NetworkConfiguration.testnet();
        config = DeploymentTypes.VaultConfig({
            asset: usdc,
            assetRegistry: registry,
            roles: DeploymentTypes.Roles({
                admin: ADMIN, manager: MANAGER, keeper: KEEPER, pauser: PAUSER, feeRecipient: FEE_RECIPIENT
            }),
            governanceDelaySeconds: testnet.governanceDelaySeconds,
            rebalanceCooldownSeconds: testnet.rebalanceCooldownSeconds,
            withdrawalCooldownSeconds: testnet.withdrawalCooldownSeconds,
            initialMode: testnet.initialMode,
            riskLimits: testnet.riskLimits,
            defaultMarketCapUsd: testnet.defaultMarketCapUsd
        });
    }
}
