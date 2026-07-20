import { describe, expect, it } from "bun:test";
import {
  encodeFunctionData,
  encodeFunctionResult,
  type Address,
  type Hex,
} from "viem";

import {
  loadRuntimeConfig,
  toPublicOnboardingConfig,
  type RuntimeConfig,
  type RuntimeEnvironment,
  type SupportedSellToken,
} from "./config";
import {
  HYPEREVM_CHAIN_ID,
  NATIVE_HYPE_ADDRESS,
  ZERO_EX_ALLOWANCE_HOLDER,
  ZERO_EX_SETTLER_REGISTRY,
  allowanceHolderAbi,
  settlerExecuteAbi,
  settlerRegistryAbi,
} from "./constants";
import { OnboardingError, type OnboardingErrorCode } from "./errors";
import { createQuoteHttpHandler, type QuoteRateLimiter } from "./http-handler";
import {
  assertExecutableEnvelopePolicy,
  assertFreshEnvelope,
  normalizeAndValidateQuote,
} from "./policy";
import { fetchZeroExQuote } from "./quote-service";
import {
  createRegistryReader,
  type RegistryReader,
  type RpcCallPort,
} from "./registry";
import type {
  QuoteRequest,
  RequestEnvelope,
  UpstreamSwapResponse,
  ZeroExQuoteEnvelope,
} from "./schemas";

const ADDRESS = {
  usdc: "0x1111111111111111111111111111111111111111" as Address,
  vault: "0x2222222222222222222222222222222222222222" as Address,
  sellToken: "0x3333333333333333333333333333333333333333" as Address,
  taker: "0x4444444444444444444444444444444444444444" as Address,
  currentSettler: "0x5555555555555555555555555555555555555555" as Address,
  previousSettler: "0x6666666666666666666666666666666666666666" as Address,
  attacker: "0x7777777777777777777777777777777777777777" as Address,
} as const;

const FIXED_NOW = new Date("2026-07-18T12:00:00.000Z");
const API_KEY = "server-side-secret";
const DEFAULT_SELL_AMOUNT = "1000";

const ERC20_TOKEN = {
  kind: "erc20",
  name: "Test Token",
  symbol: "TEST",
  decimals: 18,
  address: ADDRESS.sellToken,
  minSellAmount: "100",
  maxSellAmount: "100000000000",
} satisfies SupportedSellToken;

const NATIVE_TOKEN = {
  kind: "native",
  symbol: "HYPE",
  decimals: 18,
  address: NATIVE_HYPE_ADDRESS,
  minSellAmount: "1000000000000000",
  maxSellAmount: "100000000000000000000",
} satisfies SupportedSellToken;

const RUNTIME_CONFIG: RuntimeConfig = {
  apiKey: API_KEY,
  deployment: {
    chainId: HYPEREVM_CHAIN_ID,
    rpcUrl: "https://rpc.hyperliquid.xyz/evm",
    canonicalUsdc: {
      symbol: "USDC",
      decimals: 6,
      address: ADDRESS.usdc,
    },
    cakeVault: {
      symbol: "CAKE",
      decimals: 18,
      address: ADDRESS.vault,
    },
  },
  onboarding: {
    enabled: true,
    quoteTtlSeconds: 20,
    nativeGasReserveWei: "10000000000000000",
    slippageBps: { min: 10, default: 50, max: 100 },
    sellTokens: [ERC20_TOKEN, NATIVE_TOKEN],
  },
};

const GENUINE_SETTLERS = new Set<Address>([
  ADDRESS.currentSettler,
  ADDRESS.previousSettler,
]);

const DEFAULT_REQUEST: QuoteRequest = {
  kind: "quote",
  taker: ADDRESS.taker,
  sellToken: ADDRESS.sellToken,
  sellAmount: DEFAULT_SELL_AMOUNT,
  slippageBps: 50,
};

function requestEnvelope(
  request: QuoteRequest = DEFAULT_REQUEST,
): RequestEnvelope {
  return {
    chainId: HYPEREVM_CHAIN_ID,
    taker: request.taker,
    recipient: request.taker,
    sellToken: request.sellToken,
    buyToken: ADDRESS.usdc,
    sellAmount: request.sellAmount,
    slippageBps: request.slippageBps,
  };
}

function allowanceHolderCalldata(
  overrides: Partial<{
    operator: Address;
    sellToken: Address;
    sellAmount: bigint;
    target: Address;
    data: Hex;
  }> = {},
): Hex {
  return encodeFunctionData({
    abi: allowanceHolderAbi,
    functionName: "exec",
    args: [
      overrides.operator ?? ADDRESS.currentSettler,
      overrides.sellToken ?? ADDRESS.sellToken,
      overrides.sellAmount ?? BigInt(DEFAULT_SELL_AMOUNT),
      overrides.target ?? ADDRESS.currentSettler,
      overrides.data ?? settlerCalldata(),
    ],
  });
}

