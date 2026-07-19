import type { Address, Hex } from "viem";

export const CORE_WRITER_ADDRESS =
  "0x3333333333333333333333333333333333333333" as const;
export const HYPEREVM_FAST_BLOCK_GAS_LIMIT = 2_000_000n;

export const NETWORKS = {
  mainnet: {
    chainId: 999,
    infoUrl: "https://api.hyperliquid.xyz/info",
    name: "HyperEVM Mainnet",
    rpcUrl: "https://rpc.hyperliquid.xyz/evm",
  },
  testnet: {
    chainId: 998,
    infoUrl: "https://api.hyperliquid-testnet.xyz/info",
    name: "HyperEVM Testnet",
    rpcUrl: "https://rpc.hyperliquid-testnet.xyz/evm",
  },
} as const;

export type NetworkName = keyof typeof NETWORKS;

export interface ChainCheckpoint {
  readonly blockHash: Hex;
  readonly blockNumber: bigint;
}

export const PHASE_NAMES = [
  "idle",
  "snapshot",
  "trading",
  "awaiting_core",
  "settling",
  "finalizing",
  "complete",
  "expired",
] as const;

export const ACTION_NAMES = [
  "none",
  "start",
  "submit_orders",
  "sync_fills",
  "cancel_stale",
  "finalize",
  "expire",
] as const;

export function phaseName(phase: number): string {
  return PHASE_NAMES[phase] ?? `unknown_${phase}`;
}

export function actionName(action: number): string {
  return ACTION_NAMES[action] ?? `unknown_${action}`;
}

export interface EpochSnapshot {
  readonly blockNumber: bigint;
  readonly blockTimestamp: bigint;
  readonly epoch: bigint;
  readonly phase: number;
  readonly action: number;
  readonly stateVersion: bigint;
  readonly planHash: Hex;
  readonly stateHash: Hex;
  readonly windowOpensAt: bigint;
  readonly windowClosesAt: bigint;
  readonly planExpiresAt: bigint;
  readonly nextActionAfter: bigint;
  readonly pendingCoreWriterActions: number;
  readonly openOrders: number;
  readonly partialFillOrders: number;
  readonly filledOrders: number;
  readonly canceledOrders: number;
  readonly rejectedOrders: number;
  readonly drawdownBps: number;
  readonly accountingHealthy: boolean;
  readonly riskTripped: boolean;
  readonly paused: boolean;
}

export interface ActionIdentity {
  readonly epoch: bigint;
  readonly phase: number;
  readonly action: number;
  readonly stateVersion: bigint;
  readonly planHash: Hex;
  readonly stateHash: Hex;
  readonly actionKey: Hex;
  readonly maxOperations: number;
}

export interface SimulatedAction extends ActionIdentity {
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
  readonly gasEstimate: bigint;
}

export interface SignedAction extends ActionIdentity {
  readonly nonce: number;
  readonly rawTransaction: Hex;
  readonly transactionHash: Hex;
  readonly gasLimit: bigint;
  readonly maxFeePerGas: bigint;
}

export interface TransactionReceipt {
  readonly transactionHash: Hex;
  readonly blockHash: Hex;
  readonly blockNumber: bigint;
  readonly success: boolean;
  readonly confirmed: boolean;
  readonly confirmations: number;
  readonly gasUsed: bigint;
  readonly effectiveGasPrice: bigint;
}

export type CoreVerificationStatus = "pending" | "satisfied" | "rejected";

export interface CoreVerification {
  readonly status: CoreVerificationStatus;
  readonly coreBlockNumber: bigint;
  readonly openOrders: number;
  readonly partialFillOrders: number;
  readonly filledOrders: number;
  readonly canceledOrders: number;
  readonly rejectedOrders: number;
  readonly reason?: string;
}

export interface DeploymentValidation {
  readonly chainId: number;
  readonly checkpointBlockHash: Hex | null;
  readonly checkpointBlockNumber: bigint | null;
  readonly controller: Address;
  readonly controllerCodeHash: Hex;
  readonly vault: Address;
  readonly vaultCodeHash: Hex;
  readonly coreWriter: Address;
  readonly coreWriterAccount: Address;
  readonly interfaceVersion: bigint;
  readonly keeper: Address;
  readonly coreAccountExists: boolean;
}

export interface ProtocolGateway {
  validateDeployment(): Promise<DeploymentValidation>;
  readSnapshot(): Promise<EpochSnapshot>;
  hasKeeperRole(): Promise<boolean>;
  getBalance(): Promise<bigint>;
  simulateAction(
    snapshot: EpochSnapshot,
    maxOperations: number,
    gasCap: bigint,
  ): Promise<SimulatedAction>;
  getPendingNonce(): Promise<number>;
  getLatestNonce(): Promise<number>;
  signAction(action: SimulatedAction, nonce: number, gasLimit: bigint): Promise<SignedAction>;
  /** Fail closed unless the persisted raw bytes match this gateway's approved deployment. */
  validateSignedAction(action: SignedAction): Promise<void>;
  broadcast(rawTransaction: Hex): Promise<Hex>;
  getReceipt(transactionHash: Hex): Promise<TransactionReceipt | null>;
  verifyCoreState(action: ActionIdentity): Promise<CoreVerification>;
}

export interface Clock {
  nowMs(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export const systemClock: Clock = {
  nowMs: () => Date.now(),
  sleep: async (ms, signal) => {
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted === true) {
        reject(signal.reason);
        return;
      }
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  },
};
