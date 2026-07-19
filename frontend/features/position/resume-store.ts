import type {
  PendingSubmissionInput,
  ReconciliationInput,
} from "./coordinator";
import type {
  Address,
  DeploymentConfig,
  ExpectedEffect,
  Hash,
} from "./model";
import { isAddress, isHash, sameAddress } from "./validation";

const SCHEMA_VERSION = 1;
const MAX_RECORD_AGE_MILLISECONDS = 30 * 24 * 60 * 60 * 1_000;
const UINT256_MAX = (1n << 256n) - 1n;

type SerializedEffect =
  | ({
      kind: "position-updated";
      account: Address;
      eventSender: Address;
    } & (
      | {
          action: "deposit";
          receiver: Address;
          assetsIn: string;
          minimumSharesOut: string;
        }
      | {
          action: "mint";
          receiver: Address;
          sharesOut: string;
          maximumAssetsIn: string;
        }
      | {
          action: "withdraw";
          receiver: Address;
          owner: Address;
          assetsOut: string;
          maximumSharesIn: string;
        }
      | {
          action: "redeem";
          receiver: Address;
          owner: Address;
          sharesIn: string;
          minimumAssetsOut: string;
        }
    ))
  | ({
      kind: "request-recorded";
      account: Address;
      eventSender: Address;
      controller: Address;
      owner: Address;
      deadline: string;
      limit:
        | { kind: "minimum-output"; amount: string }
        | { kind: "maximum-input"; amount: string };
    } & (
      | { direction: "deposit"; requestedAssets: string }
      | { direction: "redeem"; requestedShares: string }
    ))
  | {
      kind: "request-claimed";
      account: Address;
      eventSender: Address;
      direction: "deposit" | "redeem";
      operation: "deposit" | "mint" | "withdraw" | "redeem";
      controller: Address;
      receiver: Address;
      assets: string;
      shares: string;
    }
  | {
      kind: "reward-checkpoint-advanced";
      account: Address;
      previousCheckpointId: string;
      receiver: Address;
      rewardToken: Address;
      claimableAmount: string;
    }
  | {
      kind: "allowance-at-least";
      token: Address;
      owner: Address;
      spender: Address;
      required: string;
    }
  | {
      kind: "allowance-equals";
      token: Address;
      owner: Address;
      spender: Address;
      amount: string;
    };

interface StoredRecord {
  version: typeof SCHEMA_VERSION;
  deploymentId: string;
  chainId: number;
  account: Address;
  vault: Address;
  hash: Hash;
  callFingerprint: Hash;
  expectedEffect: SerializedEffect;
  updatedAtMilliseconds: number;
}

interface StoredPendingSubmission {
  version: typeof SCHEMA_VERSION;
  deploymentId: string;
  chainId: number;
  account: Address;
  callFingerprint: Hash;
  expectedEffect: SerializedEffect;
  updatedAtMilliseconds: number;
}

export interface ResumeStore {
  savePending(input: PendingSubmissionInput): void;
  promote(input: ReconciliationInput): void;
  removePending(callFingerprint: Hash): void;
  listPending(): readonly PendingSubmissionInput[];
  save(input: ReconciliationInput): void;
  replace(previousHash: Hash, input: ReconciliationInput): void;
  remove(hash: Hash): void;
  list(): readonly ReconciliationInput[];
}

