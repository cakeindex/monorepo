import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BasketPnlChart } from "@/components/yield/basket-pnl-chart";
import type {
  BasketPerformanceRange,
  BasketPerformanceResponse,
} from "@/lib/hyperliquid/basket-performance";

vi.mock("recharts", () => ({
  Area: () => null,
  AreaChart: ({ children }: { children: React.ReactNode }) => (
    <svg data-testid="recharts-area-chart">{children}</svg>
  ),
  CartesianGrid: () => null,
  ReferenceLine: () => null,
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  Tooltip: () => null,
  XAxis: () => null,
  YAxis: () => null,
}));

function response(range: BasketPerformanceRange): BasketPerformanceResponse {
  return {
    range,
    generatedAt: "2026-07-20T00:00:00.000Z",
    source: "Hyperliquid candleSnapshot",
    methodology: "equal-weight-price-return",
    startingNotionalUsd: 10_000,
    allocationPerAssetUsd: 1_000,
    startTimestamp: Date.UTC(2026, 5, 20),
    endTimestamp: Date.UTC(2026, 6, 20),
    endingPnlUsd: 125,
    returnPct: 1.25,
    points: [
      { timestamp: Date.UTC(2026, 5, 20), pnlUsd: 0 },
      { timestamp: Date.UTC(2026, 6, 1), pnlUsd: -40 },
      { timestamp: Date.UTC(2026, 6, 20), pnlUsd: 125 },
    ],
    assets: Array.from({ length: 10 }, (_, index) => ({
      displayName: `Asset ${index + 1}`,
      venueSymbol: `xyz:A${index + 1}`,
      startPrice: 100,
      endPrice: 101.25,
      pnlUsd: 12.5,
      returnPct: 1.25,
    })),
  };
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://cakeindex.com");
      const range = url.searchParams.get("range") as BasketPerformanceRange;
      return {
        ok: true,
        status: 200,
        json: async () => response(range),
      } as Response;
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

describe("BasketPnlChart", () => {
  it("renders signed consolidated P&L for all 10 selected assets", async () => {
    render(<BasketPnlChart />);

    expect(
      await screen.findByRole("heading", { name: "Consolidated P&L" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("1M basket P&L +$125.00")).toBeInTheDocument();
    expect(
      screen.getByText("+1.25% on $10,000.00 reference notional"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("img", {
        name: /consolidated p&l for 10 selected assets/i,
      }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("recharts-area-chart")).toBeInTheDocument();
    expect(screen.getByLabelText("10 selected assets").children).toHaveLength(
      10,
    );
  });

  it("requests and displays the newly selected timeframe", async () => {
    const user = userEvent.setup();
    render(<BasketPnlChart />);
    await screen.findByLabelText("1M basket P&L +$125.00");

    await user.click(screen.getByRole("button", { name: "7D" }));
    await waitFor(() =>
      expect(screen.getByText("7D basket P&L")).toBeInTheDocument(),
    );
    expect(fetch).toHaveBeenLastCalledWith(
      "/api/yield/basket-pnl?range=7D",
      expect.objectContaining({ cache: "no-store" }),
    );
  });
});
