// What a project hands over at the end, a gallery, a full film or both, and
// where that stands: what its service and package owe, what is out, and the
// words for what is missing and what is ready. The status a link or a delivery
// email moves a project to, the owner's next step, the checklist, Today, the
// search and the client's card all read it here.
//
// A kind is out once Julian's own link of it is on the project, or once its
// delivery email went. A reader that knows which emails went passes them as
// `emailed` (emailedDeliveries); one that doesn't goes by the links alone.
// Highlights and a highlight film are a first look: never owed, never a
// delivery. Pure, with no emails or stores behind it, so pages in the browser
// may read it too.

import type { ClientStatus } from "./client-status";
import { documentType } from "./labels";

// The kinds of link (DOCUMENT_TYPES in src/lib/labels.ts) that are a delivery.
export const DELIVERIES = ["gallery", "film"] as const;
export type DeliveryKind = (typeof DELIVERIES)[number];

// The one package that owes both: Julian films the ceremony and photographs
// the rest of the day himself. Matched by its exact name, as Studio and the
// built-in catalog have it (src/lib/services-data.ts). The other packages with
// photos and film are two sessions of one booking, each owing its own part.
export const SOLO_HYBRID = "Solo Hybrid";
// The service whose work is a film.
export const FILM_SERVICE = "wedding-films";
// The two services that are a couple's wedding day.
export const WEDDING_SERVICES: ReadonlySet<string> = new Set(["weddings", FILM_SERVICE]);
// The services whose day runs to a timeline he sends: those two and events.
const EVENT_SERVICES = ["family-celebrations", "cultural-milestones", "corporate-community-events", "concerts-performances"];
export const hasTimeline = (service: string | undefined): boolean =>
  WEDDING_SERVICES.has(service ?? "") || EVENT_SERVICES.includes(service ?? "");

// The parts of a project these rules read.
export type DeliveryProject = {
  serviceType?: string;
  // The session's own package, never the one its booking is priced as.
  package?: string;
  documents?: readonly { type?: string; uploadedBy?: string }[];
};

// What a project owes its client, from its service and its package.
export function owes(p: Pick<DeliveryProject, "serviceType" | "package">): DeliveryKind[] {
  if (p.package?.trim() === SOLO_HYBRID) return ["gallery", "film"];
  return p.serviceType === FILM_SERVICE ? ["film"] : ["gallery"];
}

const isDelivery = (kind?: string): kind is DeliveryKind => DELIVERIES.some((d) => d === kind);

// The deliveries whose link is on the project, each once, in the order it was
// first added. A client's own upload never counts.
export function deliveriesOn(p: Pick<DeliveryProject, "documents">): DeliveryKind[] {
  const kinds = (p.documents ?? []).filter((d) => d.uploadedBy !== "client").map((d) => d.type);
  return [...new Set(kinds.filter(isDelivery))];
}

// The delivery an email carries, by its template's id.
export function deliveryOf(templateId: string): DeliveryKind | undefined {
  return DELIVERIES.find((kind) => documentType(kind)?.template === templateId);
}

// The deliveries whose email has gone, sent from the site or noted as sent
// another way: the one rule for it, over the templates sent on a project
// (sentTemplates in src/lib/next-step.ts).
export function emailedDeliveries(sent: { has(templateId: string): boolean }): DeliveryKind[] {
  return DELIVERIES.filter((kind) => sent.has(documentType(kind)?.template ?? ""));
}

// What a project owes that isn't out yet.
export function missing(p: DeliveryProject, emailed: readonly DeliveryKind[] = []): DeliveryKind[] {
  const out = new Set([...deliveriesOn(p), ...emailed]);
  return owes(p).filter((kind) => !out.has(kind));
}

// The status a kind of link moves its project to, when it's added or when the
// email that carries it goes: Delivered once nothing the project owes is
// missing, and Editing at most until then or for a first look. The kind itself
// counts as out. Nothing for a kind that moves no project.
export function stageAfter(
  kind: string | undefined,
  p: DeliveryProject,
  emailed: readonly DeliveryKind[] = [],
): ClientStatus | undefined {
  const to = documentType(kind)?.advancesTo;
  if (!isDelivery(kind)) return to;
  return missing(p, [...emailed, kind]).length ? "editing" : to;
}

// Whether a project was delivered, for the search: at Delivered or Complete,
// or with every link it owes on it.
export function isDelivered(p: DeliveryProject & { status?: string }): boolean {
  return p.status === "delivered" || p.status === "complete" || missing(p).length === 0;
}

// ── Words ──

const NAME: Record<DeliveryKind, string> = { gallery: "gallery", film: "full film" };

// "gallery", "full film" or "gallery and full film".
export const deliveryNames = (kinds: readonly DeliveryKind[]): string => kinds.map((kind) => NAME[kind]).join(" and ");

// "Your full film comes next.", or nothing with nothing left to come.
export function comesNext(left: readonly DeliveryKind[]): string | undefined {
  return left.length ? `Your ${deliveryNames(left)} ${left.length > 1 ? "come" : "comes"} next.` : undefined;
}

// "The gallery is due", "The gallery and full film are due".
export const deliveryDue = (left: readonly DeliveryKind[]): string =>
  `The ${deliveryNames(left)} ${left.length > 1 ? "are" : "is"} due`;

// What a late project was due to hand over. One that owes both is named by
// neither, since a list that reads no emails could name the one that's out.
export function deliveryWas(p: Pick<DeliveryProject, "serviceType" | "package">): string {
  const owed = owes(p);
  if (owed.length > 1) return "Delivery";
  return owed[0] === "film" ? "Full film" : "Gallery";
}

// What to add next while something owed is missing: the first look too, until
// it's out.
export function addNext(
  left: readonly DeliveryKind[],
  looks: { highlights: boolean; highlightFilm: boolean },
): string {
  const { highlights, highlightFilm } = looks;
  if (!left.includes("film")) return highlights ? "Add the gallery" : "Add the highlights or the gallery";
  if (!left.includes("gallery")) {
    return highlightFilm ? "Add the full film" : "Add the highlight film, or the full film";
  }
  const film = highlightFilm ? "the full film" : "a film";
  return highlights ? `Add the gallery or ${film}` : `Add the highlights, the gallery or ${film}`;
}

// How each kind reads to the client once it's out: the card's title and line,
// and its button.
export const READY: Record<DeliveryKind, { title: string; line: string; button: string }> = {
  gallery: {
    title: "Your gallery is ready",
    line: "View, download and share your photos.",
    button: "View your gallery",
  },
  film: {
    title: "Your full film is ready",
    line: "Watch it whenever you like.",
    button: "Watch your full film",
  },
};
export const BOTH_READY = {
  title: "Your gallery and full film are ready",
  line: "Look through your photos and watch your film whenever you like.",
};

// What a client is given, in a word or two: "photos", "film" or "photos and
// film", the photos first whichever was added first.
export function deliverablesWord(kinds: readonly DeliveryKind[]): string {
  return DELIVERIES.filter((kind) => kinds.includes(kind))
    .map((kind) => (kind === "film" ? "film" : "photos"))
    .join(" and ");
}
