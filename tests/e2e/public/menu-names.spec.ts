import type { Locator, Page } from "@playwright/test";
import { siteSettingsFallback } from "../../../src/lib/site-settings-data";
import { EDITED } from "./support/studio";
import { test, expect } from "./support/test";
import { NOT_A_PAGE } from "../support/links";
import { openPhoneMenu, phoneMenu } from "../support/menu";
import { structured } from "../support/structured-data";

// The menu, the footer and the inquiry form say what Studio does, on every
// page. The stand-in Studio has a few things the code words otherwise (EDITED
// in support/studio.ts), so a list still taken from the code shows here. How
// the menu opens and closes is in menu.spec.ts, and what it's handed for each
// way Studio can answer in ../studio-read.spec.ts.

type Section = "/services" | "/portfolio";
type Group = { title: string; names: string[] };

const NAMED: Record<Section, string> = { "/services": "Services & Pricing", "/portfolio": "Portfolio" };
const GROUPS = ["Weddings & Couples", "Personal & Pro Portraits", "Family & Life Events", "Business & Shows"];

// One part of the menu, opened: under the pointer on a desktop, unfolded on a
// phone.
async function openPart(page: Page, section: Section, isMobile: boolean): Promise<Locator> {
  const { header, groups } = phoneMenu(page);
  if (isMobile) {
    await openPhoneMenu(page);
    const part = groups.filter({ has: page.locator("summary", { hasText: new RegExp(`^${NAMED[section]}$`) }) });
    await part.locator("summary").click();
    await expect(part.locator("a").first()).toBeVisible();
    return part;
  }
  const trigger = header.getByRole("link", { name: `${NAMED[section]} ▾`, exact: true });
  const part = trigger.locator("xpath=..");
  // Pointing at it before the page runs its scripts opens nothing.
  await expect(async () => {
    await page.mouse.move(0, 0);
    await trigger.hover();
    await expect(part.locator("a").nth(1)).toBeVisible({ timeout: 1_000 });
  }).toPass();
  return part;
}

// The names in a part of the menu, under the group each stands in.
async function menuGroups(page: Page, section: Section, isMobile: boolean): Promise<Group[]> {
  const part = await openPart(page, section, isMobile);
  return part.evaluate((from, section) => {
    const groups: { title: string; names: string[] }[] = [];
    for (const link of from.querySelectorAll(`a[href^="${section}/"]`)) {
      // A group is its title, then its links.
      let group = link.parentElement!;
      while (group.firstElementChild!.matches("a")) group = group.parentElement!;
      const title = group.firstElementChild!.textContent!;
      if (groups.at(-1)?.title !== title) groups.push({ title, names: [] });
      groups.at(-1)!.names.push(link.textContent!);
    }
    return groups;
  }, section);
}

// The same, as the page that lists them has it: a line above each group of
// cards, and a card's name.
const pageGroups = (page: Page, section: Section): Promise<Group[]> =>
  page.evaluate((section) => {
    const groups: { title: string; names: string[] }[] = [];
    for (const card of document.querySelectorAll(`main a[href^="${section}/"]:has(h3)`)) {
      let group = card.parentElement!;
      while (!group.querySelector("h2")) group = group.parentElement!;
      const title = group.querySelector("h2")!.previousElementSibling!.textContent!;
      if (groups.at(-1)?.title !== title) groups.push({ title, names: [] });
      groups.at(-1)!.names.push(card.querySelector("h3")!.textContent!);
    }
    return groups;
  }, section);

const names = (groups: Group[]) => groups.flatMap((group) => group.names);
const sorted = (groups: Group[]) => groups.map(({ title, names }) => ({ title, names: [...names].sort() }));

test("the menu lists what Services and Portfolio do, under Studio's groups and names, in its order", async ({ page, isMobile }) => {
  await page.goto("/services");
  const services = await menuGroups(page, "/services", isMobile);
  expect(services.map((group) => group.title)).toEqual(GROUPS);
  expect(services).toEqual(await pageGroups(page, "/services"));
  // Renamed there, and hidden there.
  expect(names(services)).toContain("Caps & Gowns");
  for (const gone of ["Graduation", "Pet Photography", "Modeling"]) expect(names(services)).not.toContain(gone);

  await page.goto("/portfolio");
  const portfolios = await menuGroups(page, "/portfolio", isMobile);
  expect(portfolios.map((group) => group.title)).toEqual(GROUPS);
  // The page puts the galleries that have a photo first in each group.
  expect(sorted(portfolios)).toEqual(sorted(await pageGroups(page, "/portfolio")));
  expect(names(portfolios)).not.toContain("Cultural Milestones");
  // A gallery has its own name and its own switch, apart from its service's.
  expect(names(portfolios)).toEqual(expect.arrayContaining(["Graduation", "Pet Photography"]));
});

