import {
  afterEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { privateKeyToAccount } from "viem/accounts";

import {
  ConfigurationError,
  MAINNET_LIVE_ACKNOWLEDGEMENT,
  gasCapForAction,
  loadConfig,
  type KeeperEnvironment,
} from "../src/config.ts";

const PRIVATE_KEY =
  "0x0000000000000000000000000000000000000000000000000000000000000001" as const;
const LIVE_KEEPER = privateKeyToAccount(PRIVATE_KEY).address;
const CHECKPOINT_HASH = `0x${"33".repeat(32)}` as const;

const BASE_ENVIRONMENT = Object.freeze({
  NETWORK: "testnet",
  DRY_RUN: "true",
  RPC_URL: "https://rpc.hyperliquid-testnet.xyz/evm",
  CONTROLLER_ADDRESS: "0x1111111111111111111111111111111111111111",
  VAULT_ADDRESS: "0x2222222222222222222222222222222222222222",
  KEEPER_ADDRESS: "0x4444444444444444444444444444444444444444",
  HOST_INSTANCE_ID: "keeper-test-host-0001",
} satisfies KeeperEnvironment);

const temporaryDirectories: string[] = [];

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop();
    if (directory !== undefined) rmSync(directory, { force: true, recursive: true });
  }
});

function environment(
  overrides: KeeperEnvironment = {},
): KeeperEnvironment {
  return { ...BASE_ENVIRONMENT, ...overrides };
}

function liveEnvironment(
  overrides: KeeperEnvironment = {},
): KeeperEnvironment {
  return environment({
    DRY_RUN: "false",
    KEEPER_ADDRESS: LIVE_KEEPER,
    KEEPER_PRIVATE_KEY: PRIVATE_KEY,
    ...overrides,
  });
}

function makeTemporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "cake-keeper-config-"));
  temporaryDirectories.push(directory);
  return directory;
}

