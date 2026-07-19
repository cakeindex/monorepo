"use client";

import {
  type CSSProperties,
  type KeyboardEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  formatAgeSeconds,
  formatBasisPoints,
  formatInteger,
  formatPercentageChange,
  formatSnapshotDay,
  formatSnapshotTimestamp,
  formatUsdc6Currency,
  parseDecimalString,
} from "@/lib/snapshots/format";
import {
  filterSnapshotsByRange,
  getPerformanceEndpoints,
  getSnapshotValueExtent,
  splitSnapshotSegments,
} from "@/lib/snapshots/series";
import {
  PERFORMANCE_RANGES,
  type FreshnessStatus,
  type PerformanceRange,
  type SnapshotApiResponse,
  type SnapshotPoint,
} from "@/lib/snapshots/types";

import styles from "./performance-chart.module.css";
import { SnapshotTable } from "./snapshot-table";

const FALLBACK_CHART_WIDTH = 800;
const CHART_HEIGHT = 320;
const PLOT_LEFT = 70;
const PLOT_RIGHT = 22;
const PLOT_TOP = 24;
const PLOT_BOTTOM = 274;
const DECIMAL_INTEGER = /^-?(?:0|[1-9]\d*)$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;

type RequestState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: SnapshotApiResponse };

interface PositionedPoint {
  point: SnapshotPoint;
  x: number;
  y: number | null;
}

interface ChartGeometry {
  positionedPoints: PositionedPoint[];
  paths: string[];
  yTicks: { value: bigint; y: number }[];
  xTicks: { timestamp: number; x: number }[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDecimal(value: unknown): value is string {
  return typeof value === "string" && DECIMAL_INTEGER.test(value);
}

function isNullableDecimal(value: unknown): value is string | null {
  return value === null || isDecimal(value);
}

function isNonnegativeSafeInteger(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }

  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) && new Date(milliseconds).toISOString() === value;
}

function isFreshnessStatus(value: unknown): value is FreshnessStatus {
  return value === "fresh" || value === "stale" || value === "unknown";
}

function isSnapshotPoint(value: unknown): value is SnapshotPoint {
  if (!isRecord(value) || !isRecord(value.provenance)) {
    return false;
  }

  const provenance = value.provenance;
  return (
    isDecimal(value.sequence) &&
    isDecimal(value.rebalanceId) &&
    isIsoTimestamp(value.timestamp) &&
    typeof value.day === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value.day) &&
    value.timestamp.slice(0, 10) === value.day &&
    isNullableDecimal(value.indexValue) &&
    isDecimal(value.equity) &&
    isDecimal(value.grossExposure) &&
    isDecimal(value.netExposure) &&
    isDecimal(value.cumulativeFees) &&
    isDecimal(value.aggregateBiasBps) &&
    isDecimal(provenance.blockNumber) &&
    typeof provenance.blockHash === "string" &&
    HASH.test(provenance.blockHash) &&
    typeof provenance.transactionHash === "string" &&
    HASH.test(provenance.transactionHash) &&
    isDecimal(provenance.logIndex) &&
    typeof provenance.verified === "boolean"
  );
}

function isSnapshotApiResponse(value: unknown): value is SnapshotApiResponse {
  if (!isRecord(value) || !Array.isArray(value.points)) {
    return false;
  }

  if (!value.points.every(isSnapshotPoint)) {
    return false;
  }

  const freshness = value.freshness;
  const backfill = value.backfill;
  if (!isRecord(freshness) || !isRecord(backfill)) {
    return false;
  }

  const { sync, observation } = freshness;
  if (!isRecord(sync) || !isRecord(observation)) {
    return false;
  }

  return (
    isIsoTimestamp(freshness.indexedAt) &&
    isNullableDecimal(sync.latestIndexedBlock) &&
    isNullableDecimal(sync.latestChainBlock) &&
    isNullableDecimal(sync.lagBlocks) &&
    isFreshnessStatus(sync.status) &&
    (observation.latestSnapshotTimestamp === null ||
      isIsoTimestamp(observation.latestSnapshotTimestamp)) &&
    isNullableDecimal(observation.ageSeconds) &&
    isFreshnessStatus(observation.status) &&
    isDecimal(backfill.fromBlock) &&
    isDecimal(backfill.deploymentBlock) &&
    isDecimal(backfill.indexedThroughBlock) &&
    typeof backfill.complete === "boolean" &&
    isNonnegativeSafeInteger(backfill.verifiedEventCount) &&
    isNonnegativeSafeInteger(backfill.verifiedRetainedCount)
  );
}

