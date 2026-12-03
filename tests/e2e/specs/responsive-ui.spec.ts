import { expect, test, type Locator, type Page } from "@playwright/test";

async function fitsWidth(region: Locator): Promise<void> {
  expect(await region.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
}

async function resize(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  // Wait for the game to apply its display metrics before targeting a control on the resized layout.
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
}

const viewports = [
  [1250, 560],
  [320, 568],
  [844, 390],
  [768, 1024],
  [2560, 1440],
  [1366, 768],
] as const;

async function sweep(page: Page, name: string, check: (height: number) => Promise<void>): Promise<void> {
  for (const [width, height] of viewports) {
    await test.step(`${name} at ${width} x ${height}`, async () => {
      await resize(page, width, height);
      await check(height);
    });
  }
}

test("title actions and handbook content stay reachable when the viewport changes", async ({ page }) => {
  test.setTimeout(360_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/?title=1");
  const title = page.getByTestId("title-screen");
  await expect(title).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  const scrollArea = title.locator("footer").locator("..");
  await sweep(page, "Main menu", async (height) => {
    await fitsWidth(scrollArea);
    const column = title.locator("header").first().locator("..");
    expect(await column.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    if (height >= 550) await expect(page.getByTestId("title-credits")).toBeInViewport({ ratio: 1 });
  });
  await page.getByTestId("title-howto").click();
  const dialog = page.getByTestId("menu-handbook");
  const body = dialog.getByRole("tablist").locator("..");
  await sweep(page, "Handbook", async () => {
    await expect(dialog).toBeInViewport({ ratio: 1 });
    await fitsWidth(body);
    await dialog.locator('[data-testid^="handbook-chapter-"]').last().click();
    const toggle = dialog.getByTestId("handbook-induction-toggle");
    await toggle.click();
    const buttonBox = await toggle.boundingBox();
    const footerBox = await dialog.locator("footer").boundingBox();
    expect(buttonBox!.y + buttonBox!.height).toBeLessThanOrEqual(footerBox!.y + 1);
  });
  await dialog.getByTestId("handbook-tab-achievements").click();
  await fitsWidth(body);
  await dialog.getByTestId("handbook-tab-log").click();
  await dialog.locator("header button").click();
  await expect(dialog).toBeHidden();
  await page.getByTestId("title-play").click();
  await expect(page.getByTestId("title-solo")).toBeVisible();
  await sweep(page, "Mode choice", () => fitsWidth(scrollArea));
  await page.getByTestId("title-back").click();
  await page.getByTestId("title-credits").click();
  await expect(page.getByTestId("title-back")).toBeVisible();
  await sweep(page, "Credits", () => fitsWidth(scrollArea));
  await page.getByTestId("title-back").click();
  await page.getByTestId("title-settings").click();
  const settings = page.getByTestId("menu-settings");
  await settings.getByTestId("settings-remap").click();
  await sweep(page, "Controls", async () => {
    await expect(settings).toBeInViewport({ ratio: 1 });
    await fitsWidth(settings.getByTestId("controls-screen"));
  });
  await settings.getByTestId("controls-back").click();
  await settings.locator("header button").click();
  await expect(settings).toBeHidden();
});
test("Crew orders and permissions fit their rows on short and narrow screens", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1250, height: 560 });
  await page.goto("/?title=0");
  await page.getByRole("button", { name: "Shift menu", exact: true }).click({ timeout: 60_000 });
  await page.getByTestId("social-open").click();
  const roster = page.getByTestId("social-panel");
  for (const [width, height] of [
    [1250, 560],
    [320, 568],
    [844, 390],
    [1920, 1080],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(roster).toBeInViewport({ ratio: 1 });
    await fitsWidth(roster.locator(":scope > *").first());
    const controls = roster.getByTestId("social-orders").getByRole("button").or(roster.getByRole("switch"));
    expect(await controls.count()).toBeGreaterThan(2);
    for (const control of await controls.all()) {
      await control.scrollIntoViewIfNeeded();
      expect(
        await control.evaluate((el) => {
          const button = el.getBoundingClientRect();
          const row = el.closest('[data-testid="social-orders"]') ?? el.parentElement!;
          const bounds = row.getBoundingClientRect();
          return (
            button.top >= bounds.top - 1 &&
            button.bottom <= bounds.bottom + 1 &&
            button.left >= bounds.left - 1 &&
            button.right <= bounds.right + 1
          );
        }),
      ).toBe(true);
    }
  }
  await roster.getByTestId("social-close").click();
  await expect(roster).toBeHidden();
});
