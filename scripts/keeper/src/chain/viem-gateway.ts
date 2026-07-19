import {
  BaseError,
  BlockNotFoundError,
  ContractFunctionRevertedError,
  TransactionReceiptNotFoundError,
  createPublicClient,
  createWalletClient,
  decodeAbiParameters,
  defineChain,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  http,
  isAddressEqual,
  keccak256,
  parseTransaction,
  recoverTransactionAddress,
  type Address,
  type Hex,
  type TransactionSerialized,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

import {
  CORE_WRITER_ADDRESS,
  NETWORKS,
  type ActionIdentity,
  type CoreVerification,
  type ChainCheckpoint,
  type DeploymentValidation,
  type EpochSnapshot,
  type NetworkName,
  type ProtocolGateway,
  type SignedAction,
  type SimulatedAction,
  type TransactionReceipt,
} from "../domain.ts";
import { KeeperError, sanitizedErrorMessage } from "../errors.ts";
import {
  CORE_USER_EXISTS_PRECOMPILE,
  rebalanceControllerAbi,
} from "./abi.ts";

export interface ViemGatewayOptions {
  readonly network: NetworkName;
  readonly rpcUrl: string;
  readonly controller: Address;
  readonly vault: Address;
  readonly keeper: Address;
  readonly privateKey?: Hex;
  readonly expectedInterfaceVersion: bigint;
  readonly expectedControllerCodeHash?: Hex;
  readonly expectedVaultCodeHash?: Hex;
  readonly expectedCheckpoint?: ChainCheckpoint;
  readonly maximumFeePerGas: bigint;
  readonly confirmations: number;
  readonly rpcTimeoutMs: number;
  readonly signal?: AbortSignal;
}

function nestedError(error: unknown, expected: new (...args: never[]) => Error): boolean {
  return (
    error instanceof expected ||
    (error instanceof BaseError && error.walk((cause) => cause instanceof expected) !== null)
  );
}

function chainError(error: unknown, operation: string): KeeperError {
  if (nestedError(error, ContractFunctionRevertedError)) {
    return new KeeperError(
      `${operation} reverted: ${sanitizedErrorMessage(error)}`,
      "contract_revert",
      false,
      { cause: error },
    );
  }

  return new KeeperError(
    `${operation} failed: ${sanitizedErrorMessage(error)}`,
    "rpc_failure",
    true,
    { cause: error },
  );
}

function asSafeNumber(value: bigint | number, field: string): number {
  const converted = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(converted) || converted < 0) {
    throw new KeeperError(
      `Invalid ${field} returned by controller`,
      "deployment_mismatch",
      false,
    );
  }
  return converted;
}

function isEmptyCode(code: Hex | undefined): boolean {
  return code === undefined || code === "0x" || /^0x0*$/u.test(code);
}

const EIP1967_IMPLEMENTATION_SLOT =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc" as const;
const EIP1967_BEACON_SLOT =
  "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50" as const;

function isZeroStorage(value: Hex | undefined): boolean {
  return value === undefined || /^0x0*$/u.test(value);
}

export class ViemProtocolGateway implements ProtocolGateway {
  readonly #options: ViemGatewayOptions;
  readonly #chain;
  readonly #publicClient;
  readonly #walletClient;

