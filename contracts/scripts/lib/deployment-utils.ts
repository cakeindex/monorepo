import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export const HEX_PATTERN = /^0x[0-9a-fA-F]*$/;
export const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;
export const BYTES32_PATTERN = /^0x[0-9a-fA-F]{64}$/;
export const DEPLOYMENT_PREFLIGHT_VALIDITY_BLOCKS = 64n;

export class DeploymentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeploymentError";
  }
}

export function invariant(condition: unknown, message: string): asserts condition {
  if (!condition) throw new DeploymentError(message);
}

export function normalizeHex(value: string): string {
  invariant(HEX_PATTERN.test(value), "malformed hex response");
  return value.toLowerCase();
}

export function normalizeAddress(value: string, label = "address"): string {
  invariant(ADDRESS_PATTERN.test(value), `${label} is not a 20-byte hex address`);
  invariant(BigInt(value) !== 0n, `${label} must not be the zero address`);
  return value.toLowerCase();
}

export function quantity(value: string, label: string): bigint {
  invariant(/^0x[0-9a-fA-F]+$/.test(value), `${label} is not an RPC quantity`);
  return BigInt(value);
}

export function deploymentReceiptIsFresh(preflightBlock: bigint, receiptBlock: bigint): boolean {
  return (
    receiptBlock >= preflightBlock && receiptBlock <= preflightBlock + DEPLOYMENT_PREFLIGHT_VALIDITY_BLOCKS
  );
}

export function requireCheckedRpcUrl(checkedRpcUrl: string, override: string | undefined): string {
  invariant(
    override === undefined || override === "" || override === checkedRpcUrl,
    "archival evidence must be replayed through the checked public RPC endpoint",
  );
  return checkedRpcUrl;
}

export function word(value: bigint): string {
  invariant(value >= 0n && value < 1n << 256n, "ABI word is out of range");
  return value.toString(16).padStart(64, "0");
}

export function addressWord(address: string): string {
  return normalizeAddress(address).slice(2).padStart(64, "0");
}

export function decodeAbiString(data: string): string {
  const body = normalizeHex(data).slice(2);
  invariant(body.length >= 128, "malformed ABI string response");
  const offset = Number(BigInt(`0x${body.slice(0, 64)}`));
  invariant(offset % 32 === 0 && offset >= 32, "noncanonical ABI string offset");
  const lengthOffset = offset * 2;
  invariant(lengthOffset + 64 <= body.length, "ABI string length is out of bounds");
  const length = Number(BigInt(`0x${body.slice(lengthOffset, lengthOffset + 64)}`));
  invariant(Number.isSafeInteger(length), "ABI string is too long");
  const start = lengthOffset + 64;
  const end = start + length * 2;
  invariant(end <= body.length, "ABI string bytes are out of bounds");
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(body.slice(start, end), "hex"));
}

export interface PerpAssetInfo {
  coin: string;
  marginTableId: number;
  sizeDecimals: number;
  maxLeverage: number;
  onlyIsolated: boolean;
}

function abiWord(body: string, index: number): bigint {
  const start = index * 64;
  invariant(start + 64 <= body.length, "ABI tuple word is out of bounds");
  return BigInt(`0x${body.slice(start, start + 64)}`);
}

export function decodePerpAssetInfo(data: string): PerpAssetInfo {
  const body = normalizeHex(data).slice(2);
  invariant(body.length >= 14 * 32, "perp metadata response is too short");
  const tupleOffset = Number(abiWord(body, 0));
  invariant(tupleOffset === 32, "noncanonical perp metadata tuple offset");
  const tupleWord = tupleOffset / 32;
  const stringOffset = Number(abiWord(body, tupleWord));
  invariant(stringOffset === 160, "noncanonical perp metadata string offset");
  const marginTableId = Number(abiWord(body, tupleWord + 1));
  const sizeDecimals = Number(abiWord(body, tupleWord + 2));
  const maxLeverage = Number(abiWord(body, tupleWord + 3));
  const isolatedWord = abiWord(body, tupleWord + 4);
  invariant(isolatedWord === 0n || isolatedWord === 1n, "malformed onlyIsolated flag");

  const stringLengthWord = tupleWord + stringOffset / 32;
  const stringLength = Number(abiWord(body, stringLengthWord));
  invariant(Number.isSafeInteger(stringLength) && stringLength > 0 && stringLength <= 64, "invalid perp symbol length");
  const start = (stringLengthWord + 1) * 64;
  const end = start + stringLength * 2;
  invariant(end <= body.length, "perp symbol bytes are out of bounds");
  const coin = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(body.slice(start, end), "hex"));
  invariant(Number.isSafeInteger(marginTableId) && marginTableId >= 0, "invalid margin table ID");
  invariant(sizeDecimals >= 0 && sizeDecimals <= 8, "invalid perp size decimals");
  invariant(maxLeverage > 0 && maxLeverage <= 255, "invalid perp max leverage");
  return { coin, marginTableId, sizeDecimals, maxLeverage, onlyIsolated: isolatedWord === 1n };
}

