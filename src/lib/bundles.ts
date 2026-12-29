// The bundles: a short fixed set, each defined once. The code says which
// exist, what sessions each holds and what its Square item is called; Studio's
// Site settings says what each costs and how its card describes it, with the
// code's own to fall back on. The First Year Bundle is a newborn package too,
// so its price is that package's. Payments, retainers and prices alone are
// worked out from those, never typed. Every page, route, draft and form reads
// a bundle from here: by its id, its name or a service, as a card, as the
// lines that describe its sessions, and as the match between a booking's
// sessions and the bundle's own.
//
// Pure, with relative imports only, since the Studio loads it (its Bundles
// group is built from the definitions). `getBundles()` in
// src/lib/bundle-catalog.ts is the server's read of the bundles as they stand
// today.

import type { BookingPayment, BookingSession } from "./bookings";
import { lastOpenStatus, statusRank } from "./client-status";
import { eventDay, listOf, normalizeEmail, studioToday } from "./field-format";
import { titleCaseSlug } from "./labels";
import { AMOUNT_REFUSAL, CENTS_MAX, formatDollars, parseDollars } from "./money";
import { olderNote } from "./service-guides";
import type { Package, ServiceCategory, ServiceSlug } from "./types";

// ── The definitions ──

export type BundleId =
  | "first-year"
  | "maternity-newborn"
  | "maternity-first-year"
  | "proposal-engagement"
  | "family-twice-a-year";

// One session of a bundle: a service's package, and what it's called wherever
// it's described.
export type BundleSession = {
  service: ServiceSlug;
  package: string;
  name: string;
  // Its project is given `name`, where the service's own noun can't tell it
  // from the bundle's others.
  namesProject?: true;
  // The photos the bundle promises for it, where that isn't its package's.
  photos?: number;
};

// Prints a bundle comes with, priced as a service's add-on.
export type BundlePrints = { service: ServiceSlug; addOn: string; name: string };

type Defined = {
  id: BundleId;
  name: string;
  // Its item in Square, which doesn't follow a price changed in Studio.
  squareItem: string;
  // At most four, so the retainer always fits inside the first payment.
  sessions: readonly BundleSession[];
  prints?: BundlePrints;
  // How long its sessions can be spread over, where its card says so.
  within?: string;
  // It names a surprise: a partner on the project is left out of it until the
  // day has passed (isSurprise).
  surprise?: true;
};

// A bundle priced in Site settings: whole dollars and the line under its name,
// each used while Studio's box is empty.
export type StudioBundle = Defined & { price: number; description: string; ownPackage?: undefined };

// A bundle that is also one of a service's packages, which has its price and
// its description.
type PackageBundle = Defined & {
  ownPackage: { service: ServiceSlug; name: string };
  price?: undefined;
  description?: undefined;
};

export type BundleDefinition = StudioBundle | PackageBundle;

const FIRST_YEAR = {
  sessions: [
    { service: "newborn", package: "Newborn In-Home", name: "Newborn In-Home session", photos: 60 },
    { service: "newborn", package: "Milestone Mini", name: "6-month sitter session", namesProject: true, photos: 60 },
    { service: "newborn", package: "Cake Smash", name: "1-year cake smash", namesProject: true, photos: 60 },
  ],
  prints: { service: "newborn", addOn: "Print package (10 × 5×7)", name: "10 5×7 prints" },
} as const satisfies Pick<Defined, "sessions" | "prints">;

const SIGNATURE_MATERNITY = {
  service: "maternity",
  package: "Signature",
  name: "Signature maternity session",
} as const satisfies BundleSession;

const SIGNATURE_FAMILY = {
  service: "family-portraits",
  package: "Signature",
  name: "Signature family session",
} as const satisfies BundleSession;

// The couples package whose session is a surprise, by its name in the services
// list.
export const SURPRISE_PACKAGE = "Surprise Proposal";

const SURPRISE_SESSION = {
  service: "engagements-couples",
  package: SURPRISE_PACKAGE,
  name: "Surprise proposal",
  namesProject: true,
} as const satisfies BundleSession;

export const BUNDLES: readonly BundleDefinition[] = [
  {
    id: "first-year",
    name: "First Year Bundle",
    squareItem: "Bundle: First Year",
    ...FIRST_YEAR,
    ownPackage: { service: "newborn", name: "First Year Bundle" },
  },
  {
    id: "maternity-newborn",
    name: "Maternity + Newborn",
    squareItem: "Bundle: Maternity + Newborn",
    sessions: [
      SIGNATURE_MATERNITY,
      { service: "newborn", package: "Newborn In-Home", name: "Newborn In-Home session" },
    ],
    price: 1200,
    description: "One session before the baby arrives and one at home after.",
  },
  {
    id: "maternity-first-year",
    name: "Maternity + First Year",
    squareItem: "Bundle: Maternity + First Year",
    sessions: [SIGNATURE_MATERNITY, ...FIRST_YEAR.sessions],
    prints: FIRST_YEAR.prints,
    price: 1800,
    description: "From the bump to the first birthday, all in the same style.",
  },
  {
    id: "proposal-engagement",
    name: "Proposal + Engagement",
    squareItem: "Bundle: Proposal + Engagement",
    sessions: [
      SURPRISE_SESSION,
      { service: "engagements-couples", package: "Essentials", name: "Essentials engagement session" },
    ],
    price: 700,
    description: "The surprise first, then an engagement session once the secret's out.",
    surprise: true,
  },
  {
    id: "family-twice-a-year",
    name: "Family Twice a Year",
    squareItem: "Bundle: Family Twice a Year",
    sessions: [SIGNATURE_FAMILY, SIGNATURE_FAMILY],
    within: "18 months",
    price: 900,
    description: "Two family sessions, in any two seasons you like.",
  },
];