export function createBrowserResumeStore(
  config: DeploymentConfig,
  account: Address,
  storage?: Storage,
): ResumeStore {
  const backing = storage ?? (typeof window === "undefined" ? undefined : window.localStorage);
  const key = `cake:transactions:${SCHEMA_VERSION}:${config.id}:${config.chainId}:${account.toLowerCase()}`;
  const pendingKey = `cake:signature-guards:${SCHEMA_VERSION}:${config.id}:${config.chainId}:${account.toLowerCase()}`;

  function readRecords(): StoredRecord[] {
    if (!backing) return [];
    let raw: string | null;
    try {
      raw = backing.getItem(key);
    } catch {
      return [];
    }
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const valid = parsed
        .map((value) => parseRecord(value, config, account))
        .filter((value): value is StoredRecord => value !== null)
        .filter(
          (value) =>
            Date.now() - value.updatedAtMilliseconds <= MAX_RECORD_AGE_MILLISECONDS,
        );
      if (valid.length !== parsed.length) writeRecords(valid);
      return valid;
    } catch {
      try {
        backing.removeItem(key);
      } catch {
        // Storage can be unavailable in privacy modes. Treat it as empty.
      }
      return [];
    }
  }

  function writeRecords(records: readonly StoredRecord[]): boolean {
    if (!backing) return false;
    try {
      backing.setItem(key, JSON.stringify(records.slice(-10)));
      return true;
    } catch {
      // Persistence is a recovery enhancement; chain execution must remain usable
      // when local storage is blocked or full.
      return false;
    }
  }

  function readPending(): StoredPendingSubmission[] {
    if (!backing) return [];
    let raw: string | null;
    try {
      raw = backing.getItem(pendingKey);
    } catch {
      return [];
    }
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const valid = parsed
        .map((value) => parsePending(value, config, account))
        .filter((value): value is StoredPendingSubmission => value !== null)
        .filter(
          (value) =>
            Date.now() - value.updatedAtMilliseconds <= MAX_RECORD_AGE_MILLISECONDS,
        );
      if (valid.length !== parsed.length) writePending(valid);
      return valid;
    } catch {
      try {
        backing.removeItem(pendingKey);
      } catch {
        // Treat unavailable privacy-mode storage as empty.
      }
      return [];
    }
  }

  function writePending(records: readonly StoredPendingSubmission[]): void {
    if (!backing) return;
    try {
      backing.setItem(pendingKey, JSON.stringify(records.slice(-10)));
    } catch {
      // The caller keeps an in-memory guard when persistent storage is unavailable.
    }
  }

  return {
    savePending(input) {
      if (!backing || !sameAddress(effectAccountOf(input.expectedEffect), account)) return;
      const record: StoredPendingSubmission = {
        version: SCHEMA_VERSION,
        deploymentId: config.id,
        chainId: config.chainId,
        account,
        callFingerprint: input.callFingerprint,
        expectedEffect: serializeEffect(input.expectedEffect),
        updatedAtMilliseconds: Date.now(),
      };
      writePending([
        ...readPending().filter(
          (item) => item.callFingerprint !== input.callFingerprint,
        ),
        record,
      ]);
    },
    promote(input) {
      if (!backing || !sameAddress(effectAccountOf(input.expectedEffect), account)) return;
      const record: StoredRecord = {
        version: SCHEMA_VERSION,
        deploymentId: config.id,
        chainId: config.chainId,
        account,
        vault: config.vaultAddress,
        hash: input.hash,
        callFingerprint: input.callFingerprint,
        expectedEffect: serializeEffect(input.expectedEffect),
        updatedAtMilliseconds: Date.now(),
      };
      // Write the recoverable hash before clearing the no-hash guard.
      const promoted = writeRecords([
        ...readRecords().filter((item) => item.hash !== input.hash),
        record,
      ]);
      if (promoted) {
        writePending(
          readPending().filter(
            (item) => item.callFingerprint !== input.callFingerprint,
          ),
        );
      }
    },
    removePending(callFingerprint) {
      writePending(
        readPending().filter(
          (record) => record.callFingerprint !== callFingerprint,
        ),
      );
    },
    listPending() {
      return readPending().map((record) => ({
        callFingerprint: record.callFingerprint,
        expectedEffect: deserializeEffect(record.expectedEffect),
      }));
    },
    save(input) {
      if (!backing) return;
      const effectAccount = effectAccountOf(input.expectedEffect);
      if (!sameAddress(effectAccount, account)) return;
      const record: StoredRecord = {
        version: SCHEMA_VERSION,
        deploymentId: config.id,
        chainId: config.chainId,
        account,
        vault: config.vaultAddress,
        hash: input.hash,
        callFingerprint: input.callFingerprint,
        expectedEffect: serializeEffect(input.expectedEffect),
        updatedAtMilliseconds: Date.now(),
      };
      writeRecords([
        ...readRecords().filter((item) => item.hash !== input.hash),
        record,
      ]);
    },
    replace(previousHash, input) {
      if (!backing) return;
      const effectAccount = effectAccountOf(input.expectedEffect);
      if (!sameAddress(effectAccount, account)) return;
      const record: StoredRecord = {
        version: SCHEMA_VERSION,
        deploymentId: config.id,
        chainId: config.chainId,
        account,
        vault: config.vaultAddress,
        hash: input.hash,
        callFingerprint: input.callFingerprint,
        expectedEffect: serializeEffect(input.expectedEffect),
        updatedAtMilliseconds: Date.now(),
      };
      writeRecords([
        ...readRecords().filter(
          (item) => item.hash !== previousHash && item.hash !== input.hash,
        ),
        record,
      ]);
    },
    remove(hash) {
      writeRecords(readRecords().filter((record) => record.hash !== hash));
    },
    list() {
      return readRecords().map((record) => ({
        hash: record.hash,
        callFingerprint: record.callFingerprint,
        expectedEffect: deserializeEffect(record.expectedEffect),
      }));
    },
  };
}

