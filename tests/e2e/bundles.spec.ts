import { test, expect } from "@playwright/test";
import { bundleContract, CONTRACT_BLOCK, type ContractSession } from "../../src/lib/bundle-contract";
import {
  aboutBundle,
  askingLine,
  BUNDLES,
  bundleById,
  bundleCard,
  bundleCatalog,
  bundleFacts,
  bundleFits,
  bundleHasService,
  bundleHubLine,
  bundleInclusions,
  bundleInquiryHref,
  bundleNamed,
  bundlePayments,
  bundlePriceLine,
  bundleRetainer,
  bundlesBeside,
  bundleSchedule,
  bundleSessionNames,
  bundleStartedLine,
  bundleStartLine,
  bundlesToCheck,
  bundleTextProblem,
  isBundleSessionName,
  isOwnPackage,
  matchSessions,
  missingBundleLine,
  packageByName,
  realPackage,
  serviceBundleProblems,
  servicesSharingBundles,
  sessionLines,
  startingSession,
  STUDIO_BUNDLES,
  studioField,
  studioPriceNote,
  studioPriceRefusal,
  type Bundle,
  type BundleId,
  type BundleSettings,
} from "../../src/lib/bundles";
import type { BookingMoney, BookingView } from "../../src/lib/bookings";
import { getBundles } from "../../src/lib/bundle-catalog";
import { emailMoney, moneyTokens } from "../../src/lib/email/money-tokens";
import { earliestMade } from "../../src/lib/price-history";
import { getQuestionnaire } from "../../src/lib/questionnaires";
import { services } from "../../src/lib/services-data";
import type { AddOn, Package, ServiceCategory, ServiceSlug } from "../../src/lib/types";

// The bundles (src/lib/bundles.ts) and the contract text made from them
// (src/lib/bundle-contract.ts), as pure functions: what each one costs, what
// Studio takes for a price, what leaves one out, the words every surface
// shares, and which of a booking's sessions is which. Studio's prices are
// passed in, since the suite has no Studio. Run without a browser or server.

// Studio's boxes, given here by bundle id.
const offeredWith = (boxes: Partial<Record<BundleId, BundleSettings[string]>> = {}, from: ServiceCategory[] = services) =>
  bundleCatalog(from, Object.fromEntries(Object.entries(boxes).map(([id, box]) => [studioField(id as BundleId), box]))).offered;
const find = (bundles: Bundle[], id: BundleId) => {
  const bundle = bundles.find((b) => b.id === id);
  expect(bundle, `${id} is offered`).toBeDefined();
  return bundle!;
};
const today = (id: BundleId) => find(offeredWith(), id);
const priced = (price: number | null, id: BundleId = "maternity-newborn") => find(offeredWith({ [id]: { price } }), id);
const definition = (id: BundleId) => bundleById(id)!;

// The catalog with one service changed.
const withService = (slug: ServiceSlug, change: (s: ServiceCategory) => ServiceCategory) =>
  services.map((s) => (s.slug === slug ? change(s) : s));
const withPackage = (slug: ServiceSlug, name: string, over: Partial<Package>) =>
  withService(slug, (s) => ({ ...s, packages: s.packages.map((p) => (p.name === name ? { ...p, ...over } : p)) }));
const missingFrom = (from: ServiceCategory[]) =>
  Object.fromEntries(bundleCatalog(from).missing.map((m) => [m.id, m.reason]));

// ── The definitions ──

test("all five cost what they should: price, payments, retainer, the prices alone and the Square item", () => {
  expect(bundleCatalog(services).missing).toEqual([]);
  const row = (b: Bundle) => [
    b.name,
    b.priceCents / 100,
    b.payments.map((p) => p / 100),
    b.retainerCents / 100,
    (b.payments[0] - b.retainerCents) / 100,
    [...b.sessions.map((s) => s.aloneCents! / 100), ...(b.prints ? [b.prints.aloneCents! / 100] : [])],
    b.separatelyCents! / 100,
    b.squareItem,
  ];
  expect(offeredWith().map(row)).toEqual([
    ["First Year Bundle", 1400, [500, 450, 450], 280, 220, [700, 350, 450, 100], 1600, "Bundle: First Year"],
    ["Maternity + Newborn", 1200, [600, 600], 240, 360, [600, 700], 1300, "Bundle: Maternity + Newborn"],
    ["Maternity + First Year", 1800, [450, 450, 450, 450], 360, 90, [600, 700, 350, 450, 100], 2200, "Bundle: Maternity + First Year"],
    ["Proposal + Engagement", 700, [350, 350], 140, 210, [450, 350], 800, "Bundle: Proposal + Engagement"],
    ["Family Twice a Year", 900, [450, 450], 180, 270, [500, 500], 1000, "Bundle: Family Twice a Year"],
  ]);
  expect(offeredWith().every((b) => b.saves)).toBe(true);
  expect(BUNDLES.map((b) => b.sessions.map((s) => `${s.service}: ${s.package}`))).toEqual([
    ["newborn: Newborn In-Home", "newborn: Milestone Mini", "newborn: Cake Smash"],
    ["maternity: Signature", "newborn: Newborn In-Home"],
    ["maternity: Signature", "newborn: Newborn In-Home", "newborn: Milestone Mini", "newborn: Cake Smash"],
    ["engagements-couples: Surprise Proposal", "engagements-couples: Essentials"],
    ["family-portraits: Signature", "family-portraits: Signature"],
  ]);
});

test("a First Year session has the 60 photos its package promises, wherever it is described", () => {
  const firstYear = services.find((s) => s.slug === "newborn")!.packages.find((p) => p.name === "First Year Bundle")!;
  expect(firstYear.inclusions).toContain("60+ edited photos per session");
  const milestone = services.find((s) => s.slug === "newborn")!.packages.find((p) => p.name === "Milestone Mini")!;
  expect(milestone.inclusions.join("\n")).toContain("40+ edited photos");
  expect(today("first-year").sessions.map((s) => s.photos)).toEqual([60, 60, 60]);
  const sitter = "6-month sitter session: 45 minutes, 60+ edited photos";
  for (const id of ["first-year", "maternity-first-year"] as const) {
    const bundle = today(id);
    expect(bundleCard(bundle).inclusions).toContain(`${sitter}, $350 alone`);
    expect(bundleInclusions(bundle)).toContain(sitter);
    expect(bundleFacts(bundle)).toContain(`${sitter}.`);
  }
});

