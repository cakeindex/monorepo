import { readFile } from "node:fs/promises";
import { describe, expect, test } from "bun:test";
import { parse, type ParseError, printParseErrorCode } from "jsonc-parser";

type WranglerConfig = {
  assets?: { binding?: string; directory?: string };
  main?: string;
  name?: string;
  routes?: Array<{ custom_domain?: boolean; pattern?: string }>;
  services?: Array<{ binding?: string; service?: string }>;
  workers_dev?: boolean;
  env?: Record<string, WranglerConfig>;
};

const parseErrors: ParseError[] = [];
const config = parse(
  await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8"),
  parseErrors,
  { allowTrailingComma: true },
) as WranglerConfig;

if (parseErrors.length > 0) {
  const messages = parseErrors.map(
    ({ error, offset }) => `${printParseErrorCode(error)} at ${offset}`,
  );
  throw new Error(`Invalid wrangler.jsonc: ${messages.join(", ")}`);
}

describe("Cloudflare production configuration", () => {
  test("keeps the public site on the production custom domain", () => {
    expect(config.name).toBe("www-cakeindex");
    expect(config.routes).toEqual([
      { pattern: "cakeindex.com", custom_domain: true },
    ]);
    expect(config.workers_dev).toBe(false);
  });

  test("targets the OpenNext worker and its required bindings", () => {
    expect(config.main).toBe(".open-next/worker.js");
    expect(config.assets).toEqual({
      directory: ".open-next/assets",
      binding: "ASSETS",
    });
    expect(config.services).toContainEqual({
      binding: "WORKER_SELF_REFERENCE",
      service: "www-cakeindex",
    });
  });

  test("publishes isolated mainnet and testnet products", () => {
    expect(config.env?.mainnet).toMatchObject({
      name: "www-cakeindex",
      routes: [{ pattern: "cakeindex.com", custom_domain: true }],
      workers_dev: false,
    });
    expect(config.env?.testnet).toMatchObject({
      name: "www-cakeindex-testnet",
      routes: [{ pattern: "testnet.cakeindex.com", custom_domain: true }],
      workers_dev: false,
    });
    expect(config.env?.testnet?.services).toContainEqual({
      binding: "WORKER_SELF_REFERENCE",
      service: "www-cakeindex-testnet",
    });
  });
});
