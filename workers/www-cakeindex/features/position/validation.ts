import { FlowError } from "./errors";
import type {
  Address,
  BlockReference,
  DeploymentConfig,
  DeploymentVerification,
  ExpectedEffect,
  HistoryPage,
  HistoryQuery,
  Hash,
  HistoryItem,
  PositionSnapshot,
  PreparedCall,
  RiskAcknowledgement,
  SettlementRequest,
  TokenMetadata,
  VaultIntent,
  VaultQuote,
  WalletSession,
} from "./model";

const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;
const HASH_PATTERN = /^0x[0-9a-fA-F]{64}$/;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const UINT256_MAX = (1n << 256n) - 1n;

export function isAddress(value: string): value is Address {
  return ADDRESS_PATTERN.test(value) && value.toLowerCase() !== ZERO_ADDRESS;
}

export function isHash(value: string): value is `0x${string}` {
  return HASH_PATTERN.test(value);
}

export function sameAddress(a: Address, b: Address): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

export function validateDeploymentConfig(config: DeploymentConfig): void {
  if (!config.id.trim()) invalidContract("The deployment identifier is missing.");
  if (!Number.isSafeInteger(config.chainId) || config.chainId <= 0) {
    invalidContract("The configured chain ID is invalid.");
  }

  validateAddress(config.vaultAddress, "vault");
  validateAddress(config.asset.address, "asset token");
  validateAddress(config.share.address, "share token");
  validateAddress(config.reward.address, "reward token");
  validateAddress(config.rewardsAddress, "rewards contract");
  for (const target of config.vaultCallTargets) validateAddress(target, "vault target");
  if (config.vaultCallTargets.length === 0) {
    invalidContract("At least one protected vault call target is required.");
  }

  validateToken(config.asset, "asset");
  validateToken(config.share, "share");
  validateToken(config.reward, "reward");
  if (
    !Number.isSafeInteger(config.nativeTokenDecimals) ||
    config.nativeTokenDecimals < 0 ||
    config.nativeTokenDecimals > 255
  ) {
    invalidContract("The configured native token decimals are invalid.");
  }

  if (
    !Number.isSafeInteger(config.finalityConfirmations) ||
    config.finalityConfirmations < 1
  ) {
    invalidContract("Finality confirmations must be at least one.");
  }
  if (
    !Number.isSafeInteger(config.minimumDeadlineSeconds) ||
    !Number.isSafeInteger(config.maximumDeadlineSeconds) ||
    config.minimumDeadlineSeconds < 1 ||
    config.maximumDeadlineSeconds < config.minimumDeadlineSeconds
  ) {
    invalidContract("The configured deadline range is invalid.");
  }

  let explorer: URL;
  try {
    explorer = new URL(config.explorerBaseUrl);
  } catch {
    invalidContract("The explorer URL is invalid.");
  }
  if (!explorer! || !["https:", "http:"].includes(explorer.protocol)) {
    invalidContract("The explorer URL must use HTTP or HTTPS.");
  }
}

export function validateConnectedSession(
  session: WalletSession,
  config: DeploymentConfig,
  expectedAccount?: Address,
): asserts session is Extract<WalletSession, { status: "connected" }> {
  if (session.status !== "connected") {
    throw new FlowError(
      "wallet-disconnected",
      "validation",
      "Connect your wallet before continuing.",
      ["reconnect-wallet"],
      true,
    );
  }
  if (session.chainId !== config.chainId) {
    throw new FlowError(
      "wrong-chain",
      "validation",
      `Switch your wallet to ${config.chainName} before continuing.`,
      ["switch-chain"],
      true,
    );
  }
  if (expectedAccount && !sameAddress(session.account, expectedAccount)) {
    throw new FlowError(
      "account-changed",
      "validation",
      "The connected account changed. Review the transaction again.",
      ["reconnect-wallet", "refresh-quote"],
      true,
    );
  }
}