test("a bundle is found by its id, by its name in any case, and by its services", () => {
  expect(BUNDLES.map((b) => bundleById(b.id))).toEqual([...BUNDLES]);
  expect([undefined, null, "", "Maternity-Newborn", "__proto__", "x".repeat(500)].map((id) => bundleById(id))).toEqual(Array(6).fill(undefined));
  for (const b of BUNDLES) expect(bundleNamed(`  ${b.name.toUpperCase()} `)?.id).toBe(b.id);
  expect(["", "  ", undefined, null, "Mat/Newborn", "Signature"].map((name) => bundleNamed(name))).toEqual(Array(6).fill(undefined));
  expect(bundleHasService(definition("maternity-newborn"), "newborn")).toBe(true);
  expect(bundleHasService(definition("maternity-newborn"), "weddings")).toBe(false);

  const beside = Object.fromEntries(services.map((s) => [s.slug, bundlesBeside(BUNDLES, s.slug).map((b) => b.name)]).filter(([, b]) => b.length));
  expect(beside).toEqual({
    maternity: ["Maternity + Newborn", "Maternity + First Year"],
    newborn: ["Maternity + Newborn", "Maternity + First Year"],
    "engagements-couples": ["Proposal + Engagement"],
    "family-portraits": ["Family Twice a Year"],
  });
  // First Year is one of the newborn service's own packages.
  expect(BUNDLES.filter((b) => isOwnPackage(b, "newborn")).map((b) => b.id)).toEqual(["first-year"]);
  expect(BUNDLES.filter((b) => isOwnPackage(b, "maternity") || isOwnPackage(b, undefined))).toEqual([]);
});

test("the pages that show each other's prices refresh together", () => {
  const shared = Object.fromEntries(services.map((s) => [s.slug, servicesSharingBundles(s.slug)]).filter(([, with_]) => with_.length));
  expect(shared).toEqual({ maternity: ["newborn"], newborn: ["maternity"] });
  expect(servicesSharingBundles("no-such-service")).toEqual([]);
});

// ── The payments ──

test("the payments of every whole-dollar price add up, none is $0, and the retainer is less than the first", () => {
  const wrong: string[] = [];
  for (const sessions of [2, 3, 4]) {
    for (let price = 1; price <= 5000; price++) {
      const cents = price * 100;
      const payments = bundlePayments(cents, sessions);
      const retainer = bundleRetainer(cents);
      const right =
        payments.reduce((a, b) => a + b, 0) === cents &&
        payments.every((p) => p > 0) &&
        payments.slice(1).every((p) => p % 5000 === 0) &&
        (payments.length === sessions || (payments.length === 1 && price < 50 * sessions)) &&
        retainer * 5 === cents &&
        retainer < payments[0];
      if (!right) wrong.push(`$${price} for ${sessions}`);
    }
  }
  expect(wrong).toEqual([]);
});

test("a payment is due on its session's day only while every one before it has a day and the days run in order", () => {
  const due = (...days: (string | undefined)[]) => bundleSchedule(120000, days).map((p) => p.dueAt);
  expect(bundleSchedule(120000, ["2028-03-04", "2028-06-10"])).toEqual([
    { kind: "retainer", label: "Retainer", amountCents: 24000 },
    { kind: "payment", label: "First payment", amountCents: 36000, dueAt: "2028-03-04" },
    { kind: "payment", label: "Second payment", amountCents: 60000, dueAt: "2028-06-10" },
  ]);
  expect(due(undefined, "2028-06-10")).toEqual([undefined, undefined, undefined]);
  expect(due("Fall 2027", "2028-06-10")).toEqual([undefined, undefined, undefined]);
  expect(due("2028-03-04", undefined)).toEqual([undefined, "2028-03-04", undefined]);
  expect(due("2028-06-10", "2028-03-04")).toEqual([undefined, "2028-06-10", undefined]);
  expect(due("2028-03-04", "2028-03-04")).toEqual([undefined, "2028-03-04", "2028-03-04"]);
  // Once one has none, no later one does.
  expect(due("2028-03-04", undefined, "2028-06-10")).toEqual([undefined, "2028-03-04", undefined, undefined]);
  expect(bundleSchedule(180000, ["", "", "", ""]).map((p) => p.label)).toEqual([
    "Retainer",
    "First payment",
    "Second payment",
    "Third payment",
    "Fourth payment",
  ]);
  expect(bundleSchedule(7000, ["2028-03-04", undefined])).toEqual([
    { kind: "retainer", label: "Retainer", amountCents: 1400 },
    { kind: "payment", label: "Payment", amountCents: 5600, dueAt: "2028-03-04" },
  ]);
});

// ── The price in Studio ──

test("what a price typed in Studio is told, and what the site and a booking then use", () => {
  const typed = (price: number | null) => {
    const b = priced(price);
    const card = bundleCard(b);
    return {
      note: studioPriceNote(price, 2),
      price: card.price,
      payments: card.priceNote,
      books: bundleSchedule(b.priceCents, [undefined, undefined]).map((p) => p.amountCents / 100),
    };
  };
  expect(typed(null)).toEqual({
    note: undefined,
    price: "$1,200",
    payments: "$1,300 separately. 2 payments of $600, interest-free.",
    books: [240, 360, 600],
  });
  expect(typed(1250)).toEqual({
    note: undefined,
    price: "$1,250",
    payments: "$1,300 separately. 2 payments: $650 and $600, interest-free.",
    books: [250, 400, 600],
  });
  expect(typed(1225)).toEqual({
    note: "That isn't a multiple of $50. The payments would be $625 and $600.",
    price: "$1,225",
    payments: "$1,300 separately. 2 payments: $625 and $600, interest-free.",
    books: [245, 380, 600],
  });
  expect(typed(1350)).toEqual({
    note: undefined,
    price: "$1,350",
    payments: "2 payments: $700 and $650, interest-free.",
    books: [270, 430, 650],
  });
  expect(typed(1300)).toMatchObject({ note: undefined, price: "$1,300", payments: "2 payments of $650, interest-free." });
  expect(typed(70)).toEqual({
    note: "That isn't a multiple of $50. It would be one payment of $70.",
    price: "$70",
    payments: "$1,300 separately. One payment of $70.",
    books: [14, 56],
  });
  for (const price of [undefined, null, 1200, 1225, 1_000_000]) expect(studioPriceRefusal(price), String(price)).toBeUndefined();
});

test("a price Studio refuses, saved another way, leaves the bundle at the code's", () => {
  for (const price of [0, -50, 1199.5, Number.NaN]) {
    expect(studioPriceRefusal(price), String(price)).toBe("Enter a price in whole dollars, above zero.");
    expect(studioPriceNote(price, 2), String(price)).toBeUndefined();
    expect(priced(price).priceCents, String(price)).toBe(120000);
  }
  expect(studioPriceRefusal(1_000_001)).toBe("That's over $1,000,000. Check the amount.");
  expect(priced(1_000_001).priceCents).toBe(120000);
  expect(priced("1250" as unknown as number).priceCents).toBe(120000);
});

