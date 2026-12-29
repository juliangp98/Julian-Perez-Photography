import { test, expect } from "@playwright/test";
import { bundleCatalog, bundleHasService } from "../../src/lib/bundles";
import { emailMoney, moneyTokens } from "../../src/lib/email/money-tokens";
import { formatDollars } from "../../src/lib/money";
import { PRICES_FROM, alonePricesFor, earlierPrices, keepsEarlierPrices, pricesFor } from "../../src/lib/price-history";
import { QUESTIONNAIRES, formAtPrices, getQuestionnaire, type Questionnaire } from "../../src/lib/questionnaires";
import { services } from "../../src/lib/services-data";
import type { ServiceCategory } from "../../src/lib/types";

// The prices a project keeps (src/lib/price-history.ts): one created before
// the day today's prices start, by the studio's calendar, reads the ones it
// began under, by service and name, in its emails, on its Call tab, in its
// add-ons and in its questionnaire. The services list's own sentences name
// only prices that are on the list. Run without a browser or server.

const BEFORE_DAY = "2026-12-22T17:00:00Z";
// Half past eleven at night on December 23 in Virginia, the next day in UTC.
const LATE_EVE = "2026-12-24T04:30:00Z";
const FIRST_MOMENT = "2026-12-24T05:00:00Z";
const AFTER_DAY = "2027-03-10T17:00:00Z";

const service = (slug: string) => services.find((s) => s.slug === slug)!;
const packageOf = (s: ServiceCategory, name: string) => s.packages.find((p) => p.name === name)!;
const addOnOf = (s: ServiceCategory, name: string) => s.addOns!.find((a) => a.name === name)!;

test("a project created before the day keeps the earlier prices, and one from that day on reads today's", () => {
  expect(PRICES_FROM).toBe("2026-12-24");
  for (const at of [BEFORE_DAY, LATE_EVE]) {
    expect(keepsEarlierPrices(at), at).toBe(true);
    expect(packageOf(pricesFor(service("weddings"), at), "Silver"), at).toMatchObject({ price: "$2,800", priceYear: "2026" });
  }
  for (const at of [FIRST_MOMENT, AFTER_DAY, undefined, "", "not a day"]) {
    expect(keepsEarlierPrices(at), String(at)).toBe(false);
    // The catalog's own object, so nothing on it is marked.
    expect(pricesFor(service("weddings"), at), String(at)).toBe(service("weddings"));
  }
  expect(packageOf(service("weddings"), "Silver")).toMatchObject({ price: "$3,200" });
  expect(packageOf(service("weddings"), "Silver").priceYear).toBeUndefined();
});

test("a name the earlier list doesn't have keeps today's price, and one whose price didn't change isn't marked", () => {
  const newborn = pricesFor(service("newborn"), BEFORE_DAY);
  expect(packageOf(newborn, "Cake Smash")).toEqual(packageOf(service("newborn"), "Cake Smash"));
  expect(packageOf(newborn, "First Year Bundle")).toEqual(packageOf(service("newborn"), "First Year Bundle"));
  expect(packageOf(newborn, "Newborn In-Home")).toMatchObject({ price: "$525", priceYear: "2026" });
  // Only the price goes back.
  expect(packageOf(newborn, "Newborn In-Home").inclusions).toEqual(packageOf(service("newborn"), "Newborn In-Home").inclusions);
  // A service, or a name, the list never had.
  const own = { slug: "newborn", packages: [{ name: "constructor", price: "$1", inclusions: [] }] } as Pick<ServiceCategory, "slug" | "packages" | "addOns">;
  expect(earlierPrices(own).packages).toEqual(own.packages);
  const unknown = { ...own, slug: "drone-shows" as ServiceCategory["slug"] };
  expect(earlierPrices(unknown)).toBe(unknown);
});

test("a package whose coverage line changed with its price shows the earlier one beside the earlier price", () => {
  const coverage = (at: string, name: string) => packageOf(pricesFor(service("weddings"), at), name).duration;
  expect(coverage(FIRST_MOMENT, "Mini")).toBe("Ceremony + portraits + newlywed shots (up to 90 minutes)");
  expect(coverage(LATE_EVE, "Mini")).toBe("Ceremony + portraits + newlywed shots");
  expect(coverage(FIRST_MOMENT, "Essentials")).toBe("Prep, ceremony, key reception events (up to 6 hours)");
  expect(coverage(LATE_EVE, "Essentials")).toBe("Prep, ceremony, key reception events");
  // One that kept its line has it at either price.
  expect(coverage(LATE_EVE, "Silver")).toBe(coverage(FIRST_MOMENT, "Silver"));
});

