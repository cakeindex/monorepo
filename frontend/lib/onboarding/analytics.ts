import type { AnalyticsPort, OnboardingAnalyticsEvent } from "./flow";

export const ONBOARDING_ANALYTICS_EVENT = "cake:onboarding-stage";

export function createBrowserAnalytics(): AnalyticsPort {
  return {
    track(event: OnboardingAnalyticsEvent) {
      // Deliberately excludes account, amount, transaction hash/calldata, API
      // credentials, balances, and quote identifiers. The app analytics layer
      // can subscribe to this stable, privacy-minimized custom event.
      window.dispatchEvent(
        new CustomEvent(ONBOARDING_ANALYTICS_EVENT, { detail: event }),
      );
    },
  };
}