export function validateVerifiedDeployment(
  config: DeploymentConfig,
  verification: DeploymentVerification,
): void {
  validateBlockReference(verification.observedAt, "deployment verification");
  if (!sameAddress(verification.vaultAsset, config.asset.address)) {
    invalidContract("The vault asset does not match the configured asset token.");
  }
  if (!sameAddress(verification.vaultShare, config.share.address)) {
    invalidContract("The vault share token does not match the configured CAKE token.");
  }
  if (
    verification.assetDecimals !== config.asset.decimals ||
    verification.shareDecimals !== config.share.decimals ||
    verification.rewardDecimals !== config.reward.decimals
  ) {
    throw new FlowError(
      "invalid-decimals",
      "validation",
      "On-chain token decimals do not match this deployment configuration.",
      ["contact-support"],
      false,
    );
  }
}

export function validatePosition(
  config: DeploymentConfig,
  account: Address,
  position: PositionSnapshot,
): void {
  if (position.deploymentId !== config.id || !sameAddress(position.account, account)) {
    throw new FlowError(
      "account-changed",
      "validation",
      "The displayed position is for a different account or deployment. Refresh it.",
      ["refresh-quote", "reconnect-wallet"],
      true,
    );
  }
  const monetaryValues = [
    position.cakeBalance,
    position.cakeAssetValue,
    position.totalCakeSupply,
    position.walletAssetBalance,
    position.nativeGasBalance,
    position.claimableReward,
  ];
  if (monetaryValues.some((value) => value < 0n)) {
    throw new FlowError(
      "invalid-amount",
      "validation",
      "The position response contains an invalid negative amount.",
      ["retry-rpc", "contact-support"],
      true,
    );
  }
  if (monetaryValues.some((value) => value > UINT256_MAX)) {
    throw new FlowError(
      "invalid-amount",
      "validation",
      "The position response contains an amount larger than uint256.",
      ["retry-rpc", "contact-support"],
      false,
    );
  }
  if (position.cakeBalance > position.totalCakeSupply) {
    throw new FlowError(
      "invalid-amount",
      "validation",
      "The CAKE balance is larger than the reported total supply.",
      ["retry-rpc", "contact-support"],
      false,
    );
  }
  validateBlockReference(position.observedAt, "position");
  validateBlockReference(position.rewardCheckpoint.observedAt, "reward checkpoint");
  if (!position.rewardCheckpoint.id.trim() || !position.rewardCheckpoint.label.trim()) {
    throw new FlowError(
      "invalid-contract",
      "validation",
      "The reward checkpoint identity is missing.",
      ["retry-rpc", "contact-support"],
      false,
    );
  }
}

export function validateSettlementRequests(
  requests: readonly SettlementRequest[],
  config: DeploymentConfig,
  account: Address,
): void {
  const identities = new Set<string>();
  for (const request of requests) {
    if (
      request.key.chainId !== config.chainId ||
      !isAddress(request.key.vault) ||
      !sameAddress(request.key.vault, config.vaultAddress) ||
      !isAddress(request.key.controller) ||
      !sameAddress(request.key.controller, account) ||
      !isHash(request.sourceTransactionHash) ||
      !["deposit", "redeem"].includes(request.direction) ||
      !["pending", "claimable", "mixed"].includes(request.status)
    ) {
      invalidContract("A settlement request has invalid scope or identity.");
    }
    assertUint256(request.key.requestId, "settlement request ID");
    validateBlockReference(request.observedAt, "settlement request");
    const pending =
      request.direction === "deposit" ? request.pendingAssets : request.pendingShares;
    const claimable =
      request.direction === "deposit"
        ? request.claimableAssets
        : request.claimableShares;
    assertUint256(pending, "pending settlement amount");
    assertUint256(claimable, "claimable settlement amount");
    if (
      (request.status === "pending" && (pending <= 0n || claimable !== 0n)) ||
      (request.status === "claimable" && (claimable <= 0n || pending !== 0n)) ||
      (request.status === "mixed" && (pending <= 0n || claimable <= 0n))
    ) {
      invalidContract("A settlement request status does not match its balances.");
    }
    const identity = `${request.key.chainId}:${request.key.vault.toLowerCase()}:${request.key.controller.toLowerCase()}:${request.key.requestId}:${request.direction}`;
    if (identities.has(identity)) {
      invalidContract("Duplicate settlement request identity returned by the indexer.");
    }
    identities.add(identity);
  }
}

