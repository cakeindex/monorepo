import { unstable_noStore as noStore } from "next/cache";
import type { PropsWithChildren } from "react";

import { WalletProviders } from "@/app/wallet/wallet-providers";
import type { PublicWeb3Config } from "@/lib/web3/config";
import { getPublicWeb3Config } from "@/lib/web3/server-config";

type AppProvidersProps = PropsWithChildren<{
  config?: PublicWeb3Config;
}>;

/** Route-scoped provider boundary shared by wallet-aware application pages. */
export function AppProviders({ children, config }: AppProvidersProps) {
  noStore();
  const result = config
    ? ({ status: "enabled", config } as const)
    : getPublicWeb3Config();

  if (result.status === "enabled") {
    return (
      <WalletProviders config={result.config}>{children}</WalletProviders>
    );
  }

  return (
    <main className="access-page page-shell">
      <section className="access-card" aria-labelledby="wallet-config-title">
        <div className="access-card__copy">
          <p className="section-kicker">Wallet configuration</p>
          <h1 id="wallet-config-title">
            {result.status === "invalid"
              ? "Wallet access is misconfigured."
              : "Wallet access is not configured."}
          </h1>
          <p>
            Authentication, wagmi, and RPC providers were not initialized. No
            wallet connection was attempted.
          </p>
          {result.status === "invalid" ? (
            <ul>
              {result.issues.map((issue) => (
                <li key={`${issue.field}:${issue.message}`}>
                  <code>{issue.field}</code> {issue.message}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </section>
    </main>
  );
}