function settlerCalldata(
  overrides: Partial<{
    recipient: Address;
    buyToken: Address;
    minAmountOut: bigint;
  }> = {},
): Hex {
  return encodeFunctionData({
    abi: settlerExecuteAbi,
    functionName: "execute",
    args: [
      {
        recipient: overrides.recipient ?? ADDRESS.taker,
        buyToken: overrides.buyToken ?? ADDRESS.usdc,
        minAmountOut: overrides.minAmountOut ?? 4_950_000n,
      },
      [],
      `0x${"00".repeat(32)}`,
    ],
  });
}

function erc20UpstreamResponse(): UpstreamSwapResponse {
  return {
    allowanceTarget: ZERO_EX_ALLOWANCE_HOLDER,
    blockNumber: "123456",
    buyAmount: "5000000",
    buyToken: ADDRESS.usdc,
    fees: {
      integratorFee: null,
      integratorFees: [],
      zeroExFee: { amount: "100", token: ADDRESS.usdc, type: "volume" },
      gasFee: null,
    },
    gas: "250000",
    gasPrice: "1000000000",
    issues: {
      allowance: { actual: "0", spender: ZERO_EX_ALLOWANCE_HOLDER },
      balance: null,
      simulationIncomplete: false,
      invalidSourcesPassed: [],
    },
    liquidityAvailable: true,
    minBuyAmount: "4950000",
    mode: "exact-in",
    route: {
      fills: [
        {
          from: ADDRESS.sellToken,
          to: ADDRESS.usdc,
          source: "HyperSwap",
          proportionBps: "10000",
        },
      ],
      tokens: [
        { address: ADDRESS.sellToken, symbol: "TEST" },
        { address: ADDRESS.usdc, symbol: "USDC" },
      ],
    },
    sellAmount: DEFAULT_SELL_AMOUNT,
    sellToken: ADDRESS.sellToken,
    tokenMetadata: {
      buyToken: {
        buyTaxBps: "0",
        sellTaxBps: null,
        transferTaxBps: "0",
      },
      sellToken: {
        buyTaxBps: null,
        sellTaxBps: "0",
        transferTaxBps: "0",
      },
    },
    totalNetworkFee: "250000000000000",
    transaction: {
      to: ZERO_EX_ALLOWANCE_HOLDER,
      data: allowanceHolderCalldata(),
      gas: "250000",
      gasPrice: "1000000000",
      value: "0",
    },
    zid: "0xabc123",
  };
}

function nativeUpstreamResponse(): UpstreamSwapResponse {
  const sellAmount = "1000000000000000000";
  return {
    allowanceTarget: null,
    blockNumber: "123456",
    buyAmount: "5000000",
    buyToken: ADDRESS.usdc,
    fees: {
      integratorFee: null,
      integratorFees: [],
      zeroExFee: null,
      gasFee: null,
    },
    gas: "250000",
    gasPrice: "1000000000",
    issues: {
      allowance: null,
      balance: null,
      simulationIncomplete: false,
      invalidSourcesPassed: [],
    },
    liquidityAvailable: true,
    minBuyAmount: "4950000",
    mode: "exact-in",
    route: {
      fills: [
        {
          from: NATIVE_HYPE_ADDRESS,
          to: ADDRESS.usdc,
          source: "HyperSwap",
          proportionBps: "10000",
        },
      ],
      tokens: [
        { address: NATIVE_HYPE_ADDRESS, symbol: "HYPE" },
        { address: ADDRESS.usdc, symbol: "USDC" },
      ],
    },
    sellAmount,
    sellToken: NATIVE_HYPE_ADDRESS,
    tokenMetadata: {
      buyToken: { buyTaxBps: "0" },
      sellToken: {},
    },
    totalNetworkFee: "250000000000000",
    transaction: {
      to: ADDRESS.previousSettler,
      data: settlerCalldata(),
      gas: "250000",
      gasPrice: "1000000000",
      value: sellAmount,
    },
    zid: "0xdef456",
  };
}

function validateErc20(
  response: UpstreamSwapResponse = erc20UpstreamResponse(),
): ZeroExQuoteEnvelope {
  return normalizeAndValidateQuote({
    kind: "quote",
    response,
    request: requestEnvelope(),
    token: ERC20_TOKEN,
    quoteTtlSeconds: RUNTIME_CONFIG.onboarding.quoteTtlSeconds,
    now: FIXED_NOW,
    genuineSettlers: GENUINE_SETTLERS,
  });
}

function validateNative(
  response: UpstreamSwapResponse = nativeUpstreamResponse(),
): ZeroExQuoteEnvelope {
  const request: QuoteRequest = {
    kind: "quote",
    taker: ADDRESS.taker,
    sellToken: NATIVE_HYPE_ADDRESS,
    sellAmount: "1000000000000000000",
    slippageBps: 50,
  };
  return normalizeAndValidateQuote({
    kind: "quote",
    response,
    request: requestEnvelope(request),
    token: NATIVE_TOKEN,
    quoteTtlSeconds: RUNTIME_CONFIG.onboarding.quoteTtlSeconds,
    now: FIXED_NOW,
    genuineSettlers: GENUINE_SETTLERS,
  });
}

function cloneResponse(response: UpstreamSwapResponse): UpstreamSwapResponse {
  return structuredClone(response);
}