test("an empty part, or a description of only spaces, uses the code's", () => {
  const described = (boxes: Parameters<typeof offeredWith>[0]) => find(offeredWith(boxes), "maternity-newborn").description;
  const own = "One session before the baby arrives and one at home after.";
  expect(described({})).toBe(own);
  expect(described({ "maternity-newborn": null })).toBe(own);
  expect(described({ "maternity-newborn": { price: null, description: null } })).toBe(own);
  expect(described({ "maternity-newborn": { description: "   " } })).toBe(own);
  expect(described({ "maternity-newborn": { description: " Before and after. " } })).toBe("Before and after.");
  expect(bundleCatalog(services, null).offered).toEqual(offeredWith());
  expect(STUDIO_BUNDLES.map((b) => [studioField(b.id), b.description])).toEqual([
    ["maternityNewborn", own],
    ["maternityFirstYear", "From the bump to the first birthday, all in the same style."],
    ["proposalEngagement", "The surprise first, then an engagement session once the secret's out."],
    ["familyTwiceAYear", "Two family sessions, in any two seasons you like."],
  ]);
});

test("the First Year Bundle's price is its package's, and Maternity + First Year keeps its own", () => {
  const at = (price: string) => offeredWith({}, withPackage("newborn", "First Year Bundle", { price }));
  const raised = find(at("$1,450"), "first-year");
  expect(raised.priceCents).toBe(145000);
  expect(raised.payments).toEqual([55000, 45000, 45000]);
  expect(bundlePriceLine(raised)).toBe("$1,600 separately. 3 payments: $550, $450 and $450, interest-free.");
  expect(find(at("$1,450"), "maternity-first-year").priceCents).toBe(180000);
  const cents = find(at("$1,400.99"), "first-year");
  expect(cents.payments).toEqual([50099, 45000, 45000]);
  expect(cents.retainerCents).toBe(28020);
  // Studio's settings have no part for it, and one saved there isn't read.
  expect(find(offeredWith({ "first-year": { price: 1 } }), "first-year").priceCents).toBe(140000);
});

// ── A bundle that can't be described ──

test("a bundle is left out, with the reason, when a page, a package or its price is gone", () => {
  expect(missingFrom(withService("maternity", (s) => ({ ...s, hidden: true })))).toEqual({
    "maternity-newborn": "The Maternity page is hidden.",
    "maternity-first-year": "The Maternity page is hidden.",
  });
  expect(missingFrom(services.filter((s) => s.slug !== "family-portraits"))).toEqual({
    "family-twice-a-year": "The Family Portraits page is gone.",
  });
  const engagements = services.find((s) => s.slug === "engagements-couples")!.title;
  expect(missingFrom(withPackage("engagements-couples", "Essentials", { name: "Classic" }))).toEqual({
    "proposal-engagement": `The ${engagements} page has no package named Essentials.`,
  });
  expect(missingFrom(withPackage("newborn", "First Year Bundle", { price: "Ask me" }))).toEqual({
    "first-year": `The First Year Bundle's price can't be read: "Ask me".`,
  });
  expect(missingFrom(withPackage("newborn", "First Year Bundle", { price: "" }))).toEqual({
    "first-year": "The First Year Bundle has no price.",
  });
  // A service from Studio with no packages at all.
  expect(Object.keys(missingFrom(withService("newborn", (s) => ({ ...s, packages: null as unknown as Package[] }))))).toEqual([
    "first-year",
    "maternity-newborn",
    "maternity-first-year",
  ]);
  // An old link's bundle can still be named, without a price.
  expect(askingLine(definition("maternity-newborn"))).toBe("You're asking about Maternity + Newborn.");
});

test("a package's new price moves the comparison and never the bundle's price", () => {
  const at = (price: string) => find(offeredWith({}, withPackage("newborn", "Newborn In-Home", { price })), "maternity-newborn");
  expect(at("$750")).toMatchObject({ priceCents: 120000, separatelyCents: 135000, saves: true });
  expect(bundleCard(at("$750")).priceNote).toBe("$1,350 separately. 2 payments of $600, interest-free.");

  const dearer = at("$600");
  expect(dearer).toMatchObject({ priceCents: 120000, separatelyCents: 120000, saves: false });
  expect(bundleCard(dearer).priceNote).toBe("2 payments of $600, interest-free.");
  expect(bundleCard(dearer).inclusions.join("\n")).not.toContain("alone");
  expect(bundleHubLine(dearer)).toContain("Separately $1,200, so the page doesn't compare them.");

  const unread = at("Starting at $700");
  expect(unread.priceCents).toBe(120000);
  expect(unread.separatelyCents).toBeUndefined();
  expect(bundleCard(unread).priceNote).toBe("2 payments of $600, interest-free.");
  expect(bundleCard(unread).inclusions.join("\n")).not.toContain("alone");
  expect(bundleHubLine(unread)).toBe("Maternity + Newborn: $1,200, in 2 payments of $600. In Square: Bundle: Maternity + Newborn.");

  // Without the print package only the comparison goes.
  const noPrints = offeredWith({}, withService("newborn", (s) => ({ ...s, addOns: [] as AddOn[] })));
  expect(find(noPrints, "maternity-newborn").saves).toBe(true);
  expect(find(noPrints, "first-year")).toMatchObject({ saves: false, prints: { name: "10 5×7 prints" } });
  expect(bundleCard(find(noPrints, "first-year")).inclusions).toContain("10 5×7 prints");
});

test("the server's read gives the same bundles, and a project from before today's prices compares with today's", async () => {
  expect(await getBundles()).toEqual(bundleCatalog(services));
  expect(await getBundles("2026-11-02T15:00:00Z")).toEqual(bundleCatalog(services));
});

// ── The words ──

test("each card says what its bundle holds, and its prices alone add up to the comparison", () => {
  const cards = Object.fromEntries(offeredWith().map((b) => [b.id, bundleCard(b)]));
  expect(cards["maternity-newborn"]).toEqual({
    name: "Maternity + Newborn",
    tagline: "One session before the baby arrives and one at home after.",
    price: "$1,200",
    priceNote: "$1,300 separately. 2 payments of $600, interest-free.",
    duration: "2 sessions",
    inclusions: [
      "Signature maternity session: 90 minutes, 75+ edited photos, $600 alone",
      "Newborn In-Home session: 2 hours, 60+ edited photos, $700 alone",
    ],
  });
  expect(cards["maternity-first-year"]).toMatchObject({
    priceNote: "$2,200 separately. 4 payments of $450, interest-free.",
    duration: "4 sessions",
    inclusions: [
      "Signature maternity session: 90 minutes, 75+ edited photos, $600 alone",
      "Newborn In-Home session: 2 hours, 60+ edited photos, $700 alone",
      "6-month sitter session: 45 minutes, 60+ edited photos, $350 alone",
      "1-year cake smash: 60 minutes, 60+ edited photos, $450 alone",
      "10 5×7 prints, $100 alone",
    ],
  });
  expect(cards["proposal-engagement"].inclusions).toEqual([
    "Surprise proposal: 1 hour, 50+ edited photos, prints included, $450 alone",
    "Essentials engagement session: 45 minutes, 40+ edited photos, $350 alone",
  ]);
  expect(cards["family-twice-a-year"]).toMatchObject({
    duration: "2 sessions within 18 months",
    inclusions: ["2 Signature family sessions, each 60 minutes, 50+ edited photos, $500 alone"],
  });
  // The line under the First Year Bundle's own card.
  expect(bundlePriceLine(today("first-year"))).toBe("$1,600 separately. 3 payments: $500, $450 and $450, interest-free.");
  // A description of Julian's own can't drop the 18 months.
  const own = find(offeredWith({ "family-twice-a-year": { description: "Spring and fall." } }), "family-twice-a-year");
  expect(bundleCard(own)).toMatchObject({ tagline: "Spring and fall.", duration: "2 sessions within 18 months" });
});

