import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  calculatePercentageChangeBps,
  formatBasisPoints,
  formatFixed,
  formatPercentageChange,
  formatUsdc6,
  formatUsdc6Currency,
  parseDecimalString,
} from "./format";

describe("fixed-point snapshot formatting", () => {
  it("formats six-decimal values without floating-point precision loss", () => {
    assert.equal(formatUsdc6("1234567"), "1.23");
    assert.equal(formatUsdc6("1235000"), "1.24");
    assert.equal(formatUsdc6("-1234567"), "-1.23");
    assert.equal(
      formatUsdc6("123456789012345678901234567890"),
      "123,456,789,012,345,678,901,234.57",
    );
    assert.equal(
      formatUsdc6("1000001", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 6,
      }),
      "1.000001",
    );
    assert.equal(formatUsdc6Currency("-1234567"), "-$1.23");
    assert.equal(
      formatUsdc6Currency("1234567", { signDisplay: "exceptZero" }),
      "+$1.23",
    );
    assert.equal(
      formatUsdc6Currency("0", { signDisplay: "always" }),
      "+$0.00",
    );
    assert.equal(formatUsdc6Currency("-1"), "$0.00");
  });

  it("never renders negative zero after rounding", () => {
    assert.equal(formatUsdc6("-1"), "0.00");
    assert.equal(formatFixed(-4n, 3, { maximumFractionDigits: 2 }), "0");
    assert.equal(formatBasisPoints(0n), "0.00%");
  });

  it("formats profit, loss, and unchanged values with an unambiguous sign", () => {
    assert.equal(formatBasisPoints("250"), "+2.50%");
    assert.equal(formatBasisPoints("-1250"), "-12.50%");
    assert.equal(formatBasisPoints("0"), "0.00%");

    assert.equal(
      formatPercentageChange("100000000", "125000000"),
      "+25.00%",
    );
    assert.equal(
      formatPercentageChange("100000000", "75000000"),
      "-25.00%",
    );
    assert.equal(
      formatPercentageChange("100000000", "100000000"),
      "0.00%",
    );
  });

  it("handles zero supply and changes smaller than one basis point", () => {
    assert.equal(calculatePercentageChangeBps("0", "1000000"), null);
    assert.equal(formatPercentageChange(null, "1000000"), null);
    assert.equal(
      formatPercentageChange(
        "1000000000000000000000000",
        "999999999999999999999999",
      ),
      "0.00%",
    );
  });

  it("rejects non-canonical decimal integers", () => {
    assert.throws(() => parseDecimalString("1.5"), TypeError);
    assert.throws(() => parseDecimalString("01"), TypeError);
    assert.throws(() => parseDecimalString("+1"), TypeError);
  });
});
