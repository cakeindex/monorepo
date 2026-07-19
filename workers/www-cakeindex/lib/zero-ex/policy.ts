import { decodeFunctionData, type Address } from "viem";

import type { SupportedSellToken } from "./config";
import {
  HYPEREVM_CHAIN_ID,
  NATIVE_HYPE_ADDRESS,
  ZERO_EX_ALLOWANCE_HOLDER,
  allowanceHolderAbi,
  normalizeAddress,
  sameAddress,
  settlerExecuteAbi,
} from "./constants";
import { OnboardingError } from "./errors";
import type {
  NormalizedFee,
  RequestEnvelope,
  UpstreamSwapResponse,
  ZeroExQuoteEnvelope,
} from "./schemas";

export interface QuotePolicyInput {
  kind: "price" | "quote";
  response: UpstreamSwapResponse;
  request: RequestEnvelope;
  token: SupportedSellToken;
  quoteTtlSeconds: number;
  now: Date;
  genuineSettlers?: ReadonlySet<Address>;
}

function invalidQuote(message: string): never {
  throw new OnboardingError("INVALID_QUOTE", message, { status: 502 });
}

function required<T>(value: T | null | undefined, field: string): T {
  if (value === null || value === undefined) {
    invalidQuote(`0x omitted required ${field} data.`);
  }
  return value;
}

function taxValueIsNonzero(value: string | null | undefined): boolean {
  return value !== null && value !== undefined && value !== "0";
}

function assertTaxFree(
  response: UpstreamSwapResponse,
  token: SupportedSellToken,
): void {
  const metadata = required(response.tokenMetadata, "token metadata");
  const values = [
    metadata.buyToken.buyTaxBps,
    metadata.buyToken.sellTaxBps,
    metadata.buyToken.transferTaxBps,
    metadata.sellToken.buyTaxBps,
    metadata.sellToken.sellTaxBps,
    metadata.sellToken.transferTaxBps,
  ];
  if (values.some(taxValueIsNonzero)) {
    throw new OnboardingError(
      "TAXED_TOKEN",
      "This route reports a token tax and is not supported. Choose another token.",
      { status: 422 },
    );
  }
  // 0x documents null as "undetermined". Require a positive zero-tax
  // determination for the economically relevant legs; unknown transfer-tax
  // metadata is covered by the deployment-controlled token allowlist.
  if (
    metadata.buyToken.buyTaxBps !== "0" ||
    (token.kind === "erc20" && metadata.sellToken.sellTaxBps !== "0")
  ) {
    throw new OnboardingError(
      "TAXED_TOKEN",
      "0x could not verify zero tax for this route. Choose another allowlisted token.",
      { status: 422 },
    );
  }
}

function normalizeFee(
  fee: { amount: string | null; token: Address; type: string } | null | undefined,
): NormalizedFee | null {
  if (!fee || fee.amount === null) {
    return null;
  }
  return { amount: fee.amount, token: fee.token, type: fee.type };
}

function assertGenuineSettler(
  value: Address,
  genuineSettlers: ReadonlySet<Address> | undefined,
  field: string,
): void {
  if (!genuineSettlers) {
    invalidQuote(`Could not validate ${field} against the 0x registry.`);
  }
  const normalized = normalizeAddress(value);
  if (!genuineSettlers.has(normalized)) {
    invalidQuote(`${field} is not a current or previous 0x taker Settler.`);
  }
}

function assertSettlerCalldata(
  data: `0x${string}`,
  response: UpstreamSwapResponse,
  request: RequestEnvelope,
): void {
  let decoded: ReturnType<typeof decodeFunctionData<typeof settlerExecuteAbi>>;
  try {
    decoded = decodeFunctionData({ abi: settlerExecuteAbi, data });
  } catch {
    invalidQuote("Settler calldata could not be decoded.");
  }
  if (decoded.functionName !== "execute") {
    invalidQuote("Settler calldata calls an unexpected function.");
  }
  const [slippage] = decoded.args;
  const minBuyAmount = required(response.minBuyAmount, "minimum buy amount");
  if (!sameAddress(slippage.recipient, request.recipient)) {
    invalidQuote("Settler calldata contains the wrong USDC recipient.");
  }
  if (!sameAddress(slippage.buyToken, request.buyToken)) {
    invalidQuote("Settler calldata contains the wrong buy token.");
  }
  if (slippage.minAmountOut !== BigInt(minBuyAmount)) {
    invalidQuote("Settler calldata contains the wrong minimum buy amount.");
  }
}

