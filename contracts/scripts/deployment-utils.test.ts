import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { validateCanonicalSnapshot } from "./preflight";
import {
  DeploymentError,
  decodeAbiString,
  decodePerpAssetInfo,
  deploymentReceiptIsFresh,
  keccakHex,
  loadJson,
  normalizeAddress,
  rejectSecretLikeKeys,
  requireCheckedRpcUrl,
  sha256File,
  word,
} from "./lib/deployment-utils";

const contractsDir = resolve(import.meta.dir, "..");
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

function abiString(value: string): string {
  const bytes = Buffer.from(value, "utf8");
  const paddedBytes = Math.ceil(bytes.length / 32) * 32;
  return `0x${word(32n)}${word(BigInt(bytes.length))}${bytes.toString("hex").padEnd(paddedBytes * 2, "0")}`;
}

function perpAssetInfo(value: {
  coin: string;
  marginTableId: number;
  sizeDecimals: number;
  maxLeverage: number;
  onlyIsolated: boolean;
}): string {
  const bytes = Buffer.from(value.coin, "utf8");
  const paddedBytes = Math.ceil(bytes.length / 32) * 32;
  return `0x${[
    word(32n),
    word(160n),
    word(BigInt(value.marginTableId)),
    word(BigInt(value.sizeDecimals)),
    word(BigInt(value.maxLeverage)),
    word(value.onlyIsolated ? 1n : 0n),
    word(BigInt(bytes.length)),
  ].join("")}${bytes.toString("hex").padEnd(paddedBytes * 2, "0")}`;
}

function encodedSalt(label: string, chainId: number): string {
  const labelBytes = Buffer.from(label, "utf8");
  const paddedBytes = Math.ceil(labelBytes.length / 32) * 32;
  return keccakHex(
    `0x${word(64n)}${word(BigInt(chainId))}${word(BigInt(labelBytes.length))}${labelBytes
      .toString("hex")
      .padEnd(paddedBytes * 2, "0")}`,
  );
}

async function writePhase(
  directory: string,
  index: number,
  phase: string,
  operation: string,
): Promise<string> {
  const path = resolve(directory, `${index}-${phase}-${operation}.json`);
  await Bun.write(
    path,
    `${JSON.stringify(
      {
        schemaVersion: 1,
        network: "hyperevm-testnet",
        chainId: 998,
        vault: "0x000000000000000000000000000000000000cAFe",
        actor: "0x000000000000000000000000000000000000aC70",
        voting: "0x000000000000000000000000000000000000B070",
        rebalancer: "0x0000000000000000000000000000000000000B0B",
        phase,
        operation,
        transactionSent: true,
        resultA: phase === "rebalance" && operation === "advance" ? 11 : index,
        resultB: phase === "rebalance" && operation === "advance" ? 1 : index + 1,
        passed: true,
      },
      null,
      2,
    )}\n`,
  );
  return path;
}

describe("strict deployment decoders", () => {
  test("decodes canonical ERC20 strings", () => {
    expect(decodeAbiString(abiString("USDC"))).toBe("USDC");
    expect(() => decodeAbiString("0x00")).toThrow(DeploymentError);
  });

  test("decodes raw HyperCore perp metadata", () => {
    expect(
      decodePerpAssetInfo(
        perpAssetInfo({
          coin: "xyz:NVDA",
          marginTableId: 10,
          sizeDecimals: 3,
          maxLeverage: 10,
          onlyIsolated: true,
        }),
      ),
    ).toEqual({
      coin: "xyz:NVDA",
      marginTableId: 10,
      sizeDecimals: 3,
      maxLeverage: 10,
      onlyIsolated: true,
    });
  });

  test("rejects zero addresses and secret-shaped artifact fields", () => {
    expect(() => normalizeAddress("0x0000000000000000000000000000000000000000")).toThrow(
      DeploymentError,
    );
    expect(() => rejectSecretLikeKeys({ nested: { rpcUrl: "redacted" } })).toThrow(DeploymentError);
    expect(() =>
      rejectSecretLikeKeys({ sourceCommit: "abc", addresses: { vault: "0x1" } }),
    ).not.toThrow();
  });

  test("uses the same inclusive 64-block preflight window as the deployment script", () => {
    expect(deploymentReceiptIsFresh(1_000n, 999n)).toBeFalse();
    expect(deploymentReceiptIsFresh(1_000n, 1_000n)).toBeTrue();
    expect(deploymentReceiptIsFresh(1_000n, 1_064n)).toBeTrue();
    expect(deploymentReceiptIsFresh(1_000n, 1_065n)).toBeFalse();
  });

  test("rejects archival evidence replay through an arbitrary RPC override", () => {
    const checked = "https://rpc.hyperliquid.xyz/evm";
    expect(requireCheckedRpcUrl(checked, undefined)).toBe(checked);
    expect(requireCheckedRpcUrl(checked, checked)).toBe(checked);
    expect(() => requireCheckedRpcUrl(checked, "https://fork.invalid")).toThrow(DeploymentError);
  });
});

