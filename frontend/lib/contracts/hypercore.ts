import {
  decodeAbiParameters,
  encodeAbiParameters,
  type Address,
  type Hex,
} from "viem";

// Hyperliquid L1Read.sol v1, published at:
// https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore
export const HYPERCORE_READ_PRECOMPILES = {
  position: "0x0000000000000000000000000000000000000813",
  oraclePrice: "0x0000000000000000000000000000000000000807",
  l1BlockNumber: "0x0000000000000000000000000000000000000809",
  accountMarginSummary: "0x000000000000000000000000000000000000080F",
} as const satisfies Record<string, Address>;

const positionInput = [
  { name: "user", type: "address" },
  { name: "perp", type: "uint32" },
] as const;

const positionOutput = [
  { name: "szi", type: "int64" },
  { name: "entryNtl", type: "uint64" },
  { name: "isolatedRawUsd", type: "int64" },
  { name: "leverage", type: "uint32" },
  { name: "isIsolated", type: "bool" },
] as const;

const indexInput = [{ name: "index", type: "uint32" }] as const;

const marginInput = [
  { name: "perpDexIndex", type: "uint32" },
  { name: "user", type: "address" },
] as const;

const marginOutput = [
  { name: "accountValue", type: "int64" },
  { name: "marginUsed", type: "uint64" },
  { name: "ntlPos", type: "uint64" },
  { name: "rawUsd", type: "int64" },
] as const;

export function encodePositionRead(account: Address, marketId: number): Hex {
  return encodeAbiParameters(positionInput, [account, marketId]);
}

export function decodePositionRead(data: Hex) {
  const [szi, entryNtl, isolatedRawUsd, leverage, isIsolated] =
    decodeAbiParameters(positionOutput, data);
  return { szi, entryNtl, isolatedRawUsd, leverage, isIsolated };
}

export function encodeOraclePriceRead(marketId: number): Hex {
  return encodeAbiParameters(indexInput, [marketId]);
}

export function decodeOraclePriceRead(data: Hex): bigint {
  return decodeAbiParameters([{ type: "uint64" }], data)[0];
}

export function decodeL1BlockNumberRead(data: Hex): bigint {
  return decodeAbiParameters([{ type: "uint64" }], data)[0];
}

export function encodeAccountMarginSummaryRead(
  perpDexIndex: number,
  account: Address,
): Hex {
  return encodeAbiParameters(marginInput, [perpDexIndex, account]);
}

export function decodeAccountMarginSummaryRead(data: Hex) {
  const [accountValue, marginUsed, ntlPos, rawUsd] = decodeAbiParameters(
    marginOutput,
    data,
  );
  return { accountValue, marginUsed, ntlPos, rawUsd };
}