function parseRecord(
  value: unknown,
  config: DeploymentConfig,
  account: Address,
): StoredRecord | null {
  if (!isObject(value)) return null;
  if (
    value.version !== SCHEMA_VERSION ||
    value.deploymentId !== config.id ||
    value.chainId !== config.chainId ||
    typeof value.account !== "string" ||
    !isAddress(value.account) ||
    !sameAddress(value.account, account) ||
    typeof value.vault !== "string" ||
    !isAddress(value.vault) ||
    !sameAddress(value.vault, config.vaultAddress) ||
    typeof value.hash !== "string" ||
    !isHash(value.hash) ||
    typeof value.callFingerprint !== "string" ||
    !isHash(value.callFingerprint) ||
    typeof value.updatedAtMilliseconds !== "number" ||
    !Number.isFinite(value.updatedAtMilliseconds)
  ) {
    return null;
  }

  const expectedEffect = parseSerializedEffect(value.expectedEffect, account, config);
  if (!expectedEffect) return null;
  return {
    version: SCHEMA_VERSION,
    deploymentId: config.id,
    chainId: config.chainId,
    account: value.account,
    vault: value.vault,
    hash: value.hash,
    callFingerprint: value.callFingerprint,
    expectedEffect,
    updatedAtMilliseconds: value.updatedAtMilliseconds,
  };
}

function parsePending(
  value: unknown,
  config: DeploymentConfig,
  account: Address,
): StoredPendingSubmission | null {
  if (!isObject(value)) return null;
  if (
    value.version !== SCHEMA_VERSION ||
    value.deploymentId !== config.id ||
    value.chainId !== config.chainId ||
    typeof value.account !== "string" ||
    !isAddress(value.account) ||
    !sameAddress(value.account, account) ||
    typeof value.callFingerprint !== "string" ||
    !isHash(value.callFingerprint) ||
    typeof value.updatedAtMilliseconds !== "number" ||
    !Number.isFinite(value.updatedAtMilliseconds)
  ) {
    return null;
  }
  const expectedEffect = parseSerializedEffect(value.expectedEffect, account, config);
  if (!expectedEffect) return null;
  return {
    version: SCHEMA_VERSION,
    deploymentId: config.id,
    chainId: config.chainId,
    account: value.account,
    callFingerprint: value.callFingerprint,
    expectedEffect,
    updatedAtMilliseconds: value.updatedAtMilliseconds,
  };
}