function capturedError(action: () => unknown): OnboardingError {
  let caught: unknown;
  try {
    action();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(OnboardingError);
  return caught as OnboardingError;
}

async function capturedAsyncError(
  action: () => Promise<unknown>,
): Promise<OnboardingError> {
  let caught: unknown;
  try {
    await action();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(OnboardingError);
  return caught as OnboardingError;
}

function expectPolicyError(
  mutate: (response: UpstreamSwapResponse) => void,
  code: OnboardingErrorCode = "INVALID_QUOTE",
): void {
  const response = cloneResponse(erc20UpstreamResponse());
  mutate(response);
  expect(capturedError(() => validateErc20(response)).code).toBe(code);
}

function runtimeEnvironment(
  config: RuntimeConfig = RUNTIME_CONFIG,
): RuntimeEnvironment {
  return {
    ZERO_EX_API_KEY: config.apiKey,
    CAKE_DEPLOYMENT_MANIFEST_JSON: JSON.stringify(config.deployment),
    ZERO_EX_ONBOARDING_CONFIG_JSON: JSON.stringify(config.onboarding),
  };
}

interface CapturedFetch {
  url: string;
  init: RequestInit | undefined;
}

function responseFetch(
  createResponse: () => Response,
  calls: CapturedFetch[] = [],
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return createResponse();
  }) as typeof fetch;
}

function jsonUpstreamFetch(
  body: unknown = erc20UpstreamResponse(),
  calls: CapturedFetch[] = [],
): typeof fetch {
  return responseFetch(
    () =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    calls,
  );
}

const REGISTRY: RegistryReader = {
  async readGenuineSettlers() {
    return GENUINE_SETTLERS;
  },
};