// The bundles Site settings prices: all but the one a package prices.
export const STUDIO_BUNDLES: readonly StudioBundle[] = BUNDLES.filter((b): b is StudioBundle => !b.ownPackage);

// A bundle's field in Studio, whose names can't hold a hyphen
// ("maternityNewborn").
export const studioField = (id: BundleId) => id.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());

// The services a bundle's sessions are of, each once.
export function bundleServices(bundle: Pick<BundleDefinition, "sessions">): ServiceSlug[] {
  return [...new Set(bundle.sessions.map((s) => s.service))];
}

// ── Looking one up ──

// The bundle with this id, as an address or a post carries it.
export function bundleById(id: string | null | undefined): BundleDefinition | undefined {
  return BUNDLES.find((b) => b.id === id);
}

const folded = (text: string | null | undefined) => (text ?? "").trim().toLowerCase();

// The bundle a stored package names, its case and outer spaces ignored.
export function bundleNamed(name: string | null | undefined): BundleDefinition | undefined {
  const wanted = folded(name);
  return wanted ? BUNDLES.find((b) => folded(b.name) === wanted) : undefined;
}

// Whether one of the bundle's sessions is of this service.
export function bundleHasService(bundle: Pick<BundleDefinition, "sessions">, service: string | null | undefined): boolean {
  return bundle.sessions.some((s) => s.service === service);
}

// Whether the bundle is one of this service's own packages, as the First Year
// Bundle is of newborn: its card, its price and its place in a list of
// packages are then the package's.
export function isOwnPackage(bundle: { id: BundleId }, service: string | null | undefined): boolean {
  return bundleById(bundle.id)?.ownPackage?.service === service && !!service;
}

// The bundles that include a service, beside its own packages: the cards under
// a service page's packages, and what Details offers after them. Works on
// definitions and on the bundles the site offers alike.
export function bundlesBeside<B extends { id: BundleId; sessions: readonly { service: ServiceSlug }[] }>(
  bundles: readonly B[],
  service: string | null | undefined,
): B[] {
  return bundles.filter((b) => b.sessions.some((s) => s.service === service) && !isOwnPackage(b, service));
}

// The other services whose pages show a bundle this one is part of, so a price
// changed on one page refreshes them all.
export function servicesSharingBundles(service: string): ServiceSlug[] {
  const shared = BUNDLES.filter((b) => bundleHasService(b, service)).flatMap(bundleServices);
  return [...new Set(shared)].filter((s) => s !== service);
}

// ── What Studio's boxes take ──

// Every payment after a bundle's first is a multiple of this, in cents.
const PAYMENT_STEP = 5000;

// What Site settings holds for the bundles, by field name (studioField), as
// Studio saves it. A bundle or a box left out, or null, uses the code's.
export type BundleSettings = Partial<
  Record<string, { price?: number | null; description?: string | null } | null>
>;

// Why Studio won't publish a price, or undefined for one it takes. An empty
// box is fine.
export function studioPriceRefusal(price: unknown): string | undefined {
  if (price === undefined || price === null) return undefined;
  if (typeof price !== "number" || !Number.isInteger(price) || price <= 0) {
    return "Enter a price in whole dollars, above zero.";
  }
  return price * 100 > CENTS_MAX ? AMOUNT_REFUSAL.large : undefined;
}

// What Studio says of a price it takes but whose payments aren't all round
// ones, for a bundle of this many sessions.
export function studioPriceNote(price: unknown, sessions: number): string | undefined {
  if (typeof price !== "number" || studioPriceRefusal(price) || (price * 100) % PAYMENT_STEP === 0) return undefined;
  const payments = bundlePayments(price * 100, sessions).map(formatDollars);
  return `That isn't a multiple of ${formatDollars(PAYMENT_STEP)}. ${
    payments.length === 1 ? `It would be one payment of ${payments[0]}` : `The payments would be ${listOf(payments)}`
  }.`;
}

// ── The payments ──

// A bundle's payments in cents, one for each session: every one after the
// first is an equal share rounded down to $50, and the first takes the rest.
// A price under $50 a session is one payment.
export function bundlePayments(priceCents: number, sessions: number): number[] {
  const later = Math.floor(priceCents / sessions / PAYMENT_STEP) * PAYMENT_STEP;
  if (!later) return [priceCents];
  return [priceCents - later * (sessions - 1), ...Array.from({ length: sessions - 1 }, () => later)];
}

// A bundle's retainer as a share of its price, whatever its services' own is.
export const BUNDLE_RETAINER_PERCENT = 20;

// The retainer: 20% of the price, paid on its own out of the first payment,
// to the nearest cent (only a price with cents isn't already whole).
export const bundleRetainer = (priceCents: number) => Math.round((priceCents * BUNDLE_RETAINER_PERCENT) / 100);

const PAYMENT_LABELS = ["First payment", "Second payment", "Third payment", "Fourth payment"];

export type PlannedPayment = Pick<BookingPayment, "kind" | "label" | "dueAt"> & { amountCents: number };

