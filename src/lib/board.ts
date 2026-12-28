// The hub's projects page, below Today: which list a project stands in and
// where, what its line says, and whether a search finds it. One line per
// project, so each session of a booking stands on its own day with the booking's
// name under it. The page and Ask draw the same lines (boardLine). Pure.

import type { BookingTag } from "./bookings";
import type { ClientRecordFull } from "./clients";
import { contactLine, eventDay, formatEventDate, formatHumanDate } from "./field-format";
import { liveFollowUp } from "./follow-up";
import { statusTitle } from "./labels";
import { projectDisplayName, serviceNoun } from "./project-name";
import { runningHold } from "./project-state";
import { serviceTitle } from "./services-data";
import type { TodayRow } from "./today";
import { listedName } from "./today-list";

// A project on the board, with the booking it's a session of (BookingTag).
export type BoardRecord = ClientRecordFull & BookingTag;

// The lists in the order they're read. What's finished is folded away: a
// delivered project can still owe a review or an invoice, so it isn't.
export const BOARD_LISTS = [
  { key: "booked", title: "Booked", statuses: ["booked", "contract-signed", "planning", "scheduled"] },
  { key: "production", title: "In production", statuses: ["shot", "editing"] },
  { key: "leads", title: "Leads", statuses: ["new-inquiry", "responded", "in-conversation", "proposal-sent"] },
  { key: "delivered", title: "Delivered", statuses: ["delivered"] },
  { key: "finished", title: "Finished", statuses: ["complete", "archived", "lost", "declined"] },
] as const;
export type BoardListKey = (typeof BOARD_LISTS)[number]["key"] | "other";
export type BoardList<T> = { key: BoardListKey; title: string; records: T[] };

// By day, the soonest first, and what names no day after, as it came.
const byDay = <T extends BoardRecord>(records: T[]) =>
  [...records].sort((a, b) => (eventDay(a.eventDate) || "9999").localeCompare(eventDay(b.eventDate) || "9999"));

// The records in their lists, given newest activity first: what's booked and in
// production by day, a lead with a day ahead before the rest of them, and
// everything else as it came. A status the code doesn't know has a list of its
// own at the end, and a list with nothing in it isn't there.
export function boardLists<T extends BoardRecord>(records: readonly T[], today: string): BoardList<T>[] {
  const known = new Set<string>(BOARD_LISTS.flatMap((l) => l.statuses));
  const lists: BoardList<T>[] = BOARD_LISTS.map(({ key, title, statuses }) => {
    const held = records.filter((r) => (statuses as readonly string[]).includes(r.status ?? ""));
    if (key === "booked" || key === "production") return { key, title, records: byDay(held) };
    if (key !== "leads") return { key, title, records: held };
    const ahead = (r: T) => eventDay(r.eventDate) >= today;
    return { key, title, records: [...byDay(held.filter(ahead)), ...held.filter((r) => !ahead(r))] };
  });
  lists.push({ key: "other", title: "Other", records: records.filter((r) => !known.has(r.status ?? "")) });
  return lists.filter((l) => l.records.length > 0);
}

// The booking's name on a project's line: its booking's, or, for a group older
// code made that isn't a booking (two or more projects sharing a `bundle_id`
// with different people on them), the group's own. None on a one-off.
const bookingName = (r: BoardRecord) => (r.booking ? r.booking.label : r.rawGroup ? r.bundleLabel : undefined);

// ── A line ──

export type BoardLine = {
  id: string;
  date: string;
  name: string;
  // The booking it's a session of.
  booking?: string;
  // What it is and where it stands: "Wedding, Booked".
  kind: string;
  // What's next, and whether that's something Today asks for.
  next?: string;
  onToday?: boolean;
  // When each side last wrote.
  contact?: string;
};

// What's next on a project: why it's in Today (its most urgent row, `todays`
// being in Today's order), else its follow-up while that shows (liveFollowUp),
// else the date hold running, else nothing. It never guesses.
function whatsNext(r: BoardRecord, todays: readonly TodayRow[], today: string): Pick<BoardLine, "next" | "onToday"> {
  const row = todays.find((t) => t.projectId === r.id);
  if (row) return { next: row.reason, onToday: true };
  const followUp = liveFollowUp(r, today);
  if (followUp) {
    return {
      next: `Follow up ${formatHumanDate(followUp.at, { month: "short" })}${followUp.note ? `: ${followUp.note}` : ""}`,
    };
  }
  const hold = runningHold(r, today);
  return hold ? { next: `Date held until ${formatHumanDate(hold, { month: "short" })}` } : {};
}

export function boardLine(r: BoardRecord, todays: readonly TodayRow[], today: string): BoardLine {
  // On a booking's session, the booking's last contact, the same on each.
  const last = r.booking ?? r;
  // A reply waiting on Julian already says who wrote.
  const saysWho = todays.find((t) => t.projectId === r.id)?.rule === "reply";
  const contact = saysWho ? null : contactLine(last.lastInAt, last.lastOutAt, today);
  return {
    id: r.id,
    date: formatEventDate(r.eventDate, { month: "short" }) || "No date",
    name: listedName(r),
    booking: bookingName(r),
    kind: [serviceNoun(r.serviceType), statusTitle(r.status)].filter(Boolean).join(", "),
    ...whatsNext(r, todays, today),
    ...(contact ? { contact } : {}),
  };
}

// ── Search ──

// Whether every word of a search is on a project, in any order: in the
// client's, the partner's and the Cc people's names and addresses, the project's
// name, its kind, its booking and its places. With no words, everything is.
export function matchesSearch(r: BoardRecord, search: string): boolean {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const on = [
    r.clientName,
    r.email,
    r.partnerName,
    r.partnerEmail,
    ...(r.ccEmails ?? []),
    projectDisplayName(r),
    r.serviceType,
    serviceTitle(r.serviceType),
    serviceNoun(r.serviceType),
    bookingName(r),
    ...(r.locations ?? []).flatMap((l) => [l.label, l.address]),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return words.every((word) => on.includes(word));
}