export function validateReview(
  input: {
    config: DeploymentConfig;
    session: WalletSession;
    position: PositionSnapshot;
    intent: VaultIntent;
    quote: VaultQuote;
    acknowledgement: RiskAcknowledgement;
  },
  options: { acknowledgementAlreadyValidated?: boolean } = {},
): void {
  const { config, session, position, intent, quote, acknowledgement } = input;
  validateConnectedSession(session, config, intent.account);
  validatePosition(config, intent.account, position);
  validateVaultQuote(quote);

  if (intent.amount <= 0n) invalidAmount("Amount must be greater than zero.");
  if (
    !sameAddress(intent.account, intent.receiver) ||
    !sameAddress(intent.account, intent.owner) ||
    !sameAddress(intent.account, intent.controller)
  ) {
    throw new FlowError(
      "account-changed",
      "validation",
      "Receiver, owner, and controller must match the connected account.",
      ["refresh-quote"],
      false,
    );
  }
  if (
    quote.deploymentId !== config.id ||
    !sameAddress(quote.account, intent.account) ||
    quote.action !== intent.action
  ) {
    staleQuote("The quote does not match this account, deployment, or action.");
  }
  if (acknowledgement.quoteFingerprint !== quote.fingerprint) {
    staleQuote("Review and accept the latest quote before continuing.");
  }
  if (!acknowledgement.termsVersion.trim()) {
    staleQuote("The risk acknowledgement version is missing.");
  }
  assertUint256(acknowledgement.acceptedAt, "risk acknowledgement time");
  if (
    (!options.acknowledgementAlreadyValidated &&
      acknowledgement.acceptedAt < quote.observedAt.timestamp) ||
    acknowledgement.acceptedAt > quote.expiresAt
  ) {
    staleQuote("The risk acknowledgement does not belong to the active quote window.");
  }

  if (quote.protection.kind !== "enforced") {
    throw new FlowError(
      "unsupported-flow",
      "validation",
      quote.protection.reason ||
        "This contract does not enforce the displayed slippage and deadline.",
      ["contact-support"],
      false,
    );
  }
  const protection = quote.protection;
  if (!config.vaultCallTargets.some((target) => sameAddress(target, protection.target))) {
    invalidContract("The quote targets an unrecognized vault or router address.");
  }

  const chainTimestamp = quote.observedAt.timestamp;
  if (quote.expiresAt <= chainTimestamp || protection.deadline <= chainTimestamp) {
    throw new FlowError(
      "deadline-expired",
      "validation",
      "This quote has expired. Refresh it before signing.",
      ["refresh-quote"],
      true,
    );
  }

  const deadlineWindow = protection.deadline - chainTimestamp;
  if (
    deadlineWindow < BigInt(config.minimumDeadlineSeconds) ||
    deadlineWindow > BigInt(config.maximumDeadlineSeconds)
  ) {
    throw new FlowError(
      "deadline-expired",
      "validation",
      "The transaction deadline is outside the configured safe range.",
      ["refresh-quote"],
      true,
    );
  }

  validateQuoteAmounts(intent, quote, position);
  if (position.nativeGasBalance < quote.gas.maxCost) {
    throw new FlowError(
      "insufficient-hype",
      "validation",
      `Add ${config.nativeTokenSymbol} to cover the maximum network fee.`,
      ["fund-hype", "refresh-quote"],
      true,
    );
  }

  if (quote.allowance) {
    if (
      !sameAddress(quote.allowance.owner, intent.account) ||
      !sameAddress(quote.allowance.token.address, config.asset.address) ||
      !config.vaultCallTargets.some((target) =>
        sameAddress(target, quote.allowance!.spender),
      )
    ) {
      invalidContract("The approval requirement contains an unrecognized token or spender.");
    }
  }
}