// The payments a bundle's booking starts with, given its sessions' days in the
// bundle's order (an entry for each session, in any shape eventDay reads): the
// retainer, with no due day, then the rest. A payment is due on its session's
// day only while every one before it has a due day and none is later, so the
// next one asked for is always the earliest.
export function bundleSchedule(
  priceCents: number,
  days: readonly (string | null | undefined)[],
): PlannedPayment[] {
  const payments = bundlePayments(priceCents, days.length);
  const retainer = bundleRetainer(priceCents);
  let last: string | undefined = "";
  return [
    { kind: "retainer", label: "Retainer", amountCents: retainer },
    ...payments.map((amount, i): PlannedPayment => {
      const day = eventDay(days[i]);
      last = last !== undefined && day && day >= last ? day : undefined;
      return {
        kind: "payment",
        label: payments.length === 1 ? "Payment" : PAYMENT_LABELS[i],
        amountCents: i === 0 ? amount - retainer : amount,
        ...(last ? { dueAt: last } : {}),
      };
    }),
  ];
}

// ── What a session is ──

// What the lines below read of the catalog. A service from Studio can come
// with a list missing.
type Catalog = readonly Pick<ServiceCategory, "slug" | "packages" | "addOns">[];

// A session as every surface describes it: the length and photos its package
// gives (the bundle's own photo count first), whether prints come with it, and
// its price booked alone, in cents. What a package doesn't say, or says in a
// way that can't be read, is left out.
export type SessionFacts = Pick<BundleSession, "service" | "package" | "name"> & {
  duration?: string;
  photos?: number;
  prints?: true;
  aloneCents?: number;
};

const packageIn = (services: Catalog, service: string, name: string): Package | undefined =>
  services.find((s) => s.slug === service)?.packages?.find((p) => p.name.trim() === name.trim());

const centsIn = (price: string | undefined) => parseDollars(price ?? "").cents ?? undefined;

export function sessionFacts(session: BundleSession, services: Catalog): SessionFacts {
  const pkg = packageIn(services, session.service, session.package);
  const inclusions = pkg?.inclusions ?? [];
  const photos =
    session.photos ?? Number(inclusions.join("\n").match(/([\d,]+)\+ edited photos/i)?.[1].replace(/,/g, ""));
  const aloneCents = centsIn(pkg?.price);
  return {
    service: session.service,
    package: session.package,
    name: session.name,
    ...(pkg?.duration?.trim() ? { duration: pkg.duration.trim() } : {}),
    ...(photos ? { photos } : {}),
    ...(inclusions.some((i) => /^prints included\b/i.test(i.trim())) ? { prints: true } : {}),
    ...(aloneCents ? { aloneCents } : {}),
  };
}

// The words a session goes by after its package's name, by service.
const SESSION_WORDS: Partial<Record<ServiceSlug, string>> = {
  maternity: "maternity session",
  "engagements-couples": "engagement session",
  "family-portraits": "family session",
};

// What a session swapped to another package is called: "Premium maternity
// session". One a bundle already names after its package keeps that name
// ("Surprise proposal").
function packageSession(service: ServiceSlug, packageName: string): BundleSession {
  const named = BUNDLES.flatMap((b) => b.sessions).find(
    (s) => s.service === service && s.package === packageName && folded(s.name).startsWith(folded(packageName)),
  );
  return { service, package: packageName, name: named?.name ?? `${packageName} ${SESSION_WORDS[service] ?? "session"}` };
}

// Things said once with their count when they're alike ("2 Signature family
// sessions").
function counted<T>(items: readonly T[], key: (item: T) => string): { item: T; count: number }[] {
  const groups = new Map<string, { item: T; count: number }>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.count += 1;
    else groups.set(key(item), { item, count: 1 });
  }
  return [...groups.values()];
}

// A line for each session: "Signature maternity session: 90 minutes, 75+
// edited photos", with its price alone when asked ("$600 alone"). Sessions
// that are the same share one ("2 Signature family sessions, each 60
// minutes, 50+ edited photos").
export function sessionLines(sessions: readonly SessionFacts[], { alone = false }: { alone?: boolean } = {}): string[] {
  const said = (s: SessionFacts) =>
    [
      s.duration,
      s.photos && `${s.photos}+ edited photos`,
      s.prints && "prints included",
      alone && s.aloneCents && `${formatDollars(s.aloneCents)} alone`,
    ]
      .filter(Boolean)
      .join(", ");
  return counted(sessions, (s) => `${s.name}\n${said(s)}`).map(({ item, count }) => {
    const facts = said(item);
    if (count > 1) return `${count} ${item.name}s${facts ? `, each ${facts}` : ""}`;
    return facts ? `${item.name}: ${facts}` : item.name;
  });
}

// A bundle's sessions by name, for a sentence or a fact: "Signature maternity
// session", "Newborn In-Home session", or "2 Signature family sessions".
export function bundleSessionNames(bundle: Pick<BundleDefinition, "sessions">): string[] {
  return sessionLines(bundle.sessions.map(({ service, package: pkg, name }) => ({ service, package: pkg, name })));
}

// Whether a project's name is one a bundle gives its sessions, which is the
// same for every client, so a list of projects adds the client's.
export function isBundleSessionName(name: string | null | undefined): boolean {
  return BUNDLES.some((b) => b.sessions.some((s) => s.namesProject && folded(s.name) === folded(name)));
}

export const sessionCount = (n: number) => `${n} ${n === 1 ? "session" : "sessions"}`;

// ── The bundles as they stand ──

