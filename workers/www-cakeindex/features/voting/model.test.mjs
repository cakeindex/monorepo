import { describe, expect, test } from "bun:test";
import { assertVotingUniverse, PREVIEW_UNIVERSE } from "./catalog.ts";
import { formatBias, formatShares, formatUtc } from "./format.ts";
import {
  addBiasBps,
  applyAssetSignalToLayer,
  buildVoteOperations,
  draftFromSnapshot,
  filterAssets,
  getVoteFlowKind,
  neutralizeDraft,
  projectLayerAggregate,
  reviewContextFromSnapshot,
  withdrawDraft,
} from "./model.ts";
import { PreviewVotingGateway } from "./preview-gateway.ts";

const fresh = () => {
  const gateway = new PreviewVotingGateway();
  const snapshot = gateway.getSnapshot();
  const draft = draftFromSnapshot(snapshot, PREVIEW_UNIVERSE);
  return { gateway, snapshot, draft };
};

describe("preview voting universe", () => {
  test("contains exactly 68 unique, eligible assets across five layers", () => {
    expect(PREVIEW_UNIVERSE.layers).toHaveLength(5);
    expect(PREVIEW_UNIVERSE.assets).toHaveLength(68);
    expect(new Set(PREVIEW_UNIVERSE.assets.map(({ id }) => id)).size).toBe(68);
    expect(
      PREVIEW_UNIVERSE.assets.every(
        (asset) =>
          asset.eligible && PREVIEW_UNIVERSE.layers.some(({ id }) => id === asset.layerId),
      ),
    ).toBe(true);
  });

  test("rejects incomplete injected registries before rendering", () => {
    expect(() =>
      assertVotingUniverse({
        registryVersion: "broken",
        layers: PREVIEW_UNIVERSE.layers,
        assets: PREVIEW_UNIVERSE.assets.slice(0, 67),
      }),
    ).toThrow("68 assets");
  });

  test("searches symbols and names without losing stable asset IDs", () => {
    expect(filterAssets(PREVIEW_UNIVERSE.assets, "render").map(({ symbol }) => symbol)).toEqual([
      "RENDER",
    ]);
    expect(filterAssets(PREVIEW_UNIVERSE.assets, "ARTIFICIAL").map(({ symbol }) => symbol)).toEqual([
      "FET",
      "ALI",
    ]);
    expect(filterAssets(PREVIEW_UNIVERSE.assets, "", "applications")).toHaveLength(16);
  });
});

describe("scoped additive ballot semantics", () => {
  test("adds refinements after a layer and clamps only the effective signal", () => {
    expect(addBiasBps(7_500, 4_000)).toBe(10_000);
    expect(addBiasBps(-8_500, -3_000)).toBe(-10_000);
    expect(addBiasBps(2_000, -500)).toBe(1_500);
  });

  test("distinguishes explicit zero from abstention", () => {
    const { snapshot, draft } = fresh();
    draft.layers.services = 0;
    const operations = buildVoteOperations(snapshot, draft, PREVIEW_UNIVERSE);
    expect(operations).toContainEqual({ kind: "cast-layer", layerId: "services", biasBps: 0 });

    draft.layers.tooling = null;
    expect(buildVoteOperations(snapshot, draft, PREVIEW_UNIVERSE)).toContainEqual({
      kind: "abstain-layer",
      layerId: "tooling",
    });
  });

  test("apply-to-layer preserves the effective signal and removes only that asset refinement", () => {
    const { draft } = fresh();
    const render = PREVIEW_UNIVERSE.assets.find(({ symbol }) => symbol === "RENDER");
    const io = PREVIEW_UNIVERSE.assets.find(({ symbol }) => symbol === "IO");
    expect(render).toBeDefined();
    expect(io).toBeDefined();
    draft.layers.infrastructure = -500;
    draft.assets[render.id] = -1_000;
    draft.assets[io.id] = 500;

    const applied = applyAssetSignalToLayer(draft, render);
    expect(applied.layers.infrastructure).toBe(-1_500);
    expect(applied.assets[render.id]).toBeNull();
    expect(applied.assets[io.id]).toBe(500);
  });

  test("classifies replacement, neutralization, and withdrawal flows", () => {
    const { snapshot, draft } = fresh();
    draft.layers.models = 2_000;
    let operations = buildVoteOperations(snapshot, draft, PREVIEW_UNIVERSE);
    expect(getVoteFlowKind(snapshot, draft, operations)).toBe("replace");

    const neutral = neutralizeDraft(draft, PREVIEW_UNIVERSE);
    operations = buildVoteOperations(snapshot, neutral, PREVIEW_UNIVERSE);
    expect(getVoteFlowKind(snapshot, neutral, operations)).toBe("neutralize");

    const withdrawn = withdrawDraft(PREVIEW_UNIVERSE);
    operations = buildVoteOperations(snapshot, withdrawn, PREVIEW_UNIVERSE);
    expect(getVoteFlowKind(snapshot, withdrawn, operations)).toBe("withdraw");
  });
});

