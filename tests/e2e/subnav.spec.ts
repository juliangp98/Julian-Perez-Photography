import { test, expect } from "@playwright/test";
import { expectTall } from "./support/looks";
import { expectFitsScreen } from "./support/page-width";
import { PHONE } from "./support/phone";

// Tab-style section sub-nav above the page title across the public page groups,
// with the active tab marked `aria-current="page"`: dark words over a bronze
// line, so it doesn't differ by color alone.

test("subnav: Portfolio/Services index marks the active tab", async ({
  page,
}) => {
  await page.goto("/portfolio");
  const nav = page.getByRole("navigation", { name: "Section" });
  await expect(
    nav.getByRole("link", { name: "Portfolio", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    nav.getByRole("link", { name: "Services & Pricing" }),
  ).toBeVisible();

  // The same group on /services flips which tab is active.
  await page.goto("/services");
  await expect(
    page
      .getByRole("navigation", { name: "Section" })
      .getByRole("link", { name: "Services & Pricing" }),
  ).toHaveAttribute("aria-current", "page");
});

test("subnav: category detail pages scope their tabs to that category, with a way back", async ({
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

  // The portfolio side mirrors it: portfolio active, pricing links across, and
  // a back link up to the portfolio index.
  await page.goto("/portfolio/wedding-films");
  const pfNav = page.getByRole("navigation", { name: "Section" });
  await expect(
    pfNav.getByRole("link", { name: "Wedding Films portfolio" }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    pfNav.getByRole("link", { name: "Wedding Films pricing" }),
  ).toHaveAttribute("href", "/services/wedding-films");
  await expect(
    page.getByRole("link", { name: "All portfolios", exact: true }),
  ).toHaveAttribute("href", "/portfolio");
});

test("subnav: the booking funnel runs Inquire → Plan → Book", async ({
  page,
}) => {
  // /inquire, the questionnaire, and /book share one funnel bar; the
  // questionnaire is the middle "Plan your session" step.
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

  // /inquire flips the active tab to Inquire.
  await page.goto("/inquire");
  await expect(
    page
      .getByRole("navigation", { name: "Section" })
      .getByRole("link", { name: "Inquire" }),
  ).toHaveAttribute("aria-current", "page");

  // /faq is the final tab in the funnel and marks itself active.
  await page.goto("/faq");
  await expect(
    page
      .getByRole("navigation", { name: "Section" })
      .getByRole("link", { name: "FAQ" }),
  ).toHaveAttribute("aria-current", "page");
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
  await expect(page.getByRole("link", { name: "Book a call" })).toHaveAttribute("href", "/book");
  await expect(page.getByRole("link", { name: "Book a session" })).toHaveCount(0);
  await page.goto("/services/weddings");
  await expect(page.getByRole("link", { name: "Schedule a discovery call" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Book a session" })).toHaveCount(0);
});

test("subnav: the client surfaces share a Portal/Galleries bar (no Plan)", async ({
  page,
}) => {
  // The portal sign-in page (unauthenticated in tests) carries the client bar:
  // Client portal active, with a hop to the galleries. "Plan your session" is
  // intentionally absent — it lives in the booking funnel, so no page sits in
  // two bars.
  await page.goto("/portal");
  const nav = page.getByRole("navigation", { name: "Section" });
  await expect(
    nav.getByRole("link", { name: "Client portal" }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    nav.getByRole("link", { name: "Client galleries" }),
  ).toHaveAttribute("href", "/client");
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
  await page.goto("/inquire");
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
  expect(lines).toEqual(["Inquire"]);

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
