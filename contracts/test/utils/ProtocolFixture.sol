// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { TestBase } from "../TestBase.sol";
import { ICakeProtocolTestTarget } from "../interfaces/ICakeProtocolTestTarget.sol";
import { CoreWriterSimulator } from "../mocks/CoreWriterSimulator.sol";
import { MockERC20 } from "../mocks/MockERC20.sol";
import { OracleSimulator } from "../mocks/OracleSimulator.sol";
import { ProtocolHarness } from "../model/ProtocolHarness.sol";

abstract contract ProtocolFixture is TestBase {
    uint256 internal constant ONE_USDC = 1e6;
    uint256 internal constant ONE_CORE_UNIT = 1e8;
    uint256 internal constant ONE_WAD = 1e18;
    address internal constant CORE_WRITER_ADDRESS = 0x3333333333333333333333333333333333333333;

    MockERC20 internal baseAsset;
    MockERC20 internal rewardAsset;
    MockERC20[5] internal registryTokens;
    OracleSimulator internal oracle;
    CoreWriterSimulator internal writer;
    ICakeProtocolTestTarget internal protocol;

    address internal owner;
    address internal keeper;
    address internal guardian;
    address internal alice;
    address internal bob;
    address internal carol;
    address internal attacker;

    function setUp() public virtual {
        owner = address(this);
        keeper = makeAddr("keeper");
        guardian = makeAddr("guardian");
        alice = makeAddr("alice");
        bob = makeAddr("bob");
        carol = makeAddr("carol");
        attacker = makeAddr("attacker");

        baseAsset = new MockERC20("USD Coin", "USDC", 6);
        rewardAsset = new MockERC20("Reward", "RWD", 18);
        oracle = new OracleSimulator();

        CoreWriterSimulator writerImplementation = new CoreWriterSimulator();
        vm.etch(CORE_WRITER_ADDRESS, address(writerImplementation).code);
        writer = CoreWriterSimulator(CORE_WRITER_ADDRESS);
        writer.setProcessingDelay(1);

        protocol = _deployProtocolTarget(address(baseAsset), address(rewardAsset), address(oracle), address(writer));
        protocol.setRoles(keeper, guardian);

        registryTokens[0] = baseAsset;
        registryTokens[1] = rewardAsset;
        registryTokens[2] = new MockERC20("Bitcoin", "BTC", 8);
        registryTokens[3] = new MockERC20("Ether", "ETH", 18);
        registryTokens[4] = new MockERC20("Hyperliquid", "HYPE", 18);

        for (uint8 i; i < 5; ++i) {
            // Deliberately non-ordinal simulator IDs catch accidental use of the
            // local registry index in the CoreWriter market field.
            protocol.registerAsset(
                address(registryTokens[i]), uint32(100 + uint32(i) * 7), registryTokens[i].decimals(), 4_000, ONE_WAD
            );
            oracle.setPrice(i, ONE_WAD, block.timestamp);
        }

        writer.activate(address(protocol));
        writer.advanceCoreBlock();
        writer.setCollateral(address(protocol), 100_000_000 * ONE_CORE_UNIT);
        for (uint8 i; i < 5; ++i) {
            uint32 coreAssetId = protocol.assetConfig(i).coreAssetId;
            writer.setPosition(address(protocol), coreAssetId, int256(1_000 * ONE_CORE_UNIT));
            writer.setMaxAbsPosition(address(protocol), coreAssetId, 10_000 * ONE_CORE_UNIT);
        }

        _fundAndApprove(alice, 10_000_000 * ONE_USDC, 10_000_000e18);
        _fundAndApprove(bob, 10_000_000 * ONE_USDC, 10_000_000e18);
        _fundAndApprove(carol, 10_000_000 * ONE_USDC, 10_000_000e18);
        _fundAndApprove(attacker, 10_000_000 * ONE_USDC, 10_000_000e18);
    }

    function _fundAndApprove(address account, uint256 baseAmount, uint256 rewardAmount) internal {
        baseAsset.mint(account, baseAmount);
        rewardAsset.mint(account, rewardAmount);
        vm.startPrank(account);
        baseAsset.approve(address(protocol), type(uint256).max);
        rewardAsset.approve(address(protocol), type(uint256).max);
        vm.stopPrank();
    }

    /// @dev Override this factory once the production modules from issues #4 and
    ///      #6-#12 are integrated. Their adapter must implement only the facade
    ///      exercised by this suite; the test logic does not depend on harness storage.
    function _deployProtocolTarget(address asset_, address rewardToken_, address oracle_, address coreStateReader_)
        internal
        virtual
        returns (ICakeProtocolTestTarget target)
    {
        target = ICakeProtocolTestTarget(address(new ProtocolHarness(asset_, rewardToken_, oracle_, coreStateReader_)));
    }

    function _deposit(address account, uint256 amount) internal returns (uint256 shares) {
        vm.prank(account);
        shares = protocol.deposit(amount, account);
    }

    function _freshenPrices() internal {
        for (uint8 i; i < 5; ++i) {
            oracle.setPrice(i, ONE_WAD, block.timestamp);
        }
    }

    function _queueSingleOrder(int256 size) internal returns (bytes32 planId) {
        int256[5] memory sizes;
        sizes[0] = size;
        vm.prank(keeper);
        planId = protocol.queueRebalance(sizes);
    }

    function _executeQueuedPlan() internal {
        vm.warp(block.timestamp + protocol.PLAN_DELAY());
        _freshenPrices();
        vm.prank(keeper);
        protocol.executeRebalance();
    }
}