test("every kind of page has the same menu", async ({ page, isMobile }) => {
  // Each page compiled the first time on a dev server.
  test.slow();
  const menuOn = async (path: string) => {
    await page.goto(path);
    return [await menuGroups(page, "/services", isMobile), await menuGroups(page, "/portfolio", isMobile)];
  };
  const home = await menuOn("/");
  expect(names(home[0]).length).toBeGreaterThan(10);
  // Kept and drawn per visit, signed in or not, and a wrong address.
  for (const path of ["/about", "/inquire", "/portal", "/admin", NOT_A_PAGE]) expect(await menuOn(path), path).toEqual(home);
});

test("the footer has Studio's booking line, and no link to a page taken out there", async ({ page }) => {
  const line = EDITED.siteSettings.bookingStatus as string;
  // One page that's kept, and one drawn per visit.
  for (const path of ["/about", "/portal"]) {
    await page.goto(path);
    const footer = page.getByRole("contentinfo");
    await expect(footer.getByText(line, { exact: true }), path).toBeVisible();
    await expect(footer.getByText(siteSettingsFallback.bookingStatus), path).toHaveCount(0);
    await expect(footer.getByRole("link", { name: "Instagram", exact: true }), path).toHaveAttribute(
      "href",
      siteSettingsFallback.social.instagram!,
    );
    await expect(footer.getByRole("link", { name: "YouTube", exact: true }), path).toHaveCount(0);
  }
});

test("a search engine is told of the services on the menu, by Studio's names, and of the social links left there", async ({ page, isMobile }) => {
  test.skip(isMobile, "the same at every size");
  await page.goto("/services");
  const [business] = structured(await (await page.request.get("/about")).text()).LocalBusiness;
  const offers = business.makesOffer as { itemOffered: { name: string } }[];
  // Each by the menu's name, whether or not "Photography" follows it there.
  const plain = (name: string) => name.replace(/ Photography$/, "");
  expect(offers.map((offer) => plain(offer.itemOffered.name))).toEqual(
    names(await pageGroups(page, "/services")).map(plain),
  );
  const { instagram, facebook } = siteSettingsFallback.social;
  expect(business.sameAs).toEqual([instagram, facebook]);
});

test("the inquiry form offers the menu's services, and a hidden one only by its own link", async ({ page, isMobile }) => {
  const service = page.getByLabel("Service");
  const offered = () => service.locator("option").allTextContents();
  await page.goto("/inquire");
  const menu = names(await menuGroups(page, "/services", isMobile));
  expect(await offered()).toEqual(["Select a service…", ...menu]);

  await page.goto("/inquire?service=pet");
  await expect(service).toHaveValue("pet");
  expect(await offered()).toEqual(["Select a service…", ...menu, "Pet Photography"]);
});

test("a hidden service's page and a hidden gallery's aren't there", async ({ request, isMobile }) => {
  test.skip(isMobile, "no page is drawn");
  for (const path of ["/services/pet", "/portfolio/cultural-milestones"]) {
    expect((await request.get(path)).status(), path).toBe(404);
  }
});

test("Studio has the window to itself, and an address like its own is a page of the site's", async ({ request, isMobile }) => {
  test.skip(isMobile, "no page is drawn");
  // Studio is the heaviest page to compile on a dev server.
  test.setTimeout(4 * 60_000);
  const read = async (path: string) => {
    const res = await request.get(path, { timeout: 3 * 60_000 });
    const html = await res.text();
    return { status: res.status(), footer: html.includes("<footer"), menu: html.includes("Toggle menu") };
  };
  expect(await read("/studio")).toEqual({ status: 200, footer: false, menu: false });
  expect(await read("/studios")).toEqual({ status: 404, footer: true, menu: true });
});