export function validatePreparedCall(input: {
  call: PreparedCall;
  simulatedAt: BlockReference;
  config: DeploymentConfig;
  session: Extract<WalletSession, { status: "connected" }>;
  allowedTargets: readonly Address[];
  expectedAction: PreparedCall["action"] | readonly PreparedCall["action"][];
  expectedQuoteFingerprint?: `0x${string}`;
  nativeGasBalance: bigint;
}): void {
  const {
    call,
    simulatedAt,
    config,
    session,
    allowedTargets,
    expectedAction,
    expectedQuoteFingerprint,
    nativeGasBalance,
  } = input;
  const actions = Array.isArray(expectedAction) ? expectedAction : [expectedAction];

  validateGasQuote(call.gas, "simulated transaction");
  validateExpectedEffect(call.expectedEffect);
  validateBlockReference(simulatedAt, "simulation");
  if (call.gas.observedAt.number > simulatedAt.number) {
    invalidContract("The gas estimate is newer than the simulation proof.");
  }
  if (!isHash(call.callFingerprint)) {
    invalidContract("The simulated call fingerprint is invalid.");
  }
  if (call.quoteFingerprint !== undefined && !isHash(call.quoteFingerprint)) {
    invalidContract("The simulated quote fingerprint is invalid.");
  }

  if (call.chainId !== config.chainId || call.chainId !== session.chainId) {
    throw new FlowError(
      "wrong-chain",
      "simulation",
      "The simulated transaction is for the wrong chain.",
      ["switch-chain", "refresh-quote"],
      false,
    );
  }
  if (!sameAddress(call.from, session.account)) {
    throw new FlowError(
      "account-changed",
      "simulation",
      "The simulated sender no longer matches the connected account.",
      ["reconnect-wallet", "refresh-quote"],
      false,
    );
  }
  if (!allowedTargets.some((target) => sameAddress(target, call.to))) {
    invalidContract("The simulated transaction targets an unrecognized contract.");
  }
  if (!actions.includes(call.action)) {
    throw new FlowError(
      "simulation-reverted",
      "simulation",
      "The simulated contract action does not match your review.",
      ["refresh-quote", "contact-support"],
      false,
    );
  }
  if (
    call.data === "0x" ||
    !/^0x(?:[0-9a-fA-F]{2})+$/.test(call.data)
  ) {
    throw new FlowError(
      "simulation-reverted",
      "simulation",
      "The simulated transaction calldata is empty or invalid.",
      ["refresh-quote", "contact-support"],
      false,
    );
  }
  if (call.value !== 0n) {
    throw new FlowError(
      "simulation-reverted",
      "simulation",
      "This token operation unexpectedly requests native value.",
      ["contact-support"],
      false,
    );
  }
  if (
    expectedQuoteFingerprint &&
    call.quoteFingerprint !== expectedQuoteFingerprint
  ) {
    staleQuote("The simulated calldata was prepared from a different quote.");
  }
  if (nativeGasBalance < call.gas.maxCost) {
    throw new FlowError(
      "insufficient-hype",
      "simulation",
      `Add ${config.nativeTokenSymbol} before signing this transaction.`,
      ["fund-hype", "retry-simulation"],
      true,
    );
  }
}

export function validateContractCode(code: `0x${string}`, label: string): void {
  if (!/^0x[0-9a-fA-F]*$/.test(code) || /^0x0*$/.test(code)) {
    invalidContract(`No contract code was found at the configured ${label} address.`);
  }
}

export function transactionExplorerUrl(
  config: DeploymentConfig,
  transactionHash: `0x${string}`,
): string {
  if (!isHash(transactionHash)) return "";
  const base = config.explorerBaseUrl.replace(/\/+$/, "");
  return `${base}/tx/${transactionHash}`;
}