function quoteRequest(
  body: unknown = DEFAULT_REQUEST,
  headerOverrides: Record<string, string | undefined> = {},
): Request {
  const headers = new Headers({
    "content-type": "application/json",
    "cf-connecting-ip": "203.0.113.9",
    origin: "https://cake.test",
    "sec-fetch-site": "same-origin",
  });
  for (const [name, value] of Object.entries(headerOverrides)) {
    if (value === undefined) headers.delete(name);
    else headers.set(name, value);
  }
  return new Request("https://cake.test/api/zero-ex/quote", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function handlerHarness(
  options: {
    config?: RuntimeConfig;
    rateDecisions?: Partial<Record<"ip" | "taker", boolean>>;
    upstreamResponse?: () => Response;
  } = {},
) {
  const rateCalls: Array<{ scope: "ip" | "taker"; key: string }> = [];
  const upstreamCalls: CapturedFetch[] = [];
  const rateLimiter: QuoteRateLimiter = {
    async limit(scope, key) {
      rateCalls.push({ scope, key });
      return options.rateDecisions?.[scope] ?? true;
    },
  };
  const fetchImpl = responseFetch(
    options.upstreamResponse ??
      (() =>
        new Response(JSON.stringify(erc20UpstreamResponse()), {
          status: 200,
          headers: { "content-type": "application/json" },
        })),
    upstreamCalls,
  );
  const config = options.config ?? RUNTIME_CONFIG;
  const handler = createQuoteHttpHandler({
    loadConfig: () => config,
    env: {},
    rateLimiter,
    createRegistry: () => REGISTRY,
    fetchImpl,
    now: () => FIXED_NOW,
  });
  return { handler, rateCalls, upstreamCalls };
}

async function errorBody(response: Response): Promise<{
  error: {
    code: OnboardingErrorCode;
    message: string;
    retryAfterSeconds?: number;
  };
}> {
  return (await response.json()) as {
    error: {
      code: OnboardingErrorCode;
      message: string;
      retryAfterSeconds?: number;
    };
  };
}

describe("runtime configuration", () => {
  it("keeps credentials server-side and publishes only fixed HyperEVM capabilities", () => {
    const loaded = loadRuntimeConfig(runtimeEnvironment());
    const publicConfig = toPublicOnboardingConfig(loaded);

    expect(publicConfig.chainId).toBe(999);
    expect(publicConfig.canonicalUsdc.address).toBe(ADDRESS.usdc);
    expect(publicConfig.zeroExContracts.allowanceHolder).toBe(
      ZERO_EX_ALLOWANCE_HOLDER,
    );
    expect(publicConfig.zeroExContracts.settlerRegistry).toBe(
      ZERO_EX_SETTLER_REGISTRY,
    );
    expect(publicConfig.capabilities).toEqual({
      crossChain: false,
      gasless: false,
    });
    expect(JSON.stringify(publicConfig)).not.toContain(API_KEY);
  });

  it("rejects canonical USDC in the sell-token allowlist", () => {
    const unsafeConfig: RuntimeConfig = {
      ...RUNTIME_CONFIG,
      onboarding: {
        ...RUNTIME_CONFIG.onboarding,
        sellTokens: [{ ...ERC20_TOKEN, address: ADDRESS.usdc }],
      },
    };

    expect(() => loadRuntimeConfig(runtimeEnvironment(unsafeConfig))).toThrow(
      "Canonical USDC cannot be a 0x sell token",
    );
  });

  it("rejects duplicate token addresses and inverted per-token limits", () => {
    const invalidOnboarding = {
      ...RUNTIME_CONFIG.onboarding,
      sellTokens: [
        { ...ERC20_TOKEN, minSellAmount: "200", maxSellAmount: "100" },
        { ...ERC20_TOKEN, name: "Duplicate" },
      ],
    };
    const env = runtimeEnvironment();
    env.ZERO_EX_ONBOARDING_CONFIG_JSON = JSON.stringify(invalidOnboarding);

    expect(() => loadRuntimeConfig(env)).toThrow(
      "0x onboarding config failed validation",
    );
  });

  it("supports a chain-998 direct-deposit product but rejects 0x on testnet", () => {
    const testnetConfig: RuntimeConfig = {
      ...RUNTIME_CONFIG,
      apiKey: "",
      deployment: {
        ...RUNTIME_CONFIG.deployment,
        chainId: 998,
        rpcUrl: "https://rpc.hyperliquid-testnet.xyz/evm",
      },
      onboarding: { ...RUNTIME_CONFIG.onboarding, enabled: false },
    };
    const testnetEnv = runtimeEnvironment(testnetConfig);
    delete testnetEnv.ZERO_EX_API_KEY;

    const loaded = loadRuntimeConfig(testnetEnv);
    expect(toPublicOnboardingConfig(loaded)).toMatchObject({
      chainId: 998,
      network: "testnet",
      enabled: false,
    });

    testnetEnv.ZERO_EX_ONBOARDING_CONFIG_JSON = JSON.stringify({
      ...testnetConfig.onboarding,
      enabled: true,
    });
    testnetEnv.ZERO_EX_API_KEY = API_KEY;
    expect(() => loadRuntimeConfig(testnetEnv)).toThrow(
      "0x onboarding can only be enabled on supported HyperEVM mainnet",
    );
  });
});

describe("same-origin quote HTTP boundary", () => {
  it("uses the canonical v2 query and secret server headers", async () => {
    const { handler, rateCalls, upstreamCalls } = handlerHarness();
    const response = await handler(quoteRequest());
    const body = (await response.json()) as ZeroExQuoteEnvelope;

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store, max-age=0");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(rateCalls).toEqual([
      { scope: "ip", key: "203.0.113.9" },
      { scope: "taker", key: ADDRESS.taker },
    ]);
    expect(upstreamCalls).toHaveLength(1);

    const call = upstreamCalls[0];
    const url = new URL(call.url);
    expect(url.origin).toBe("https://api.0x.org");
    expect(url.pathname).toBe("/swap/allowance-holder/quote");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      chainId: "999",
      taker: ADDRESS.taker,
      recipient: ADDRESS.taker,
      sellToken: ADDRESS.sellToken,
      buyToken: ADDRESS.usdc,
      sellAmount: DEFAULT_SELL_AMOUNT,
      slippageBps: "50",
    });
    expect(call.init?.method).toBe("GET");
    expect(call.init?.cache).toBe("no-store");
    const upstreamHeaders = new Headers(call.init?.headers);
    expect(upstreamHeaders.get("0x-api-key")).toBe(API_KEY);
    expect(upstreamHeaders.get("0x-version")).toBe("v2");
    expect(upstreamHeaders.get("accept")).toBe("application/json");

    expect(body.request.chainId).toBe(999);
    expect(body.request.buyToken).toBe(ADDRESS.usdc);
    expect(body.request.taker).toBe(ADDRESS.taker);
    expect(body.request.recipient).toBe(ADDRESS.taker);
    expect(JSON.stringify(body)).not.toContain(API_KEY);
  });

  const forbiddenOrigins: Array<{
    name: string;
    headers: Record<string, string | undefined>;
  }> = [
    { name: "missing Origin", headers: { origin: undefined } },
    { name: "a cross-origin Origin", headers: { origin: "https://evil.test" } },
    { name: "a malformed Origin", headers: { origin: "not a URL" } },
    {
      name: "cross-site Fetch Metadata",
      headers: { "sec-fetch-site": "cross-site" },
    },
    {
      name: "same-site Fetch Metadata",
      headers: { "sec-fetch-site": "same-site" },
    },
  ];

  for (const testCase of forbiddenOrigins) {
    it(`rejects ${testCase.name} before consuming rate-limit quota`, async () => {
      const { handler, rateCalls, upstreamCalls } = handlerHarness();
      const response = await handler(
        quoteRequest(DEFAULT_REQUEST, testCase.headers),
      );

      expect(response.status).toBe(403);
      expect((await errorBody(response)).error.code).toBe("ORIGIN_FORBIDDEN");
      expect(rateCalls).toEqual([]);
      expect(upstreamCalls).toEqual([]);
    });
  }

  const disallowedRequests: Array<{
    name: string;
    body: Record<string, unknown>;
    status: number;
    code: OnboardingErrorCode;
  }> = [
    {
      name: "an unlisted token",
      body: { ...DEFAULT_REQUEST, sellToken: ADDRESS.attacker },
      status: 422,
      code: "UNSUPPORTED_TOKEN",
    },
    {
      name: "an amount below the token minimum",
      body: { ...DEFAULT_REQUEST, sellAmount: "99" },
      status: 422,
      code: "INVALID_REQUEST",
    },
    {
      name: "an amount above the token maximum",
      body: { ...DEFAULT_REQUEST, sellAmount: "100000000001" },
      status: 422,
      code: "INVALID_REQUEST",
    },
    {
      name: "slippage below the configured minimum",
      body: { ...DEFAULT_REQUEST, slippageBps: 9 },
      status: 422,
      code: "INVALID_REQUEST",
    },
    {
      name: "slippage above the configured maximum",
      body: { ...DEFAULT_REQUEST, slippageBps: 101 },
      status: 422,
      code: "INVALID_REQUEST",
    },
    {
      name: "a client-selected buy token",
      body: { ...DEFAULT_REQUEST, buyToken: ADDRESS.attacker },
      status: 400,
      code: "INVALID_REQUEST",
    },
  ];

  for (const testCase of disallowedRequests) {
    it(`rejects ${testCase.name} without contacting 0x`, async () => {
      const { handler, upstreamCalls } = handlerHarness();
      const response = await handler(quoteRequest(testCase.body));

      expect(response.status).toBe(testCase.status);
      expect((await errorBody(response)).error.code).toBe(testCase.code);
      expect(upstreamCalls).toEqual([]);
    });
  }

  it("enforces the connection rate limit before parsing wallet input", async () => {
    const { handler, rateCalls, upstreamCalls } = handlerHarness({
      rateDecisions: { ip: false },
    });
    const response = await handler(quoteRequest("not-json"));
    const body = await errorBody(response);

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(body.error).toMatchObject({
      code: "RATE_LIMITED",
      retryAfterSeconds: 60,
    });
    expect(rateCalls).toEqual([{ scope: "ip", key: "203.0.113.9" }]);
    expect(upstreamCalls).toEqual([]);
  });

  it("enforces an independent normalized-taker rate limit", async () => {
    const { handler, rateCalls, upstreamCalls } = handlerHarness({
      rateDecisions: { taker: false },
    });
    const response = await handler(quoteRequest());

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("60");
    expect((await errorBody(response)).error.code).toBe("RATE_LIMITED");
    expect(rateCalls).toEqual([
      { scope: "ip", key: "203.0.113.9" },
      { scope: "taker", key: ADDRESS.taker },
    ]);
    expect(upstreamCalls).toEqual([]);
  });
});

