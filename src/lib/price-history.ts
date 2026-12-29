// What a project's service cost when the project began. The catalog
// (Studio, or services-data.ts without it) holds today's prices, and a price
// change must not reach a client who was quoted before it, so the prices it
// replaced are kept here by service and name. Everything that prices a
// package or offers an add-on for one project reads its service through
// pricesFor: the email tokens (so Compose, the send and the drafter), the
// Call tab and its AI tailoring, and the project page's add-ons. A project's
// own questionnaire names them too (formAtPrices in questionnaires.ts). The
// public pages, the concierge and a new inquiry read today's. Pure.
//
// The next price change adds a list like this one, with its own first day,
// and pricesFor picks the first whose day a project came before.

import { studioDayOf } from "./field-format";
import type { ServiceCategory, ServiceSlug } from "./types";

// The studio's day today's prices start on. A project created before it, by
// the studio's calendar, keeps the prices below. The site reads Studio's
// prices, so Studio changes at the start of this day in Virginia. Changed
// earlier, a page shows a price the emails don't name; changed later, a
// project created in between is quoted one price and then the other. If
// Studio changes on another day, this one moves with it.
export const PRICES_FROM = "2026-12-24";

// The year the prices below are from, as the hub names them ("2026 price").
export const EARLIER_PRICE_YEAR = "2026";

type EarlierPrices = {
  // With its coverage line and the list of what it included, where those
  // changed too.
  packages: Record<string, { price: string; priceNote?: string; duration?: string; inclusions?: string[] }>;
  addOns: Record<string, string>;
  // Add-ons today's list has another in place of. A project from before is
  // still offered them.
  replaced?: Record<string, string>;
};

