import type { Page } from "@playwright/test";
import { services } from "../../../src/lib/services-data";
import type { ServiceCategory } from "../../../src/lib/types";
import { expectLandsUnderMenu } from "../support/menu";
import { structured } from "../support/structured-data";
import { slugOf } from "../support/studio-docs";
import { publicStudio } from "./support/studio";
import { test, expect } from "./support/test";

// A service's page from top to bottom, with Studio's own words: where each part
// stands, the questions over the packages and where they lead, and where the
// page leads next. Which questions are left out is in ../service-guides.spec.ts,
// and how the package cards line up in packages.spec.ts.

const partOf = (page: Page, title: string) =>
  page.getByRole("main").locator("section section, section > div").filter({ has: page.getByRole("heading", { level: 2, name: title, exact: true }) }).last();
const more = (page: Page) => partOf(page, "Planning something more?");
const hrefs = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name })
    .getByRole("link")
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")));

test("a page goes from its name to the questions, the packages, their note, the add-ons beside the common questions, and the way on", async ({ page, isMobile }) => {
  await page.goto("/services/weddings");
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { level: 1 })).toHaveText("Weddings");
  await expect(main.getByRole("heading", { level: 2 })).toHaveText([
    "Planning something more?",
    "Packages",
    "Add-ons",
    "Common questions",
    "Tell me what you’re planning.",
  ]);
  const weddings = services.find((s) => s.slug === "weddings")!;
  await expect(partOf(page, "Packages")).toContainText(weddings.packagesNote!);
  // The small line about prices comes under them and over the add-ons.
  const top = async (text: string) => (await main.getByText(text, { exact: true }).first().boundingBox())!.y;
  const note = await top(weddings.pricingNote!);
  expect(note).toBeGreaterThan(await top("Vow Renewal & Anniversary"));
  expect(note).toBeLessThan(await top("Add-ons"));

  const [addOns, questions] = [(await partOf(page, "Add-ons").boundingBox())!, (await partOf(page, "Common questions").boundingBox())!];
  if (isMobile) expect(questions.y).toBeGreaterThan(addOns.y + addOns.height);
  else {
    expect(questions.y).toBe(addOns.y);
    expect(questions.x).toBeGreaterThan(addOns.x + addOns.width);
  }
});

test("the opening words read down one column and then the next, and no paragraph is split", async ({ page, isMobile }) => {
  await page.goto("/services/weddings");
  const { intro } = services.find((s) => s.slug === "weddings")!;
  const boxes = await Promise.all(
    intro!.map(async (words) => {
      const p = page.getByText(words, { exact: true });
      expect(await p.evaluate((el) => el.getClientRects().length), words).toBe(1);
      return (await p.boundingBox())!;
    }),
  );
  const columns = [...new Set(boxes.map((box) => Math.round(box.x)))];
  expect(columns).toHaveLength(isMobile ? 1 : 2);
  // Never back to the first column, and down each.
  boxes.slice(1).forEach((box, i) => {
    expect(box.x).toBeGreaterThanOrEqual(boxes[i].x);
    if (box.x === boxes[i].x) expect(box.y).toBeGreaterThan(boxes[i].y);
  });
});

