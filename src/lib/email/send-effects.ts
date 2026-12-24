// What sending a pipeline email does to its project: the status it moves to,
// the follow-up it sets, the date hold it starts. Pure, so the send route,
// the Compose panel's tokens and the specs all work from the same rules; the
// route applies the plan once the email has gone. On a booking's session, a
// follow-up after the event (the review request's anniversary email) is the
// booking's: planned from its last date, and it clears the one another
// session holds (applySendEffects in apply-send.ts); the anniversary email
// itself clears it from whichever session holds it. On a booking with its
// own contract or retainer, the booking welcome also moves the other
// sessions that read them and are still at Booked, and the short welcome to
// a session added later moves that session once they cover it. A delivery's
// email moves the project to Delivered once nothing it owes is missing, and
// to Editing at most until then (stageAfter in src/lib/deliveries.ts).
//
// A new date hold starts only on a date that is one day and that nobody else
// has (dateCheck in src/lib/date-check.ts); one the check couldn't read
// starts as if it were free.

import type { EmailTemplate } from "./email-pipeline";
import { statusRank, type ClientStatus } from "../client-status";
import type { DateCheck } from "../date-check";
import { deliveryOf, stageAfter, type DeliveryKind, type DeliveryProject } from "../deliveries";
import { eventDay, formatHumanDate, listOf, shiftDay, studioToday } from "../field-format";
import { earlierFollowUps, followUpState, ownFollowUp } from "../follow-up";
import { statusTitle } from "../labels";
import {
  bookingAnniversary,
  bookingPaper,
  bookingTodayOn,
  holdsAnniversary,
  openLead,
  sameBooking,
  welcomeMoves,
  type BookingSession,
  type BookingView,
} from "../bookings";
import { sessionName, sessionNames } from "../project-name";
import { isClosed, runningHold } from "../project-state";

// The parts of a project the rules read: with what it owes and has out, for a
// delivery's email.
export type SendEffectsProject = DeliveryProject & {
  status?: string;
  eventDate?: string;
  holdUntil?: string;
  followUpAt?: string;
  followUpNote?: string;
  statusHistory?: { status?: string; changedAt?: string; kind?: string; from?: string }[];
};

// Where a project stands, for whether a follow-up set now would be settled
// already. Not what they wrote or answered, which the email itself follows.
// `contractIn` is whether its booking's contract books it.
const stands = ({ status, statusHistory, documents }: SendEffectsProject, contractIn?: boolean) => ({
  status,
  statusHistory,
  documents,
  booking: { contractIn },
});

