import { describe, expect, it } from "bun:test";

import {
  applyWeightChange,
  initialBoardState,
  TOTAL,
  type BoardState,
} from "@/components/governance/rebalance";

function board(
  weights: number[],
  locked: number[] = [],
  keepRatio?: boolean[],
): BoardState {
  return {
    weights,
    locked: weights.map((_, i) => locked.includes(i)),
    keepRatio: keepRatio ?? weights.map(() => true),
  };
}

function sum(weights: number[]): number {
  return weights.reduce((a, b) => a + b, 0);
}

describe("initialBoardState", () => {
  it("distributes the total evenly and exactly", () => {
    const state = initialBoardState(10);
    expect(state.weights).toHaveLength(10);
    expect(sum(state.weights)).toBeCloseTo(TOTAL, 6);
  });

  it("handles counts that do not divide evenly", () => {
    expect(sum(initialBoardState(7).weights)).toBeCloseTo(TOTAL, 6);
    expect(sum(initialBoardState(3).weights)).toBeCloseTo(TOTAL, 6);
  });
});

describe("applyWeightChange", () => {
  it("keeps the total at 100 when dragging one share up", () => {
    const state = initialBoardState(10);
    const next = applyWeightChange(state, 3, 40);
    expect(next[3]).toBeCloseTo(40, 6);
    expect(sum(next)).toBeCloseTo(TOTAL, 6);
    expect(next.every((w) => w >= 0)).toBe(true);
  });

  it("∞ shares keep their ratios when absorbing", () => {
    const state = board([50, 30, 20]);
    const next = applyWeightChange(state, 0, 60);
    // 30/50 and 20/50 scaled to 40 total → 24 and 16.
    expect(next[1]).toBeCloseTo(24, 6);
    expect(next[2]).toBeCloseTo(16, 6);
  });

  it("plain shares absorb evenly", () => {
    const state = board([50, 25, 25], [], [true, false, false]);
    const next = applyWeightChange(state, 0, 60);
    expect(next[1]).toBeCloseTo(20, 6);
    expect(next[2]).toBeCloseTo(20, 6);
  });

  it("clamps at zero and redistributes the shortfall", () => {
    const state = board([10, 5, 85], [], [true, false, true]);
    const next = applyWeightChange(state, 2, 97);
    expect(next.every((w) => w >= 0)).toBe(true);
    expect(sum(next)).toBeCloseTo(TOTAL, 6);
  });

  it("never touches locked shares", () => {
    const state = board([50, 30, 20], [1]);
    const next = applyWeightChange(state, 0, 70);
    expect(next[1]).toBe(30);
    expect(next[0]).toBe(70);
    expect(sum(next)).toBeLessThanOrEqual(TOTAL + 1e-9);
  });

  it("is a no-op when the dragged share is locked", () => {
    const state = board([50, 30, 20], [0]);
    const next = applyWeightChange(state, 0, 10);
    expect(next).toEqual([50, 30, 20]);
  });

  it("caps the dragged weight at what unlocked shares can absorb", () => {
    const state = board([50, 30, 20], [1, 2]);
    const next = applyWeightChange(state, 0, 100);
    expect(next[0]).toBe(50); // 30 + 20 are locked, nothing to absorb
    expect(sum(next)).toBeCloseTo(TOTAL, 6);
  });

  it("distributes freed weight when dragging down", () => {
    const state = board([80, 10, 10]);
    const next = applyWeightChange(state, 0, 50);
    expect(next[1]).toBeCloseTo(25, 6);
    expect(next[2]).toBeCloseTo(25, 6);
    expect(sum(next)).toBeCloseTo(TOTAL, 6);
  });
});