function scaleBigInt(
  value: bigint,
  minimum: bigint,
  maximum: bigint,
  outputMinimum: number,
  outputMaximum: number,
): number {
  if (minimum === maximum) {
    return (outputMinimum + outputMaximum) / 2;
  }

  const precision = 1_000_000n;
  const scaledRatio = ((value - minimum) * precision) / (maximum - minimum);
  return (
    outputMinimum +
    (Number(scaledRatio) / Number(precision)) *
      (outputMaximum - outputMinimum)
  );
}

function pointKey(point: SnapshotPoint): string {
  return `${point.provenance.transactionHash}:${point.provenance.logIndex}`;
}

function createGeometry(
  points: readonly SnapshotPoint[],
  chartWidth: number,
): ChartGeometry | null {
  const extent = getSnapshotValueExtent(points);
  if (extent === null || points.length === 0) {
    return null;
  }

  const timestamps = points.map((point) => Date.parse(point.timestamp));
  const minimumTimestamp = Math.min(...timestamps);
  const maximumTimestamp = Math.max(...timestamps);
  const valueSpan = extent.maximum - extent.minimum;
  const referenceMagnitude = extent.maximum < 0n ? -extent.maximum : extent.maximum;
  const padding = valueSpan === 0n
    ? (referenceMagnitude / 20n > 0n ? referenceMagnitude / 20n : 1n)
    : (valueSpan / 10n > 0n ? valueSpan / 10n : 1n);
  const minimumValue = extent.minimum - padding;
  const maximumValue = extent.maximum + padding;

  const xForTimestamp = (timestamp: number): number => {
    if (minimumTimestamp === maximumTimestamp) {
      return (PLOT_LEFT + chartWidth - PLOT_RIGHT) / 2;
    }

    return (
      PLOT_LEFT +
      ((timestamp - minimumTimestamp) /
        (maximumTimestamp - minimumTimestamp)) *
        (chartWidth - PLOT_LEFT - PLOT_RIGHT)
    );
  };

  const yForValue = (value: bigint): number =>
    scaleBigInt(
      value,
      minimumValue,
      maximumValue,
      PLOT_BOTTOM,
      PLOT_TOP,
    );

  const positionedPoints = points.map((point) => ({
    point,
    x: xForTimestamp(Date.parse(point.timestamp)),
    y: point.indexValue === null
      ? null
      : yForValue(parseDecimalString(point.indexValue)),
  }));
  const positionByKey = new Map(
    positionedPoints.map((positioned) => [pointKey(positioned.point), positioned]),
  );
  const paths = splitSnapshotSegments(points)
    .filter((segment) => segment.length > 1)
    .map((segment) =>
      segment
        .map((point, index) => {
          const positioned = positionByKey.get(pointKey(point));
          if (positioned?.y === null || positioned === undefined) {
            return "";
          }

          return `${index === 0 ? "M" : "L"} ${positioned.x.toFixed(2)} ${positioned.y.toFixed(2)}`;
        })
        .join(" "),
    );
  const middleValue = minimumValue + (maximumValue - minimumValue) / 2n;
  const yTicks = [minimumValue, middleValue, maximumValue].map((value) => ({
    value,
    y: yForValue(value),
  }));
  const middleTimestamp =
    minimumTimestamp + (maximumTimestamp - minimumTimestamp) / 2;
  const xTickTimestamps = chartWidth < 480
    ? [minimumTimestamp, maximumTimestamp]
    : [minimumTimestamp, middleTimestamp, maximumTimestamp];
  const xTicks = xTickTimestamps
    .filter((timestamp, index, all) => index === 0 || timestamp !== all[index - 1])
    .map((timestamp) => ({ timestamp, x: xForTimestamp(timestamp) }));

  return { positionedPoints, paths, yTicks, xTicks };
}

