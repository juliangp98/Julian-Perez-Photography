// What sending a pipeline email does to its project: the status it moves to,
// the follow-up it sets, the date hold it starts. Pure, so the send route,
// the Compose panel's tokens and the specs all work from the same rules; the
// route applies the plan once the email has gone. On a booking's session, a
// follow-up after the event (the review request's anniversary email) is the
// booking's: planned from its last date, and it clears the one another
// session holds (applySendEffects in apply-send.ts). On a booking with its
// own contract or retainer, the booking welcome also moves the other
// sessions that read them and are still at Booked, and the short welcome to
// a session added later moves that session once they cover it. A delivery's
// email moves the project to Delivered once nothing it owes is missing, and
// to Editing at most until then (stageAfter in src/lib/deliveries.ts).

import { EMAIL_TEMPLATES, type EmailTemplate } from "./email-pipeline";
import {
  CLIENT_STATUS_TERMINAL,
  statusRank,
  type ClientStatus,
} from "../client-status";
import { deliveryOf, stageAfter, type DeliveryKind, type DeliveryProject } from "../deliveries";
import { formatHumanDate, listOf, shiftDay } from "../field-format";
import { statusTitle } from "../labels";
import {
  bookingAnniversary,
  bookingPaper,
  holdsAnniversary,
  openLead,
  sameBooking,
  welcomeMoves,
  type BookingSession,
  type BookingView,
} from "../bookings";
import { sessionName, sessionNames } from "../project-name";

// The parts of a project the rules read: with what it owes and has out, for a
// delivery's email.
export type SendEffectsProject = DeliveryProject & {
  status?: string;
  eventDate?: string;
  holdUntil?: string;
  followUpAt?: string;
  followUpNote?: string;
};

// The follow-up the call summary's first save sets, and the note it set
// before, which a project may still hold.
export const RECAP_FOLLOW_UP_NOTE = "Send the recap, or the contract and invoice";
const FORMER_RECAP_FOLLOW_UP_NOTE = "Send the recap and proposal";

// The notes of the follow-ups the pipeline set before a status: the call
// summary's, and those of templates for an earlier stage, each in its words
// now and before (`formerly`). A template that settles them can tell them
// from one set by hand, or by a later stage.
export function earlierFollowUps(before: ClientStatus): Set<string> {
  const rank = statusRank(before);
  return new Set([
    RECAP_FOLLOW_UP_NOTE,
    FORMER_RECAP_FOLLOW_UP_NOTE,
    ...EMAIL_TEMPLATES.flatMap((t) => {
      const r = statusRank(t.stage);
      if (!t.followUp || r < 0 || r >= rank) return [];
      return [t.followUp.note, ...(t.formerly?.note ? [t.formerly.note] : [])];
    }),
  ]);
}

export type SendEffectsPlan = {
  // Move the project forward to this status.
  advanceTo?: ClientStatus;
  // Close the project with this status (clearing its follow-up and hold).
  closeAs?: ClientStatus;
  // Set the next follow-up.
  followUp?: { at: string; note: string };
  // Clear the follow-up an earlier stage set.
  clearFollowUp?: boolean;
  // Start a date hold running to this day.
  hold?: string;
  // The other sessions of the booking whose anniversary email the follow-up
  // replaces, by name: set only when it sets one.
  clearsAnniversaryOn?: string[];
  // The booking's other sessions the welcome moves to Contract signed too, by
  // name, and the leads sharing its contract and retainer that stay where
  // they are.
  alsoMoves?: string[];
  staysBehind?: StayingLead[];
};

// A lead the booking welcome doesn't move, by name, and where it stands.
export type StayingLead = { name: string; status?: string };

// The status a confirmed booking's sessions move to, by the booking welcome
// and by the short welcome to a session added later.
const CONFIRMED: ClientStatus = "contract-signed";

// What a send on a booking's session reads of its booking: the day its
// anniversary is planned from (the latest event day among its live
// sessions); the other sessions of the same booking holding the anniversary
// email, by name; and, when this session reads the booking's own contract and
// retainer (bookingPaper), whether they cover it, the others still at Booked
// that the booking welcome moves, by name, and the open leads that stay.
export type SendEffectsBooking = {
  anniversaryFrom?: string;
  others: string[];
  covered?: boolean;
  alsoMoves?: string[];
  staysBehind?: StayingLead[];
};