describe("canonical asset snapshot", () => {
  test("accepts the checked 68-asset target vector and rejects mutations", async () => {
    const snapshot = await loadJson<Record<string, unknown>>(
      resolve(contractsDir, "config/canonical-assets.json"),
    );
    expect(() => validateCanonicalSnapshot(structuredClone(snapshot) as never)).not.toThrow();

    const mutated = structuredClone(snapshot) as { assets: Array<{ readPerpIndex: number }> };
    mutated.assets[1].readPerpIndex = mutated.assets[0].readPerpIndex;
    expect(() => validateCanonicalSnapshot(mutated as never)).toThrow(DeploymentError);
  });
});

describe("checked network manifests", () => {
  test("pins canonical system contracts, compiler settings, salts, and network-specific safety policy", async () => {
    const [mainnet, testnet] = await Promise.all(
      ["hyperevm-mainnet", "hyperevm-testnet"].map((network) =>
        loadJson<any>(resolve(contractsDir, `config/networks/${network}.json`)),
      ),
    );
    expect(await sha256File(resolve(contractsDir, "config/networks/hyperevm-mainnet.json"))).toBe(
      "0x8241be2371b38bb2ec4a2b1496c3112c1cc9391a42e7e063a03610dcfa652bfe",
    );
    expect(await sha256File(resolve(contractsDir, "config/networks/hyperevm-testnet.json"))).toBe(
      "0xf39241ae491c96d6f97cbd3a1874f55bc0b7921b579c72bed0e26787eba762d7",
    );
    const snapshotSha256 = (
      await sha256File(resolve(contractsDir, "config/canonical-assets.json"))
    ).slice(2);

    for (const manifest of [mainnet, testnet]) {
      expect(manifest.compiler).toEqual({
        language: "Solidity",
        version: "0.8.26",
        evmVersion: "cancun",
        viaIR: true,
        optimizer: { enabled: true, runs: 200 },
        metadata: { bytecodeHash: "none" },
      });
      expect(manifest.deterministicDeployment.factory).toEqual({
        address: "0x4e59b44847b379578588920ca78fbf26c0b4956c",
        runtimeCodeHash: "0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989",
      });
      expect(manifest.deterministicDeployment.dualBlockDeployment).toEqual({
        usingBigBlocksRpcMethod: "eth_usingBigBlocks",
        bigBlockGasPriceRpcMethod: "eth_bigBlockGasPrice",
        bigBlockGasLimit: 30_000_000,
        maxDeploymentGas: 27_000_000,
        gasEstimateMultiplierPercent: 110,
        recentBlockLookback: 128,
      });
      expect(manifest.primarySources.dualBlockArchitecture).toBe(
        "https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/dual-block-architecture",
      );
      expect(manifest.hyperCore.coreWriter).toEqual({
        address: "0x3333333333333333333333333333333333333333",
        runtimeCodeHash: "0xba098fb2aaeb70bd4ec2ee44904a14009e95de0d93010f20026dcc1570e6a291",
      });
      expect(manifest.usdc.decimals).toBe(6);
      expect(manifest.usdc.name).toBe("USDC");
      expect(manifest.usdc.symbol).toBe("USDC");
      expect(manifest.canonicalAssets.snapshotSha256).toBe(snapshotSha256);
      expect(manifest.canonicalAssets.expectedCount).toBe(68);
      expect(manifest.safetyDefaults).toMatchObject({
        maxDrawdownBps: 500,
        maxDailyLossBps: 200,
        minMarginBps: 25_000,
        maxLeverageBps: 15_000,
        maxPriceAge: 900,
        governanceDelaySeconds: 172_800,
        rebalanceCooldownSeconds: 86_400,
        withdrawalCooldownSeconds: 86_400,
      });
      expect(manifest.deterministicDeployment.registrySalt).toBe(
        encodedSalt("CAKE_ASSET_REGISTRY_V1", manifest.network.chainId),
      );
      expect(manifest.deterministicDeployment.vaultSalt).toBe(
        encodedSalt("CAKE_VAULT_V1", manifest.network.chainId),
      );
    }

    expect(mainnet.network.chainId).toBe(999);
    expect(mainnet.usdc.address.toLowerCase()).toBe("0xb88339cb7199b77e23db6e890353e22632ba630f");
    expect(mainnet.canonicalAssets).toMatchObject({
      availableCount: 68,
      canonicalAssetsAvailable: true,
      missingMarkets: [],
    });
    expect(mainnet.deploymentPolicy.dryRunOnly).toBe(false);
    expect(mainnet.safetyDefaults).toMatchObject({
      launchMode: "WithdrawOnly",
      launchModeValue: 3,
      maxGrossExposureUsd: "0",
      defaultMarketCapUsd: "0",
    });

    expect(testnet.network.chainId).toBe(998);
    expect(testnet.usdc.address.toLowerCase()).toBe("0x2b3370ee501b4a559b57d449569354196457d8ab");
    expect(testnet.canonicalAssets.availableCount).toBe(45);
    expect(testnet.canonicalAssets.missingMarkets).toHaveLength(23);
    expect(testnet.canonicalAssets.canonicalAssetsAvailable).toBe(false);
    expect(testnet.deploymentPolicy.dryRunOnly).toBe(true);
    expect(testnet.safetyDefaults).toMatchObject({
      launchMode: "Normal",
      launchModeValue: 0,
      maxGrossExposureUsd: "1000000000000000000000000",
      defaultMarketCapUsd: "100000000000000000000000",
    });
  });
});

