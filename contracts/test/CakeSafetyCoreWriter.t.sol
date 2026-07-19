// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { ICakeSafetyControls } from "../src/interfaces/ICakeSafetyControls.sol";
import { CakeSafetyControls } from "../src/security/CakeSafetyControls.sol";
import { CakeSafetyTestBase } from "./CakeSafetyTestBase.sol";

contract CakeSafetyCoreWriterTest is CakeSafetyTestBase {
    function testTypedActionsUseExactEncodingAndOnlyFixedCoreWriter() public {
        _enableMarket(1_000 * USD);
        ICakeSafetyControls.LimitOrder memory order = _order(101, false);
        bytes memory expectedOrderAction = bytes.concat(
            bytes1(uint8(1)),
            bytes3(uint24(1)),
            abi.encode(order.asset, order.isBuy, order.limitPx, order.size, order.reduceOnly, order.tif, order.cloid)
        );
        assertEq(safety.encodeLimitOrder(order), expectedOrderAction);

        bytes32 authorizationId = keccak256("typed-order-plan");
        safety.setAssessment(_healthyIncreaseAssessment(authorizationId));
        vm.prank(KEEPER);
        bytes32 orderActionKey = safety.submitLimitOrder(order);

        assertEq(orderActionKey, keccak256(expectedOrderAction));
        assertEq(writer.callCount(), 1);
        assertEq(writer.lastSender(), address(safety));
        assertEq(writer.lastAction(), expectedOrderAction);
        assertEq(safety.authorizationActionKey(authorizationId), orderActionKey);
        assertEq(safety.cloidActionKey(order.cloid), orderActionKey);

        uint64 oid = 404;
        bytes memory expectedOidCancel = bytes.concat(bytes1(uint8(1)), bytes3(uint24(10)), abi.encode(MARKET, oid));
        vm.prank(KEEPER);
        bytes32 oidActionKey = safety.cancelOrderByOid(MARKET, oid);
        assertEq(oidActionKey, keccak256(expectedOidCancel));
        assertEq(writer.actionAt(1), expectedOidCancel);

        uint128 cloid = 505;
        bytes memory expectedCloidCancel = bytes.concat(bytes1(uint8(1)), bytes3(uint24(11)), abi.encode(MARKET, cloid));
        vm.prank(PAUSER);
        bytes32 cloidActionKey = safety.cancelOrderByCloid(MARKET, cloid);
        assertEq(cloidActionKey, keccak256(expectedCloidCancel));
        assertEq(writer.actionAt(2), expectedCloidCancel);
        assertEq(writer.callCount(), 3);

        bytes memory inventedAction = hex"01000002deadbeef";
        vm.prank(KEEPER);
        (bool success,) = address(safety).call(abi.encodeWithSignature("sendRawAction(bytes)", inventedAction));
        assertFalse(success);
        assertEq(writer.callCount(), 3);
    }

    function testInvalidOrRestingRiskIncreaseOrdersNeverReachCoreWriter() public {
        ICakeSafetyControls.LimitOrder memory order = _order(201, false);
        vm.startPrank(KEEPER);

        order.limitPx = 0;
        vm.expectRevert(CakeSafetyControls.InvalidCoreWriterAction.selector);
        safety.submitLimitOrder(order);
        order.limitPx = 50_000;

        order.size = 0;
        vm.expectRevert(CakeSafetyControls.InvalidCoreWriterAction.selector);
        safety.submitLimitOrder(order);
        order.size = 2_000;

        order.cloid = 0;
        vm.expectRevert(CakeSafetyControls.InvalidCoreWriterAction.selector);
        safety.submitLimitOrder(order);
        order.cloid = 201;

        order.tif = 0;
        vm.expectRevert(CakeSafetyControls.InvalidCoreWriterAction.selector);
        safety.submitLimitOrder(order);

        order.tif = 4;
        vm.expectRevert(CakeSafetyControls.InvalidCoreWriterAction.selector);
        safety.submitLimitOrder(order);

        order.tif = 1;
        vm.expectRevert(CakeSafetyControls.InvalidCoreWriterAction.selector);
        safety.submitLimitOrder(order);

        order.tif = 2;
        vm.expectRevert(CakeSafetyControls.InvalidCoreWriterAction.selector);
        safety.submitLimitOrder(order);
        vm.stopPrank();

        assertEq(writer.callCount(), 0);
    }

    function testCompromisedKeeperCannotForgeAssessmentOrAuthorization() public {
        _enableMarket(1_000 * USD);
        ICakeSafetyControls.LimitOrder memory order = _order(301, false);
        bytes32 actionKey = keccak256(safety.encodeLimitOrder(order));
        ICakeSafetyControls.ActionAssessment memory assessment = _healthyIncreaseAssessment(bytes32(0));

        safety.setAssessment(assessment);
        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.UnauthorisedCoreWriterAction.selector, actionKey));
        vm.prank(KEEPER);
        safety.submitLimitOrder(order);

        assessment = _healthyIncreaseAssessment(keccak256("wrong-market"));
        assessment.market = MARKET + 1;
        safety.setAssessment(assessment);
        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.InvalidRiskAssessment.selector, actionKey));
        vm.prank(KEEPER);
        safety.submitLimitOrder(order);

        assessment = _healthyIncreaseAssessment(keccak256("stale-current"));
        ICakeSafetyControls.RiskState memory changed = _healthyState();
        changed.equityUsd -= 1;
        safety.setRiskState(changed);
        safety.setAssessment(assessment);
        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.InvalidRiskAssessment.selector, actionKey));
        vm.prank(KEEPER);
        safety.submitLimitOrder(order);

        safety.setRiskState(_healthyState());
        assessment = _healthyIncreaseAssessment(keccak256("bad-anchor"));
        assessment.projected.highWaterMarkUsd += 1;
        safety.setAssessment(assessment);
        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.InvalidRiskAssessment.selector, actionKey));
        vm.prank(KEEPER);
        safety.submitLimitOrder(order);

        assertEq(writer.callCount(), 0);
    }

    function testKeeperCancellationNeedsUniqueAuthorizationButPauserBypassesInEmergency() public {
        uint64 oid = 600;
        bytes memory encodedAction = bytes.concat(bytes1(uint8(1)), bytes3(uint24(10)), abi.encode(MARKET, oid));
        bytes32 actionKey = keccak256(encodedAction);

        safety.setDenyCancellation(true);
        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.UnauthorisedCoreWriterAction.selector, actionKey));
        vm.prank(KEEPER);
        safety.cancelOrderByOid(MARKET, oid);

        vm.prank(PAUSER);
        safety.cancelOrderByOid(MARKET, oid);
        assertEq(writer.callCount(), 1);

        safety.setDenyCancellation(false);
        uint64 keeperOid = 601;
        vm.prank(KEEPER);
        bytes32 firstKey = safety.cancelOrderByOid(MARKET, keeperOid);
        bytes32 authorizationId = keccak256(
            abi.encode(
                "CANCELLATION_AUTH",
                uint24(10),
                MARKET,
                uint128(keeperOid),
                bytes.concat(bytes1(uint8(1)), bytes3(uint24(10)), abi.encode(MARKET, keeperOid))
            )
        );
        assertEq(safety.authorizationActionKey(authorizationId), firstKey);

        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.AuthorizationAlreadyUsed.selector, authorizationId, firstKey)
        );
        vm.prank(KEEPER);
        safety.cancelOrderByOid(MARKET, keeperOid);
        assertEq(writer.callCount(), 2);
    }

    function testPauserCanCloseAfterKeeperRevocationButCannotIncreaseRisk() public {
        _enableMarket(1_000 * USD);
        bytes32 keeperRole = safety.KEEPER_ROLE();
        vm.prank(ADMIN);
        safety.revokeRole(keeperRole, KEEPER);

        vm.prank(PAUSER);
        safety.activateEmergencyMode(ICakeSafetyControls.Mode.WithdrawOnly);

        ICakeSafetyControls.RiskState memory distressed =
            _state(700 * USD, 2_000 * USD, 600 * USD, 1_100 * USD, 1_050 * USD, uint64(block.timestamp - 2 hours));
        ICakeSafetyControls.RiskState memory reduced = _state(
            distressed.equityUsd,
            1_000 * USD,
            400 * USD,
            distressed.highWaterMarkUsd,
            distressed.dayStartNavUsd,
            distressed.oldestPriceTimestamp
        );
        safety.setRiskState(distressed);
        safety.setAssessment(
            _assessment(
                keccak256("pauser-emergency-close"), distressed, reduced, 200 * USD, 50 * USD, _zeroReservation()
            )
        );

        vm.prank(PAUSER);
        safety.submitLimitOrder(_order(701, true));
        assertEq(writer.callCount(), 1);

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.MissingRole.selector, keeperRole, PAUSER));
        vm.prank(PAUSER);
        safety.submitLimitOrder(_order(702, false));
    }

    function testAuthorizationAndCloidRemainSingleUseAfterReconciliation() public {
        _enableMarket(1_000 * USD);
        bytes32 authorizationId = keccak256("single-use-plan");
        ICakeSafetyControls.LimitOrder memory firstOrder = _order(801, false);
        safety.setAssessment(_healthyIncreaseAssessment(authorizationId));
        vm.prank(KEEPER);
        bytes32 firstKey = safety.submitLimitOrder(firstOrder);

        safety.setFinalized(firstKey, true);
        safety.reconcileCoreWriterAction(firstKey);

        ICakeSafetyControls.LimitOrder memory secondOrder = _order(802, false);
        safety.setAssessment(_healthyIncreaseAssessment(authorizationId));
        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.AuthorizationAlreadyUsed.selector, authorizationId, firstKey)
        );
        vm.prank(KEEPER);
        safety.submitLimitOrder(secondOrder);

        secondOrder.cloid = firstOrder.cloid;
        secondOrder.limitPx += 1;
        bytes32 secondKey = keccak256(safety.encodeLimitOrder(secondOrder));
        safety.setAssessment(_healthyIncreaseAssessment(keccak256("fresh-plan-same-cloid")));
        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.CloidAlreadyUsed.selector, firstOrder.cloid, firstKey)
        );
        vm.prank(KEEPER);
        safety.submitLimitOrder(secondOrder);

        assertFalse(secondKey == firstKey);
        assertEq(writer.callCount(), 1);
    }

    function testPendingReservationsAggregateAndReleaseOnlyAfterFinalityProof() public {
        _enableMarket(1_000 * USD);
        ICakeSafetyControls.RiskState memory current = _healthyState();
        safety.setRiskState(current);

        ICakeSafetyControls.RiskState memory firstProjected = _state(
            995 * USD,
            2_100 * USD,
            420 * USD,
            current.highWaterMarkUsd,
            current.dayStartNavUsd,
            current.oldestPriceTimestamp
        );
        ICakeSafetyControls.RiskReservation memory firstAmounts =
            _requiredReservation(current, firstProjected, 100 * USD, 250 * USD);
        bytes32 firstAuthorization = keccak256("aggregate-plan-one");
        safety.setAssessment(
            _assessment(firstAuthorization, current, firstProjected, 100 * USD, 250 * USD, firstAmounts)
        );
        ICakeSafetyControls.LimitOrder memory firstOrder = _order(901, false);
        vm.roll(200);
        vm.prank(KEEPER);
        bytes32 firstKey = safety.submitLimitOrder(firstOrder);

        ICakeSafetyControls.RiskState memory secondProjected = _state(
            990 * USD,
            2_200 * USD,
            430 * USD,
            current.highWaterMarkUsd,
            current.dayStartNavUsd,
            current.oldestPriceTimestamp
        );
        ICakeSafetyControls.RiskReservation memory secondAmounts =
            _requiredReservation(current, secondProjected, 100 * USD, 600 * USD);
        bytes32 secondAuthorization = keccak256("aggregate-plan-two");
        safety.setAssessment(
            _assessment(secondAuthorization, current, secondProjected, 100 * USD, 600 * USD, secondAmounts)
        );
        ICakeSafetyControls.LimitOrder memory secondOrder = _order(902, false);
        vm.roll(201);
        vm.prank(KEEPER);
        bytes32 secondKey = safety.submitLimitOrder(secondOrder);

        assertEq(safety.reservedGrossExposureUsd(), firstAmounts.grossExposureUsd + secondAmounts.grossExposureUsd);
        assertEq(
            safety.reservedMarginRequirementUsd(),
            firstAmounts.marginRequirementUsd + secondAmounts.marginRequirementUsd
        );
        assertEq(safety.reservedLossUsd(), firstAmounts.lossUsd + secondAmounts.lossUsd);
        assertEq(
            safety.reservedMarketExposureUsd(MARKET), firstAmounts.marketExposureUsd + secondAmounts.marketExposureUsd
        );

        ICakeSafetyControls.PendingReservation memory firstPending = safety.pendingReservation(firstKey);
        assertEq(firstPending.market, MARKET);
        assertEq(firstPending.submittedAtEvmBlock, 200);
        assertEq(firstPending.cloid, firstOrder.cloid);
        assertEq(firstPending.authorizationId, firstAuthorization);
        _assertReservation(firstPending.amounts, firstAmounts);

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.ActionNotFinalized.selector, firstKey));
        vm.prank(ATTACKER);
        safety.reconcileCoreWriterAction(firstKey);

        safety.setFinalized(firstKey, true);
        vm.prank(ATTACKER);
        safety.reconcileCoreWriterAction(firstKey);
        assertEq(safety.reservedGrossExposureUsd(), secondAmounts.grossExposureUsd);
        assertEq(safety.reservedMarginRequirementUsd(), secondAmounts.marginRequirementUsd);
        assertEq(safety.reservedLossUsd(), secondAmounts.lossUsd);
        assertEq(safety.reservedMarketExposureUsd(MARKET), secondAmounts.marketExposureUsd);

        vm.expectRevert(abi.encodeWithSelector(CakeSafetyControls.PendingActionNotFound.selector, firstKey));
        safety.pendingReservation(firstKey);

        safety.setFinalized(secondKey, true);
        safety.reconcileCoreWriterAction(secondKey);
        assertEq(safety.reservedGrossExposureUsd(), 0);
        assertEq(safety.reservedMarginRequirementUsd(), 0);
        assertEq(safety.reservedLossUsd(), 0);
        assertEq(safety.reservedMarketExposureUsd(MARKET), 0);
    }

    function testExistingPendingReservationBlocksOtherwiseSafeSecondAction() public {
        _enableMarket(10_000 * USD);
        ICakeSafetyControls.RiskState memory current =
            _state(1_000 * USD, 2_000 * USD, 400 * USD, 1_000 * USD, 1_000 * USD, uint64(block.timestamp));
        safety.setRiskState(current);

        ICakeSafetyControls.RiskState memory firstProjected = _state(
            1_000 * USD,
            2_100 * USD,
            400 * USD,
            current.highWaterMarkUsd,
            current.dayStartNavUsd,
            current.oldestPriceTimestamp
        );
        ICakeSafetyControls.RiskReservation memory firstAmounts = ICakeSafetyControls.RiskReservation({
            grossExposureUsd: 800 * USD, marginRequirementUsd: 0, lossUsd: 0, marketExposureUsd: 100 * USD
        });
        safety.setAssessment(
            _assessment(keccak256("large-reservation-one"), current, firstProjected, 100 * USD, 200 * USD, firstAmounts)
        );
        vm.prank(KEEPER);
        safety.submitLimitOrder(_order(1_001, false));

        ICakeSafetyControls.RiskState memory secondProjected = _state(
            1_000 * USD,
            2_300 * USD,
            400 * USD,
            current.highWaterMarkUsd,
            current.dayStartNavUsd,
            current.oldestPriceTimestamp
        );
        ICakeSafetyControls.RiskReservation memory secondAmounts = ICakeSafetyControls.RiskReservation({
            grossExposureUsd: 300 * USD, marginRequirementUsd: 0, lossUsd: 0, marketExposureUsd: 100 * USD
        });
        safety.setAssessment(
            _assessment(
                keccak256("large-reservation-two"), current, secondProjected, 100 * USD, 200 * USD, secondAmounts
            )
        );

        vm.expectRevert(
            abi.encodeWithSelector(CakeSafetyControls.RiskMaximumExceeded.selector, METRIC_LEVERAGE, 31_000, 30_000)
        );
        vm.prank(KEEPER);
        safety.submitLimitOrder(_order(1_002, false));

        assertEq(writer.callCount(), 1);
        assertEq(safety.reservedGrossExposureUsd(), 800 * USD);
        assertEq(safety.reservedMarketExposureUsd(MARKET), 100 * USD);
    }

    function testAdminHasNoGenericAssetSeizureOrCoreWriterSurface() public {
        vm.prank(ADMIN);
        (bool sweepSuccess,) = address(safety).call(abi.encodeWithSignature("sweep(address,uint256)", ADMIN, 1));
        assertFalse(sweepSuccess);

        vm.prank(ADMIN);
        (bool rawWriterSuccess,) = address(safety).call(abi.encodeWithSignature("sendRawAction(bytes)", hex"01000001"));
        assertFalse(rawWriterSuccess);
        assertEq(writer.callCount(), 0);
    }

    function _assertReservation(
        ICakeSafetyControls.RiskReservation memory actual,
        ICakeSafetyControls.RiskReservation memory expected
    ) private pure {
        assertEq(actual.grossExposureUsd, expected.grossExposureUsd);
        assertEq(actual.marginRequirementUsd, expected.marginRequirementUsd);
        assertEq(actual.lossUsd, expected.lossUsd);
        assertEq(actual.marketExposureUsd, expected.marketExposureUsd);
    }
}