function assertTransactionPolicy(input: QuotePolicyInput): void {
  const { response, request, token, genuineSettlers } = input;
  const transaction = required(response.transaction, "transaction");
  const value = required(transaction.value, "transaction value");
  const gas = required(transaction.gas, "transaction gas");
  const gasPrice = required(transaction.gasPrice, "transaction gas price");
  if (BigInt(gas) > 2_000_000n) {
    invalidQuote("Firm quote gas limit exceeds the application safety bound.");
  }
  if (BigInt(gasPrice) > 1_000_000_000_000_000n) {
    invalidQuote("Firm quote gas price exceeds the application safety bound.");
  }

  if (token.kind === "native") {
    if (!sameAddress(request.sellToken, NATIVE_HYPE_ADDRESS)) {
      invalidQuote("Native HYPE request token does not match the native sentinel.");
    }
    if (value !== request.sellAmount) {
      invalidQuote("Native HYPE transaction value does not match the sell amount.");
    }
    if (sameAddress(transaction.to, ZERO_EX_ALLOWANCE_HOLDER)) {
      invalidQuote("Native HYPE swaps must target a registry-verified Settler.");
    }
    assertGenuineSettler(transaction.to, genuineSettlers, "Transaction target");
    assertSettlerCalldata(transaction.data, response, request);
    return;
  }

  if (value !== "0") {
    invalidQuote("ERC20 swap transaction unexpectedly transfers native value.");
  }
  if (!sameAddress(transaction.to, ZERO_EX_ALLOWANCE_HOLDER)) {
    invalidQuote("ERC20 swap transaction does not target AllowanceHolder.");
  }

  let decoded: ReturnType<typeof decodeFunctionData<typeof allowanceHolderAbi>>;
  try {
    decoded = decodeFunctionData({
      abi: allowanceHolderAbi,
      data: transaction.data,
    });
  } catch {
    invalidQuote("AllowanceHolder calldata could not be decoded.");
  }

  if (decoded.functionName !== "exec") {
    invalidQuote("AllowanceHolder calldata calls an unexpected function.");
  }

  const [operator, sellToken, sellAmount, target, settlerData] = decoded.args;
  if (!sameAddress(operator, target)) {
    invalidQuote("AllowanceHolder operator and target must be the same Settler.");
  }
  if (!sameAddress(sellToken, request.sellToken)) {
    invalidQuote("AllowanceHolder calldata contains the wrong sell token.");
  }
  if (sellAmount !== BigInt(request.sellAmount)) {
    invalidQuote("AllowanceHolder calldata contains the wrong sell amount.");
  }
  assertGenuineSettler(operator, genuineSettlers, "AllowanceHolder operator");
  assertGenuineSettler(target, genuineSettlers, "AllowanceHolder target");
  assertSettlerCalldata(settlerData, response, request);
}

function assertAllowancePolicy(input: QuotePolicyInput): void {
  const { response, token } = input;
  const allowanceTarget = response.allowanceTarget ?? null;
  const issue = response.issues?.allowance ?? null;

  if (token.kind === "native") {
    if (issue !== null) {
      invalidQuote("Native HYPE quote unexpectedly requests an ERC20 allowance.");
    }
    if (
      allowanceTarget !== null &&
      !sameAddress(allowanceTarget, ZERO_EX_ALLOWANCE_HOLDER)
    ) {
      invalidQuote("Native HYPE quote returned an unknown allowance target.");
    }
    return;
  }

  if (
    allowanceTarget === null ||
    !sameAddress(allowanceTarget, ZERO_EX_ALLOWANCE_HOLDER)
  ) {
    invalidQuote("0x returned an unrecognized AllowanceHolder address.");
  }
  if (issue && !sameAddress(issue.spender, ZERO_EX_ALLOWANCE_HOLDER)) {
    invalidQuote("0x returned an unrecognized approval spender.");
  }
  if (issue && !sameAddress(issue.spender, allowanceTarget)) {
    invalidQuote("0x allowance spender and allowance target disagree.");
  }
}

