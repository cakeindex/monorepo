// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FeeAndRewardAccounting, CakeFullMath} from "../../src/fees/FeeAndRewardAccounting.sol";

interface Vm {
    function warp(uint256 newTimestamp) external;
    function prank(address sender) external;
    function startPrank(address sender) external;
    function stopPrank() external;
    function expectRevert(bytes4 revertData) external;
    function expectRevert(bytes calldata revertData) external;
    function assume(bool condition) external;
}

abstract contract TestBase {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    error AssertionFailed();
    error AssertionEqFailed(uint256 left, uint256 right);
    error AssertionAddressEqFailed(address left, address right);
    error AssertionLeFailed(uint256 left, uint256 right);
    error AssertionGtFailed(uint256 left, uint256 right);

    function assertTrue(bool condition) internal pure {
        if (!condition) revert AssertionFailed();
    }

    function assertFalse(bool condition) internal pure {
        if (condition) revert AssertionFailed();
    }

    function assertEq(uint256 left, uint256 right) internal pure {
        if (left != right) revert AssertionEqFailed(left, right);
    }

    function assertEq(address left, address right) internal pure {
        if (left != right) revert AssertionAddressEqFailed(left, right);
    }

    function assertLe(uint256 left, uint256 right) internal pure {
        if (left > right) revert AssertionLeFailed(left, right);
    }

    function assertGt(uint256 left, uint256 right) internal pure {
        if (left <= right) revert AssertionGtFailed(left, right);
    }

    function bound(uint256 value, uint256 minimum, uint256 maximum) internal pure returns (uint256) {
        if (minimum > maximum) revert AssertionFailed();
        uint256 size = maximum - minimum;
        if (size == type(uint256).max) return value;
        return minimum + (value % (size + 1));
    }
}