test("the lines for the form, the chat, the hub and the start form", () => {
  expect(bundleInquiryHref(definition("maternity-newborn"), "newborn")).toBe("/inquire?service=newborn&bundle=maternity-newborn");
  expect(askingLine(today("maternity-newborn"))).toBe("You're asking about Maternity + Newborn ($1,200 for 2 sessions).");
  expect(askingLine(today("first-year"))).toBe("You're asking about the First Year Bundle ($1,400 for 3 sessions).");
  expect(BUNDLES.map(aboutBundle)).toEqual([
    "About the First Year Bundle.",
    "About the Maternity + Newborn bundle.",
    "About the Maternity + First Year bundle.",
    "About the Proposal + Engagement bundle.",
    "About the Family Twice a Year bundle.",
  ]);
  expect(BUNDLES.map(bundleSessionNames)).toEqual([
    ["Newborn In-Home session", "6-month sitter session", "1-year cake smash"],
    ["Signature maternity session", "Newborn In-Home session"],
    ["Signature maternity session", "Newborn In-Home session", "6-month sitter session", "1-year cake smash"],
    ["Surprise proposal", "Essentials engagement session"],
    ["2 Signature family sessions"],
  ]);
  expect(bundleFacts(today("maternity-newborn"))).toBe(
    "Maternity + Newborn: $1,200 for 2 sessions. Signature maternity session: 90 minutes, 75+ edited photos. Newborn In-Home session: 2 hours, 60+ edited photos. 2 payments of $600, interest-free.",
  );
  expect(bundleHubLine(today("maternity-newborn"))).toBe(
    "Maternity + Newborn: $1,200, in 2 payments of $600. Separately $1,300. In Square: Bundle: Maternity + Newborn.",
  );
  expect(bundleHubLine(priced(1350))).toBe(
    "Maternity + Newborn: $1,350, in 2 payments: $700 and $650. Separately $1,300, so the page doesn't compare them. In Square: Bundle: Maternity + Newborn.",
  );
  expect(bundleStartLine(today("maternity-newborn"))).toBe(
    "Total $1,200, in 2 payments of $600. The first is split into a $240 retainer and $360. Separately $1,300.",
  );
  expect(bundleStartLine(priced(1350))).toBe("Total $1,350, in 2 payments: $700 and $650. The first is split into a $270 retainer and $430.");
  expect(bundleStartLine(priced(70))).toBe("Total $70, in one payment. It's split into a $14 retainer and $56. Separately $1,300.");
  expect(bundleStartLine(priced(400))).toContain("split into an $80 retainer and $120.");
  expect(bundleStartedLine(today("maternity-newborn"))).toBe("Started. 2 sessions, $1,200: a $240 retainer, then $360 and $600.");
  expect(bundleStartedLine(priced(70))).toBe("Started. 2 sessions, $70: a $14 retainer, then $56.");
});

// ── Studio's own text ──

test("every sentence the pages start with that names a bundle has its right prices", () => {
  for (const s of services) expect(serviceBundleProblems(s, offeredWith()), s.slug).toEqual([]);
  // The questions above the packages leave the prices to the cards.
  for (const slug of ["maternity", "newborn", "engagements-couples", "family-portraits"]) {
    const lines = services.find((s) => s.slug === slug)!.guides!.map((g) => g.line).join(" ");
    expect((lines.match(/\$[\d,]+/g) ?? []).filter((a) => !["$100", "$350"].includes(a)), slug).toEqual([]);
  }
  const maternity = getQuestionnaire("maternity")!.sections.at(-1)!;
  expect(maternity).toMatchObject({
    title: "Related sessions",
    description: "Many clients pair these sessions together. Ticking a box just tells me to include it in your quote. It's not a commitment.",
  });
});

test("an amount beside a bundle's name that isn't one of its own is told, with what the bundle costs", () => {
  const said = (text: string, bundles = offeredWith()) => bundleTextProblem(text, bundles);
  const costs = "Maternity + Newborn is $1,200, in 2 payments of $600.";
  expect(said("Maternity + Newborn is $1,150.")).toBe(`It says $1,150. ${costs}`);
  expect(said("maternity + newborn is $1,150, in 2 payments of $575.")).toBe(`It says $1,150 and $575. ${costs}`);
  for (const right of [
    "Maternity + Newborn is $1,200.",
    "Maternity + Newborn is $1,200, in 2 payments of $600, a $240 retainer first.",
    "Maternity + Newborn costs less than the $600 and $700 sessions alone, $1,300 in all.",
    "Maternity + Newborn takes $50 off for a friend.",
    // A sentence that names no bundle isn't read, even beside one that does.
    "Ask about Maternity + Newborn. A Premium session is $900.",
    "A Premium session is $900.\nAsk about Maternity + Newborn",
    "",
  ]) {
    expect(said(right), right).toBeUndefined();
  }
  expect(said(undefined as unknown as string)).toBeUndefined();
  // The longest name wins, so First Year's own $1,400 isn't Maternity + First Year's.
  expect(said("The Maternity + First Year bundle is $1,400.")).toBe(
    "It says $1,400. Maternity + First Year is $1,800, in 4 payments of $450.",
  );
  expect(said("The First Year Bundle is $1,300.")).toBe("It says $1,300. The First Year Bundle is $1,400, in 3 payments: $500, $450 and $450.");
  // One left out is told on its own line instead.
  expect(said("Maternity + Newborn is $1,150.", offeredWith().filter((b) => b.id !== "maternity-newborn"))).toBeUndefined();
});

test("a price changed in Studio finds each text that still names the old one", () => {
  const now = offeredWith({ "maternity-newborn": { price: 1250 }, "family-twice-a-year": { price: 950 } });
  const found = services.flatMap((s) => serviceBundleProblems(s, now).map((p) => ({ service: s.slug, ...p })));
  expect(found.map((p) => p.service)).toEqual(expect.arrayContaining(["maternity", "family-portraits"]));
  expect(found.every((p) => p.where.startsWith("the FAQ"))).toBe(true);
  expect(found.find((p) => p.service === "family-portraits")!.problem).toBe(
    "It says $900. Family Twice a Year is $950, in 2 payments: $500 and $450.",
  );
  // Each place a page's own words can stand, but for the old note once the
  // questions have taken its place.
  const newborn = services.find((s) => s.slug === "newborn")!;
  const old = "Maternity + Newborn is $1,200.";
  const problem = "It says $1,200. Maternity + Newborn is $1,250, in 2 payments: $650 and $600.";
  const first = (over: object) => serviceBundleProblems({ ...newborn, ...over }, now)[0];
  expect(first({ guides: [], comboNote: old })).toEqual({ where: "the old guiding note", problem });
  expect(first({ comboNote: old })?.where).not.toBe("the old guiding note");
  expect(first({ guides: [{ question: "Both?", line: old, service: "maternity" }] })).toEqual({ where: 'the question "Both?"', problem });
  expect(first({ packagesNote: old })).toEqual({ where: "the note beside Packages", problem });
});

