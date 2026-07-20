"use client";

import { useEffect, useId, useState } from "react";
import NumberFlow from "@number-flow/react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  type TooltipContentProps,
  XAxis,
  YAxis,
} from "recharts";

import {
  BASKET_PERFORMANCE_RANGES,
  type BasketPerformanceRange,
  type BasketPerformanceResponse,
  type BasketPnlPoint,
} from "@/lib/hyperliquid/basket-performance";

import styles from "./basket-pnl-chart.module.css";

type RequestState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: BasketPerformanceResponse };

const SIGNED_CURRENCY_FORMAT = {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  signDisplay: "exceptZero",
} satisfies Intl.NumberFormatOptions;

const currency = new Intl.NumberFormat("en-US", SIGNED_CURRENCY_FORMAT);

const amount = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const price = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

const percent = new Intl.NumberFormat("en-US", {
  style: "percent",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  signDisplay: "exceptZero",
});

function formatDate(timestamp: number, range: BasketPerformanceRange): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    ...(range === "24H"
      ? { hour: "numeric", minute: "2-digit" }
      : range === "ALL"
        ? { year: "numeric" }
        : {}),
    timeZone: "UTC",
  }).format(timestamp);
}

function formatFullTimestamp(timestamp: number): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  }).format(timestamp);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isBasketResponse(value: unknown): value is BasketPerformanceResponse {
  if (
    !isRecord(value) ||
    !Array.isArray(value.points) ||
    !Array.isArray(value.assets)
  ) {
    return false;
  }
  return (
    BASKET_PERFORMANCE_RANGES.includes(value.range as BasketPerformanceRange) &&
    typeof value.generatedAt === "string" &&
    value.source === "Hyperliquid candleSnapshot" &&
    value.methodology === "equal-weight-price-return" &&
    isFiniteNumber(value.startingNotionalUsd) &&
    isFiniteNumber(value.allocationPerAssetUsd) &&
    isFiniteNumber(value.startTimestamp) &&
    isFiniteNumber(value.endTimestamp) &&
    isFiniteNumber(value.endingPnlUsd) &&
    isFiniteNumber(value.returnPct) &&
    value.points.length >= 2 &&
    value.points.every(
      (point) =>
        isRecord(point) &&
        isFiniteNumber(point.timestamp) &&
        isFiniteNumber(point.pnlUsd),
    ) &&
    value.assets.length === 10 &&
    value.assets.every(
      (asset) =>
        isRecord(asset) &&
        typeof asset.displayName === "string" &&
        typeof asset.venueSymbol === "string" &&
        isFiniteNumber(asset.startPrice) &&
        isFiniteNumber(asset.endPrice) &&
        isFiniteNumber(asset.pnlUsd) &&
        isFiniteNumber(asset.returnPct),
    )
  );
}

function BasketTooltip({
  active,
  payload,
}: Pick<TooltipContentProps<number, string>, "active" | "payload">) {
  if (!active || payload.length === 0) return null;
  const point = payload[0]?.payload as BasketPnlPoint | undefined;
  if (!point) return null;

  return (
    <div className={styles.tooltip} role="status">
      <span>{formatFullTimestamp(point.timestamp)}</span>
      <NumberFlow
        className={point.pnlUsd < 0 ? styles.negative : styles.positive}
        value={point.pnlUsd}
        format={SIGNED_CURRENCY_FORMAT}
      />
    </div>
  );
}

