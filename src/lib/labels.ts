import type { BookingPayment, BookingPlan } from "./bookings";
import { CLIENT_STATUS_OPTIONS, type ClientStatus } from "./client-status";
import { formatHumanDate, STUDIO_TIME_ZONE } from "./field-format";

// Display labels for client-record fields (source, status, link and file
// type, uploader, payment method, a booking's plan), so a stored slug never reaches the screen,
// and the words a named link reads as (LINK_WORDS). Service titles, referral
// labels, and dates live in their own modules.

// Title-case an unknown slug ("some-new-value" → "Some New Value") so a value
// added to the data layer before its label still reads like words.
export function titleCaseSlug(slug: string): string {
  return slug
    .split("-")
    .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(" ");
}

// ── Status (admin-facing pipeline titles) ──

// The owner-facing status titles, keyed by status value.
export const STATUS_TITLE: Record<string, string> = Object.fromEntries(
  CLIENT_STATUS_OPTIONS.map((o) => [o.value, o.title]),
);

export function statusTitle(status?: string): string {
  if (!status) return "";
  return STATUS_TITLE[status] ?? titleCaseSlug(status);
}

// ── Source (how a project entered the pipeline) ──

const SOURCE_LABEL: Record<string, string> = {
  "inquiry-form": "Inquiry form",
  questionnaire: "Questionnaire",
  "manual-admin": "Added manually",
  "manual-client": "Started in the portal",
  email: "Email to julian@",
  booking: "Added to a booking",
};

export function sourceLabel(source?: string): string {
  if (!source) return "";
  return SOURCE_LABEL[source] ?? titleCaseSlug(source);
}

// ── Links and files ──

// Every kind of link or file a project can hold, in the order the lists show
// them. One list drives the labels, who may add each kind, what a
// second photographer sees, which kinds move the project along when added, and
// which take a link alone.
export type DocumentTypeInfo = {
  value: string;
  label: string;
  // "owner": only Julian adds it. "both": a client can upload one too.
  // "system": the site files it (never offered in a picker).
  addedBy: "owner" | "both" | "system";
  // Whether a second photographer with read access sees entries of this kind.
  collaborator: boolean;
  // Adding one moves the project forward to this status (never backward). A
  // gallery or a full film gets there once nothing else the project owes is
  // missing (stageAfter in src/lib/deliveries.ts).
  advancesTo?: ClientStatus;
  // The Compose template that tells the client about it, when one carries the
  // link (an id from src/lib/email/email-pipeline.ts).
  template?: string;
  // Only a link to watch it on, never a stored file: none is offered as an
  // upload, and a private file's address is refused.
  linkOnly?: boolean;
};

export const DOCUMENT_TYPES: DocumentTypeInfo[] = [
  { value: "proposal", label: "Proposal", addedBy: "owner", collaborator: false },
  { value: "contract", label: "Contract", addedBy: "owner", collaborator: false },
  { value: "invoice", label: "Invoice", addedBy: "owner", collaborator: false },
  { value: "timeline", label: "Timeline", addedBy: "both", collaborator: true },
  { value: "highlights", label: "Highlights", addedBy: "owner", collaborator: false, advancesTo: "editing" },
  { value: "gallery", label: "Gallery", addedBy: "owner", collaborator: false, advancesTo: "delivered", template: "gallery-delivery" },
  { value: "highlight-film", label: "Highlight film", addedBy: "owner", collaborator: false, advancesTo: "editing", template: "highlight-film", linkOnly: true },
  { value: "film", label: "Full film", addedBy: "owner", collaborator: false, advancesTo: "delivered", template: "film-delivery", linkOnly: true },
  { value: "map", label: "Map or floor plan", addedBy: "both", collaborator: true },
  { value: "moodboard", label: "Moodboard", addedBy: "both", collaborator: true },
  { value: "other", label: "General", addedBy: "both", collaborator: true },
  { value: "questionnaire-pdf", label: "Questionnaire PDF", addedBy: "system", collaborator: false },
];

// What Julian can add from the project page, the contract and invoice first
// (a booking starts from them, and a proposal is optional), and what a client
// can upload.
const OFFERED_FIRST = ["contract", "invoice"];
export const OWNER_DOCUMENT_TYPES = DOCUMENT_TYPES.filter((t) => t.addedBy !== "system").sort(
  (a, b) => Number(OFFERED_FIRST.includes(b.value)) - Number(OFFERED_FIRST.includes(a.value)),
);
export const CLIENT_DOCUMENT_TYPES = DOCUMENT_TYPES.filter((t) => t.addedBy === "both");

// The kinds Julian can change one for another on a project's Files tab: the
// ones a client picks from, since a map is easily sent as something else. None
// of them moves a project's status, and a second photographer sees them all, so
// a change shows nobody more.
export const CHANGEABLE_KINDS: readonly string[] = CLIENT_DOCUMENT_TYPES.map((t) => t.value);

export function documentType(type?: string): DocumentTypeInfo | undefined {
  return DOCUMENT_TYPES.find((t) => t.value === type);
}

export function documentTypeLabel(type?: string): string {
  if (!type) return "";
  return documentType(type)?.label ?? titleCaseSlug(type);
}