function parseSerializedEffect(
  value: unknown,
  account: Address,
  config: DeploymentConfig,
): SerializedEffect | null {
  if (!isObject(value) || typeof value.kind !== "string") return null;
  if (value.kind === "position-updated") {
    if (
      !validEffectAccount(value.account, account) ||
      !validEventSender(value.eventSender, account, config) ||
      !validEffectAccount(value.receiver, account)
    ) {
      return null;
    }
    if (
      value.action === "deposit" &&
      isUnsignedIntegerString(value.assetsIn) &&
      isUnsignedIntegerString(value.minimumSharesOut)
    ) return value as unknown as SerializedEffect;
    if (
      value.action === "mint" &&
      isUnsignedIntegerString(value.sharesOut) &&
      isUnsignedIntegerString(value.maximumAssetsIn)
    ) return value as unknown as SerializedEffect;
    if (
      value.action === "withdraw" &&
      validEffectAccount(value.owner, account) &&
      isUnsignedIntegerString(value.assetsOut) &&
      isUnsignedIntegerString(value.maximumSharesIn)
    ) return value as unknown as SerializedEffect;
    if (
      value.action === "redeem" &&
      validEffectAccount(value.owner, account) &&
      isUnsignedIntegerString(value.sharesIn) &&
      isUnsignedIntegerString(value.minimumAssetsOut)
    ) return value as unknown as SerializedEffect;
    return null;
  }
  if (value.kind === "request-recorded") {
    if (
      !validEffectAccount(value.account, account) ||
      !validEventSender(value.eventSender, account, config) ||
      !validEffectAccount(value.controller, account) ||
      !validEffectAccount(value.owner, account) ||
      !isUnsignedIntegerString(value.deadline) ||
      !isObject(value.limit) ||
      !["minimum-output", "maximum-input"].includes(String(value.limit.kind)) ||
      !isUnsignedIntegerString(value.limit.amount)
    ) return null;
    if (value.direction === "deposit" && isUnsignedIntegerString(value.requestedAssets)) {
      return value as unknown as SerializedEffect;
    }
    if (value.direction === "redeem" && isUnsignedIntegerString(value.requestedShares)) {
      return value as unknown as SerializedEffect;
    }
    return null;
  }
  if (value.kind === "request-claimed") {
    if (
      !validEffectAccount(value.account, account) ||
      !validEventSender(value.eventSender, account, config) ||
      !["deposit", "redeem"].includes(String(value.direction)) ||
      !["deposit", "mint", "withdraw", "redeem"].includes(
        String(value.operation),
      ) ||
      !validEffectAccount(value.controller, account) ||
      !validEffectAccount(value.receiver, account) ||
      !isUnsignedIntegerString(value.assets) ||
      !isUnsignedIntegerString(value.shares)
    ) {
      return null;
    }
    return value as unknown as SerializedEffect;
  }
  if (value.kind === "reward-checkpoint-advanced") {
    if (
      validEffectAccount(value.account, account) &&
      typeof value.previousCheckpointId === "string" &&
      value.previousCheckpointId.length > 0 &&
      validEffectAccount(value.receiver, account) &&
      typeof value.rewardToken === "string" &&
      isAddress(value.rewardToken) &&
      sameAddress(value.rewardToken, config.reward.address) &&
      isUnsignedIntegerString(value.claimableAmount)
    ) {
      return value as unknown as SerializedEffect;
    }
    return null;
  }
  if (value.kind === "allowance-at-least" || value.kind === "allowance-equals") {
    const amount = value.kind === "allowance-at-least" ? value.required : value.amount;
    if (
      validEffectAccount(value.owner, account) &&
      typeof value.token === "string" &&
      isAddress(value.token) &&
      sameAddress(value.token, config.asset.address) &&
      typeof value.spender === "string" &&
      isAddress(value.spender) &&
      config.vaultCallTargets.some((target) => sameAddress(target, value.spender as Address)) &&
      isUnsignedIntegerString(amount)
    ) {
      return value as unknown as SerializedEffect;
    }
  }
  return null;
}

