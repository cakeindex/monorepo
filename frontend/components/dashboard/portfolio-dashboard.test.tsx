import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { ready } from "@/lib/portfolio/types";
import {
  makeAssetPositions,
  makePartialSnapshot,
  makeSnapshot,
} from "@/test/fixtures";

import {
  filterAssetPositions,
  FiveLayerPortfolio,
} from "./five-layer-portfolio";
import { PortfolioDashboard } from "./portfolio-dashboard";

function renderDashboard(
  state: Parameters<typeof PortfolioDashboard>[0]["state"],
) {
  return renderToStaticMarkup(<PortfolioDashboard state={state} />);
}

describe("portfolio dashboard states", () => {
  test("renders an accessible skeleton", () => {
    const html = renderDashboard({ kind: "loading" });
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("Loading your portfolio snapshot");
  });

  test("renders the authenticated gate", () => {
    const html = renderDashboard({ kind: "unauthenticated" });
    expect(html).toContain("Connect to see your portfolio");
    expect(html).toContain("read access only");
  });

  test("keeps position, funding, voting, and performance history reachable", () => {
    const html = renderDashboard({ kind: "unauthenticated" });
    expect(html).toContain('href="/position"');
    expect(html).toContain('href="/deposit"');
    expect(html).toContain('href="/vote"');
    expect(html).toContain("CAKE performance");
  });

  test("renders unsupported-market state and retains all 68 registry slots", () => {
    const html = renderDashboard({
      kind: "unsupported",
      chainName: "HyperEVM",
      message: "Deployment is not published.",
    });
    expect(html).toContain("Unsupported market");
    expect(html).toContain("Registry data unavailable");
    expect(html.match(/data-asset-id=/g)).toHaveLength(68);
    expect(html).toContain("Registry slot 01");
    expect(html).toContain("Registry slot 68");
  });

  test("renders an RPC error with a retry action", () => {
    const html = renderDashboard({
      kind: "error",
      message: "Rate limit exceeded",
      onRetry: () => undefined,
    });
    expect(html).toContain("RPC error");
    expect(html).toContain("Rate limit exceeded");
    expect(html).toContain("Retry atomic snapshot");
  });

  test("renders partial data without hiding successful values", () => {
    const html = renderDashboard({ kind: "ready", snapshot: makePartialSnapshot() });
    expect(html).toContain("Partial data");
    expect(html).toContain("987,654.32 USDC");
    expect(html).toContain("Rewards endpoint reverted");
  });

  test("renders paused and empty states while retaining composition", () => {
    const paused = makeSnapshot();
    paused.vault = { ...paused.vault, paused: ready(true) };
    const pausedHtml = renderDashboard({ kind: "ready", snapshot: paused });
    expect(pausedHtml).toContain("Contract paused");
    expect(pausedHtml.match(/data-asset-id=/g)).toHaveLength(68);

    const empty = makeSnapshot();
    empty.owner = {
      ...empty.owner,
      shares: ready({ value: BigInt(0), decimals: 18 }),
      underlyingBalance: ready({ value: BigInt(0), decimals: 6 }),
      ownershipBps: ready(BigInt(0)),
    };
    const emptyHtml = renderDashboard({ kind: "ready", snapshot: empty });
    expect(emptyHtml).toContain("No CAKE shares in this wallet");
    expect(emptyHtml.match(/data-asset-id=/g)).toHaveLength(68);
  });

  test("makes stale state visible instead of silently mixing snapshots", () => {
    const snapshot = makeSnapshot();
    snapshot.meta = {
      ...snapshot.meta,
      blockTimestamp: Math.floor(Date.now() / 1_000) - 120,
    };
    const html = renderDashboard({ kind: "ready", snapshot });
    expect(html).toContain("Snapshot may be stale");
    expect(html).toContain("will not silently mix newer values");
  });
});

describe("five-layer portfolio", () => {
  const assets = makeAssetPositions();

  test("renders all 68 assets and every desktop/mobile risk label", () => {
    const html = renderToStaticMarkup(<FiveLayerPortfolio assets={assets} />);
    expect(html.match(/data-asset-id=/g)).toHaveLength(68);
    expect(html).toContain("Name / symbol");
    expect(html).toContain("Current direction / size");
    expect(html).toContain("Target");
    expect(html).toContain("Portfolio %");
    expect(html).toContain("Portfolio percentage");
    expect(html).toContain("Leverage");
    expect(html).toContain("Isolated");
  });

  test("filters trimmed case-insensitive names and symbols", () => {
    expect(
      filterAssetPositions(assets, {
        query: "  MODELS ASSET 66  ",
        layer: "all",
        direction: "all",
      }).map((asset) => asset.id),
    ).toEqual(["asset-66"]);
    expect(
      filterAssetPositions(assets, {
        query: "a68",
        layer: "all",
        direction: "all",
      }).map((asset) => asset.id),
    ).toEqual(["asset-68"]);
  });

  test("filters by layer and signed direction", () => {
    const models = filterAssetPositions(assets, {
      query: "",
      layer: "models",
      direction: "all",
    });
    expect(models.every((asset) => asset.layer === "models")).toBe(true);
    const shorts = filterAssetPositions(assets, {
      query: "",
      layer: "all",
      direction: "short",
    });
    expect(shorts.length).toBeGreaterThan(0);
    expect(
      shorts.every(
        (asset) =>
          asset.currentSize.status === "ready" &&
          asset.currentSize.value.value < BigInt(0),
      ),
    ).toBe(true);
  });

  test("renders a distinct no-results state", () => {
    const html = renderToStaticMarkup(
      <FiveLayerPortfolio assets={assets} initialQuery="does-not-exist" />,
    );
    expect(html).toContain("No assets match these filters");
    expect(html).not.toContain("No CAKE shares");
  });
});
