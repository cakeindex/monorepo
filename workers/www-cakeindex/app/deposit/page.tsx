import type { Metadata } from "next";

import { ZeroExOnboarding } from "@/components/onboarding/ZeroExOnboarding";
import {
  loadRuntimeConfig,
  toPublicOnboardingConfig,
} from "@/lib/zero-ex/config";
import { getZeroExRuntimeEnvironment } from "@/lib/zero-ex/runtime-env";

import styles from "./page.module.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Fund a CAKE deposit",
  description:
    "Swap supported HyperEVM tokens to canonical USDC, then deposit USDC into CAKE.",
};

export default function DepositPage() {
  let publicConfig = null;
  try {
    const runtime = loadRuntimeConfig(getZeroExRuntimeEnvironment());
    publicConfig = toPublicOnboardingConfig(runtime);
  } catch {
    publicConfig = null;
  }

  if (publicConfig) return <ZeroExOnboarding config={publicConfig} />;

  return (
    <main className={styles.unavailable}>
      <p className={styles.eyebrow}>CAKE deposit funding</p>
      <h1>Token onboarding is unavailable.</h1>
      <p>
        This deployment has not enabled its canonical USDC, vault, sell-token,
        and 0x configuration. No wallet action is available.
      </p>
    </main>
  );
}
