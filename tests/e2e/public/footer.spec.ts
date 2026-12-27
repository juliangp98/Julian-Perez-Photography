import { siteSettingsFallback } from "../../../src/lib/site-settings-data";
import { expectTall } from "../support/looks";
import { test, expect } from "./support/test";

// The footer on every page (components/marketing/Footer.tsx): who this is and how
// to write, then two short lists. What it takes from Studio is in
// menu-names.spec.ts, and its link to the journal, which comes and goes with the
// posts, in publishing.spec.ts.

test("the footer names each page once, in two lists, beside the email address and the area", async ({ page, isMobile }) => {
  await page.goto("/about");
  const footer = page.getByRole("contentinfo");
  const listed = async (name: string) =>
    footer
      .getByRole("navigation", { name, exact: true })
      .getByRole("link")
      .evaluateAll((links) => links.map((link) => [link.textContent, link.getAttribute("href")]));
  expect(await listed("Explore")).toEqual([
    ["Portfolio", "/portfolio"],
    ["Services", "/services"],
    ["About", "/about"],
    ["Common questions", "/faq"],
    ["Journal", "/journal"],
  ]);
  expect(await listed("Clients")).toEqual([
    ["Client portal", "/client"],
    ["Plan your session", "/questionnaire"],
    ["Book a call", "/book"],
  ]);
  const all = await footer.getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  expect(new Set(all).size, "each once").toBe(all.length);
  expect(all).toContain(`mailto:${siteSettingsFallback.contactEmail}`);
  await expect(footer.getByText(siteSettingsFallback.coverageArea, { exact: true })).toHaveCount(1);
  if (isMobile) for (const link of await footer.getByRole("link").all()) await expectTall(link, (await link.textContent()) ?? "");
});
