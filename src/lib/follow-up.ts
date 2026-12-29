// A project's next follow-up as it reads today. The store keeps a day and a
// note, and the note is the only sign of who set it: a pipeline email, the
// call summary, or Julian in his own words. What one of the first two waits
// for can happen without anyone clearing it (the questionnaire comes back,
// the couple writes, they book), so whether it still shows is a rule worked
// out each time it's read, by Today, the morning email, the board, the
// project's header and its next step alike. One in his own words is never
// settled and never moved here, and neither is one of the site's he moved to
// another day himself after what it waits for had happened: he wants it then.
// Pure, and read by the browser.

import type { BookingContactOn } from "./bookings";
import { statusRank, type ClientStatus } from "./client-status";
import { EMAIL_TEMPLATES, type FollowUpWait } from "./email/email-pipeline";
import { eventDay, shiftDay, studioDayOf } from "./field-format";
import { bookingPosition, followUpKey, isBooked, keptFollowUpKey, lostAt, replyKey } from "./project-state";

// The follow-up the call summary's first save sets, and the note it set
// before, which a project may still hold.
export const RECAP_FOLLOW_UP_NOTE = "Send the recap, or the contract and invoice";
const FORMER_RECAP_FOLLOW_UP_NOTE = "Send the recap and proposal";

// The follow-up note a sent review request plans: the anniversary email.
export const ANNIVERSARY_NOTE: string =
  EMAIL_TEMPLATES.find((t) => t.id === "review-request")?.followUp?.note ?? "";

// What each note the site sets waits for, in its words now and before, and
// how many days out it was set where that counts. "call" is the call
// summary's.
const SET_BY_SITE = new Map<string, { waitsFor: FollowUpWait | "call"; days?: number }>([
  [RECAP_FOLLOW_UP_NOTE, { waitsFor: "call" }],
  [FORMER_RECAP_FOLLOW_UP_NOTE, { waitsFor: "call" }],
  ...EMAIL_TEMPLATES.flatMap((t) => {
    const f = t.followUp;
    if (!f?.waitsFor) return [];
    const rule = { waitsFor: f.waitsFor, ...("days" in f ? { days: f.days } : {}) };
    return [f.note, t.formerly?.note].filter((n): n is string => !!n).map((n) => [n, rule] as const);
  }),
]);

// The notes of the follow-ups the pipeline set before a status: the call
// summary's, those of templates for an earlier stage, and a lost lead's
// check-in, since one who comes back and books has answered it. A template
// that settles them can tell them from one set by hand, or by a later stage.
export function earlierFollowUps(before: ClientStatus): Set<string> {
  const rank = statusRank(before);
  return new Set([
    RECAP_FOLLOW_UP_NOTE,
    FORMER_RECAP_FOLLOW_UP_NOTE,
    ...EMAIL_TEMPLATES.flatMap((t) =>
      t.followUp && statusRank(t.stage) < rank
        ? [t.followUp.note, ...(t.formerly?.note ? [t.formerly.note] : [])]
        : [],
    ),
  ]);
}

// A follow-up in Julian's own words (or with none): no rule settles or moves
// it, and Compose says when a send would replace it.
export const ownFollowUp = (p: { followUpAt?: string; followUpNote?: string }): boolean =>
  !!p.followUpAt && !SET_BY_SITE.has(p.followUpNote?.trim() ?? "");

// The parts of a project the rule reads.
export type FollowUpProject = {
  status?: string;
  statusHistory?: { status?: string; changedAt?: string; kind?: string; from?: string }[];
  documents?: readonly { type?: string; uploadedBy?: string }[];
  eventDate?: string;
  questionnaireSnapshot?: string;
  followUpAt?: string;
  followUpNote?: string;
  // When the couple last wrote and when Julian last wrote to them, and the
  // Today rows marked on it. On a booking's session, the booking's last
  // contact counts instead (contactOn in ./bookings), but for the day its own
  // follow-up was set by hand.
  lastInAt?: string;
  lastOutAt?: string;
  todayDismissed?: Record<string, string>;
  booking?: Partial<BookingContactOn> & { contractIn?: boolean };
};

// Why a follow-up doesn't show: what it waited for has happened, or the
// couple wrote and their own row stands in for it until that's answered.
export type FollowUpQuiet = "questionnaire" | "shoot" | "booked" | "signed" | "reply";
export const FOLLOW_UP_QUIET: Record<FollowUpQuiet, string> = {
  questionnaire: "Settled: the questionnaire is back.",
  shoot: "Settled: the shoot has passed.",
  booked: "Settled: they're booked.",
  signed: "Settled: the contract is signed.",
  reply: "Waiting on your reply first.",
};

