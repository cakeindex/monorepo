/**
 * Basket-weight rebalance math for the governance allocation board.
 * Semantics (mirroring the reference board): dragging one slider re-weights
 * the rest around it — "keep ratio" (∞) shares absorb the change in
 * proportion to their current weight, all others absorb an even split.
 * Locked shares are pinned. The total always stays at TOTAL.
 *
 * Weights are kept at full float precision; format to 2dp at display time.
 */

export const TOTAL = 100;
const EPSILON = 1e-9;
const MAX_ITERATIONS = 64;

export type BoardState = {
  /** Per-asset weights; always sums to TOTAL. */
  weights: number[];
  /** Pinned assets — never adjusted by rebalances. */
  locked: boolean[];
  /** ∞ assets absorb changes proportionally; others absorb evenly. */
  keepRatio: boolean[];
};

export function initialBoardState(assetCount: number): BoardState {
  const even = TOTAL / assetCount;
  const weights = Array.from({ length: assetCount }, () => even);
  // Dump the residual on the first asset so the sum is exact.
  weights[0] += TOTAL - weights.reduce((a, b) => a + b, 0);
  return {
    weights,
    locked: Array.from({ length: assetCount }, () => false),
    keepRatio: Array.from({ length: assetCount }, () => true),
  };
}

/**
 * Applies a new weight for `index` and rebalances the adjustable others.
 * Returns a fresh weights array summing to TOTAL. A locked `index` is a no-op.
 */
export function applyWeightChange(
  state: BoardState,
  index: number,
  requested: number,
): number[] {
  const { weights, locked, keepRatio } = state;
  if (locked[index]) return [...weights];

  const next = [...weights];
  const pinnedTotal = weights.reduce(
    (sum, w, i) => (locked[i] ? sum + w : sum),
    0,
  );
  const target = Math.min(
    TOTAL - pinnedTotal,
    Math.max(0, Math.min(TOTAL, requested)),
  );

  // What the others must give up (positive) or receive (negative).
  let absorb = target - next[index];
  next[index] = target;

  let adjustable = next
    .map((_, i) => i)
    .filter((i) => i !== index && !locked[i]);

  let iterations = 0;
  while (Math.abs(absorb) > EPSILON && adjustable.length > 0) {
    iterations += 1;
    if (iterations > MAX_ITERATIONS) break;

    const meanWeight =
      adjustable.reduce((sum, i) => sum + next[i], 0) / adjustable.length;
    // Absorption pressure: even split for plain rows, proportional for ∞ rows
    // (an average-weight ∞ row absorbs the same as a plain row).
    const pressure = new Map<number, number>();
    for (const i of adjustable) {
      pressure.set(
        i,
        keepRatio[i] && meanWeight > 0 ? next[i] / meanWeight : 1,
      );
    }
    const totalPressure = adjustable.reduce(
      (sum, i) => sum + (pressure.get(i) ?? 0),
      0,
    );

    let unabsorbed = 0;
    const stillAdjustable: number[] = [];
    for (const i of adjustable) {
      const share = (absorb * (pressure.get(i) ?? 0)) / totalPressure;
      const value = next[i] - share;
      if (value < 0) {
        unabsorbed += -value;
        next[i] = 0;
      } else {
        next[i] = value;
        stillAdjustable.push(i);
      }
    }
    absorb = unabsorbed;
    adjustable = stillAdjustable;
  }

  // If absorption stalled (everything else pinned at zero), hand the
  // remainder back so the total stays exact.
  const sum = next.reduce((a, b) => a + b, 0);
  next[index] = Math.max(0, next[index] + (TOTAL - sum));
  return next;
}