function decodeAllowanceHolderSettlers(data: `0x${string}`): [Address, Address] {
  let decoded: ReturnType<typeof decodeFunctionData<typeof allowanceHolderAbi>>;
  try {
    decoded = decodeFunctionData({ abi: allowanceHolderAbi, data });
  } catch {
    invalidQuote("AllowanceHolder calldata could not be decoded.");
  }
  if (decoded.functionName !== "exec") {
    invalidQuote("AllowanceHolder calldata calls an unexpected function.");
  }
  const [operator, , , target] = decoded.args;
  return [normalizeAddress(operator), normalizeAddress(target)];
}

export function upstreamSettlerCandidates(
  response: UpstreamSwapResponse,
  token: SupportedSellToken,
): ReadonlySet<Address> {
  const transaction = required(response.transaction, "transaction");
  if (token.kind === "native") {
    return new Set<Address>([normalizeAddress(transaction.to)]);
  }
  return new Set<Address>(decodeAllowanceHolderSettlers(transaction.data));
}

export function envelopeSettlerCandidates(
  envelope: ZeroExQuoteEnvelope,
  token: SupportedSellToken,
): ReadonlySet<Address> {
  const transaction = envelope.quote.transaction;
  if (!transaction) {
    invalidQuote("Firm swap transaction is missing.");
  }
  if (token.kind === "native") {
    return new Set<Address>([normalizeAddress(transaction.to)]);
  }
  return new Set<Address>(decodeAllowanceHolderSettlers(transaction.data));
}