describe("loadConfig", () => {
  test("loads an explicit testnet dry-run without signing material", () => {
    const config = loadConfig(environment());

    expect(config.network).toBe("testnet");
    expect(config.chainId).toBe(998);
    expect(config.dryRun).toBe(true);
    expect(config.signing.mode).toBe("disabled");
    expect(config.deploymentNamespace).toBe("cake-testnet");
    expect(config.hostIdentity).toBe("keeper-test-host-0001");
    expect(config.journalPath).toEndWith("/keeper-state/cake-testnet.sqlite");
    expect(config.contracts.expectedInterfaceVersion).toBe(1n);
    expect(config.gas.limitBufferBps).toBe(12_000);
    expect(config.timing.receiptConfirmations).toBe(1);
    expect(config.metrics.path).toBe("/metrics");
    expect(gasCapForAction(config, 2)).toBe(2_000_000n);
  });

  test("requires NETWORK and DRY_RUN independently", () => {
    expect(() =>
      loadConfig(environment({ NETWORK: "dry-run" })),
    ).toThrow("NETWORK must be either testnet or mainnet");
    expect(() =>
      loadConfig(environment({ DRY_RUN: undefined })),
    ).toThrow("DRY_RUN is required");
  });

  test("loads a live environment key and verifies the keeper address", () => {
    const config = loadConfig(liveEnvironment());

    expect(config.dryRun).toBe(false);
    expect(config.signing.mode).toBe("private-key");
    if (config.signing.mode !== "private-key") throw new Error("expected live signing");
    expect(config.signing.source).toBe("environment");
    expect(config.signing.privateKey.reveal()).toBe(PRIVATE_KEY);
  });

  test("does not expose private keys or webhook URLs when serialized", () => {
    const webhook = "https://alerts.example.test/services/secret-value";
    const config = loadConfig(
      liveEnvironment({
        ALERTS_ENABLED: "true",
        ALERT_WEBHOOK_URL: webhook,
      }),
    );

    const serialized = JSON.stringify(config, (_key, value: unknown) =>
      typeof value === "bigint" ? value.toString() : value,
    );
    expect(serialized).not.toContain(PRIVATE_KEY);
    expect(serialized).not.toContain("secret-value");
    expect(serialized).toContain("[redacted]");
    if (config.signing.mode !== "private-key") throw new Error("expected live signing");
    if (config.alerts.webhookUrl === undefined) throw new Error("expected webhook");
    expect(String(config.signing.privateKey)).toBe("[redacted]");
    expect(String(config.alerts.webhookUrl)).toBe("[redacted]");
  });

  test("rejects a private key that does not control KEEPER_ADDRESS without echoing it", () => {
    let thrown: unknown;
    try {
      loadConfig(
        liveEnvironment({
          KEEPER_ADDRESS: "0x5555555555555555555555555555555555555555",
        }),
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ConfigurationError);
    expect(String(thrown)).toContain("does not match KEEPER_ADDRESS");
    expect(String(thrown)).not.toContain(PRIVATE_KEY);
  });

  test("loads a live key from a regular, owned mode-0600 file", () => {
    const directory = makeTemporaryDirectory();
    const keyPath = join(directory, "keeper.key");
    writeFileSync(keyPath, `${PRIVATE_KEY}\n`, { encoding: "utf8", mode: 0o600 });
    chmodSync(keyPath, 0o600);

    const config = loadConfig(
      liveEnvironment({
        KEEPER_PRIVATE_KEY: undefined,
        KEEPER_PRIVATE_KEY_FILE: keyPath,
      }),
    );

    if (config.signing.mode !== "private-key") throw new Error("expected live signing");
    expect(config.signing.source).toBe("file");
    expect(config.signing.privateKey.reveal()).toBe(PRIVATE_KEY);
  });

  test("rejects key files that are not exactly mode 0600", () => {
    const directory = makeTemporaryDirectory();
    const keyPath = join(directory, "keeper.key");
    writeFileSync(keyPath, PRIVATE_KEY, { encoding: "utf8", mode: 0o600 });
    chmodSync(keyPath, 0o640);

    expect(() =>
      loadConfig(
        liveEnvironment({
          KEEPER_PRIVATE_KEY: undefined,
          KEEPER_PRIVATE_KEY_FILE: keyPath,
        }),
      ),
    ).toThrow("permissions must be exactly 0600");
  });

  test("rejects symlinked key files", () => {
    const directory = makeTemporaryDirectory();
    const keyPath = join(directory, "keeper.key");
    const linkPath = join(directory, "keeper-link.key");
    writeFileSync(keyPath, PRIVATE_KEY, { encoding: "utf8", mode: 0o600 });
    chmodSync(keyPath, 0o600);
    symlinkSync(keyPath, linkPath);

    expect(() =>
      loadConfig(
        liveEnvironment({
          KEEPER_PRIVATE_KEY: undefined,
          KEEPER_PRIVATE_KEY_FILE: linkPath,
        }),
      ),
    ).toThrow("unable to securely read KEEPER_PRIVATE_KEY_FILE");
  });

  test("requires exactly one key source in live mode", () => {
    expect(() =>
      loadConfig(
        liveEnvironment({
          KEEPER_PRIVATE_KEY_FILE: "/unused/key",
        }),
      ),
    ).toThrow("set exactly one");

    expect(() =>
      loadConfig(
        liveEnvironment({
          KEEPER_PRIVATE_KEY: undefined,
        }),
      ),
    ).toThrow("live mode requires");
  });

  test("rejects signing material in dry-run mode", () => {
    expect(() =>
      loadConfig(environment({ KEEPER_PRIVATE_KEY: PRIVATE_KEY })),
    ).toThrow("dry-run configuration must not include");
  });

  test("requires an exact acknowledgement only for live mainnet", () => {
    const directory = makeTemporaryDirectory();
    const keyPath = join(directory, "mainnet-keeper.key");
    writeFileSync(keyPath, PRIVATE_KEY, { encoding: "utf8", mode: 0o600 });
    chmodSync(keyPath, 0o600);
    const mainnet = liveEnvironment({
      EXPECTED_CHECKPOINT_BLOCK: "123456",
      EXPECTED_CHECKPOINT_HASH: CHECKPOINT_HASH,
      EXPECTED_CONTROLLER_CODE_HASH: `0x${"11".repeat(32)}`,
      EXPECTED_VAULT_CODE_HASH: `0x${"22".repeat(32)}`,
      KEEPER_PRIVATE_KEY: undefined,
      KEEPER_PRIVATE_KEY_FILE: keyPath,
      NETWORK: "mainnet",
      RPC_URL: "https://rpc.hyperliquid.xyz/evm",
    });
    expect(() => loadConfig(mainnet)).toThrow("MAINNET_LIVE_ACK");

    const live = loadConfig({
      ...mainnet,
      MAINNET_LIVE_ACK: MAINNET_LIVE_ACKNOWLEDGEMENT,
    });
    expect(live.chainId).toBe(999);
    expect(live.checkpoint).toEqual({
      blockHash: CHECKPOINT_HASH,
      blockNumber: 123456n,
    });

    const dryRun = loadConfig(
      environment({
        NETWORK: "mainnet",
        RPC_URL: "https://rpc.hyperliquid.xyz/evm",
      }),
    );
    expect(dryRun.dryRun).toBe(true);
  });

  test("requires both code hashes and a protected key file for live mainnet", () => {
    const acknowledged = liveEnvironment({
      MAINNET_LIVE_ACK: MAINNET_LIVE_ACKNOWLEDGEMENT,
      NETWORK: "mainnet",
      RPC_URL: "https://rpc.hyperliquid.xyz/evm",
    });
    expect(() => loadConfig(acknowledged)).toThrow(
      "EXPECTED_CONTROLLER_CODE_HASH is required",
    );

    expect(() =>
      loadConfig({
        ...acknowledged,
        EXPECTED_CONTROLLER_CODE_HASH: `0x${"11".repeat(32)}`,
      }),
    ).toThrow("EXPECTED_VAULT_CODE_HASH is required");

    expect(() =>
      loadConfig({
        ...acknowledged,
        EXPECTED_CONTROLLER_CODE_HASH: `0x${"11".repeat(32)}`,
        EXPECTED_VAULT_CODE_HASH: `0x${"22".repeat(32)}`,
      }),
    ).toThrow("EXPECTED_CHECKPOINT_BLOCK");

    expect(() =>
      loadConfig({
        ...acknowledged,
        EXPECTED_CHECKPOINT_BLOCK: "123456",
        EXPECTED_CHECKPOINT_HASH: CHECKPOINT_HASH,
        EXPECTED_CONTROLLER_CODE_HASH: `0x${"11".repeat(32)}`,
        EXPECTED_VAULT_CODE_HASH: `0x${"22".repeat(32)}`,
      }),
    ).toThrow("live mainnet requires KEEPER_PRIVATE_KEY_FILE");
  });

  test("requires a complete, nonzero historical chain checkpoint", () => {
    expect(() =>
      loadConfig(
        environment({
          EXPECTED_CHECKPOINT_BLOCK: "123456",
        }),
      ),
    ).toThrow("must be set together");
    expect(() =>
      loadConfig(
        environment({
          EXPECTED_CHECKPOINT_HASH: CHECKPOINT_HASH,
        }),
      ),
    ).toThrow("must be set together");
    expect(() =>
      loadConfig(
        environment({
          EXPECTED_CHECKPOINT_BLOCK: "0",
          EXPECTED_CHECKPOINT_HASH: CHECKPOINT_HASH,
        }),
      ),
    ).toThrow("EXPECTED_CHECKPOINT_BLOCK must be between 1");
  });

  test("rejects URL credentials and insecure remote RPC URLs", () => {
    expect(() =>
      loadConfig(
        environment({ RPC_URL: "https://user:password@rpc.example.test/evm" }),
      ),
    ).toThrow("must not contain URL credentials");

    expect(() =>
      loadConfig(environment({ RPC_URL: "http://rpc.example.test/evm" })),
    ).toThrow("must use HTTPS unless");

    const local = loadConfig(
      environment({ RPC_URL: "http://127.0.0.1:8545" }),
    );
    expect(local.rpcUrl).toBe("http://127.0.0.1:8545/");
  });

  test("rejects zero and malformed deployment addresses", () => {
    for (const name of [
      "CONTROLLER_ADDRESS",
      "VAULT_ADDRESS",
      "KEEPER_ADDRESS",
    ]) {
      expect(() =>
        loadConfig(
          environment({
            [name]: "0x0000000000000000000000000000000000000000",
          }),
        ),
      ).toThrow(`${name} must not be the zero address`);
    }

    expect(() =>
      loadConfig(environment({ CONTROLLER_ADDRESS: "not-an-address" })),
    ).toThrow("CONTROLLER_ADDRESS must be a valid EVM address");
  });

  test("accepts only nonzero bytes32 expected runtime code hashes", () => {
    const hash = `0x${"ab".repeat(32)}` as `0x${string}`;
    const config = loadConfig(
      environment({
        EXPECTED_CONTROLLER_CODE_HASH: hash,
        EXPECTED_VAULT_CODE_HASH: hash,
      }),
    );
    expect(config.contracts.expectedControllerCodeHash).toBe(hash);
    expect(config.contracts.expectedVaultCodeHash).toBe(hash);

    expect(() =>
      loadConfig(
        environment({ EXPECTED_CONTROLLER_CODE_HASH: `0x${"00".repeat(32)}` }),
      ),
    ).toThrow("must be a nonzero 32-byte hex value");
    expect(() =>
      loadConfig(
        environment({ EXPECTED_VAULT_CODE_HASH: `0x${"00".repeat(32)}` }),
      ),
    ).toThrow("must be a nonzero 32-byte hex value");
    expect(() =>
      loadConfig(environment({ EXPECTED_INTERFACE_VERSION: "2" })),
    ).toThrow("EXPECTED_INTERFACE_VERSION must be between 1 and 1");
  });

  test("validates gas, retry, polling, and shutdown bounds", () => {
    const invalidCases: Array<readonly [string, KeeperEnvironment]> = [
      ["GAS_CAP_START", { GAS_CAP_START: "20999" }],
      ["GAS_CAP_SUBMIT_ORDERS", { GAS_CAP_SUBMIT_ORDERS: "2000001" }],
      ["GAS_LIMIT_BUFFER_BPS", { GAS_LIMIT_BUFFER_BPS: "9999" }],
      ["MAX_FEE_PER_GAS_WEI", { MAX_FEE_PER_GAS_WEI: "0" }],
      [
        "RETRY_MAX_DELAY_MS",
        { RETRY_INITIAL_DELAY_MS: "2000", RETRY_MAX_DELAY_MS: "1000" },
      ],
      [
        "RECEIPT_TIMEOUT_MS",
        { RECEIPT_POLL_INTERVAL_MS: "1000", RECEIPT_TIMEOUT_MS: "1000" },
      ],
      [
        "CORE_ACTION_TIMEOUT_MS",
        { CORE_POLL_INTERVAL_MS: "1000", CORE_ACTION_TIMEOUT_MS: "1000" },
      ],
      ["SHUTDOWN_GRACE_MS", { SHUTDOWN_GRACE_MS: "999" }],
      ["MAX_CHAIN_FUTURE_SKEW_MS", { MAX_CHAIN_FUTURE_SKEW_MS: "120001" }],
      ["MAX_CHAIN_HEAD_AGE_MS", { MAX_CHAIN_HEAD_AGE_MS: "999" }],
      ["MAX_CHAIN_HEAD_STALL_MS", { MAX_CHAIN_HEAD_STALL_MS: "999" }],
      [
        "ALERT_LOW_GAS_BALANCE_WEI",
        {
          MINIMUM_HYPE_BALANCE_WEI: "100",
          ALERT_LOW_GAS_BALANCE_WEI: "2000000000000000000",
        },
      ],
    ];

    for (const [expectedMessage, overrides] of invalidCases) {
      expect(() => loadConfig(environment(overrides))).toThrow(expectedMessage);
    }
  });

  test("validates metrics and alert transport configuration", () => {
    expect(() =>
      loadConfig(environment({ METRICS_PORT: "65536" })),
    ).toThrow("METRICS_PORT");
    expect(() =>
      loadConfig(environment({ METRICS_PATH: "metrics?secret=value" })),
    ).toThrow("METRICS_PATH");
    expect(() =>
      loadConfig(environment({ ALERTS_ENABLED: "true" })),
    ).toThrow("ALERT_WEBHOOK_URL is required");
    expect(() =>
      loadConfig(
        environment({
          ALERTS_ENABLED: "true",
          ALERT_WEBHOOK_URL: "https://user:password@alerts.example.test/hook",
        }),
      ),
    ).toThrow("must not contain URL credentials");
  });

  test("validates and scopes the persistent crash-recovery journal", () => {
    const config = loadConfig(
      environment({
        DEPLOYMENT_NAMESPACE: "cake-testnet-blue",
        JOURNAL_PATH: "./state/keeper-blue.sqlite",
      }),
    );
    expect(config.deploymentNamespace).toBe("cake-testnet-blue");
    expect(config.journalPath).toEndWith("/state/keeper-blue.sqlite");

    expect(() =>
      loadConfig(environment({ DEPLOYMENT_NAMESPACE: "bad namespace" })),
    ).toThrow("DEPLOYMENT_NAMESPACE");
    expect(() =>
      loadConfig(environment({ JOURNAL_PATH: ":memory:" })),
    ).toThrow("persistent filesystem path");
    expect(() =>
      loadConfig(environment({ HOST_INSTANCE_ID: "reused" })),
    ).toThrow("HOST_INSTANCE_ID");
  });

  test("rejects actions with no executable gas cap", () => {
    const config = loadConfig(environment());
    expect(() => gasCapForAction(config, 0)).toThrow(
      "action 0 does not have a transaction gas cap",
    );
    expect(() => gasCapForAction(config, 999)).toThrow(
      "action 999 does not have a transaction gas cap",
    );
  });
});
