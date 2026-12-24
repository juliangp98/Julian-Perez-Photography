import { test, expect, type Page } from "@playwright/test";

// /api/places/autocomplete proxies Google Places, and the venue box shows its
// matches. With GOOGLE_PLACES_API_KEY blanked in the test env
// (playwright.config.ts), it returns an empty list rather than calling Google,
// so a location field degrades to free text and the suite never makes a live,
// billable request.

test("places autocomplete: returns a predictions array (empty without a key)", async ({
  request,
}) => {
  const res = await request.post("/api/places/autocomplete", {
    headers: { "x-forwarded-for": "10.77.0.1" },
    data: { input: "1600 Pennsylvania Ave" },
  });
  expect(res.status()).toBe(200);
  const json = await res.json();
  expect(Array.isArray(json.predictions)).toBe(true);
  expect(json.predictions).toEqual([]);
});

test("places autocomplete: rejects empty input with 400", async ({
  request,
}) => {
  const res = await request.post("/api/places/autocomplete", {
    headers: { "x-forwarded-for": "10.77.0.2" },
    data: { input: "" },
  });
  expect(res.status()).toBe(400);
});

// The box itself (LocationField), its matches made up in the browser: only
// what a person types is looked up, and the list never opens on someone who
// has moved on.
test.describe("venue suggestions", () => {
  const MATCHES = [
    { placeId: "one", mainText: "River Barn", secondaryText: "1 Mill Lane", fullText: "River Barn, 1 Mill Lane" },
    { placeId: "two", mainText: "River House", secondaryText: "2 Mill Lane", fullText: "River House, 2 Mill Lane" },
  ];
  const list = (page: Page) => page.getByRole("listbox");
  const box = (page: Page) => page.getByLabel("Location / venue");

  // Answers each lookup, `held` until released, and keeps what was asked.
  async function lookups(page: Page) {
    const seen = { asked: [] as string[], held: null as Promise<void> | null };
    await page.route("**/api/places/autocomplete", async (route) => {
      seen.asked.push(route.request().postDataJSON().input);
      if (seen.held) await seen.held;
      // The box drops a lookup it no longer wants, which ends the request.
      await route.fulfill({ json: { predictions: MATCHES } }).catch(() => {});
    });
    return seen;
  }

  test("typing opens the matches and says how many; a press fills the box, and what it filled in is never looked up", async ({ page }) => {
    const seen = await lookups(page);
    await page.goto("/inquire");
    await box(page).pressSequentially("river");
    await expect(list(page).getByRole("option")).toHaveCount(2);
    await expect(page.getByText("2 suggestions", { exact: true })).toBeAttached();
    await list(page).getByRole("option").nth(1).click();
    await expect(box(page)).toHaveValue("River House, 2 Mill Lane");
    await expect(list(page)).toHaveCount(0);
    await expect(box(page)).toBeFocused();

    // A kept answer opens the form with the venue in it, which asks nothing.
    const before = seen.asked.length;
    await page.reload();
    await expect(box(page)).toHaveValue("River House, 2 Mill Lane");
    await box(page).focus();
    await page.waitForTimeout(600);
    expect(seen.asked).toHaveLength(before);
    await expect(list(page)).toHaveCount(0);

    // The next edit looks up again, and the keyboard picks too.
    await box(page).fill("river b");
    await expect(list(page)).toBeVisible();
    expect(seen.asked.at(-1)).toBe("river b");
    await box(page).press("ArrowDown");
    await box(page).press("Enter");
    await expect(box(page)).toHaveValue("River Barn, 1 Mill Lane");
    await expect(list(page)).toHaveCount(0);
  });

  test("leaving the box closes the matches, and a late answer doesn't open them", async ({ page }) => {
    const seen = await lookups(page);
    await page.goto("/inquire");
    await box(page).pressSequentially("river");
    await expect(list(page)).toBeVisible();
    await box(page).press("Tab");
    await expect(list(page)).toHaveCount(0);
    await box(page).fill("river h");
    await expect(list(page)).toBeVisible();
    await page.getByRole("heading", { level: 1 }).click();
    await expect(list(page)).toHaveCount(0);
    await box(page).fill("river ho");
    await expect(list(page)).toBeVisible();
    await box(page).press("Escape");
    await expect(list(page)).toHaveCount(0);
    await expect(box(page)).toHaveValue("river ho");

    let release = () => {};
    seen.held = new Promise((done) => (release = done));
    await box(page).fill("river hou");
    await expect.poll(() => seen.asked.at(-1)).toBe("river hou");
    await box(page).press("Tab");
    release();
    await page.waitForTimeout(400);
    await expect(list(page)).toHaveCount(0);
    await expect(box(page)).toHaveValue("river hou");
  });
});
