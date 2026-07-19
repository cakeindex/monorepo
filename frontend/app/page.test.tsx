import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import Home from "@/app/page";

describe("public landing page", () => {
  it("renders the authoritative marketing surface without wallet providers", () => {
    render(<Home />);

    expect(
      screen.getByRole("heading", {
        level: 1,
        name: /the crowd-powered ai five layer cake index/i,
      }),
    ).toBeInTheDocument();

    const appLinks = screen.getAllByRole("link", { name: /enter app/i });
    expect(appLinks.length).toBeGreaterThan(0);
    for (const link of appLinks) expect(link).toHaveAttribute("href", "/buy");

    expect(
      screen.getByRole("link", { name: /explore index analytics/i }),
    ).toHaveAttribute("href", "/yield");
  });

  it("does not render site navigation; the global layout owns the header", () => {
    render(<Home />);

    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    expect(screen.queryByRole("banner")).not.toBeInTheDocument();
  });
});
