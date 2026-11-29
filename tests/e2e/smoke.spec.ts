import { expect, test } from "@playwright/test";

test("the health check answers 200", async ({ page }) => {
  const response = await page.goto("/api/health");

  expect(response?.status()).toBe(200);
});

test("the home page's canonical link has the APP_URL origin", async ({
  page,
}) => {
  await page.goto("/");

  const link = page.locator('link[rel="canonical"]');

  await expect(link).toHaveCount(1);
  const href = await link.getAttribute("href");
  // The APP_URL that playwright.config.ts gives the build and the server.
  expect(new URL(href!).origin).toBe("http://localhost:3100");
});

test("the home page shows its heading", async ({ page }) => {
  await page.goto("/");

  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Empowered Professional Platform",
    }),
  ).toBeVisible();
});
