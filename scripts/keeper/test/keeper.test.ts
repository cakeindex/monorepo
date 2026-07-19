import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  getAddress,
  keccak256,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { loadConfig, type KeeperConfig } from "../src/config.ts";
import {
  CORE_WRITER_ADDRESS,
  type ActionIdentity,
  type Clock,
  type CoreVerification,
  type DeploymentValidation,
  type EpochSnapshot,
  type ProtocolGateway,
  type SignedAction,
  type SimulatedAction,
  type TransactionReceipt,
} from "../src/domain.ts";
import { KeeperError } from "../src/errors.ts";
import { KeeperJournal } from "../src/journal.ts";
import {
  RebalanceKeeper,
  type AlertEmitter,
  type KeeperAlert,
  type KeeperHooks,
} from "../src/keeper.ts";
import { createLogger } from "../src/observability/logger.ts";
import { KeeperMetrics } from "../src/observability/metrics.ts";

const PRIVATE_KEY = `0x${"00".repeat(31)}01` as Hex;
const KEEPER_ADDRESS = privateKeyToAccount(PRIVATE_KEY).address;
const CONTROLLER = getAddress("0x1000000000000000000000000000000000000001");
const VAULT = getAddress("0x2000000000000000000000000000000000000002");
const PLAN_HASH = keccak256(toHex("plan"));
const STATE_HASH = keccak256(toHex("state"));
const CONTROLLER_CODE_HASH = keccak256(toHex("controller runtime"));
const VAULT_CODE_HASH = keccak256(toHex("vault runtime"));
const temporaryDirectories: string[] = [];
let journalPid = 10_000;

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop();
    if (directory !== undefined) rmSync(directory, { force: true, recursive: true });
  }
});

class FakeClock implements Clock {
  now = 1_000_000;
  readonly sleeps: number[] = [];

  nowMs(): number {
    return this.now;
  }

  async sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted === true) throw signal.reason;
    this.sleeps.push(ms);
    this.now += ms;
  }
}

class RecordingAlerts implements AlertEmitter {
  readonly alerts: KeeperAlert[] = [];
  readonly resolved: string[] = [];

  async emit(alert: KeeperAlert): Promise<void> {
    this.alerts.push(alert);
  }

  async resolve(key: string): Promise<void> {
    this.resolved.push(key);
  }
}

function snapshot(overrides: Partial<EpochSnapshot> = {}): EpochSnapshot {
  return {
    accountingHealthy: true,
    action: 2,
    blockNumber: 100n,
    blockTimestamp: 1_000n,
    canceledOrders: 0,
    drawdownBps: 0,
    epoch: 7n,
    filledOrders: 0,
    nextActionAfter: 900n,
    openOrders: 0,
    partialFillOrders: 0,
    paused: false,
    pendingCoreWriterActions: 0,
    phase: 2,
    planExpiresAt: 2_000n,
    planHash: PLAN_HASH,
    rejectedOrders: 0,
    riskTripped: false,
    stateHash: STATE_HASH,
    stateVersion: 3n,
    windowClosesAt: 2_000n,
    windowOpensAt: 900n,
    ...overrides,
  };
}

const satisfiedVerification: CoreVerification = {
  canceledOrders: 0,
  coreBlockNumber: 5_000n,
  filledOrders: 1,
  openOrders: 0,
  partialFillOrders: 0,
  rejectedOrders: 0,
  status: "satisfied",
};

class FakeGateway implements ProtocolGateway {
  currentSnapshot = snapshot();
  snapshotSequence: EpochSnapshot[] = [];
  balance = 10n ** 20n;
  role = true;
  gasEstimate = 100_000n;
  pendingNonce = 4;
  latestNonce = 4;
  readFailures = 0;
  simulationFailure: KeeperError | undefined;
  afterSimulate: (() => void) | undefined;
  afterSign: (() => void) | undefined;
  broadcastFailure: KeeperError | undefined;
  receiptMode: "never" | "always" | "after-broadcast" = "after-broadcast";
  receiptConfirmed = true;
  receiptConfirmations = 1;
  receiptBlockHash = keccak256(toHex("receipt block"));
  receiptSuccess = true;
  validationKeeper = KEEPER_ADDRESS;
  validationControllerCodeHash = CONTROLLER_CODE_HASH;
  coreVerifications: CoreVerification[] = [satisfiedVerification];

  validateCalls = 0;
  validateSignedCalls = 0;
  readCalls = 0;
  simulateCalls = 0;
  signCalls = 0;
  broadcastCalls = 0;
  receiptCalls = 0;
  verifyCalls = 0;
  readonly broadcastRawTransactions: Hex[] = [];
  lastSigned: SignedAction | undefined;

  async validateDeployment(): Promise<DeploymentValidation> {
    this.validateCalls += 1;
    return {
      chainId: 998,
      checkpointBlockHash: null,
      checkpointBlockNumber: null,
      controller: CONTROLLER,
      controllerCodeHash: this.validationControllerCodeHash,
      coreAccountExists: true,
      coreWriter: CORE_WRITER_ADDRESS,
      coreWriterAccount: CONTROLLER,
      interfaceVersion: 1n,
      keeper: this.validationKeeper,
      vault: VAULT,
      vaultCodeHash: VAULT_CODE_HASH,
    };
  }

  async readSnapshot(): Promise<EpochSnapshot> {
    this.readCalls += 1;
    if (this.readFailures > 0) {
      this.readFailures -= 1;
      throw new KeeperError("temporary RPC error", "rpc_failure", true);
    }
    return this.snapshotSequence.shift() ?? this.currentSnapshot;
  }

