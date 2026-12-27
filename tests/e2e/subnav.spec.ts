import { test, expect } from "@playwright/test";
import { expectTall } from "./support/looks";
import { expectFitsScreen } from "./support/page-width";
import { PHONE } from "./support/phone";

// Tab-style section sub-nav above the page title across the public page groups,
// with the active tab marked `aria-current="page"`: dark words over a bronze
// line, so it doesn't differ by color alone.

test("subnav: the Services index marks the active tab, with Portfolio beside it", async ({
  page,
}) => {
  await page.goto("/services");
  const nav = page.getByRole("navigation", { name: "Section" });
  await expect(
    nav.getByRole("link", { name: "Services & Pricing" }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    nav.getByRole("link", { name: "Portfolio", exact: true }),
  ).toBeVisible();
});

test("subnav: a service's page scopes its tabs to that service, with a way back", async ({
  page,
}) => {
  // A service detail page's tabs are that category's own portfolio + pricing
  // (not the top-level index tabs), with pricing active and a back link up to
  // the full services index. This replaced the old top-right cross-link.
  await page.goto("/services/weddings");
  const svcNav = page.getByRole("navigation", { name: "Section" });
  await expect(
    svcNav.getByRole("link", { name: "Weddings pricing" }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    svcNav.getByRole("link", { name: "Weddings portfolio" }),
  ).toHaveAttribute("href", "/portfolio/weddings");
  await expect(
    page.getByRole("link", { name: "All services", exact: true }),
  ).toHaveAttribute("href", "/services");
});

test("Portfolio and its galleries have no tabs: a gallery's path leads back, and its prices are a link away", async ({
  page,
}) => {
  const tabs = page.getByRole("navigation", { name: "Section" });
  await page.goto("/portfolio");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(tabs).toHaveCount(0);

  await page.goto("/portfolio/wedding-films");
  const path = page.getByRole("navigation", { name: "Breadcrumb" });
  await expect(path.getByRole("listitem")).toHaveText([/Portfolio$/, /Wedding Films$/]);
  await expect(path.getByText("Wedding Films", { exact: true })).toHaveAttribute("aria-current", "page");
  const back = path.getByRole("link");
  await expect(back).toHaveText(["Portfolio"]);
  await expect(back).toHaveAttribute("href", "/portfolio");
  await expect(
    page.getByRole("main").getByRole("link", { name: "Packages and pricing", exact: true }),
  ).toHaveAttribute("href", "/services/wedding-films");
  await expect(tabs).toHaveCount(0);
});

test("subnav: the booking funnel runs Inquire → Plan → Book", async ({
  page,
}) => {
  // The questionnaires alone have the funnel's bar, with "Plan your session" the
  // step they're on.
  await page.goto("/questionnaire");
  const nav = page.getByRole("navigation", { name: "Section" });
  await expect(
    nav.getByRole("link", { name: "Plan your session" }),
  ).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("link", { name: "Inquire" })).toHaveAttribute(
    "href",
    "/inquire",
  );
  await expect(nav.getByRole("link", { name: "Book" })).toHaveAttribute(
    "href",
    "/book",
  );
  await expect(nav.getByRole("link", { name: "FAQ" })).toHaveAttribute(
    "href",
    "/faq",
  );

  // The pages it leads to have no tabs of their own.
  for (const path of ["/inquire", "/book", "/faq", "/about", "/client", "/journal"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 }), path).toBeVisible();
    await expect(nav, path).toHaveCount(0);
  }
});

test("the Book page offers calls, and sends a session to the inquiry page", async ({ page }) => {
  await page.goto("/book");
  await expect(page.getByRole("heading", { level: 1, name: "Book a call" })).toBeVisible();
  await expect(page.locator("iframe[title='Square Appointments: book a call']")).toBeAttached();
  await expect(page.getByRole("link", { name: "Send me your date" })).toHaveAttribute("href", "/inquire");
  await expect(page.getByText(/48 hours with what’s open and a price\.$/)).toBeVisible();
  // No page still offers to book a session online.
  await expect(page.getByText(/book a session$/i)).toHaveCount(0);
  await page.goto("/");
  await expect(page.getByRole("main").locator('a[href="/book"]')).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Book a session" })).toHaveCount(0);
  await page.goto("/services/weddings");
  await expect(page.getByRole("link", { name: "Schedule a discovery call" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Book a session" })).toHaveCount(0);
});

test("subnav: the portal's bar has the project and the gallery, and no name the menu uses for another page", async ({
  page,
}) => {
  // The portal sign-in page (unauthenticated in tests) carries the client bar:
  // Your project active, with a hop to the galleries. "Plan your session" is
  // intentionally absent — it lives in the booking funnel, so no page sits in
  // two bars.
  await page.goto("/portal");
  const nav = page.getByRole("navigation", { name: "Section" });
  await expect(
    nav.getByRole("link", { name: "Your project", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    nav.getByRole("link", { name: "Your gallery", exact: true }),
  ).toHaveAttribute("href", "/client");
  // The menu's word for the page before both.
  const named = page.getByRole("link", { name: "Client portal", exact: true });
  for (const link of await named.all()) await expect(link).toHaveAttribute("href", "/client");
  await expect(
    nav.getByRole("link", { name: "Plan your session" }),
  ).toHaveCount(0);
});

test("subnav: on a phone the tabs are tall enough to press, the open one stands over a line, and long ones wrap", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  const tabs = page.getByRole("navigation", { name: "Section" }).getByRole("link");

  // The booking funnel's four fit one row.
  await page.goto("/questionnaire");
  await expect(tabs).toHaveCount(4);
  const tops = new Set<number>();
  for (const tab of await tabs.all()) {
    await expectTall(tab);
    tops.add(Math.round((await tab.boundingBox())!.y));
  }
  expect([...tops]).toHaveLength(1);
  const lines = await tabs.evaluateAll((links) =>
    links
      .filter((a) => {
        const { borderBottomWidth, borderBottomColor } = getComputedStyle(a);
        return parseFloat(borderBottomWidth) > 0 && borderBottomColor !== "rgba(0, 0, 0, 0)";
      })
      .map((a) => a.textContent),
  );
  expect(lines).toEqual(["Plan your session"]);

  // The longest names, at two phones' widths: both tabs are on the screen, and
  // the page doesn't slide.
  await page.goto("/services/corporate-community-events");
  await expect(tabs).toHaveCount(2);
  for (const width of [PHONE.width, 320]) {
    await page.setViewportSize({ ...PHONE, width });
    await expectFitsScreen(page);
    for (const tab of await tabs.all()) {
      const { x, width: wide } = (await tab.boundingBox())!;
      expect(x, `${width}px`).toBeGreaterThanOrEqual(0);
      expect(x + wide, `${width}px`).toBeLessThanOrEqual(width);
    }
  }
});