export function normalizeAndValidateQuote(
  input: QuotePolicyInput,
): ZeroExQuoteEnvelope {
  const { response, request, kind, now, quoteTtlSeconds } = input;

  if (!response.liquidityAvailable) {
    throw new OnboardingError(
      "INSUFFICIENT_LIQUIDITY",
      "No supported 0x route is available. Lower the amount or choose another token.",
      { status: 422 },
    );
  }
  if (response.mode !== "exact-in") {
    invalidQuote("0x did not return an exact-in route.");
  }

  const buyAmount = required(response.buyAmount, "buy amount");
  const minBuyAmount = required(response.minBuyAmount, "minimum buy amount");
  const sellAmount = required(response.sellAmount, "sell amount");
  const buyToken = required(response.buyToken, "buy token");
  const sellToken = required(response.sellToken, "sell token");
  const route = required(response.route, "route");
  const fees = required(response.fees, "fees");
  const issues = required(response.issues, "issues");

  if (!sameAddress(buyToken, request.buyToken)) {
    invalidQuote("0x returned the wrong canonical USDC buy token.");
  }
  if (!sameAddress(sellToken, request.sellToken)) {
    invalidQuote("0x returned the wrong sell token.");
  }
  if (sellAmount !== request.sellAmount) {
    invalidQuote("0x returned the wrong sell amount.");
  }
  if (BigInt(minBuyAmount) > BigInt(buyAmount)) {
    invalidQuote("Minimum buy amount exceeds the quoted buy amount.");
  }
  // 0x represents native inputs as their wrapped token in route metadata, even
  // though the top-level sellToken remains the native sentinel. The request,
  // response, transaction value, and Settler target are validated separately.
  const routeHasBuyToken = route.tokens.some((routeToken) =>
    sameAddress(routeToken.address, buyToken),
  );
  const routeHasSellToken = route.tokens.some((routeToken) =>
    sameAddress(routeToken.address, sellToken),
  );
  if (!routeHasBuyToken || (input.token.kind === "erc20" && !routeHasSellToken)) {
    invalidQuote("0x route token metadata does not contain the required endpoints.");
  }

  assertAllowancePolicy(input);
  assertTaxFree(response, input.token);

  const balanceIssue = issues.balance ?? null;
  if (balanceIssue) {
    if (!sameAddress(balanceIssue.token, sellToken)) {
      invalidQuote("0x balance issue references the wrong sell token.");
    }
    if (
      balanceIssue.expected !== null &&
      balanceIssue.expected !== request.sellAmount
    ) {
      invalidQuote("0x balance issue references the wrong sell amount.");
    }
  }

  if (kind === "quote") {
    if (balanceIssue) {
      throw new OnboardingError(
        "INSUFFICIENT_BALANCE",
        "The wallet no longer has enough sell token for this quote.",
        { status: 422 },
      );
    }
    if (issues.simulationIncomplete) {
      throw new OnboardingError(
        "SIMULATION_INCOMPLETE",
        "0x could not fully simulate this swap. Refresh after checking the wallet balance.",
        { status: 422 },
      );
    }
    if ((issues.invalidSourcesPassed ?? []).length > 0) {
      invalidQuote("0x reported invalid liquidity sources.");
    }
    assertTransactionPolicy(input);
  }

  const transaction = response.transaction ?? null;
  const estimatedGas =
    kind === "quote"
      ? required(transaction?.gas, "transaction gas")
      : required(response.gas, "estimated gas");
  const gasPrice =
    kind === "quote"
      ? required(transaction?.gasPrice, "transaction gas price")
      : required(response.gasPrice, "estimated gas price");
  if (BigInt(estimatedGas) > 2_000_000n) {
    invalidQuote("Estimated gas exceeds the supported HyperEVM small-block limit.");
  }
  if (BigInt(gasPrice) > 1_000_000_000_000_000n) {
    invalidQuote("Estimated gas price exceeds the application safety bound.");
  }

  const singularIntegratorFee = normalizeFee(fees.integratorFee);
  const integratorFees = (fees.integratorFees ?? [])
    .map(normalizeFee)
    .filter((fee): fee is NormalizedFee => fee !== null);
  if (integratorFees.length === 0 && singularIntegratorFee) {
    integratorFees.push(singularIntegratorFee);
  }

  const issuedAt = now.toISOString();
  const expiresAt = new Date(
    now.getTime() + quoteTtlSeconds * 1_000,
  ).toISOString();

  return {
    kind,
    issuedAt,
    expiresAt,
    expiryBasis: "local-staleness-window",
    request,
    quote: {
      allowanceTarget: response.allowanceTarget ?? null,
      blockNumber: response.blockNumber ?? null,
      buyAmount,
      minBuyAmount,
      sellAmount,
      buyToken,
      sellToken,
      fees: {
        integrator: integratorFees,
        zeroEx: normalizeFee(fees.zeroExFee),
        gas: normalizeFee(fees.gasFee),
      },
      issues: {
        allowance: issues.allowance ?? null,
        balance: balanceIssue,
        simulationIncomplete: issues.simulationIncomplete ?? false,
        invalidSourcesPassed: issues.invalidSourcesPassed ?? [],
      },
      route,
      tokenMetadata: {
        buyToken: {
          buyTaxBps: response.tokenMetadata?.buyToken.buyTaxBps ?? null,
          sellTaxBps: response.tokenMetadata?.buyToken.sellTaxBps ?? null,
          transferTaxBps:
            response.tokenMetadata?.buyToken.transferTaxBps ?? null,
        },
        sellToken: {
          buyTaxBps: response.tokenMetadata?.sellToken.buyTaxBps ?? null,
          sellTaxBps: response.tokenMetadata?.sellToken.sellTaxBps ?? null,
          transferTaxBps:
            response.tokenMetadata?.sellToken.transferTaxBps ?? null,
        },
      },
      totalNetworkFee: response.totalNetworkFee ?? null,
      estimatedGas,
      gasPrice,
      transaction:
        transaction === null
          ? null
          : {
              to: transaction.to,
              data: transaction.data,
              gas: required(transaction.gas, "transaction gas"),
              gasPrice: required(transaction.gasPrice, "transaction gas price"),
              value: required(transaction.value, "transaction value"),
            },
      zid: response.zid ?? null,
    },
    priceImpact: {
      status: "unavailable",
      reason: "0x Swap API v2 does not provide a price-impact estimate",
    },
  };
}

export function assertFreshEnvelope(
  envelope: ZeroExQuoteEnvelope,
  nowMs: number = Date.now(),
): void {
  const issuedAt = Date.parse(envelope.issuedAt);
  const expiresAt = Date.parse(envelope.expiresAt);
  const lifetime = expiresAt - issuedAt;
  if (
    !Number.isFinite(issuedAt) ||
    !Number.isFinite(expiresAt) ||
    issuedAt > nowMs + 1_000 ||
    lifetime < 10_000 ||
    lifetime > 30_000
  ) {
    throw new OnboardingError(
      "INVALID_QUOTE",
      "The quote validity window is malformed. Request a fresh quote.",
      { status: 409 },
    );
  }
  if (nowMs >= expiresAt) {
    throw new OnboardingError(
      "QUOTE_EXPIRED",
      "This quote is stale. Refresh it before approving or swapping.",
      { status: 409 },
    );
  }
}

