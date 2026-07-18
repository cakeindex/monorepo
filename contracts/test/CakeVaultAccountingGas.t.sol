// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { TestBase } from "./TestBase.sol";
import { CakeVaultAccountingHarness } from "./mocks/CakeVaultAccountingHarness.sol";
import { MockERC20 } from "./mocks/MockERC20.sol";
import { MockHyperCoreEquitySource } from "./mocks/MockHyperCoreEquitySource.sol";
import { MockMarketRegistry } from "./mocks/MockMarketRegistry.sol";

abstract contract AccountingGasTestBase is TestBase {
    MockERC20 internal usdc;
    MockHyperCoreEquitySource internal source;
    MockMarketRegistry internal registry;
    CakeVaultAccountingHarness internal vault;

    function _deploy() internal {
        usdc = new MockERC20("USD Coin", "USDC", 6);
        source = new MockHyperCoreEquitySource();
        registry = new MockMarketRegistry();
        source.setL1Block(1);
        vault = new CakeVaultAccountingHarness(address(usdc), source, registry, 0, 8, 60);
    }
}

/// @dev setUp gas is excluded from Foundry's per-test gas snapshot. The recorded test cost is the
/// deterministic 68-market refresh itself plus one assertion against the warm mock contracts.
contract AccountingGas68MarketsOneDexTest is AccountingGasTestBase {
    function setUp() public {
        _deploy();
        registry.addPerpDex(0);
        for (uint32 i; i < 68; ++i) {
            uint32 assetId = 100_000 + i;
            registry.addMarket(assetId, 0, uint8(i % 7));
            source.setPosition(assetId, 1, 0, 0, 1, false);
            source.setMarkPrice(assetId, 1);
        }
        source.setSummary(0, 68, 0, 0, 0);
    }

    function testGas_refreshAccounting68MarketsOneDex() public {
        assertTrue(vault.refreshAccounting());
    }
}

contract AccountingGas68Markets68DexesTest is AccountingGasTestBase {
    function setUp() public {
        _deploy();
        for (uint32 i; i < 68; ++i) {
            registry.addPerpDex(i);
            uint32 assetId = 200_000 + i;
            registry.addMarket(assetId, i, uint8(i % 7));
            source.setPosition(assetId, 1, 0, 0, 1, false);
            source.setMarkPrice(assetId, 1);
            source.setSummary(i, 1, 0, 0, 0);
        }
    }

    function testGas_refreshAccounting68Markets68Dexes() public {
        assertTrue(vault.refreshAccounting());
    }
}
