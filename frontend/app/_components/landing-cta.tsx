import Link from "next/link";

/**
 * Sends visitors into the app at the buy flow. Login lives in the global
 * site header, and the destination owns the
 * authenticated-versus-disconnected branch.
 */
export function LandingCta() {
  return (
    <Link className="button button--primary" href="/buy" prefetch={false}>
      <span>Enter app</span>
      <span className="button__arrow" aria-hidden="true">
        →
      </span>
    </Link>
  );
}