test("the Collections tab lists the bundles the site can't offer first, then each page's text to check, and nothing when all is well", () => {
  expect(bundlesToCheck(bundleCatalog(services), services)).toEqual([]);
  const renamed = bundleCatalog(withPackage("maternity", "Signature", { name: "Classic" }));
  expect(renamed.missing.map((b) => b.name)).toEqual(["Maternity + Newborn", "Maternity + First Year"]);
  const noted = { ...services.find((s) => s.slug === "family-portraits")!, packagesNote: "Family Twice a Year is $850." };
  expect(bundlesToCheck(renamed, [noted])).toEqual([
    ...renamed.missing.map(missingBundleLine),
    `On the ${noted.title} page, check the note beside Packages. It says $850. Family Twice a Year is $900, in 2 payments of $450.`,
  ]);
});

// ── A booking's sessions ──

type Held = { id: string; serviceType: ServiceSlug; package?: string; projectName?: string; includedIn?: string; createdAt?: string };
const held = (id: string, serviceType: ServiceSlug, over: Partial<Held> = {}): Held => ({ id, serviceType, ...over });
const matched = (id: BundleId, sessions: Held[]) =>
  matchSessions(definition(id), sessions).map((m) => [m.session.id, m.real?.name, m.swapped]);

test("each session stands for one of the bundle's: by its name, then its package, then its service", () => {
  // Given out of order, the names decide.
  expect(
    matched("maternity-first-year", [
      held("cake", "newborn", { projectName: "The Lakes' 1-year cake smash" }),
      held("sitter", "newborn", { projectName: "6-Month Sitter Session" }),
      held("home", "newborn"),
      held("bump", "maternity", { package: "Maternity + First Year" }),
    ]),
  ).toEqual([
    ["bump", "Signature maternity session", false],
    ["home", "Newborn In-Home session", false],
    ["sitter", "6-month sitter session", false],
    ["cake", "1-year cake smash", false],
  ]);
  // Then a package of its own.
  expect(matched("proposal-engagement", [held("b", "engagements-couples", { package: "Essentials" }), held("a", "engagements-couples")])).toEqual([
    ["a", "Surprise proposal", false],
    ["b", "Essentials engagement session", false],
  ]);
  // Then the order they're in, and a word that only ends the same way isn't the name.
  expect(
    matched("first-year", [held("1", "newborn", { package: "first year bundle" }), held("2", "newborn"), held("3", "newborn", { projectName: "x1-year cake smash" })]),
  ).toEqual([
    ["1", "Newborn In-Home session", false],
    ["2", "6-month sitter session", false],
    ["3", "1-year cake smash", false],
  ]);
});

test("a session holding another package was swapped, and one the bundle doesn't have comes last", () => {
  expect(matched("maternity-newborn", [held("b", "newborn", { package: "Maternity + Newborn" }), held("a", "maternity", { package: "Premium" })])).toEqual([
    ["a", "Premium maternity session", true],
    ["b", "Newborn In-Home session", false],
  ]);
  expect(matched("proposal-engagement", [held("a", "engagements-couples"), held("b", "engagements-couples", { package: "Premium" })])).toEqual([
    ["a", "Surprise proposal", false],
    ["b", "Premium engagement session", true],
  ]);
  expect(matched("family-twice-a-year", [held("a", "family-portraits"), held("b", "family-portraits", { package: "Mini" }), held("c", "graduation"), held("d", "newborn", { package: "Cake Smash" })])).toEqual([
    ["a", "Signature family session", false],
    ["b", "Mini family session", true],
    ["c", undefined, false],
    ["d", "Cake Smash session", false],
  ]);
  // One session taken out leaves the others as they were.
  expect(matched("maternity-newborn", [held("b", "newborn")])).toEqual([["b", "Newborn In-Home session", false]]);
});

test("a session's real package is the bundle's in a bundle's booking, and its own anywhere else", () => {
  const sessions = [
    held("a", "engagements-couples", { package: "Proposal + Engagement", projectName: "Surprise proposal" }),
    held("b", "engagements-couples"),
  ];
  const booking = { packageName: "proposal + engagement", sessions };
  expect(sessions.map((s) => realPackage(s, booking))).toEqual(["Surprise Proposal", "Essentials"]);
  expect(realPackage(held("c", "newborn", { package: " Cake Smash " }), undefined)).toBe("Cake Smash");
  expect(realPackage(sessions[1], { packageName: "Mat/Newborn", sessions })).toBeUndefined();
  expect(realPackage(held("elsewhere", "newborn", { package: "Cake Smash" }), booking)).toBe("Cake Smash");
});

test("the project becomes the session its package names, else the first of its service", () => {
  const at = (id: BundleId, serviceType: ServiceSlug, pkg?: string) => startingSession(definition(id), { serviceType, package: pkg });
  expect(at("proposal-engagement", "engagements-couples", "Essentials")).toBe(1);
  expect(at("proposal-engagement", "engagements-couples", "Premium")).toBe(0);
  expect(at("maternity-first-year", "newborn", "Maternity + First Year")).toBe(1);
  expect(at("first-year", "newborn", "Cake Smash")).toBe(2);
  expect(at("maternity-newborn", "weddings")).toBe(-1);
});

test("a booking's sessions fit a bundle only one for one, with none swapped", () => {
  const typed = [held("a", "maternity", { package: "Mat/Newborn" }), held("b", "newborn")];
  const fits = (sessions: Held[], name?: string) => BUNDLES.filter((b) => bundleFits(b, sessions, name)).map((b) => b.id);
  expect(fits(typed, "mat/newborn ")).toEqual(["maternity-newborn"]);
  expect(fits(typed)).toEqual([]);
  expect(fits([held("a", "maternity"), held("b", "newborn", { package: "Cake Smash" })])).toEqual([]);
  expect(fits([held("a", "newborn"), held("b", "newborn"), held("c", "newborn")])).toEqual(["first-year"]);
  expect(fits([held("a", "maternity")])).toEqual([]);
});