function amount(value: string): string {
  return formatUsdc6Currency(value, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  });
}

function pointAriaLabel(point: SnapshotPoint): string {
  const indexValue = point.indexValue === null ? "not available" : amount(point.indexValue);
  return `${formatSnapshotTimestamp(point.timestamp)}. Index value ${indexValue}. Equity ${amount(point.equity)}. Gross exposure ${amount(point.grossExposure)}. Net exposure ${amount(point.netExposure)}. Cumulative fees ${amount(point.cumulativeFees)}. Aggregate bias ${formatBasisPoints(point.aggregateBiasBps)}.`;
}

function statusClass(status: FreshnessStatus): string {
  return status === "fresh"
    ? styles.statusFresh
    : status === "stale"
      ? styles.statusStale
      : styles.statusUnknown;
}

function Freshness({ data }: { data: SnapshotApiResponse }) {
  const { freshness, backfill } = data;
  const syncText = freshness.sync.lagBlocks === null
    ? "Sync lag unknown"
    : freshness.sync.lagBlocks === "0"
      ? "Synced to chain head"
      : `${formatInteger(freshness.sync.lagBlocks)} blocks behind chain head`;
  const observationText = freshness.observation.ageSeconds === null
    ? "Observation age unknown"
    : `Latest snapshot ${formatAgeSeconds(freshness.observation.ageSeconds)} ago`;

  return (
    <div className={styles.freshness} aria-label="Snapshot data freshness">
      <span className={`${styles.status} ${statusClass(freshness.sync.status)}`}>
        <span aria-hidden="true" className={styles.statusDot} />
        {syncText}
      </span>
      <span
        className={`${styles.status} ${statusClass(freshness.observation.status)}`}
      >
        <span aria-hidden="true" className={styles.statusDot} />
        {observationText}
      </span>
      <span className={styles.indexedAt}>
        Indexed {formatSnapshotTimestamp(freshness.indexedAt)}
      </span>
      <p className={backfill.complete ? styles.backfillComplete : styles.backfillPartial}>
        {backfill.complete
          ? `Complete event history from deployment block ${formatInteger(backfill.deploymentBlock)} through block ${formatInteger(backfill.indexedThroughBlock)}.`
          : `Partial event history: this request scanned block ${formatInteger(backfill.fromBlock)} through ${formatInteger(backfill.indexedThroughBlock)}; the deployment block is ${formatInteger(backfill.deploymentBlock)}.`}{" "}
        {formatInteger(String(backfill.verifiedEventCount))} events verified;{" "}
        {formatInteger(String(backfill.verifiedRetainedCount))} still-retained snapshots cross-checked.
      </p>
    </div>
  );
}

function PointTooltip({ point }: { point: SnapshotPoint }) {
  return (
    <div className={styles.tooltipContent}>
      <strong>{formatSnapshotTimestamp(point.timestamp)}</strong>
      <dl>
        <div>
          <dt>Index / share</dt>
          <dd>{point.indexValue === null ? "N/A" : amount(point.indexValue)}</dd>
        </div>
        <div>
          <dt>Equity</dt>
          <dd>{amount(point.equity)}</dd>
        </div>
        <div>
          <dt>Gross / net</dt>
          <dd>{amount(point.grossExposure)} / {amount(point.netExposure)}</dd>
        </div>
        <div>
          <dt>Cumulative fees</dt>
          <dd>{amount(point.cumulativeFees)}</dd>
        </div>
        <div>
          <dt>Aggregate bias</dt>
          <dd>{formatBasisPoints(point.aggregateBiasBps)}</dd>
        </div>
      </dl>
    </div>
  );
}