export type SendEffectsPlan = {
  // Move the project forward to this status.
  advanceTo?: ClientStatus;
  // Close the project with this status (clearing its follow-up and hold).
  closeAs?: ClientStatus;
  // Set the next follow-up.
  followUp?: { at: string; note: string };
  // The follow-up in Julian's own words that one replaces.
  replaces?: { at: string; note: string };
  // Clear the follow-up it settles: one an earlier stage set, or the
  // anniversary email's own.
  clearFollowUp?: boolean;
  // Start a date hold running to this day.
  hold?: string;
  // It would have started one, but someone else has the date.
  noHold?: true;
  // The other sessions of the booking whose anniversary email the follow-up
  // replaces, or that the anniversary email itself settles, by name.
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
// that the booking welcome moves, by name, and the open leads that stay. Also
// whether its contract books this session while it's still a lead
// (bookingTodayOn).
export type SendEffectsBooking = {
  contractIn?: true;
  anniversaryFrom?: string;
  others: string[];
  covered?: boolean;
  alsoMoves?: string[];
  staysBehind?: StayingLead[];
};

// The booking's part of a send on one of its sessions (planSendEffects'
// `booking`), worked out within the same booking (sameBooking), with the
// sessions named as the booking names them (sessionNames).
export function sendEffectsBooking(
  session: BookingSession,
  view: BookingView,
  today: string = studioToday(),
): SendEffectsBooking {
  const members = sameBooking(session, view.sessions);
  const names = sessionNames(view.sessions);
  const nameOf = (s: BookingSession) => names.get(s.id) ?? sessionName(s);
  const others = members.filter((s) => s.id !== session.id);
  const paper = bookingPaper(session, view);
  const confirms = welcomeMoves(session, view);
  return {
    ...(bookingTodayOn(view.booking, view.sessions, today).get(session.id)?.contractIn ? { contractIn: true } : {}),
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
  const running = runningHold(project, today);
  if (running) return { until: running, running: true };
  if (holdDays && holdDays > 0) {
    return { until: shiftDay(today, { days: holdDays }), running: false };
  }
  return undefined;
}

// The hold an email from `template` names: the one running, or the one sending
// it would start (none on a date `date` says is taken). A template that
// doesn't hold the date names only a running hold.
export function holdUntilFor(
  template: EmailTemplate,
  project: SendEffectsProject,
  { today, holdDays, date }: { today: string; holdDays?: number; date?: DateCheck },
): string | undefined {
  const running = heldUntil(project, undefined, today);
  return running?.until ?? planSendEffects(template, project, { today, holdDays, date }).hold;
}

// What sending `template` on `project` today does. `today` is the studio's
// calendar day; `holdDays` the service's hold, when it has one; `booking`
// the booking's part on one of its sessions (sendEffectsBooking); `emailed`
// the deliveries whose email has gone already (emailedDeliveries), the one
// being sent counting either way, or "unread" when that couldn't be read:
// how far a delivery's email moves the project isn't known then, so the
// status is left alone; `date` the check on the project's date; and
// `asksQuestionnaire` whether there's a questionnaire to ask for
// (questionnaireOutstanding in src/lib/next-step.ts), without which no
// follow-up waits for one.
export function planSendEffects(
  template: EmailTemplate,
  project: SendEffectsProject,
  {
    today,
    holdDays,
    booking,
    emailed,
    date,
    asksQuestionnaire = true,
  }: {
    today: string;
    holdDays?: number;
    booking?: SendEffectsBooking;
    emailed?: readonly DeliveryKind[] | "unread";
    date?: DateCheck;
    asksQuestionnaire?: boolean;
  },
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
  // has hold days, on a date that is one day and isn't someone else's.
  if (template.holdsDate && eventDay(project.eventDate)) {
    const hold = heldUntil(project, holdDays, today);
    if (hold && !hold.running) {
      if (date?.blocks) plan.noHold = true;
      else plan.hold = hold.until;
    }
  }

  // A follow-up that would land in the past (an anniversary of a long-ago
  // event, say) isn't set, nor one that waits for a questionnaire nobody was
  // asked for, nor one the project is already past (a quote's once they're
  // booked, an agreement's once it's signed), so the one there stays. On a
  // booking, a follow-up after the event counts from the
  // booking's last date, so with no dated session none is set, and the
  // anniversary email another session holds is cleared for it.
  const f = template.followUp;
  if (f && (asksQuestionnaire || f.waitsFor !== "questionnaire")) {
    const event = booking ? (booking.anniversaryFrom ?? "") : eventDay(project.eventDate);
    const at = "days" in f ? shiftDay(today, { days: f.days }) : shiftDay(event, { months: f.monthsAfterEvent });
    const past = followUpState({ ...stands(project, booking?.contractIn), followUpAt: at, followUpNote: f.note }, today)?.quiet;
    if (at && at >= today && !past) {
      plan.followUp = { at, note: f.note };
      if (project.followUpAt && ownFollowUp(project)) {
        plan.replaces = { at: project.followUpAt, note: project.followUpNote?.trim() ?? "" };
      }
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

  // The anniversary email settles the follow-up that planned it, on whichever
  // of the booking's sessions holds it.
  if (template.settlesAnniversary) {
    if (project.followUpAt && holdsAnniversary(project)) plan.clearFollowUp = true;
    if (booking?.others.length) plan.clearsAnniversaryOn = booking.others;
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
  const clears = plan.clearsAnniversaryOn?.length ? `clears the anniversary email on ${listOf(plan.clearsAnniversaryOn)}` : "";
  const own = plan.replaces;
  const moves = plan.alsoMoves?.length ? `${listOf(plan.alsoMoves)} to ${statusTitle(CONFIRMED)}` : "";
  return [
    line,
    own && `It replaces your own follow-up for ${formatHumanDate(own.at)}${own.note ? ` (“${own.note}”)` : ""}.`,
    clears && `${line ? "It" : "Sending this"} ${clears}.`,
    moves && (line ? `It moves ${moves} too.` : `Sending this moves ${moves}.`),
    ...(plan.staysBehind ?? []).map(
      (s) =>
        `${s.name} ${s.status ? `stays at ${statusTitle(s.status)}` : "has no status yet"}. Set it to Booked first if this covers it.`,
    ),
    plan.noHold && "It starts no date hold, since the date is taken.",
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

// That a send started no date hold because someone else has the date, in a
// line after what it moved (Compose's sent line, Already sent's).
export function noHoldLine(noHold?: boolean): string {
  return noHold ? "No date hold started, since the date is taken." : "";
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
      | "advancesTo"
      | "closesAs"
      | "followUp"
      | "holdsDate"
      | "settlesFollowUp"
      | "settlesAnniversary"
      | "confirmsBooking"
      | "confirmsCovered"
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
  if (t.holdsDate) parts.push("holds the date for the service's hold days unless it's taken");
  const f = t.followUp;
  if (f) {
    const when =
      "days" in f
        ? `${plural(f.days, "day")} later${f.waitsFor === "questionnaire" ? ", if the questionnaire is still to come" : ""}`
        : `for ${plural(f.monthsAfterEvent, "month")} after the event, if that's still ahead`;
    parts.push(`sets a follow-up ${when} (“${f.note}”), replacing any already set`);
  }
  // A send that sets a follow-up replaces the old one instead.
  if (t.settlesFollowUp && t.advancesTo && !f) {
    parts.push("clears a follow-up an earlier stage set (not one you set yourself)");
  }
  if (t.settlesAnniversary) parts.push("clears the anniversary follow-up, on whichever of a booking's sessions has it");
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
