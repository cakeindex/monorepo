import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { keccak256, toHex, type Hex } from "viem";

import type { SignedAction, TransactionReceipt } from "../src/domain.ts";
import {
  ActiveActionError,
  JournalInvariantError,
  JournalLockError,
  KeeperJournal,
} from "../src/journal.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop();
    if (directory !== undefined) {
      rmSync(directory, { force: true, recursive: true });
    }
  }
});

function databasePath(): string {
  const directory = mkdtempSync(join(tmpdir(), "cake-keeper-journal-"));
  temporaryDirectories.push(directory);
  return join(directory, "keeper.sqlite");
}

function signedAction(seed: string, nonce = 7): SignedAction {
  const rawTransaction = toHex(`signed transaction ${seed}`);
  return {
    epoch: 42n,
    phase: 2,
    action: 2,
    stateVersion: BigInt(nonce + 1),
    planHash: keccak256(toHex(`plan ${seed}`)),
    stateHash: keccak256(toHex(`state ${seed}`)),
    actionKey: keccak256(toHex(`action ${seed}`)),
    maxOperations: 4,
    nonce,
    rawTransaction,
    transactionHash: keccak256(rawTransaction),
    gasLimit: 500_000n,
    maxFeePerGas: 3_000_000_000n,
  };
}

function receipt(action: SignedAction, success = true): TransactionReceipt {
  return {
    transactionHash: action.transactionHash,
    blockHash: keccak256(toHex("receipt block")),
    blockNumber: 123n,
    confirmed: true,
    confirmations: 1,
    success,
    gasUsed: 321_000n,
    effectiveGasPrice: 2_000_000_000n,
  };
}

function options(pid: number, now: () => number, isAlive = (_pid: number) => false) {
  return {
    hostname: "keeper-test-host",
    hostIdentity: "keeper-test-host-0001",
    pid,
    processStartedAtMs: 100,
    now,
    isProcessAlive: isAlive,
    tokenFactory: () => `lock-token-${pid}`,
  } as const;
}

