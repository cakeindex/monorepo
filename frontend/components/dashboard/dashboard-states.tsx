import styles from "./dashboard.module.css";

export function DashboardSkeleton() {
  return (
    <section className={styles.skeleton} aria-busy="true" aria-label="Loading portfolio">
      <div className={styles.skeletonLine} />
      <div className={styles.skeletonMetrics}>
        {Array.from({ length: 8 }, (_, index) => (
          <div className={styles.skeletonCard} key={index} />
        ))}
      </div>
      <div className={styles.skeletonTable} />
      <span className={styles.srOnly}>Loading your portfolio snapshot</span>
    </section>
  );
}

export function StatePanel({
  eyebrow,
  title,
  message,
  action,
}: {
  eyebrow: string;
  title: string;
  message: string;
  action?: React.ReactNode;
}) {
  return (
    <section className={styles.statePanel} role="status">
      <p className={styles.stateEyebrow}>{eyebrow}</p>
      <h2>{title}</h2>
      <p>{message}</p>
      {action ? <div className={styles.stateAction}>{action}</div> : null}
    </section>
  );
}

export function StatusBanner({
  tone,
  title,
  children,
}: {
  tone: "warning" | "error" | "info";
  title: string;
  children: React.ReactNode;
}) {
  return (
    <aside className={`${styles.statusBanner} ${styles[tone]}`} role="status">
      <strong>{title}</strong>
      <span>{children}</span>
    </aside>
  );
}
