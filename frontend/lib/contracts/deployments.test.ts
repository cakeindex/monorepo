import { describe, expect, test } from "bun:test";

import {
  getDeploymentManifest,
  isSupportedChainId,
  SUPPORTED_CHAIN_IDS,
} from "./deployments";

describe("deployment manifests", () => {
  test("resolve both versioned HyperEVM manifests without fake contract addresses", () => {
    expect(SUPPORTED_CHAIN_IDS).toEqual([998, 999]);
    for (const chainId of SUPPORTED_CHAIN_IDS) {
      const manifest = getDeploymentManifest(chainId);
      expect(manifest?.release).toBe("v1");
      expect(manifest?.status).toBe("undeployed");
      expect(manifest?.contracts.vault).toBeNull();
      expect(manifest?.infrastructure.multicall3.address).toBe(
        "0xcA11bde05977b3631167028862bE2a173976CA11",
      );
      expect(manifest?.rpc.historicalState).toBe(false);
    }
  });

  test("does not resolve arbitrary chains", () => {
    expect(isSupportedChainId(1)).toBe(false);
    expect(getDeploymentManifest(1)).toBeUndefined();
  });
});