describe("aggregate projection", () => {
  test("subtracts the current weighted ballot before adding its replacement", () => {
    const { snapshot } = fresh();
    const aggregate = snapshot.layerAggregates.models;
    const current = snapshot.layerVotes.models;
    const projected = projectLayerAggregate(
      aggregate,
      current,
      -2_000,
      snapshot.account.checkpointedPowerShares,
    );

    const expectedWeighted =
      aggregate.weightedBiasShares -
      1_500n * current.powerShares +
      -2_000n * snapshot.account.checkpointedPowerShares;
    expect(projected.weightedBiasShares).toBe(expectedWeighted);
    expect(projected.participatingShares).toBe(aggregate.participatingShares);
    expect(projected.voterCount).toBe(aggregate.voterCount);
  });

  test("removes participation on abstention and uses bigint-safe quorum math", () => {
    const { snapshot } = fresh();
    const aggregate = snapshot.layerAggregates.models;
    const current = snapshot.layerVotes.models;
    const projected = projectLayerAggregate(aggregate, current, null, 0n);
    expect(projected.participatingShares).toBe(aggregate.participatingShares - current.powerShares);
    expect(projected.voterCount).toBe(aggregate.voterCount - 1n);
    expect(Number.isInteger(projected.participationBps)).toBe(true);
  });

  test("keeps read-only drafts non-optimistic until a wallet supplies share power", () => {
    const { snapshot, draft } = fresh();
    snapshot.account = null;
    draft.layers.models = -4_000;
    expect(() => reviewContextFromSnapshot(snapshot)).toThrow("connected account");
    const projected = projectLayerAggregate(
      snapshot.layerAggregates.models,
      { active: false, biasBps: 0, powerShares: 0n },
      draft.layers.models,
      0n,
    );
    expect(projected.weightedBiasShares).toBe(snapshot.layerAggregates.models.weightedBiasShares);
  });
});

describe("guarded preview gateway", () => {
  test("rejects stale epochs before any submission", async () => {
    const { gateway, snapshot } = fresh();
    const context = reviewContextFromSnapshot(snapshot);
    context.epochId += 1n;
    await expect(
      gateway.simulate({ kind: "cast-layer", layerId: "models", biasBps: 500 }, context),
    ).rejects.toMatchObject({ code: "STALE_EPOCH" });
  });

  test("simulates, confirms, emits state, and returns a linked preview receipt ID", async () => {
    const { gateway, snapshot } = fresh();
    let updates = 0;
    const unsubscribe = gateway.subscribe(() => {
      updates += 1;
    });
    const simulation = await gateway.simulate(
      { kind: "cast-layer", layerId: "models", biasBps: 500 },
      reviewContextFromSnapshot(snapshot),
    );
    const receipt = await gateway.submit(simulation);
    unsubscribe();

    expect(receipt.kind).toBe("preview");
    expect(receipt.receiptId).toStartWith("PREVIEW-42-");
    expect(gateway.getSnapshot().layerVotes.models.biasBps).toBe(500);
    expect(gateway.getSnapshot().blockNumber).toBe(snapshot.blockNumber + 1n);
    expect(updates).toBe(1);
  });

  test("keeps later independent simulations valid after an earlier scope confirms", async () => {
    const { gateway, snapshot } = fresh();
    const context = reviewContextFromSnapshot(snapshot);
    const modelSimulation = await gateway.simulate(
      { kind: "cast-layer", layerId: "models", biasBps: 500 },
      context,
    );
    const serviceSimulation = await gateway.simulate(
      { kind: "cast-layer", layerId: "services", biasBps: -500 },
      context,
    );

    await gateway.submit(modelSimulation);
    await expect(gateway.submit(serviceSimulation)).resolves.toMatchObject({ kind: "preview" });
    expect(gateway.getSnapshot().layerVotes.services.biasBps).toBe(-500);
  });
});

describe("deterministic display formatting", () => {
  test("formats signed bias, fixed-point shares, and absolute UTC time", () => {
    expect(formatBias(1_250)).toBe("+12.5%");
    expect(formatBias(-500)).toBe("−5%");
    expect(formatBias(0)).toBe("Neutral · 0%");
    expect(formatShares(12_480n * 10n ** 18n)).toBe("12,480.00");
    expect(formatUtc("2026-07-22T20:00:00.000Z")).toContain("UTC");
  });
});
