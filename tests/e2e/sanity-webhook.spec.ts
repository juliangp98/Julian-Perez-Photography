import { test, expect } from "@playwright/test";
import type { StudioKind } from "../../src/lib/studio-unread";
import type { Notice, NoticeInput, NoticeResult } from "./support/publish-notice";
import { NOT_A_PAGE } from "./support/links";
import { runScript } from "./support/run-script";
import { STUDIO_DOCS, slugOf } from "./support/studio-docs";

// The Sanity → Next revalidation webhook is HMAC-signed. A request without a
// valid signature must NEVER trigger revalidation — it's rejected with 401
// (when SANITY_WEBHOOK_SECRET is configured) or 500 (when it isn't). Either way
// it's never a 200, so an attacker with only the URL can't force cache busts.

test("sanity-webhook: rejects a request with no signature header", async ({
  request,
}) => {
  const res = await request.post("/api/sanity-webhook", {
    headers: { "x-forwarded-for": "10.99.23.1" },
    data: { _type: "serviceCategory", slug: "weddings" },
  });
  expect(res.status()).not.toBe(200);
  expect([401, 500]).toContain(res.status());
});

test("sanity-webhook: rejects a request with a bogus signature", async ({
  request,
}) => {
  const res = await request.post("/api/sanity-webhook", {
    headers: {
      "x-forwarded-for": "10.99.23.2",
      "sanity-webhook-signature": "t=1,v1=not-a-real-signature",
    },
    data: { _type: "serviceCategory", slug: "weddings" },
  });
  expect(res.status()).not.toBe(200);
  expect([401, 500]).toContain(res.status());
});

// ── What a notice does ──
//
// The handler itself, in a process of its own (support/publish-notice.ts): the
// suite's site has no Studio project, so there a notice reads nothing. Signed
// with a secret of the test's own, with Studio's answers, Next's cache and the
// site's pages made up. Run without a browser or server.

const notify = (notices: Notice[], input: Omit<NoticeInput, "notices"> = { secret: "the-tests-own-secret" }) =>
  runScript<NoticeResult[]>("publish-notice", { ...input, notices } satisfies NoticeInput);

const KINDS: StudioKind[] = ["siteSettings", "aboutPage", "categoryUmbrella", "serviceCategory", "portfolioCategory", "journalPost"];
const about = (kind: StudioKind) => STUDIO_DOCS.find((doc) => doc._type === kind)!;
// As Studio sends it: a document with no address of its own has a null one.
const published = (kind: StudioKind, slug = slugOf(about(kind)) ?? null) => ({ _id: "an-id", _type: kind, slug });

test("a notice while Studio isn't answering is answered 503, and nothing is marked or opened", async () => {
  const notices = KINDS.flatMap((kind) => [
    { body: published(kind), studio: "500" as const },
    { body: published(kind), studio: "dropped" as const },
  ]);
  const results = await notify(notices);
  results.forEach((result, i) => {
    const kind = KINDS[Math.floor(i / 2)];
    const at = `${kind}, ${notices[i].studio}`;
    expect(result, at).toMatchObject({
      status: 503,
      answer: { error: "Studio didn't answer, so nothing was refreshed." },
      tags: [],
      opened: [],
    });
    // It read, asking again for a dropped connection, and did nothing else.
    expect(new Set(result.did), at).toEqual(new Set([`read ${kind}`, "answer 503"]));
    // Reported where it's read, once an hour for the kind.
    expect(result.reports, at).toHaveLength(i % 2 ? 0 : 1);
    if (i % 2 === 0) expect(result.reports[0], at).toMatchObject({ level: "warning", tags: { route: "studio-read", stage: kind } });
  });
});

type Expected = { body: ReturnType<typeof published>; tags: string[]; pages: string[] };

// Read past everything kept, and each page asked for afresh, with a limit.
function expectAsksAfresh(result: NoticeResult, at: string) {
  expect(result.firstRead, at).toMatchObject({ revalidate: 0 });
  for (const ask of result.asks) expect(ask, at).toEqual({ cache: "no-store", redirect: "manual", timed: true });
  expect(result.atOnce, at).toBeLessThanOrEqual(4);
}