// A bundle the site can offer, with its price and what follows from it.
export type Bundle = Pick<Defined, "id" | "name" | "squareItem" | "within" | "surprise"> & {
  description: string;
  services: ServiceSlug[];
  priceCents: number;
  // What the client pays, one entry a payment, the retainer still in the
  // first (bundlePayments), and that retainer.
  payments: number[];
  retainerCents: number;
  sessions: SessionFacts[];
  prints?: { name: string; aloneCents?: number };
  // Every session and the prints at their prices alone. Missing when one of
  // them can't be read.
  separatelyCents?: number;
  // It costs less than that, so its card compares the two. False when it
  // doesn't, or when that isn't known.
  saves: boolean;
};

// A bundle left out, and why, in a sentence of its own.
export type MissingBundle = Pick<Bundle, "id" | "name" | "services"> & { reason: string };

export type BundleCatalog = { offered: Bundle[]; missing: MissingBundle[] };

type BundledServices = readonly Pick<ServiceCategory, "slug" | "title" | "hidden" | "packages" | "addOns">[];

// Why a bundle can't be described from these services, or undefined when it
// can: a service is hidden or gone, a package is gone or renamed, or the price
// on its own package can't be read.
export function bundleProblem(bundle: BundleDefinition, services: BundledServices): string | undefined {
  const own = bundle.ownPackage;
  for (const { service, package: name } of [
    ...bundle.sessions,
    ...(own ? [{ service: own.service, package: own.name }] : []),
  ]) {
    const page = services.find((s) => s.slug === service);
    if (!page) return `The ${titleCaseSlug(service)} page is gone.`;
    if (page.hidden) return `The ${page.title} page is hidden.`;
    if (!packageIn(services, service, name)) return `The ${page.title} page has no package named ${name}.`;
  }
  if (!own) return undefined;
  const price = packageIn(services, own.service, own.name)?.price?.trim();
  if (!price) return `The ${own.name} has no price.`;
  return centsIn(price) ? undefined : `The ${own.name}'s price can't be read: "${price}".`;
}

// Studio's price for a bundle, or the code's when its box is empty or holds
// one it would refuse (saved by a script).
function settledPrice(bundle: StudioBundle, settings: BundleSettings | null | undefined): number {
  const price = settings?.[studioField(bundle.id)]?.price;
  return (price && !studioPriceRefusal(price) ? price : bundle.price) * 100;
}

function offer(bundle: BundleDefinition, services: BundledServices, settings: BundleSettings | null | undefined): Bundle {
  const own = bundle.ownPackage && packageIn(services, bundle.ownPackage.service, bundle.ownPackage.name);
  const priceCents = bundle.ownPackage ? (centsIn(own?.price) ?? 0) : settledPrice(bundle, settings);
  const sessions = bundle.sessions.map((s) => sessionFacts(s, services));
  const extra = bundle.prints;
  const printsCents =
    extra &&
    centsIn(
      services.find((s) => s.slug === extra.service)?.addOns?.find((a) => a.name.trim() === extra.addOn)?.price,
    );
  const alone = [...sessions.map((s) => s.aloneCents), ...(extra ? [printsCents] : [])];
  const known = alone.filter((cents) => cents !== undefined);
  const separatelyCents = known.length === alone.length ? known.reduce((sum, cents) => sum + cents, 0) : undefined;
  return {
    id: bundle.id,
    name: bundle.name,
    squareItem: bundle.squareItem,
    ...(bundle.within ? { within: bundle.within } : {}),
    ...(bundle.surprise ? { surprise: true } : {}),
    description:
      (bundle.ownPackage ? own?.tagline : settings?.[studioField(bundle.id)]?.description?.trim() || bundle.description) ?? "",
    services: bundleServices(bundle),
    priceCents,
    payments: bundlePayments(priceCents, sessions.length),
    retainerCents: bundleRetainer(priceCents),
    sessions,
    ...(extra ? { prints: { name: extra.name, ...(printsCents ? { aloneCents: printsCents } : {}) } } : {}),
    ...(separatelyCents !== undefined ? { separatelyCents } : {}),
    saves: separatelyCents !== undefined && priceCents < separatelyCents,
  };
}

// Every bundle at Studio's prices (Site settings' `bundles`), with the ones
// that can't be described apart. The prices alone are the ones on these
// services: the hub passes them as they were for a project (alonePricesFor in
// src/lib/price-history.ts).
export function bundleCatalog(services: BundledServices, settings?: BundleSettings | null): BundleCatalog {
  const offered: Bundle[] = [];
  const missing: MissingBundle[] = [];
  for (const bundle of BUNDLES) {
    const reason = bundleProblem(bundle, services);
    if (reason) missing.push({ id: bundle.id, name: bundle.name, services: bundleServices(bundle), reason });
    else offered.push(offer(bundle, services, settings));
  }
  return { offered, missing };
}

// ── The words ──

// The bundle in a sentence: "the First Year Bundle", or its name alone.
const spoken = ({ name }: Pick<Bundle, "name">) => (/\bbundle$/i.test(name) ? `the ${name}` : name);

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// "a $240 retainer", or "an $80" one.
const article = (amount: string) => (/^\$(?:8|1[18](?!\d))/.test(amount) ? "an" : "a");

// "2 payments of $600", "3 payments: $500, $450 and $450" or "one payment".
export function paymentsPhrase(payments: readonly number[]): string {
  if (payments.length === 1) return "one payment";
  const amounts = payments.map(formatDollars);
  const alike = payments.every((p) => p === payments[0]);
  return `${payments.length} payments${alike ? ` of ${amounts[0]}` : `: ${listOf(amounts)}`}`;
}

