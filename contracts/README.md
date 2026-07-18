# Contracts workspace

This Foundry workspace targets Solidity 0.8.26 and the Cancun EVM implemented by HyperEVM.

Install the exact dependency revisions recorded in `dependencies.lock` from the repository root:

```bash
bun run contracts:install
```

CAKE contracts can then import the pinned libraries through these remappings:

```solidity
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {CoreWriterLib} from "@hyper-evm-lib/src/CoreWriterLib.sol";
import {Test} from "forge-std/Test.sol";
```

The contextual OpenZeppelin remapping keeps hyper-evm-lib v1.1 on the v5.4.0 revision recorded
upstream, while CAKE-owned contracts use the current audited v5.6.1 release.