function Chart({ data }: { data: BasketPerformanceResponse }) {
  const gradientId = useId().replaceAll(":", "");
  const maximumMagnitude = Math.max(
    1,
    ...data.points.map((point) => Math.abs(point.pnlUsd)),
  );
  const extent = maximumMagnitude * 1.12;
  const yTicks = [-extent, -extent / 2, 0, extent / 2, extent];
  const middleTimestamp =
    data.startTimestamp + (data.endTimestamp - data.startTimestamp) / 2;
  const xTicks = [data.startTimestamp, middleTimestamp, data.endTimestamp];
  const chartColor =
    data.endingPnlUsd < 0 ? "var(--pnl-negative)" : "var(--pnl-positive)";

  return (
    <div className={styles.plotFrame}>
      <div
        className={styles.chartCanvas}
        role="img"
        aria-label={`Consolidated P&L for 10 selected assets. Equal-weight price P&L rebased to zero at the beginning of the ${data.range} range. The ending value is ${currency.format(data.endingPnlUsd)}.`}
      >
        <ResponsiveContainer
          width="100%"
          height="100%"
          debounce={50}
          initialDimension={{ width: 1_100, height: 384 }}
        >
          <AreaChart
            accessibilityLayer
            data={data.points}
            margin={{ top: 28, right: 24, bottom: 10, left: 12 }}
          >
            <defs>
              <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor={chartColor} stopOpacity={0.24} />
                <stop offset="1" stopColor={chartColor} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid
              vertical={false}
              stroke="#e5eadf"
              strokeDasharray="3 7"
            />
            <XAxis
              axisLine={false}
              dataKey="timestamp"
              domain={[data.startTimestamp, data.endTimestamp]}
              scale="time"
              tick={{ fill: "#65705d", fontSize: 11 }}
              tickFormatter={(value: number) => formatDate(value, data.range)}
              tickLine={false}
              ticks={xTicks}
              type="number"
            />
            <YAxis
              axisLine={false}
              domain={[-extent, extent]}
              tick={{ fill: "#65705d", fontSize: 11 }}
              tickFormatter={(value: number) => currency.format(value)}
              tickLine={false}
              ticks={yTicks}
              type="number"
              width={76}
            />
            <ReferenceLine y={0} stroke="#9ba792" strokeWidth={1.25} />
            <Tooltip
              allowEscapeViewBox={{ x: false, y: true }}
              content={({ active, payload }) => (
                <BasketTooltip active={active} payload={payload} />
              )}
              cursor={{ stroke: "#66705e", strokeDasharray: "3 4" }}
              isAnimationActive="auto"
              wrapperStyle={{ outline: "none" }}
            />
            <Area
              activeDot={{
                fill: "#fff",
                r: 5,
                stroke: chartColor,
                strokeWidth: 3,
              }}
              animationDuration={450}
              baseValue={0}
              dataKey="pnlUsd"
              dot={false}
              fill={`url(#${gradientId})`}
              isAnimationActive="auto"
              stroke={chartColor}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={3}
              type="linear"
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function LoadingState() {
  return (
    <div className={styles.loading} role="status">
      <span className={styles.srOnly}>Loading consolidated basket P&amp;L</span>
      <div className={styles.loadingMetric} aria-hidden="true" />
      <div className={styles.loadingPlot} aria-hidden="true" />
    </div>
  );
}

export function BasketPnlChart() {
  const headingId = useId();
  const [range, setRange] = useState<BasketPerformanceRange>("1M");
  const [retryCount, setRetryCount] = useState(0);
  const [requestState, setRequestState] = useState<RequestState>({
    status: "loading",
  });

  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      setRequestState({ status: "loading" });
      try {
        const response = await fetch(
          `/api/yield/basket-pnl?range=${encodeURIComponent(range)}`,
          {
            cache: "no-store",
            headers: { accept: "application/json" },
            signal: controller.signal,
          },
        );
        const payload: unknown = await response.json();
        if (!response.ok) {
          const message =
            isRecord(payload) &&
            isRecord(payload.error) &&
            typeof payload.error.message === "string"
              ? payload.error.message
              : `Basket history returned HTTP ${response.status}.`;
          throw new Error(message);
        }
        if (!isBasketResponse(payload) || payload.range !== range) {
          throw new Error("Basket history returned an invalid response.");
        }
        setRequestState({ status: "ready", data: payload });
      } catch (error) {
        if (controller.signal.aborted) return;
        setRequestState({
          status: "error",
          message:
            error instanceof Error
              ? error.message
              : "Basket history is temporarily unavailable.",
        });
      }
    }

    void load();
    return () => controller.abort();
  }, [range, retryCount]);

  const data = requestState.status === "ready" ? requestState.data : null;
  const tone =
    data && data.endingPnlUsd < 0 ? styles.negative : styles.positive;

  return (
    <section
      className={styles.card}
      aria-labelledby={headingId}
      aria-busy={requestState.status === "loading"}
    >
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>Selected basket · equal weight</p>
          <h2 id={headingId}>Consolidated P&amp;L</h2>
        </div>
        <p>
          The combined price profit or loss of the 10 assets currently selected
          across the Five Layer Cake.
        </p>
      </header>

      <div className={styles.toolbar}>
        <div className={styles.summary} aria-live="polite">
          <span>{range} basket P&amp;L</span>
          <strong className={tone}>
            {data ? (
              <NumberFlow
                aria-label={`${range} basket P&L ${currency.format(data.endingPnlUsd)}`}
                value={data.endingPnlUsd}
                format={SIGNED_CURRENCY_FORMAT}
              />
            ) : (
              "—"
            )}
          </strong>
          <small>
            {data
              ? `${percent.format(data.returnPct / 100)} on ${amount.format(data.startingNotionalUsd)} reference notional`
              : "Rebased to $0.00 at the start of the range"}
          </small>
        </div>
        <div className={styles.rangePicker} aria-label="Basket P&L time range">
          {BASKET_PERFORMANCE_RANGES.map((option) => (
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

      {requestState.status === "loading" ? <LoadingState /> : null}
      {requestState.status === "error" ? (
        <div className={styles.messageState} role="alert">
          <strong>Consolidated P&amp;L is unavailable</strong>
          <p>{requestState.message}</p>
          <button
            className={styles.retryButton}
            type="button"
            onClick={() => setRetryCount((count) => count + 1)}
          >
            Try again
          </button>
        </div>
      ) : null}
      {data ? (
        <>
          <Chart data={data} />
          <p className={styles.methodology}>
            Each asset starts with {amount.format(data.allocationPerAssetUsd)}{" "}
            of equal reference notional. The series is rebased to $0.00 at the
            first common candle and sums price-only mark P&amp;L; funding,
            trading fees, slippage, and leverage are excluded. Source:
            Hyperliquid.
          </p>
          <div className={styles.assetChips} aria-label="10 selected assets">
            {data.assets.map((asset) => (
              <span key={asset.venueSymbol}>{asset.venueSymbol}</span>
            ))}
          </div>
          <details className={styles.breakdown}>
            <summary>View P&amp;L by asset</summary>
            <div className={styles.tableScroller} tabIndex={0}>
              <table>
                <thead>
                  <tr>
                    <th>Asset</th>
                    <th>Start</th>
                    <th>End</th>
                    <th>Return</th>
                    <th>P&amp;L</th>
                  </tr>
                </thead>
                <tbody>
                  {data.assets.map((asset) => (
                    <tr key={asset.venueSymbol}>
                      <td>
                        <strong>{asset.displayName}</strong>
                        <span>{asset.venueSymbol}</span>
                      </td>
                      <td>{price.format(asset.startPrice)}</td>
                      <td>{price.format(asset.endPrice)}</td>
                      <td
                        className={
                          asset.returnPct < 0
                            ? styles.negative
                            : styles.positive
                        }
                      >
                        {percent.format(asset.returnPct / 100)}
                      </td>
                      <td
                        className={
                          asset.pnlUsd < 0 ? styles.negative : styles.positive
                        }
                      >
                        <NumberFlow
                          value={asset.pnlUsd}
                          format={SIGNED_CURRENCY_FORMAT}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      ) : null}
    </section>
  );
}