export async function sha256File(path: string): Promise<string> {
  const bytes = await readFile(path);
  return `0x${createHash("sha256").update(bytes).digest("hex")}`;
}

export function sha256Text(text: string): string {
  return `0x${createHash("sha256").update(text).digest("hex")}`;
}

export function keccakHex(data: string): string {
  invariant(HEX_PATTERN.test(data), "cannot hash malformed hex data");
  const process = Bun.spawnSync(["cast", "keccak", data], { stdout: "pipe", stderr: "pipe" });
  invariant(process.exitCode === 0, "cast keccak failed");
  const digest = process.stdout.toString().trim().toLowerCase();
  invariant(BYTES32_PATTERN.test(digest), "cast returned a malformed keccak digest");
  return digest;
}

export async function loadJson<T>(path: string): Promise<T> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (error) {
    throw new DeploymentError(`cannot read checked JSON ${resolve(path)}: ${(error as Error).message}`);
  }
}

let requestId = 1;

export async function rpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const id = requestId++;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new DeploymentError(`RPC ${method} request failed`);
  }
  invariant(response.ok, `RPC ${method} returned HTTP ${response.status}`);
  const payload = (await response.json()) as { id: number; result?: T; error?: { code: number; message: string } };
  invariant(payload.id === id, `RPC ${method} returned a mismatched request ID`);
  invariant(!payload.error, `RPC ${method} failed with code ${payload.error?.code ?? "unknown"}`);
  invariant(payload.result !== undefined, `RPC ${method} omitted its result`);
  return payload.result;
}

export interface BatchRpcRequest {
  method: string;
  params: unknown[];
}

const MAX_RPC_BATCH_SIZE = 20;

async function rpcBatchChunk<T>(url: string, requests: BatchRpcRequest[]): Promise<T[]> {
  invariant(requests.length > 0 && requests.length <= MAX_RPC_BATCH_SIZE, "invalid JSON-RPC batch size");
  const firstId = requestId;
  const body = requests.map((request) => ({
    jsonrpc: "2.0",
    id: requestId++,
    method: request.method,
    params: request.params,
  }));
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new DeploymentError("batched RPC request failed");
  }
  invariant(response.ok, `batched RPC returned HTTP ${response.status}`);
  const payload = (await response.json()) as Array<{
    id: number;
    result?: T;
    error?: { code: number; message: string };
  }>;
  invariant(Array.isArray(payload) && payload.length === requests.length, "malformed batched RPC response");
  const byId = new Map(payload.map((entry) => [entry.id, entry]));
  return requests.map((_, index) => {
    const entry = byId.get(firstId + index);
    invariant(entry, `batched RPC response omitted item ${index}`);
    invariant(!entry.error, `batched RPC item ${index} failed with code ${entry.error?.code ?? "unknown"}`);
    invariant(entry.result !== undefined, `batched RPC item ${index} omitted its result`);
    return entry.result;
  });
}

export async function rpcBatch<T>(url: string, requests: BatchRpcRequest[]): Promise<T[]> {
  invariant(requests.length > 0, "empty JSON-RPC batch");
  const results: T[] = [];
  for (let offset = 0; offset < requests.length; offset += MAX_RPC_BATCH_SIZE) {
    results.push(...(await rpcBatchChunk<T>(url, requests.slice(offset, offset + MAX_RPC_BATCH_SIZE))));
  }
  return results;
}

export async function infoApi<T>(url: string, request: object): Promise<{ raw: string; value: T }> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    throw new DeploymentError(`HyperCore info request failed: ${(error as Error).message}`);
  }
  invariant(response.ok, `HyperCore info request returned HTTP ${response.status}`);
  const raw = await response.text();
  try {
    return { raw, value: JSON.parse(raw) as T };
  } catch {
    throw new DeploymentError("HyperCore info response was not valid JSON");
  }
}

const FORBIDDEN_KEY = /(private.?key|mnemonic|seed.?phrase|password|passphrase|secret|rpc.?url|privy)/i;

export function rejectSecretLikeKeys(value: unknown, path = "$"): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => rejectSecretLikeKeys(entry, `${path}[${index}]`));
    return;
  }
  if (value === null || typeof value !== "object") return;
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    invariant(!FORBIDDEN_KEY.test(key), `secret-like artifact key rejected at ${path}.${key}`);
    rejectSecretLikeKeys(entry, `${path}.${key}`);
  }
}
