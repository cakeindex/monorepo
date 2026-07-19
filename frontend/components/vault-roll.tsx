"use client";

import { useEffect, useState } from "react";

function formatRemaining(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1_000));
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${days}d ${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Header countdown to the next rebalance eligibility. The target must come
 * from an authoritative on-chain read; when no deployment exposes one (the
 * pre-launch state) a static label is shown instead of a fabricated timer.
 */
export function VaultRoll({
  nextEligibleAt = null,
}: {
  nextEligibleAt?: string | null;
}) {
  const target = nextEligibleAt ? Date.parse(nextEligibleAt) : null;
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    if (target === null || !Number.isFinite(target)) return;
    setNow(Date.now());
    const interval = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(interval);
  }, [target]);

  const countingDown =
    target !== null && Number.isFinite(target) && now !== null;

  return (
    <div className="vault-roll" suppressHydrationWarning>
      <span className="vault-roll__label">Vault roll</span>
      <span className="vault-roll__value">
        {countingDown ? formatRemaining(target - now) : "Pre-launch"}
      </span>
    </div>
  );
}
