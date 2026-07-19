import {
  formatBasisPoints,
  formatInteger,
  formatSnapshotTimestamp,
  formatUsdc6Currency,
} from "@/lib/snapshots/format";
import type { SnapshotPoint } from "@/lib/snapshots/types";

import styles from "./performance-chart.module.css";

interface SnapshotTableProps {
  points: readonly SnapshotPoint[];
}

function amount(value: string): string {
  return formatUsdc6Currency(value, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  });
}

export function SnapshotTable({ points }: SnapshotTableProps) {
  return (
    <details className={styles.tableDisclosure}>
      <summary>View the accessible data table</summary>
      <div
        className={styles.tableScroller}
        role="region"
        aria-label="Daily performance snapshot data"
        tabIndex={0}
      >
        <table className={styles.table}>
          <caption>
            Exact on-chain observations for the selected range. N/A means share
            supply was zero, so a per-share index value did not exist.
          </caption>
          <thead>
            <tr>
              <th scope="col">Snapshot</th>
              <th scope="col">Timestamp (UTC)</th>
              <th scope="col">Index / share</th>
              <th scope="col">Equity</th>
              <th scope="col">Gross exposure</th>
              <th scope="col">Net exposure</th>
              <th scope="col">Cumulative fees</th>
              <th scope="col">Aggregate bias</th>
              <th scope="col">Provenance</th>
            </tr>
          </thead>
          <tbody>
            {points.map((point) => (
              <tr
                key={`${point.provenance.transactionHash}:${point.provenance.logIndex}`}
              >
                <th scope="row">
                  #{formatInteger(point.sequence)}
                  <span className={styles.secondaryCellText}>
                    Rebalance #{formatInteger(point.rebalanceId)}
                  </span>
                </th>
                <td>
                  <time dateTime={point.timestamp}>
                    {formatSnapshotTimestamp(point.timestamp)}
                  </time>
                </td>
                <td>
                  {point.indexValue === null ? "N/A" : amount(point.indexValue)}
                </td>
                <td>{amount(point.equity)}</td>
                <td>{amount(point.grossExposure)}</td>
                <td>{amount(point.netExposure)}</td>
                <td>{amount(point.cumulativeFees)}</td>
                <td>{formatBasisPoints(point.aggregateBiasBps)}</td>
                <td>
                  <span
                    className={
                      point.provenance.verified
                        ? styles.verified
                        : styles.unverified
                    }
                  >
                    {point.provenance.verified ? "Verified" : "Unverified"}
                  </span>
                  <span className={styles.secondaryCellText}>
                    Block {formatInteger(point.provenance.blockNumber)} · log {formatInteger(point.provenance.logIndex)}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
