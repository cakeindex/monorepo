import { loadRuntimeConfig } from "@/lib/zero-ex/config";
import { createQuoteHttpHandler } from "@/lib/zero-ex/http-handler";
import {
  createHttpRpcCallPort,
  createRegistryReader,
} from "@/lib/zero-ex/registry";
import {
  createRuntimeRateLimiter,
  getZeroExRuntimeEnvironment,
} from "@/lib/zero-ex/runtime-env";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const env = getZeroExRuntimeEnvironment();
  return createQuoteHttpHandler({
    env,
    loadConfig: loadRuntimeConfig,
    rateLimiter: createRuntimeRateLimiter(env),
    createRegistry: (config) =>
      createRegistryReader(createHttpRpcCallPort(config.deployment.rpcUrl)),
  })(request);
}