export function validateHistoryPage(
  page: HistoryPage,
  query: HistoryQuery,
  config: DeploymentConfig,
  expectedAnchorHash?: Hash,
): void {
  if (
    page.deploymentId !== query.deploymentId ||
    page.deploymentId !== config.id ||
    page.chainId !== config.chainId ||
    !isAddress(page.account) ||
    !sameAddress(page.account, query.account)
  ) {
    invalidContract("The history page belongs to a different account or deployment.");
  }
  validateBlockReference(page.anchor, "history anchor");
  validateBlockReference(page.indexedThrough, "history index watermark");
  if (
    expectedAnchorHash &&
    page.anchor.hash.toLowerCase() !== expectedAnchorHash.toLowerCase()
  ) {
    throw new FlowError(
      "rpc-unavailable",
      "validation",
      "Indexed history changed while loading older pages. Refresh from the first page.",
      ["retry-rpc"],
      true,
    );
  }
  if (page.indexedThrough.number > page.anchor.number) {
    invalidContract("The history index watermark is ahead of its anchor.");
  }
  if (page.nextCursor !== null && !page.nextCursor.trim()) {
    invalidContract("The history cursor is empty.");
  }

  let previous: HistoryPage["items"][number] | undefined;
  const pageKeys = new Set<string>();
  for (const item of page.items) {
    if (
      !item.id.trim() ||
      item.chainId !== config.chainId ||
      item.deploymentId !== config.id ||
      !isAddress(item.account) ||
      !sameAddress(item.account, query.account) ||
      !isHash(item.transactionHash) ||
      !Number.isSafeInteger(item.transactionIndex) ||
      item.transactionIndex < 0 ||
      !Number.isSafeInteger(item.logIndex) ||
      item.logIndex < 0 ||
      !["pending", "confirmed", "finalized", "removed"].includes(item.finality)
    ) {
      invalidContract("An indexed history event has invalid scope or identity.");
    }
    validateBlockReference(item.block, "history event");
    if (item.block.number > page.anchor.number) {
      invalidContract("A history event is newer than the page anchor.");
    }
    validateHistoryAmounts(item);
    const eventKey = `${item.transactionHash.toLowerCase()}:${item.logIndex}`;
    if (pageKeys.has(eventKey)) invalidContract("A history page contains a duplicate event.");
    pageKeys.add(eventKey);
    if (previous && compareHistoryPosition(previous, item) < 0) {
      invalidContract("History events are not in canonical descending order.");
    }
    previous = item;
  }
}

function validateQuoteAmounts(
  intent: VaultIntent,
  quote: VaultQuote,
  position: PositionSnapshot,
): void {
  if (quote.execution === "erc7540-request") {
    if (quote.action === "deposit") {
      if (intent.amount !== quote.requestedAssets) staleQuote("The deposit amount changed.");
      if (quote.requestMaximum !== undefined && intent.amount > quote.requestMaximum) {
        capExceeded();
      }
      if (position.walletAssetBalance < intent.amount) insufficientAsset();
      return;
    }
    if (intent.amount !== quote.requestedShares) staleQuote("The redeem amount changed.");
    if (quote.requestMaximum !== undefined && intent.amount > quote.requestMaximum) {
      capExceeded();
    }
    if (position.cakeBalance < intent.amount) insufficientShares();
    return;
  }

  switch (quote.action) {
    case "deposit":
      if (intent.amount !== quote.assetsIn) staleQuote("The deposit amount changed.");
      if (intent.amount > quote.maximumAssets) capExceeded();
      if (position.walletAssetBalance < intent.amount) insufficientAsset();
      break;
    case "mint": {
      if (intent.amount !== quote.sharesOut) staleQuote("The mint amount changed.");
      if (intent.amount > quote.maximumShares) capExceeded();
      const maximumInput =
        quote.protection.kind === "enforced" &&
        quote.protection.limit.kind === "maximum-input"
          ? quote.protection.limit.amount
          : quote.expectedAssetsIn;
      if (position.walletAssetBalance < maximumInput) insufficientAsset();
      break;
    }
    case "withdraw": {
      if (intent.amount !== quote.assetsOut) staleQuote("The withdrawal amount changed.");
      if (intent.amount > quote.maximumAssets) capExceeded();
      const maximumShares =
        quote.protection.kind === "enforced" &&
        quote.protection.limit.kind === "maximum-input"
          ? quote.protection.limit.amount
          : quote.expectedSharesIn;
      if (position.cakeBalance < maximumShares) insufficientShares();
      break;
    }
    case "redeem":
      if (intent.amount !== quote.sharesIn) staleQuote("The redeem amount changed.");
      if (intent.amount > quote.maximumShares) capExceeded();
      if (position.cakeBalance < intent.amount) insufficientShares();
      break;
  }
}

