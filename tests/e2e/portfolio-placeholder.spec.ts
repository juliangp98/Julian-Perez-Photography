import { test, expect } from "@playwright/test";

// A gallery with nothing in it, which every one is here: this suite has no
// Studio and no exported photos. It offers photos on request in one sentence,
// over the block that closes every gallery. The films page says films, and no
// other gallery does: Studio gives a photo gallery `videos: null`, or an
// emptied list once a film was taken out, so the words go by the kind of
// session and never by that field.

const EMPTY = [
  { slug: "maternity", name: "Maternity", offers: "Ask and I’ll send you photos from a session like yours." },
  { slug: "wedding-films", name: "Wedding Films", offers: "Ask and I’ll send you films from a wedding like yours." },
];

for (const { slug, name, offers } of EMPTY) {
  test(`${name}, with nothing in it, offers some on request, with the session filled in`, async ({ page }) => {
    await page.goto(`/portfolio/${slug}`);
    const main = page.getByRole("main");
    await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
    await expect(main.getByText(/^Ask and I/)).toHaveText([offers]);
    await expect(main.getByText(/coming soon/i)).toHaveCount(0);
    // Nothing to skip, and nothing to open.
    await expect(main.getByRole("link", { name: "Skip the photos" })).toHaveCount(0);
    await expect(main.getByRole("button")).toHaveCount(0);

    await expect(main.getByRole("link", { name: "Packages and pricing", exact: true })).toHaveAttribute(
      "href",
      `/services/${slug}`,
    );

    // One way to write, whatever else the page offers.
    const inquire = main.locator('a[href^="/inquire"]');
    await expect(inquire).toHaveText(["Start an inquiry"]);
    await inquire.click();
    await expect(page).toHaveURL(new RegExp(`/inquire\\?service=${slug}$`));
    await expect(page.locator("#inq-service")).toHaveValue(slug);
  });
}

test("a gallery ends with its prices, its questionnaire or the common questions, and somewhere else to look", async ({ page }) => {
  const next = page.getByRole("navigation", { name: "Where to next" }).getByRole("link");
  const hrefs = () => next.evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  // No gallery has work here, so the last is the whole portfolio.
  await page.goto("/portfolio/maternity");
  expect(await hrefs()).toEqual(["/services/maternity", "/questionnaire/maternity", "/portfolio"]);
  // One kind of session with no questionnaire.
  await page.goto("/portfolio/real-estate");
  expect(await hrefs()).toEqual(["/services/real-estate", "/faq", "/portfolio"]);
});