contract MockRewardToken {
    string public constant name = "Mock Reward";
    string public constant symbol = "RWD";
    uint8 public constant decimals = 18;

    uint256 public totalSupply;
    mapping(address account => uint256 amount) public balanceOf;
    mapping(address owner => mapping(address spender => uint256 amount)) public allowance;

    bool public returnFalse;
    bool public callbackEnabled;
    bool public callbackSucceeded;
    bool public inboundMutationEnabled;
    bool public inboundMutationSucceeded;
    bool private _inCallback;
    address public callbackTarget;

    function mint(address to, uint256 amount) external {
        totalSupply += amount;
        balanceOf[to] += amount;
    }

    function burn(address from, uint256 amount) external {
        balanceOf[from] -= amount;
        totalSupply -= amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        if (returnFalse) return false;
        _transfer(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        if (returnFalse) return false;
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - amount;
        _transfer(from, to, amount);
        return true;
    }

    function configureCallback(address target, bool enabled) external {
        callbackTarget = target;
        callbackEnabled = enabled;
        callbackSucceeded = false;
    }

    function configureInboundMutation(address target, bool enabled) external {
        callbackTarget = target;
        inboundMutationEnabled = enabled;
        inboundMutationSucceeded = false;
    }

    function setReturnFalse(bool value) external {
        returnFalse = value;
    }

    function _transfer(address from, address to, uint256 amount) private {
        balanceOf[from] -= amount;
        balanceOf[to] += amount;

        if (callbackEnabled && from == callbackTarget && !_inCallback) {
            _inCallback = true;
            (callbackSucceeded,) = callbackTarget.call(abi.encodeWithSignature("claim()"));
            _inCallback = false;
        }

        if (inboundMutationEnabled && to == callbackTarget && !_inCallback) {
            _inCallback = true;
            (inboundMutationSucceeded,) =
                callbackTarget.call(abi.encodeWithSignature("testMint(address,uint256)", address(this), 1));
            _inCallback = false;
        }
    }
}

contract FeeRewardHarness is FeeAndRewardAccounting {
    error Unauthorized();
    error InsufficientShares();

    MockRewardToken internal immutable _token;
    address public immutable governor;
    address public immutable rebalanceOperator;

    uint256 private _shareSupply;
    mapping(address account => uint256 amount) private _shareBalances;

    constructor(
        MockRewardToken token,
        address managementRecipient,
        address rebalanceRecipient,
        uint48 delay,
        address governor_,
        address rebalanceOperator_
    ) FeeAndRewardAccounting(address(token), managementRecipient, rebalanceRecipient, delay) {
        _token = token;
        governor = governor_;
        rebalanceOperator = rebalanceOperator_;
    }

    function totalSupply() external view returns (uint256) {
        return _shareSupply;
    }

    function balanceOf(address account) external view returns (uint256) {
        return _shareBalances[account];
    }

    function backingAssets() external view returns (uint256) {
        return _feeBackingAssets();
    }

    function testMint(address account, uint256 shares) external {
        _beforeShareTransfer(address(0), account, shares);
        _shareSupply += shares;
        _shareBalances[account] += shares;
    }

    function managedMint(address account, uint256 shares) external {
        _accrueManagementFee();
        _beforeShareTransfer(address(0), account, shares);
        _shareSupply += shares;
        _shareBalances[account] += shares;
    }

    function testBurn(address account, uint256 shares) external {
        if (_shareBalances[account] < shares) revert InsufficientShares();
        _beforeShareTransfer(account, address(0), shares);
        _shareBalances[account] -= shares;
        _shareSupply -= shares;
    }

    function managedBurn(address account, uint256 shares) external {
        _accrueManagementFee();
        if (_shareBalances[account] < shares) revert InsufficientShares();
        _beforeShareTransfer(account, address(0), shares);
        _shareBalances[account] -= shares;
        _shareSupply -= shares;
    }

    function transferShares(address from, address to, uint256 shares) external {
        if (_shareBalances[from] < shares) revert InsufficientShares();
        _beforeShareTransfer(from, to, shares);
        _shareBalances[from] -= shares;
        _shareBalances[to] += shares;
    }

    function accrueManagementFee() external returns (uint256 shares, uint256 assets) {
        return _accrueManagementFee();
    }

    function chargeRebalanceFee(bytes32 intervalId, uint256 approvedBase)
        external
        returns (uint256 feeAssets, uint256 shares)
    {
        if (msg.sender != rebalanceOperator) revert Unauthorized();
        return _chargeRebalanceFee(intervalId, approvedBase);
    }

    function _feeTotalSupply() internal view override returns (uint256) {
        return _shareSupply;
    }

    function _feeShareBalance(address account) internal view override returns (uint256) {
        return _shareBalances[account];
    }

    function _feeBackingAssets() internal view override returns (uint256) {
        return _token.balanceOf(address(this)) - reservedRewardAssets();
    }

    function _mintFeeShares(address recipient, uint256 shares) internal override {
        _shareSupply += shares;
        _shareBalances[recipient] += shares;
    }

    function _checkFeeGovernance(address caller) internal view override {
        if (caller != governor) revert Unauthorized();
    }
}

contract FeeAndRewardAccountingTest is TestBase {
    using CakeFullMath for uint256;

    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);
    address internal constant CAROL = address(0xCA201);
    address internal constant FUNDER = address(0xF00D);
    address internal constant GOVERNOR = address(0x600D);
    address internal constant OPERATOR = address(0x0B0B);
    address internal constant MANAGEMENT_RECIPIENT = address(0xFEE1);
    address internal constant REBALANCE_RECIPIENT = address(0xFEE2);
    address internal constant NEW_RECIPIENT = address(0xFEE3);

    uint48 internal constant CONFIG_DELAY = 2 days;

    MockRewardToken internal token;
    FeeRewardHarness internal vault;

    function setUp() public {
        token = new MockRewardToken();
        vault = new FeeRewardHarness(token, MANAGEMENT_RECIPIENT, REBALANCE_RECIPIENT, CONFIG_DELAY, GOVERNOR, OPERATOR);
        token.mint(FUNDER, type(uint128).max);
        vm.prank(FUNDER);
        token.approve(address(vault), type(uint256).max);
    }

    function testInitialRatesAreGovernanceApprovedMaxima() public view {
        FeeAndRewardAccounting.FeeConfig memory config = vault.feeConfig();
        assertEq(config.managementFeeRecipient, MANAGEMENT_RECIPIENT);
        assertEq(config.rebalanceFeeRecipient, REBALANCE_RECIPIENT);
        assertEq(config.managementFeeBps, 3);
        assertEq(config.rebalanceFeeBps, 10);
    }

    function testManagementFeeIsExactDilutionModel() public {
        uint256 supply = 1_000e18;
        uint256 backing = 1_000e18;
        _seed(ALICE, supply, backing);

        vm.warp(block.timestamp + 365 days);
        uint256 timeRate = uint256(3) * 365 days;
        uint256 expectedShares = supply.mulDiv(timeRate, vault.MANAGEMENT_FEE_DENOMINATOR() - timeRate);
        (uint256 previewShares, uint256 previewAssets, uint256 elapsed) = vault.pendingManagementFee();
        assertEq(elapsed, 365 days);
        assertEq(previewShares, expectedShares);

        (uint256 minted, uint256 assetEquivalent) = vault.accrueManagementFee();
        assertEq(minted, expectedShares);
        assertEq(assetEquivalent, previewAssets);
        assertEq(vault.balanceOf(MANAGEMENT_RECIPIENT), expectedShares);

        uint256 targetAssets = backing.mulDiv(timeRate, vault.MANAGEMENT_FEE_DENOMINATOR());
        assertLe(assetEquivalent, targetAssets);
        assertLe(targetAssets - assetEquivalent, 1);
    }

    function testManagementFeeAdvancesTimestampWhileEmpty() public {
        uint256 deployedAt = vault.lastManagementFeeTimestamp();
        vm.warp(deployedAt + 365 days);
        (uint256 emptyMint,) = vault.accrueManagementFee();
        assertEq(emptyMint, 0);
        assertEq(vault.lastManagementFeeTimestamp(), deployedAt + 365 days);

        token.mint(address(vault), 1_000e18);
        vault.managedMint(ALICE, 1_000e18);
        vm.warp(block.timestamp + 1 days);
        (uint256 oneDayMint,) = vault.accrueManagementFee();

        uint256 x = uint256(3) * 1 days;
        uint256 expected = uint256(1_000e18).mulDiv(x, vault.MANAGEMENT_FEE_DENOMINATOR() - x);
        assertEq(oneDayMint, expected);
    }

    function testRewardReserveIsExcludedFromManagementAum() public {
        _seed(ALICE, 1_000e18, 1_000e18);
        vm.warp(block.timestamp + 100 days);
        (uint256 sharesBefore, uint256 assetsBefore,) = vault.pendingManagementFee();

        _fundReward(250e18);
        (uint256 sharesAfter, uint256 assetsAfter,) = vault.pendingManagementFee();
        assertEq(sharesAfter, sharesBefore);
        assertEq(assetsAfter, assetsBefore);
        assertEq(vault.backingAssets(), 1_000e18);
    }

    function testFeeConfigIsCappedDelayedAndCrystallizesOldRecipient() public {
        _seed(ALICE, 1_000e18, 1_000e18);
        vm.warp(block.timestamp + 100 days);

        vm.prank(GOVERNOR);
        (, uint48 executeAfter) = vault.scheduleFeeConfig(NEW_RECIPIENT, NEW_RECIPIENT, 2, 9);

        vm.expectRevert(abi.encodeWithSelector(FeeAndRewardAccounting.FeeConfigDelayNotElapsed.selector, executeAfter));
        vault.activateFeeConfig();

        vm.warp(executeAfter);
        vault.activateFeeConfig();
        uint256 oldRecipientShares = vault.balanceOf(MANAGEMENT_RECIPIENT);
        assertGt(oldRecipientShares, 0);

        FeeAndRewardAccounting.FeeConfig memory config = vault.feeConfig();
        assertEq(config.managementFeeRecipient, NEW_RECIPIENT);
        assertEq(config.managementFeeBps, 2);
        assertEq(config.rebalanceFeeBps, 9);

        vm.warp(block.timestamp + 100 days);
        vault.accrueManagementFee();
        assertEq(vault.balanceOf(MANAGEMENT_RECIPIENT), oldRecipientShares);
        assertGt(vault.balanceOf(NEW_RECIPIENT), 0);
    }

    function testFeeConfigRejectsUnauthorizedAndRatesAboveCaps() public {
        vm.expectRevert(FeeRewardHarness.Unauthorized.selector);
        vault.scheduleFeeConfig(NEW_RECIPIENT, NEW_RECIPIENT, 3, 10);

        vm.prank(GOVERNOR);
        vm.expectRevert(
            abi.encodeWithSelector(FeeAndRewardAccounting.FeeRateExceedsCap.selector, uint16(4), uint16(10))
        );
        vault.scheduleFeeConfig(NEW_RECIPIENT, NEW_RECIPIENT, 4, 10);

        vm.prank(GOVERNOR);
        vm.expectRevert(
            abi.encodeWithSelector(FeeAndRewardAccounting.FeeRateExceedsCap.selector, uint16(3), uint16(11))
        );
        vault.scheduleFeeConfig(NEW_RECIPIENT, NEW_RECIPIENT, 3, 11);
    }

    function testRebalanceFeeUsesApprovedBaseAndCannotReplay() public {
        uint256 supply = 1_000e18;
        uint256 backing = 1_000e18;
        uint256 approvedBase = 100e18;
        _seed(ALICE, supply, backing);

        bytes32 intervalId = keccak256("interval-1");
        vm.prank(OPERATOR);
        (uint256 feeAssets, uint256 shares) = vault.chargeRebalanceFee(intervalId, approvedBase);

        uint256 expectedFee = approvedBase.mulDiv(10, 10_000);
        uint256 expectedShares = supply.mulDiv(expectedFee, backing - expectedFee);
        assertEq(feeAssets, expectedFee);
        assertEq(shares, expectedShares);
        assertEq(vault.balanceOf(REBALANCE_RECIPIENT), expectedShares);
        assertTrue(vault.rebalanceFeeCharged(intervalId));

        vm.prank(OPERATOR);
        vm.expectRevert(abi.encodeWithSelector(FeeAndRewardAccounting.RebalanceFeeAlreadyCharged.selector, intervalId));
        vault.chargeRebalanceFee(intervalId, approvedBase * 2);
    }

    function testRebalanceDustStillConsumesInterval() public {
        _seed(ALICE, 1_000e18, 1_000e18);
        bytes32 intervalId = keccak256("dust-interval");

        vm.prank(OPERATOR);
        (uint256 feeAssets, uint256 shares) = vault.chargeRebalanceFee(intervalId, 1);
        assertEq(feeAssets, 0);
        assertEq(shares, 0);
        assertTrue(vault.rebalanceFeeCharged(intervalId));

        vm.prank(OPERATOR);
        vm.expectRevert(abi.encodeWithSelector(FeeAndRewardAccounting.RebalanceFeeAlreadyCharged.selector, intervalId));
        vault.chargeRebalanceFee(intervalId, 1_000e18);
    }

    function testRebalanceFeeSharesReceiveNoHistoricalRewards() public {
        _seed(ALICE, 1_000e18, 1_000e18);
        _fundReward(100e18);

        vm.prank(OPERATOR);
        vault.chargeRebalanceFee(keccak256("interval-reward-checkpoint"), 100e18);

        vm.prank(REBALANCE_RECIPIENT);
        uint256 claimed = vault.claim();
        assertEq(claimed, 0);

        vm.prank(ALICE);
        assertEq(vault.claim(), 100e18);
    }

    function testLateJoinerOnlyReceivesLaterRewards() public {
        _seed(ALICE, 100e18, 1_000e18);
        _fundReward(10e18);
        vault.testMint(BOB, 100e18);
        _fundReward(10e18);

        assertEq(vault.claimableReward(ALICE), 15e18);
        assertEq(vault.claimableReward(BOB), 5e18);
    }

    function testTransferAroundAccrualPreservesEntitlements() public {
        _seed(ALICE, 100e18, 1_000e18);
        _fundReward(10e18);
        vault.transferShares(ALICE, BOB, 40e18);
        _fundReward(10e18);

        assertEq(vault.claimableReward(ALICE), 16e18);
        assertEq(vault.claimableReward(BOB), 4e18);
    }

    function testBurnedHolderKeepsEarnedRewardAndCanClaimAfterExit() public {
        _seed(ALICE, 100e18, 1_000e18);
        _fundReward(17e18);
        vault.testBurn(ALICE, 100e18);

        assertEq(vault.balanceOf(ALICE), 0);
        assertEq(vault.claimableReward(ALICE), 17e18);
        vm.prank(ALICE);
        assertEq(vault.claim(), 17e18);
    }

    function testRepeatedTinyRewardsUseGlobalRemainder() public {
        _seed(ALICE, 3, 1_000e18);
        _fundReward(1);
        _fundReward(1);
        _fundReward(1);

        assertEq(vault.claimableReward(ALICE), 3);
        vm.prank(ALICE);
        assertEq(vault.claim(), 3);
    }

    function testSoleHolderCanClaimCombinedGlobalAndAccountFractions() public {
        _seed(ALICE, 61_917_866_370_095_339, 1_000e18);
        _fundReward(1);

        assertEq(vault.claimableReward(ALICE), 1);
        vm.prank(ALICE);
        assertEq(vault.claim(), 1);
    }

    function testWholeUnassignableRemainderMovesToSegregatedDust() public {
        uint256 precision = vault.REWARD_SCALE();
        uint256 supply = (precision / 2) + 1;
        _seed(ALICE, precision / 4, 1_000e18);
        vault.testMint(BOB, supply - (precision / 4));

        _fundReward(1);
        vault.transferShares(ALICE, BOB, 1);
        _fundReward(1);
        vault.transferShares(BOB, ALICE, 1);
        _fundReward(1);
        vault.transferShares(ALICE, BOB, 1);

        assertEq(vault.activeRewardRemainder(), 0);
        assertEq(vault.claimantRewardLiability(), 2);
        assertEq(vault.roundingDustReserve(), 1);
        _assertRewardConservation();
    }

    function testRewardsRejectSupplyAbovePrecisionBound() public {
        uint256 excessiveSupply = vault.REWARD_SCALE() + 1;
        _seed(ALICE, excessiveSupply, 1_000e18);

        vm.prank(FUNDER);
        vm.expectRevert(
            abi.encodeWithSelector(
                FeeAndRewardAccounting.RewardShareSupplyTooLarge.selector, excessiveSupply, vault.REWARD_SCALE()
            )
        );
        vault.accrueRewards(1);
    }

    function testGlobalRemainderDoesNotLeakAcrossFullSupplyExit() public {
        _seed(ALICE, 3, 1_000e18);
        _fundReward(1);
        assertGt(vault.activeRewardRemainder(), 0);

        vault.testBurn(ALICE, 3);
        assertEq(vault.activeRewardRemainder(), 0);
        vault.testMint(BOB, 1);
        _fundReward(1);

        vm.prank(BOB);
        assertEq(vault.claim(), 1);
        assertEq(token.balanceOf(BOB), 1);
    }

    function testAccountFractionSurvivesExitAndReentry() public {
        _seed(ALICE, 1, 1_000e18);
        vault.testMint(BOB, 2);
        _fundReward(1);
        vault.testBurn(ALICE, 1);
        uint256 fractionBefore = vault.accountRewardRemainder(ALICE);
        assertGt(fractionBefore, 0);

        vault.testMint(ALICE, 1);
        _fundReward(3);
        vm.prank(ALICE);
        assertEq(vault.claim(), 1);
        assertEq(vault.accountRewardRemainder(ALICE), fractionBefore);
    }

    function testRewardFundingAndClaimDoNotChangeBacking() public {
        _seed(ALICE, 100e18, 1_000e18);
        uint256 backingBefore = vault.backingAssets();
        _fundReward(50e18);

        assertEq(vault.backingAssets(), backingBefore);
        assertEq(vault.reservedRewardAssets(), 50e18);
        vm.prank(ALICE);
        assertEq(vault.claim(), 50e18);
        assertEq(vault.backingAssets(), backingBefore);
        assertEq(vault.reservedRewardAssets(), 0);
    }

    function testClaimZeroOrDustSkipsTokenTransferSafely() public {
        _seed(ALICE, 1, 1_000e18);
        vault.testMint(BOB, 2);
        vm.prank(ALICE);
        assertEq(vault.claim(), 0);

        _fundReward(1);
        vm.prank(ALICE);
        assertEq(vault.claim(), 0);
        assertEq(vault.claimantRewardLiability(), 1);
    }

    function testRewardFundingAtZeroSupplyRevertsWithoutTakingTokens() public {
        uint256 funderBalance = token.balanceOf(FUNDER);
        vm.prank(FUNDER);
        vm.expectRevert(FeeAndRewardAccounting.RewardsRequireShareSupply.selector);
        vault.accrueRewards(1e18);
        assertEq(token.balanceOf(FUNDER), funderBalance);
    }

    function testClaimUsesEffectsBeforeInteractionAndBlocksReentrancy() public {
        _seed(ALICE, 100e18, 1_000e18);
        _fundReward(25e18);
        token.configureCallback(address(vault), true);

        vm.prank(ALICE);
        assertEq(vault.claim(), 25e18);
        assertFalse(token.callbackSucceeded());
        assertEq(token.balanceOf(ALICE), 25e18);
        assertEq(vault.claimantRewardLiability(), 0);
        assertEq(vault.totalRewardsClaimed(), 25e18);
    }

    function testRewardFundingBlocksCallbackShareMutation() public {
        _seed(ALICE, 100e18, 1_000e18);
        token.configureInboundMutation(address(vault), true);

        _fundReward(25e18);

        assertFalse(token.inboundMutationSucceeded());
        assertEq(vault.totalSupply(), 100e18);
        assertEq(vault.claimableReward(ALICE), 25e18);
        _assertRewardConservation();
    }

    function testRewardTransferFailureRollsClaimEffectsBack() public {
        _seed(ALICE, 100e18, 1_000e18);
        _fundReward(25e18);
        token.setReturnFalse(true);

        vm.prank(ALICE);
        vm.expectRevert(FeeAndRewardAccounting.RewardTokenCallFailed.selector);
        vault.claim();

        assertEq(vault.claimableReward(ALICE), 25e18);
        assertEq(vault.claimantRewardLiability(), 25e18);
        assertEq(vault.totalRewardsClaimed(), 0);
    }

    function testFuzz_RepeatedTinyAccrualsConserveEveryToken(uint128 rawSupply, uint8 rawCount) public {
        uint256 supply = bound(rawSupply, 1, 1e30);
        uint256 count = bound(rawCount, 1, 64);
        _seed(ALICE, supply, 1_000e18);

        for (uint256 i; i < count; ++i) {
            _fundReward(1);
        }

        vm.prank(ALICE);
        uint256 claimed = vault.claim();
        assertEq(claimed, count);
        _assertRewardConservation();
    }

    function testFuzz_TransfersAroundAccrualPreserveRoundingConservation(
        uint96 rawAliceShares,
        uint96 rawBobShares,
        uint96 rawFirstReward,
        uint96 rawSecondReward,
        uint96 rawTransfer
    ) public {
        uint256 aliceShares = bound(rawAliceShares, 1, 1e24);
        uint256 bobShares = bound(rawBobShares, 1, 1e24);
        uint256 firstReward = bound(rawFirstReward, 1, 1e24);
        uint256 secondReward = bound(rawSecondReward, 1, 1e24);
        uint256 transferred = bound(rawTransfer, 0, aliceShares);

        _seed(ALICE, aliceShares, 1_000e18);
        vault.testMint(BOB, bobShares);
        _fundReward(firstReward);
        vault.transferShares(ALICE, BOB, transferred);
        _fundReward(secondReward);

        uint256 totalClaimable = vault.claimableReward(ALICE) + vault.claimableReward(BOB);
        assertLe(totalClaimable, firstReward + secondReward);

        vm.prank(ALICE);
        vault.claim();
        vm.prank(BOB);
        vault.claim();
        _assertRewardConservation();
    }

    function testFuzz_FullSupplyExitPreservesEarnedWholeRewards(uint128 rawSupply, uint128 rawReward) public {
        uint256 supply = bound(rawSupply, 1, 1e30);
        uint256 reward = bound(rawReward, 1, 1e30);
        _seed(ALICE, supply, 1_000e18);
        _fundReward(reward);

        vault.testBurn(ALICE, supply);
        vm.prank(ALICE);
        uint256 claimed = vault.claim();
        assertEq(claimed, reward);
        _assertRewardConservation();
    }

    function testFuzz_RebalanceFeeRoundsConservativelyAndChargesOnce(uint128 rawBase, bytes32 intervalId) public {
        uint256 base = bound(rawBase, 0, 100e18);
        _seed(ALICE, 1_000e18, 1_000e18);

        vm.prank(OPERATOR);
        (uint256 feeAssets,) = vault.chargeRebalanceFee(intervalId, base);
        assertEq(feeAssets, base.mulDiv(10, 10_000));
        assertTrue(vault.rebalanceFeeCharged(intervalId));

        vm.prank(OPERATOR);
        vm.expectRevert(abi.encodeWithSelector(FeeAndRewardAccounting.RebalanceFeeAlreadyCharged.selector, intervalId));
        vault.chargeRebalanceFee(intervalId, base);
    }

    function testFuzz_FeeRecipientAndRateChangesOnlyAffectFutureIntervals(
        uint16 rawManagementRate,
        uint16 rawRebalanceRate,
        uint16 rawOldDays,
        uint16 rawNewDays
    ) public {
        uint16 managementRate = uint16(bound(rawManagementRate, 0, 3));
        uint16 rebalanceRate = uint16(bound(rawRebalanceRate, 0, 10));
        uint256 oldDays = bound(rawOldDays, 1, 365);
        uint256 newDays = bound(rawNewDays, 1, 365);
        _seed(ALICE, 1_000e18, 1_000e18);

        vm.warp(block.timestamp + oldDays * 1 days);
        vm.prank(GOVERNOR);
        (, uint48 executeAfter) = vault.scheduleFeeConfig(NEW_RECIPIENT, NEW_RECIPIENT, managementRate, rebalanceRate);
        vm.warp(executeAfter);
        vault.activateFeeConfig();
        uint256 oldRecipientCrystallized = vault.balanceOf(MANAGEMENT_RECIPIENT);

        vm.warp(block.timestamp + newDays * 1 days);
        vault.accrueManagementFee();
        assertEq(vault.balanceOf(MANAGEMENT_RECIPIENT), oldRecipientCrystallized);

        FeeAndRewardAccounting.FeeConfig memory config = vault.feeConfig();
        assertEq(config.managementFeeRecipient, NEW_RECIPIENT);
        assertEq(config.rebalanceFeeRecipient, NEW_RECIPIENT);
        assertEq(config.managementFeeBps, managementRate);
        assertEq(config.rebalanceFeeBps, rebalanceRate);

        uint256 newRecipientBeforeRebalance = vault.balanceOf(NEW_RECIPIENT);
        vm.prank(OPERATOR);
        vault.chargeRebalanceFee(keccak256(abi.encode(rawOldDays, rawNewDays)), 100e18);
        assertEq(vault.balanceOf(REBALANCE_RECIPIENT), 0);
        if (rebalanceRate != 0) {
            assertGt(vault.balanceOf(NEW_RECIPIENT), newRecipientBeforeRebalance);
        }
    }

    function testFuzz_RandomRewardSequencesRemainConservedAndSolvent(bytes32 rawSeed) public {
        _seed(ALICE, 7, 1_000e18);
        vault.testMint(BOB, 11);
        vault.testMint(CAROL, 13);
        address[3] memory accounts = [ALICE, BOB, CAROL];
        uint256 entropy = uint256(rawSeed);

        for (uint256 i; i < 24; ++i) {
            entropy = uint256(keccak256(abi.encode(entropy, i)));
            uint256 operation = entropy % 3;
            if (operation == 0) {
                _fundReward(1 + ((entropy >> 8) % 1_000));
            } else if (operation == 1) {
                address from = accounts[(entropy >> 16) % 3];
                address to = accounts[(entropy >> 24) % 3];
                uint256 balance = vault.balanceOf(from);
                uint256 amount = balance == 0 ? 0 : (entropy >> 32) % (balance + 1);
                vault.transferShares(from, to, amount);
            } else {
                address claimant = accounts[(entropy >> 16) % 3];
                vm.prank(claimant);
                vault.claim();
            }

            uint256 totalClaimable =
                vault.claimableReward(ALICE) + vault.claimableReward(BOB) + vault.claimableReward(CAROL);
            assertLe(totalClaimable, vault.claimantRewardLiability());
            _assertRewardConservation();
        }
    }

    function _seed(address account, uint256 shares, uint256 backing) internal {
        token.mint(address(vault), backing);
        vault.testMint(account, shares);
    }

    function _fundReward(uint256 amount) internal {
        vm.prank(FUNDER);
        vault.accrueRewards(amount);
    }

    function _assertRewardConservation() internal view {
        assertEq(
            vault.totalRewardsReceived(),
            vault.totalRewardsClaimed() + vault.claimantRewardLiability() + vault.roundingDustReserve()
        );
        assertLe(vault.reservedRewardAssets(), token.balanceOf(address(vault)));
    }
}