describe("0x upstream response boundary", () => {
  it("maps an upstream 429 without exposing its response body", async () => {
    const fetchImpl = responseFetch(
      () =>
        new Response('{"reason":"internal upstream detail"}', {
          status: 429,
          headers: { "retry-after": "17" },
        }),
    );
    const error = await capturedAsyncError(() =>
      fetchZeroExQuote(DEFAULT_REQUEST, ERC20_TOKEN, {
        config: RUNTIME_CONFIG,
        registry: REGISTRY,
        fetchImpl,
        now: () => FIXED_NOW,
      }),
    );

    expect(error.code).toBe("UPSTREAM_RATE_LIMITED");
    expect(error.status).toBe(429);
    expect(error.retryAfterSeconds).toBe(17);
    expect(error.message).not.toContain("internal upstream detail");
  });

  it("maps the current 0x TOKEN_NOT_SUPPORTED error shape", async () => {
    const fetchImpl = responseFetch(
      () =>
        new Response(
          JSON.stringify({
            name: "TOKEN_NOT_SUPPORTED",
            message: "upstream detail that must not be returned",
            data: { zid: "0xabc123" },
          }),
          { status: 400 },
        ),
    );
    const error = await capturedAsyncError(() =>
      fetchZeroExQuote(DEFAULT_REQUEST, ERC20_TOKEN, {
        config: RUNTIME_CONFIG,
        registry: REGISTRY,
        fetchImpl,
        now: () => FIXED_NOW,
      }),
    );

    expect(error.code).toBe("UNSUPPORTED_TOKEN");
    expect(error.status).toBe(422);
    expect(error.message).not.toContain("upstream detail");
  });

  const malformedResponses: Array<{
    name: string;
    response: () => Response;
  }> = [
    {
      name: "invalid JSON",
      response: () => new Response("{not-json", { status: 200 }),
    },
    {
      name: "a schema-invalid liquidity flag",
      response: () =>
        new Response(JSON.stringify({ liquidityAvailable: "yes" }), {
          status: 200,
        }),
    },
    {
      name: "schema-invalid odd-length calldata",
      response: () => {
        const body = erc20UpstreamResponse();
        if (body.transaction) body.transaction.data = "0x123" as Hex;
        return new Response(JSON.stringify(body), { status: 200 });
      },
    },
  ];

  for (const testCase of malformedResponses) {
    it(`fails closed on ${testCase.name}`, async () => {
      const error = await capturedAsyncError(() =>
        fetchZeroExQuote(DEFAULT_REQUEST, ERC20_TOKEN, {
          config: RUNTIME_CONFIG,
          registry: REGISTRY,
          fetchImpl: responseFetch(testCase.response),
          now: () => FIXED_NOW,
        }),
      );

      expect(error.code).toBe("MALFORMED_UPSTREAM_RESPONSE");
      expect(error.status).toBe(502);
    });
  }

  it("fails closed when a schema-valid response omits security-critical fields", async () => {
    const fetchImpl = jsonUpstreamFetch({ liquidityAvailable: true });
    const error = await capturedAsyncError(() =>
      fetchZeroExQuote(DEFAULT_REQUEST, ERC20_TOKEN, {
        config: RUNTIME_CONFIG,
        registry: REGISTRY,
        fetchImpl,
        now: () => FIXED_NOW,
      }),
    );

    expect(error.code).toBe("INVALID_QUOTE");
    expect(error.status).toBe(502);
  });
});

