import type { EIP1193Provider } from "@privy-io/react-auth";
import {
  getAddress,
  keccak256,
  type Address,
  type Hash,
  type Hex,
} from "viem";

import {
  createConfiguredChain,
  HYPEREVM_CORE_WRITER_ADDRESS,
  HYPEREVM_CORE_WRITER_RUNTIME_HASH,
} from "@/lib/web3/chains";
import type { PublicWeb3Config } from "@/lib/web3/config";

export type NetworkVerification =
  | { status: "verified" }
  | { status: "wrong-chain"; actualChainId?: number }
  | { status: "identity-mismatch" }
  | { status: "provider-unavailable" };

export type GuardedTransactionRequest = {
  chainId: number;
  from: Address;
  to: Address;
  data?: Hex;
  value?: Hex;
};

export class WalletSafetyError extends Error {
  constructor(
    message: string,
    readonly reason:
      | "account-changed"
      | "provider-unavailable"
      | "submission-outcome-unknown"
      | "target-not-allowed"
      | "unexpected-chain"
      | "unverified-network",
  ) {
    super(message);
    this.name = "WalletSafetyError";
  }
}

function errorCode(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  return typeof error.code === "number" ? error.code : undefined;
}

function isDefinitivePreSubmissionError(error: unknown): boolean {
  const code = errorCode(error);
  return (
    code === 4001 ||
    code === 4100 ||
    code === 4200 ||
    code === -32600 ||
    code === -32601 ||
    code === -32602
  );
}