function validateHistoryAmounts(item: HistoryItem): void {
  switch (item.kind) {
    case "deposit":
    case "withdrawal-claim":
      assertUint256(item.assets, "history asset amount");
      assertUint256(item.shares, "history share amount");
      return;
    case "deposit-request":
      assertUint256(item.requestId, "history request ID");
      assertUint256(item.assets, "history requested assets");
      return;
    case "withdrawal-request":
      assertUint256(item.requestId, "history request ID");
      assertUint256(item.shares, "history requested shares");
      return;
    case "reward-claim":
      assertUint256(item.reward, "history reward amount");
      return;
    case "vote":
      if (!item.proposalId.trim()) invalidContract("A vote has no proposal identity.");
      if (item.weight !== undefined) assertUint256(item.weight, "history vote weight");
      return;
    case "rebalance":
      if (!item.rebalanceId.trim()) invalidContract("A rebalance has no identity.");
      if (item.epoch !== undefined) assertUint256(item.epoch, "history epoch");
      return;
    default:
      invalidContract("An indexed history event has an unsupported kind.");
  }
}

function compareHistoryPosition(a: HistoryItem, b: HistoryItem): number {
  if (a.block.number !== b.block.number) return a.block.number > b.block.number ? 1 : -1;
  if (a.transactionIndex !== b.transactionIndex) {
    return a.transactionIndex > b.transactionIndex ? 1 : -1;
  }
  if (a.logIndex === b.logIndex) return 0;
  return a.logIndex > b.logIndex ? 1 : -1;
}