// The booking's part of a send on one of its sessions (planSendEffects'
// `booking`), worked out within the same booking (sameBooking), with the
// sessions named as the booking names them (sessionNames).
export function sendEffectsBooking(session: BookingSession, view: BookingView): SendEffectsBooking {
  const members = sameBooking(session, view.sessions);
  const names = sessionNames(view.sessions);
  const nameOf = (s: BookingSession) => names.get(s.id) ?? sessionName(s);
  const others = members.filter((s) => s.id !== session.id);
  const paper = bookingPaper(session, view);
  const confirms = welcomeMoves(session, view);
  return {
    anniversaryFrom: bookingAnniversary(members),
    others: others.filter(holdsAnniversary).map(nameOf),
    ...(paper
      ? {
          covered: paper.covered,
          alsoMoves: others.filter((s) => confirms.includes(s.id) && s.status === "booked").map(nameOf),
          staysBehind: others
            .filter((s) => paper.sharing.includes(s.id) && openLead(s.status))
            .map((s) => ({ name: nameOf(s), status: s.status })),
        }
      : {}),
  };
}

const isClosed = (status?: string) =>
  CLIENT_STATUS_TERMINAL.includes(status as ClientStatus);

// The day a project's date is held until: the hold that's running (today or
// later), or the one a quote sent today would start (today plus the
// service's hold days). A hold only applies before the date is being reserved,
// so a project at "booked" or later, or a closed one, has none.
export function heldUntil(
  project: SendEffectsProject,
  holdDays: number | undefined,
  today: string,
): { until: string; running: boolean } | undefined {
  if (isClosed(project.status)) return undefined;
  if (statusRank(project.status) >= statusRank("booked")) return undefined;
  if (project.holdUntil && project.holdUntil >= today) {
    return { until: project.holdUntil, running: true };
  }
  if (holdDays && holdDays > 0) {
    return { until: shiftDay(today, { days: holdDays }), running: false };
  }
  return undefined;
}

// The hold an email from `template` names: the one running, or the one sending
// it would start. A template that doesn't hold the date names only a running
// hold.
export function holdUntilFor(
  template: EmailTemplate,
  project: SendEffectsProject,
  { today, holdDays }: { today: string; holdDays?: number },
): string | undefined {
  const running = heldUntil(project, undefined, today);
  return running?.until ?? planSendEffects(template, project, { today, holdDays }).hold;
}

// What sending `template` on `project` today does. `today` is the studio's
// calendar day; `holdDays` the service's hold, when it has one; `booking`
// the booking's part on one of its sessions (sendEffectsBooking); `emailed`
// the deliveries whose email has gone already (emailedDeliveries), the one
// being sent counting either way, or "unread" when that couldn't be read:
// how far a delivery's email moves the project isn't known then, so the
// status is left alone.
export function planSendEffects(
  template: EmailTemplate,
  project: SendEffectsProject,
  {
    today,
    holdDays,
    booking,
    emailed,
  }: { today: string; holdDays?: number; booking?: SendEffectsBooking; emailed?: readonly DeliveryKind[] | "unread" },
): SendEffectsPlan {
  const plan: SendEffectsPlan = {};

  // A "no" email closes the project and nothing else follows from it.
  if (template.closesAs) {
    if (project.status !== template.closesAs) plan.closeAs = template.closesAs;
    return plan;
  }

  // Forward only, and a closed project stays closed until reopened by hand.
  const delivery = deliveryOf(template.id);
  const to = !delivery ? template.advancesTo : emailed === "unread" ? undefined : stageAfter(delivery, project, emailed);
  if (to && !isClosed(project.status) && statusRank(to) > statusRank(project.status)) plan.advanceTo = to;
  if (template.confirmsCovered && booking?.covered && project.status === "booked") plan.advanceTo = CONFIRMED;

  // A running hold is left as it is; a new one starts only when the service
  // has hold days.
  if (template.holdsDate) {
    const hold = heldUntil(project, holdDays, today);
    if (hold && !hold.running) plan.hold = hold.until;
  }

  // A follow-up that would land in the past (an anniversary of a long-ago
  // event, say) isn't set. On a booking, a follow-up after the event counts
  // from the booking's last date, so with no dated session none is set, and
  // the anniversary email another session holds is cleared for it.
  const f = template.followUp;
  if (f) {
    const event = booking ? (booking.anniversaryFrom ?? "") : (project.eventDate ?? "");
    const at = "days" in f ? shiftDay(today, { days: f.days }) : shiftDay(event, { months: f.monthsAfterEvent });
    if (at && at >= today) {
      plan.followUp = { at, note: f.note };
      if (booking && "monthsAfterEvent" in f && booking.others.length) plan.clearsAnniversaryOn = booking.others;
    }
  }

  const settles = template.confirmsCovered ? plan.advanceTo : template.settlesFollowUp ? template.advancesTo : undefined;
  if (
    settles &&
    !plan.followUp &&
    project.followUpAt &&
    earlierFollowUps(settles).has(project.followUpNote ?? "")
  ) {
    plan.clearFollowUp = true;
  }

  if (template.confirmsBooking) {
    if (booking?.alsoMoves?.length) plan.alsoMoves = booking.alsoMoves;
    if (booking?.staysBehind?.length) plan.staysBehind = booking.staysBehind;
  }

  return plan;
}

