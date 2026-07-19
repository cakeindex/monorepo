import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "App access pre-launch | $CAKE",
  description:
    "The CAKE wallet and application boundary is not available before verified deployment.",
  robots: {
    index: false,
    follow: false,
  },
};

const accessStates = [
  ["Authentication", "Unavailable in this pre-launch build"],
  ["Wallet", "Disconnected"],
  ["Protocol RPC", "Not requested"],
] as const;

export default function WalletPrelaunchPage() {
  return (
    <>
      <a className="skip-link" href="#access-content">
        Skip to main content
      </a>
      <header className="access-header page-shell">
        <Link className="brand" href="/" aria-label="$CAKE landing page">
          <span className="brand__mark" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
            <i />
          </span>
          <span>$CAKE</span>
        </Link>
        <span className="status-pill status-pill--prelaunch">
          <span aria-hidden="true" />
          Pre-launch
        </span>
      </header>

      <main className="access-page page-shell" id="access-content">
        <section className="access-card" aria-labelledby="access-title">
          <div className="access-card__copy">
            <p className="section-kicker">App boundary</p>
            <h1 id="access-title">App access is not available yet.</h1>
            <p>
              The public landing page does not load a wallet or authentication
              provider. Connection will be enabled here only after the app is
              configured and the deployed contracts have been verified.
            </p>
            <Link className="button button--primary" href="/">
              <span>Return home</span>
              <span className="button__arrow" aria-hidden="true">
                ←
              </span>
            </Link>
          </div>

          <div className="access-card__state">
            <p className="access-card__state-label">Current access state</p>
            <dl>
              {accessStates.map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            <p className="access-card__notice" role="status">
              No connection attempt was made and no cached account or protocol
              data is being shown.
            </p>
          </div>
        </section>

        <aside className="access-risk" aria-label="Pre-launch risk notice">
          CAKE is undeployed and unaudited. No live vault action is available,
          and no funds should be sent.
        </aside>
      </main>
    </>
  );
}