// ── Link words ──

// What a link reads as wherever the site names one: Compose's templates,
// the AI drafts, the invites and the site's own display of a project's
// links. Lower case, since most stand mid-sentence; a link that starts a
// line, the subject or a sentence takes a capital where it's drawn
// (src/lib/email/link-markers.ts). "The agreement" is what the templates
// call the contract, while DOCUMENT_TYPES keeps "Contract" for the kind. A
// thank-you call reads its Studio label, a portfolio page its title, and an
// address Julian typed its host.
export const LINK_WORDS = {
  portal: "your client portal",
  questionnaire: "the planning questionnaire",
  proposal: "your proposal",
  contract: "the agreement",
  invoice: "your invoice",
  highlights: "a few favorites",
  gallery: "your gallery",
  "highlight-film": "your highlight film",
  film: "your full film",
  timeline: "the photography timeline",
  review: "a short review",
  booking: "my booking page",
  "discovery-call": "a quick call",
  "planning-call": "the planning call",
  "timeline-call": "the timeline call",
  "sample-gallery": "a gallery of my work",
  packages: "my packages",
  inquire: "the inquiry form",
  "sign-in": "sign in here",
} as const;
export type LinkWordsKey = keyof typeof LINK_WORDS;

// What follows a price or a retainer that covers a booking rather than one
// session.
export const FOR_WHOLE_BOOKING = "for your whole booking";

// The words for the call that plans the shoot, by the kind planningCallFor
// (src/lib/project-links.ts) gives: the timeline call for a wedding or its
// film, the planning call for every other service.
export function planningCallWords(kind: "timeline" | "planning"): string {
  return kind === "timeline" ? LINK_WORDS["timeline-call"] : LINK_WORDS["planning-call"];
}

// The words for a link of one kind, a document kind included ("invoice"),
// or undefined for a kind the map doesn't name (a moodboard reads its own
// label).
export function linkWordsFor(kind: string | undefined): string | undefined {
  return kind && Object.hasOwn(LINK_WORDS, kind) ? LINK_WORDS[kind as LinkWordsKey] : undefined;
}

// Where an invoice stands, in a few words, for the owner and the client alike.
export function invoiceState(doc: { dueAt?: string; paidAt?: string }): string {
  const paid = formatHumanDate(doc.paidAt);
  if (paid) return `Paid ${paid}`;
  const due = formatHumanDate(doc.dueAt);
  return due ? `Due ${due}` : "Not paid yet";
}

// What a client's list says under a file's name: where an invoice stands, and of
// anything else what it is, unless its name says so already, and the day it was
// added, where that was kept ("Contract, added November 28, 2026").
export function documentLine(doc: { type?: string; label: string; uploadedAt?: string; dueAt?: string; paidAt?: string }): string {
  if (doc.type === "invoice") return invoiceState(doc);
  const kind = doc.type === "other" ? "" : documentTypeLabel(doc.type);
  const said = doc.label.toLowerCase().includes(kind.toLowerCase());
  const day = formatHumanDate(doc.uploadedAt, { timeZone: STUDIO_TIME_ZONE });
  if (!day) return said ? "" : kind;
  return said ? `Added ${day}` : `${kind}, added ${day}`;
}

// The word at the end of a client's row, for what pressing it does.
export type DocumentPress = "Open" | "Watch" | "Pay";

export function documentPress(doc: { type?: string; paidAt?: string }): DocumentPress {
  if (doc.type === "invoice") return doc.paidAt ? "Open" : "Pay";
  return doc.type === "film" || doc.type === "highlight-film" ? "Watch" : "Open";
}

export function uploaderLabel(uploadedBy?: string): string {
  if (uploadedBy === "julian") return "Julian";
  if (uploadedBy === "client") return "Client";
  return uploadedBy ? titleCaseSlug(uploadedBy) : "";
}

// ── Payment ──

// How a client will pay, chosen per project. Every booking has a Square
// contract and invoice; this records what the client pays the invoice with.
export const PAYMENT_METHODS = [
  { value: "square", label: "Card through Square" },
  { value: "cash", label: "Cash" },
  { value: "zelle", label: "Zelle" },
  { value: "venmo", label: "Venmo" },
  { value: "apple-pay", label: "Apple Pay" },
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]["value"];

export function paymentMethodLabel(method?: string): string {
  if (!method) return "";
  return PAYMENT_METHODS.find((m) => m.value === method)?.label ?? titleCaseSlug(method);
}

// How a booking is paid, in Julian's words (the client never sees a plan's
// name), and the kinds of payment on one, whose name a payment takes when
// it's given none.
export const BOOKING_PLANS: readonly { value: BookingPlan; label: string }[] = [
  { value: "per-session", label: "A retainer here, then an invoice per session" },
  { value: "total", label: "One total, paid here on a schedule" },
];
export const PAYMENT_KINDS: readonly { value: BookingPayment["kind"]; label: string }[] = [
  { value: "retainer", label: "Retainer" },
  { value: "payment", label: "Payment" },
];

export function paymentKindLabel(kind: BookingPayment["kind"]): string {
  return PAYMENT_KINDS.find((k) => k.value === kind)?.label ?? "Payment";
}