function privyErrorCode(error: unknown): string | undefined {
  if (typeof error === "string") {
    return error;
  }
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  if (
    "privyErrorCode" in error &&
    typeof error.privyErrorCode === "string"
  ) {
    return error.privyErrorCode;
  }
  return "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

function parseChainId(value: unknown): number | undefined {
  if (typeof value !== "string" || !/^0x[0-9a-f]+$/i.test(value)) {
    return undefined;
  }
  const chainId = Number.parseInt(value.slice(2), 16);
  return Number.isSafeInteger(chainId) ? chainId : undefined;
}

export function walletErrorMessage(error: unknown): string {
  const sdkErrorCode = privyErrorCode(error);
  if (sdkErrorCode) {
    switch (sdkErrorCode) {
      case "exited_auth_flow":
        return "Login was closed before it finished. You can try again when ready.";
      case "client_request_timeout":
        return "The wallet request timed out. Check the provider and try again.";
      case "session_storage_unavailable":
        return "Authentication storage is unavailable. Allow site storage or use another browser.";
      case "unsupported_chain_id":
        return "This wallet does not support the configured HyperEVM network.";
      case "unable_to_sign":
        return "The signature was not created. Nothing was sent.";
      case "embedded_wallet_already_exists":
        return "This account already has an embedded wallet.";
      case "embedded_wallet_create_error":
        return "The embedded wallet could not be created. Try again or connect an external wallet.";
      case "unknown_connect_wallet_error":
      case "generic_connect_wallet_error":
        return "The external wallet could not be connected. Try another provider or use an embedded wallet.";
      default:
        return "The Privy request could not be completed. Try again.";
    }
  }
  const code = errorCode(error);
  if (code === 4001) {
    return "Request rejected in your wallet. Nothing was signed or sent.";
  }
  if (code === -32002) {
    return "A wallet request is already open. Complete or reject it in your wallet.";
  }
  if (code === 4900 || code === 4901) {
    return "The wallet provider is disconnected. Reconnect it and try again.";
  }
  if (error instanceof WalletSafetyError) {
    return error.message;
  }
  return "The wallet request could not be completed. Check your provider and try again.";
}

export async function readProviderChainId(
  provider: EIP1193Provider,
): Promise<number | undefined> {
  try {
    return parseChainId(
      await provider.request({
        method: "eth_chainId",
      }),
    );
  } catch {
    return undefined;
  }
}

export async function verifyHyperEvmProvider(
  provider: EIP1193Provider,
  config: PublicWeb3Config,
): Promise<NetworkVerification> {
  const chainId = await readProviderChainId(provider);
  if (chainId === undefined) {
    return { status: "provider-unavailable" };
  }
  if (chainId !== config.chain.id) {
    return { status: "wrong-chain", actualChainId: chainId };
  }

  try {
    const runtimeCode = await provider.request({
      method: "eth_getCode",
      params: [HYPEREVM_CORE_WRITER_ADDRESS, "latest"],
    });
    if (
      typeof runtimeCode !== "string" ||
      !/^0x(?:[0-9a-f]{2})*$/i.test(runtimeCode) ||
      runtimeCode === "0x"
    ) {
      return { status: "identity-mismatch" };
    }

    if (
      keccak256(runtimeCode as Hex) !== HYPEREVM_CORE_WRITER_RUNTIME_HASH
    ) {
      return { status: "identity-mismatch" };
    }

    // Detect a chainChanged race while the identity read was in flight.
    const finalChainId = await readProviderChainId(provider);
    if (finalChainId === undefined) {
      return { status: "provider-unavailable" };
    }
    return finalChainId === config.chain.id
      ? { status: "verified" }
      : { status: "wrong-chain", actualChainId: finalChainId };
  } catch {
    return { status: "provider-unavailable" };
  }
}

export async function switchToConfiguredChain(
  provider: EIP1193Provider,
  config: PublicWeb3Config,
  getFreshProvider: () => Promise<EIP1193Provider> = async () => provider,
): Promise<void> {
  const current = await verifyHyperEvmProvider(provider, config);
  if (current.status === "verified") {
    return;
  }
  if (current.status === "identity-mismatch") {
    throw new WalletSafetyError(
      `Chain ${config.chain.id} is assigned to another network in this wallet. Remove or edit that network before adding ${config.chain.name}.`,
      "unverified-network",
    );
  }

  const chainId = `0x${config.chain.id.toString(16)}` as const;
  try {
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId }],
    });
  } catch (error) {
    if (errorCode(error) !== 4902) {
      throw error;
    }

    const chain = createConfiguredChain({
      network: config.network,
      rpcUrl: config.chain.rpcUrl,
      explorerUrl: config.chain.explorerUrl,
    });
    await provider.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId,
          chainName: chain.name,
          nativeCurrency: chain.nativeCurrency,
          rpcUrls: [...chain.rpcUrls.default.http],
          ...(chain.blockExplorers?.default
            ? { blockExplorerUrls: [chain.blockExplorers.default.url] }
            : {}),
        },
      ],
    });

    // EIP-3085 does not require a wallet to activate a chain after adding it.
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId }],
    });
  }

  let freshProvider: EIP1193Provider;
  try {
    freshProvider = await getFreshProvider();
  } catch {
    throw new WalletSafetyError(
      "The wallet provider is unavailable after the network change. No action was sent.",
      "provider-unavailable",
    );
  }

  const verification = await verifyHyperEvmProvider(freshProvider, config);
  if (verification.status !== "verified") {
    throw new WalletSafetyError(
      `The wallet did not activate a verified ${config.chain.name} network. No action was sent.`,
      verification.status === "provider-unavailable"
        ? "provider-unavailable"
        : "unverified-network",
    );
  }
}

