import { getAddress, isAddress, type Address } from "viem";

import mainnetManifest from "@/contracts/deployments/v1/hyperevm-mainnet.json";
import testnetManifest from "@/contracts/deployments/v1/hyperevm-testnet.json";

export const SUPPORTED_CHAIN_IDS = [998, 999] as const;

export type SupportedChainId = (typeof SUPPORTED_CHAIN_IDS)[number];

type ContractReference = {
  address: Address;
  abi: `${string}@v${number}`;
};

export type VaultContractReference = ContractReference & {
  assetDecimals: number;
  assetSymbol: string;
  shareDecimals: number;
  shareSymbol: string;
  hyperCoreAccount: Address;
  perpDexIndex: number;
};

export type TokenContractReference = ContractReference & {
  tokenDecimals: number;
  tokenSymbol: string;
};

export type DeploymentManifest = {
  schemaVersion: 1;
  release: "v1";
  chainId: SupportedChainId;
  network: string;
  status: "deployed" | "undeployed";
  rpc: {
    defaultUrl: string;
    historicalState: false;
    webSocket: false;
  };
  infrastructure: {
    multicall3: {
      address: Address;
      blockCreated: number;
    };
  };
  contracts: {
    vault: VaultContractReference | null;
    governor: ContractReference | null;
    rewards: TokenContractReference | null;
  };
  assetRegistryVersion: string | null;
  historyProvider: {
    name: string;
    documentationUrl: string;
  } | null;
};

type JsonManifest = Omit<DeploymentManifest, "infrastructure" | "contracts"> & {
  infrastructure: {
    multicall3: { address: string; blockCreated: number };
  };
  contracts: {
    vault: (Omit<VaultContractReference, "address" | "hyperCoreAccount"> & {
      address: string;
      hyperCoreAccount: string;
    }) | null;
    governor: (Omit<ContractReference, "address"> & { address: string }) | null;
    rewards: (Omit<TokenContractReference, "address"> & { address: string }) | null;
  };
};

const rawManifests = {
  998: testnetManifest,
  999: mainnetManifest,
} as const;

function checkedAddress(value: string, field: string): Address {
  if (!isAddress(value, { strict: true })) {
    throw new Error(`Invalid address in deployment manifest at ${field}`);
  }
  const address = getAddress(value);
  if (address === "0x0000000000000000000000000000000000000000") {
    throw new Error(`Zero address in deployment manifest at ${field}`);
  }
  return address;
}

function validateManifest(input: JsonManifest): DeploymentManifest {
  if (input.schemaVersion !== 1 || input.release !== "v1") {
    throw new Error("Unsupported CAKE deployment manifest version");
  }
  if (!SUPPORTED_CHAIN_IDS.includes(input.chainId)) {
    throw new Error(`Unsupported chain id ${input.chainId}`);
  }
  if (input.status === "deployed" && input.contracts.vault === null) {
    throw new Error("A deployed manifest must include the vault contract");
  }

  const vault = input.contracts.vault;
  const governor = input.contracts.governor;
  const rewards = input.contracts.rewards;

  return {
    ...input,
    infrastructure: {
      multicall3: {
        ...input.infrastructure.multicall3,
        address: checkedAddress(
          input.infrastructure.multicall3.address,
          "infrastructure.multicall3.address",
        ),
      },
    },
    contracts: {
      vault:
        vault === null
          ? null
          : {
              ...vault,
              address: checkedAddress(vault.address, "contracts.vault.address"),
              hyperCoreAccount: checkedAddress(
                vault.hyperCoreAccount,
                "contracts.vault.hyperCoreAccount",
              ),
            },
      governor:
        governor === null
          ? null
          : {
              ...governor,
              address: checkedAddress(
                governor.address,
                "contracts.governor.address",
              ),
            },
      rewards:
        rewards === null
          ? null
          : {
              ...rewards,
              address: checkedAddress(rewards.address, "contracts.rewards.address"),
            },
    },
  };
}

const manifests = new Map<SupportedChainId, DeploymentManifest>(
  SUPPORTED_CHAIN_IDS.map((chainId) => [
    chainId,
    validateManifest(rawManifests[chainId] as JsonManifest),
  ]),
);

export function isSupportedChainId(chainId: number): chainId is SupportedChainId {
  return SUPPORTED_CHAIN_IDS.includes(chainId as SupportedChainId);
}

export function getDeploymentManifest(
  chainId: number,
): DeploymentManifest | undefined {
  return isSupportedChainId(chainId) ? manifests.get(chainId) : undefined;
}
