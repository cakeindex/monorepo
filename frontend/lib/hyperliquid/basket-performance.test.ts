import { describe, expect, it } from "bun:test";

import {
  aggregateEqualWeightPnl,
  downsampleBasketPoints,
} from "./basket-performance";

const asset = (displayName: string, venueSymbol: string) => ({
  displayName,
  venueSymbol,
});

describe("aggregateEqualWeightPnl", () => {
  it("sums equal-dollar asset returns into signed basket P&L", () => {
    const result = aggregateEqualWeightPnl(
      [
        {
          asset: asset("Alpha", "A"),
          candles: [
            { timestamp: 1, close: 100 },
            { timestamp: 2, close: 110 },
          ],
        },
        {
          asset: asset("Beta", "B"),
          candles: [
            { timestamp: 1, close: 200 },
            { timestamp: 2, close: 190 },
          ],
        },
      ],
      1_000,
    );

    expect(result.points[0]).toEqual({ timestamp: 1, pnlUsd: 0 });
    expect(result.endingPnlUsd).toBe(25);
    expect(result.returnPct).toBe(2.5);
    expect(result.assets.map(({ pnlUsd }) => pnlUsd)).toEqual([50, -25]);
  });

  it("rebases at the first timestamp shared by every selected asset", () => {
    const result = aggregateEqualWeightPnl(
      [
        {
          asset: asset("Alpha", "A"),
          candles: [
            { timestamp: 1, close: 90 },
            { timestamp: 2, close: 100 },
            { timestamp: 3, close: 110 },
          ],
        },
        {
          asset: asset("Beta", "B"),
          candles: [
            { timestamp: 2, close: 50 },
            { timestamp: 3, close: 50 },
          ],
        },
      ],
      1_000,
    );

    expect(result.startTimestamp).toBe(2);
    expect(result.points[0]).toEqual({ timestamp: 2, pnlUsd: 0 });
    expect(result.endingPnlUsd).toBe(50);
  });
});

describe("downsampleBasketPoints", () => {
  it("keeps exact endpoints while bounding response size", () => {
    const points = Array.from({ length: 1_000 }, (_, timestamp) => ({
      timestamp,
      pnlUsd: timestamp / 10,
    }));
    const sampled = downsampleBasketPoints(points, 10);

    expect(sampled).toHaveLength(10);
    expect(sampled[0]).toEqual(points[0]);
    expect(sampled.at(-1)).toEqual(points.at(-1));
  });
});
