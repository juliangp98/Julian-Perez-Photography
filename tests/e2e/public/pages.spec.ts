import type { Locator, Page } from "@playwright/test";
import type { SiteSettings } from "../../../src/lib/types";
import { expectTall } from "../support/looks";
import { publicStudio } from "./support/studio";
import { test, expect } from "./support/test";

// How About, Inquire, Book, Common questions and the journal stand on a
// computer's screen and a phone's. What they draw from Studio is in
// studio-pages.spec.ts, and what the inquiry form does with its answers in
// ../inquire.spec.ts.

// As Studio has them. One call's address there isn't the code's.
const { calls, contactEmail } = publicStudio().find((doc) => doc._id === "siteSettings") as unknown as SiteSettings;

const box = async (part: Locator) => (await part.boundingBox())!;
const main = (page: Page) => page.getByRole("main");

test("About has the portrait beside the words, tall, and above them on a phone", async ({ page, isMobile }) => {
  await page.goto("/about");
  const portrait = await box(main(page).locator("img"));
  const title = await box(main(page).getByRole("heading", { level: 1 }));
  const words = await box(main(page).getByText("the missing piece: storytelling"));
  expect(portrait.height / portrait.width).toBeCloseTo(5 / 4, 1);
  if (isMobile) {
    expect(portrait.width).toBe(page.viewportSize()!.width - 48);
    expect(title.y).toBeGreaterThan(portrait.y + portrait.height);
    return;
  }
  expect(title.x).toBeGreaterThan(portrait.x + portrait.width);
  // Room for a line of words that reads well, and not the third they once had.
  expect(words.width).toBeGreaterThan(500);
  expect(words.x).toBe(title.x);
});

test("Inquire has the form beside the words, and on a phone its first question is on the first screen", async ({ page, isMobile }) => {
  await page.goto("/inquire");
  const name = await box(page.locator("#inq-name"));
  const send = page.getByRole("button", { name: "Send to Julian", exact: true });
  const ways = page.getByRole("navigation", { name: "Other ways to start" });
  if (isMobile) {
    expect(name.y + name.height).toBeLessThan(page.viewportSize()!.height / 2);
    expect((await box(send)).width).toBe(page.viewportSize()!.width - 48);
    // They come once the form is done.
    expect((await box(ways)).y).toBeGreaterThan((await box(send)).y);
  } else {
    const title = await box(main(page).getByRole("heading", { level: 1 }));
    expect(name.x).toBeGreaterThan(title.x + title.width);
    expect((await box(ways)).x).toBe(title.x);
    expect((await box(ways)).y).toBeLessThan((await box(send)).y);
  }
  const links = ways.getByRole("link");
  await expect(links).toHaveText([/^Schedule a discovery call/, /^Fill in your questionnaire/, /^Email me/]);
  await expect(links.nth(0)).toHaveAttribute("href", calls.discoveryCall.url);
  await expect(links.nth(0)).toHaveAttribute("target", "_blank");
  await expect(links.nth(1)).toHaveAttribute("href", "/questionnaire");
  await expect(links.nth(2)).toHaveAttribute("href", `mailto:${contactEmail}`);
  await expect(links.nth(2)).not.toHaveAttribute("target");
});

test("Inquire and Client portal show three reviews, one on a phone, and the way to all of them", async ({ page, isMobile }) => {
  for (const path of ["/inquire", "/client"]) {
    await page.goto(path);
    const reviews = page.locator("section").filter({ has: page.getByRole("heading", { name: "What clients say", exact: true }) }).last();
    await expect(reviews.locator("figure:visible"), path).toHaveCount(isMobile ? 1 : 3);
    await expect(reviews.getByRole("link", { name: "All reviews on Google", exact: true }), path).toBeVisible();
  }
});

test("each call on Book is a link of its own to Square, in a new tab, and the page asks Square for nothing", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (request) => {
    if (/squareup|squarecdn/.test(new URL(request.url()).hostname)) asked.push(request.url());
  });
  await page.goto("/book");
  const links = page.getByRole("navigation", { name: "Calls to book" }).getByRole("link");
  await expect(links).toHaveText([/^Discovery call/, /^Planning call/, /^Wedding timeline call/, /^Venue walkthrough/]);
  // The one that costs something says so before Square does, and only it.
  await expect(links.filter({ hasText: "$" })).toHaveText([/^Venue walkthrough.*Optional, \$100\./]);
  const to = [calls.discoveryCall, calls.planningCall, calls.weddingTimelineCall, calls.venueWalkthrough].map(({ url }) => url);
  expect(new Set(to).size).toBe(4);
  for (const [i, url] of to.entries()) {
    await expect(links.nth(i)).toHaveAttribute("href", url);
    await expect(links.nth(i)).toHaveAttribute("target", "_blank");
    await expectTall(links.nth(i));
  }
  // In a frame Square's page has no times, and its every press opens a tab.
  await expect(page.locator("iframe")).toHaveCount(0);
  expect(asked).toEqual([]);
});