// What the site says under the heading and the chat says beside the payments.
export const BUNDLE_RETAINER_LINE = `A ${BUNDLE_RETAINER_PERCENT}% retainer when you book counts toward a bundle's first payment.`;

const paymentsSentence = (payments: readonly number[]) =>
  payments.length === 1
    ? `One payment of ${formatDollars(payments[0])}.`
    : `${paymentsPhrase(payments)}, interest-free.`;

// The lines under a bundle's price, on its card and on the First Year Bundle's
// own package: "$1,300 separately. 2 payments of $600, interest-free." The
// comparison is left out when the bundle doesn't cost less.
export function bundlePriceLine({ saves, separatelyCents, payments }: Pick<Bundle, "saves" | "separatelyCents" | "payments">): string {
  const separately = saves && separatelyCents ? `${formatDollars(separatelyCents)} separately. ` : "";
  return separately + paymentsSentence(payments);
}

// A bundle as the card a service page draws (PackageCard). Each price alone
// shows only beside the comparison, so they always add up to it.
export function bundleCard(bundle: Bundle): Package {
  const { prints, saves } = bundle;
  const count = sessionCount(bundle.sessions.length);
  return {
    name: bundle.name,
    tagline: bundle.description,
    price: formatDollars(bundle.priceCents),
    priceNote: bundlePriceLine(bundle),
    duration: bundle.within ? `${count} within ${bundle.within}` : count,
    inclusions: [
      ...sessionLines(bundle.sessions, { alone: saves }),
      ...(prints ? [saves && prints.aloneCents ? `${prints.name}, ${formatDollars(prints.aloneCents)} alone` : prints.name] : []),
    ],
  };
}

// The inquiry form's address with the bundle picked, from a service's page.
export const bundleInquiryHref = (bundle: { id: BundleId }, service: string) =>
  `/inquire?service=${encodeURIComponent(service)}&bundle=${bundle.id}`;

// What the inquiry form says of the bundle it was opened with: its price and
// sessions, or its name alone for one the site can't offer now.
export function askingLine(bundle: { name: string; priceCents?: number; sessions?: readonly unknown[] }): string {
  const cost =
    bundle.priceCents && bundle.sessions
      ? ` (${formatDollars(bundle.priceCents)} for ${sessionCount(bundle.sessions.length)})`
      : "";
  return `You're asking about ${spoken(bundle)}${cost}.`;
}

// The sentence a repeat inquiry's message starts with.
export function aboutBundle(bundle: Pick<Bundle, "name">): string {
  return `About the ${bundle.name}${/\bbundle$/i.test(bundle.name) ? "" : " bundle"}.`;
}

// A bundle's facts for a prompt, the chat's or the call guide's: its price,
// sessions and payments.
export function bundleFacts(bundle: Bundle): string {
  return [
    `${bundle.name}: ${formatDollars(bundle.priceCents)} for ${sessionCount(bundle.sessions.length)}${
      bundle.within ? ` within ${bundle.within}` : ""
    }.`,
    ...bundleInclusions(bundle).map((line) => `${line}.`),
    paymentsSentence(bundle.payments),
  ].join(" ");
}

// Why a bundle is left out, for Julian and Sentry.
export const missingBundleLine = ({ name, reason }: Pick<MissingBundle, "name" | "reason">) =>
  `${name} isn't offered. ${reason}`;

// What to put right in Studio, a line each, for the Collections tab: the
// bundles the site can't offer, then each text whose bundle prices aren't the
// bundle's.
export function bundlesToCheck(
  { offered, missing }: { offered: readonly Bundle[]; missing: readonly MissingBundle[] },
  services: readonly (Parameters<typeof serviceBundleProblems>[0] & Pick<ServiceCategory, "title">)[],
): string[] {
  return [
    ...missing.map(missingBundleLine),
    ...services.flatMap((s) =>
      serviceBundleProblems(s, offered).map(({ where, problem }) => `On the ${s.title} page, check ${where}. ${problem}`),
    ),
  ];
}

// A bundle for Julian, on the Call tab and the Collections tab: its price,
// payments, what its sessions cost separately and its item's name in Square.
export function bundleHubLine(bundle: Bundle): string {
  const { separatelyCents, saves } = bundle;
  const separately = separatelyCents
    ? ` Separately ${formatDollars(separatelyCents)}${saves ? "" : ", so the page doesn't compare them"}.`
    : "";
  return `${bundle.name}: ${formatDollars(bundle.priceCents)}, in ${paymentsPhrase(bundle.payments)}.${separately} In Square: ${bundle.squareItem}.`;
}

// The money a bundle's booking starts with: "Total $1,200, in 2 payments of
// $600. The first is split into a $240 retainer and $360. Separately $1,300."
export function bundleStartLine(bundle: Bundle): string {
  const retainer = formatDollars(bundle.retainerCents);
  const rest = formatDollars(bundle.payments[0] - bundle.retainerCents);
  return [
    `Total ${formatDollars(bundle.priceCents)}, in ${paymentsPhrase(bundle.payments)}.`,
    `${bundle.payments.length === 1 ? "It's" : "The first is"} split into ${article(retainer)} ${retainer} retainer and ${rest}.`,
    ...(bundle.saves && bundle.separatelyCents ? [`Separately ${formatDollars(bundle.separatelyCents)}.`] : []),
  ].join(" ");
}