test("a couple who booked before the packages changed keep what theirs included", () => {
  const listOf = (at: string, name: string) => packageOf(pricesFor(service("weddings"), at), name).inclusions;
  expect(listOf(LATE_EVE, "Premium")).toContain("Album or engagement session (your choice)");
  expect(listOf(FIRST_MOMENT, "Premium")).not.toContain("Album or engagement session (your choice)");
  for (const line of ["45-minute engagement session included", "Wedding photo album included"]) {
    expect(listOf(FIRST_MOMENT, "Premium")).toContain(line);
  }
  expect(listOf(LATE_EVE, "Platinum").join()).not.toContain("2 weeks");
  expect(listOf(FIRST_MOMENT, "Platinum").join()).toContain("Full gallery in 2 weeks");
  // Their own form still asks about the choice.
  const asked = (at: string) =>
    formAtPrices(getQuestionnaire("weddings")!, at).sections.flatMap((s) => s.fields).find((f) => f.id === "engagementWanted")?.help;
  expect(asked(LATE_EVE)).toContain("you choose between the session and an heirloom album");
  expect(asked(FIRST_MOMENT)).toBe("It's 45 minutes with Silver or Premium, and 2 hours with Platinum.");
  // One whose list didn't change reads today's.
  expect(listOf(LATE_EVE, "Silver")).toEqual(listOf(FIRST_MOMENT, "Silver"));
  // An email lists the package as they booked it.
  const emailed = (at: string) => {
    const session = { id: "s", status: "booked", serviceType: "weddings", package: "Premium", createdAt: at };
    return moneyTokens(session, null, emailMoney(session, null, { today: "2027-02-01" }), {
      origin: "https://example.com",
      services: services.map((s) => pricesFor(s, at)),
    }).packageInclusions;
  };
  expect(emailed(LATE_EVE)).toContain("- Album or engagement session (your choice)");
  expect(emailed(FIRST_MOMENT)).toContain("- 45-minute engagement session included\n- Wedding photo album included");
});

test("add-ons go back by name, and one that was replaced is still offered to a project from before", () => {
  const engagements = pricesFor(service("engagements-couples"), BEFORE_DAY);
  expect(addOnOf(engagements, "Rush gallery delivery (48 hours)")).toMatchObject({ price: "$75", priceYear: "2026" });
  expect(addOnOf(engagements, "Extra 30 minutes of coverage")).toEqual({ name: "Extra 30 minutes of coverage", price: "$100" });
  for (const [slug, name, price] of [
    ["engagements-couples", "Extra hour of coverage", "$150"],
    ["graduation", "Extra hour of coverage", "$150"],
    ["newborn", "Extended in-home session (+1 hour)", "$150"],
    ["maternity", "Studio rental", "$100"],
    ["portraiture", "Studio rental", "$100"],
    ["modeling", "Studio rental", "$150"],
  ] as const) {
    const today = service(slug).addOns!;
    expect(today.map((a) => a.name), slug).not.toContain(name);
    expect(pricesFor(service(slug), BEFORE_DAY).addOns!.map((a) => a.name), slug).toEqual([...today.map((a) => a.name), name]);
    expect(addOnOf(pricesFor(service(slug), BEFORE_DAY), name), slug).toEqual({ name, price, priceYear: "2026" });
    expect(pricesFor(service(slug), FIRST_MOMENT).addOns, slug).toBe(today);
    // Not twice, on a list that still has it.
    const listed = { ...service(slug), addOns: [{ name, price }] };
    expect(pricesFor(listed, BEFORE_DAY).addOns, slug).toEqual([{ name, price }]);
  }
  // A price in words goes back the same way.
  expect(addOnOf(pricesFor(service("real-estate"), BEFORE_DAY), "Property over 3,500 sq ft").price).toBe("$75 per 1,000 sq ft");
});