  async hasKeeperRole(): Promise<boolean> {
    return this.role;
  }

  async getBalance(): Promise<bigint> {
    return this.balance;
  }

  async simulateAction(
    observed: EpochSnapshot,
    maxOperations: number,
    _gasCap: bigint,
  ): Promise<SimulatedAction> {
    this.simulateCalls += 1;
    if (this.simulationFailure !== undefined) throw this.simulationFailure;
    this.afterSimulate?.();
    const data = toHex(`advance:${observed.stateHash}:${maxOperations}`);
    return {
      action: observed.action,
      actionKey: keccak256(
        toHex(
          `${observed.epoch}:${observed.phase}:${observed.action}:${observed.stateVersion}:${observed.stateHash}`,
        ),
      ),
      data,
      epoch: observed.epoch,
      gasEstimate: this.gasEstimate,
      maxOperations,
      phase: observed.phase,
      planHash: observed.planHash,
      stateHash: observed.stateHash,
      stateVersion: observed.stateVersion,
      to: CONTROLLER,
      value: 0n,
    };
  }

  async getPendingNonce(): Promise<number> {
    return this.pendingNonce;
  }

  async getLatestNonce(): Promise<number> {
    return this.latestNonce;
  }

  async signAction(
    action: SimulatedAction,
    nonce: number,
    gasLimit: bigint,
  ): Promise<SignedAction> {
    this.signCalls += 1;
    const rawTransaction = toHex(
      `signed:${action.actionKey}:${nonce}:${gasLimit}:${this.signCalls}`,
    );
    const signed: SignedAction = {
      action: action.action,
      actionKey: action.actionKey,
      epoch: action.epoch,
      gasLimit,
      maxFeePerGas: 1_000_000_000n,
      maxOperations: action.maxOperations,
      nonce,
      phase: action.phase,
      planHash: action.planHash,
      rawTransaction,
      stateHash: action.stateHash,
      stateVersion: action.stateVersion,
      transactionHash: keccak256(rawTransaction),
    };
    this.afterSign?.();
    this.lastSigned = signed;
    return signed;
  }

  async validateSignedAction(_action: SignedAction): Promise<void> {
    this.validateSignedCalls += 1;
  }

  async broadcast(rawTransaction: Hex): Promise<Hex> {
    this.broadcastCalls += 1;
    this.broadcastRawTransactions.push(rawTransaction);
    if (this.broadcastFailure !== undefined) throw this.broadcastFailure;
    return keccak256(rawTransaction);
  }

  async getReceipt(transactionHash: Hex): Promise<TransactionReceipt | null> {
    this.receiptCalls += 1;
    if (
      this.receiptMode === "never" ||
      (this.receiptMode === "after-broadcast" && this.broadcastCalls === 0)
    ) {
      return null;
    }
    return {
      blockHash: this.receiptBlockHash,
      blockNumber: 101n,
      confirmed: this.receiptConfirmed,
      confirmations: this.receiptConfirmations,
      effectiveGasPrice: 1_000_000_000n,
      gasUsed: 90_000n,
      success: this.receiptSuccess,
      transactionHash,
    };
  }

  async verifyCoreState(_action: ActionIdentity): Promise<CoreVerification> {
    this.verifyCalls += 1;
    return this.coreVerifications.shift() ?? satisfiedVerification;
  }
}

function configuration(dryRun: boolean, overrides: Record<string, string> = {}): KeeperConfig {
  const environment: Record<string, string> = {
    ALERTS_ENABLED: "false",
    ALERT_ACCOUNTING_FAILURE_THRESHOLD: "2",
    ALERT_COOLDOWN_MS: "0",
    ALERT_DRAWDOWN_BPS: "1000",
    ALERT_LOW_GAS_BALANCE_WEI: "3000000000000000000",
    ALERT_MISSED_WINDOW_GRACE_MS: "0",
    ALERT_REPEATED_FAILURE_THRESHOLD: "2",
    CONTROLLER_ADDRESS: CONTROLLER,
    CORE_ACTION_TIMEOUT_MS: "1000",
    CORE_POLL_INTERVAL_MS: "250",
    DEPLOYMENT_NAMESPACE: `test-${Date.now()}-${Math.random()}`.replaceAll(".", "-"),
    DRY_RUN: String(dryRun),
    GAS_LIMIT_BUFFER_BPS: "12000",
    HOST_INSTANCE_ID: "keeper-test-host-0001",
    KEEPER_ADDRESS,
    LOG_LEVEL: "error",
    MAX_FEE_PER_GAS_WEI: "1000000000000",
    METRICS_ENABLED: "false",
    MINIMUM_HYPE_BALANCE_WEI: "50000000000000000",
    NETWORK: "testnet",
    RECEIPT_POLL_INTERVAL_MS: "100",
    RECEIPT_TIMEOUT_MS: "1000",
    RETRY_INITIAL_DELAY_MS: "50",
    RETRY_JITTER_BPS: "0",
    RETRY_MAX_ATTEMPTS: "3",
    RETRY_MAX_DELAY_MS: "200",
    RPC_URL: "https://rpc.hyperliquid-testnet.xyz/evm",
    VAULT_ADDRESS: VAULT,
    ...overrides,
  };
  if (!dryRun) environment.KEEPER_PRIVATE_KEY = PRIVATE_KEY;
  return loadConfig(environment);
}

function journalPath(): string {
  const directory = mkdtempSync(join(tmpdir(), "cake-keeper-test-"));
  temporaryDirectories.push(directory);
  return join(directory, "keeper.sqlite");
}

