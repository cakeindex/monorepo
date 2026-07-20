import {
  createPublicClient,
  createWalletClient,
  custom,
  encodeFunctionData,
  type Address,
  type EIP1193Provider,
  type Hash,
  type Hex,
} from "viem";

import {
  ZERO_EX_SETTLER_REGISTRY,
  ZERO_EX_TAKER_SETTLER_FEATURE_ID,
  ZERO_ADDRESS,
  erc20Abi,
  erc4626Abi,
  normalizeAddress,
  settlerRegistryAbi,
} from "@/lib/zero-ex/constants";
import type { SupportedChainId } from "@/lib/contracts/deployments";
import { hyperEvmMainnet, hyperEvmTestnet } from "@/lib/web3/chains";
import { OnboardingError } from "@/lib/zero-ex/errors";
import type { NormalizedTransaction } from "@/lib/zero-ex/schemas";

export interface WalletContext {
  account: Address | null;
  chainId: number;
}

export interface ConfirmedTransaction {
  hash: Hash;
  replacementReason: "repriced" | "replaced" | null;
}

export interface Eip1559FeeCap {
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}

export interface WalletPort {
  connect(): Promise<WalletContext>;
  getContext(): Promise<WalletContext>;
  switchToHyperEvm(): Promise<void>;
  getNativeBalance(account: Address): Promise<bigint>;
  getEip1559FeeCap(): Promise<Eip1559FeeCap>;
  getTokenBalance(token: Address, account: Address): Promise<bigint>;
  getAllowance(
    token: Address,
    owner: Address,
    spender: Address,
  ): Promise<bigint>;
  sendApproval(
    token: Address,
    spender: Address,
    amount: bigint,
    account: Address,
  ): Promise<Hash>;
  sendSwap(
    transaction: NormalizedTransaction,
    account: Address,
    feeCap: Eip1559FeeCap,
  ): Promise<Hash>;
  previewDeposit(vault: Address, assets: bigint): Promise<bigint>;
  sendDeposit(vault: Address, assets: bigint, receiver: Address): Promise<Hash>;
  waitForReceipt(hash: Hash): Promise<ConfirmedTransaction>;
  readGenuineSettlers(
    candidates?: ReadonlySet<Address>,
  ): Promise<ReadonlySet<Address>>;
}

export type BrowserProvider = EIP1193Provider;

function errorCode(error: unknown): number | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? Number((error as { code: unknown }).code)
    : undefined;
}

function walletError(error: unknown, fallback: string): OnboardingError {
  if (error instanceof OnboardingError) return error;
  if (errorCode(error) === 4001) {
    return new OnboardingError(
      "TRANSACTION_CANCELLED",
      "The wallet request was cancelled. No assets moved.",
      { cause: error },
    );
  }
  return new OnboardingError("RPC_ERROR", fallback, { cause: error });
}

