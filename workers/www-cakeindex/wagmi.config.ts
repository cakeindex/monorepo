import { defineConfig } from "@wagmi/cli";
import { actions, react } from "@wagmi/cli/plugins";
import type { Abi } from "viem";

import cakeGovernor from "./contracts/abis/v1/CakeGovernor.json";
import cakeRewards from "./contracts/abis/v1/CakeRewards.json";
import cakeVault from "./contracts/abis/v1/CakeVault.json";

export default defineConfig({
  out: "lib/contracts/generated.ts",
  contracts: [
    { name: "CakeVault", abi: cakeVault as Abi },
    { name: "CakeGovernor", abi: cakeGovernor as Abi },
    { name: "CakeRewards", abi: cakeRewards as Abi },
  ],
  plugins: [actions({ overridePackageName: "wagmi" }), react({ abiItemHooks: true })],
});