// The First Year Bundle is never on a list here: like the other bundles, it
// costs every project not started yet what it costs today (src/lib/bundles.ts).
const BEFORE: Partial<Record<ServiceSlug, EarlierPrices>> = {
  weddings: {
    packages: {
      Platinum: {
        price: "$3,600",
        inclusions: [
          "500+ edited photos",
          "Second shooter included",
          "Wedding photo album included",
          "Premium engagement session included",
          "Film photography included",
          "25-photo sneak peek within 72 hours",
        ],
      },
      Premium: {
        price: "$3,200",
        inclusions: [
          "500+ edited photos",
          "Second shooter included",
          "Album or engagement session (your choice)",
          "20-photo sneak peek within 72 hours",
        ],
      },
      Silver: { price: "$2,800" },
      Essentials: { price: "$2,400", duration: "Prep, ceremony, key reception events" },
      Mini: { price: "$800", duration: "Ceremony + portraits + newlywed shots" },
      "Vow Renewal & Anniversary": { price: "$1,400" },
    },
    addOns: {
      "Additional hour of coverage": "$300",
      "Second shooter (Essentials only)": "$400",
      "Rehearsal dinner coverage (2 hours)": "$400",
      "Film photography (when not included)": "$200",
      "Rush gallery delivery (2 weeks)": "$250",
      "Premium linen wedding album": "$350",
    },
  },
  "engagements-couples": {
    packages: {
      Premium: { price: "$400" },
      "Surprise Proposal": { price: "$350" },
      Essentials: { price: "$300" },
    },
    addOns: {
      "Additional location (within 10 mi)": "$50",
      "Rush gallery delivery (48 hours)": "$75",
      "Film roll add-on": "$100",
      "Print package (5 × 8×10)": "$85",
    },
    replaced: { "Extra hour of coverage": "$150" },
  },
  maternity: {
    packages: {
      Premium: { price: "$725" },
      Signature: { price: "$525" },
      Essentials: { price: "$350" },
    },
    addOns: {
      "Extra 30 minutes of coverage": "$100",
      "Additional location (within 10 mi)": "$50",
      "Print package (5 × 8×10)": "$100",
      "Rush gallery delivery (72 hours)": "$75",
    },
    replaced: { "Studio rental": "$100" },
  },
  newborn: {
    packages: {
      "Newborn In-Home": { price: "$525" },
      "Milestone Mini": { price: "$300" },
    },
    addOns: {
      "Hand-tied newborn wrap (yours to keep)": "$60",
      "Rush gallery delivery (72 hours)": "$75",
      "Print package (10 × 5×7)": "$110",
    },
    replaced: { "Extended in-home session (+1 hour)": "$150" },
  },
  "family-portraits": {
    packages: {
      Premium: { price: "$625" },
      Signature: { price: "$425" },
      Mini: { price: "$275" },
    },
    addOns: {
      "Extra 30 minutes of coverage": "$100",
      "Additional location (within 5 mi)": "$50",
      "Group of 15+ (extended family)": "$100",
      "Holiday card design (digital file)": "$75",
      "Print package (5 × 8×10)": "$85",
    },
  },
  "family-celebrations": {
    packages: {
      Milestone: { price: "$950" },
      Celebration: { price: "$650" },
      Gathering: { price: "$450" },
    },
    addOns: {
      "Extra hour of coverage": "$200",
      "Additional location (within 10 mi)": "$75",
      "Rush gallery delivery (72 hours)": "$100",
      "Print package (10 × 8×10)": "$120",
      "Same-day social selects (up to 10)": "$150",
    },
  },
  "cultural-milestones": {
    packages: {
      "Full Celebration": { price: "$2,400" },
      "Reception Coverage": { price: "$1,600" },
      "Pre-Event Portraits": { price: "$525" },
    },
    addOns: {
      "Second shooter for full day": "$500",
      "Extra hour of reception coverage": "$250",
      "Custom photo album (linen, 30 pages)": "$350",
      "Same-day edited social selects": "$200",
      "Rush gallery delivery (1 week)": "$200",
    },
  },
  pet: {
    packages: {
      "Pet + Family": { price: "$525" },
      "Outdoor Adventure": { price: "$375" },
      "In-Home": { price: "$275" },
    },
    addOns: {
      "Additional pet": "$50",
      "Extra 30 minutes": "$100",
      "Memorial session (older pet, gentle pacing)": "Included, just ask",
      "Print package (5 × 8×10)": "$85",
      "Custom framed canvas (16×20)": "$120",
    },
  },
  portraiture: {
    packages: {
      Premium: { price: "$625" },
      Signature: { price: "$425" },
      Essentials: { price: "$275" },
    },
    addOns: {
      "Extra 30 minutes of coverage": "$100",
      "Additional outfit": "$50",
      "Additional location (within 5 mi)": "$50",
      "Rush gallery delivery (48 hours)": "$75",
      "Print package (5 × 8×10)": "$85",
    },
    replaced: { "Studio rental": "$100" },
  },
  graduation: {
    packages: {
      "Signature Graduate": { price: "$350" },
      "Mini Cap & Gown": { price: "$225" },
      "Study Group Session": { price: "$360", priceNote: "Base (2 graduates) · +$60 per additional graduate" },
      "Family Graduation Session": { price: "$325", priceNote: "Base (4 people) · +$25 per additional family member" },
    },
    addOns: {
      "National Mall / Monument permit handling": "$150",
      "Rush gallery delivery (48 hours)": "$75",
      "Additional location (within 5 mi)": "$50",
    },
    replaced: { "Extra hour of coverage": "$150" },
  },
  "corporate-headshots": {
    packages: {
      "On-site Half-Day": { price: "$1,200" },
      "Team Bundle": { price: "$125", priceNote: "Per person · minimum 5 people" },
      Professional: { price: "$375" },
      Individual: { price: "$200" },
    },
    addOns: {
      "Additional retouched image": "$25 each",
      "Additional background": "$50",
      "Rush delivery (24 hours)": "$100",
      "Extra person (Team Bundle expansion)": "$125",
    },
  },
  "corporate-community-events": {
    packages: {
      "Multi-Day Conference": { price: "Custom quote" },
      "Full Day": { price: "$1,800" },
      "Half-Day": { price: "$950" },
      "Community Event": { price: "$750" },
    },
    addOns: {
      "Second shooter": "$500",
      "Extra hour of coverage": "$200",
      "Rush gallery delivery (24 hours)": "$250",
      "Same-day edited social selects": "$150",
      "Branded photo-booth corner (logo backdrop)": "$400",
    },
  },
  "concerts-performances": {
    packages: {
      "Multi-Night Residency": { price: "Custom quote" },
      "Full Bill": { price: "$950" },
      "Headliner Set": { price: "$550" },
      "Recital / Showcase": { price: "$425" },
    },
    addOns: {
      "Backstage / green-room coverage": "$200",
      "Soundcheck coverage": "$150",
      "Extra hour of coverage": "$200",
      "Rush gallery delivery (24 hours)": "$250",
      "Vertical reels / BTS clips": "$200",
    },
  },
  "brand-commercial": {
    packages: {
      "Brand Half-Day": { price: "$1,200" },
      "Class / Workshop Shoot": { price: "$450" },
      "Product / Lifestyle": { price: "$400" },
      "Brand Mini": { price: "$300" },
    },
    addOns: {
      "Same-day edited social selects": "$150",
      "Vertical reels / BTS clips": "$200",
      "Extra hour of coverage": "$200",
      "Rush gallery delivery (24 hours)": "$150",
      "Additional product SKUs (per 5)": "$75",
    },
  },
  "real-estate": {
    packages: {
      "Listing + Twilight": { price: "$525" },
      "Single Listing": { price: "$325" },
      "Airbnb Refresh": { price: "$275" },
      "Bulk Listing Bundle": { price: "$275", priceNote: "Per listing · minimum 4 listings/month" },
    },
    addOns: {
      "Twilight exterior add-on (single listing)": "$200",
      "Drone aerial shots": "$200",
      "Floor plan (2D)": "$125",
      "Property over 3,500 sq ft": "$75 per 1,000 sq ft",
      "Same-day rush turnaround": "$150",
      "Virtual staging (per room)": "$45",
    },
  },
  modeling: {
    packages: {
      Editorial: { price: "$850" },
      "Test Shoot": { price: "$500" },
      Digitals: { price: "$250" },
    },
    addOns: {
      "Rush digital delivery (4 hours)": "$75",
      "Additional look": "$150",
      "Advanced retouching (per image)": "$35",
      "HMUA coordination fee": "$100",
    },
    replaced: { "Studio rental": "$150" },
  },
  "wedding-films": {
    packages: {
      Documentary: { price: "+$2,200 added to your photo package" },
      "Story Film": { price: "+$3,500 added to your photo package" },
      Cinematic: { price: "+$6,000 added to your photo package" },
      "Signature Film": { price: "By Inquiry" },
      "Solo Ceremony Film": { price: "Starting at $2,500" },
      "Solo Hybrid": { price: "Starting at $3,800" },
      "Solo Story Film": { price: "Starting at $5,000" },
    },
    addOns: {
      "Raw footage delivery": "+$900",
      "Social media teaser": "+$400",
      "Live-stream ceremony": "+$1,200",
      "Additional hour of coverage": "+$400/hr",
      "Additional videographer for the day": "+$800/day",
      "Engagement session b-roll capture": "+$300",
      "Additional revision round": "+$250/round",
    },
  },
};