test("a draft's inclusions give a swapped session its new package's, and never a price", () => {
  const bundle = today("maternity-newborn");
  const sessions = [held("a", "maternity", { package: "Essentials" }), held("b", "newborn", { package: "Maternity + Newborn" })];
  const swapped = bundleInclusions(bundle, { sessions, services });
  const essentials = services.find((s) => s.slug === "maternity")!.packages.find((p) => p.name === "Essentials")!;
  expect(swapped[0]).toMatch(new RegExp(`^Essentials maternity session: ${essentials.duration}, \\d+\\+ edited photos$`));
  expect(swapped[1]).toBe("Newborn In-Home session: 2 hours, 60+ edited photos");
  // Two alike stop sharing a line once one is swapped.
  const family = bundleInclusions(today("family-twice-a-year"), {
    sessions: [held("a", "family-portraits"), held("b", "family-portraits", { package: "Premium" })],
    services,
  });
  expect(family.map((line) => line.split(":")[0])).toEqual(["Signature family session", "Premium family session"]);
  for (const b of offeredWith()) expect(bundleInclusions(b).join("\n"), b.id).not.toContain("$");
  expect(sessionLines([{ service: "newborn", package: "Gone", name: "Newborn In-Home session" }])).toEqual(["Newborn In-Home session"]);
});

// The package an email quotes from a project, on its own or in a booking of
// these sessions.
type Quoted = Held & { status?: string };
const quote = (from: Quoted, booking?: { money: Partial<BookingMoney>; sessions: Quoted[] }, bundles = offeredWith()) => {
  const person = { email: "avery@example.com" };
  const view: BookingView | null = booking
    ? {
        booking: { id: "b", label: "Lake", notes: "", createdAt: "2027-01-05T17:00:00Z", money: { payments: [], ...booking.money } },
        sessions: booking.sessions.map((s) => ({ ...s, ...person })),
        sent: new Map(),
      }
    : null;
  const session = { ...from, ...person };
  const { packageName, packagePrice, packageInclusions } = moneyTokens(
    session,
    view,
    emailMoney(session, view, { today: "2027-02-01" }),
    { origin: "https://example.com", services, bundles },
  );
  return { packageName, packagePrice, packageInclusions };
};
const PAIR_LINES = "- Signature maternity session: 90 minutes, 75+ edited photos\n- Newborn In-Home session: 2 hours, 60+ edited photos";

test("a quote for a project whose package is a bundle has its name, its price and a line for each session", () => {
  const pair = { packageName: "Maternity + Newborn", packagePrice: "$1,200", packageInclusions: PAIR_LINES };
  expect(quote(held("a", "maternity", { package: "Maternity + Newborn" }))).toEqual(pair);
  expect(quote(held("a", "newborn", { package: " maternity + newborn " }))).toEqual(pair);

  const long = quote(held("a", "maternity", { package: "Maternity + First Year" }));
  expect(long.packagePrice).toBe("$1,800");
  expect(long.packageInclusions).toContain("- 6-month sitter session: 45 minutes, 60+ edited photos");
  expect(long.packageInclusions).toMatch(/\n- 10 5×7 prints$/);
  expect(long.packageInclusions).not.toMatch(/40\+|\$/);

  // The First Year Bundle is a newborn package, and quoted as one.
  const own = services.find((s) => s.slug === "newborn")!.packages.find((p) => p.name === "First Year Bundle")!;
  for (const name of ["First Year Bundle", "first year bundle"]) {
    expect(quote(held("a", "newborn", { package: name })), name).toEqual({
      packageName: own.name,
      packagePrice: own.price,
      packageInclusions: own.inclusions.map((i) => `- ${i}`).join("\n"),
    });
  }

  // One that can't be described now keeps its name and leaves the rest to fill in.
  const broken = offeredWith({}, withPackage("maternity", "Signature", { name: "Classic" }));
  expect(quote(held("a", "maternity", { package: "Maternity + Newborn" }), undefined, broken)).toEqual({
    packageName: "Maternity + Newborn",
    packagePrice: undefined,
    packageInclusions: undefined,
  });
});

test("a quote from a bundle's booking names the booking's total, from any of its sessions, and a swapped one by its new package", () => {
  const money = { packageName: "Maternity + Newborn", totalCents: 115000 };
  const bump: Quoted = held("a", "maternity", { package: "Maternity + Newborn" });
  const home: Quoted = held("b", "newborn");
  const total = "$1,150 for your whole booking";
  for (const from of [bump, home]) {
    expect(quote(from, { money, sessions: [bump, home] }), from.id).toEqual({
      packageName: "Maternity + Newborn",
      packagePrice: total,
      packageInclusions: PAIR_LINES,
    });
  }

  // Under way, a session still a lead is in the bundle's price, swapped or not.
  const running = { ...bump, status: "contract-signed" };
  const lead = { ...home, status: "in-conversation" };
  const swapped = { ...lead, package: "Cake Smash" };
  expect(quote(lead, { money, sessions: [running, lead] }).packagePrice).toBe(total);
  const swap = quote(swapped, { money, sessions: [running, swapped] });
  expect(swap).toMatchObject({ packageName: "Maternity + Newborn", packagePrice: total });
  expect(swap.packageInclusions).toMatch(/^- Signature maternity session: .*\n- Cake Smash session: 60 minutes, 60\+ edited photos$/);
  // One the bundle doesn't have is a sale of its own.
  const extra: Quoted = { ...held("c", "graduation", { package: "Signature Graduate" }), status: "in-conversation" };
  expect(quote(extra, { money, sessions: [running, lead, extra] })).toMatchObject({ packageName: "Signature Graduate", packagePrice: "$350" });

  // No total yet, or a bundle that can't be described now.
  expect(quote(bump, { money: { packageName: money.packageName }, sessions: [bump, home] }).packagePrice).toBeUndefined();
  expect(quote(bump, { money, sessions: [bump, home] }, [])).toEqual({
    packageName: "Maternity + Newborn",
    packagePrice: total,
    packageInclusions: undefined,
  });
});

test("another session of a bundle's service, sold beside it, never takes a place or the bundle's price", () => {
  const name = "Family Twice a Year";
  const money = { packageName: name, totalCents: 90000 };
  const spring: Quoted = held("spring", "family-portraits", { package: name, createdAt: "2027-01-05T17:00:00Z" });
  const fall: Quoted = {
    ...held("fall", "family-portraits", { includedIn: name, createdAt: "2027-02-01T17:00:00.001Z" }),
    status: "booked",
  };
  const placed = [["spring", "Signature family session", false], ["fall", "Signature family session", false]];
  // The third session comes last, first or between the bundle's own two.
  for (const [pkg, price] of [["Signature", "$500"], ["Mini", "$300"], ["Premium", "$700"]]) {
    const extra: Quoted = {
      ...held("extra", "family-portraits", { package: pkg, createdAt: "2027-05-01T17:00:00Z" }),
      status: "in-conversation",
    };
    const under = { ...spring, status: "delivered" };
    for (const sessions of [[under, fall, extra], [under, extra, fall], [extra, under, fall]]) {
      const at = `${pkg} at ${sessions.indexOf(extra)}`;
      expect(matched("family-twice-a-year", sessions), at).toEqual([...placed, ["extra", `${pkg} family session`, false]]);
      expect(quote(extra, { money, sessions }), at).toMatchObject({ packageName: pkg, packagePrice: price });
      expect(realPackage(fall, { packageName: name, sessions }), at).toBe("Signature");
      expect(quote(fall, { money, sessions }).packageInclusions, at).toMatch(/^- 2 Signature family sessions/);
    }
  }

  // One swapped by hand has a package of its own and is no longer included in
  // the bundle, so the later one is what was sold beside it.
  const swapped = { ...fall, includedIn: undefined, package: "Premium" };
  const later = held("later", "family-portraits", { package: "Signature", createdAt: "2027-06-01T17:00:00Z" });
  expect(matched("family-twice-a-year", [spring, later, swapped])).toEqual([
    ["spring", "Signature family session", false],
    ["fall", "Premium family session", true],
    ["later", "Signature family session", false],
  ]);

  // A couple's session beside the proposal's bundle leaves the bundle's own.
  const proposal = held("p", "engagements-couples", { package: "Proposal + Engagement", projectName: "Surprise proposal" });
  const engagement = held("e", "engagements-couples", { includedIn: "Proposal + Engagement" });
  const couples = held("c", "engagements-couples", { package: "Essentials" });
  expect(matched("proposal-engagement", [couples, proposal, engagement]).slice(0, 2).map(([id]) => id)).toEqual(["p", "e"]);
});