test("with Studio answering, a notice marks what shows that content, answers, and then opens the pages it's looked for on", async () => {
  const EXPECTED: Expected[] = [
    { body: published("aboutPage"), tags: ["aboutPage"], pages: ["/about"] },
  ];
  const results = await notify(EXPECTED.map(({ body }) => ({ body })));
  results.forEach((result, i) => {
    const { body, tags, pages } = EXPECTED[i];
    const at = `${body._type} ${body.slug ?? ""}`;
    expect(result, at).toMatchObject({ status: 200, answer: { revalidated: true, tags, paths: pages }, tags, reports: [] });
    // In that order: read, mark, answer, open. A marked page keeps its old copy
    // until the new one is made.
    expect(result.did, at).toEqual([
      `read ${body._type}`,
      ...tags.map((tag) => `mark ${tag} "max"`),
      "answer 200",
      ...pages.map((path) => `open ${path}`),
    ]);
    expectAsksAfresh(result, at);
  });
});

const EVERY_PAGE = [
  "/",
  "/portfolio",
  "/services",
  "/about",
  "/faq",
  "/inquire",
  "/book",
  "/questionnaire",
  "/journal",
  "/portfolio/studio-portfolio",
  "/services/studio-service",
  "/journal/studio-post",
  "/client",
  NOT_A_PAGE,
];

test("what the menu and footer show opens every page, four at once: the ones it's looked for on first, then the sitemap's, the client galleries and the one for an address no route matches", async () => {
  // Each kind's tag, and its own pages. A service that shares a bundle has the
  // other's page made again too, whose cards show its prices. Its questionnaire
  // is drawn on each visit, so there's no copy to open.
  const EXPECTED: Expected[] = [
    { body: published("siteSettings"), tags: ["siteSettings"], pages: [] },
    {
      body: published("categoryUmbrella"),
      tags: ["categoryUmbrella"],
      pages: ["/", "/services", "/portfolio", "/questionnaire", "/faq", "/sitemap.xml"],
    },
    {
      body: published("serviceCategory"),
      tags: ["serviceCategory"],
      pages: ["/", "/services", "/questionnaire", "/faq", "/sitemap.xml", "/services/studio-service"],
    },
    {
      body: published("serviceCategory", "maternity"),
      tags: ["serviceCategory"],
      pages: ["/", "/services", "/questionnaire", "/faq", "/sitemap.xml", "/services/maternity", "/services/newborn"],
    },
    {
      body: published("portfolioCategory"),
      tags: ["portfolioCategory"],
      pages: ["/", "/portfolio", "/sitemap.xml", "/portfolio/studio-portfolio"],
    },
    {
      body: published("journalPost"),
      tags: ["journalPost", "journalPost:studio-post"],
      pages: ["/", "/journal", "/sitemap.xml", "/journal/studio-post"],
    },
  ];
  const results = await notify(EXPECTED.map(({ body }) => ({ body })));
  results.forEach((result, i) => {
    const { body, tags, pages } = EXPECTED[i];
    const at = `${body._type} ${body.slug ?? ""}`;
    expect(result, at).toMatchObject({ status: 200, answer: { revalidated: true, tags, paths: ["every page"] }, tags, reports: [] });
    // Each page once, whichever list it's on.
    expect(result.opened, at).toEqual([...new Set([...pages, ...EVERY_PAGE])]);
    expect(result.atOnce, at).toBe(4);
    expectAsksAfresh(result, at);
    // Read, marked and answered before the first page is opened. The sitemap's
    // own reads come once Studio has its answer.
    const answered = result.did.indexOf("answer 200");
    expect(result.did.slice(0, answered), at).toEqual([`read ${body._type}`, ...tags.map((tag) => `mark ${tag} "max"`)]);
    expect(result.did.slice(answered + 1).findIndex((did) => did.startsWith("open")), at).toBeGreaterThan(0);
  });
});

test("a service just hidden has its own page opened, though the sitemap no longer lists it", async () => {
  const docs = STUDIO_DOCS.map((doc) => (doc._type === "serviceCategory" ? { ...doc, hidden: true } : doc));
  const [result] = await notify([{ body: published("serviceCategory"), docs }]);
  // From the notice alone: that's how its stored page turns into a missing one.
  expect(result.opened).toContain("/services/studio-service");
  expect(result.opened.indexOf("/services/studio-service")).toBeLessThan(result.opened.indexOf("/about"));
  expect(result.opened).toEqual(expect.arrayContaining(EVERY_PAGE.filter((path) => path !== "/services/studio-service")));
});