function openJournal(
  path = journalPath(),
  now: () => number = Date.now,
): KeeperJournal {
  journalPid += 1;
  return new KeeperJournal(path, {
    hostname: "keeper-test",
    hostIdentity: "keeper-test-host-0001",
    isProcessAlive: () => false,
    now,
    pid: journalPid,
    processStartedAtMs: journalPid,
  });
}

function harness(options: {
  readonly admissionAllowed?: () => boolean;
  readonly config?: KeeperConfig;
  readonly gateway?: FakeGateway;
  readonly hooks?: KeeperHooks;
  readonly journal?: KeeperJournal;
} = {}) {
  const config = options.config ?? configuration(false);
  const gateway = options.gateway ?? new FakeGateway();
  const clock = new FakeClock();
  const alerts = new RecordingAlerts();
  const journal =
    options.journal ?? openJournal(journalPath(), () => clock.now);
  const logger = createLogger({ minimumLevel: "error", output: () => undefined });
  const metrics = new KeeperMetrics({
    mode: config.dryRun ? "dry-run" : config.network,
    network: config.network,
  });
  const keeper = new RebalanceKeeper({
    ...(options.admissionAllowed === undefined
      ? {}
      : { admissionAllowed: options.admissionAllowed }),
    alerts,
    clock,
    config,
    gateway,
    ...(options.hooks === undefined ? {} : { hooks: options.hooks }),
    journal,
    logger,
    metrics,
    random: () => 0,
  });
  return { alerts, clock, config, gateway, journal, keeper, metrics };
}

