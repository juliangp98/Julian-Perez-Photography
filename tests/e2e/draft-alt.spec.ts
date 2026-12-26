import type { Page } from "@playwright/test";
import { test, expect } from "./support/fixtures";

// AI portfolio alt text (/api/admin/draft-alt). The owner picks a gallery image
// and gets accessibility alt text to review and save — the AI never publishes.
// Admin-gated and rate-limited, one image per request. On the page, each photo
// says on its own row when nothing came back or a save didn't take, and
// "Generate all" stops at the first request that's refused.
//
// The "accepted" case names an unknown gallery, which the route reports as
// `drafted: false` BEFORE any provider call (and regardless of whether a vision
// key is configured) — a clean deterministic no-op.

test("draft-alt: rejects an unauthenticated request", async ({ request }) => {
  const res = await request.post("/api/admin/draft-alt", {
    headers: { "x-forwarded-for": "10.99.18.1" },
    data: { slug: "weddings", src: "/portfolio/weddings/one.jpg" },
  });
  expect(res.status()).toBe(401);
});

test("draft-alt: rejects a malformed body when authenticated", async ({ adminRequest: request }) => {
  // Missing `src` — a schema violation (400), proving the session was accepted.
  const res = await request.post("/api/admin/draft-alt", {
    data: { slug: "weddings" },
  });
  expect(res.status()).toBe(400);
});

test("draft-alt: accepts a well-formed request, no-ops for an unknown gallery", async ({ adminRequest: request }) => {
  const res = await request.post("/api/admin/draft-alt", {
    data: { slug: "not-a-real-gallery", src: "/portfolio/x/one.jpg" },
  });
  // Unknown gallery → reported as not drafted, before any provider call.
  expect(res.status()).toBe(200);
  const json = await res.json();
  expect(json.ok).toBe(true);
  expect(json.drafted).toBe(false);
});

// The test site has no photos (Studio is blank and the import is empty), so the
// page is handed some: the galleries it was drawn with, read back from the
// parts the server sent them in, with `count` photos in Weddings.
const photo = (n: number) => `/portfolio/e2e/${n}.jpg`;
async function withPhotos(page: Page, count: number) {
  const PART = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
  const images = Array.from({ length: count }, (_, i) => ({ src: photo(i + 1), alt: `Photo ${i + 1}` }));
  const none = '"slug":"weddings","title":"Weddings","images":[]';
  const some = none.replace("[]", JSON.stringify(images));
  await page.route(
    (url) => url.pathname === "/admin/content",
    async (route) => {
      // The page's own load, not the router's fetches of the same address.
      if (route.request().resourceType() !== "document") return route.fallback();
      const response = await route.fetch();
      const html = await response.text();
      const sent = [...html.matchAll(PART)].map((m) => JSON.parse(m[1]) as string).join("");
      expect(sent, "the galleries the page was drawn with").toContain(none);
      const given = JSON.stringify(sent.replaceAll(none, () => some)).replaceAll("<", "\\u003c");
      let first = true;
      const body = html
        .replace(PART, () => {
          const part = first ? given : '""';
          first = false;
          return `self.__next_f.push([1,${part}])`;
        })
        .replaceAll("Weddings (0)", `Weddings (${count})`);
      await route.fulfill({ response, body });
    },
  );
}

test("alt text: Generate all stops at the first refusal and says how far it got, the next press goes on from there, and a save that didn't take says so", async ({
  adminPage: page,
}) => {
  await withPhotos(page, 4);
  const TOO_MANY = "Too many requests. Wait a moment and try again.";
  const NONE = "No alt text came back. Try again, or write it yourself.";
  // Each request's photo, answered in turn.
  const asked: string[] = [];
  const answers: { status?: number; json: unknown }[] = [];
  await page.route("**/api/admin/draft-alt", (route) => {
    asked.push((route.request().postDataJSON() as { src: string }).src);
    return route.fulfill(answers.shift() ?? { status: 500, json: { error: "Not expected" } });
  });

  await page.goto("/admin/content?tab=copy");
  const all = page.getByRole("button", { name: "Generate all" });
  // Chosen again until the page is listening.
  await expect(async () => {
    await page.getByLabel("Gallery", { exact: true }).selectOption("");
    await page.getByLabel("Gallery", { exact: true }).selectOption("weddings");
    await expect(all).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 45_000 });
  const text = (n: number) => page.getByLabel(`Alt text for ${photo(n)}`, { exact: true });
  const row = (n: number) => page.getByRole("listitem").filter({ has: text(n) });
  const stopped = page.getByRole("alert").filter({ hasText: "Stopped at photo" });

  answers.push({ json: { ok: true, drafted: true, alt: "A couple by the lake" } }, { status: 429, json: { error: TOO_MANY } });
  await all.click();
  await expect(stopped).toHaveText(`Stopped at photo 2 of 4. The next try goes on from there. ${TOO_MANY}`);
  expect(asked).toEqual([photo(1), photo(2)]);
  await expect(text(1)).toHaveValue("A couple by the lake");
  await expect(text(2)).toHaveValue("Photo 2");
  await expect(text(3)).toHaveValue("Photo 3");
  // One line, by the button that was pressed.
  for (const n of [1, 2, 3, 4]) await expect(row(n).getByRole("alert")).toHaveCount(0);

  // Edited since: the next press leaves it alone and goes on from the second,
  // passing over one written by hand meanwhile.
  await text(1).fill("A couple by the lake at dusk");
  await text(4).fill("The first dance");
  answers.push({ json: { ok: true, drafted: false } }, { json: { ok: true, drafted: true, alt: "Two rings on a book" } });
  await all.click();
  await expect(text(3)).toHaveValue("Two rings on a book");
  await expect(stopped).toHaveCount(0);
  await expect(all).toBeEnabled();
  expect(asked).toEqual([photo(1), photo(2), photo(2), photo(3)]);
  await expect(text(4)).toHaveValue("The first dance");
  await expect(text(1)).toHaveValue("A couple by the lake at dusk");
  await expect(row(2).getByRole("alert")).toHaveText(NONE);
  await expect(text(2)).toHaveValue("Photo 2");

  // One photo's own button.
  answers.push({ status: 401, json: { error: "Not authorized." } });
  await row(2).getByRole("button", { name: "Generate", exact: true }).click();
  await expect(row(2).getByRole("alert")).toHaveText("You're signed out. Sign in again in another tab, then try again.");

  // A save the store didn't keep, then one it did.
  let kept = false;
  let sent: unknown;
  await page.route("**/api/admin/save-alt", (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({ json: { ok: true, saved: kept } });
  });
  const save = row(1).getByRole("button", { name: "Save", exact: true });
  await save.click();
  await expect(row(1).getByRole("alert")).toHaveText("Couldn't save. Try again.");
  await expect(text(1)).toHaveValue("A couple by the lake at dusk");
  kept = true;
  await save.click();
  await expect(row(1).getByRole("status")).toHaveText("Saved.");
  // With its gallery, whose page is the one refreshed.
  expect(sent).toEqual({ slug: "weddings", src: photo(1), alt: "A couple by the lake at dusk" });
  // Words typed after it aren't saved yet.
  await text(1).fill("A couple by the lake");
  await expect(row(1).getByRole("status")).toHaveCount(0);
});
