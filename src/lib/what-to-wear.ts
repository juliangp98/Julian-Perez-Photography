// What to wear, by the kind of session: the one place outfit tips live. The
// session prep email's "What to wear" line and the AI drafter read them
// through the whatToWear token (outfitLine, in src/lib/email/email-tokens.ts),
// and the service pages' outfit question through outfitAnswer. Which email a
// session is offered in the weeks before it goes by them too (prepEmailFor).
// Each tip is one or two short sentences in Julian's voice. Clients bring
// their own outfits; the one thing he brings is the wraps and accessories for
// a newborn. Pure.

import type { BookingView } from "./bookings";
import { SURPRISE_PACKAGE, isProposalSession, realPackage, type MatchableSession } from "./bundles";
import type { ServiceSlug } from "./types";

const GENERAL = {
  first: "Pick one outfit first and build the others around it.",
  colors: "Go for three or four colors that go together, not everyone in the same shirt.",
  solids: "Solid colors and soft textures photograph better than tiny stripes, big logos and neon.",
  move: "Wear things you can sit, walk and hug in.",
  pockets: "Empty your pockets, and take the hair ties off your wrists.",
};

const WALKING_SHOES = "Wear shoes you can walk in.";
const LIGHT_PARENTS = "Soft, plain, light colors look best on parents.";

// Two or three for each kind of session, its own first. A service that isn't
// here has none: at an event, a concert, a wedding or a shoot of a product or
// a house, what to wear isn't Julian's to say.
const BY_SERVICE: Partial<Record<ServiceSlug, readonly string[]>> = {
  maternity: [
    "Wear something fitted or flowing that shows the bump.",
    "Plain, seamless underwear works best under it.",
    GENERAL.solids,
  ],
  newborn: [
    LIGHT_PARENTS,
    "For the newborn session, I'll bring the wraps and accessories for the baby.",
    GENERAL.colors,
  ],
  "engagements-couples": [
    "If you're bringing two outfits, make one dressier and one casual.",
    GENERAL.first,
    WALKING_SHOES,
  ],
  "family-portraits": [
    "Start with the hardest person to dress, then match the rest to them.",
    GENERAL.colors,
    GENERAL.move,
  ],
  portraiture: [GENERAL.solids, GENERAL.move, GENERAL.pockets],
  graduation: ["Steam your gown before the day.", "Wear a plain neckline or collar under it.", GENERAL.pockets],
  "corporate-headshots": [
    "Wear what you'd wear to meet a client.",
    "Solid, medium colors work best on camera.",
    GENERAL.pockets,
  ],
  pet: ["Skip anything close to your pet's fur color.", GENERAL.solids, GENERAL.move],
};

// The packages for an older baby, by their names in the services list: the
// wraps are for a newborn, so nothing is promised here.
const OLDER_BABY_PACKAGES = ["Cake Smash", "Milestone Mini"];
const OLDER_BABY = [LIGHT_PARENTS, GENERAL.colors, GENERAL.move];

// The tip that gives a surprise proposal away.
export const SURPRISE_TIP = "Dress the way you would for the plan they've been told about.";
const PROPOSAL = [SURPRISE_TIP, GENERAL.solids, WALKING_SHOES];

// The offer that goes with the tips, never without them.
const SECOND_OPINION = "If you're stuck between two outfits, send me photos and I'll tell you which one I'd pick.";

type OutfitOptions = { packageName?: string; alone?: boolean };

// The tips for a session of this service, empty for one that has none.
// `packageName` is the session's real package (realPackage in
// src/lib/bundles.ts), since one in a bundle's booking is stored under the
// bundle's name or under none. A surprise proposal has tips of its own, given
// only when the reader is the one asking (`alone`): they give the surprise
// away to anyone else.
export function whatToWear(
  service: string | undefined,
  { packageName, alone = false }: OutfitOptions = {},
): readonly string[] {
  const chosen = packageName?.trim() ?? "";
  if (alone && service === "engagements-couples" && chosen === SURPRISE_PACKAGE) return PROPOSAL;
  if (service === "newborn" && OLDER_BABY_PACKAGES.includes(chosen)) return OLDER_BABY;
  return service && Object.hasOwn(BY_SERVICE, service) ? (BY_SERVICE[service as ServiceSlug] ?? []) : [];
}

// The session prep email's line on what to wear, with the offer to look at
// photos, so an email for a service with no tips never brings outfits up.
export function outfitLine(service: string | undefined, options?: OutfitOptions): string | undefined {
  const tips = whatToWear(service, options);
  return tips.length ? `What to wear: ${[...tips, SECOND_OPINION].join(" ")}` : undefined;
}

// The template that gets a session ready in the weeks before it
// (NextStepContext's `prep`), if one fits: the session prep for a service with
// tips, and the proposal's plan for a surprise proposal, or nothing while a
// partner is on that very project, whom the plan would tell. The other sessions
// of a proposal's booking get the ordinary one. `view` is the project's booking,
// none for a one-off.
export function prepEmailFor(
  record: MatchableSession & { id: string; partnerEmail?: string },
  view: Pick<BookingView, "booking" | "sessions"> | null | undefined,
): "session-prep" | "surprise-plan" | undefined {
  const booking = view && { packageName: view.booking.money?.packageName, sessions: view.sessions };
  if (isProposalSession(record, booking)) return record.partnerEmail?.trim() ? undefined : "surprise-plan";
  return whatToWear(record.serviceType, { packageName: realPackage(record, booking) }).length
    ? "session-prep"
    : undefined;
}

// A service page's answer on what to wear.
export const outfitAnswer = (service: ServiceSlug): string =>
  ["You bring your own outfits.", ...whatToWear(service), SECOND_OPINION].join(" ");

// Whether a client's message is about clothes, so a reply to it needs the
// tips.
export const asksWhatToWear = (message: string | undefined): boolean =>
  /\b(?:wear(?:ing)?|outfits?|clothes|clothing|wardrobe|attire|dress(?:es|y)?|shirts?|shoes)\b/i.test(message ?? "");
