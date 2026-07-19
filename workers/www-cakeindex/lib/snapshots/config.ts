import { isAddress, type Address } from "viem";

export interface SnapshotIndexerConfig {
  rpcUrl: string;
  contractAddress: Address;
  deploymentBlock: bigint;
  confirmations: bigint;
  logBlockSpan: bigint;
  maxBackfillBlocks: bigint;
  staleAfterSeconds: bigint;
}

export class SnapshotConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapshotConfigurationError";
  }
}

function required(
  environment: NodeJS.ProcessEnv,
  name: string,
): string {
  const value = environment[name]?.trim();
  if (!value) {
    throw new SnapshotConfigurationError(`${name} is not configured.`);
  }
  return value;
}

function unsignedInteger(
  value: string,
  name: string,
  options: { allowZero?: boolean } = {},
): bigint {
  if (!/^[0-9]+$/.test(value)) {
    throw new SnapshotConfigurationError(`${name} must be an unsigned integer.`);
  }
  const parsed = BigInt(value);
  if (!options.allowZero && parsed === 0n) {
    throw new SnapshotConfigurationError(`${name} must be greater than zero.`);
  }
  return parsed;
}

export function readSnapshotIndexerConfig(
  environment: NodeJS.ProcessEnv = process.env,
): SnapshotIndexerConfig {
  const rpcUrl = required(environment, "CAKE_SNAPSHOT_RPC_URL");
  let parsedRpcUrl: URL;
  try {
    parsedRpcUrl = new URL(rpcUrl);
  } catch {
    throw new SnapshotConfigurationError(
      "CAKE_SNAPSHOT_RPC_URL must be a valid URL.",
    );
  }
  if (parsedRpcUrl.protocol !== "https:" && parsedRpcUrl.protocol !== "http:") {
    throw new SnapshotConfigurationError(
      "CAKE_SNAPSHOT_RPC_URL must use HTTP or HTTPS.",
    );
  }

  const contractAddress = required(
    environment,
    "CAKE_SNAPSHOT_CONTRACT_ADDRESS",
  );
  if (!isAddress(contractAddress, { strict: true })) {
    throw new SnapshotConfigurationError(
      "CAKE_SNAPSHOT_CONTRACT_ADDRESS must be a checksummed EVM address.",
    );
  }

  return {
    rpcUrl,
    contractAddress,
    deploymentBlock: unsignedInteger(
      required(environment, "CAKE_SNAPSHOT_DEPLOYMENT_BLOCK"),
      "CAKE_SNAPSHOT_DEPLOYMENT_BLOCK",
      { allowZero: true },
    ),
    // This is deliberately required: finality policy belongs to the deployment,
    // not to the analytics feature.
    confirmations: unsignedInteger(
      required(environment, "CAKE_SNAPSHOT_CONFIRMATIONS"),
      "CAKE_SNAPSHOT_CONFIRMATIONS",
      { allowZero: true },
    ),
    logBlockSpan: unsignedInteger(
      environment.CAKE_SNAPSHOT_LOG_BLOCK_SPAN ?? "100000",
      "CAKE_SNAPSHOT_LOG_BLOCK_SPAN",
    ),
    maxBackfillBlocks: unsignedInteger(
      environment.CAKE_SNAPSHOT_MAX_BACKFILL_BLOCKS ?? "0",
      "CAKE_SNAPSHOT_MAX_BACKFILL_BLOCKS",
      { allowZero: true },
    ),
    staleAfterSeconds: unsignedInteger(
      environment.CAKE_SNAPSHOT_STALE_AFTER_SECONDS ?? "129600",
      "CAKE_SNAPSHOT_STALE_AFTER_SECONDS",
    ),
  };
}

