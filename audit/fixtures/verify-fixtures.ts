type IntegerRecord = Record<string, string>;

type FixtureBundle = {
  schemaVersion: number;
  accounting: Array<{
    id: string;
    operation: "deposit" | "withdraw" | "redeem";
    pre: { totalAssets: string; totalSupply: string };
    inputAssets?: string;
    inputShares?: string;
    expectedAssets?: string;
    expectedShares?: string;
    rounding: "down" | "up";
  }>;
  basketValuation: Array<{
    id: string;
    outputScale: string;
    assets: Array<{
      balanceAtomic: string;
      tokenScale: string;
      priceUsdScaled: string;
    }>;
    expectedValueUsdScaled: string;
  }>;
  stakeWeightedVoting: Array<{
    id: string;
    basisPointScale: string;
    ballots: Array<{ stake: string; allocations: IntegerRecord }>;
    expectedAllocations: IntegerRecord;
  }>;
};

function fail(message: string): never {
  throw new Error(message);
}

function integer(value: string, path: string): bigint {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) {
    fail(`${path} must be an unsigned canonical integer string`);
  }
  return BigInt(value);
}

function floorMulDiv(a: bigint, b: bigint, denominator: bigint): bigint {
  if (denominator === 0n) fail("division by zero");
  return (a * b) / denominator;
}

function ceilMulDiv(a: bigint, b: bigint, denominator: bigint): bigint {
  if (denominator === 0n) fail("division by zero");
  const product = a * b;
  return product === 0n ? 0n : (product - 1n) / denominator + 1n;
}

const path = new URL("./simulator-vectors.json", import.meta.url);
const bundle = (await Bun.file(path).json()) as FixtureBundle;

if (bundle.schemaVersion !== 1) fail("unsupported fixture schemaVersion");

for (const fixture of bundle.accounting) {
  const totalAssets = integer(fixture.pre.totalAssets, `${fixture.id}.totalAssets`);
  const totalSupply = integer(fixture.pre.totalSupply, `${fixture.id}.totalSupply`);
  if (totalAssets === 0n || totalSupply === 0n) {
    fail(`${fixture.id} must use a nonzero initialized vault`);
  }

  if (fixture.operation === "deposit") {
    const assets = integer(fixture.inputAssets ?? fail(`${fixture.id}.inputAssets missing`), `${fixture.id}.inputAssets`);
    const expected = integer(fixture.expectedShares ?? fail(`${fixture.id}.expectedShares missing`), `${fixture.id}.expectedShares`);
    const actual = floorMulDiv(assets, totalSupply, totalAssets);
    if (fixture.rounding !== "down" || actual !== expected) {
      fail(`${fixture.id}: expected ${expected}, calculated ${actual}`);
    }
  } else if (fixture.operation === "withdraw") {
    const assets = integer(fixture.inputAssets ?? fail(`${fixture.id}.inputAssets missing`), `${fixture.id}.inputAssets`);
    const expected = integer(fixture.expectedShares ?? fail(`${fixture.id}.expectedShares missing`), `${fixture.id}.expectedShares`);
    const actual = ceilMulDiv(assets, totalSupply, totalAssets);
    if (fixture.rounding !== "up" || actual !== expected) {
      fail(`${fixture.id}: expected ${expected}, calculated ${actual}`);
    }
  } else {
    const shares = integer(fixture.inputShares ?? fail(`${fixture.id}.inputShares missing`), `${fixture.id}.inputShares`);
    const expected = integer(fixture.expectedAssets ?? fail(`${fixture.id}.expectedAssets missing`), `${fixture.id}.expectedAssets`);
    const actual = floorMulDiv(shares, totalAssets, totalSupply);
    if (fixture.rounding !== "down" || actual !== expected) {
      fail(`${fixture.id}: expected ${expected}, calculated ${actual}`);
    }
  }
}

for (const fixture of bundle.basketValuation) {
  const outputScale = integer(fixture.outputScale, `${fixture.id}.outputScale`);
  if (outputScale === 0n) fail(`${fixture.id}: output scale must be nonzero`);
  let value = 0n;
  for (const [index, asset] of fixture.assets.entries()) {
    value += floorMulDiv(
      integer(asset.balanceAtomic, `${fixture.id}.assets[${index}].balanceAtomic`),
      integer(asset.priceUsdScaled, `${fixture.id}.assets[${index}].priceUsdScaled`),
      integer(asset.tokenScale, `${fixture.id}.assets[${index}].tokenScale`),
    );
  }
  const expected = integer(fixture.expectedValueUsdScaled, `${fixture.id}.expectedValueUsdScaled`);
  if (value !== expected) fail(`${fixture.id}: expected ${expected}, calculated ${value}`);
}

for (const fixture of bundle.stakeWeightedVoting) {
  const scale = integer(fixture.basisPointScale, `${fixture.id}.basisPointScale`);
  const totalStake = fixture.ballots.reduce(
    (sum, ballot, index) => sum + integer(ballot.stake, `${fixture.id}.ballots[${index}].stake`),
    0n,
  );
  if (totalStake === 0n) fail(`${fixture.id}: total stake must be nonzero`);

  for (const [index, ballot] of fixture.ballots.entries()) {
    const ballotTotal = Object.values(ballot.allocations).reduce(
      (sum, value) => sum + integer(value, `${fixture.id}.ballots[${index}].allocations`),
      0n,
    );
    if (ballotTotal !== scale) fail(`${fixture.id}: ballot ${index} does not total ${scale}`);
  }

  for (const [asset, expectedValue] of Object.entries(fixture.expectedAllocations)) {
    const weighted = fixture.ballots.reduce((sum, ballot, index) => {
      const allocation = ballot.allocations[asset];
      if (allocation === undefined) fail(`${fixture.id}: ballot ${index} is missing ${asset}`);
      return sum + integer(ballot.stake, `${fixture.id}.ballots[${index}].stake`) * integer(allocation, `${fixture.id}.${asset}`);
    }, 0n);
    const actual = weighted / totalStake;
    const expected = integer(expectedValue, `${fixture.id}.expectedAllocations.${asset}`);
    if (actual !== expected) fail(`${fixture.id}.${asset}: expected ${expected}, calculated ${actual}`);
  }
}

console.log(
  `PASS: ${bundle.accounting.length} accounting, ${bundle.basketValuation.length} valuation, and ${bundle.stakeWeightedVoting.length} voting fixtures`,
);
