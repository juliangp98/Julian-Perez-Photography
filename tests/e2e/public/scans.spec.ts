import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { test, expect } from "./support/test";
import { openUnfolded, publicPaths } from "./support/pages";
import { openAt, slide, viewerOn } from "./support/viewer";
import { chatOn, openChat } from "../support/chat";
import { LISTS, openPhoneMenu, pointAtList } from "../support/menu";

// Accessibility scans of every public page, at a desktop's size and a phone's:
// the WCAG A and AA rules, color contrast among them, and `heading-order` (no
// heading skips a level), which those leave out. The signed-in pages are
// scanned in tests/e2e/a11y.spec.ts.
//
// axe can't judge words over a photo or a gradient. It reports them as "can't
// tell", which passes here. The menu and the headline over Home's photo are read
// in home.spec.ts, and a film's words need looking at. That those stand in front
// of their shade is checked in films.spec.ts.

// Somebody else's pages in a frame: the booking calendar, and YouTube's player
// once a film is open.
const FRAMED = ["/book", "/portfolio/wedding-films"];

// What a scan finds that is known and waits for its own fix, one page and one
// rule to a line. Nothing is turned off for every page.
const KNOWN: { path: string; rule: string; why: string }[] = [];

async function problems(page: Page, path: string) {
  let scan = new AxeBuilder({ page }).options({
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] },
    rules: { "heading-order": { enabled: true } },
  });
  if (FRAMED.includes(path)) scan = scan.exclude("iframe");
  const { violations } = await scan.analyze();
  return violations
    .filter(({ id }) => !KNOWN.some((known) => known.path === path && known.rule === id))
    .flatMap(({ id, nodes }) => nodes.map((node) => `${id} at ${node.target.join(" ")}: ${node.failureSummary}`));
}

for (const path of [...publicPaths(), "/questionnaire/wedding-films"]) {
  test(`${path} has no violations`, async ({ page }) => {
    await openUnfolded(page, path);
    expect(await problems(page, path)).toEqual([]);
  });
}

test("the menu has none while it's open: the phone's, and each of the computer's lists", async ({ page, isMobile }) => {
  await openUnfolded(page, "/about");
  if (isMobile) {
    await openPhoneMenu(page);
    return expect(await problems(page, "/about")).toEqual([]);
  }
  for (const name of LISTS) {
    await pointAtList(page, name);
    expect(await problems(page, "/about"), name).toEqual([]);
  }
});

test("a gallery has none with Skip the photos over its first one", async ({ page }) => {
  await openUnfolded(page, "/portfolio/weddings");
  await page.getByRole("link", { name: "Skip the photos", exact: true }).focus();
  expect(await problems(page, "/portfolio/weddings")).toEqual([]);
});

for (const [what, path, tile, shown] of [
  ["photo", "/portfolio/weddings", "Open photo 1 of 5", "1 of 5"],
  ["film", "/portfolio/wedding-films", "Play the film: A Day in June", "A Day in June"],
]) {
  test(`an open ${what} has none`, async ({ page }) => {
    await openUnfolded(page, path);
    await openAt(page, page.getByRole("main").getByRole("button", { name: tile }));
    await expect(slide(page, shown)).toBeInViewport();
    // Read once it has faded in, since a scan in between reads paler words.
    await expect(viewerOn(page)).toHaveCSS("opacity", "1");
    expect(await problems(page, path)).toEqual([]);
  });
}

test("the open chat has none, empty, answered and unanswered, nor does /faq with the same conversation", async ({ page }) => {
  // The first question gets a reply long enough to scroll, the next none.
  let asked = 0;
  await page.route("**/api/concierge", (route) =>
    asked++ ? route.abort() : route.fulfill({ json: { ok: true, reply: "Every wedding has an online gallery.\n".repeat(30) } }),
  );
  const { log, box, tryAgain } = chatOn(page);
  await page.goto("/portfolio");
  await openChat(page);
  expect(await problems(page, "/portfolio")).toEqual([]);

  await box.fill("What's included in a wedding?");
  await box.press("Enter");
  await expect(log).toContainText("Every wedding has an online gallery.");
  expect(await problems(page, "/portfolio")).toEqual([]);

  await box.fill("How do I book?");
  await box.press("Enter");
  await expect(tryAgain).toBeVisible();
  expect(await problems(page, "/portfolio")).toEqual([]);

  await page.goto("/faq");
  await expect(tryAgain).toBeVisible();
  expect(await problems(page, "/faq")).toEqual([]);
});

test("a service's packages stand under a heading: their groups', or Packages where they have none", async ({ page }) => {
  const heading = (name: string) => page.getByRole("heading", { name, level: 2, exact: true });
  await page.goto("/services/maternity");
  await expect(heading("Packages")).toBeVisible();
  await expect(heading("Bundles")).toBeVisible();
  await page.goto("/services/wedding-films");
  await expect(page.getByRole("heading", { level: 3 }).first()).toBeVisible();
  await expect(heading("Packages")).toHaveCount(0);
});
