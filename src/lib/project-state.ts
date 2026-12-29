// What a project's own record says of where it stands: whether it's booked,
// whether its date hold is running, when a lead was closed, where its booking
// last stood, and how a mark on Today reads. In a file of its own, since the
// Today list (today.ts), the follow-ups (follow-up.ts, which today.ts reads),
// the next steps (next-step.ts) and the date check (date-check.ts) all ask.
// Pure.

import { CLIENT_STATUS_TERMINAL, lastOpenStatus, statusMoves, statusRank, type ClientStatus } from "./client-status";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

// Archived, lost or declined.
export const isClosed = (status?: string): boolean => CLIENT_STATUS_TERMINAL.includes(status as ClientStatus);

// Whether a project got as far as Shot and wasn't lost or declined, as one a
// journal post can start from did. An archived one goes by the last status it
// held.
export const wasShot = (p: { status?: string; statusHistory?: { status?: string }[] }): boolean =>
  p.status !== "lost" && p.status !== "declined" && statusRank(lastOpenStatus(p)) >= statusRank("shot");

// Whether a Square contract of Julian's is on the project: a lead with one
// said yes, so it's past the inquiry reply and the quote's follow-ups (the
// project page's next step reads it the same way).
export function hasOwnContract(docs?: readonly { type?: string; uploadedBy?: string }[]): boolean {
  return !!docs?.some((d) => d.type === "contract" && d.uploadedBy !== "client");
}

// Whether the date is this project's: at Booked or later, or a lead with a
// contract of Julian's on it or on its booking (`contractIn`, bookingTodayOn
// in ./bookings). A closed project never is, whatever is still on it.
export function isBooked(p: {
  status?: string;
  documents?: readonly { type?: string; uploadedBy?: string }[];
  booking?: { contractIn?: boolean };
}): boolean {
  if (isClosed(p.status)) return false;
  return statusRank(p.status) >= statusRank("booked") || hasOwnContract(p.documents) || !!p.booking?.contractIn;
}

// The last day of the date hold that's running (today or later), if one is.
// A hold only applies before the date is being reserved, so a project at
// Booked or later, or a closed one, has none.
export function runningHold(p: { status?: string; holdUntil?: string }, today: string): string | undefined {
  if (isClosed(p.status) || statusRank(p.status) >= statusRank("booked")) return undefined;
  return p.holdUntil && p.holdUntil >= today ? p.holdUntil : undefined;
}

// When a lead was last closed as lost: a message from before then had its
// answer in the closing.
export function lostAt(
  history?: { status?: string; changedAt?: string; kind?: string; from?: string }[],
): string | undefined {
  // A note added since carries the status too, but isn't the close.
  return statusMoves(history ?? []).filter((h) => h.status === "lost").at(-1)?.changedAt;
}

// Where the booking last stood: the latest status at or below Contract signed
// among the project's moves and its current status, so a status set back by
// hand counts from then on.
export function bookingPosition(p: {
  status?: string;
  statusHistory?: { status?: string; kind?: string; from?: string }[];
}): string | undefined {
  const cutoff = statusRank("contract-signed");
  return [...statusMoves(p.statusHistory ?? []), { status: p.status }]
    .filter((m) => statusRank(m.status) >= 0 && statusRank(m.status) <= cutoff)
    .at(-1)?.status;
}

// The key of Today's row for the couple's message that hasn't had an answer.
export const replyKey = (lastInAt: string) => `reply:${lastInAt}`;

// The key of Today's row for a follow-up that's due. When Julian sets or moves
// one himself, the day he did is kept under it too (the update route), which
// hides nothing, being no later than today.
export const followUpKey = (day: string) => `follow-up:${day}`;

// The key kept beside it when what that follow-up waits for (`rule`, as
// src/lib/follow-up.ts names it) had happened already: he wants it then, so
// it's his own from there. Named with the rule, so another follow-up the site
// sets for that day never reads it.
export const keptFollowUpKey = (day: string, rule: string) => `${followUpKey(day)}:${rule}`;

// The key of Today's row for a date hold that ended, by its last day. A lead
// that closes keeps the day under it too (keepHoldDay in clients.ts).
export const holdKey = (day: string) => `hold:${day}`;

// Whether a project had a hold that's cleared now, which only closing it does:
// a lead closed and reopened. Its marks name each hold's last day.
export function heldBefore(p: { holdUntil?: string; todayDismissed?: Record<string, string> }): boolean {
  return !p.holdUntil && Object.keys(p.todayDismissed ?? {}).some((key) => /^hold:\d{4}-\d{2}-\d{2}$/.test(key));
}

// The key of the line that a client's answers name another date or package than
// the project (detailsApart in src/lib/details-apart.ts), by both of them, so
// when either changes the line shows again.
const KEY_WORDS = 80;
export const apartKey = ({ id, wrote, says }: { id: string; wrote: string; says: string }) =>
  [`apart:${id}`, ...[wrote, says].map((words) => words.toLowerCase().slice(0, KEY_WORDS))].join("|");

// Whether a mark on Today hides its row: marked handled, or snoozed until a
// day after today. The project page's next step reads the same marks, and so do
// its lines about what their answers say otherwise.
export function hiddenByMark(mark: string | undefined, today: string): boolean {
  if (!mark) return false;
  return mark === "handled" || (DAY.test(mark) && mark > today);
}