export function validateVaultQuote(quote: VaultQuote): void {
  if (!quote.id.trim() || !quote.deploymentId.trim()) {
    invalidContract("The quote identity is missing.");
  }
  validateAddress(quote.account, "quote account");
  if (!isHash(quote.fingerprint)) {
    invalidContract("The quote fingerprint is invalid.");
  }
  validateBlockReference(quote.observedAt, "quote");
  assertUint256(quote.expiresAt, "quote expiry");
  validateGasQuote(quote.gas, "quote");

  if (quote.fee.kind === "verified-none") {
    validateBlockReference(quote.fee.observedAt, "fee verification");
  } else if (quote.fee.kind === "included-unitemized") {
    if (!quote.fee.explanation.trim()) invalidContract("The fee explanation is empty.");
  } else {
    if (quote.fee.lines.length === 0) {
      invalidContract("The itemized fee disclosure has no lines.");
    }
    for (const line of quote.fee.lines) {
      if (!line.label.trim()) invalidContract("A fee line has no label.");
      if (line.amount !== undefined) assertUint256(line.amount, "fee amount");
      if (
        line.rateBps !== undefined &&
        (!Number.isSafeInteger(line.rateBps) || line.rateBps < 0 || line.rateBps > 10_000)
      ) {
        invalidAmount("A fee rate is outside the valid basis-point range.");
      }
      if (line.token) validateToken(line.token, "fee token");
    }
  }

  if (quote.protection.kind === "enforced") {
    validateAddress(quote.protection.target, "protected entry point");
    if (
      !Number.isSafeInteger(quote.protection.slippageBps) ||
      quote.protection.slippageBps < 0 ||
      quote.protection.slippageBps >= 10_000
    ) {
      invalidAmount("The quote slippage bound is invalid.");
    }
    assertUint256(quote.protection.deadline, "transaction deadline");
    assertUint256(quote.protection.limit.amount, "transaction protection limit");
    if (quote.protection.limit.amount <= 0n) {
      invalidAmount("The on-chain slippage limit must be positive.");
    }
  } else if (!quote.protection.reason.trim()) {
    invalidContract("The unsupported protection reason is missing.");
  }

  if (quote.allowance) {
    validateAddress(quote.allowance.owner, "allowance owner");
    validateAddress(quote.allowance.spender, "allowance spender");
    assertUint256(quote.allowance.current, "current allowance");
    assertUint256(quote.allowance.required, "required allowance");
    if (quote.allowance.required <= 0n) invalidAmount("Required allowance must be positive.");
    validateBlockReference(quote.allowance.observedAt, "allowance");
    validateToken(quote.allowance.token, "allowance token");
  }

  const amounts: bigint[] = [];
  if (quote.execution === "erc7540-request") {
    if (quote.action === "deposit") {
      amounts.push(quote.requestedAssets);
      if (quote.indicativeShares !== undefined) amounts.push(quote.indicativeShares);
    } else {
      amounts.push(quote.requestedShares);
      if (quote.indicativeAssets !== undefined) amounts.push(quote.indicativeAssets);
    }
    if (quote.requestMaximum !== undefined) amounts.push(quote.requestMaximum);
  } else {
    switch (quote.action) {
      case "deposit":
        amounts.push(quote.assetsIn, quote.expectedSharesOut, quote.maximumAssets);
        break;
      case "mint":
        amounts.push(quote.sharesOut, quote.expectedAssetsIn, quote.maximumShares);
        break;
      case "withdraw":
        amounts.push(quote.assetsOut, quote.expectedSharesIn, quote.maximumAssets);
        break;
      case "redeem":
        amounts.push(quote.sharesIn, quote.expectedAssetsOut, quote.maximumShares);
        break;
    }
  }
  for (const amount of amounts) assertUint256(amount, "quote amount");
}

function validateExpectedEffect(effect: ExpectedEffect): void {
  if (effect.kind === "allowance-at-least" || effect.kind === "allowance-equals") {
    validateAddress(effect.token, "effect token");
    validateAddress(effect.owner, "effect owner");
    validateAddress(effect.spender, "effect spender");
    assertUint256(
      effect.kind === "allowance-at-least" ? effect.required : effect.amount,
      "effect allowance",
    );
    return;
  }
  validateAddress(effect.account, "effect account");
  if (effect.kind === "position-updated") {
    validateAddress(effect.eventSender, "effect event sender");
    validateAddress(effect.receiver, "effect receiver");
    if (effect.action === "withdraw" || effect.action === "redeem") {
      validateAddress(effect.owner, "effect owner");
    }
    const values =
      effect.action === "deposit"
        ? [effect.assetsIn, effect.minimumSharesOut]
        : effect.action === "mint"
          ? [effect.sharesOut, effect.maximumAssetsIn]
          : effect.action === "withdraw"
            ? [effect.assetsOut, effect.maximumSharesIn]
            : [effect.sharesIn, effect.minimumAssetsOut];
    for (const value of values) assertUint256(value, "position effect amount");
    return;
  }
  if (effect.kind === "request-recorded") {
    validateAddress(effect.eventSender, "effect event sender");
    validateAddress(effect.controller, "effect controller");
    validateAddress(effect.owner, "effect owner");
    assertUint256(effect.deadline, "request effect deadline");
    assertUint256(effect.limit.amount, "request effect limit");
    assertUint256(
      effect.direction === "deposit"
        ? effect.requestedAssets
        : effect.requestedShares,
      "request effect amount",
    );
    return;
  }
  if (effect.kind === "request-claimed") {
    validateAddress(effect.eventSender, "effect event sender");
    validateAddress(effect.controller, "effect controller");
    validateAddress(effect.receiver, "effect receiver");
    assertUint256(effect.assets, "settlement effect assets");
    assertUint256(effect.shares, "settlement effect shares");
    return;
  }
  validateAddress(effect.receiver, "reward effect receiver");
  validateAddress(effect.rewardToken, "reward effect token");
  if (!effect.previousCheckpointId.trim()) {
    invalidContract("The reward effect checkpoint is missing.");
  }
  assertUint256(effect.claimableAmount, "reward effect amount");
}

