import { test, expect } from "@playwright/test";

// The top-level Portfolio and Services index pages connect to each other:
// Portfolio by the places beside the block that closes it, and Services by the
// section sub-nav (tab-style links above the page title).
test("portfolio index links to services from its closing block", async ({
  page,
}) => {
  await page.goto("/portfolio");
  const link = page
    .getByRole("navigation", { name: "Where to next" })
    .getByRole("link", { name: /^Services and pricing/ });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", "/services");
});

test("services index links to portfolio via the section nav", async ({
  page,
}) => {
  await page.goto("/services");
  const link = page
    .getByRole("navigation", { name: "Section" })
    .getByRole("link", { name: "Portfolio", exact: true });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", "/portfolio");
});