function ChartPlot({ points }: { points: readonly SnapshotPoint[] }) {
  const titleId = useId();
  const descriptionId = useId();
  const tooltipId = useId();
  const plotRef = useRef<HTMLDivElement>(null);
  const [chartWidth, setChartWidth] = useState(FALLBACK_CHART_WIDTH);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [pinnedKey, setPinnedKey] = useState<string | null>(null);
  const visiblePinnedKey = pinnedKey !== null &&
      points.some((point) => pointKey(point) === pinnedKey)
    ? pinnedKey
    : null;
  // Keyboard focus always wins so tabbing continues to expose each point even
  // after a previous point was pinned by click or touch.
  const activeKey = focusedKey ?? visiblePinnedKey ?? hoveredKey;
  const geometry = useMemo(
    () => createGeometry(points, chartWidth),
    [chartWidth, points],
  );
  const activePosition = geometry?.positionedPoints.find(
    ({ point }) => pointKey(point) === activeKey,
  );

  useEffect(() => {
    const plot = plotRef.current;
    if (plot === null) {
      return;
    }

    const updateWidth = (width: number) => {
      setChartWidth(Math.max(280, Math.round(width)));
    };

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry !== undefined) {
        updateWidth(entry.contentRect.width);
      }
    });
    observer.observe(plot);
    return () => observer.disconnect();
  }, []);

  if (geometry === null) {
    return (
      <div className={styles.unavailableChart} role="status">
        <strong>Index value unavailable</strong>
        <span>
          Every snapshot in this range had zero share supply. The exact
          observations remain available in the table below.
        </span>
      </div>
    );
  }

  const handleKeyDown = (
    event: KeyboardEvent<SVGCircleElement>,
    key: string,
  ) => {
    if (event.key === "Escape") {
      setPinnedKey(null);
      setFocusedKey(null);
      event.currentTarget.blur();
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setPinnedKey(key);
    }
  };

  const tooltipWidth = Math.min(288, chartWidth - 24);
  const tooltipEdge = ((tooltipWidth / 2 + 12) / chartWidth) * 100;
  const tooltipLeft = activePosition === undefined
    ? 50
    : Math.min(
        100 - tooltipEdge,
        Math.max(tooltipEdge, (activePosition.x / chartWidth) * 100),
      );
  const tooltipStyle = chartWidth < 480
    ? {
        left: "0.75rem",
        right: "0.75rem",
        width: "auto",
        transform: "none",
      }
    : { "--tooltip-left": `${tooltipLeft}%` };

  return (
    <div className={styles.plotFrame} ref={plotRef}>
      <svg
        className={styles.chart}
        viewBox={`0 0 ${chartWidth} ${CHART_HEIGHT}`}
        role="group"
        aria-labelledby={`${titleId} ${descriptionId}`}
      >
        <title id={titleId}>CAKE index value by daily snapshot</title>
        <desc id={descriptionId}>
          A line joins only consecutive observed UTC days. Missing days and
          zero-supply snapshots are left as gaps. Focus a point for exact values.
        </desc>

        {geometry.yTicks.map((tick) => (
          <g key={tick.value.toString()}>
            <line
              className={styles.gridLine}
              x1={PLOT_LEFT}
              x2={chartWidth - PLOT_RIGHT}
              y1={tick.y}
              y2={tick.y}
            />
            <text
              className={styles.axisLabel}
              x={PLOT_LEFT - 10}
              y={tick.y}
              textAnchor="end"
              dominantBaseline="middle"
            >
              {formatUsdc6Currency(tick.value.toString(), {
                minimumFractionDigits: 2,
                maximumFractionDigits: 6,
              })}
            </text>
          </g>
        ))}

        {geometry.xTicks.map((tick) => (
          <text
            className={styles.axisLabel}
            key={tick.timestamp}
            x={tick.x}
            y={PLOT_BOTTOM + 30}
            textAnchor={
              tick.x === PLOT_LEFT
                ? "start"
                : tick.x === chartWidth - PLOT_RIGHT
                  ? "end"
                  : "middle"
            }
          >
            {formatSnapshotDay(new Date(tick.timestamp).toISOString())}
          </text>
        ))}

        {geometry.paths.map((path, index) => (
          <path className={styles.performanceLine} d={path} key={index} />
        ))}

        {geometry.positionedPoints.map(({ point, x, y }) => {
          const key = pointKey(point);
          const active = key === activeKey;
          return (
            <circle
              key={key}
              className={y === null ? styles.unavailablePoint : styles.point}
              cx={x}
              cy={y ?? PLOT_BOTTOM}
              r={y === null ? 5 : active ? 7 : 5}
              role="button"
              tabIndex={0}
              aria-label={pointAriaLabel(point)}
              aria-describedby={active ? tooltipId : undefined}
              onPointerEnter={(event) => {
                if (event.pointerType !== "touch") {
                  setHoveredKey(key);
                }
              }}
              onPointerLeave={(event) => {
                if (event.pointerType !== "touch") {
                  setHoveredKey((current) => current === key ? null : current);
                }
              }}
              onFocus={() => setFocusedKey(key)}
              onBlur={() => setFocusedKey((current) => current === key ? null : current)}
              onClick={() => setPinnedKey(key)}
              onKeyDown={(event) => handleKeyDown(event, key)}
            />
          );
        })}
      </svg>

      {activePosition !== undefined && (
        <div
          className={styles.tooltip}
          id={tooltipId}
          role="tooltip"
          style={tooltipStyle as CSSProperties}
        >
          <PointTooltip point={activePosition.point} />
        </div>
      )}
    </div>
  );
}