// What the form says once the booking is made: "Started. 2 sessions, $1,200:
// a $240 retainer, then $360 and $600."
export function bundleStartedLine(bundle: Bundle): string {
  const retainer = formatDollars(bundle.retainerCents);
  const [first, ...later] = bundle.payments;
  return `Started. ${sessionCount(bundle.sessions.length)}, ${formatDollars(bundle.priceCents)}: ${article(retainer)} ${retainer} retainer, then ${listOf([first - bundle.retainerCents, ...later].map(formatDollars))}.`;
}

// ── A booking's sessions and the bundle's ──

// What the match reads of a session.
export type MatchableSession = Pick<
  BookingSession,
  "serviceType" | "package" | "projectName" | "includedIn" | "createdAt"
>;

export type MatchedSession<S> = {
  session: S;
  // The bundle's session it stands for. None for one the bundle doesn't have.
  planned?: BundleSession;
  // What it really is: `planned`, or the package it was swapped to. None for
  // a session with neither.
  real?: BundleSession;
  swapped: boolean;
};

// The package a session holds as its own. A bundle's name never counts: it's
// what the whole booking bought.
function ownPackageOf(session: Pick<MatchableSession, "package">): string | undefined {
  const own = session.package?.trim();
  return own && !bundleNamed(own) ? own : undefined;
}

// Whether a session goes by the name a bundle gives one of its own.
function goesBy(session: Pick<MatchableSession, "projectName">, planned: BundleSession): boolean {
  const name = folded(session.projectName);
  const words = folded(planned.name);
  return name.endsWith(words) && !/[\p{L}\p{N}]$/u.test(name.slice(0, -words.length));
}

// The sessions sold beside a bundle. Where a service has more sessions than
// the bundle has places for it, those left over are the latest made of the
// ones nothing ties to the bundle: no bundle's name as their package or the
// one they're included in, and none of its sessions' names as their own.
function soldBeside<S extends MatchableSession>(
  bundle: Pick<BundleDefinition, "sessions">,
  sessions: readonly S[],
): Set<S> {
  const beside = new Set<S>();
  for (const service of new Set(bundle.sessions.map((p) => p.service))) {
    const places = bundle.sessions.filter((p) => p.service === service);
    const all = sessions.filter((s) => s.serviceType === service);
    const over = all.length - places.length;
    if (over <= 0) continue;
    const made = (s: S) => Date.parse(s.createdAt ?? "") || 0;
    all
      .filter((s) => !bundleNamed(s.package) && !bundleNamed(s.includedIn) && !places.some((p) => goesBy(s, p)))
      .reverse()
      .sort((a, b) => made(b) - made(a))
      .slice(0, over)
      .forEach((s) => beside.add(s));
  }
  return beside;
}

// Each of a booking's sessions (given in session order) with the bundle's
// session it stands for, in the bundle's order, then any the bundle doesn't
// have. They're matched by the name a session was given, then by its own
// package, then by service, in order; always within one service, and never
// one sold beside the bundle (soldBeside). A session holding another package
// was swapped, and that package is its real one.
export function matchSessions<S extends MatchableSession>(
  bundle: Pick<BundleDefinition, "sessions">,
  sessions: readonly S[],
): MatchedSession<S>[] {
  const beside = soldBeside(bundle, sessions);
  const left = new Set(sessions.filter((s) => !beside.has(s)));
  const found = new Map<number, S>();
  for (const fits of [goesBy, (s: S, planned: BundleSession) => ownPackageOf(s) === planned.package, () => true]) {
    bundle.sessions.forEach((planned, i) => {
      if (found.has(i)) return;
      const match = [...left].find((s) => s.serviceType === planned.service && fits(s, planned));
      if (!match) return;
      found.set(i, match);
      left.delete(match);
    });
  }
  const matched = bundle.sessions.flatMap((planned, i): MatchedSession<S>[] => {
    const session = found.get(i);
    if (!session) return [];
    const own = ownPackageOf(session);
    const swapped = !!own && own !== planned.package;
    return [{ session, planned, real: swapped ? packageSession(planned.service, own) : planned, swapped }];
  });
  const others = sessions.filter((s) => left.has(s) || beside.has(s)).map((session): MatchedSession<S> => {
    const own = ownPackageOf(session);
    const service = session.serviceType as ServiceSlug | undefined;
    return { session, ...(own && service ? { real: packageSession(service, own) } : {}), swapped: false };
  });
  return [...matched, ...others];
}

// A session's real package: in a booking whose package is a bundle, the one
// the match gives; anywhere else, the one stored on it. `sessions` is the
// whole booking, in session order. The form it opens, its plan PDF and its
// what-to-wear tips all go by this.
export function realPackage<S extends MatchableSession & { id: string }>(
  session: Pick<MatchableSession, "package"> & { id: string },
  booking: { packageName?: string | null; sessions: readonly S[] } | null | undefined,
): string | undefined {
  const bundle = bundleNamed(booking?.packageName);
  const match = bundle && booking && matchSessions(bundle, booking.sessions).find((m) => m.session.id === session.id);
  return match ? match.real?.package : session.package?.trim() || undefined;
}

// The package a session's own name gives it ("Surprise proposal"), when a
// bundle named it and it holds no package of its own: all that's left to say
// what a session taken out of its bundle's booking was.
export function packageByName(session: MatchableSession): string | undefined {
  if (ownPackageOf(session)) return undefined;
  return BUNDLES.flatMap((b) => b.sessions).find((p) => p.service === session.serviceType && goesBy(session, p))?.package;
}

// ── A surprise ──