export function createBrowserWallet(
  provider: BrowserProvider,
  chainId: SupportedChainId = 999,
): WalletPort {
  const chain = chainId === 998 ? hyperEvmTestnet : hyperEvmMainnet;
  const publicClient = createPublicClient({
    chain,
    transport: custom(provider),
    pollingInterval: 1_000,
  });
  const walletClient = createWalletClient({
    chain,
    transport: custom(provider),
  });

  async function sendTransaction(parameters: {
    account: Address;
    to: Address;
    data: Hex;
    value?: bigint;
    gas?: bigint;
    maxFeePerGas?: bigint;
    maxPriorityFeePerGas?: bigint;
  }): Promise<Hash> {
    try {
      return await walletClient.sendTransaction(parameters);
    } catch (error) {
      throw walletError(error, "The wallet could not submit the transaction.");
    }
  }

  return {
    async connect() {
      try {
        const [account] = await walletClient.requestAddresses();
        return {
          account: account ? normalizeAddress(account) : null,
          chainId: await publicClient.getChainId(),
        };
      } catch (error) {
        throw walletError(error, "The wallet connection request failed.");
      }
    },

    async getContext() {
      try {
        const [account] = await walletClient.getAddresses();
        return {
          account: account ? normalizeAddress(account) : null,
          chainId: await publicClient.getChainId(),
        };
      } catch (error) {
        throw walletError(error, "Could not read the connected wallet.");
      }
    },

    async switchToHyperEvm() {
      try {
        await provider.request({
          method: "wallet_switchEthereumChain",
          params: [{ chainId: `0x${chainId.toString(16)}` }],
        });
      } catch (error) {
        throw walletError(
          error,
          `Switch the wallet to HyperEVM chain ${chainId}.`,
        );
      }
    },

    async getNativeBalance(account) {
      try {
        return await publicClient.getBalance({ address: account });
      } catch (error) {
        throw walletError(error, "Could not read the HYPE balance.");
      }
    },

    async getEip1559FeeCap() {
      try {
        const fees = await publicClient.estimateFeesPerGas({ type: "eip1559" });
        if (
          fees.maxFeePerGas <= 0n ||
          fees.maxFeePerGas > 1_000_000_000_000_000n ||
          fees.maxPriorityFeePerGas < 0n ||
          fees.maxPriorityFeePerGas > fees.maxFeePerGas
        ) {
          throw new Error("Invalid EIP-1559 fee estimate");
        }
        return {
          maxFeePerGas: fees.maxFeePerGas,
          maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
        };
      } catch (error) {
        throw walletError(
          error,
          "Could not obtain a safe HyperEVM EIP-1559 fee cap.",
        );
      }
    },

    async getTokenBalance(token, account) {
      try {
        return await publicClient.readContract({
          address: token,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [account],
        });
      } catch (error) {
        throw walletError(error, "Could not read the token balance.");
      }
    },

    async getAllowance(token, owner, spender) {
      try {
        return await publicClient.readContract({
          address: token,
          abi: erc20Abi,
          functionName: "allowance",
          args: [owner, spender],
        });
      } catch (error) {
        throw walletError(error, "Could not read the token allowance.");
      }
    },

    async sendApproval(token, spender, amount, account) {
      return sendTransaction({
        account,
        to: token,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: "approve",
          args: [spender, amount],
        }),
      });
    },

    async sendSwap(transaction, account, feeCap) {
      return sendTransaction({
        account,
        to: transaction.to,
        data: transaction.data,
        value: BigInt(transaction.value),
        gas: BigInt(transaction.gas),
        maxFeePerGas: feeCap.maxFeePerGas,
        maxPriorityFeePerGas: feeCap.maxPriorityFeePerGas,
      });
    },

    async previewDeposit(vault, assets) {
      try {
        return await publicClient.readContract({
          address: vault,
          abi: erc4626Abi,
          functionName: "previewDeposit",
          args: [assets],
        });
      } catch (error) {
        throw walletError(
          error,
          "The CAKE share preview is temporarily unavailable.",
        );
      }
    },

    async sendDeposit(vault, assets, receiver) {
      return sendTransaction({
        account: receiver,
        to: vault,
        data: encodeFunctionData({
          abi: erc4626Abi,
          functionName: "deposit",
          args: [assets, receiver],
        }),
      });
    },

    async waitForReceipt(hash) {
      let replacementReason: "repriced" | "replaced" | "cancelled" | null =
        null;
      try {
        const receipt = await publicClient.waitForTransactionReceipt({
          hash,
          confirmations: 1,
          timeout: 180_000,
          onReplaced(replacement) {
            replacementReason = replacement.reason;
          },
        });
        if (replacementReason === "cancelled") {
          throw new OnboardingError(
            "TRANSACTION_CANCELLED",
            "The transaction was cancelled in the wallet. Retry when ready.",
          );
        }
        if (replacementReason === "replaced") {
          throw new OnboardingError(
            "TRANSACTION_REPLACED",
            "The transaction was replaced with different wallet instructions. Refresh on-chain state before retrying.",
          );
        }
        if (receipt.status !== "success") {
          throw new OnboardingError(
            "TRANSACTION_REVERTED",
            "The transaction reverted. Refresh state before retrying.",
          );
        }
        return {
          hash: receipt.transactionHash,
          replacementReason,
        };
      } catch (error) {
        if (error instanceof OnboardingError) throw error;
        throw walletError(
          error,
          "Could not confirm the transaction. Check the wallet before retrying.",
        );
      }
    },

    async readGenuineSettlers(candidates = new Set<Address>()) {
      try {
        const current = normalizeAddress(
          await publicClient.readContract({
            address: ZERO_EX_SETTLER_REGISTRY,
            abi: settlerRegistryAbi,
            functionName: "ownerOf",
            args: [ZERO_EX_TAKER_SETTLER_FEATURE_ID],
          }),
        );
        if (current === ZERO_ADDRESS) {
          throw new Error("0x registry returned the zero address");
        }
        const genuine = new Set<Address>([current]);
        const needsPrevious = [...candidates].some(
          (candidate) => normalizeAddress(candidate) !== current,
        );
        if (!needsPrevious) return genuine;

        const previous = normalizeAddress(
          await publicClient.readContract({
            address: ZERO_EX_SETTLER_REGISTRY,
            abi: settlerRegistryAbi,
            functionName: "prev",
            args: [ZERO_EX_TAKER_SETTLER_FEATURE_ID],
          }),
        );
        if (previous === ZERO_ADDRESS) {
          throw new Error("0x registry returned the zero address");
        }
        genuine.add(previous);
        return genuine;
      } catch (error) {
        throw walletError(
          error,
          "Could not verify the active 0x Settler contracts. Swap submission is blocked.",
        );
      }
    },
  };
}
