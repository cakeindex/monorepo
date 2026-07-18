import { describe, expect, test } from "bun:test";

import { portfolioQueryKey } from "./query";
import { TEST_ACCOUNT } from "@/test/fixtures";

describe("portfolio query keys", () => {
  test("isolate cache entries by chain, release, and account", () => {
    const key = portfolioQueryKey({
      chainId: 999,
      deploymentRelease: "v1",
      account: TEST_ACCOUNT,
    });
    expect(key).toEqual([
      "portfolio-snapshot",
      999,
      "v1",
      TEST_ACCOUNT.toLowerCase(),
    ]);
    expect(
      portfolioQueryKey({
        chainId: 998,
        deploymentRelease: "v1",
        account: TEST_ACCOUNT,
      }),
    ).not.toEqual(key);
  });
});