// A session that is a surprise proposal, by the package it holds as its own
// or by the name a bundle gave it.
const isProposal = (s: MatchableSession): boolean =>
  folded(ownPackageOf(s)) === folded(SURPRISE_PACKAGE) || goesBy(s, SURPRISE_SESSION);

// Whether this very session is its booking's surprise proposal, for what's
// written to its client about the day: the one that is by its own package or
// name, else the one its booking's bundle gives that place, or that holds a
// surprise's bundle as its package. The booking's other sessions aren't, though
// the secret covers them too (isSurprise). `booking` is as in realPackage.
export function isProposalSession<S extends MatchableSession & { id: string }>(
  session: MatchableSession & { id: string },
  booking: { packageName?: string | null; sessions: readonly S[] } | null | undefined,
): boolean {
  if (isProposal(session)) return true;
  if (booking?.sessions.some(isProposal)) return false;
  return namesSurprise(realPackage(session, booking));
}

// Whether a package's name gives a surprise away: the proposal's own, or a
// bundle's that has it. The name an inquiry asked about counts, before any
// booking exists.
export function namesSurprise(packageName: string | null | undefined): boolean {
  return folded(packageName) === folded(SURPRISE_PACKAGE) || !!bundleNamed(packageName)?.surprise;
}

// What the surprise rule reads of a session.
export type SurpriseSession = MatchableSession & Pick<BookingSession, "id" | "eventDate" | "status" | "statusHistory">;

// Whether a project is a surprise its partner must not learn of: one of its
// booking's sessions (or the project itself, with no booking) is a surprise
// proposal whose day hasn't passed. A session is one by the package it holds
// as its own or by the name a bundle gave it, never by its place in a booking,
// which another session takes once the proposal has left. The day passes when
// the next one starts in the studio's time zone; no date, or one that isn't a
// single day, hasn't passed. A session marked Shot or later has, and so has a
// closed one that got that far (lastOpenStatus); one called off before it was
// shot keeps its day, since the couple may only have put it off. One such
// session covers the whole booking, since its sessions share the couple.
// Where only a package's name says there's a surprise and no session is it (a
// lead asking about the bundle, a proposal renamed), each session that could
// be the proposal counts as one: not a session with another package of its
// own, nor an unnamed one a bundle includes, since the proposal a bundle makes
// always has a name. `booking` is the booking's package and its sessions, in
// session order.
export function isSurprise(
  project: SurpriseSession,
  booking?: { packageName?: string | null; sessions: readonly SurpriseSession[] } | null,
  today: string = studioToday(),
): boolean {
  const passed = (s: SurpriseSession) => {
    const day = eventDay(s.eventDate);
    const reached = lastOpenStatus({ status: s.status, statusHistory: s.statusHistory });
    return (!!day && day < today) || statusRank(reached) >= statusRank("shot");
  };
  return proposalsAmong(project, booking).some((s) => !passed(s));
}

// The sessions that are, or could be, the surprise proposal of a project's
// booking (or the project itself), whether or not its day has passed. isSurprise
// reads them, and a journal post waits for every one of them
// (src/lib/journal-offer.ts).
export function proposalsAmong<S extends SurpriseSession>(
  project: S,
  booking?: { packageName?: string | null; sessions: readonly S[] } | null,
): S[] {
  const listed = booking?.sessions ?? [];
  const sessions = listed.some((s) => s.id === project.id) ? listed : [...listed, project];
  const proposals = sessions.filter(isProposal);
  if (proposals.length) return proposals;
  const named =
    namesSurprise(booking?.packageName) || sessions.some((s) => namesSurprise(s.package) || namesSurprise(s.includedIn));
  const couldBe = (s: S) => !ownPackageOf(s) && !(namesSurprise(s.includedIn) && !s.projectName?.trim());
  return named ? sessions.filter(couldBe) : [];
}

// Whether a project's own row says it's a surprise, or may be one: for the owner
// alone, when its booking couldn't be read and isSurprise can't be asked in full.
export function mayBeSurprise(project: SurpriseSession): boolean {
  return isSurprise(project) || namesSurprise(project.package) || namesSurprise(project.includedIn);
}

// What the rule below reads of a session: what the surprise rule does, and who
// the couple on it are.
export type CoupleSession = SurpriseSession & Pick<BookingSession, "email" | "partnerEmail">;

// Whether a booking of these sessions gives a surprise away: they make one
// (isSurprise), and one session's partner is the client on another. Only a
// session's own partner is left out of it, so the person being proposed to
// would read the booking's name and its bundle's on the session where they're
// the client. A write asks it of the booking as it would stand, before
// writing, and the hub of a booking as it is. `packageName` is the booking's.
// A partner saved with the same session's client's address is that client.
export function givesAwaySurprise(
  sessions: readonly CoupleSession[],
  packageName?: string | null,
  today: string = studioToday(),
): boolean {
  const address = (email: string | undefined) => normalizeEmail(email ?? "");
  const clients = new Set(sessions.map((s) => address(s.email)));
  const swapped = sessions.some((s) => {
    const partner = address(s.partnerEmail);
    return !!partner && partner !== address(s.email) && clients.has(partner);
  });
  return swapped && isSurprise(sessions[0], { packageName, sessions }, today);
}

// Which of a bundle's sessions a project becomes when its booking is started:
// the one its package names, else the first of its service. Its place in
// `sessions`, or -1 when the bundle has none of its service.
export function startingSession(
  bundle: Pick<BundleDefinition, "sessions">,
  project: Pick<MatchableSession, "serviceType" | "package">,
): number {
  const own = project.package?.trim();
  const named = bundle.sessions.findIndex((s) => s.service === project.serviceType && s.package === own);
  return named >= 0 ? named : bundle.sessions.findIndex((s) => s.service === project.serviceType);
}

