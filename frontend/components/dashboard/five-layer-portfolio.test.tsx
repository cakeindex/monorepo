import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { makeAssetPositions } from "@/test/fixtures";

import {
  filterAssetPositions,
  FiveLayerPortfolio,
} from "./five-layer-portfolio";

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