function serializeEffect(effect: ExpectedEffect): SerializedEffect {
  if (effect.kind === "position-updated") {
    switch (effect.action) {
      case "deposit":
        return {
          ...effect,
          assetsIn: effect.assetsIn.toString(),
          minimumSharesOut: effect.minimumSharesOut.toString(),
        };
      case "mint":
        return {
          ...effect,
          sharesOut: effect.sharesOut.toString(),
          maximumAssetsIn: effect.maximumAssetsIn.toString(),
        };
      case "withdraw":
        return {
          ...effect,
          assetsOut: effect.assetsOut.toString(),
          maximumSharesIn: effect.maximumSharesIn.toString(),
        };
      case "redeem":
        return {
          ...effect,
          sharesIn: effect.sharesIn.toString(),
          minimumAssetsOut: effect.minimumAssetsOut.toString(),
        };
    }
  }
  if (effect.kind === "request-recorded") {
    return effect.direction === "deposit"
      ? {
          ...effect,
          requestedAssets: effect.requestedAssets.toString(),
          deadline: effect.deadline.toString(),
          limit: { ...effect.limit, amount: effect.limit.amount.toString() },
        }
      : {
          ...effect,
          requestedShares: effect.requestedShares.toString(),
          deadline: effect.deadline.toString(),
          limit: { ...effect.limit, amount: effect.limit.amount.toString() },
        };
  }
  if (effect.kind === "request-claimed") {
    return {
      ...effect,
      assets: effect.assets.toString(),
      shares: effect.shares.toString(),
    };
  }
  if (effect.kind === "reward-checkpoint-advanced") {
    return { ...effect, claimableAmount: effect.claimableAmount.toString() };
  }
  if (effect.kind === "allowance-at-least") {
    return { ...effect, required: effect.required.toString() };
  }
  if (effect.kind === "allowance-equals") {
    return { ...effect, amount: effect.amount.toString() };
  }
  return effect;
}

function deserializeEffect(effect: SerializedEffect): ExpectedEffect {
  if (effect.kind === "position-updated") {
    switch (effect.action) {
      case "deposit":
        return {
          ...effect,
          assetsIn: BigInt(effect.assetsIn),
          minimumSharesOut: BigInt(effect.minimumSharesOut),
        };
      case "mint":
        return {
          ...effect,
          sharesOut: BigInt(effect.sharesOut),
          maximumAssetsIn: BigInt(effect.maximumAssetsIn),
        };
      case "withdraw":
        return {
          ...effect,
          assetsOut: BigInt(effect.assetsOut),
          maximumSharesIn: BigInt(effect.maximumSharesIn),
        };
      case "redeem":
        return {
          ...effect,
          sharesIn: BigInt(effect.sharesIn),
          minimumAssetsOut: BigInt(effect.minimumAssetsOut),
        };
    }
  }
  if (effect.kind === "request-recorded") {
    return effect.direction === "deposit"
      ? {
          ...effect,
          requestedAssets: BigInt(effect.requestedAssets),
          deadline: BigInt(effect.deadline),
          limit: { ...effect.limit, amount: BigInt(effect.limit.amount) },
        }
      : {
          ...effect,
          requestedShares: BigInt(effect.requestedShares),
          deadline: BigInt(effect.deadline),
          limit: { ...effect.limit, amount: BigInt(effect.limit.amount) },
        };
  }
  if (effect.kind === "request-claimed") {
    return {
      ...effect,
      assets: BigInt(effect.assets),
      shares: BigInt(effect.shares),
    };
  }
  if (effect.kind === "reward-checkpoint-advanced") {
    return { ...effect, claimableAmount: BigInt(effect.claimableAmount) };
  }
  if (effect.kind === "allowance-at-least") {
    return { ...effect, required: BigInt(effect.required) };
  }
  if (effect.kind === "allowance-equals") {
    return { ...effect, amount: BigInt(effect.amount) };
  }
  return effect;
}

function effectAccountOf(effect: ExpectedEffect): Address {
  return effect.kind === "allowance-at-least" || effect.kind === "allowance-equals"
    ? effect.owner
    : effect.account;
}

function validEffectAccount(value: unknown, account: Address): value is Address {
  return typeof value === "string" && isAddress(value) && sameAddress(value, account);
}

function validEventSender(
  value: unknown,
  account: Address,
  config: DeploymentConfig,
): value is Address {
  return (
    typeof value === "string" &&
    isAddress(value) &&
    (sameAddress(value, account) ||
      config.vaultCallTargets.some((target) => sameAddress(target, value)))
  );
}

function isUnsignedIntegerString(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^(?:0|[1-9]\d*)$/.test(value) &&
    BigInt(value) <= UINT256_MAX
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
