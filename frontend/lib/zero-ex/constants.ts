import { erc20Abi as standardErc20Abi, type Abi, type Address } from "viem";

import { cakeVaultAbi } from "@/lib/contracts/generated";
import { hyperEvmMainnet } from "@/lib/web3/chains";

export const ZERO_EX_HYPEREVM_CHAIN_ID = hyperEvmMainnet.id;
// 0x currently supports HyperEVM mainnet only. Keep this compatibility alias
// for quote-envelope code whose schema is intentionally mainnet-specific.
export const HYPEREVM_CHAIN_ID = ZERO_EX_HYPEREVM_CHAIN_ID;
export const hyperEvmChain = hyperEvmMainnet;

export const NATIVE_HYPE_ADDRESS =
  "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" as Address;
export const ZERO_ADDRESS =
  "0x0000000000000000000000000000000000000000" as Address;

// Official 0x AllowanceHolder deployment for Cancun chains, including HyperEVM.
// Source: https://github.com/0xProject/0x-settler#allowanceholder-addresses
export const ZERO_EX_ALLOWANCE_HOLDER =
  "0x0000000000001ff3684f28c67538d4d072c22734" as Address;

// Official cross-chain registry. ownerOf(2) is the current taker Settler and
// prev(2) is accepted during 0x's deployment dwell window.
// Source: https://github.com/0xProject/0x-settler#how-do-i-find-the-most-recent-deployment
export const ZERO_EX_SETTLER_REGISTRY =
  "0x00000000000004533fe15556b1e086bb1a72ceae" as Address;
export const ZERO_EX_TAKER_SETTLER_FEATURE_ID = 2n;

export const MAX_UINT256 = (1n << 256n) - 1n;

export const allowanceHolderAbi = [
  {
    type: "function",
    name: "exec",
    stateMutability: "payable",
    inputs: [
      { name: "operator", type: "address" },
      { name: "token", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "target", type: "address" },
      { name: "data", type: "bytes" },
    ],
    outputs: [{ name: "result", type: "bytes" }],
  },
] as const satisfies Abi;

// Current 0x taker Settlers expose this stable entry point. The action list is
// intentionally opaque to integrators, but AllowedSlippage is authoritative
// for recipient, output token, and minimum output validation.
// Source: https://github.com/0xProject/0x-settler/blob/master/src/Settler.sol
export const settlerExecuteAbi = [
  {
    type: "function",
    name: "execute",
    stateMutability: "payable",
    inputs: [
      {
        name: "slippage",
        type: "tuple",
        components: [
          { name: "recipient", type: "address" },
          { name: "buyToken", type: "address" },
          { name: "minAmountOut", type: "uint256" },
        ],
      },
      { name: "actions", type: "bytes[]" },
      { name: "zid", type: "bytes32" },
    ],
    outputs: [{ name: "success", type: "bool" }],
  },
] as const satisfies Abi;

export const settlerRegistryAbi = [
  {
    type: "function",
    name: "ownerOf",
    stateMutability: "view",
    inputs: [{ name: "tokenId", type: "uint256" }],
    outputs: [{ name: "owner", type: "address" }],
  },
  {
    type: "function",
    name: "prev",
    stateMutability: "view",
    inputs: [{ name: "featureId", type: "uint128" }],
    outputs: [{ name: "settler", type: "address" }],
  },
] as const satisfies Abi;

export const erc20Abi = standardErc20Abi;
export const erc4626Abi = cakeVaultAbi;

export function sameAddress(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

export function normalizeAddress(address: Address): Address {
  return address.toLowerCase() as Address;
}