describe("firm ERC20 quote policy", () => {
  it("accepts only an exact AllowanceHolder transaction using one registry Settler", () => {
    const envelope = validateErc20();

    expect(envelope.quote.allowanceTarget).toBe(ZERO_EX_ALLOWANCE_HOLDER);
    expect(envelope.quote.issues.allowance?.spender).toBe(
      ZERO_EX_ALLOWANCE_HOLDER,
    );
    expect(envelope.quote.transaction).toEqual({
      to: ZERO_EX_ALLOWANCE_HOLDER,
      data: allowanceHolderCalldata({
        operator: ADDRESS.currentSettler,
        target: ADDRESS.currentSettler,
      }),
      gas: "250000",
      gasPrice: "1000000000",
      value: "0",
    });
    expect(envelope.issuedAt).toBe("2026-07-18T12:00:00.000Z");
    expect(envelope.expiresAt).toBe("2026-07-18T12:00:20.000Z");
    expect(() =>
      assertExecutableEnvelopePolicy(envelope, ERC20_TOKEN, GENUINE_SETTLERS, {
        allowAllowanceIssue: true,
      }),
    ).not.toThrow();
  });

  const maliciousMutations: Array<{
    name: string;
    mutate: (response: UpstreamSwapResponse) => void;
    code?: OnboardingErrorCode;
  }> = [
    {
      name: "a non-canonical buy token",
      mutate: (response) => {
        response.buyToken = ADDRESS.attacker;
      },
    },
    {
      name: "a substituted sell token",
      mutate: (response) => {
        response.sellToken = ADDRESS.attacker;
      },
    },
    {
      name: "a substituted sell amount",
      mutate: (response) => {
        response.sellAmount = "1001";
      },
    },
    {
      name: "minimum output above quoted output",
      mutate: (response) => {
        response.minBuyAmount = "5000001";
      },
    },
    {
      name: "route metadata missing canonical USDC",
      mutate: (response) => {
        if (response.route) {
          response.route.tokens = [
            { address: ADDRESS.sellToken, symbol: "TEST" },
          ];
        }
      },
    },
    {
      name: "an exact-out response",
      mutate: (response) => {
        response.mode = "exact-out";
      },
    },
    {
      name: "a direct Settler transaction target",
      mutate: (response) => {
        if (response.transaction)
          response.transaction.to = ADDRESS.currentSettler;
      },
    },
    {
      name: "an arbitrary transaction target",
      mutate: (response) => {
        if (response.transaction) response.transaction.to = ADDRESS.attacker;
      },
    },
    {
      name: "nonzero native value",
      mutate: (response) => {
        if (response.transaction) response.transaction.value = "1";
      },
    },
    {
      name: "an arbitrary allowanceTarget",
      mutate: (response) => {
        response.allowanceTarget = ADDRESS.attacker;
      },
    },
    {
      name: "an arbitrary approval spender",
      mutate: (response) => {
        if (response.issues?.allowance) {
          response.issues.allowance.spender = ADDRESS.attacker;
        }
      },
    },
    {
      name: "undecodable AllowanceHolder calldata",
      mutate: (response) => {
        if (response.transaction) response.transaction.data = "0x1234";
      },
    },
    {
      name: "a substituted calldata sell token",
      mutate: (response) => {
        if (response.transaction) {
          response.transaction.data = allowanceHolderCalldata({
            sellToken: ADDRESS.attacker,
          });
        }
      },
    },
    {
      name: "a substituted calldata sell amount",
      mutate: (response) => {
        if (response.transaction) {
          response.transaction.data = allowanceHolderCalldata({
            sellAmount: 1001n,
          });
        }
      },
    },
    {
      name: "a substituted inner USDC recipient",
      mutate: (response) => {
        if (response.transaction) {
          response.transaction.data = allowanceHolderCalldata({
            data: settlerCalldata({ recipient: ADDRESS.attacker }),
          });
        }
      },
    },
    {
      name: "a substituted inner buy token",
      mutate: (response) => {
        if (response.transaction) {
          response.transaction.data = allowanceHolderCalldata({
            data: settlerCalldata({ buyToken: ADDRESS.attacker }),
          });
        }
      },
    },
    {
      name: "a substituted inner minimum output",
      mutate: (response) => {
        if (response.transaction) {
          response.transaction.data = allowanceHolderCalldata({
            data: settlerCalldata({ minAmountOut: 1n }),
          });
        }
      },
    },
    {
      name: "an unregistered calldata operator",
      mutate: (response) => {
        if (response.transaction) {
          response.transaction.data = allowanceHolderCalldata({
            operator: ADDRESS.attacker,
          });
        }
      },
    },
    {
      name: "different registered operator and target Settlers",
      mutate: (response) => {
        if (response.transaction) {
          response.transaction.data = allowanceHolderCalldata({
            operator: ADDRESS.currentSettler,
            target: ADDRESS.previousSettler,
          });
        }
      },
    },
    {
      name: "an unregistered calldata target",
      mutate: (response) => {
        if (response.transaction) {
          response.transaction.data = allowanceHolderCalldata({
            target: ADDRESS.attacker,
          });
        }
      },
    },
    {
      name: "an unresolved balance issue",
      mutate: (response) => {
        if (response.issues) {
          response.issues.balance = {
            token: ADDRESS.sellToken,
            actual: "999",
            expected: DEFAULT_SELL_AMOUNT,
          };
        }
      },
      code: "INSUFFICIENT_BALANCE",
    },
    {
      name: "an incomplete simulation",
      mutate: (response) => {
        if (response.issues) response.issues.simulationIncomplete = true;
      },
      code: "SIMULATION_INCOMPLETE",
    },
    {
      name: "reported invalid sources",
      mutate: (response) => {
        if (response.issues)
          response.issues.invalidSourcesPassed = ["Malicious"];
      },
    },
    {
      name: "unavailable liquidity",
      mutate: (response) => {
        response.liquidityAvailable = false;
      },
      code: "INSUFFICIENT_LIQUIDITY",
    },
  ];

  for (const testCase of maliciousMutations) {
    it(`rejects ${testCase.name}`, () => {
      expectPolicyError(testCase.mutate, testCase.code);
    });
  }

  it("requires a newly verified registry set when revalidating a serialized quote", () => {
    const envelope = validateErc20();
    const rotatedRegistry = new Set<Address>([ADDRESS.attacker]);
    const error = capturedError(() =>
      assertExecutableEnvelopePolicy(envelope, ERC20_TOKEN, rotatedRegistry, {
        allowAllowanceIssue: true,
      }),
    );

    expect(error.code).toBe("INVALID_QUOTE");
  });
});