test("a session out of its booking is known by the name its bundle gave it, unless it has a package of its own", () => {
  const out = (over: Partial<Held>) => packageByName(held("a", "engagements-couples", { projectName: "Surprise proposal", ...over }));
  expect(out({})).toBe("Surprise Proposal");
  expect(out({ package: "Proposal + Engagement" })).toBe("Surprise Proposal");
  expect(out({ package: "Premium" })).toBeUndefined();
  expect(out({ projectName: "Lane engagement" })).toBeUndefined();
  expect(out({ projectName: undefined })).toBeUndefined();
  expect(packageByName(held("a", "weddings", { projectName: "Surprise proposal" }))).toBeUndefined();
});

test("only the names a bundle gives its projects are ones to put a client's beside", () => {
  expect(["6-month sitter session", "1-year cake smash", " surprise proposal "].map(isBundleSessionName)).toEqual([true, true, true]);
  expect(["Newborn In-Home session", "Signature family session", "Our surprise proposal", "", undefined].map(isBundleSessionName)).toEqual(Array(5).fill(false));
});

// ── The contract ──

const BLOCK = `Booked for: [Family members, with the names and ages of any children, and the due date of a baby on the way]
Bundle: [Name], [X] sessions

Session 1: [Type], [when], [length], at least [X] images, [place]. Price if booked alone: $[X]
Session 2: [Type], [when], [length], at least [X] images, [place]. Price if booked alone: $[X]
Session 3: [Type], [when], [length], at least [X] images, [place]. Price if booked alone: $[X]

Delivery: within [X] weeks of each session
Also included: None
Add-ons: None
Travel: Included
Use: Personal

Total price: $[X]
Retainer: $[X] (20% of the total), due when this Contract is signed, unless already paid
Payment plan: [Pay in full / By session / Set payments of $X, $X and $X]
Extra time: $100 per 30 minutes`;

const payment = (cents: number, i: number): BookingMoney["payments"][number] => ({
  id: String(i),
  kind: i === 0 ? "retainer" : "payment",
  label: i === 0 ? "Retainer" : `Payment ${i}`,
  amountCents: cents,
  addedAt: "2027-02-01T15:00:00Z",
});
const moneyOf = (packageName: string, totalCents?: number, payments: number[] = [], over: Partial<BookingMoney> = {}): BookingMoney => ({
  packageName,
  totalCents,
  payments: payments.map(payment),
  ...over,
});
// The turnaround is only in Studio, in days.
const delivered = (days: Partial<Record<ServiceSlug, number>>, from = services) =>
  from.map((s) => ({ ...s, turnaroundDays: days[s.slug] }));
const lineOf = (text: string, start: string) => text.split("\n").find((l) => l.startsWith(start));

test("the contract block is the template's, word for word", () => {
  expect(CONTRACT_BLOCK).toBe(BLOCK);
});

test("the First Year Bundle with every date known fills the whole contract, at the prices of a project from 2026", () => {
  const session = (projectName: string | undefined, eventDate: string, label: string): ContractSession => ({
    serviceType: "newborn",
    package: projectName ? undefined : "First Year Bundle",
    projectName,
    eventDate,
    createdAt: "2026-11-02T15:00:00Z",
    locations: [{ label, address: "12 Example Street" }],
  });
  const details = bundleContract({
    money: moneyOf("First Year Bundle", 140000, [28000, 22000, 45000, 45000]),
    sessions: [
      session(undefined, "2027-03-04", "Home"),
      session("6-month sitter session", "2027-08-21", "Example Park"),
      session("1-year cake smash", "2028-02-19", "Home"),
    ],
    services: delivered({ newborn: 24 }),
  });
  expect(details).toEqual({
    text: `Booked for: [Family members, with the names and ages of any children, and the due date of a baby on the way]
Bundle: First Year Bundle, 3 sessions

Session 1: Newborn In-Home session, March 4, 2027, 2 hours, at least 60 images, Home. Price if booked alone: $700
Session 2: 6-month sitter session, August 21, 2027, 45 minutes, at least 60 images, Example Park. Price if booked alone: $350
Session 3: 1-year cake smash, February 19, 2028, 60 minutes, at least 60 images, Home. Price if booked alone: $450

Delivery: within 4 weeks of each session
Also included: 10 5×7 prints
Add-ons: None
Travel: Included
Use: Personal

Total price: $1,400
Retainer: $280 (20% of the total), due when this Contract is signed, unless already paid
Payment plan: Set payments of $500, $450 and $450
Extra time: $100 per 30 minutes`,
    line: "Still to fill in: who it's for.",
  });
});

test("Maternity + Newborn typed by hand, with nothing known, keeps the template's brackets", () => {
  const details = bundleContract({
    money: moneyOf(" maternity + newborn"),
    sessions: [{ serviceType: "newborn" }, { serviceType: "maternity" }],
    services,
  });
  expect(details).toEqual({
    text: `Booked for: [Family members, with the names and ages of any children, and the due date of a baby on the way]
Bundle: Maternity + Newborn, 2 sessions

Session 1: Signature maternity session, [when], 90 minutes, at least 75 images, [place]. Price if booked alone: $600
Session 2: Newborn In-Home session, [when], 2 hours, at least 60 images, [place]. Price if booked alone: $700

Delivery: within [X] weeks of each session
Also included: None
Add-ons: None
Travel: Included
Use: Personal

Total price: $[X]
Retainer: $[X] (20% of the total), due when this Contract is signed, unless already paid
Payment plan: [Pay in full / By session / Set payments of $X, $X and $X]
Extra time: $100 per 30 minutes`,
    line: "Still to fill in: who it's for, both dates, both places, the delivery time, the total, the retainer, the payment plan.",
  });
  // With a total and no payments, the retainer is 20% of it.
  const totaled = bundleContract({ money: moneyOf("Maternity + Newborn", 120000), sessions: [{ serviceType: "maternity" }, { serviceType: "newborn" }], services })!;
  expect(lineOf(totaled.text, "Retainer")).toBe("Retainer: $240 (20% of the total), due when this Contract is signed, unless already paid");
  expect(lineOf(totaled.text, "Payment plan")).toBe("Payment plan: [Pay in full / By session / Set payments of $X, $X and $X]");
});

