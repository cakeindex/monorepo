export type ProtocolStatsState =
  | { status: "loading" }
  | {
      status: "ready";
      tvl: string;
      feesDistributed30d: string;
      netCrowdBias: string;
      updatedAt: string;
      sourceLabel: string;
    }
  | {
      status: "rpc-error";
      detail?: string;
    }
  | {
      status: "prelaunch";
      detail: string;
    };

type StatDefinition = {
  label: string;
  key: "tvl" | "feesDistributed30d" | "netCrowdBias";
  note: string;
};

const stats = [
  {
    label: "TVL",
    key: "tvl",
    note: "Vault equity represented by CAKE shares",
  },
  {
    label: "30-day fees distributed",
    key: "feesDistributed30d",
    note: "Verified distributions over the trailing 30 days",
  },
  {
    label: "Current net crowd bias",
    key: "netCrowdBias",
    note: "Confirmed aggregate crowd signal",
  },
] satisfies readonly StatDefinition[];

function LoadingValue() {
  return (
    <span className="stat-skeleton" aria-hidden="true">
      <span />
    </span>
  );
}

export function ProtocolStats({ state }: { state: ProtocolStatsState }) {
  const isReady = state.status === "ready";

  return (
    <section className="stats" aria-labelledby="stats-title">
      <div className="stats__heading section-shell">
        <div>
          <p className="section-kicker">Protocol snapshot</p>
          <h2 id="stats-title">The numbers, without the theatre.</h2>
        </div>
        <div className={`status-pill status-pill--${state.status}`}>
          <span aria-hidden="true" />
          {state.status === "ready" && "Live"}
          {state.status === "loading" && "Loading"}
          {state.status === "rpc-error" && "RPC unavailable"}
          {state.status === "prelaunch" && "Pre-launch"}
        </div>
      </div>

      <dl className="stats__grid section-shell">
        {stats.map((stat) => (
          <div className="stat" key={stat.key}>
            <dt>{stat.label}</dt>
            <dd>
              <span className="stat__value">
                {state.status === "loading" && <LoadingValue />}
                {isReady && state[stat.key]}
                {(state.status === "rpc-error" ||
                  state.status === "prelaunch") && (
                  <span className="stat__unavailable">Not available</span>
                )}
              </span>
              <span className="stat__note">{stat.note}</span>
            </dd>
          </div>
        ))}
      </dl>

      <div
        className="stats__state section-shell"
        role="status"
        aria-live="polite"
      >
        {state.status === "loading" &&
          "Requesting a current, coherent protocol snapshot."}
        {state.status === "ready" && (
          <>
            Updated {state.updatedAt} · Source: {state.sourceLabel}
          </>
        )}
        {state.status === "rpc-error" && (
          <>
            Live protocol data could not be verified. No cached values are shown.
            {state.detail ? ` ${state.detail}` : " Please try again shortly."}
          </>
        )}
        {state.status === "prelaunch" && state.detail}
      </div>
    </section>
  );
}