// Whether a booking's sessions are this bundle's, one for one, with none
// swapped, so its package can be offered by its right name. `typed` is the
// name the booking has now, which its first session usually holds too.
export function bundleFits(
  bundle: Pick<BundleDefinition, "sessions">,
  sessions: readonly MatchableSession[],
  typed?: string | null,
): boolean {
  const held = sessions.map((s) => (typed && folded(s.package) === folded(typed) ? { ...s, package: undefined } : s));
  const matched = matchSessions(bundle, held);
  return (
    sessions.length === bundle.sessions.length && matched.every((m) => m.planned && !m.swapped)
  );
}

// What a bundle includes, for an email: a line for each session with its
// length, photos and any prints, then the bundle's own prints, never a price.
// With a booking's sessions (in session order), one that was swapped is
// described by its new package.
export function bundleInclusions(
  bundle: Bundle,
  booked?: { sessions: readonly MatchableSession[]; services: Catalog },
): string[] {
  const swaps = booked ? matchSessions(bundle, booked.sessions).filter((m) => m.swapped) : [];
  const sessions = bundle.sessions.map((facts) => {
    const swap = swaps.find((m) => m.planned === facts);
    return swap?.real && booked ? sessionFacts(swap.real, booked.services) : facts;
  });
  return [...sessionLines(sessions), ...(bundle.prints ? [bundle.prints.name] : [])];
}

// ── The bundles in Studio's own text ──

// An amount of money in a sentence, unless it's one "off".
const AMOUNT = /\$\s?\d[\d,]*(?:\.\d{1,2})?(?![\d,.]*\s*off\b)/gi;

// The definitions with the longest names first, so "Maternity + First Year
// Bundle" is never read as the First Year Bundle.
const BY_LENGTH = [...BUNDLES].sort((a, b) => b.name.length - a.name.length);

function bundlesIn(sentence: string): BundleDefinition[] {
  let rest = sentence.replace(/\s+/g, " ").toLowerCase();
  return BY_LENGTH.filter((b) => {
    if (!rest.includes(folded(b.name))) return false;
    rest = rest.replaceAll(folded(b.name), "\n");
    return true;
  });
}

// Every amount a sentence about the bundle may give: its price, its payments
// and retainer, each price alone and all of them separately.
const amountsOf = (b: Bundle) =>
  [b.priceCents, ...b.payments, b.retainerCents, ...b.sessions.map((s) => s.aloneCents), b.prints?.aloneCents, b.separatelyCents];

// What's wrong with the bundle prices in a text, or undefined when nothing is:
// the amounts that belong to no bundle their sentence names, and what those
// bundles cost. An amount "off" is a credit and isn't read, a sentence that
// names no bundle isn't either, and nor is one naming a bundle that can't be
// described now, since that is said on its own.
export function bundleTextProblem(text: string | null | undefined, offered: readonly Bundle[]): string | undefined {
  const wrong = new Set<string>();
  const costs = new Set<string>();
  for (const sentence of (text ?? "").split(/(?<=[.!?])\s+|\n+/)) {
    const named = bundlesIn(sentence);
    const bundles = offered.filter((b) => named.some((n) => n.id === b.id));
    if (!named.length || bundles.length < named.length) continue;
    const right = new Set(bundles.flatMap(amountsOf));
    const strays = (sentence.match(AMOUNT) ?? [])
      .map((amount) => amount.replace(/,+$/, ""))
      .filter((amount) => !right.has(centsIn(amount) ?? 0));
    if (!strays.length) continue;
    for (const amount of strays) wrong.add(amount);
    for (const b of bundles) {
      costs.add(`${capital(spoken(b))} is ${formatDollars(b.priceCents)}, in ${paymentsPhrase(b.payments)}.`);
    }
  }
  return wrong.size ? `It says ${listOf([...wrong])}. ${[...costs].join(" ")}` : undefined;
}

// The same for everything a service's page says, each with where it's said:
// "the note beside Packages", `the FAQ "Can I bundle ...?"`.
export function serviceBundleProblems(
  service: Pick<
    ServiceCategory,
    "tagline" | "description" | "intro" | "guides" | "comboNote" | "packagesNote" | "pricingNote" | "packages" | "faqs"
  >,
  offered: readonly Bundle[],
): { where: string; problem: string }[] {
  const texts: [string, string | undefined][] = [
    ["the tagline", service.tagline],
    ["the description", service.description],
    ...(service.intro ?? []).map((p): [string, string] => ["the intro", p]),
    ...(service.guides ?? []).map((g): [string, string] => [`the question "${g.question}"`, `${g.question} ${g.line}`]),
    // Only while the page shows it.
    ["the old guiding note", olderNote(service)],
    ["the note beside Packages", service.packagesNote],
    ["the pricing note", service.pricingNote],
    ...(service.packages ?? []).flatMap((p) =>
      [p.tagline, p.priceNote, p.honestyNote, ...(p.inclusions ?? [])].map((line): [string, string | undefined] => [
        `the ${p.name} package`,
        line,
      ]),
    ),
    ...(service.faqs ?? []).map((f): [string, string] => [`the FAQ "${f.question}"`, `${f.question} ${f.answer}`]),
  ];
  return texts.flatMap(([where, text]) => {
    const problem = bundleTextProblem(text, offered);
    return problem ? [{ where, problem }] : [];
  });
}
