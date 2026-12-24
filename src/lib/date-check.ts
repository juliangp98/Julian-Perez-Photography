// Whether a project's date is free: the one rule every promise about a date
// reads, from the project page and Compose to the send itself, the drafter
// and the alerts. Someone else is on the date when their project is booked
// (isBooked in ./project-state) or its date hold is running. Any of them is
// worth a warning, since two short sessions can share a day. It blocks a
// quote, and a new hold, only with a wedding or a wedding film on either
// side. Pure: readDateCheck in ./date-check-store.ts reads the projects.

import { WEDDING_SERVICES } from "./deliveries";
import { eventDay, formatHumanDate, normalizeEmail } from "./field-format";
import { firstName } from "./project-name";
import { isBooked, isClosed, runningHold } from "./project-state";

// The parts of a project the rule reads.
export type DatedProject = {
  id?: string;
  clientName?: string;
  email?: string;
  partnerEmail?: string;
  status?: string;
  serviceType?: string;
  eventDate?: string;
  holdUntil?: string;
  bundleId?: string;
  documents?: readonly { type?: string; uploadedBy?: string }[];
  // Whether its booking's contract stands in for its own (bookingTodayOn).
  booking?: { contractIn?: boolean };
};

// Another couple's project on the date: booked, or a lead holding it until a
// day, by its client's first name.
export type DateClash = { id: string; name: string; blocks: boolean } & (
  | { kind: "booked" }
  | { kind: "held"; first?: string; until: string }
);

export type DateCheck = {
  // "no-day" is a date that isn't one day ("Fall 2027"), which can't be
  // checked, and "unread" one whose check failed. Neither is ever "free".
  state: "free" | "taken" | "no-date" | "no-day" | "unread";
  // One of the clashes stops a quote and a new hold.
  blocks: boolean;
  on: DateClash[];
  // The couple's own other projects that day (the client's or the partner's
  // address on both, or one booking): never a clash.
  theirs: { id: string; name: string }[];
};

const NOTHING = { blocks: false, on: [], theirs: [] };
export const UNREAD: DateCheck = { state: "unread", ...NOTHING };

// Who else is on this project's date, among `others`. The Cc list and second
// photographers never count, since a planner works other couples' days.
// Closed projects don't either.
export function dateCheck<P extends DatedProject & { id: string }>(
  project: DatedProject,
  others: readonly P[],
  today: string,
  nameOf: (other: P) => string,
): DateCheck {
  const day = eventDay(project.eventDate);
  if (!day) return { state: project.eventDate?.trim() ? "no-day" : "no-date", ...NOTHING };
  const couple = (p: DatedProject) =>
    [p.email, p.partnerEmail].map((e) => (e ? normalizeEmail(e) : "")).filter(Boolean);
  const mine = couple(project);
  const on: DateClash[] = [];
  const theirs: DateCheck["theirs"] = [];
  for (const other of others) {
    if (other.id === project.id || isClosed(other.status) || eventDay(other.eventDate) !== day) continue;
    const { id } = other;
    if (couple(other).some((e) => mine.includes(e)) || (!!project.bundleId && other.bundleId === project.bundleId)) {
      theirs.push({ id, name: nameOf(other) });
      continue;
    }
    const wedding = [project, other].some((p) => WEDDING_SERVICES.has(p.serviceType ?? ""));
    const clash = { id, name: nameOf(other), blocks: wedding };
    const until = runningHold(other, today);
    if (isBooked(other)) on.push({ ...clash, kind: "booked" });
    else if (until) on.push({ ...clash, kind: "held", first: firstName(other.clientName), until });
  }
  return { state: on.length ? "taken" : "free", blocks: on.some((c) => c.blocks), on, theirs };
}

// Another booking has the date for good: booked, not only held.
export const dateGone = (check?: DateCheck): boolean =>
  !!check?.on.some((c) => c.blocks && c.kind === "booked");

// How a clash of each kind begins.
const CLASH = { booked: "Booked: ", held: "Held for " } as const;

// A clash in words, the project's name apart so a page can link it.
export function clashWords(c: DateClash): { before: string; name: string; after: string } {
  return c.kind === "booked"
    ? { before: CLASH.booked, name: c.name, after: "" }
    : { before: CLASH.held, name: c.first ?? "another lead", after: ` until ${formatHumanDate(c.until)}` };
}

// "Booked: The Lane wedding; Held for Avery until June 1, 2027".
export const clashList = (check: DateCheck): string =>
  check.on
    .map(clashWords)
    .map((w) => `${w.before}${w.name}${w.after}`)
    .join("; ");

const THIS_DATE = "This date: ";

// The line an alert to Julian carries, when the date is taken. It names other
// clients, so it never goes to one.
export const thisDateLine = (check: DateCheck): string | undefined =>
  check.state === "taken" ? `${THIS_DATE}${clashList(check)}.` : undefined;

// How that line begins for either kind of clash, by which a reply that still
// quotes it is caught (ALERT_FRAGMENTS in src/lib/email/inbound.ts).
export const THIS_DATE_BEGINS = {
  booked: `${THIS_DATE}${CLASH.booked}`,
  held: `${THIS_DATE}${CLASH.held}`,
} as const;
