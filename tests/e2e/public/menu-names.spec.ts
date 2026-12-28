import { siteSettingsFallback } from "../../../src/lib/site-settings-data";
import { menuGroups, names, pageGroups, type Group } from "./support/menu-names";
import { EDITED } from "./support/studio";
import { test, expect } from "./support/test";
import { NOT_A_PAGE } from "../support/links";
import { structured } from "../support/structured-data";

// The menu, the footer and the inquiry form say what Studio does, on every
// page. The stand-in Studio has a few things the code words otherwise (EDITED
// in support/studio.ts), so a list still taken from the code shows here. How
// the menu opens and closes is in menu.spec.ts, what it's handed for each way
// Studio can answer in ../studio-read.spec.ts, and how a change made in Studio
// reaches it in publishing.spec.ts.

const GROUPS = ["Weddings & Couples", "Personal & Pro Portraits", "Family & Life Events", "Business & Shows"];
const sorted = (groups: Group[]) => groups.map(({ title, names }) => ({ title, names: [...names].sort() }));

test("the menu lists what Services and Portfolio do, under Studio's groups and names, in its order", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone's menu has no lists");
  await page.goto("/services");
  const services = await menuGroups(page, "/services");
  expect(services.map((group) => group.title)).toEqual(GROUPS);
  expect(services).toEqual(await pageGroups(page, "/services"));
  // Renamed there, and hidden there.
  expect(names(services)).toContain("Caps & Gowns");
  for (const gone of ["Graduation", "Pet Photography", "Modeling"]) expect(names(services)).not.toContain(gone);

  await page.goto("/portfolio");
  const portfolios = await menuGroups(page, "/portfolio");
  expect(portfolios.map((group) => group.title)).toEqual(GROUPS);
  // The page puts the galleries that have a photo first in each group.
  expect(sorted(portfolios)).toEqual(sorted(await pageGroups(page, "/portfolio")));
  expect(names(portfolios)).not.toContain("Cultural Milestones");
  // A gallery has its own name and its own switch, apart from its service's.
  expect(names(portfolios)).toEqual(expect.arrayContaining(["Graduation", "Pet Photography"]));
});

test("every kind of page has the same menu", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone's menu has no lists");
  // Each page compiled the first time on a dev server.
  test.slow();
  const menuOn = async (path: string) => {
    await page.goto(path);
    return [await menuGroups(page, "/services"), await menuGroups(page, "/portfolio")];
  };
  const home = await menuOn("/");
  expect(names(home[0]).length).toBeGreaterThan(10);
  // Kept and drawn per visit, and a wrong address.
  for (const path of ["/about", "/inquire", "/inquire?service=weddings", NOT_A_PAGE]) expect(await menuOn(path), path).toEqual(home);
});

test("the footer has Studio's booking line, and no link to a page taken out there", async ({ page }) => {
  const line = EDITED.siteSettings.bookingStatus as string;
  // One page that's kept, and one drawn per visit.
  for (const path of ["/about", "/inquire?service=weddings"]) {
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
  test.skip(isMobile, "a phone's menu has no lists");
  const service = page.getByLabel("Service");
  const offered = () => service.locator("option").allTextContents();
  await page.goto("/inquire");
  const menu = names(await menuGroups(page, "/services"));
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
    return { status: res.status(), footer: html.includes("<footer"), menu: html.includes("<header data-menu") };
  };
  expect(await read("/studio")).toEqual({ status: 200, footer: false, menu: false });
  expect(await read("/studios")).toEqual({ status: 404, footer: true, menu: true });
});
