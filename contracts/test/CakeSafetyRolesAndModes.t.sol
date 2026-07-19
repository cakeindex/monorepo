// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { ICakeSafetyControls } from "../src/interfaces/ICakeSafetyControls.sol";
import { CakeSafetyControls } from "../src/security/CakeSafetyControls.sol";
import { CakeSafetyTestBase } from "./CakeSafetyTestBase.sol";

contract CakeSafetyRolesAndModesTest is CakeSafetyTestBase {
    function testInitialRolesAreSeparatedAndFeeRecipientHasNoAdminPower() public {
        bytes32 adminRole = safety.DEFAULT_ADMIN_ROLE();
        bytes32 managerRole = safety.MANAGER_ROLE();
        bytes32 keeperRole = safety.KEEPER_ROLE();
        bytes32 pauserRole = safety.PAUSER_ROLE();
        bytes32 feeRole = safety.FEE_RECIPIENT_ROLE();

        assertTrue(safety.hasRole(adminRole, ADMIN));
        assertTrue(safety.hasRole(managerRole, MANAGER));
        assertTrue(safety.hasRole(keeperRole, KEEPER));
        assertTrue(safety.hasRole(pauserRole, PAUSER));
        assertTrue(safety.hasRole(feeRole, FEE_RECIPIENT));

        assertFalse(safety.hasRole(managerRole, ADMIN));
        assertFalse(safety.hasRole(adminRole, MANAGER));
        assertFalse(safety.hasRole(pauserRole, KEEPER));
        assertFalse(safety.hasRole(keeperRole, PAUSER));
        assertFalse(safety.hasRole(adminRole, FEE_RECIPIENT));

        safety.checkFeeRecipient(FEE_RECIPIENT);
        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.MissingRole.selector, feeRole, ATTACKER));
        safety.checkFeeRecipient(ATTACKER);

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.MissingRole.selector, adminRole, FEE_RECIPIENT));
        vm.prank(FEE_RECIPIENT);
        safety.scheduleRoleGrant(keeperRole, NEW_KEEPER);
    }

    function testCompromisedOperationalRolesCannotCrossPrivilegeBoundaries() public {
        ICakeSafetyControls.RiskLimits memory limits = _stricterLimits();

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.MissingRole.selector, safety.MANAGER_ROLE(), KEEPER));
        vm.prank(KEEPER);
        safety.scheduleRiskLimits(limits);

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.MissingRole.selector, safety.PAUSER_ROLE(), MANAGER));
        vm.prank(MANAGER);
        safety.activateEmergencyMode(ICakeSafetyControls.Mode.WithdrawOnly);

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.MissingRole.selector, safety.MANAGER_ROLE(), PAUSER));
        vm.prank(PAUSER);
        safety.scheduleMarketCap(MARKET, 1_000 * USD);

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.MissingRole.selector, safety.KEEPER_ROLE(), ADMIN));
        vm.prank(ADMIN);
        safety.submitLimitOrder(_order(1, false));

        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.MissingRole.selector, safety.DEFAULT_ADMIN_ROLE(), KEEPER)
        );
        vm.prank(KEEPER);
        safety.beginDefaultAdminTransfer(ATTACKER);
    }

    function testOperationalRoleGrantIsDelayedAndHolderCanRenounce() public {
        bytes32 keeperRole = safety.KEEPER_ROLE();

        vm.prank(ADMIN);
        bytes32 operationId = safety.scheduleRoleGrant(keeperRole, NEW_KEEPER);
        uint48 validAfter = uint48(block.timestamp) + GOVERNANCE_DELAY;

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.OperationNotReady.selector, operationId, validAfter));
        vm.prank(ADMIN);
        safety.executeRoleGrant(operationId);

        vm.warp(validAfter);
        vm.prank(ADMIN);
        safety.executeRoleGrant(operationId);
        assertTrue(safety.hasRole(keeperRole, NEW_KEEPER));

        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.BadAccountConfirmation.selector, NEW_KEEPER, ATTACKER)
        );
        vm.prank(NEW_KEEPER);
        safety.renounceRole(keeperRole, ATTACKER);

        vm.prank(NEW_KEEPER);
        safety.renounceRole(keeperRole, NEW_KEEPER);
        assertFalse(safety.hasRole(keeperRole, NEW_KEEPER));

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.MissingRole.selector, keeperRole, NEW_KEEPER));
        vm.prank(NEW_KEEPER);
        safety.cancelOrderByOid(MARKET, 1);
    }

    function testAdminCanImmediatelyRevokeCompromisedKeeper() public {
        bytes32 keeperRole = safety.KEEPER_ROLE();
        vm.prank(ADMIN);
        safety.revokeRole(keeperRole, KEEPER);
        assertFalse(safety.hasRole(keeperRole, KEEPER));

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.MissingRole.selector, keeperRole, KEEPER));
        vm.prank(KEEPER);
        safety.cancelOrderByOid(MARKET, 1);
    }

    function testDefaultAdminTransferRequiresDelayAndAcceptanceByNominee() public {
        vm.prank(ADMIN);
        safety.beginDefaultAdminTransfer(NEW_ADMIN);
        uint48 validAfter = uint48(block.timestamp) + GOVERNANCE_DELAY;

        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.MissingRole.selector, safety.DEFAULT_ADMIN_ROLE(), ATTACKER)
        );
        vm.prank(ATTACKER);
        safety.acceptDefaultAdminTransfer();

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.OperationNotReady.selector, bytes32(0), validAfter));
        vm.prank(NEW_ADMIN);
        safety.acceptDefaultAdminTransfer();

        vm.warp(validAfter);
        vm.prank(NEW_ADMIN);
        safety.acceptDefaultAdminTransfer();

        assertEq(safety.defaultAdmin(), NEW_ADMIN);
        assertFalse(safety.hasRole(safety.DEFAULT_ADMIN_ROLE(), ADMIN));
        assertTrue(safety.hasRole(safety.DEFAULT_ADMIN_ROLE(), NEW_ADMIN));

        bytes32 keeperRole = safety.KEEPER_ROLE();
        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.MissingRole.selector, safety.DEFAULT_ADMIN_ROLE(), ADMIN)
        );
        vm.prank(ADMIN);
        safety.scheduleRoleGrant(keeperRole, NEW_KEEPER);
    }

    function testDefaultAdminRenunciationIsDelayedAndIrreversibleByFormerAdmin() public {
        vm.prank(ADMIN);
        safety.beginDefaultAdminTransfer(address(0));
        uint48 validAfter = uint48(block.timestamp) + GOVERNANCE_DELAY;

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.OperationNotReady.selector, bytes32(0), validAfter));
        vm.prank(ADMIN);
        safety.renounceDefaultAdmin();

        vm.warp(validAfter);
        vm.prank(ADMIN);
        safety.renounceDefaultAdmin();

        assertEq(safety.defaultAdmin(), address(0));
        assertFalse(safety.hasRole(safety.DEFAULT_ADMIN_ROLE(), ADMIN));

        bytes32 keeperRole = safety.KEEPER_ROLE();
        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.MissingRole.selector, safety.DEFAULT_ADMIN_ROLE(), ADMIN)
        );
        vm.prank(ADMIN);
        safety.revokeRole(keeperRole, KEEPER);
    }

    function testFeeRecipientTransferRequiresAdminNominationDelayAndAcceptance() public {
        vm.prank(ADMIN);
        safety.beginFeeRecipientTransfer(NEW_FEE_RECIPIENT);
        uint48 validAfter = uint48(block.timestamp) + GOVERNANCE_DELAY;

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.OperationNotReady.selector, bytes32(0), validAfter));
        vm.prank(NEW_FEE_RECIPIENT);
        safety.acceptFeeRecipientTransfer();

        vm.warp(validAfter);
        vm.prank(NEW_FEE_RECIPIENT);
        safety.acceptFeeRecipientTransfer();

        assertEq(safety.feeRecipient(), NEW_FEE_RECIPIENT);
        assertFalse(safety.hasRole(safety.FEE_RECIPIENT_ROLE(), FEE_RECIPIENT));
        assertTrue(safety.hasRole(safety.FEE_RECIPIENT_ROLE(), NEW_FEE_RECIPIENT));
        safety.checkFeeRecipient(NEW_FEE_RECIPIENT);
    }

    function testAdminAndFeeRecipientNominationsExpire() public {
        vm.prank(ADMIN);
        safety.beginDefaultAdminTransfer(NEW_ADMIN);
        uint48 adminExpiry = safety.pendingDefaultAdminExpiresAt();

        vm.prank(ADMIN);
        safety.beginFeeRecipientTransfer(NEW_FEE_RECIPIENT);
        uint48 feeExpiry = safety.pendingFeeRecipientExpiresAt();
        assertEq(adminExpiry, feeExpiry);

        vm.warp(uint256(adminExpiry) + 1);
        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.OperationExpired.selector, bytes32(0), adminExpiry));
        vm.prank(NEW_ADMIN);
        safety.acceptDefaultAdminTransfer();

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.OperationExpired.selector, bytes32(0), feeExpiry));
        vm.prank(NEW_FEE_RECIPIENT);
        safety.acceptFeeRecipientTransfer();
    }

    function testRiskLimitsNeedManagerProposalAdminExecutionAndDelay() public {
        ICakeSafetyControls.RiskLimits memory limits = _stricterLimits();

        vm.prank(MANAGER);
        bytes32 operationId = safety.scheduleRiskLimits(limits);
        uint48 validAfter = uint48(block.timestamp) + GOVERNANCE_DELAY;

        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.MissingRole.selector, safety.DEFAULT_ADMIN_ROLE(), MANAGER)
        );
        vm.prank(MANAGER);
        safety.executeRiskLimits(operationId);

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.OperationNotReady.selector, operationId, validAfter));
        vm.prank(ADMIN);
        safety.executeRiskLimits(operationId);

        vm.warp(validAfter);
        vm.prank(ADMIN);
        safety.executeRiskLimits(operationId);

        ICakeSafetyControls.RiskLimits memory actual = safety.riskLimits();
        assertEq(actual.maxDrawdownBps, limits.maxDrawdownBps);
        assertEq(actual.maxDailyLossBps, limits.maxDailyLossBps);
        assertEq(actual.minMarginBps, limits.minMarginBps);
        assertEq(actual.maxLeverageBps, limits.maxLeverageBps);
        assertEq(actual.maxGrossExposureUsd, limits.maxGrossExposureUsd);
        assertEq(actual.maxPriceAge, limits.maxPriceAge);
        assertEq(safety.riskLimitsVersion(), 2);
    }

    function testRevokingManagerInvalidatesItsPendingRiskAndMarketChanges() public {
        bytes32 managerRole = safety.MANAGER_ROLE();
        vm.prank(MANAGER);
        bytes32 riskOperationId = safety.scheduleRiskLimits(_stricterLimits());
        vm.prank(MANAGER);
        bytes32 capOperationId = safety.scheduleMarketCap(MARKET, 50_000 * USD);

        vm.prank(ADMIN);
        safety.revokeRole(managerRole, MANAGER);
        vm.warp(block.timestamp + GOVERNANCE_DELAY);

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.StaleOperation.selector, riskOperationId));
        vm.prank(ADMIN);
        safety.executeRiskLimits(riskOperationId);

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.StaleOperation.selector, capOperationId));
        vm.prank(ADMIN);
        safety.executeMarketCap(MARKET, capOperationId);

        assertEq(safety.riskLimitsVersion(), 1);
        assertEq(safety.marketCapUsd(MARKET), 0);
    }

    function testGovernanceDelayChangeUsesExistingDelayBeforeTakingEffect() public {
        uint48 newDelay = 2 hours;
        vm.prank(ADMIN);
        bytes32 operationId = safety.scheduleGovernanceDelay(newDelay);
        uint48 validAfter = uint48(block.timestamp) + GOVERNANCE_DELAY;

        vm.warp(validAfter - 1);
        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.OperationNotReady.selector, operationId, validAfter));
        vm.prank(ADMIN);
        safety.executeGovernanceDelay(operationId);

        vm.warp(validAfter);
        vm.prank(ADMIN);
        safety.executeGovernanceDelay(operationId);
        assertEq(safety.governanceDelay(), newDelay);

        bytes32 keeperRole = safety.KEEPER_ROLE();
        vm.prank(ADMIN);
        bytes32 roleOperationId = safety.scheduleRoleGrant(keeperRole, NEW_KEEPER);
        uint48 newValidAfter = validAfter + newDelay;
        vm.warp(uint256(validAfter) + GOVERNANCE_DELAY);
        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.OperationNotReady.selector, roleOperationId, newValidAfter)
        );
        vm.prank(ADMIN);
        safety.executeRoleGrant(roleOperationId);
    }

    function testNormalModePermitsDepositsTradingWithdrawalsAndSettlement() public {
        _enableMarket(1_000 * USD);
        safety.checkDepositAllowed();
        safety.checkWithdrawalAllowed();
        safety.checkSettlementAllowed();
        safety.settleLiability(1 * USD);
        assertEq(safety.settledLiabilityUsd(), 1 * USD);

        safety.setAssessment(_healthyIncreaseAssessment(keccak256("normal-plan")));
        vm.prank(KEEPER);
        safety.submitLimitOrder(_order(1, false));
        assertEq(writer.callCount(), 1);
    }

    function testDepositsPausedModeBlocksOnlyDeposits() public {
        _enableMarket(1_000 * USD);
        vm.prank(PAUSER);
        safety.activateEmergencyMode(ICakeSafetyControls.Mode.DepositsPaused);

        vm.expectRevert(
            abi.encodeWithSelector(
                CakeSafetyControls.DepositsArePaused.selector, ICakeSafetyControls.Mode.DepositsPaused
            )
        );
        safety.checkDepositAllowed();
        safety.checkWithdrawalAllowed();
        safety.checkSettlementAllowed();
        safety.settleLiability(2 * USD);
        assertEq(safety.settledLiabilityUsd(), 2 * USD);

        safety.setAssessment(_healthyIncreaseAssessment(keccak256("deposit-pause-plan")));
        vm.prank(KEEPER);
        safety.submitLimitOrder(_order(2, false));
        assertEq(writer.callCount(), 1);
    }

    function testTradingPausedModeAllowsDepositsCancellationsAndRiskReduction() public {
        _enableMarket(1_000 * USD);
        vm.prank(PAUSER);
        safety.activateEmergencyMode(ICakeSafetyControls.Mode.TradingPaused);

        safety.checkDepositAllowed();
        safety.checkWithdrawalAllowed();
        safety.checkSettlementAllowed();
        safety.settleLiability(3 * USD);
        assertEq(safety.settledLiabilityUsd(), 3 * USD);

        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.TradingIsPaused.selector, ICakeSafetyControls.Mode.TradingPaused)
        );
        vm.prank(KEEPER);
        safety.submitLimitOrder(_order(3, false));

        ICakeSafetyControls.RiskState memory distressed =
            _state(700 * USD, 2_000 * USD, 600 * USD, 1_100 * USD, 1_050 * USD, uint64(block.timestamp - 2 hours));
        ICakeSafetyControls.RiskState memory reduced = _state(
            distressed.equityUsd,
            1_500 * USD,
            500 * USD,
            distressed.highWaterMarkUsd,
            distressed.dayStartNavUsd,
            distressed.oldestPriceTimestamp
        );
        safety.setRiskState(distressed);
        safety.setAssessment(
            _assessment(keccak256("emergency-close"), distressed, reduced, 200 * USD, 50 * USD, _zeroReservation())
        );

        vm.prank(KEEPER);
        safety.submitLimitOrder(_order(4, true));
        vm.prank(KEEPER);
        safety.cancelOrderByOid(MARKET, 99);
        assertEq(writer.callCount(), 2);
    }

    function testWithdrawOnlyBlocksDepositsAndRiskIncreaseButNeverUserExitOrSettlement() public {
        _enableMarket(1_000 * USD);
        vm.prank(PAUSER);
        safety.activateEmergencyMode(ICakeSafetyControls.Mode.WithdrawOnly);

        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.DepositsArePaused.selector, ICakeSafetyControls.Mode.WithdrawOnly)
        );
        safety.checkDepositAllowed();

        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.TradingIsPaused.selector, ICakeSafetyControls.Mode.WithdrawOnly)
        );
        vm.prank(KEEPER);
        safety.submitLimitOrder(_order(5, false));

        safety.checkWithdrawalAllowed();
        safety.checkSettlementAllowed();
        safety.settleLiability(4 * USD);
        assertEq(safety.settledLiabilityUsd(), 4 * USD);
        vm.prank(KEEPER);
        safety.cancelOrderByCloid(MARKET, 123);
        assertEq(writer.callCount(), 1);
    }

    function testEmergencyEscalationIsImmediateButRecoveryIsDelayedAndRequiresHealthyRisk() public {
        vm.prank(PAUSER);
        safety.activateEmergencyMode(ICakeSafetyControls.Mode.WithdrawOnly);
        assertEq(uint256(safety.mode()), uint256(ICakeSafetyControls.Mode.WithdrawOnly));
        assertEq(safety.modeEpoch(), 1);

        vm.prank(ADMIN);
        bytes32 operationId = safety.scheduleModeRecovery(ICakeSafetyControls.Mode.Normal);
        uint48 validAfter = uint48(block.timestamp) + GOVERNANCE_DELAY;

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.OperationNotReady.selector, operationId, validAfter));
        vm.prank(ADMIN);
        safety.executeModeRecovery(operationId);

        vm.warp(validAfter);
        safety.setRiskState(_state(700 * USD, 0, 0, 1_000 * USD, 700 * USD, uint64(block.timestamp)));
        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.RiskMaximumExceeded.selector, METRIC_DRAWDOWN, 3_000, 2_000)
        );
        vm.prank(ADMIN);
        safety.executeModeRecovery(operationId);

        safety.setRiskState(_healthyState());
        vm.prank(ADMIN);
        safety.executeModeRecovery(operationId);
        assertEq(uint256(safety.mode()), uint256(ICakeSafetyControls.Mode.Normal));
        safety.checkDepositAllowed();
        safety.checkSettlementAllowed();
    }

    function testEmergencyEscalationCancelsPendingRecoveryAndForbidsIncomparableTransition() public {
        vm.prank(PAUSER);
        safety.activateEmergencyMode(ICakeSafetyControls.Mode.DepositsPaused);

        vm.expectRevert(
            abi.encodeWithSelector(
                CakeSafetyControls.InvalidModeTransition.selector,
                ICakeSafetyControls.Mode.DepositsPaused,
                ICakeSafetyControls.Mode.TradingPaused
            )
        );
        vm.prank(PAUSER);
        safety.activateEmergencyMode(ICakeSafetyControls.Mode.TradingPaused);

        vm.prank(ADMIN);
        bytes32 operationId = safety.scheduleModeRecovery(ICakeSafetyControls.Mode.Normal);

        vm.prank(PAUSER);
        safety.activateEmergencyMode(ICakeSafetyControls.Mode.WithdrawOnly);
        vm.warp(block.timestamp + GOVERNANCE_DELAY);

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.UnknownOperation.selector, operationId));
        vm.prank(ADMIN);
        safety.executeModeRecovery(operationId);
        assertEq(uint256(safety.mode()), uint256(ICakeSafetyControls.Mode.WithdrawOnly));
    }
}
