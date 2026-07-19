import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { PositionExperience } from "./PositionExperience";

describe("position experience availability", () => {
  test("fails closed when verified deployment metadata is unavailable", () => {
    const html = renderToStaticMarkup(
      <PositionExperience
        availability="unavailable"
        title="Position management is not available yet"
        detail="No verified transaction adapter is mounted."
      />,
    );

    expect(html).toContain("Position management is not available yet");
    expect(html).toContain("No verified transaction adapter is mounted.");
    expect(html).not.toContain("Connect wallet");
    expect(html).not.toContain("Deposit or mint");
    expect(html).not.toContain("Withdraw or redeem");
  });
});