export async function sendGuardedTransaction(
  provider: EIP1193Provider,
  config: PublicWeb3Config,
  activeAccount: Address,
  transaction: GuardedTransactionRequest,
): Promise<Hash> {
  if (transaction.chainId !== config.chain.id) {
    throw new WalletSafetyError(
      "The transaction was prepared for an unexpected chain.",
      "unexpected-chain",
    );
  }

  const from = getAddress(transaction.from);
  if (from !== getAddress(activeAccount)) {
    throw new WalletSafetyError(
      "The active wallet account changed. Review the action again.",
      "account-changed",
    );
  }

  const target = getAddress(transaction.to);
  const allowed = config.allowedContractAddresses.some(
    (address) => getAddress(address) === target,
  );
  if (!allowed) {
    throw new WalletSafetyError(
      "The transaction target is not in the configured CAKE contract allowlist.",
      "target-not-allowed",
    );
  }

  let providerAccountChanged = false;
  let providerChainChanged = false;
  const invalidateProviderAccount = () => {
    providerAccountChanged = true;
  };
  const invalidateProviderChain = () => {
    providerChainChanged = true;
  };
  let accountListenerInstalled = false;
  let chainListenerInstalled = false;

  try {
    // Some injected wrappers implement EIP-1193 request but have fragile event
    // adapters. Listener setup must fail before submission, while cleanup must
    // never hide a transaction result that the wallet already returned.
    provider.on("accountsChanged", invalidateProviderAccount);
    accountListenerInstalled = true;
    provider.on("chainChanged", invalidateProviderChain);
    chainListenerInstalled = true;

    const assertActiveProviderAccount = async () => {
      const accounts = await provider.request({ method: "eth_accounts" });
      const providerAccount =
        Array.isArray(accounts) && typeof accounts[0] === "string"
          ? accounts[0]
          : undefined;
      try {
        if (!providerAccount || getAddress(providerAccount) !== from) {
          throw new Error("account mismatch");
        }
      } catch {
        throw new WalletSafetyError(
          "The wallet account changed before approval. Review the action again.",
          "account-changed",
        );
      }
    };

    // Account first, then a double-read network identity check. Re-read both once
    // more immediately before the wallet request to close async change windows.
    await assertActiveProviderAccount();
    const verification = await verifyHyperEvmProvider(provider, config);
    if (verification.status !== "verified") {
      throw new WalletSafetyError(
        "The active network could not be verified as HyperEVM. No transaction was sent.",
        verification.status === "provider-unavailable"
          ? "provider-unavailable"
          : verification.status === "wrong-chain"
            ? "unexpected-chain"
            : "unverified-network",
      );
    }
    await assertActiveProviderAccount();
    const finalVerification = await verifyHyperEvmProvider(provider, config);
    if (
      finalVerification.status !== "verified" ||
      providerAccountChanged ||
      providerChainChanged
    ) {
      throw new WalletSafetyError(
        "The wallet account or network changed during review. No transaction was sent.",
        providerAccountChanged
          ? "account-changed"
          : finalVerification.status === "provider-unavailable"
            ? "provider-unavailable"
            : finalVerification.status === "identity-mismatch"
              ? "unverified-network"
              : "unexpected-chain",
      );
    }

    let result: unknown;
    try {
      result = await provider.request({
        method: "eth_sendTransaction",
        params: [
          {
            from,
            to: target,
            ...(transaction.data ? { data: transaction.data } : {}),
            ...(transaction.value ? { value: transaction.value } : {}),
          },
        ],
      });
    } catch (error) {
      if (isDefinitivePreSubmissionError(error)) {
        throw error;
      }
      throw new WalletSafetyError(
        "The wallet did not confirm whether the transaction was submitted. Do not retry until you check the account in an explorer.",
        "submission-outcome-unknown",
      );
    }
    if (typeof result !== "string" || !/^0x[0-9a-f]{64}$/i.test(result)) {
      throw new WalletSafetyError(
        "The wallet returned an invalid transaction identifier. Submission status is unknown; do not retry until you check the account in an explorer.",
        "submission-outcome-unknown",
      );
    }
    return result as Hash;
  } finally {
    if (accountListenerInstalled) {
      try {
        provider.removeListener("accountsChanged", invalidateProviderAccount);
      } catch {
        // Cleanup is best-effort and must not turn a successful submission into
        // an apparent failure that could prompt an unsafe retry.
      }
    }
    if (chainListenerInstalled) {
      try {
        provider.removeListener("chainChanged", invalidateProviderChain);
      } catch {
        // See the accountsChanged cleanup rationale above.
      }
    }
  }
}