test("a rented studio is an add-on with its price by length, and says what it covers", () => {
  const rentals = services
    .map((s) => ({ slug: s.slug, addOns: (s.addOns ?? []).filter((a) => /studio/i.test(a.name)) }))
    .filter((s) => s.addOns.length);
  const hours = { "Studio rental (sessions up to 1 hour)": "$250", "Studio rental (sessions up to 2 hours)": "$350" };
  expect(Object.fromEntries(rentals.map((s) => [s.slug, Object.fromEntries(s.addOns.map((a) => [a.name, a.price]))]))).toEqual({
    maternity: hours,
    portraiture: hours,
    "corporate-headshots": hours,
    modeling: { ...hours, "Studio rental (Editorial)": "$600" },
  });
  for (const a of rentals.flatMap((s) => s.addOns)) expect(a.description, a.name).toContain("If the date changes, you pay");
});

test("a package's note goes back with its price", () => {
  const graduation = pricesFor(service("graduation"), BEFORE_DAY);
  expect(packageOf(graduation, "Study Group Session")).toMatchObject({
    price: "$360",
    priceNote: "Base (2 graduates) · +$60 per additional graduate",
    priceYear: "2026",
  });
  expect(packageOf(service("graduation"), "Study Group Session")).toMatchObject({
    price: "$350",
    priceNote: "Base (2 graduates) · +$50 per additional graduate",
  });
  // A note added since isn't put on the earlier price.
  const noted = {
    slug: "weddings" as const,
    packages: [{ name: "Mini", price: "$900", priceNote: "Per hour", inclusions: [] }],
  } as Pick<ServiceCategory, "slug" | "packages" | "addOns">;
  expect(earlierPrices(noted).packages[0]).toMatchObject({ price: "$800", priceNote: undefined });
});

test("an email names the price the project began under, its per-person note with it", () => {
  const price = (at: string, serviceType: string, name: string) => {
    const session = { id: "s", status: "inquiry", serviceType, package: name, createdAt: at };
    const money = emailMoney(session, null, { today: "2027-02-01" });
    return moneyTokens(session, null, money, {
      origin: "https://example.com",
      services: services.map((s) => pricesFor(s, at)),
    }).packagePrice;
  };
  expect(price(LATE_EVE, "weddings", "Essentials")).toBe("$2,400");
  expect(price(FIRST_MOMENT, "weddings", "Essentials")).toBe("$2,500");
  expect(price(LATE_EVE, "corporate-headshots", "Team Bundle")).toBe("$125, per person · minimum 5 people");
  expect(price(FIRST_MOMENT, "corporate-headshots", "Team Bundle")).toBe("$150, per person · minimum 5 people");
});

test("a form's help lines name the listed prices, and a project's own form the ones it began under", () => {
  const help = (q: Questionnaire, start: string) =>
    q.sections.flatMap((s) => s.fields).find((f) => f.help?.startsWith(start))?.help;
  const at = (slug: string, start: string, when?: string) => help(formAtPrices(getQuestionnaire(slug)!, when), start);
  for (const [slug, start, today, earlier] of [
    ["weddings", "Essentials is solo", "second shooter is a $500 add-on", "second shooter is a $400 add-on"],
    ["weddings", "Mini coverage", "runs up to 90 minutes", "runs ~2 hours total"],
    ["graduation", "Study Group base", "each additional grad is +$50.", "each additional grad is +$60."],
    ["graduation", "Family Graduation base", "each additional family member is +$25.", "each additional family member is +$25."],
    ["graduation", "Permit handling", "is a $150 add-on", "is a $150 add-on"],
    ["corporate-headshots", "Team Bundle has", "at $150/person", "at $125/person"],
    ["brand-commercial", "Product / Lifestyle", "are $100 per 5.", "are $75 per 5."],
    ["wedding-films", "Available as", "a $500 a la carte", "a $900 a la carte"],
  ] as const) {
    expect(at(slug, start), slug).toContain(today);
    expect(at(slug, start, FIRST_MOMENT), slug).toContain(today);
    expect(at(slug, start, LATE_EVE), slug).toContain(earlier);
  }
  // Every line that names a price found it on the list; the Mini's names a
  // length. The engagement session's names what the packages include.
  for (const q of Object.values(QUESTIONNAIRES)) {
    for (const f of q.sections.flatMap((s) => s.fields)) {
      if (f.earlierHelp === undefined || f.id === "engagementWanted") continue;
      for (const line of [f.help, f.earlierHelp]) expect(line, `${q.slug}: ${f.id}`).toMatch(/\$\d|\d (?:minutes|hours)/);
    }
  }
});

