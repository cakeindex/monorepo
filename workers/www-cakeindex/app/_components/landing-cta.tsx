import Link from "next/link";

type LandingCtaProps = {
  compact?: boolean;
};

/**
 * Authentication and wallet providers intentionally stay behind `/wallet` so
 * the public page remains available when a provider or RPC is offline. The
 * destination owns the authenticated-versus-disconnected branch.
 */
export function LandingCta({ compact = false }: LandingCtaProps) {
  return (
    <Link
      className={compact ? "button button--compact" : "button button--primary"}
      href="/wallet"
      prefetch={false}
    >
      <span>Enter app</span>
      <span className="button__arrow" aria-hidden="true">
        →
      </span>
    </Link>
  );
}