function validateGasQuote(gas: import("./model").GasQuote, label: string): void {
  assertUint256(gas.gasUnits, `${label} gas units`);
  assertUint256(gas.maxFeePerGas, `${label} maximum fee per gas`);
  assertUint256(gas.maxCost, `${label} maximum gas cost`);
  validateBlockReference(gas.observedAt, `${label} gas quote`);
  if (gas.gasUnits <= 0n || gas.maxFeePerGas <= 0n) {
    invalidAmount(`The ${label} gas estimate must be positive.`);
  }
  const calculated = gas.gasUnits * gas.maxFeePerGas;
  if (calculated > UINT256_MAX || gas.maxCost !== calculated) {
    invalidAmount(`The ${label} maximum gas cost is inconsistent.`);
  }
}

function validateBlockReference(
  reference: import("./model").BlockReference,
  label: string,
): void {
  assertUint256(reference.number, `${label} block number`);
  assertUint256(reference.timestamp, `${label} timestamp`);
  if (!isHash(reference.hash)) invalidContract(`The ${label} block hash is invalid.`);
}

function assertUint256(value: bigint, label: string): void {
  if (value < 0n || value > UINT256_MAX) {
    invalidAmount(`The ${label} is outside the uint256 range.`);
  }
}

function validateAddress(address: Address, label: string): void {
  if (!isAddress(address)) invalidContract(`The configured ${label} address is invalid.`);
}

function validateToken(token: TokenMetadata, label: string): void {
  validateAddress(token.address, `${label} token`);
  if (!token.symbol.trim() || token.symbol.length > 16) {
    invalidContract(`The configured ${label} symbol is invalid.`);
  }
  if (!Number.isSafeInteger(token.decimals) || token.decimals < 0 || token.decimals > 255) {
    throw new FlowError(
      "invalid-decimals",
      "validation",
      `The configured ${label} decimals are invalid.`,
      ["contact-support"],
      false,
    );
  }
}

function invalidContract(message: string): never {
  throw new FlowError(
    "invalid-contract",
    "validation",
    message,
    ["contact-support"],
    false,
  );
}

function invalidAmount(message: string): never {
  throw new FlowError(
    "invalid-amount",
    "validation",
    message,
    ["edit-amount"],
    true,
  );
}

function staleQuote(message: string): never {
  throw new FlowError(
    "quote-stale",
    "validation",
    message,
    ["refresh-quote"],
    true,
  );
}

function capExceeded(): never {
  throw new FlowError(
    "cap-exceeded",
    "validation",
    "This amount now exceeds the on-chain limit. Reduce it or refresh the quote.",
    ["edit-amount", "refresh-quote"],
    true,
  );
}

function insufficientAsset(): never {
  throw new FlowError(
    "insufficient-usdc",
    "validation",
    "Your wallet does not have enough of the vault asset for this transaction.",
    ["fund-usdc", "edit-amount", "refresh-quote"],
    true,
  );
}

function insufficientShares(): never {
  throw new FlowError(
    "insufficient-shares",
    "validation",
    "Your wallet does not have enough CAKE shares for this transaction.",
    ["edit-amount", "refresh-quote"],
    true,
  );
}
