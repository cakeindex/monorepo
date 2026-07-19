import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/experimental-ct-react";

import { UiSmokeStory } from "./ui-smoke.story";

test("matches the desktop, mobile, and dark visual baselines", async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const desktop = await mount(<UiSmokeStory theme="light" />);
  await expect(desktop).toHaveScreenshot("ui-desktop-light.png");
  await desktop.unmount();

  await page.setViewportSize({ width: 390, height: 844 });
  const mobile = await mount(<UiSmokeStory theme="light" />);
  await expect(mobile).toHaveScreenshot("ui-mobile-light.png");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await mobile.unmount();

  await page.setViewportSize({ width: 1440, height: 1000 });
  const dark = await mount(<UiSmokeStory theme="dark" />);
  await expect(dark).toHaveScreenshot("ui-desktop-dark.png");
});

test("provides labelled controls and keyboard-safe disclosure", async ({
  mount,
  page,
}) => {
  await mount(<UiSmokeStory />);

  await expect(page.getByLabel("Notification email")).toHaveAttribute(
    "aria-invalid",
    "true",
  );

  const slider = page.getByRole("slider", { name: "Models allocation" });
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuenow", "41");

  const firstTrigger = page.getByRole("button", {
    name: "How are targets resolved?",
  });
  await firstTrigger.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByText("Public constraints normalize the crowd signal"),
  ).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(
    page.getByRole("button", { name: "How is execution verified?" }),
  ).toBeFocused();

  const dialogTrigger = page.getByRole("button", { name: "Open dialog" });
  await dialogTrigger.click();
  await expect(page.getByRole("dialog")).toContainText(
    "Confirm target allocation",
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(dialogTrigger).toBeFocused();

  await page.getByRole("button", { name: "Show toast" }).click();
  await expect(page.getByText("Preview saved")).toBeVisible();
  await expect(page.getByText("Preview settings saved locally.")).toBeVisible();
});

test("has no automated WCAG A or AA violations", async ({ mount, page }) => {
  await mount(<UiSmokeStory />);

  const results = await new AxeBuilder({ page })
    .include('[data-testid="ui-smoke"]')
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();

  expect(results.violations).toEqual([]);
});

test("honors reduced motion preferences", async ({ mount, page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mount(<UiSmokeStory />);

  const duration = await page
    .locator('[data-slot="skeleton"]')
    .first()
    .evaluate((element) => getComputedStyle(element).animationDuration);

  expect(Number.parseFloat(duration)).toBeLessThanOrEqual(0.00001);
});
