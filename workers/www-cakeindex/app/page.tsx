import { PerformanceChart } from "./components/performance-chart";
import styles from "./page.module.css";

export default function Home() {
  return (
    <main className={styles.page}>
      <section className={styles.hero} aria-labelledby="page-title">
        <div className={styles.heroCopy}>
          <p className="eyebrow">$CAKE · HyperEVM</p>
          <h1 className={styles.title} id="page-title">
            The index for the <span className="highlight">AI 5-layer cake.</span>
          </h1>
          <p className={styles.lede}>
            One on-chain share of a rules-based basket spanning models,
            infrastructure, tooling, applications, and services.
          </p>
        </div>
        <div className={styles.layers} aria-hidden="true">
          <span>Models</span>
          <span>Infrastructure</span>
          <span>Tooling</span>
          <span>Applications</span>
          <span>Services</span>
        </div>
      </section>

      <PerformanceChart />

      <p className={styles.disclaimer}>
        Historical snapshots are informational observations. Vault deposits,
        withdrawals, conversions, and solvency checks use live on-chain
        accounting only.
      </p>
    </main>
  );
}
