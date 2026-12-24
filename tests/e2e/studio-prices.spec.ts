import { test, expect } from "@playwright/test";
import { bundleCatalog, studioField, type BundleId } from "../../src/lib/bundles";
import { services } from "../../src/lib/services-data";
import { UMBRELLAS } from "../../src/lib/types";
import type { Press, PressInput, PressResult } from "./support/press-booking";
import { runScript } from "./support/run-script";
import type { SendInput, SendResult } from "./support/send-unread";
import type { StudioDoc } from "./support/studio-docs";

// The two buttons on the hub that copy Studio's figures into a record, Start a
// bundle and Add a session: with Studio not answering they save nothing, and
// say so, rather than copy the code's own. The route itself, in a process of
// its own (support/press-booking.ts), over a table in memory: the suite's site
// has no Studio project, so there every read is of the code's. Run without a
// browser or server; what starting a bundle writes is bundle-booking.spec.ts's.

const LEAD = "00000000-0000-4000-8000-000000000001";
const SESSION = "00000000-0000-4000-8000-000000000002";
const BOOKING = "00000000-0000-4000-8000-0000000000b1";
const project = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  email: "avery@example.com",
  client_name: "Avery Lane",
  service_type: "maternity",
  status: "in-conversation",
  created_at: "2026-12-26T12:00:00.000Z",
  ...over,
});

const BUNDLE: BundleId = "maternity-newborn";
const codes = bundleCatalog(services).offered.find((b) => b.id === BUNDLE)!.priceCents;
// Studio's price for the bundle, which isn't the code's.
const studios = codes + 10_000;
const DOCS: StudioDoc[] = [
  { _id: "siteSettings", _type: "siteSettings", bundles: { [studioField(BUNDLE)]: { price: studios / 100 } } },
  ...UMBRELLAS.map((u) => ({ _id: `umbrella-${u.id}`, _type: "categoryUmbrella", ...u })),
  ...services.map((s) => ({
    ...s,
    _id: `service-${s.slug}`,
    _type: "serviceCategory",
    slug: { _type: "slug", current: s.slug },
    umbrella: { _type: "reference", _ref: `umbrella-${s.umbrella}` },
  })),
];

const press = (presses: Press[]) =>
  runScript<PressResult[]>("press-booking", {
    projects: [project(LEAD), project(SESSION, { bundle_id: BOOKING })],
    bookings: [{ id: BOOKING, label: "Avery's sessions" }],
    docs: DOCS,
    presses,
  } satisfies PressInput);

const start = (totalCents: number) => ({
  action: "start-bundle",
  projectId: LEAD,
  bundle: BUNDLE,
  label: "Avery's bundle",
  days: [null, null],
  totalCents,
});
const add = (projectId: string) => ({
  action: "add-session",
  projectId,
  label: "Avery's sessions",
  serviceType: "newborn",
  pkg: { kind: "none" },
  status: "in-conversation",
});

const REFUSED = {
  status: 503,
  answer: { error: "Studio didn't answer, so nothing was saved. Try again in a minute." },
  wrote: [],
};
const DOWN: { how: string; studio: Press["studio"]; kinds: string[] }[] = [
  { how: "nothing answers", studio: { serviceCategory: "500", siteSettings: "500" }, kinds: ["serviceCategory", "siteSettings"] },
  // Either one alone leaves a figure that's only the code's.
  { how: "the services don't", studio: { serviceCategory: "dropped" }, kinds: ["serviceCategory"] },
  { how: "the settings don't", studio: { siteSettings: "dropped" }, kinds: ["siteSettings"] },
];

for (const { how, studio, kinds } of DOWN) {
  test(`starting a bundle and adding a session save nothing when Studio is down: ${how}`, async () => {
    const results = await press([
      // The total the form showed, whichever price it was drawn from.
      { body: start(codes), studio },
      { body: start(studios), studio },
      // A one-off, which would have become a booking first, and a session of a
      // booking there already is.
      { body: add(LEAD), studio },
      { body: add(SESSION), studio },
    ]);
    for (const result of results) expect(result).toMatchObject(REFUSED);
    // Reported where Studio is read, once for each kind, and not again as the
    // route's own failure.
    expect(results.flatMap((r) => r.reports.map((report) => report.tags))).toHaveLength(kinds.length);
    expect(results[0].reports.map((report) => (report.tags as { stage: string }).stage).sort()).toEqual([...kinds].sort());
  });
}

test("with Studio answering, the same presses save, at Studio's price", async () => {
  const [codesPrice, started] = await press([{ body: start(codes) }, { body: start(studios) }]);
  expect(codesPrice).toMatchObject({ status: 409, wrote: [] });
  expect(started).toMatchObject({ status: 200, answer: { ok: true }, reports: [] });
  expect(started.wrote[0]).toMatchObject({ what: "start_bundle_booking", body: { p_id: LEAD, p_terms: { total: studios } } });

  const [oneOff, session] = await press([{ body: add(LEAD) }, { body: add(SESSION) }]);
  for (const result of [oneOff, session]) expect(result).toMatchObject({ status: 200, answer: { ok: true }, reports: [] });
  expect(oneOff.wrote.map((w) => w.what)).toEqual(["join_booking", "add_activity", "add_booking_session", "add_activity"]);
  expect(session.wrote.map((w) => w.what)).toEqual(["add_booking_session", "add_activity"]);
});

// ── Emails ──

test("a quote sent while Studio is down says its hold couldn't be started, and its tokens that their prices are the code's", async () => {
  // Hold days are only in Studio: this service has some there, and newborn none.
  const docs = DOCS.map((doc) => (doc._id === "service-maternity" ? { ...doc, holdDays: 7 } : doc));
  const dated = { event_date: "2027-06-12" };
  const send = async (template: string, studio: Press["studio"], over: Record<string, unknown> = {}) =>
    (await runScript<SendResult[]>("send-unread", { docs, sends: [{ project: project(LEAD, { ...dated, ...over }), template, studio }] } satisfies SendInput))[0];

  const [up, down, settings, undated, none, unnamed, other] = await Promise.all([
    send("proposal", {}),
    send("proposal", { serviceCategory: "500" }),
    // The hold days are the service's own, so the settings don't matter to it.
    send("proposal", { siteSettings: "500" }),
    send("proposal", { serviceCategory: "500" }, { event_date: null }),
    send("proposal", {}, { service_type: "newborn" }),
    send("proposal", { serviceCategory: "500" }, { service_type: null }),
    send("contract-deposit", { serviceCategory: "500" }),
  ]);
  expect(up).toMatchObject({ holds: 1, notMoved: [], oldPrices: false });
  expect(down).toMatchObject({ holds: 0, notMoved: ["hold"], oldPrices: true });
  expect(settings).toMatchObject({ holds: 1, notMoved: [], oldPrices: true });
  // No hold was ever going to start on these.
  for (const result of [undated, none, unnamed, other]) expect(result).toMatchObject({ holds: 0, notMoved: [] });
});