describe("smoke evidence finalizer", () => {
  test("requires immutable broadcasts and validates the complete lifecycle first", async () => {
    const stagingDirectory = resolve(contractsDir, "deployments/staging");
    await mkdir(stagingDirectory, { recursive: true });
    const directory = await mkdtemp(resolve(stagingDirectory, "smoke-test-"));
    temporaryDirectories.push(directory);
    const phaseFiles = await Promise.all([
      writePhase(directory, 0, "deposit-vote", "deposit-and-vote"),
      writePhase(directory, 1, "rebalance", "start"),
      writePhase(directory, 2, "rebalance", "advance"),
      writePhase(directory, 3, "request-withdrawal", "request"),
      writePhase(directory, 4, "claim", "claim"),
    ]);
    const missingBroadcast = Bun.spawnSync(
      [
        process.execPath,
        "run",
        resolve(import.meta.dir, "finalize-smoke-evidence.ts"),
        ...phaseFiles.flatMap((path) => ["--phase", path]),
        "--out",
        resolve(directory, "complete.json"),
      ],
      { cwd: contractsDir, stdout: "pipe", stderr: "pipe" },
    );
    expect(missingBroadcast.exitCode).not.toBe(0);
    expect(missingBroadcast.stderr.toString()).toContain(
      "at least one immutable --broadcast is required",
    );

    const unpairedBroadcasts = Bun.spawnSync(
      [
        process.execPath,
        "run",
        resolve(import.meta.dir, "finalize-smoke-evidence.ts"),
        ...phaseFiles.flatMap((path) => ["--phase", path]),
        "--broadcast",
        "broadcast/SmokeCake.s.sol/998/run-1.json",
        "--activation-request",
        resolve(directory, "inactive.json"),
        "--activation",
        resolve(directory, "active.json"),
        "--out",
        resolve(directory, "invalid.json"),
      ],
      { cwd: contractsDir, stdout: "pipe", stderr: "pipe" },
    );
    expect(unpairedBroadcasts.exitCode).not.toBe(0);
    expect(unpairedBroadcasts.stderr.toString()).toContain(
      "each phase must be paired positionally",
    );
  });
});