test("everything Julian wrote for a service is on its page", async ({ request, isMobile }) => {
  test.skip(isMobile, "the same at every size");
  const plain = (html: string) =>
    html
      .replace(/<script\b[\s\S]*?<\/script>/g, " ")
      .replace(/<[^>]+>/g, "")
      .replace(/&#x27;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, "&");
  // As the stand-in Studio holds it, where a few differ from the code's.
  type Held = Omit<ServiceCategory, "slug"> & { hidden?: boolean };
  const held = publicStudio().filter((doc) => doc._type === "serviceCategory" && !doc.hidden);
  expect(held.length).toBeGreaterThan(10);
  for (const doc of held) {
    const slug = slugOf(doc)!;
    const s = doc as unknown as Held;
    const words = plain(await (await request.get(`/services/${slug}`)).text());
    const unlinked = (text?: string) => text?.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
    // The question that leads to the hidden service is left off.
    const guides = (s.guides ?? []).filter(({ question }) => question !== "Bringing the dog?");
    const written = [
      s.title,
      s.tagline,
      s.description,
      ...(s.intro ?? []),
      s.packagesNote,
      ...guides.flatMap((g) => [g.question, g.line]),
      s.guides?.length ? undefined : unlinked(s.comboNote),
      unlinked(s.pricingNote),
      ...s.packages.flatMap((p) => [p.name, p.tagline, p.price, p.priceNote, p.duration, p.crewSize, p.honestyNote, ...p.inclusions]),
      ...(s.addOns ?? []).flatMap((a) => [a.name, a.price, a.description]),
      ...(s.faqs ?? []).flatMap((f) => [f.question, f.answer]),
    ];
    for (const text of written) if (text) expect(words, slug).toContain(text);
  }
});

// ── The questions over the packages ──

test("each question has an answer and one link, by the name of where it goes", async ({ page }) => {
  await page.goto("/services/weddings");
  await expect(more(page).getByRole("heading", { level: 3 })).toHaveText([
    "Want an engagement session too?",
    "Renewing your vows?",
    "Want a wedding film too?",
  ]);
  const links = more(page).getByRole("link");
  await expect(links).toHaveText([/^Engagements & Couples/, /^Vow Renewal & Anniversary/, /^Wedding Films/]);
  expect(await links.evaluateAll((all) => all.map((link) => link.getAttribute("href")))).toEqual([
    "/services/engagements-couples",
    "#package-vow-renewal-anniversary",
    "/services/wedding-films",
  ]);
  for (const { line } of services.find((s) => s.slug === "weddings")!.guides!) await expect(more(page)).toContainText(line);
});

test("a service with none yet has its older note there, its link with it, and one whose only question leads to a hidden service has neither", async ({ page }) => {
  await page.goto("/services/engagements-couples");
  await expect(more(page)).toContainText("Booking a wedding? Some wedding packages include an engagement session.");
  await expect(more(page).getByRole("link", { name: "wedding packages", exact: true })).toHaveAttribute("href", "/services/weddings");
  await expect(more(page).getByRole("heading", { level: 3 })).toHaveCount(0);

  await page.goto("/services/portraiture");
  await expect(page.getByRole("heading", { name: "Packages", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Planning something more?" })).toHaveCount(0);
  await expect(page.getByText("Bringing the dog?")).toHaveCount(0);
  // It has an older note in Studio, which the question keeps away.
  await expect(page.getByText("Old words about portraits.")).toHaveCount(0);

  await page.goto("/services/real-estate");
  await expect(more(page).getByRole("heading", { level: 3 })).toHaveText(["Selling at dusk?"]);
  await expect(more(page).getByRole("link")).toHaveText(/^Listing \+ Twilight/);
});

for (const how of ["a press", "the keyboard"]) {
  test(`a link to a package brings its card up to the menu, with the focus on it, by ${how}`, async ({ page }) => {
    await page.goto("/services/weddings");
    const link = more(page).getByRole("link", { name: "Vow Renewal & Anniversary" });
    const card = page.locator("#package-vow-renewal-anniversary");
    await expect(card.getByRole("heading")).toHaveText("Vow Renewal & Anniversary");
    if (how === "a press") await link.click();
    else {
      await link.focus();
      await page.keyboard.press("Enter");
    }
    await expect(card).toBeFocused();
    await expectLandsUnderMenu(page, card);
  });
}

test("after a link to a package, Back from the next page brings this one again", async ({ page }) => {
  await page.goto("/services/weddings");
  await more(page).getByRole("link", { name: "Vow Renewal & Anniversary" }).click();
  await expect(page.locator("#package-vow-renewal-anniversary")).toBeFocused();
  await more(page).getByRole("link", { name: "Wedding Films" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Wedding Films", { timeout: 60_000 });
  await page.goBack();
  await expect(page).toHaveURL(/\/services\/weddings(#package-vow-renewal-anniversary)?$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Weddings");
});

test("add-ons alone take the row, and so do the common questions", async ({ page }) => {
  for (const [slug, alone, missing] of [
    ["portraiture", "Add-ons", "Common questions"],
    ["real-estate", "Common questions", "Add-ons"],
  ] as const) {
    await page.goto(`/services/${slug}`);
    await expect(page.getByRole("heading", { name: alone, exact: true }), slug).toBeVisible();
    await expect(page.getByRole("main").getByRole("heading", { level: 2, name: missing, exact: true }), slug).toHaveCount(0);
    const [row, cards] = [(await partOf(page, alone).boundingBox())!, (await partOf(page, "Packages").boundingBox())!];
    expect(Math.round(row.width), slug).toBe(Math.round(cards.width));
  }
});

// ── The way on ──

test("Inquire stands beside the name, with the gallery once it has work in it", async ({ page }) => {
  const header = page.getByRole("main").getByRole("banner").or(page.locator("main header"));
  for (const [slug, gallery] of [
    ["weddings", ["See the gallery", "/portfolio/weddings"]],
    ["wedding-films", ["See the films", "/portfolio/wedding-films"]],
    ["real-estate", null],
  ] as const) {
    await page.goto(`/services/${slug}`);
    await expect(header.getByRole("link", { name: "Inquire", exact: true }), slug).toHaveAttribute("href", `/inquire?service=${slug}`);
    const seen = header.getByRole("link", { name: /^See the / });
    await expect(seen, slug).toHaveCount(gallery ? 1 : 0);
    if (!gallery) continue;
    await expect(seen, slug).toHaveText(gallery[0]);
    await expect(seen, slug).toHaveAttribute("href", gallery[1]);
  }
});

test("it ends with an invitation about that service, its questionnaire, its gallery and the common questions", async ({ page }) => {
  for (const [slug, places] of [
    ["weddings", ["/questionnaire/weddings", "/portfolio/weddings", "/faq"]],
    // Nothing in its gallery.
    ["real-estate", ["/services", "/portfolio", "/faq"]],
    ["wedding-films", ["/questionnaire/wedding-films", "/portfolio/wedding-films", "/faq"]],
    ["newborn", ["/questionnaire/newborn", "/portfolio", "/faq"]],
  ] as const) {
    await page.goto(`/services/${slug}`);
    await expect(page.getByRole("link", { name: "Start an inquiry", exact: true }), slug).toHaveAttribute("href", `/inquire?service=${slug}`);
    expect(await hrefs(page, "Where to next"), slug).toEqual(places);
  }
  await expect(page.getByRole("navigation", { name: "Where to next" })).toContainText(/About \d+ minutes, saves as you go/);

  await page.goto("/services");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Services and pricing");
  // "1 service" for a group of one, which the stand-in Studio has none of.
  await expect(page.getByRole("main").getByText(/^\d+ services?$/)).toHaveText(["3 services", "3 services", "5 services", "4 services"]);
  await expect(page.getByText("Don’t see your service? Tell me what you have in mind. I reply within 48 hours.")).toBeVisible();
  expect(await hrefs(page, "Where to next")).toEqual(["/portfolio", "/questionnaire", "/faq"]);
});

test("search engines are told the way to a service, and a price only where someone pays it for that alone", async ({ request, isMobile }) => {
  test.skip(isMobile, "no page is drawn");
  const told = async (slug: string) => {
    const { Service, BreadcrumbList } = structured(await (await request.get(`/services/${slug}`)).text());
    const { itemListElement } = Service[0].hasOfferCatalog as { itemListElement: { name: string; price?: string }[] };
    return {
      way: (BreadcrumbList[0].itemListElement as { name: string }[]).map(({ name }) => name),
      prices: Object.fromEntries(itemListElement.map(({ name, price }) => [name, price])),
    };
  };
  const films = await told("wedding-films");
  expect(films.way).toEqual(["Services", "Wedding Films"]);
  // Added to a photo package, or a quote.
  const unpriced = async (slug: string, ...names: string[]) => {
    const { prices } = await told(slug);
    for (const name of names) {
      expect(Object.keys(prices), slug).toContain(name);
      expect(prices[name], name).toBeUndefined();
    }
  };
  await unpriced("wedding-films", "Documentary", "Story Film", "Cinematic", "Signature Film");
  expect(films.prices["Solo Hybrid"]).toBe("4000");
  // Five people at the least, and four listings.
  expect((await told("corporate-headshots")).prices).toMatchObject({ "On-site Half-Day": "2000", Individual: "250" });
  await unpriced("corporate-headshots", "Team Bundle");
  await unpriced("real-estate", "Bulk Listing Bundle");
});
