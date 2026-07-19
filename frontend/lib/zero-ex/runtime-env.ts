import { getCloudflareContext } from "@opennextjs/cloudflare";

import type { RuntimeEnvironment } from "./config";
import type { QuoteRateLimiter } from "./http-handler";

interface CloudflareRateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface ZeroExCloudflareEnvironment extends RuntimeEnvironment {
  ZERO_EX_IP_RATE_LIMITER?: CloudflareRateLimitBinding;
  ZERO_EX_TAKER_RATE_LIMITER?: CloudflareRateLimitBinding;
}

export function getZeroExRuntimeEnvironment(): ZeroExCloudflareEnvironment {
  try {
    return getCloudflareContext().env as unknown as ZeroExCloudflareEnvironment;
  } catch {
    return process.env as ZeroExCloudflareEnvironment;
  }
}

export function createRuntimeRateLimiter(
  env: ZeroExCloudflareEnvironment,
): QuoteRateLimiter {
  return {
    async limit(scope, key) {
      const binding =
        scope === "ip"
          ? env.ZERO_EX_IP_RATE_LIMITER
          : env.ZERO_EX_TAKER_RATE_LIMITER;
      if (!binding) {
        // Production fails closed. Unit tests inject their own limiter; local
        // OpenNext development receives emulated bindings from Wrangler.
        return process.env.NODE_ENV !== "production";
      }
      const result = await binding.limit({ key });
      return result.success;
    },
  };
}