describe("native HYPE firm quote policy", () => {
  it("accepts an exact sell value sent only to a registry-verified Settler", () => {
    const envelope = validateNative();

    expect(envelope.quote.allowanceTarget).toBeNull();
    expect(envelope.quote.issues.allowance).toBeNull();
    expect(envelope.quote.transaction).toMatchObject({
      to: ADDRESS.previousSettler,
      value: "1000000000000000000",
    });
  });

  const maliciousNativeMutations: Array<{
    name: string;
    mutate: (response: UpstreamSwapResponse) => void;
  }> = [
    {
      name: "a value below the exact native sell amount",
      mutate: (response) => {
        if (response.transaction)
          response.transaction.value = "999999999999999999";
      },
    },
    {
      name: "a value above the exact native sell amount",
      mutate: (response) => {
        if (response.transaction)
          response.transaction.value = "1000000000000000001";
      },
    },
    {
      name: "AllowanceHolder as the native transaction target",
      mutate: (response) => {
        if (response.transaction)
          response.transaction.to = ZERO_EX_ALLOWANCE_HOLDER;
      },
    },
    {
      name: "an unregistered native transaction target",
      mutate: (response) => {
        if (response.transaction) response.transaction.to = ADDRESS.attacker;
      },
    },
    {
      name: "an ERC20 allowance issue",
      mutate: (response) => {
        if (response.issues) {
          response.issues.allowance = {
            actual: "0",
            spender: ZERO_EX_ALLOWANCE_HOLDER,
          };
        }
      },
    },
    {
      name: "an unknown native allowance target",
      mutate: (response) => {
        response.allowanceTarget = ADDRESS.attacker;
      },
    },
    {
      name: "a substituted native inner USDC recipient",
      mutate: (response) => {
        if (response.transaction) {
          response.transaction.data = settlerCalldata({
            recipient: ADDRESS.attacker,
          });
        }
      },
    },
    {
      name: "a substituted native inner buy token",
      mutate: (response) => {
        if (response.transaction) {
          response.transaction.data = settlerCalldata({
            buyToken: ADDRESS.attacker,
          });
        }
      },
    },
    {
      name: "a substituted native inner minimum output",
      mutate: (response) => {
        if (response.transaction) {
          response.transaction.data = settlerCalldata({ minAmountOut: 1n });
        }
      },
    },
  ];

  for (const testCase of maliciousNativeMutations) {
    it(`rejects ${testCase.name}`, () => {
      const response = cloneResponse(nativeUpstreamResponse());
      testCase.mutate(response);
      expect(capturedError(() => validateNative(response)).code).toBe(
        "INVALID_QUOTE",
      );
    });
  }
});

