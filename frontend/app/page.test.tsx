import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import Home from "@/app/page";

describe("public landing page", () => {
  it("renders without any Privy or wallet provider", () => {
    render(<Home />);

    expect(
      screen.getByRole("heading", { name: /the index for the ai 5-layer cake/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /open wallet access/i })).toHaveAttribute(
      "href",
      "/wallet",
    );
  });
});