describe("KeeperJournal", () => {
  test("persists signed bytes before broadcast and recovers each crash boundary", () => {
    const path = databasePath();
    let nowMs = 1_000;
    const action = signedAction("recovery");

    const first = new KeeperJournal(path, options(101, () => nowMs));
    expect(first.journalMode.toLowerCase()).toBe("wal");
    const signed = first.persistSigned(action);
    expect(signed.status).toBe("signed");
    expect(signed.rawTransaction).toBe(action.rawTransaction);
    expect(signed.transactionHash).toBe(action.transactionHash);

    // Simulate a crash after durable signing but before broadcast. The lock row
    // survives because an abrupt process cannot perform normal release.
    first.close({ releaseProcessLock: false });

    nowMs = 2_000;
    const second = new KeeperJournal(path, options(102, () => nowMs));
    expect(second.processLock?.recoveredStaleLock).toBe(true);
    expect(second.getActive()?.rawTransaction).toBe(action.rawTransaction);
    const broadcast = second.markBroadcast(action.actionKey, action.transactionHash);
    expect(broadcast.status).toBe("broadcast");
    expect(broadcast.broadcastAttempts).toBe(1);

    // Crash after broadcast. Recovery sees the same hash and never allocates a
    // new nonce or signs replacement bytes.
    second.close({ releaseProcessLock: false });

    nowMs = 3_000;
    const third = new KeeperJournal(path, options(103, () => nowMs));
    const recovered = third.getActive();
    expect(recovered?.status).toBe("broadcast");
    expect(recovered?.nonce).toBe(action.nonce);
    expect(recovered?.transactionHash).toBe(action.transactionHash);

    const mined = third.markMined(action.actionKey, receipt(action));
    expect(mined.status).toBe("mined");
    expect(mined.receipt?.gasUsed).toBe(321_000n);
    third.close({ releaseProcessLock: false });

    nowMs = 4_000;
    const fourth = new KeeperJournal(path, options(104, () => nowMs));
    expect(fourth.getActive()?.status).toBe("mined");
    expect(fourth.markVerified(action.actionKey).status).toBe("verified");
    expect(fourth.getActive()).toBeNull();
    fourth.close();

    const fifth = new KeeperJournal(path, options(105, () => nowMs));
    expect(fifth.require(action.actionKey).status).toBe("verified");
    expect(fifth.require(action.actionKey).receipt?.blockNumber).toBe(123n);
    fifth.close();
  });

  test("enforces one active action while allowing terminal history", () => {
    const path = databasePath();
    const journal = new KeeperJournal(path, options(201, () => 1_000));
    const first = signedAction("first", 1);
    const second = signedAction("second", 2);

    expect(journal.persistSigned(first).status).toBe("signed");
    expect(journal.persistSigned(first).actionKey).toBe(first.actionKey);
    expect(() => journal.persistSigned(second)).toThrow(ActiveActionError);

    const failed = journal.markFailed(first.actionKey, "rpc_failure", new Error("offline"));
    expect(failed.status).toBe("failed");
    expect(failed.failureReason).toBe("rpc_failure");
    expect(journal.persistSigned(second).status).toBe("signed");
    expect(journal.list()).toHaveLength(2);

    journal.markSuperseded(second.actionKey, "state already advanced");
    expect(journal.getActive()).toBeNull();
    journal.close();
  });

  test("rejects action-key reuse, wrong signed hashes, and invalid transitions", () => {
    const path = databasePath();
    const journal = new KeeperJournal(path, options(301, () => 1_000));
    const action = signedAction("invariants", 5);
    journal.persistSigned(action);

    const changed = { ...action, nonce: 6 };
    expect(() => journal.persistSigned(changed)).toThrow(JournalInvariantError);

    const otherHash = keccak256(toHex("not the signed bytes"));
    const invalidHash = {
      ...signedAction("bad-hash", 6),
      transactionHash: otherHash,
    };
    journal.markFailed(action.actionKey, "rpc_failure");
    expect(() => journal.persistSigned(invalidHash)).toThrow(JournalInvariantError);

    const reverted = signedAction("reverted", 7);
    journal.persistSigned(reverted);
    journal.markMined(reverted.actionKey, receipt(reverted, false));
    expect(() => journal.markVerified(reverted.actionKey)).toThrow(JournalInvariantError);
    expect(journal.markFailed(reverted.actionKey, "receipt_reverted").status).toBe("failed");
    journal.close();
  });

  test("refuses a live singleton and recovers a dead same-host PID", () => {
    const path = databasePath();
    const first = new KeeperJournal(
      path,
      options(401, () => 1_000, (pid) => pid === 401),
    );

    expect(
      () =>
        new KeeperJournal(
          path,
          options(402, () => 2_000, (pid) => pid === 401),
        ),
    ).toThrow(JournalLockError);

    first.close({ releaseProcessLock: false });
    const recovered = new KeeperJournal(path, options(402, () => 3_000));
    expect(recovered.processLock?.recoveredStaleLock).toBe(true);
    expect(recovered.processLock?.pid).toBe(402);
    recovered.close();
  });

  test("recovers a reused current PID by comparing process start identity", () => {
    const path = databasePath();
    const first = new KeeperJournal(path, {
      ...options(450, () => 1_000, () => true),
      processStartedAtMs: 100,
    });
    first.close({ releaseProcessLock: false });

    const recovered = new KeeperJournal(path, {
      ...options(450, () => 2_000, () => true),
      processStartedAtMs: 200,
    });
    expect(recovered.processLock?.recoveredStaleLock).toBe(true);
    recovered.close();
  });

  test("does not steal a lock from another host", () => {
    const path = databasePath();
    const first = new KeeperJournal(path, {
      ...options(501, () => 1_000),
      hostname: "host-a",
      hostIdentity: "host-instance-a-0001",
    });
    first.close({ releaseProcessLock: false });

    expect(
      () =>
        new KeeperJournal(path, {
          ...options(502, () => 2_000),
          hostname: "host-b",
          hostIdentity: "host-instance-b-0001",
        }),
    ).toThrow(JournalLockError);

    const fenced = new KeeperJournal(path, {
      ...options(503, () => 3_000),
      allowFencedCrossHostTakeover: true,
      hostname: "host-b",
      hostIdentity: "host-instance-b-0001",
    });
    expect(fenced.processLock?.fencedCrossHostTakeover).toBe(true);
    expect(fenced.processLock?.recoveredStaleLock).toBe(true);
    fenced.close();
  });

  test("requires fencing when a replacement host reuses the same hostname", () => {
    const path = databasePath();
    const first = new KeeperJournal(path, {
      ...options(550, () => 1_000),
      hostname: "reused-service-name",
      hostIdentity: "host-instance-old-0001",
    });
    first.close({ releaseProcessLock: false });

    expect(
      () =>
        new KeeperJournal(path, {
          ...options(551, () => 2_000),
          hostname: "reused-service-name",
          hostIdentity: "host-instance-new-0001",
        }),
    ).toThrow(JournalLockError);

    const fenced = new KeeperJournal(path, {
      ...options(552, () => 3_000),
      allowFencedCrossHostTakeover: true,
      hostname: "reused-service-name",
      hostIdentity: "host-instance-new-0001",
    });
    expect(fenced.processLock?.fencedCrossHostTakeover).toBe(true);
    fenced.close();
  });

  test("deduplicates alerts durably and emits immediately after resolution", () => {
    const path = databasePath();
    let nowMs = 1_000;
    const first = new KeeperJournal(path, options(601, () => nowMs));

    expect(first.claimAlert("low_gas:keeper", 1_000)).toBe(true);
    nowMs = 1_500;
    expect(first.claimAlert("low_gas:keeper", 1_000)).toBe(false);
    nowMs = 2_000;
    expect(first.claimAlert("low_gas:keeper", 1_000)).toBe(true);
    expect(first.getAlertState("low_gas:keeper")?.emissionCount).toBe(2);
    first.close({ releaseProcessLock: false });

    nowMs = 2_100;
    const second = new KeeperJournal(path, options(602, () => nowMs));
    expect(second.claimAlert("low_gas:keeper", 1_000)).toBe(false);
    expect(second.resolveAlert("low_gas:keeper")?.active).toBe(false);
    expect(second.claimAlert("low_gas:keeper", 1_000)).toBe(true);
    expect(second.getAlertState("low_gas:keeper")?.emissionCount).toBe(3);
    second.close();
  });

  test("sanitizes persisted failure details", () => {
    const path = databasePath();
    const journal = new KeeperJournal(path, options(701, () => 1_000));
    const action = signedAction("redaction");
    journal.persistSigned(action);

    const failed = journal.markFailed(
      action.actionKey,
      "rpc_failure",
      new Error("request https://rpc.invalid/path?token=secret private_key=0x1234"),
    );
    expect(failed.failureDetail).not.toContain("https://rpc.invalid");
    expect(failed.failureDetail).not.toContain("private_key=0x1234");
    journal.close();
  });

  test("persists and clears a deterministic admission quarantine across restart", () => {
    const path = databasePath();
    const input = {
      action: 2,
      epoch: 42n,
      phase: 2,
      planHash: keccak256(toHex("quarantine plan")),
      policyKey: keccak256(toHex("quarantine policy")),
      stateHash: keccak256(toHex("quarantine state hash")),
      stateKey: keccak256(toHex("quarantine state key")),
      stateVersion: 8n,
    };
    const first = new KeeperJournal(path, options(750, () => 1_000));
    const recorded = first.recordAdmissionQuarantine(
      input,
      "contract_revert",
      new Error("RPC https://secret.invalid/?token=hidden reverted"),
    );
    expect(recorded).toMatchObject({
      ...input,
      createdAtMs: 1_000,
      failureReason: "contract_revert",
    });
    expect(recorded.failureDetail).not.toContain("secret.invalid");
    first.close({ releaseProcessLock: false });

    const second = new KeeperJournal(path, options(751, () => 2_000));
    expect(second.getAdmissionQuarantine()).toMatchObject(input);
    expect(second.clearAdmissionQuarantine()).toMatchObject(input);
    expect(second.getAdmissionQuarantine()).toBeNull();
    second.close();
  });

  test("binds an empty journal to one exact deployment and signer identity", () => {
    const path = databasePath();
    const journal = new KeeperJournal(path, options(801, () => 1_000));
    const identity = JSON.stringify({ chainId: 998, controller: "0x01", keeper: "0x02" });
    journal.bindDeployment(identity);
    journal.bindDeployment(identity);
    expect(journal.getDeploymentBinding()).toBe(identity);
    expect(() =>
      journal.bindDeployment(
        JSON.stringify({ chainId: 998, controller: "0x01", keeper: "0x03" }),
      ),
    ).toThrow(JournalInvariantError);
    journal.close();
  });

  test("refuses to guess the deployment identity of an existing unbound history", () => {
    const journal = new KeeperJournal(databasePath(), options(802, () => 1_000));
    journal.persistSigned(signedAction("legacy-unbound"));
    expect(() => journal.bindDeployment("deployment-v1")).toThrow(
      "transaction history but no deployment binding",
    );
    journal.close();
  });

  test("returns reorged receipts to broadcast reconciliation and protects mined rows", () => {
    const journal = new KeeperJournal(databasePath(), options(803, () => 1_000));
    const action = signedAction("reorg");
    journal.persistSigned(action);
    journal.markBroadcast(action.actionKey, action.transactionHash);
    journal.markMined(action.actionKey, receipt(action));
    expect(() => journal.markSuperseded(action.actionKey)).toThrow(
      JournalInvariantError,
    );
    const reorged = journal.markReorged(action.actionKey, "receipt removed");
    expect(reorged.status).toBe("broadcast");
    expect(reorged.receipt).toBeNull();
    expect(reorged.minedAtMs).toBeNull();
    journal.close();
  });

  test("requires a private owner-only directory and secures SQLite sidecars", () => {
    const path = databasePath();
    const directory = join(path, "..");
    const journal = new KeeperJournal(path, options(804, () => 1_000));
    expect(statSync(path).mode & 0o777).toBe(0o600);
    for (const sidecar of [`${path}-wal`, `${path}-shm`]) {
      if (existsSync(sidecar)) expect(statSync(sidecar).mode & 0o777).toBe(0o600);
    }
    journal.close();

    chmodSync(directory, 0o755);
    expect(
      () => new KeeperJournal(join(directory, "other.sqlite"), options(805, () => 2_000)),
    ).toThrow("mode 0700");
  });
});