// Whether a project created then keeps the earlier prices. One with no
// readable created day reads today's.
export function keepsEarlierPrices(createdAt: string | undefined): boolean {
  const day = createdAt ? studioDayOf(createdAt) : "";
  return !!day && day < PRICES_FROM;
}

type Priced = Pick<ServiceCategory, "slug" | "packages" | "addOns">;

// The service at the earlier prices: each package's price and note and each
// add-on's price, with `priceYear` on the ones that differ from today's, and
// the replaced add-ons at the end. A package's coverage line and what it
// includes go back only where the earlier list has them, and a name that isn't
// there stays as the service has it.
export function earlierPrices<S extends Priced>(service: S): S {
  const before = BEFORE[service.slug];
  if (!before) return service;
  const find = <T>(list: Record<string, T>, name: string) =>
    Object.hasOwn(list, name.trim()) ? list[name.trim()] : undefined;
  const offered = new Set(service.addOns?.map((a) => a.name.trim()));
  const replaced = Object.entries(before.replaced ?? {})
    .filter(([name]) => !offered.has(name))
    .map(([name, price]) => ({ name, price, priceYear: EARLIER_PRICE_YEAR }));
  return {
    ...service,
    packages: (service.packages ?? []).map((p) => {
      const was = find(before.packages, p.name);
      if (!was || (was.price === p.price && (was.priceNote ?? "") === (p.priceNote ?? ""))) return p;
      return {
        ...p,
        price: was.price,
        priceNote: was.priceNote,
        duration: was.duration ?? p.duration,
        inclusions: was.inclusions ?? p.inclusions,
        priceYear: EARLIER_PRICE_YEAR,
      };
    }),
    addOns: service.addOns && [
      ...service.addOns.map((a) => {
        const was = find(before.addOns, a.name);
        return !was || was === a.price ? a : { ...a, price: was, priceYear: EARLIER_PRICE_YEAR };
      }),
      ...replaced,
    ],
  };
}

// The service with the prices a project created then began under.
export const pricesFor = <S extends Priced>(service: S, createdAt: string | undefined): S =>
  keepsEarlierPrices(createdAt) ? earlierPrices(service) : service;

// ── The prices alone of a bundle's sessions ──

// The day of these sessions' first, as a time: the earliest one was made.
export function earliestMade(sessions: readonly { createdAt?: string }[]): string | undefined {
  return sessions
    .map((s) => s.createdAt)
    .filter((at): at is string => !!at && !Number.isNaN(Date.parse(at)))
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
}

// The service with the prices a bundle's sessions are compared at on the hub:
// those of the day the booking's first session was made (earliestMade), or of
// the project's own day before there is a booking, and never earlier than
// PRICES_FROM. Bundles start with the prices of that day, so a contract never
// lists sessions that add up to less than the bundle.
export function alonePricesFor<S extends Priced>(service: S, createdAt: string | undefined): S {
  const day = createdAt ? studioDayOf(createdAt) : "";
  // Noon in Virginia: the bare day would read as the evening before.
  return pricesFor(service, day && day < PRICES_FROM ? `${PRICES_FROM}T17:00:00Z` : createdAt);
}
