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

// The block that closes a page (components/marketing/ClosingBlock) has the three
// places a visitor may want after it. Where it leads itself has none: the
// inquiry form, and the page before a client's gallery and project.
const NEXT = {
  "/about": ["/portfolio", "/services", "/questionnaire"],
  "/book": ["/services", "/questionnaire", "/faq"],
  "/faq": ["/services", "/portfolio", "/questionnaire"],
  "/journal": ["/services", "/questionnaire", "/faq"],
};

test("About, Book, Common questions and the journal end with one invitation and three places to go", async ({ page }) => {
  const places = page.getByRole("navigation", { name: "Where to next" }).getByRole("link");
  const main = page.getByRole("main");
  for (const [path, next] of Object.entries(NEXT)) {
    await page.goto(path);
    await expect(main.getByRole("heading", { name: "Tell me what you’re planning." }), path).toBeVisible();
    await expect(main.getByRole("link", { name: "Start an inquiry", exact: true }), path).toHaveAttribute("href", "/inquire");
    expect(await places.evaluateAll((links) => links.map((link) => link.getAttribute("href"))), path).toEqual(next);
  }
  for (const path of ["/inquire", "/client"]) {
    await page.goto(path);
    await expect(main.getByRole("heading", { level: 1 }), path).toBeVisible();
    await expect(places, path).toHaveCount(0);
  }
});

test("an address with no page says so, and offers home and the four places most people want", async ({ page }) => {
  for (const path of ["/no-such-page", "/journal/no-such-post"]) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(404);
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { level: 1 }), path).toHaveText("This page wandered off.");
    await expect(main.getByRole("link", { name: "Go to the home page", exact: true }), path).toHaveAttribute("href", "/");
    const places = main.getByRole("navigation", { name: "Where to next" }).getByRole("link");
    // The journal is among them while it has a post (public/publishing.spec.ts).
    expect(await places.evaluateAll((links) => links.map((link) => link.getAttribute("href"))), path).toEqual([
      "/portfolio",
      "/services",
      "/faq",
      "/client",
    ]);
  }
});