// What sending a template does to one project, in a line (Compose shows it
// before the send), from its plan.
export function planEffectsLine(plan?: SendEffectsPlan): string {
  if (!plan) return "";
  const parts: string[] = [];
  if (plan.closeAs) parts.push(`closes the project as ${statusTitle(plan.closeAs)}`);
  if (plan.advanceTo) parts.push(`moves the project to ${statusTitle(plan.advanceTo)}`);
  if (plan.hold) parts.push(`holds the date until ${formatHumanDate(plan.hold)}`);
  if (plan.followUp) {
    parts.push(`sets a follow-up for ${formatHumanDate(plan.followUp.at)}`);
  }
  if (plan.clearFollowUp) parts.push("clears the follow-up it settles");
  const line = parts.length ? `Sending this ${listOf(parts)}.` : "";
  const clears = plan.followUp && plan.clearsAnniversaryOn?.length ? plan.clearsAnniversaryOn : [];
  const moves = plan.alsoMoves?.length ? `${listOf(plan.alsoMoves)} to ${statusTitle(CONFIRMED)}` : "";
  return [
    line,
    clears.length ? `It clears the anniversary email on ${listOf(clears)}.` : "",
    moves && (line ? `It moves ${moves} too.` : `Sending this moves ${moves}.`),
    ...(plan.staysBehind ?? []).map(
      (s) =>
        `${s.name} ${s.status ? `stays at ${statusTitle(s.status)}` : "has no status yet"}. Set it to Booked first if this covers it.`,
    ),
  ]
    .filter(Boolean)
    .join(" ");
}

// The booking's other sessions a booking welcome moved, in a line after what
// it moved here (Compose's sent line, Already sent's).
export function alsoMovedLine(names?: string[]): string {
  return names?.length ? `${listOf(names)} moved to ${statusTitle(CONFIRMED)} too.` : "";
}

// The anniversary emails a send cleared on the booking's other sessions, in
// a line after what it moved (Compose's sent line, Already sent's).
export function anniversaryClearedLine(names?: string[]): string {
  return names?.length ? `Anniversary email cleared on ${listOf(names)}.` : "";
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

// What sending a template does to any project, in a line, by the same rules
// planSendEffects applies to one (the Content page lists every template with
// it): a close and nothing else, else a forward move (a delivery's once the
// project's others are out), a date hold, a follow-up, or clearing a follow-up
// an earlier stage set when it sets none; then what the two welcomes do on a
// booking.
export function templateEffectsLine(
  t: Partial<Pick<EmailTemplate, "id">> &
    Pick<
      EmailTemplate,
      "advancesTo" | "closesAs" | "followUp" | "holdsDate" | "settlesFollowUp" | "confirmsBooking" | "confirmsCovered"
    >,
): string {
  if (t.closesAs) {
    return `Sending this closes the project as ${statusTitle(t.closesAs)} and clears its follow-up and date hold.`;
  }
  if (t.confirmsCovered) {
    return `Once the booking is confirmed and its retainer is paid, sending this moves a session still at Booked to ${statusTitle(CONFIRMED)}. Otherwise it leaves the project as it is.`;
  }
  const parts: string[] = [];
  if (t.advancesTo) {
    const once = t.id && deliveryOf(t.id) ? ", once everything it owes is out" : "";
    parts.push(`moves the project forward to ${statusTitle(t.advancesTo)}${once}`);
  }
  if (t.holdsDate) parts.push("holds the date for the service's hold days");
  const f = t.followUp;
  if (f) {
    parts.push(
      "days" in f
        ? `sets a follow-up ${plural(f.days, "day")} later (“${f.note}”)`
        : `sets a follow-up for ${plural(f.monthsAfterEvent, "month")} after the event, if that's still ahead (“${f.note}”)`,
    );
  }
  // A send that sets a follow-up replaces the old one instead.
  if (t.settlesFollowUp && t.advancesTo && !f) {
    parts.push("clears a follow-up an earlier stage set (not one you set yourself)");
  }
  const line = parts.length ? `Sending this ${listOf(parts)}.` : "Sending this leaves the project as it is.";
  return t.confirmsBooking
    ? `${line} On a booking with its own contract or retainer, the other sessions still at Booked move too.`
    : line;
}

// What applying a send meant to change but couldn't, in a line after `lead`
// ("The email went", "Noted"), for Compose and Already sent alike. An entry
// the map doesn't name reads as written ("the anniversary email on
// <session>", "the booking's other sessions").
const NOT_MOVED: Record<string, string> = {
  status: "the status",
  hold: "the date hold",
  followUp: "the follow-up",
};
export function notMovedLine(lead: string, notMoved?: string[]): string {
  if (!notMoved?.length) return "";
  const what = listOf(notMoved.map((n) => NOT_MOVED[n] ?? n));
  return `${lead}, but ${what} couldn't be updated.${
    notMoved.includes("status") ? " Set the status at the top of the page." : ""
  }`;
}