export type FollowUpState = {
  // The day it's for: the stored one, or a later one when the days count
  // again from Julian's answer.
  at: string;
  note: string;
  // The stored day, which a change is checked against.
  stored: string;
  quiet?: FollowUpQuiet;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const timeOf = (iso?: string) => (iso ? Date.parse(iso) || 0 : 0);

// The project's follow-up with whether it shows, for the header, which keeps
// a quiet one in sight. Undefined when none is set.
export function followUpState(p: FollowUpProject, today: string): FollowUpState | undefined {
  const stored = p.followUpAt;
  if (!stored || !DAY.test(stored)) return undefined;
  const note = p.followUpNote?.trim() ?? "";
  const as = (quiet?: FollowUpQuiet, at = stored): FollowUpState => ({ at, note, stored, ...(quiet ? { quiet } : {}) });
  const rule = SET_BY_SITE.get(note);
  if (!rule) return as();
  const settled = waitFor(p, today, rule.waitsFor);
  // One he moved here himself after that stays his (keptFollowUp).
  if (settled) return as(p.todayDismissed?.[keptFollowUpKey(stored, rule.waitsFor)] ? undefined : settled);
  return rule.waitsFor === "reply" ? afterTheyWrote(p, stored, rule.days, as) : as();
}

// Why what a follow-up waits for has happened, or undefined while it hasn't.
function waitFor(
  p: FollowUpProject,
  today: string,
  waitsFor: FollowUpWait | "call",
): Exclude<FollowUpQuiet, "reply"> | undefined {
  switch (waitsFor) {
    case "questionnaire": {
      if (p.questionnaireSnapshot?.trim()) return "questionnaire";
      const shoot = eventDay(p.eventDate);
      return (shoot && shoot < today) || statusRank(p.status) >= statusRank("shot") ? "shoot" : undefined;
    }
    // Signed is where the booking last stood, not the status now: answers
    // move a booked project to Planning by themselves, and a paid invoice
    // alone is no signature.
    case "agreement":
      return bookingPosition(p) === "contract-signed" ? "signed" : undefined;
    case "call":
    case "reply":
      return isBooked(p) ? "booked" : undefined;
    // The anniversary email clears its own when it's sent (apply-send.ts).
    default:
      return undefined;
  }
}

// The mark to keep as Julian sets or moves a follow-up to `at` himself, when it
// has one of the site's notes and what that waits for has happened already: he
// wants it then all the same. Undefined for any other. `at` and the note are the
// ones it will have.
export function keptFollowUp(p: FollowUpProject, today: string): string | undefined {
  const { waitsFor } = SET_BY_SITE.get(p.followUpNote?.trim() ?? "") ?? {};
  const settled = waitsFor && waitFor(p, today, waitsFor);
  return settled && p.followUpAt ? keptFollowUpKey(p.followUpAt, waitsFor) : undefined;
}

// One that waits for the couple to answer, once they have: hidden while their
// message waits for Julian on Today, or is snoozed there, and counted again
// from his answer. A message from the day it was set or before was written
// first. That day is the one he set or moved it on himself, kept among the
// project's marks (followUpKey), else its own less the days the email set it
// for. Marking the message handled is an answer without a day, so the
// follow-up keeps its own.
function afterTheyWrote(
  p: FollowUpProject,
  stored: string,
  days: number | undefined,
  as: (quiet?: FollowUpQuiet, at?: string) => FollowUpState,
): FollowUpState {
  const { lastInAt, lastOutAt } = p.booking ?? p;
  // No reply row shows on an archived or declined project, nor for a message
  // from before a lead was closed.
  if (!lastInAt || p.status === "archived" || p.status === "declined") return as();
  if (p.status === "lost" && timeOf(lastInAt) <= timeOf(lostAt(p.statusHistory))) return as();
  if (timeOf(lastInAt) > timeOf(lastOutAt)) {
    const handled = p.booking ? p.booking.replyHandled : p.todayDismissed?.[replyKey(lastInAt)] === "handled";
    return as(handled || p.booking?.noReplyRow ? undefined : "reply");
  }
  const byHand = p.todayDismissed?.[followUpKey(stored)] ?? "";
  const setOn = DAY.test(byHand) ? byHand : shiftDay(stored, { days: -(days ?? 0) });
  if (!days || !lastOutAt || studioDayOf(lastInAt) <= setOn) return as();
  const again = shiftDay(studioDayOf(lastOutAt), { days });
  return as(undefined, again > stored ? again : stored);
}

// The follow-up while it shows: what every list and the next step read.
export function liveFollowUp(p: FollowUpProject, today: string): FollowUpState | undefined {
  const state = followUpState(p, today);
  return state?.quiet ? undefined : state;
}