describe("RebalanceKeeper", () => {
  test("dry-run discovers and simulates a due epoch without signing", async () => {
    const context = harness({ config: configuration(true) });
    try {
      expect(await context.keeper.initialize()).toMatchObject({ chainId: 998 });
      expect(await context.keeper.runCycle()).toBe("dry_run");
      expect(context.gateway.simulateCalls).toBe(1);
      expect(context.gateway.signCalls).toBe(0);
      expect(context.gateway.broadcastCalls).toBe(0);
      expect(context.journal.getActive()).toBeNull();
    } finally {
      context.journal.close();
    }
  });

  test.each([
    ["paused", { paused: true }, true, 10n ** 20n, "paused"],
    ["risk trip", { riskTripped: true }, true, 10n ** 20n, "drawdown_risk_trip"],
    ["accounting failure", { accountingHealthy: false }, true, 10n ** 20n, "accounting_read_failure"],
    ["role loss", {}, false, 10n ** 20n, "role_loss"],
    ["insufficient HYPE", {}, true, 1n, "low_gas"],
  ] as const)(
    "fails closed on %s",
    async (_name, stateOverrides, role, balance, alertType) => {
      const gateway = new FakeGateway();
      gateway.currentSnapshot = snapshot(stateOverrides);
      gateway.role = role;
      gateway.balance = balance;
      const context = harness({ gateway });
      try {
        expect(await context.keeper.runCycle()).toBe("blocked");
        expect(gateway.simulateCalls).toBe(0);
        expect(gateway.signCalls).toBe(0);
        expect(context.alerts.alerts.some((alert) => alert.type === alertType)).toBe(true);
      } finally {
        context.journal.close();
      }
    },
  );

  test("blocks a stale trading plan but permits its on-chain expiry action", async () => {
    const blockedGateway = new FakeGateway();
    blockedGateway.currentSnapshot = snapshot({
      planExpiresAt: 1_000n,
      windowClosesAt: 1_000n,
    });
    const blocked = harness({ config: configuration(true), gateway: blockedGateway });
    try {
      expect(await blocked.keeper.runCycle()).toBe("blocked");
      expect(blockedGateway.simulateCalls).toBe(0);
      expect(blocked.alerts.alerts.some((alert) => alert.type === "stale_plan")).toBe(true);
    } finally {
      blocked.journal.close();
    }

    const recoveryGateway = new FakeGateway();
    recoveryGateway.currentSnapshot = snapshot({
      action: 6,
      phase: 7,
      planExpiresAt: 1_000n,
      windowClosesAt: 1_000n,
    });
    const recovery = harness({ config: configuration(true), gateway: recoveryGateway });
    try {
      expect(await recovery.keeper.runCycle()).toBe("dry_run");
      expect(recoveryGateway.simulateCalls).toBe(1);
    } finally {
      recovery.journal.close();
    }
  });

  test("rejects a buffered gas estimate above the action cap", async () => {
    const gateway = new FakeGateway();
    gateway.gasEstimate = 3_000_000n;
    const context = harness({ config: configuration(true), gateway });
    try {
      await expect(context.keeper.runCycle()).rejects.toMatchObject({
        reason: "gas_cap_exceeded",
      });
      expect(gateway.signCalls).toBe(0);
    } finally {
      context.journal.close();
    }
  });

  test("durably quarantines a deterministic simulation failure until state changes", async () => {
    const path = journalPath();
    const firstJournal = openJournal(path);
    const firstGateway = new FakeGateway();
    firstGateway.simulationFailure = new KeeperError(
      "advanceRebalance reverted",
      "contract_revert",
      false,
    );
    const first = harness({ gateway: firstGateway, journal: firstJournal });
    await expect(first.keeper.runCycle()).rejects.toMatchObject({
      reason: "contract_revert",
    });
    expect(firstJournal.getAdmissionQuarantine()).toMatchObject({
      epoch: 7n,
      failureReason: "contract_revert",
      stateVersion: 3n,
    });
    expect(await first.keeper.runCycle()).toBe("blocked");
    expect(firstGateway.simulateCalls).toBe(1);
    firstJournal.close({ releaseProcessLock: false });

    const secondJournal = openJournal(path);
    const secondGateway = new FakeGateway();
    secondGateway.simulationFailure = new KeeperError(
      "must not be called for unchanged quarantined state",
      "contract_revert",
      false,
    );
    const second = harness({ gateway: secondGateway, journal: secondJournal });
    try {
      expect(await second.keeper.runCycle()).toBe("blocked");
      expect(secondGateway.simulateCalls).toBe(0);

      secondGateway.simulationFailure = undefined;
      secondGateway.currentSnapshot = snapshot({
        blockNumber: 101n,
        blockTimestamp: 1_001n,
        stateHash: keccak256(toHex("changed state")),
        stateVersion: 4n,
      });
      expect(await second.keeper.runCycle()).toBe("verified");
      expect(secondGateway.simulateCalls).toBe(2);
      expect(secondJournal.getAdmissionQuarantine()).toBeNull();
    } finally {
      secondJournal.close();
    }
  });

  test("re-evaluates a gas-cap quarantine after admission policy changes", async () => {
    const path = journalPath();
    const firstJournal = openJournal(path);
    const firstGateway = new FakeGateway();
    firstGateway.gasEstimate = 1_700_000n;
    const first = harness({
      config: configuration(true),
      gateway: firstGateway,
      journal: firstJournal,
    });
    await expect(first.keeper.runCycle()).rejects.toMatchObject({
      reason: "gas_cap_exceeded",
    });
    expect(firstJournal.getAdmissionQuarantine()?.failureReason).toBe(
      "gas_cap_exceeded",
    );
    firstJournal.close({ releaseProcessLock: false });

    const secondJournal = openJournal(path);
    const secondGateway = new FakeGateway();
    secondGateway.gasEstimate = 1_700_000n;
    const second = harness({
      config: configuration(true, { GAS_LIMIT_BUFFER_BPS: "10000" }),
      gateway: secondGateway,
      journal: secondJournal,
    });
    try {
      expect(await second.keeper.runCycle()).toBe("dry_run");
      expect(secondGateway.simulateCalls).toBe(1);
      expect(secondJournal.getAdmissionQuarantine()).toBeNull();
    } finally {
      secondJournal.close();
    }
  });

  test("closes admission before signing when shutdown starts during preparation", async () => {
    let admissionAllowed = true;
    const gateway = new FakeGateway();
    gateway.afterSimulate = () => {
      admissionAllowed = false;
    };
    const context = harness({
      admissionAllowed: () => admissionAllowed,
      gateway,
    });
    try {
      expect(await context.keeper.runCycle()).toBe("waiting");
      expect(gateway.simulateCalls).toBe(1);
      expect(gateway.signCalls).toBe(0);
      expect(gateway.broadcastCalls).toBe(0);
      expect(context.journal.getActive()).toBeNull();
    } finally {
      context.journal.close();
    }
  });

  test("journals bytes signed during shutdown but does not broadcast them", async () => {
    let admissionAllowed = true;
    const gateway = new FakeGateway();
    gateway.afterSign = () => {
      admissionAllowed = false;
    };
    const context = harness({
      admissionAllowed: () => admissionAllowed,
      gateway,
    });
    try {
      expect(await context.keeper.runCycle()).toBe("waiting");
      expect(gateway.signCalls).toBe(1);
      expect(gateway.broadcastCalls).toBe(0);
      expect(context.journal.getActive()?.status).toBe("signed");
    } finally {
      context.journal.close();
    }
  });

  test("rejects an unknown phase even when the action code is recognized", async () => {
    const gateway = new FakeGateway();
    gateway.currentSnapshot = snapshot({ phase: 99 });
    const context = harness({ config: configuration(true), gateway });
    try {
      await expect(context.keeper.runCycle()).rejects.toMatchObject({
        reason: "deployment_mismatch",
      });
      expect(gateway.simulateCalls).toBe(0);
    } finally {
      context.journal.close();
    }
  });

  test("does not simulate an action before its on-chain window opens", async () => {
    const gateway = new FakeGateway();
    gateway.currentSnapshot = snapshot({ windowOpensAt: 1_001n });
    const context = harness({ config: configuration(true), gateway });
    try {
      expect(await context.keeper.runCycle()).toBe("waiting");
      expect(gateway.simulateCalls).toBe(0);
    } finally {
      context.journal.close();
    }
  });

  test("retries transient RPC reads with exponential backoff", async () => {
    const gateway = new FakeGateway();
    gateway.currentSnapshot = snapshot({ action: 0, phase: 0 });
    gateway.readFailures = 2;
    const context = harness({ gateway });
    try {
      expect(await context.keeper.runCycle()).toBe("idle");
      expect(gateway.readCalls).toBe(3);
      expect(context.clock.sleeps).toEqual([50, 100]);
    } finally {
      context.journal.close();
    }
  });

  test("blocks an old RPC head before simulation and alerts with epoch context", async () => {
    const gateway = new FakeGateway();
    gateway.currentSnapshot = snapshot({ blockTimestamp: 900n });
    const context = harness({ config: configuration(true), gateway });
    try {
      await expect(context.keeper.runCycle()).rejects.toMatchObject({
        reason: "accounting_read_failure",
      });
      expect(gateway.simulateCalls).toBe(0);
      expect(gateway.signCalls).toBe(0);
      expect(context.alerts.alerts).toContainEqual(
        expect.objectContaining({
          fields: expect.objectContaining({
            blockNumber: "100",
            epoch: "7",
            failureReason: "accounting_read_failure",
          }),
          type: "accounting_read_failure",
        }),
      );
    } finally {
      context.journal.close();
    }
  });

  test("rejects an RPC head timestamp beyond the allowed future skew", async () => {
    const gateway = new FakeGateway();
    gateway.currentSnapshot = snapshot({ blockTimestamp: 1_016n });
    const context = harness({ config: configuration(true), gateway });
    try {
      await expect(context.keeper.runCycle()).rejects.toMatchObject({
        reason: "accounting_read_failure",
      });
      expect(gateway.simulateCalls).toBe(0);
    } finally {
      context.journal.close();
    }
  });

  test("rejects a regressing RPC head between cycles", async () => {
    const gateway = new FakeGateway();
    gateway.currentSnapshot = snapshot({ action: 0, phase: 0 });
    const context = harness({ config: configuration(true), gateway });
    try {
      expect(await context.keeper.runCycle()).toBe("idle");
      gateway.currentSnapshot = snapshot({
        action: 0,
        blockNumber: 99n,
        phase: 0,
      });
      await expect(context.keeper.runCycle()).rejects.toMatchObject({
        reason: "accounting_read_failure",
      });
      expect(gateway.simulateCalls).toBe(0);
    } finally {
      context.journal.close();
    }
  });

  test("rejects a cached RPC head that exceeds the configured stall limit", async () => {
    const gateway = new FakeGateway();
    gateway.currentSnapshot = snapshot({ action: 0, phase: 0 });
    const context = harness({
      config: configuration(true, {
        MAX_CHAIN_HEAD_AGE_MS: "120000",
        MAX_CHAIN_HEAD_STALL_MS: "1000",
      }),
      gateway,
    });
    try {
      expect(await context.keeper.runCycle()).toBe("idle");
      context.clock.now += 1_001;
      await expect(context.keeper.runCycle()).rejects.toMatchObject({
        reason: "accounting_read_failure",
      });
      expect(gateway.simulateCalls).toBe(0);
    } finally {
      context.journal.close();
    }
  });

  test("persists before broadcast and recovers the identical signed transaction", async () => {
    const path = journalPath();
    const firstJournal = openJournal(path);
    const firstGateway = new FakeGateway();
    const crash = new Error("simulated crash after durable signing");
    const first = harness({
      gateway: firstGateway,
      hooks: { afterSignedPersisted: () => { throw crash; } },
      journal: firstJournal,
    });
    await expect(first.keeper.runCycle()).rejects.toBe(crash);
    const persisted = firstJournal.getActive();
    expect(persisted?.status).toBe("signed");
    expect(first.metrics.registry.render()).toContain(
      "cake_keeper_journal_backlog 1",
    );
    if (persisted === null) throw new Error("expected a persisted signed action");
    expect(firstGateway.broadcastCalls).toBe(0);
    firstJournal.close({ releaseProcessLock: false });

    const secondJournal = openJournal(path);
    const secondGateway = new FakeGateway();
    const second = harness({ gateway: secondGateway, journal: secondJournal });
    try {
      expect(await second.keeper.runCycle()).toBe("verified");
      expect(secondGateway.signCalls).toBe(0);
      expect(secondGateway.broadcastCalls).toBe(1);
      expect(secondGateway.broadcastRawTransactions).toEqual([
        persisted.rawTransaction,
      ]);
      expect(secondJournal.getActive()).toBeNull();
      expect(second.metrics.registry.render()).toContain(
        "cake_keeper_journal_backlog 0",
      );
    } finally {
      secondJournal.close();
    }
  });

  test("dry-run recovery never broadcasts a previously signed live transaction", async () => {
    const path = journalPath();
    const firstJournal = openJournal(path);
    const first = harness({
      hooks: {
        afterSignedPersisted: () => {
          throw new Error("stop after signing");
        },
      },
      journal: firstJournal,
    });
    await expect(first.keeper.runCycle()).rejects.toThrow("stop after signing");
    firstJournal.close({ releaseProcessLock: false });

    const secondJournal = openJournal(path);
    const gateway = new FakeGateway();
    const second = harness({
      config: configuration(true),
      gateway,
      journal: secondJournal,
    });
    try {
      expect(await second.keeper.runCycle()).toBe("blocked");
      expect(gateway.broadcastCalls).toBe(0);
      expect(gateway.signCalls).toBe(0);
      expect(secondJournal.getActive()?.status).toBe("signed");
    } finally {
      secondJournal.close();
    }
  });

  test("shutdown admission gate holds recovered signed bytes without broadcasting", async () => {
    const path = journalPath();
    const firstJournal = openJournal(path);
    const first = harness({
      hooks: {
        afterSignedPersisted: () => {
          throw new Error("stop after durable signing");
        },
      },
      journal: firstJournal,
    });
    await expect(first.keeper.runCycle()).rejects.toThrow(
      "stop after durable signing",
    );
    firstJournal.close({ releaseProcessLock: false });

    const secondJournal = openJournal(path);
    const gateway = new FakeGateway();
    gateway.receiptMode = "never";
    const second = harness({
      admissionAllowed: () => false,
      gateway,
      journal: secondJournal,
    });
    try {
      expect(await second.keeper.runCycle()).toBe("waiting");
      expect(gateway.broadcastCalls).toBe(0);
      expect(gateway.signCalls).toBe(0);
      expect(secondJournal.getActive()?.status).toBe("signed");
    } finally {
      secondJournal.close();
    }
  });

  test("rechecks shutdown admission after recovered transaction simulation", async () => {
    const path = journalPath();
    const firstJournal = openJournal(path);
    const first = harness({
      hooks: {
        afterSignedPersisted: () => {
          throw new Error("stop after durable signing");
        },
      },
      journal: firstJournal,
    });
    await expect(first.keeper.runCycle()).rejects.toThrow(
      "stop after durable signing",
    );
    firstJournal.close({ releaseProcessLock: false });

    let admissionAllowed = true;
    const secondJournal = openJournal(path);
    const gateway = new FakeGateway();
    gateway.receiptMode = "never";
    gateway.afterSimulate = () => {
      admissionAllowed = false;
    };
    const second = harness({
      admissionAllowed: () => admissionAllowed,
      gateway,
      journal: secondJournal,
    });
    try {
      expect(await second.keeper.runCycle()).toBe("waiting");
      expect(gateway.simulateCalls).toBe(1);
      expect(gateway.validateSignedCalls).toBe(1);
      expect(gateway.broadcastCalls).toBe(0);
      expect(secondJournal.getActive()?.status).toBe("signed");
    } finally {
      secondJournal.close();
    }
  });

  test("does not broadcast a recovered signed action after its plan expires", async () => {
    const path = journalPath();
    const firstJournal = openJournal(path);
    const firstGateway = new FakeGateway();
    const first = harness({
      gateway: firstGateway,
      hooks: {
        afterSignedPersisted: () => {
          throw new Error("stop after signing");
        },
      },
      journal: firstJournal,
    });
    await expect(first.keeper.runCycle()).rejects.toThrow("stop after signing");
    firstJournal.close({ releaseProcessLock: false });

    const secondJournal = openJournal(path);
    const secondGateway = new FakeGateway();
    secondGateway.currentSnapshot = snapshot({
      planExpiresAt: 1_000n,
      windowClosesAt: 1_000n,
    });
    const second = harness({ gateway: secondGateway, journal: secondJournal });
    try {
      expect(await second.keeper.runCycle()).toBe("blocked");
      expect(secondGateway.broadcastCalls).toBe(0);
      expect(secondJournal.getActive()?.status).toBe("signed");
      expect(second.alerts.alerts.some((alert) => alert.type === "stale_plan")).toBe(true);
    } finally {
      secondJournal.close();
    }
  });

  test("recovers an ambiguous broadcast without signing a second transaction", async () => {
    const path = journalPath();
    const firstJournal = openJournal(path);
    const firstGateway = new FakeGateway();
    firstGateway.broadcastFailure = new KeeperError(
      "RPC disconnected after accepting bytes",
      "rpc_failure",
      true,
    );
    const first = harness({ gateway: firstGateway, journal: firstJournal });
    await expect(first.keeper.runCycle()).rejects.toMatchObject({
      reason: "rpc_failure",
    });
    const persisted = firstJournal.getActive();
    expect(persisted?.status).toBe("broadcast");
    expect(new Set(firstGateway.broadcastRawTransactions).size).toBe(1);
    firstJournal.close({ releaseProcessLock: false });

    const secondJournal = openJournal(path);
    const secondGateway = new FakeGateway();
    secondGateway.receiptMode = "always";
    const second = harness({ gateway: secondGateway, journal: secondJournal });
    try {
      expect(await second.keeper.runCycle()).toBe("verified");
      expect(secondGateway.signCalls).toBe(0);
      expect(secondGateway.broadcastCalls).toBe(0);
      expect(secondJournal.getActive()).toBeNull();
    } finally {
      secondJournal.close();
    }
  });

  test("resumes only HyperCore verification after a mined-state crash", async () => {
    const path = journalPath();
    const firstJournal = openJournal(path);
    const crash = new Error("simulated crash after receipt persistence");
    const firstGateway = new FakeGateway();
    const first = harness({
      gateway: firstGateway,
      hooks: { afterMinedPersisted: () => { throw crash; } },
      journal: firstJournal,
    });
    await expect(first.keeper.runCycle()).rejects.toBe(crash);
    expect(firstJournal.getActive()?.status).toBe("mined");
    firstJournal.close({ releaseProcessLock: false });

    const secondJournal = openJournal(path);
    const secondGateway = new FakeGateway();
    secondGateway.receiptMode = "always";
    const second = harness({ gateway: secondGateway, journal: secondJournal });
    try {
      expect(await second.keeper.runCycle()).toBe("verified");
      expect(secondGateway.receiptCalls).toBe(2);
      expect(secondGateway.broadcastCalls).toBe(0);
      expect(secondGateway.signCalls).toBe(0);
      expect(secondGateway.verifyCalls).toBe(1);
    } finally {
      secondJournal.close();
    }
  });

  test("recovery never verifies a durably mined reverted receipt", async () => {
    const path = journalPath();
    const firstJournal = openJournal(path);
    const gateway = new FakeGateway();
    gateway.receiptSuccess = false;
    const first = harness({
      gateway,
      hooks: {
        afterMinedPersisted: () => {
          throw new Error("stop after reverted receipt persistence");
        },
      },
      journal: firstJournal,
    });
    await expect(first.keeper.runCycle()).rejects.toThrow(
      "stop after reverted receipt persistence",
    );
    expect(firstJournal.getActive()?.receipt?.success).toBe(false);
    firstJournal.close({ releaseProcessLock: false });

    const secondJournal = openJournal(path);
    const secondGateway = new FakeGateway();
    secondGateway.receiptMode = "always";
    secondGateway.receiptSuccess = false;
    const second = harness({ gateway: secondGateway, journal: secondJournal });
    try {
      expect(await second.keeper.runCycle()).toBe("blocked");
      expect(secondGateway.verifyCalls).toBe(0);
      expect(secondJournal.getActive()).toBeNull();
      expect(secondJournal.list()[0]?.failureReason).toBe("receipt_reverted");
    } finally {
      secondJournal.close();
    }
  });

  test("rechecks pause and accounting guards after simulation before signing", async () => {
    const gateway = new FakeGateway();
    gateway.snapshotSequence = [
      snapshot(),
      snapshot({ paused: true }),
    ];
    const context = harness({ gateway });
    try {
      expect(await context.keeper.runCycle()).toBe("blocked");
      expect(gateway.simulateCalls).toBe(1);
      expect(gateway.signCalls).toBe(0);
      expect(context.alerts.alerts.some((alert) => alert.type === "paused")).toBe(true);
    } finally {
      context.journal.close();
    }
  });

  test("does not automatically resubmit a reverted receipt for unchanged state", async () => {
    const gateway = new FakeGateway();
    gateway.receiptSuccess = false;
    const context = harness({ gateway });
    try {
      expect(await context.keeper.runCycle()).toBe("blocked");
      expect(gateway.signCalls).toBe(1);
      expect(context.journal.list()[0]?.status).toBe("failed");
      expect(context.journal.getAdmissionQuarantine()?.failureReason).toBe(
        "receipt_reverted",
      );

      expect(await context.keeper.runCycle()).toBe("blocked");
      expect(gateway.signCalls).toBe(1);
      expect(gateway.broadcastCalls).toBe(1);
      expect(gateway.simulateCalls).toBe(2);
    } finally {
      context.journal.close();
    }
  });

  test("does not resubmit while a delayed CoreWriter action remains pending", async () => {
    const gateway = new FakeGateway();
    gateway.coreVerifications = Array.from({ length: 4 }, () => ({
      ...satisfiedVerification,
      filledOrders: 0,
      openOrders: 1,
      partialFillOrders: 1,
      status: "pending" as const,
    }));
    const context = harness({ gateway });
    try {
      expect(await context.keeper.runCycle()).toBe("waiting");
      expect(context.journal.getActive()?.status).toBe("mined");
      expect(gateway.broadcastCalls).toBe(1);
      expect(gateway.verifyCalls).toBe(4);

      gateway.coreVerifications = [satisfiedVerification];
      expect(await context.keeper.runCycle()).toBe("verified");
      expect(gateway.verifyCalls).toBe(5);
      expect(gateway.broadcastCalls).toBe(1);
      expect(gateway.signCalls).toBe(1);
      expect(context.alerts.alerts.some((alert) => alert.type === "core_action_delayed")).toBe(true);
    } finally {
      context.journal.close();
    }
  });

  test("fails closed when a recovery journal is opened under another signer", async () => {
    const path = journalPath();
    const firstJournal = openJournal(path);
    const first = harness({
      hooks: {
        afterSignedPersisted: () => {
          throw new Error("stop after signing");
        },
      },
      journal: firstJournal,
    });
    await expect(first.keeper.runCycle()).rejects.toThrow("stop after signing");
    firstJournal.close({ releaseProcessLock: false });

    const secondJournal = openJournal(path);
    const gateway = new FakeGateway();
    gateway.validationKeeper = getAddress(
      "0x3000000000000000000000000000000000000003",
    );
    const second = harness({ gateway, journal: secondJournal });
    try {
      await expect(second.keeper.runCycle()).rejects.toThrow(
        "different chain, deployment, code identity, or signer",
      );
      expect(gateway.broadcastCalls).toBe(0);
    } finally {
      secondJournal.close();
    }
  });

  test("does not rebroadcast a recovered action without its worst-case gas reserve", async () => {
    const path = journalPath();
    const firstJournal = openJournal(path);
    const first = harness({
      hooks: {
        afterSignedPersisted: () => {
          throw new Error("stop after signing");
        },
      },
      journal: firstJournal,
    });
    await expect(first.keeper.runCycle()).rejects.toThrow("stop after signing");
    const signed = firstJournal.getActive();
    if (signed === null) throw new Error("expected signed action");
    firstJournal.close({ releaseProcessLock: false });

    const secondJournal = openJournal(path);
    const gateway = new FakeGateway();
    gateway.balance =
      configuration(false).gas.minimumHypeBalanceWei +
      signed.gasLimit * signed.maxFeePerGas -
      1n;
    const second = harness({ gateway, journal: secondJournal });
    try {
      expect(await second.keeper.runCycle()).toBe("blocked");
      expect(gateway.broadcastCalls).toBe(0);
      expect(secondJournal.getActive()?.status).toBe("signed");
      expect(second.alerts.alerts.some((alert) => alert.type === "low_gas")).toBe(true);
    } finally {
      secondJournal.close();
    }
  });

  test("does not recover bytes that exceed a newly tightened transaction policy", async () => {
    const path = journalPath();
    const firstJournal = openJournal(path);
    const first = harness({
      hooks: {
        afterSignedPersisted: () => {
          throw new Error("stop after signing");
        },
      },
      journal: firstJournal,
    });
    await expect(first.keeper.runCycle()).rejects.toThrow("stop after signing");
    firstJournal.close({ releaseProcessLock: false });

    const secondJournal = openJournal(path);
    const gateway = new FakeGateway();
    const second = harness({
      config: configuration(false, { GAS_CAP_SUBMIT_ORDERS: "100000" }),
      gateway,
      journal: secondJournal,
    });
    try {
      await expect(second.keeper.runCycle()).rejects.toMatchObject({
        reason: "deployment_mismatch",
      });
      expect(gateway.broadcastCalls).toBe(0);
      expect(secondJournal.getActive()?.status).toBe("signed");
    } finally {
      secondJournal.close();
    }
  });

  test("never rebroadcasts a dropped transaction after on-chain state changes", async () => {
    const path = journalPath();
    const firstJournal = openJournal(path);
    const firstGateway = new FakeGateway();
    firstGateway.broadcastFailure = new KeeperError(
      "ambiguous disconnect",
      "rpc_failure",
      true,
    );
    const first = harness({ gateway: firstGateway, journal: firstJournal });
    await expect(first.keeper.runCycle()).rejects.toMatchObject({ reason: "rpc_failure" });
    firstJournal.close({ releaseProcessLock: false });

    const secondJournal = openJournal(path);
    const gateway = new FakeGateway();
    gateway.receiptMode = "never";
    gateway.currentSnapshot = snapshot({ stateHash: keccak256(toHex("advanced")) });
    const second = harness({ gateway, journal: secondJournal });
    try {
      expect(await second.keeper.runCycle()).toBe("waiting");
      expect(gateway.broadcastCalls).toBe(0);
      expect(secondJournal.getActive()?.status).toBe("broadcast");
    } finally {
      secondJournal.close();
    }
  });

  test("reconciles a removed receipt before any CoreWriter verification", async () => {
    const path = journalPath();
    const firstJournal = openJournal(path);
    const first = harness({
      hooks: {
        afterMinedPersisted: () => {
          throw new Error("stop after mining");
        },
      },
      journal: firstJournal,
    });
    await expect(first.keeper.runCycle()).rejects.toThrow("stop after mining");
    firstJournal.close({ releaseProcessLock: false });

    const secondJournal = openJournal(path);
    const missingGateway = new FakeGateway();
    missingGateway.receiptMode = "never";
    const missing = harness({ gateway: missingGateway, journal: secondJournal });
    expect(await missing.keeper.runCycle()).toBe("waiting");
    expect(missingGateway.verifyCalls).toBe(0);
    expect(secondJournal.getActive()?.status).toBe("broadcast");
    expect(missing.alerts.alerts.some((alert) => alert.key.startsWith("receipt_reorg:"))).toBe(true);
    secondJournal.close();

    const thirdJournal = openJournal(path);
    const canonicalGateway = new FakeGateway();
    canonicalGateway.receiptMode = "always";
    const recovered = harness({ gateway: canonicalGateway, journal: thirdJournal });
    try {
      expect(await recovered.keeper.runCycle()).toBe("verified");
      expect(canonicalGateway.broadcastCalls).toBe(0);
      expect(thirdJournal.getActive()).toBeNull();
    } finally {
      thirdJournal.close();
    }
  });

  test("continues safety alerting while a mined CoreWriter action is delayed", async () => {
    const gateway = new FakeGateway();
    gateway.coreVerifications = Array.from({ length: 4 }, () => ({
      ...satisfiedVerification,
      status: "pending" as const,
    }));
    const context = harness({ gateway });
    try {
      expect(await context.keeper.runCycle()).toBe("waiting");
      gateway.currentSnapshot = snapshot({ paused: true });
      gateway.receiptMode = "always";
      gateway.coreVerifications = Array.from({ length: 4 }, () => ({
        ...satisfiedVerification,
        status: "pending" as const,
      }));
      expect(await context.keeper.runCycle()).toBe("waiting");
      expect(context.alerts.alerts.some((alert) => alert.type === "paused")).toBe(true);
      expect(gateway.broadcastCalls).toBe(1);
    } finally {
      context.journal.close();
    }
  });

  test("does not count the same mined receipt twice across delayed verification", async () => {
    const gateway = new FakeGateway();
    gateway.coreVerifications = Array.from({ length: 4 }, () => ({
      ...satisfiedVerification,
      status: "pending" as const,
    }));
    const context = harness({ gateway });
    try {
      expect(await context.keeper.runCycle()).toBe("waiting");
      gateway.receiptMode = "always";
      gateway.coreVerifications = [satisfiedVerification];
      expect(await context.keeper.runCycle()).toBe("verified");
      expect(context.metrics.registry.render()).toContain(
        'cake_keeper_transaction_receipts_total{phase="trading",status="success"} 1',
      );
    } finally {
      context.journal.close();
    }
  });

  test("waits for configured receipt confirmation without rebroadcast or false nonce conflict", async () => {
    const gateway = new FakeGateway();
    gateway.receiptConfirmed = false;
    gateway.latestNonce = 5;
    const context = harness({ gateway });
    try {
      expect(await context.keeper.runCycle()).toBe("waiting");
      expect(context.journal.getActive()?.status).toBe("broadcast");
      expect(gateway.broadcastCalls).toBe(1);
      expect(
        context.alerts.alerts.some((alert) => alert.type === "nonce_conflict"),
      ).toBe(false);

      expect(await context.keeper.runCycle()).toBe("waiting");
      expect(gateway.broadcastCalls).toBe(1);

      gateway.receiptConfirmed = true;
      gateway.receiptConfirmations = 2;
      expect(await context.keeper.runCycle()).toBe("verified");
      expect(gateway.broadcastCalls).toBe(1);
    } finally {
      context.journal.close();
    }
  });
});
