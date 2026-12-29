import { test as pure } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { runScript } from "./support/run-script";
import type { PageStep, Save, SaveAltInput, SaveAltResult } from "./support/save-alt";

// Persist a reviewed alt-text override (/api/admin/save-alt). Admin-gated and
// rate-limited. With the test store a well-formed save is written (to an
// e2e-only image path, which the suite's reset clears); without a store it's
// accepted and answers `saved: false`.

test("save-alt: rejects an unauthenticated request", async ({ request }) => {
  const res = await request.post("/api/admin/save-alt", {
    headers: { "x-forwarded-for": "10.99.19.1" },
    data: { src: "/portfolio/weddings/one.jpg", alt: "A couple at sunset." },
  });
  expect(res.status()).toBe(401);
});

test("save-alt: rejects a malformed body when authenticated", async ({ adminRequest: request }) => {
  // Missing `alt` — a schema violation (400), proving the session was accepted.
  const res = await request.post("/api/admin/save-alt", {
    data: { src: "/portfolio/weddings/one.jpg" },
  });
  expect(res.status()).toBe(400);
});

test("save-alt: accepts a well-formed save, and saves it when there's a store", async ({ adminRequest: request }) => {
  const res = await request.post("/api/admin/save-alt", {
    data: { src: "/portfolio/e2e/sample.jpg", alt: "A couple at sunset." },
  });
  expect(res.status()).toBe(200);
  const json = await res.json();
  expect(json.ok).toBe(true);
  expect(json.saved).toBe(hasTestStore);
});

// ── What a save does to the gallery's page ──
//
// The route itself, in a process of its own (support/save-alt.ts), over a store,
// a cache and pages made up there: the suite's own site has no photos. Run
// without a browser or server.

const src = "/portfolio/weddings/one.jpg";
const save = (alt: string, more: Partial<Save["body"]> = {}) => ({ slug: "weddings", src, alt, ...more });
const refresh = (saves: Save[]) => runScript<SaveAltResult>("save-alt", { saves } satisfies SaveAltInput);

pure("a saved description marks the pages made with them, and its own gallery is opened once the save is answered", async () => {
  const { saves, texts, asked } = await refresh([
    { body: save(" Two rings on a book ") },
    // From a hub page open since before the gallery was sent with it.
    { body: { src: "/portfolio/weddings/two.jpg", alt: "The first dance" } },
  ]);
  expect(saves).toMatchObject([
    {
      answer: { ok: true, saved: true },
      did: [`store ${src}: Two rings on a book`, 'mark photoText "max"', "answer 200", "open /portfolio/weddings"],
      reports: [],
    },
    {
      answer: { ok: true, saved: true },
      did: ["store /portfolio/weddings/two.jpg: The first dance", 'mark photoText "max"', "answer 200"],
      reports: [],
    },
  ]);
  // The read a page makes carries the same tag, and nothing that would keep the
  // answer: the hub has to read back what it just saved.
  expect(texts).toEqual({ [src]: "Two rings on a book", "/portfolio/weddings/two.jpg": "The first dance" });
  expect(asked).toEqual({ next: { tags: ["photoText"] } });
});

pure("a description the store refused refreshes nothing, and one it kept is saved whatever happens to the page", async () => {
  const { saves } = await refresh([
    { body: save("A couple at sunset"), broken: "store" },
    { body: save("A couple at sunset"), broken: "mark" },
    { body: save("A couple at sunset"), broken: "page" },
  ]);
  const warning = (stage: string, error: string) => [
    { level: "warning", tags: { route: "admin/save-alt", stage }, errors: expect.arrayContaining([error]) },
  ];
  const stored = `store ${src}: A couple at sunset`;
  expect(saves).toMatchObject([
    { answer: { ok: true, saved: false }, did: ["answer 200"], reports: [{ tags: { lib: "portfolio-alt", stage: "write" } }] },
    { answer: { ok: true, saved: true }, did: [stored, "answer 200"], reports: warning("refresh", "Error: The cache is out of reach") },
    {
      answer: { ok: true, saved: true },
      // Opened once more before it's reported.
      did: [stored, 'mark photoText "max"', "answer 200", "open /portfolio/weddings", "open /portfolio/weddings"],
      reports: warning("open", "Error: A page couldn't be opened after a publish"),
    },
  ]);
});

const make = async (pages: PageStep[]) => (await runScript<SaveAltResult>("save-alt", { pages } satisfies SaveAltInput)).pages;
// The one report of an hour, however many pages ask.
const unread = (...cause: unknown[]) => [
  {
    level: "warning",
    tags: { route: "portfolio-alt", stage: "read" },
    errors: ["Error: The saved photo descriptions couldn't be read", ...cause],
  },
];
const HOUR = 3600;

pure("a gallery opened for the first time while the store is down is made without the saved descriptions, and again within a minute of the store coming back", async () => {
  const texts = { [src]: "Two rings on a book" };
  const { made, reports } = await make([
    { asker: "stored", store: "down" },
    { asker: "visit", store: "down" },
    { asker: "stored", store: "down" },
    { asker: "stored", store: "up", saved: { src, alt: "Two rings on a book" } },
  ]);
  expect(made).toEqual([
    { texts: {}, life: 60 },
    { texts: {}, life: HOUR },
    { texts: {}, life: 60 },
    { texts, life: HOUR },
  ]);
  expect(reports).toMatchObject(unread());
});

pure("a gallery that has the saved descriptions keeps them while the store is down, the last one saved among them, and so has one made for the first time", async () => {
  const [one, two] = ["Two rings on a book", "The first dance"];
  const both = { [src]: one, "/portfolio/weddings/two.jpg": two };
  const { made } = await make([
    { asker: "deploy", store: "up", saved: { src, alt: one } },
    { asker: "stored", store: "down" },
    // Saved within the hour, which is how long an answer stands unmarked.
    { asker: "stored", store: "up", saved: { src: "/portfolio/weddings/two.jpg", alt: two } },
    { asker: "stored", store: "down" },
    { asker: "stored", store: "silent" },
    // One saved that no page could read before the store went.
    { asker: "stored", store: "down", saved: { src: "/portfolio/weddings/three.jpg", alt: "The last dance" } },
    { asker: "stored", store: "up" },
  ]);
  expect(made).toEqual([
    { texts: { [src]: one }, life: HOUR },
    { texts: { [src]: one }, life: 60 },
    { texts: both, life: HOUR },
    { texts: both, life: 60 },
    { texts: both, life: 60 },
    { texts: both, life: 60 },
    { texts: { ...both, "/portfolio/weddings/three.jpg": "The last dance" }, life: HOUR },
  ]);
});

pure("a store that takes the question and never answers stops no page and no deploy", async () => {
  const { made, reports } = await make([
    { asker: "deploy", store: "silent" },
    { asker: "stored", store: "silent" },
    { asker: "visit", store: "silent" },
  ]);
  expect(made.map(({ texts }) => texts)).toEqual([{}, {}, {}]);
  expect(reports).toMatchObject(unread("DeadlineError: No answer within 10000 ms."));
});