  constructor(options: ViemGatewayOptions) {
    this.#options = options;
    const network = NETWORKS[options.network];
    this.#chain = defineChain({
      id: network.chainId,
      name: network.name,
      nativeCurrency: { decimals: 18, name: "HYPE", symbol: "HYPE" },
      rpcUrls: { default: { http: [options.rpcUrl] } },
    });
    const shutdownSignal = options.signal;
    const fetchFn = async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const transportSignal = init?.signal;
      const signal =
        shutdownSignal === undefined
          ? transportSignal
          : transportSignal === undefined || transportSignal === null
            ? shutdownSignal
            : AbortSignal.any([transportSignal, shutdownSignal]);
      return await fetch(
        input,
        signal === undefined ? init : { ...init, signal },
      );
    };
    const transport = http(options.rpcUrl, {
      fetchFn,
      retryCount: 0,
      timeout: options.rpcTimeoutMs,
    });
    this.#publicClient = createPublicClient({ chain: this.#chain, transport });

    if (options.privateKey !== undefined) {
      const account = privateKeyToAccount(options.privateKey);
      if (!isAddressEqual(account.address, options.keeper)) {
        throw new KeeperError(
          "Configured private key does not match KEEPER_ADDRESS",
          "invalid_configuration",
          false,
        );
      }
      this.#walletClient = createWalletClient({
        account,
        chain: this.#chain,
        transport,
      });
    }
  }

  async validateDeployment(): Promise<DeploymentValidation> {
    try {
      const chainId = await this.#publicClient.getChainId();
      if (chainId !== this.#chain.id) {
        throw new KeeperError(
          `RPC chain ID ${chainId} does not match configured chain ID ${this.#chain.id}`,
          "chain_mismatch",
          false,
        );
      }

      let checkpointBlockHash: Hex | null = null;
      let checkpointBlockNumber: bigint | null = null;
      if (this.#options.expectedCheckpoint !== undefined) {
        let checkpoint;
        try {
          checkpoint = await this.#publicClient.getBlock({
            blockNumber: this.#options.expectedCheckpoint.blockNumber,
            includeTransactions: false,
          });
        } catch (error) {
          if (nestedError(error, BlockNotFoundError)) {
            throw new KeeperError(
              "RPC does not contain the approved chain checkpoint block",
              "chain_mismatch",
              false,
              { cause: error },
            );
          }
          throw error;
        }
        if (
          checkpoint.hash === null ||
          checkpoint.hash.toLowerCase() !==
            this.#options.expectedCheckpoint.blockHash.toLowerCase()
        ) {
          throw new KeeperError(
            "RPC checkpoint block hash does not match the approved chain checkpoint",
            "chain_mismatch",
            false,
          );
        }
        checkpointBlockHash = checkpoint.hash;
        checkpointBlockNumber = this.#options.expectedCheckpoint.blockNumber;
      }

      const [
        controllerCode,
        vaultCode,
        coreWriterCode,
        implementationSlot,
        beaconSlot,
        vaultImplementationSlot,
        vaultBeaconSlot,
      ] = await Promise.all([
        this.#publicClient.getCode({ address: this.#options.controller }),
        this.#publicClient.getCode({ address: this.#options.vault }),
        this.#publicClient.getCode({ address: CORE_WRITER_ADDRESS }),
        this.#publicClient.getStorageAt({
          address: this.#options.controller,
          slot: EIP1967_IMPLEMENTATION_SLOT,
        }),
        this.#publicClient.getStorageAt({
          address: this.#options.controller,
          slot: EIP1967_BEACON_SLOT,
        }),
        this.#publicClient.getStorageAt({
          address: this.#options.vault,
          slot: EIP1967_IMPLEMENTATION_SLOT,
        }),
        this.#publicClient.getStorageAt({
          address: this.#options.vault,
          slot: EIP1967_BEACON_SLOT,
        }),
      ]);
      if (isEmptyCode(controllerCode)) {
        throw new KeeperError(
          "Controller address has no runtime code",
          "deployment_mismatch",
          false,
        );
      }
      if (isEmptyCode(coreWriterCode)) {
        throw new KeeperError(
          "CoreWriter system contract has no runtime code",
          "deployment_mismatch",
          false,
        );
      }
      if (isEmptyCode(vaultCode)) {
        throw new KeeperError(
          "Vault address has no runtime code",
          "deployment_mismatch",
          false,
        );
      }
      if (!isZeroStorage(implementationSlot) || !isZeroStorage(beaconSlot)) {
        throw new KeeperError(
          "Keeper interface version 1 requires a direct, non-EIP-1967 controller deployment",
          "deployment_mismatch",
          false,
        );
      }
      if (
        !isZeroStorage(vaultImplementationSlot) ||
        !isZeroStorage(vaultBeaconSlot)
      ) {
        throw new KeeperError(
          "Keeper interface version 1 requires a direct, non-EIP-1967 vault deployment",
          "deployment_mismatch",
          false,
        );
      }
      const controllerCodeHash = keccak256(controllerCode as Hex);
      const vaultCodeHash = keccak256(vaultCode as Hex);
      const usingBigBlocks = await this.#publicClient.request<{
        Method: "eth_usingBigBlocks";
        Parameters: [Address];
        ReturnType: boolean;
      }>({
        method: "eth_usingBigBlocks",
        params: [this.#options.keeper],
      });
      if (usingBigBlocks) {
        throw new KeeperError(
          "Keeper signer is routed to HyperEVM big blocks; this release requires fast blocks",
          "deployment_mismatch",
          false,
        );
      }
      if (
        this.#options.expectedControllerCodeHash !== undefined &&
        controllerCodeHash !== this.#options.expectedControllerCodeHash
      ) {
        throw new KeeperError(
          "Controller runtime code hash does not match configuration",
          "deployment_mismatch",
          false,
        );
      }
      if (
        this.#options.expectedVaultCodeHash !== undefined &&
        vaultCodeHash !== this.#options.expectedVaultCodeHash
      ) {
        throw new KeeperError(
          "Vault runtime code hash does not match configuration",
          "deployment_mismatch",
          false,
        );
      }

      const [interfaceVersion, vault, coreWriter, coreWriterAccount] =
        await Promise.all([
          this.#publicClient.readContract({
            abi: rebalanceControllerAbi,
            address: this.#options.controller,
            functionName: "keeperInterfaceVersion",
          }),
          this.#publicClient.readContract({
            abi: rebalanceControllerAbi,
            address: this.#options.controller,
            functionName: "vault",
          }),
          this.#publicClient.readContract({
            abi: rebalanceControllerAbi,
            address: this.#options.controller,
            functionName: "coreWriter",
          }),
          this.#publicClient.readContract({
            abi: rebalanceControllerAbi,
            address: this.#options.controller,
            functionName: "coreWriterAccount",
          }),
        ]);

      if (interfaceVersion !== this.#options.expectedInterfaceVersion) {
        throw new KeeperError(
          `Keeper interface version ${interfaceVersion} does not match expected ${this.#options.expectedInterfaceVersion}`,
          "deployment_mismatch",
          false,
        );
      }
      if (!isAddressEqual(vault, this.#options.vault)) {
        throw new KeeperError(
          "Controller vault does not match VAULT_ADDRESS",
          "deployment_mismatch",
          false,
        );
      }
      if (!isAddressEqual(coreWriter, CORE_WRITER_ADDRESS)) {
        throw new KeeperError(
          "Controller does not use the canonical CoreWriter system contract",
          "deployment_mismatch",
          false,
        );
      }

      const encodedUser = encodeAbiParameters(
        [{ type: "address" }],
        [getAddress(coreWriterAccount)],
      );
      const coreUserResult = await this.#publicClient.call({
        data: encodedUser,
        to: CORE_USER_EXISTS_PRECOMPILE,
      });
      if (coreUserResult.data === undefined) {
        throw new KeeperError(
          "Core-user precompile returned no data",
          "deployment_mismatch",
          false,
        );
      }
      const [coreAccountExists] = decodeAbiParameters(
        [{ type: "bool" }],
        coreUserResult.data,
      );
      if (!coreAccountExists) {
        throw new KeeperError(
          "CoreWriter caller is not activated on HyperCore",
          "deployment_mismatch",
          false,
        );
      }

      return {
        chainId,
        checkpointBlockHash,
        checkpointBlockNumber,
        controller: this.#options.controller,
        controllerCodeHash,
        coreAccountExists,
        coreWriter: getAddress(coreWriter),
        coreWriterAccount: getAddress(coreWriterAccount),
        interfaceVersion,
        keeper: this.#options.keeper,
        vault: getAddress(vault),
        vaultCodeHash,
      };
    } catch (error) {
      if (error instanceof KeeperError) throw error;
      throw chainError(error, "deployment validation");
    }
  }

  async readSnapshot(): Promise<EpochSnapshot> {
    try {
      const result = await this.#publicClient.readContract({
        abi: rebalanceControllerAbi,
        address: this.#options.controller,
        functionName: "keeperStatus",
      });

      return {
        blockNumber: result[0],
        blockTimestamp: result[1],
        epoch: result[2],
        phase: result[3],
        action: result[4],
        stateVersion: result[5],
        planHash: result[6],
        stateHash: result[7],
        windowOpensAt: result[8],
        windowClosesAt: result[9],
        planExpiresAt: result[10],
        nextActionAfter: result[11],
        pendingCoreWriterActions: asSafeNumber(result[12], "pending action count"),
        openOrders: asSafeNumber(result[13], "open order count"),
        partialFillOrders: asSafeNumber(result[14], "partial-fill count"),
        filledOrders: asSafeNumber(result[15], "filled order count"),
        canceledOrders: asSafeNumber(result[16], "canceled order count"),
        rejectedOrders: asSafeNumber(result[17], "rejected order count"),
        drawdownBps: asSafeNumber(result[18], "drawdown"),
        accountingHealthy: result[19],
        riskTripped: result[20],
        paused: result[21],
      };
    } catch (error) {
      if (error instanceof KeeperError) throw error;
      throw chainError(error, "keeper state read");
    }
  }

  async hasKeeperRole(): Promise<boolean> {
    try {
      const role = await this.#publicClient.readContract({
        abi: rebalanceControllerAbi,
        address: this.#options.controller,
        functionName: "KEEPER_ROLE",
      });
      return await this.#publicClient.readContract({
        abi: rebalanceControllerAbi,
        address: this.#options.controller,
        args: [role, this.#options.keeper],
        functionName: "hasRole",
      });
    } catch (error) {
      throw chainError(error, "keeper role read");
    }
  }

  async getBalance(): Promise<bigint> {
    try {
      return await this.#publicClient.getBalance({ address: this.#options.keeper });
    } catch (error) {
      throw chainError(error, "keeper balance read");
    }
  }

  async simulateAction(
    snapshot: EpochSnapshot,
    maxOperations: number,
    gasCap: bigint,
  ): Promise<SimulatedAction> {
    const data = encodeFunctionData({
      abi: rebalanceControllerAbi,
      args: [snapshot.stateHash, maxOperations],
      functionName: "advanceRebalance",
    });
    try {
      await this.#publicClient.simulateContract({
        abi: rebalanceControllerAbi,
        account: this.#options.keeper,
        address: this.#options.controller,
        args: [snapshot.stateHash, maxOperations],
        functionName: "advanceRebalance",
        gas: gasCap,
      });
      const gasEstimate = await this.#publicClient.estimateContractGas({
        abi: rebalanceControllerAbi,
        account: this.#options.keeper,
        address: this.#options.controller,
        args: [snapshot.stateHash, maxOperations],
        functionName: "advanceRebalance",
      });
      const actionKey = keccak256(
        encodeAbiParameters(
          [
            { type: "uint256" },
            { type: "address" },
            { type: "uint64" },
            { type: "uint8" },
            { type: "uint8" },
            { type: "uint64" },
            { type: "bytes32" },
            { type: "bytes32" },
          ],
          [
            BigInt(this.#chain.id),
            this.#options.controller,
            snapshot.epoch,
            snapshot.phase,
            snapshot.action,
            snapshot.stateVersion,
            snapshot.planHash,
            keccak256(data),
          ],
        ),
      );

      return {
        action: snapshot.action,
        actionKey,
        data,
        epoch: snapshot.epoch,
        gasEstimate,
        maxOperations,
        phase: snapshot.phase,
        planHash: snapshot.planHash,
        stateHash: snapshot.stateHash,
        stateVersion: snapshot.stateVersion,
        to: this.#options.controller,
        value: 0n,
      };
    } catch (error) {
      throw chainError(error, "rebalance simulation");
    }
  }

  async getPendingNonce(): Promise<number> {
    try {
      return await this.#publicClient.getTransactionCount({
        address: this.#options.keeper,
        // Hyperliquid's default RPC only guarantees latest-state support for
        // eth_getTransactionCount. The exclusive signer + durable journal
        // invariant ensures this keeper has at most one unresolved nonce.
        blockTag: "latest",
      });
    } catch (error) {
      throw chainError(error, "pending nonce read");
    }
  }

  async getLatestNonce(): Promise<number> {
    try {
      return await this.#publicClient.getTransactionCount({
        address: this.#options.keeper,
        blockTag: "latest",
      });
    } catch (error) {
      throw chainError(error, "latest nonce read");
    }
  }

  async signAction(
    action: SimulatedAction,
    nonce: number,
    gasLimit: bigint,
  ): Promise<SignedAction> {
    if (this.#walletClient === undefined) {
      throw new KeeperError(
        "Signing is disabled in dry-run mode",
        "invalid_configuration",
        false,
      );
    }
    try {
      // HyperEVM has separate fast and big-block fee markets. eth_gasPrice is
      // explicitly the next fast-block base fee; the deployment check above
      // rejects big-block routing for this signer.
      const nextFastBlockGasPrice = await this.#publicClient.getGasPrice();
      if (nextFastBlockGasPrice > this.#options.maximumFeePerGas) {
        throw new KeeperError(
          "Next fast-block gas price exceeds configured ceiling",
          "gas_price_exceeded",
          false,
        );
      }
      const request = await this.#walletClient.prepareTransactionRequest({
        account: this.#walletClient.account,
        chain: this.#chain,
        data: action.data,
        gas: gasLimit,
        // The cap is a worst-case admission bound; EIP-1559 charges the actual
        // base fee. HyperEVM does not require a priority tip for fast blocks.
        maxFeePerGas: this.#options.maximumFeePerGas,
        maxPriorityFeePerGas: 0n,
        nonce,
        to: action.to,
        type: "eip1559",
        value: action.value,
      });
      const rawTransaction = await this.#walletClient.signTransaction(request);
      return {
        action: action.action,
        actionKey: action.actionKey,
        epoch: action.epoch,
        gasLimit,
        maxFeePerGas: this.#options.maximumFeePerGas,
        maxOperations: action.maxOperations,
        nonce,
        phase: action.phase,
        planHash: action.planHash,
        rawTransaction,
        stateHash: action.stateHash,
        stateVersion: action.stateVersion,
        transactionHash: keccak256(rawTransaction),
      };
    } catch (error) {
      if (error instanceof KeeperError) throw error;
      throw chainError(error, "transaction signing");
    }
  }

  async validateSignedAction(action: SignedAction): Promise<void> {
    try {
      const transaction = parseTransaction(action.rawTransaction);
      const expectedData = encodeFunctionData({
        abi: rebalanceControllerAbi,
        args: [action.stateHash, action.maxOperations],
        functionName: "advanceRebalance",
      });
      const signer = await recoverTransactionAddress({
        serializedTransaction: action.rawTransaction as TransactionSerialized,
      });
      const matches =
        transaction.type === "eip1559" &&
        transaction.chainId === this.#chain.id &&
        transaction.to !== undefined &&
        transaction.to !== null &&
        isAddressEqual(transaction.to, this.#options.controller) &&
        isAddressEqual(signer, this.#options.keeper) &&
        transaction.data?.toLowerCase() === expectedData.toLowerCase() &&
        (transaction.value ?? 0n) === 0n &&
        transaction.nonce === action.nonce &&
        transaction.gas === action.gasLimit &&
        transaction.maxFeePerGas === action.maxFeePerGas &&
        transaction.maxFeePerGas <= this.#options.maximumFeePerGas &&
        (transaction.maxPriorityFeePerGas ?? 0n) === 0n &&
        (transaction.accessList?.length ?? 0) === 0 &&
        keccak256(action.rawTransaction).toLowerCase() ===
          action.transactionHash.toLowerCase();
      if (!matches) {
        throw new KeeperError(
          "Persisted raw transaction does not match the approved chain, signer, controller, call, or bounds",
          "deployment_mismatch",
          false,
        );
      }
    } catch (error) {
      if (error instanceof KeeperError) throw error;
      throw new KeeperError(
        `Persisted raw transaction failed local validation: ${sanitizedErrorMessage(error)}`,
        "deployment_mismatch",
        false,
        { cause: error },
      );
    }
  }

  async broadcast(rawTransaction: Hex): Promise<Hex> {
    try {
      return await this.#publicClient.sendRawTransaction({ serializedTransaction: rawTransaction });
    } catch (error) {
      const message = sanitizedErrorMessage(error);
      if (
        /already known|known transaction|already imported|transaction already exists/iu.test(
          message,
        )
      ) {
        return keccak256(rawTransaction);
      }
      if (/nonce too low/iu.test(message)) {
        throw new KeeperError(
          "RPC reports nonce already consumed for journaled transaction",
          "nonce_conflict",
          false,
          { cause: error },
        );
      }
      throw chainError(error, "transaction broadcast");
    }
  }

  async getReceipt(transactionHash: Hex): Promise<TransactionReceipt | null> {
    try {
      const receipt = await this.#publicClient.getTransactionReceipt({
        hash: transactionHash,
      });
      const currentBlock = await this.#publicClient.getBlockNumber();
      const confirmations = currentBlock - receipt.blockNumber + 1n;
      const confirmationCount = asSafeNumber(confirmations, "receipt confirmation count");
      return {
        blockHash: receipt.blockHash,
        blockNumber: receipt.blockNumber,
        confirmed: confirmationCount >= this.#options.confirmations,
        confirmations: confirmationCount,
        effectiveGasPrice: receipt.effectiveGasPrice,
        gasUsed: receipt.gasUsed,
        success: receipt.status === "success",
        transactionHash: receipt.transactionHash,
      };
    } catch (error) {
      if (nestedError(error, TransactionReceiptNotFoundError)) return null;
      throw chainError(error, "receipt read");
    }
  }

  async verifyCoreState(action: ActionIdentity): Promise<CoreVerification> {
    try {
      const result = await this.#publicClient.readContract({
        abi: rebalanceControllerAbi,
        address: this.#options.controller,
        args: [action.epoch, action.stateVersion, action.stateHash],
        functionName: "verifyCoreState",
      });
      if (result[0] !== 0 && result[0] !== 1 && result[0] !== 2) {
        throw new KeeperError(
          `Controller returned unknown Core verification status ${result[0]}`,
          "deployment_mismatch",
          false,
        );
      }
      const status: CoreVerification["status"] =
        result[0] === 1 ? "satisfied" : result[0] === 2 ? "rejected" : "pending";
      const reason = /^0x0{64}$/u.test(result[7]) ? undefined : result[7];
      const verification = {
        canceledOrders: asSafeNumber(result[5], "verified canceled order count"),
        coreBlockNumber: result[1],
        filledOrders: asSafeNumber(result[4], "verified filled order count"),
        openOrders: asSafeNumber(result[2], "verified open order count"),
        partialFillOrders: asSafeNumber(result[3], "verified partial-fill count"),
        rejectedOrders: asSafeNumber(result[6], "verified rejected order count"),
        status,
      };
      return reason === undefined ? verification : { ...verification, reason };
    } catch (error) {
      if (error instanceof KeeperError) throw error;
      throw chainError(error, "HyperCore verification read");
    }
  }
}
