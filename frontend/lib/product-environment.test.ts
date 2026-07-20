import { describe, expect, test } from "bun:test";

import { getProductEnvironment } from "./product-environment";

describe("product environment", () => {
  test("isolates the non-indexable testnet origin", () => {
    expect(
      getProductEnvironment({
        NEXT_PUBLIC_HYPEREVM_NETWORK: "testnet",
        NEXT_PUBLIC_APP_URL: "https://testnet.cakeindex.com",
      }),
    ).toEqual({
      network: "testnet",
      siteUrl: "https://testnet.cakeindex.com",
      indexable: false,
    });
  });

  test("uses the canonical indexable mainnet origin", () => {
    expect(
      getProductEnvironment({
        NEXT_PUBLIC_HYPEREVM_NETWORK: "mainnet",
      }),
    ).toEqual({
      network: "mainnet",
      siteUrl: "https://cakeindex.com",
      indexable: true,
    });
  });

  test("rejects an unsafe public origin", () => {
    expect(() =>
      getProductEnvironment({
        NEXT_PUBLIC_HYPEREVM_NETWORK: "testnet",
        NEXT_PUBLIC_APP_URL: "http://user:secret@example.com/path?x=1",
      }),
    ).toThrow("credential-free HTTPS origin");
  });
});
