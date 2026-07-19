import Link from "next/link";

import { getPublicWeb3Config } from "@/lib/web3/server-config";

import styles from "./wallet.module.css";
import { WalletAccess } from "./wallet-access";

export const dynamic = "force-dynamic";

export default function WalletPage() {
  const result = getPublicWeb3Config();

  return (
    <main className={styles.walletPage}>
      <div className={styles.shell}>
        <Link className={styles.backLink} href="/">
          ← Back to CAKE
        </Link>
        <header className={styles.intro}>
          <p className={styles.kicker}>HyperEVM access</p>
          <h1>Connect only when you choose.</h1>
          <p>
            Authentication is isolated from the public site. Wallet actions verify
            the selected account, configured chain, and HyperEVM network identity.
          </p>
        </header>

        {result.status === "enabled" ? (
          <WalletAccess config={result.config} />
        ) : result.status === "invalid" ? (
          <section className={styles.panel}>
            <h2>Wallet access is misconfigured</h2>
            <p>
              The wallet provider was not initialized. An operator must correct these
              public configuration fields:
            </p>
            <ul className={styles.issueList}>
              {result.issues.map((issue) => (
                <li key={`${issue.field}:${issue.message}`}>
                  <code>{issue.field}</code> {issue.message}
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <section className={styles.panel}>
            <h2>Wallet access is not enabled here</h2>
            <p>
              This environment has no Privy configuration, so Privy and wallet
              providers were not initialized. Public CAKE content remains available.
            </p>
          </section>
        )}
      </div>
    </main>
  );
}
