import { test, expect } from "@playwright/test";
import { siteSettingsFallback } from "../../src/lib/site-settings-data";
import { lookOf } from "./support/looks";

// The page the menu calls "Client portal" (/client): a booked client's two
// doors, the gallery on Pic-Time and the project here.

test("the client page has two doors, the gallery on Pic-Time and the project, and an email for a lost link", async ({ page }) => {
  await page.goto("/client");
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { level: 1 })).toHaveText("Your photos and your project");
  await expect(main.getByText("Two places, one email address. Use the one you gave me.")).toBeVisible();
  await expect(main.getByRole("heading", { level: 2 })).toHaveText(["Your gallery", "Your project", "What clients say"]);

  const gallery = main.getByRole("link", { name: "Open your gallery", exact: true });
  await expect(gallery).toHaveAttribute("href", siteSettingsFallback.clientGalleryUrl);
  await expect(gallery).toHaveAttribute("target", "_blank");
  // Neither is the main one, so they look the same.
  expect(await lookOf(gallery)).toBe("outlined");
  const project = main.getByRole("link", { name: "Sign in to your project", exact: true });
  expect(await lookOf(project)).toBe("outlined");

  await expect(main.getByText("Can’t find your gallery link? Email me and I’ll send it again.")).toBeVisible();
  await expect(main.getByRole("link", { name: "Email me", exact: true })).toHaveAttribute(
    "href",
    `mailto:${siteSettingsFallback.contactEmail}`,
  );
  // Pic-Time opens in a tab of its own, never in a frame here.
  await expect(page.locator("iframe")).toHaveCount(0);

  await project.click();
  // A dev server may have the page to compile first.
  await expect(page).toHaveURL("/portal", { timeout: 60_000 });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in");
});