export function assertEnvelopeMatchesWallet(
  envelope: ZeroExQuoteEnvelope,
  expected: {
    chainId: number;
    account: Address;
    sellToken: Address;
    sellAmount: string;
    buyToken: Address;
  },
): void {
  if (expected.chainId !== HYPEREVM_CHAIN_ID) {
    throw new OnboardingError(
      "WRONG_NETWORK",
      "Switch the wallet to HyperEVM (chain 999).",
      { status: 409 },
    );
  }
  if (
    !sameAddress(envelope.request.taker, expected.account) ||
    !sameAddress(envelope.request.recipient, expected.account)
  ) {
    throw new OnboardingError(
      "ACCOUNT_CHANGED",
      "The connected account changed. Request a fresh quote.",
      { status: 409 },
    );
  }
  if (
    !sameAddress(envelope.request.sellToken, expected.sellToken) ||
    envelope.request.sellAmount !== expected.sellAmount ||
    !sameAddress(envelope.request.buyToken, expected.buyToken)
  ) {
    throw new OnboardingError(
      "INVALID_QUOTE",
      "The token or amount changed. Request a fresh quote.",
      { status: 409 },
    );
  }
}

export function assertExecutableEnvelopePolicy(
  envelope: ZeroExQuoteEnvelope,
  token: SupportedSellToken,
  genuineSettlers: ReadonlySet<Address>,
  options: { allowAllowanceIssue: boolean },
): void {
  if (envelope.kind !== "quote") {
    throw new OnboardingError(
      "INVALID_QUOTE",
      "A fresh firm quote is required before this action.",
      { status: 409 },
    );
  }
  const { request, quote } = envelope;
  if (quote.transaction === null) {
    throw new OnboardingError(
      "INVALID_QUOTE",
      "A fresh firm quote is required before this action.",
      { status: 409 },
    );
  }
  const transaction = quote.transaction;
  if (
    !sameAddress(request.buyToken, quote.buyToken) ||
    !sameAddress(request.sellToken, quote.sellToken) ||
    request.sellAmount !== quote.sellAmount ||
    BigInt(quote.minBuyAmount) > BigInt(quote.buyAmount)
  ) {
    invalidQuote("Firm quote fields no longer match the server request envelope.");
  }
  const routeHasBuyToken = quote.route.tokens.some((entry) =>
    sameAddress(entry.address, quote.buyToken),
  );
  const routeHasSellToken = quote.route.tokens.some((entry) =>
    sameAddress(entry.address, quote.sellToken),
  );
  if (!routeHasBuyToken || (token.kind === "erc20" && !routeHasSellToken)) {
    invalidQuote("Firm quote route metadata no longer contains the required endpoints.");
  }
  if (
    quote.issues.balance !== null ||
    quote.issues.simulationIncomplete ||
    quote.issues.invalidSourcesPassed.length > 0
  ) {
    invalidQuote("Firm quote contains unresolved validation issues.");
  }
  if (!options.allowAllowanceIssue && quote.issues.allowance !== null) {
    throw new OnboardingError(
      "ALLOWANCE_CHANGED",
      "0x still reports insufficient allowance. Refresh after the approval confirms.",
      { status: 409 },
    );
  }
  if (BigInt(transaction.gas) > 2_000_000n) {
    invalidQuote("Firm quote gas limit exceeds the application safety bound.");
  }
  if (BigInt(transaction.gasPrice) > 1_000_000_000_000_000n) {
    invalidQuote("Firm quote gas price exceeds the application safety bound.");
  }

  const normalizedSettlers = new Set(
    [...genuineSettlers].map((address) => normalizeAddress(address)),
  );
  const clientInput: QuotePolicyInput = {
    kind: "quote",
    response: {
      liquidityAvailable: true,
      allowanceTarget: quote.allowanceTarget,
      minBuyAmount: quote.minBuyAmount,
      issues: quote.issues,
      transaction,
      tokenMetadata: quote.tokenMetadata,
    },
    request,
    token,
    quoteTtlSeconds: 30,
    now: new Date(envelope.issuedAt),
    genuineSettlers: normalizedSettlers,
  };
  assertAllowancePolicy(clientInput);
  assertTaxFree(clientInput.response, token);
  assertTransactionPolicy(clientInput);
}