test("a form holds only the lines it shows, so a page's source never names the other prices", () => {
  const written = (line: string) => JSON.stringify(line).slice(1, -1);
  for (const q of Object.values(QUESTIONNAIRES)) {
    const lines = q.sections.flatMap((s) => s.fields).filter((f) => f.earlierHelp && f.earlierHelp !== f.help);
    for (const [when, shown, hidden] of [
      [undefined, "help", "earlierHelp"],
      [FIRST_MOMENT, "help", "earlierHelp"],
      [LATE_EVE, "earlierHelp", "help"],
    ] as const) {
      const form = JSON.stringify(formAtPrices(q, when));
      expect(form, q.slug).not.toContain("earlierHelp");
      for (const f of lines) {
        expect(form, `${q.slug}: ${f.id}`).toContain(written(f[shown]!));
        expect(form, `${q.slug}: ${f.id}`).not.toContain(written(f[hidden]!));
      }
    }
  }
});

test("a bundle's sessions are compared at the same prices for every project, whenever it was made", () => {
  for (const s of services) {
    // The catalog's own object: today's prices, none of them marked.
    for (const at of [BEFORE_DAY, LATE_EVE, FIRST_MOMENT, AFTER_DAY, undefined, "", "not a day"]) {
      expect(alonePricesFor(s, at), `${s.slug}, ${at}`).toBe(s);
    }
  }
  expect(packageOf(pricesFor(service("maternity"), LATE_EVE), "Signature").price).not.toBe("$600");
  expect(packageOf(alonePricesFor(service("maternity"), LATE_EVE), "Signature").price).toBe("$600");
});

test("a new price on the First Year Bundle reaches a project from before the day", () => {
  const newborn = service("newborn");
  const raised = {
    ...newborn,
    packages: newborn.packages.map((p) => (p.name === "First Year Bundle" ? { ...p, price: "$1,450" } : p)),
  };
  expect(packageOf(pricesFor(raised, BEFORE_DAY), "First Year Bundle")).toEqual(packageOf(raised, "First Year Bundle"));
});

// Amounts a page's sentences may name beside its own list: what its bundles
// cost and their payments, and the wedding credit.
const WEDDING_PRICES = ["Silver", "Premium", "Platinum"].map((name) => packageOf(service("weddings"), name).price);
const CREDIT_WORDS = [...WEDDING_PRICES, "$100", "$350"];
const bundleWords = (slug: string) =>
  bundleCatalog(services)
    .offered.filter((b) => bundleHasService(b, slug))
    .flatMap((b) => [b.priceCents, ...b.payments].map(formatDollars));

test("every price a service's sentences name is one on its list, a bundle's or the wedding credit", () => {
  const amounts = (text: string | undefined) => text?.match(/\$\d{1,3}(?:,\d{3})*/g) ?? [];
  for (const s of services) {
    const listed = new Set([
      ...s.packages.flatMap((p) => amounts(`${p.price} ${p.priceNote ?? ""}`)),
      ...(s.addOns ?? []).flatMap((a) => amounts(a.price)),
      ...bundleWords(s.slug),
      ...(s.slug === "engagements-couples" ? CREDIT_WORDS : []),
    ]);
    const words = [
      s.tagline,
      s.description,
      ...(s.intro ?? []),
      ...(s.guides ?? []).flatMap((g) => [g.question, g.line]),
      s.packagesNote,
      s.pricingNote,
      ...s.packages.flatMap((p) => [p.tagline, p.honestyNote, ...p.inclusions]),
      ...(s.faqs ?? []).flatMap((f) => [f.question, f.answer]),
    ];
    for (const text of words) {
      for (const amount of amounts(text)) expect(listed.has(amount), `${s.slug}: ${amount} in "${text}"`).toBe(true);
    }
  }
});