test("a booking whose package isn't a bundle's has no contract details", () => {
  for (const name of [undefined, "", "Mat/Newborn", "Signature"]) {
    expect(bundleContract({ money: { packageName: name, payments: [] }, sessions: [{ serviceType: "maternity" }], services }), String(name)).toBeNull();
  }
  expect(bundleContract({ money: undefined, sessions: [], services })).toBeNull();
});

test("the line under Copy names what's left, a swap, a credit, uncounted prints and add-ons", () => {
  const all = delivered({ maternity: 14, newborn: 20, "engagements-couples": 7 });
  const made = (money: BookingMoney, sessions: ContractSession[], from = all) => bundleContract({ money, sessions, services: from })!;
  const paid = [24000, 36000, 60000];
  const placed = { locations: [{ address: "12 Example Street" }] };

  expect(
    made(moneyOf("Maternity + Newborn", 120000, paid), [{ serviceType: "maternity", eventDate: "2027-03-04" }, { serviceType: "newborn", eventDate: "Fall 2027" }]).line,
  ).toBe("Still to fill in: who it's for, session 2's date, both places.");

  // A Surprise Proposal comes with prints the site has no number for.
  const proposal = made(moneyOf("Proposal + Engagement", 70000, [14000, 21000, 35000]), [
    { serviceType: "engagements-couples", projectName: "Surprise proposal", eventDate: "2027-03-04", ...placed },
    { serviceType: "engagements-couples", eventDate: "2027-05-08", ...placed },
  ]);
  expect(lineOf(proposal.text, "Also included")).toBe("Also included: [X] prints from session 1");
  expect(lineOf(proposal.text, "Delivery")).toBe("Delivery: within 1 week of each session");
  expect(proposal.line).toBe("Still to fill in: who it's for, how many prints session 1 has.");

  const swapped = made(moneyOf("Maternity + Newborn", 120000, paid, { creditCents: 10000 }), [
    { serviceType: "maternity", package: "Essentials", eventDate: "2027-03-04", ...placed },
    { serviceType: "newborn", eventDate: "2027-05-08", ...placed, addOns: [{ id: "1", name: "Hand-tied newborn wrap (yours to keep)", price: "$50" }] },
  ]);
  expect(lineOf(swapped.text, "Session 1")).toContain("Session 1: Essentials maternity session, March 4, 2027, ");
  expect(lineOf(swapped.text, "Session 1")).toContain("Price if booked alone: $400");
  expect(lineOf(swapped.text, "Add-ons")).toBe("Add-ons: Hand-tied newborn wrap (yours to keep), $50");
  expect(lineOf(swapped.text, "Delivery")).toBe("Delivery: within 3 weeks of each session");
  expect(swapped.line).toBe(
    "Still to fill in: who it's for, the $100 credit, which this contract has no line for. Session 1 is Essentials, not the bundle's Signature. Check the total. Check that the total covers the add-ons.",
  );

  const premium = made(moneyOf("Maternity + Newborn", 120000, paid), [
    { serviceType: "maternity", package: "Premium", eventDate: "2027-03-04", ...placed },
    { serviceType: "newborn", eventDate: "2027-05-08", ...placed },
  ]);
  expect(premium.line).toBe(
    "Still to fill in: who it's for, how many prints session 1 has. Session 1 is Premium, not the bundle's Signature. Check the total.",
  );
});

test("the contract follows the booking: its own retainer, one payment, a session out or more than the bundle's", () => {
  const pair: ContractSession[] = [{ serviceType: "maternity" }, { serviceType: "newborn" }];
  const text = (money: BookingMoney, sessions = pair, from = services) => bundleContract({ money, sessions, services: from })!.text;
  expect(lineOf(text(moneyOf("Maternity + Newborn", 120000, [30000, 30000, 60000])), "Retainer")).toBe(
    "Retainer: $300, due when this Contract is signed, unless already paid",
  );
  expect(lineOf(text(moneyOf("Maternity + Newborn", 7000, [1400, 5600])), "Payment plan")).toBe("Payment plan: Pay in full");
  expect(lineOf(text(moneyOf("Maternity + Newborn", 120000, [24000, 36000, 50000])), "Payment plan")).toBe(
    "Payment plan: [Pay in full / By session / Set payments of $X, $X and $X]",
  );

  const alone = text(moneyOf("Maternity + Newborn", 120000), [{ serviceType: "newborn" }]);
  expect(lineOf(alone, "Bundle")).toBe("Bundle: Maternity + Newborn, 1 session");
  expect(lineOf(alone, "Session 1")).toContain("Newborn In-Home session");
  expect(alone).not.toContain("Session 2");

  const more = text(moneyOf("Maternity + Newborn", 120000), [
    { serviceType: "graduation", projectName: "Cap and gown" },
    ...pair,
    { serviceType: "newborn", package: "Cake Smash" },
  ]);
  expect(more.match(/^Session \d: [^,]+/gm)).toEqual([
    "Session 1: Signature maternity session",
    "Session 2: Newborn In-Home session",
    expect.stringMatching(/^Session 3: /),
    expect.stringMatching(/^Session 4: /),
  ]);
  expect(more).toContain("Cap and gown, [when], [length], at least [X] images, [place]. Price if booked alone: $[X]");

  // A package renamed after the booking, and a price that can't be read.
  const renamed = text(moneyOf("Maternity + Newborn", 120000), pair, withPackage("maternity", "Signature", { name: "Classic" }));
  expect(lineOf(renamed, "Session 1")).toBe(
    "Session 1: Signature maternity session, [when], [length], at least [X] images, [place]. Price if booked alone: $[X]",
  );
  expect(lineOf(renamed, "Total price")).toBe("Total price: $1,200");
  const unread = text(moneyOf("Maternity + Newborn", 120000), pair, withPackage("newborn", "Newborn In-Home", { price: "Starting at $700" }));
  expect(lineOf(unread, "Session 2")).toBe(
    "Session 2: Newborn In-Home session, [when], 2 hours, at least 60 images, [place]. Price if booked alone: $[X]",
  );
});

test("a booking's prices are those of its first session's day", () => {
  expect(earliestMade([{ createdAt: "2027-02-01T10:00:00Z" }, {}, { createdAt: "2026-12-01T10:00:00Z" }, { createdAt: "no day" }])).toBe("2026-12-01T10:00:00Z");
  expect(earliestMade([])).toBeUndefined();
});