test("Common questions is filtered by Studio's groups, in one row of words or on a phone from a list, with one by service under either", async ({ page, isMobile }) => {
  await page.goto("/faq");
  const words = page.getByRole("group", { name: "Show", exact: true });
  const list = page.getByRole("combobox", { name: "Show", exact: true });
  const service = page.getByRole("combobox", { name: "Service", exact: true });
  const groups = main(page).getByRole("heading", { level: 2 });
  const count = main(page).getByText(/^\d+ questions?$/);
  await expect(words).toBeVisible({ visible: !isMobile });
  await expect(list).toBeVisible({ visible: isMobile });
  await expect(service).toHaveCount(0);
  await expect(groups.first()).toHaveText("General");
  const all = parseInt(await count.innerText());

  // By Studio's names and in its order, the one it renamed among them.
  const groupNames = ["General", "Weddings & Couples", "Personal & Pro Portraits", "Family & Life Events", "Business & Shows"];
  if (isMobile) await expect(list.getByRole("option")).toHaveText(["All questions", ...groupNames]);
  else {
    const buttons = words.getByRole("button");
    await expect(buttons).toHaveText(["All", ...groupNames]);
    const tops = await buttons.evaluateAll((all) => all.map((button) => Math.round(button.getBoundingClientRect().top)));
    expect(new Set(tops).size, "one row").toBe(1);
  }

  const pick = async () => {
    if (isMobile) await list.selectOption({ label: "Weddings & Couples" });
    else await words.getByRole("button", { name: "Weddings & Couples", exact: true }).click();
  };
  // Nothing answers before the page runs its scripts.
  await expect(async () => {
    await pick();
    await expect(service).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await expect(groups.first()).toHaveText("Weddings");
  const some = parseInt(await count.innerText());
  expect(some).toBeLessThan(all);

  await service.selectOption({ label: "Wedding Films" });
  await expect(groups.first()).toHaveText("Wedding Films");
  expect(parseInt(await count.innerText())).toBeLessThan(some);

  // The two filters are one: what's picked in either shows in the other.
  await page.setViewportSize(isMobile ? { width: 1300, height: 800 } : { width: 390, height: 800 });
  if (isMobile) await expect(words.getByRole("button", { name: "Weddings & Couples", exact: true })).toHaveAttribute("aria-pressed", "true");
  else await expect(list).toHaveValue("weddings-couples");
});

test("a question opens to its answer and the way to its service's prices", async ({ page }) => {
  await page.goto("/faq");
  const row = page.locator("details").filter({ hasText: "Do you include a second photographer for weddings?" });
  const more = row.getByRole("link", { name: /^View Weddings details & pricing/ });
  await expect(more).toBeHidden();
  await expectTall(row.locator("summary"));
  await row.locator("summary").click();
  await expect(more).toBeVisible();
  await expect(more).toHaveAttribute("href", "/services/weddings");
});

test("the journal has its newest post large and the rest as tiles, and a post reads in one column", async ({ page, isMobile }) => {
  await page.goto("/journal");
  const covers = main(page).locator("a img");
  await expect(covers).toHaveCount(4);
  const [newest, ...rest] = await Promise.all((await covers.all()).map((cover) => box(cover.locator("xpath=.."))));
  expect(newest.width / newest.height).toBeCloseTo(3 / 2, 1);
  for (const tile of rest) {
    expect(tile.width / tile.height).toBeCloseTo(4 / 3, 1);
    expect(tile.y).toBeGreaterThan(newest.y + newest.height);
    if (!isMobile) expect(tile.width).toBeLessThan(newest.width * 0.6);
  }

  await main(page).getByRole("link", { name: /A Barn in June/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("A Barn in June");
  const text = await box(page.getByText("Robin and Sage planned the whole day"));
  expect(text.width).toBeLessThanOrEqual(680);
  expect(text.width).toBeGreaterThan(isMobile ? 330 : 670);
  // In the middle of the page, on a screen with room to spare.
  expect(Math.abs(text.x + text.width / 2 - page.viewportSize()!.width / 2)).toBeLessThanOrEqual(8);
  // Three others, two on a tablet so no third stands alone, and one on a phone.
  const more = page.locator("section").filter({ has: page.getByRole("heading", { name: "More stories", exact: true }) });
  const others = more.getByRole("heading", { level: 3 }).filter({ visible: true });
  await expect(others).toHaveCount(isMobile ? 1 : 3);
  if (!isMobile) {
    await page.setViewportSize({ width: 768, height: 1024 });
    await expect(others).toHaveCount(2);
    // There the words line up with the title.
    const title = await box(page.getByRole("heading", { level: 1 }));
    expect((await box(page.getByText("Robin and Sage planned the whole day"))).x).toBe(title.x);
  }
  await expect(more.getByRole("link", { name: "All posts", exact: true })).toHaveAttribute("href", "/journal");
});