test("with the sitemap's list out of reach, the pages the change is looked for on are opened all the same", async () => {
  // The journal is the one read behind it with no stand-in.
  const [result] = await notify([{ body: published("serviceCategory"), studio: "500", only: ["journalPost"] }]);
  expect(result).toMatchObject({ status: 200, answer: { paths: ["every page"] } });
  expect(result.opened).toEqual([
    "/",
    "/services",
    "/questionnaire",
    "/faq",
    "/sitemap.xml",
    "/services/studio-service",
    "/client",
    NOT_A_PAGE,
  ]);
  expect(result.reports).toMatchObject([{ level: "warning", tags: { route: "studio-read", stage: "journalPost" } }]);
});

test("a post dated ahead, or one that's gone, stops showing at once and is never opened", async () => {
  const post = about("journalPost");
  const others = STUDIO_DOCS.filter((doc) => doc !== post);
  const hour = 3_600_000;
  const dated = (publishedAt: string | undefined) => [...others, { ...post, publishedAt }];
  const notice = (docs: Notice["docs"]): Notice => ({ body: published("journalPost"), docs });
  const [ahead, undated, gone, out, noSlug] = await notify([
    notice(dated(new Date(Date.now() + hour).toISOString())),
    notice(dated(undefined)),
    notice(others),
    notice(dated(new Date(Date.now() - hour).toISOString())),
    { body: { _id: "an-id", _type: "journalPost", slug: null } },
  ]);
  const lists = ["/", "/journal", "/sitemap.xml"];
  // The rest of the site after them, whose footer links the journal while it has
  // a post that's out.
  const then = (...first: string[]) => [...new Set([...lists, ...first, ...EVERY_PAGE])];
  const withoutIt = then().filter((path) => path !== "/journal/studio-post");
  for (const result of [ahead, undated, gone]) {
    expect(result.status).toBe(200);
    expect(result.opened).toEqual(withoutIt);
    expect(result.did).toEqual(
      expect.arrayContaining([`mark journalPost "max"`, `mark journalPost:studio-post {"expire":0}`]),
    );
  }
  expect(out.did).toContain(`mark journalPost:studio-post "max"`);
  expect(out.opened).toEqual(then("/journal/studio-post"));
  expect(noSlug).toMatchObject({ status: 200, tags: ["journalPost"], opened: then() });
});

test("a page that fails to open, or answers from before the notice, is opened once more, and only one that fails again is reported", async () => {
  // More of them fail than are opened at once, so none of the four that open
  // them gives up after one.
  const broken = { "/": "dropped", "/portfolio": 500, "/services": 500, "/about": "dropped", "/faq": 503, "/book": 404 } as const;
  const failing = Object.keys(broken).filter((path) => path !== "/book");
  const [result, later, unlucky, early] = await notify([
    { body: published("siteSettings"), broken },
    { body: published("aboutPage"), broken },
    { body: published("siteSettings"), broken, onceOnly: true },
    { body: published("aboutPage"), copies: { "/about": "HIT" } },
  ]);
  expect(result.status).toBe(200);
  expect(result.opened.slice(0, EVERY_PAGE.length)).toEqual(EVERY_PAGE);
  // A page that isn't there is an answer.
  expect([...result.opened.slice(EVERY_PAGE.length)].sort()).toEqual([...failing].sort());
  // One report an hour, however many fail.
  expect(result.reports).toMatchObject([
    {
      level: "warning",
      tags: { route: "sanity-webhook", stage: "open" },
      errors: ["Error: A page couldn't be opened after a publish", expect.any(String)],
    },
  ]);
  expect(failing).toContain((result.reports[0].extra as { path: string }).path);
  expect(later).toMatchObject({ status: 200, opened: ["/about", "/about"], reports: [] });
  expect(unlucky.opened).toHaveLength(EVERY_PAGE.length + failing.length);
  expect(early.opened).toEqual(["/about", "/about"]);
});

test("a notice that isn't signed right, or is of no kind the site knows, reads nothing and marks nothing", async () => {
  const body = published("serviceCategory");
  const results = await notify([
    { body, signed: "wrong" },
    { body, signed: "no" },
    { body: { _type: "somethingElse", slug: "a-page" } },
    { body: { slug: "a-page" } },
  ]);
  expect(results.map((r) => r.status)).toEqual([401, 401, 400, 400]);
  for (const result of results) expect(result.did).toEqual([`answer ${result.status}`]);

  const [unset] = await notify([{ body }], {});
  expect(unset).toMatchObject({ status: 500, did: ["answer 500"] });
});