function LoadingState() {
  return (
    <div className={styles.loading} role="status" aria-live="polite">
      <span className={styles.srOnly}>Loading on-chain performance snapshots</span>
      <div className={styles.loadingSummary} aria-hidden="true" />
      <div className={styles.loadingPlot} aria-hidden="true" />
    </div>
  );
}

function ErrorState({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className={styles.messageState} role="alert">
      <strong>Performance history is unavailable</strong>
      <p>{message}</p>
      <button className={styles.retryButton} type="button" onClick={retry}>
        Try again
      </button>
    </div>
  );
}

function EmptyState({ data }: { data: SnapshotApiResponse }) {
  return (
    <>
      <Freshness data={data} />
      <div className={styles.messageState} role="status">
        <strong>No snapshots yet</strong>
        <p>
          A point will appear after the first completed rebalance records a daily
          snapshot. No estimated history is shown.
        </p>
      </div>
    </>
  );
}

export function PerformanceChart() {
  const headingId = useId();
  const [requestState, setRequestState] = useState<RequestState>({
    status: "loading",
  });
  const [retryCount, setRetryCount] = useState(0);
  const [range, setRange] = useState<PerformanceRange>("30D");

  useEffect(() => {
    const controller = new AbortController();

    async function loadSnapshots() {
      setRequestState({ status: "loading" });

      try {
        const response = await fetch("/api/snapshots", {
          cache: "no-store",
          headers: { accept: "application/json" },
          signal: controller.signal,
        });

        if (!response.ok) {
          let detail: string | null = null;
          try {
            const errorPayload: unknown = await response.json();
            if (
              isRecord(errorPayload) &&
              typeof errorPayload.error === "string"
            ) {
              detail = errorPayload.error;
            } else if (
              isRecord(errorPayload) &&
              isRecord(errorPayload.error) &&
              typeof errorPayload.error.message === "string"
            ) {
              detail = errorPayload.error.message;
            }
          } catch {
            // A non-JSON error body still receives the deterministic fallback.
          }

          throw new Error(
            detail ?? `Snapshot service returned HTTP ${response.status}.`,
          );
        }

        const payload: unknown = await response.json();
        if (!isSnapshotApiResponse(payload)) {
          throw new Error("Snapshot service returned an invalid response.");
        }

        setRequestState({ status: "ready", data: payload });
      } catch (error) {
        if (controller.signal.aborted) {
          return;
        }

        setRequestState({
          status: "error",
          message: error instanceof Error
            ? error.message
            : "The snapshot request failed unexpectedly.",
        });
      }
    }

    void loadSnapshots();
    return () => controller.abort();
  }, [retryCount]);

  let content;

  if (requestState.status === "loading") {
    content = <LoadingState />;
  } else if (requestState.status === "error") {
    content = (
      <ErrorState
        message={requestState.message}
        retry={() => setRetryCount((count) => count + 1)}
      />
    );
  } else if (requestState.data.points.length === 0) {
    content = <EmptyState data={requestState.data} />;
  } else {
    const filteredPoints = filterSnapshotsByRange(
      requestState.data.points,
      range,
      requestState.data.freshness.indexedAt,
    );
    const latestPoint = filteredPoints[filteredPoints.length - 1];
    const endpoints = getPerformanceEndpoints(filteredPoints);
    const performance = formatPercentageChange(endpoints.start, endpoints.end);
    const hasUnverifiedPoint = filteredPoints.some(
      (point) => !point.provenance.verified,
    );

    content = (
      <>
        <Freshness data={requestState.data} />
        {hasUnverifiedPoint && (
          <p className={styles.verificationWarning} role="status">
            This range includes data that could not be verified against canonical
            on-chain provenance. See the table for affected snapshots.
          </p>
        )}

        <div className={styles.toolbar}>
          <div className={styles.summaryMetrics} aria-live="polite">
            <div>
              <span>Latest index / share</span>
              <strong>
                {latestPoint?.indexValue === null || latestPoint === undefined
                  ? "N/A"
                  : amount(latestPoint.indexValue)}
              </strong>
            </div>
            <div>
              <span>Observed change</span>
              <strong
                className={
                  performance?.startsWith("+")
                    ? styles.positive
                    : performance?.startsWith("-")
                      ? styles.negative
                      : undefined
                }
              >
                {performance ?? "N/A"}
              </strong>
            </div>
          </div>

          <div className={styles.rangePicker} aria-label="Performance time range">
            {PERFORMANCE_RANGES.map((option) => (
              <button
                className={option === range ? styles.activeRange : undefined}
                key={option}
                type="button"
                aria-pressed={option === range}
                onClick={() => setRange(option)}
              >
                {option}
              </button>
            ))}
          </div>
        </div>

        {filteredPoints.length === 0 ? (
          <div className={styles.messageState} role="status">
            <strong>No observations in this range</strong>
            <p>Choose a longer range to see recorded snapshots.</p>
          </div>
        ) : (
          <>
            <ChartPlot points={filteredPoints} />
            <p className={styles.chartNote}>
              Straight segments connect consecutive observed UTC days only.
              Missing days and zero-supply values remain gaps.
            </p>
            <SnapshotTable points={filteredPoints} />
          </>
        )}
      </>
    );
  }

  return (
    <section
      className={styles.card}
      aria-labelledby={headingId}
      aria-busy={requestState.status === "loading"}
    >
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>On-chain observations</p>
          <h2 id={headingId}>CAKE performance</h2>
        </div>
        <p>
          Daily values recorded after completed rebalances. This history is
          informational and never participates in live vault accounting.
        </p>
      </header>
      {content}
    </section>
  );
}

export default PerformanceChart;