describe("tax and quote-expiry policy", () => {
  const taxedMutations: Array<{
    name: string;
    mutate: (response: UpstreamSwapResponse) => void;
  }> = [
    {
      name: "buy-token buy tax",
      mutate: (response) => {
        if (response.tokenMetadata)
          response.tokenMetadata.buyToken.buyTaxBps = "1";
      },
    },
    {
      name: "buy-token sell tax",
      mutate: (response) => {
        if (response.tokenMetadata)
          response.tokenMetadata.buyToken.sellTaxBps = "1";
      },
    },
    {
      name: "buy-token transfer tax",
      mutate: (response) => {
        if (response.tokenMetadata) {
          response.tokenMetadata.buyToken.transferTaxBps = "1";
        }
      },
    },
    {
      name: "sell-token buy tax",
      mutate: (response) => {
        if (response.tokenMetadata)
          response.tokenMetadata.sellToken.buyTaxBps = "1";
      },
    },
    {
      name: "sell-token sell tax",
      mutate: (response) => {
        if (response.tokenMetadata)
          response.tokenMetadata.sellToken.sellTaxBps = "1";
      },
    },
    {
      name: "sell-token transfer tax",
      mutate: (response) => {
        if (response.tokenMetadata) {
          response.tokenMetadata.sellToken.transferTaxBps = "1";
        }
      },
    },
  ];

  for (const testCase of taxedMutations) {
    it(`rejects a reported ${testCase.name}`, () => {
      const response = cloneResponse(erc20UpstreamResponse());
      testCase.mutate(response);

      expect(capturedError(() => validateErc20(response)).code).toBe(
        "TAXED_TOKEN",
      );
    });
  }

  it("rejects undetermined tax metadata on economically relevant legs", () => {
    const response = erc20UpstreamResponse();
    response.tokenMetadata = {
      buyToken: { buyTaxBps: "0", sellTaxBps: null },
      sellToken: { transferTaxBps: "0" },
    };

    expect(capturedError(() => validateErc20(response)).code).toBe(
      "TAXED_TOKEN",
    );
  });

  it("treats the exact expiry boundary and invalid dates as stale", () => {
    const envelope = validateErc20();
    const expiresAt = Date.parse(envelope.expiresAt);

    expect(() => assertFreshEnvelope(envelope, expiresAt - 1)).not.toThrow();
    expect(
      capturedError(() => assertFreshEnvelope(envelope, expiresAt)).code,
    ).toBe("QUOTE_EXPIRED");

    const invalidExpiry = structuredClone(envelope);
    invalidExpiry.expiresAt = "not-a-date";
    expect(capturedError(() => assertFreshEnvelope(invalidExpiry)).code).toBe(
      "INVALID_QUOTE",
    );
  });
});

describe("0x Settler registry rotation", () => {
  it("reads only ownerOf(2) when every quote candidate is current", async () => {
    const ownerCall = encodeFunctionData({
      abi: settlerRegistryAbi,
      functionName: "ownerOf",
      args: [2n],
    });
    const calls: Hex[] = [];
    const rpc: RpcCallPort = {
      async call(_to, data) {
        calls.push(data);
        if (data !== ownerCall) throw new Error("unexpected previous lookup");
        return encodeFunctionResult({
          abi: settlerRegistryAbi,
          functionName: "ownerOf",
          result: ADDRESS.currentSettler,
        });
      },
    };

    const settlers = await createRegistryReader(rpc).readGenuineSettlers(
      new Set([ADDRESS.currentSettler]),
    );

    expect(calls).toEqual([ownerCall]);
    expect(settlers).toEqual(new Set([ADDRESS.currentSettler]));
  });

  it("reads ownerOf(2) and prev(2), accepting both deployment generations", async () => {
    const ownerCall = encodeFunctionData({
      abi: settlerRegistryAbi,
      functionName: "ownerOf",
      args: [2n],
    });
    const previousCall = encodeFunctionData({
      abi: settlerRegistryAbi,
      functionName: "prev",
      args: [2n],
    });
    const calls: Array<{ to: Address; data: Hex }> = [];
    const rpc: RpcCallPort = {
      async call(to, data) {
        calls.push({ to, data });
        if (data === ownerCall) {
          return encodeFunctionResult({
            abi: settlerRegistryAbi,
            functionName: "ownerOf",
            result: ADDRESS.currentSettler,
          });
        }
        if (data === previousCall) {
          return encodeFunctionResult({
            abi: settlerRegistryAbi,
            functionName: "prev",
            result: ADDRESS.previousSettler,
          });
        }
        throw new Error("unexpected registry calldata");
      },
    };

    const settlers = await createRegistryReader(rpc).readGenuineSettlers(
      new Set([ADDRESS.previousSettler]),
    );

    expect(calls).toEqual([
      { to: ZERO_EX_SETTLER_REGISTRY, data: ownerCall },
      { to: ZERO_EX_SETTLER_REGISTRY, data: previousCall },
    ]);
    expect(settlers).toEqual(GENUINE_SETTLERS);
    expect(settlers.has(ADDRESS.currentSettler)).toBe(true);
    expect(settlers.has(ADDRESS.previousSettler)).toBe(true);
  });

  it("fails closed on malformed registry contract return data", async () => {
    const rpc: RpcCallPort = {
      async call() {
        return "0x1234";
      },
    };
    const error = await capturedAsyncError(() =>
      createRegistryReader(rpc).readGenuineSettlers(),
    );

    expect(error.code).toBe("RPC_ERROR");
    expect(error.status).toBe(502);
  });
});
