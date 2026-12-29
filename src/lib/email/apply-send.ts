// What a pipeline email does to its project once it has gone (planned by
// planSendEffects in send-effects.ts): its status, the date hold and the next
// follow-up. Applied when a Compose send goes out, and when the owner notes
// one as sent another way (Already sent on the next step), so both move the
// project the same. Server-only.
//
// On a booking's session, the anniversary email a review request sets is the
// booking's: planned from the latest date among its live sessions, set on
// the session that sent it, and cleared from every other session of the
// same booking (sameBooking in src/lib/bookings.ts) that held one, each with
// a note naming where it went. The anniversary email itself clears it from
// whichever of them holds it, the sending session included.
//
// Every clear is checked against the day and the note the follow-up had when
// the project was read. One set or changed while the email was going stays,
// and nothing is said of it: it isn't what the send settles.
//
// A date hold starts only on a date nobody else has (planSendEffects), by the
// check the caller made before the email went, or one made here. When it
// starts none for that, `noHold` says so.
//
// The booking welcome moves its own session as on a one-off. Then, on a
// booking whose own contract or retainer this session reads, it confirms the
// others in one write (confirmBookingSessions, given welcomeMoves' ids):
// those still at Booked move to Contract signed, each with a note naming the
// session it went from, and a follow-up it settles is cleared from any of
// them. When the booking can't be read or that write fails, this session has
// moved and the rest haven't, which `notMoved` says. A Compose send reads the
// booking before the email goes (bookingBeforeSend), as the page did to say
// what it would move: once recorded, the welcome itself counts toward whose
// contract and retainer a session reads. The short welcome to a
// session added later moves that session alone, once the booking covers it.
//
// A delivery's email moves the project to Delivered once nothing it owes is
// missing, and to Editing at most until then. What's out is the links on the
// project and the emails already sent, which are read only while the links
// leave something missing. When they can't be read the status stays, and
// `notMoved` says so.
//
// A template for a booking's sessions alone (bookingOnly) is refused on a
// one-off before it's sent or noted (bookingOnlyRefused).

import "server-only";
import * as Sentry from "@sentry/nextjs";
import {
  addNote,
  advanceStatus,
  closeProject,
  dismissToday,
  setFollowUp,
  setHold,
  type ClientRecordFull,
} from "@/lib/clients";
import { getPrices } from "@/lib/content";
import { statusRank, type ClientStatus } from "@/lib/client-status";
import { deliveryOf, emailedDeliveries, missing, type DeliveryKind } from "@/lib/deliveries";
import type { DateCheck } from "@/lib/date-check";
import { readDateCheck } from "@/lib/date-check-store";
import type { EmailTemplate } from "@/lib/email/email-pipeline";
import {
  planSendEffects,
  sendEffectsBooking,
  type SendEffectsBooking,
} from "@/lib/email/send-effects";
import { studioToday } from "@/lib/field-format";
import { earlierFollowUps } from "@/lib/follow-up";
import {
  BOOKING_NOTE,
  holdsAnniversary,
  sameBooking,
  sessionLive,
  welcomeMoves,
  type BookingView,
} from "@/lib/bookings";
import { bookingOf, confirmBookingSessions, getBooking } from "@/lib/bookings-store";
import { listSentEmails } from "@/lib/messages";
import { holdKey } from "@/lib/project-state";
import { questionnaireOutstanding, sentTemplates } from "@/lib/next-step";
import { hasQuestionnaire } from "@/lib/questionnaire-rules";
import { sessionName, sessionNames } from "@/lib/project-name";

// What the send changed on the project, for the caller to confirm, and what
// it meant to change but couldn't. `anniversaryCleared` names the booking's
// other sessions whose anniversary email it cleared, and `alsoMoved` those
// the booking welcome moved to Contract signed.
export type SendMoved = {
  status?: ClientStatus;
  followUpAt?: string;
  followUpNote?: string;
  holdUntil?: string;
  followUpCleared?: boolean;
  anniversaryCleared?: string[];
  alsoMoved?: string[];
};
export type SendNotMoved =
  | "status"
  | "hold"
  | "followUp"
  | `the anniversary email on ${string}`
  | "the booking's other sessions";

// The note on a session whose anniversary email a send on another session
// of its booking cleared: a review request, which plans the booking's there,
// or the anniversary email itself.
const anniversaryClearedNote = (name: string) => `Anniversary email cleared. The booking's is on ${name}.`;
const anniversarySentNote = (name: string) => `Anniversary email cleared. It was sent from ${name}.`;

// Whether a send (or an Already sent) of `template` is refused on this
// project: a template for a booking's sessions alone, on a project that
// isn't one (BOOKING_REFUSAL.bookingOnly is what the route answers).
export async function bookingOnlyRefused(
  record: Pick<ClientRecordFull, "bundleId">,
  template: Pick<EmailTemplate, "bookingOnly">,
  route: string,
): Promise<boolean> {
  if (!template.bookingOnly) return false;
  return !(await getBooking(record.bundleId, route));
}

// The booking a welcome is about to go from, or that it couldn't be read
// (reported here), which never stops the send. Undefined for a template or a
// project that has none to read.
export type BookingBeforeSend = { view: BookingView<ClientRecordFull> | null } | { failed: true };
export async function bookingBeforeSend(
  record: ClientRecordFull,
  template: Pick<EmailTemplate, "confirmsBooking">,
  route: string,
): Promise<BookingBeforeSend | undefined> {
  if (!template.confirmsBooking || !record.bundleId) return undefined;
  try {
    return { view: await bookingOf(record, route) };
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage: "welcome" }, level: "warning" });
    return { failed: true };
  }
}

// Each step is applied on its own, so a failed one doesn't undo the record of
// the ones that worked. A failure is reported at warning, tagged with the
// caller's route: the email has gone either way. `note` is what the status
// move says in the activity log, `before` the booking as it was read before
// the send, and `date` the check on the project's date; without either, it's
// read here.
export async function applySendEffects(
  record: ClientRecordFull,
  template: EmailTemplate,
  { note, route, before, date: checked }: { note: string; route: string; before?: BookingBeforeSend; date?: DateCheck },
): Promise<{ moved: SendMoved; notMoved: SendNotMoved[]; noHold?: true }> {
  const today = studioToday();
  const moved: SendMoved = {};
  const notMoved: SendNotMoved[] = [];
  const report = (err: unknown, stage: string) =>
    Sentry.captureException(err, { tags: { route, stage }, level: "warning" });
  const step = async (name: SendNotMoved, run: () => Promise<void>) => {
    try {
      await run();
    } catch (err) {
      notMoved.push(name);
      report(err, "advance");
    }
  };

  // A follow-up after the event (the anniversary) on a booking's session is
  // the booking's, so the booking is read for it. A failed read sets none,
  // and says so, rather than one from this session's own date. The
  // anniversary email reads it for the session that holds its follow-up, the
  // two welcomes for the sessions they move, and an email that waits for an
  // answer for whether the booking's contract books this one already, when a
  // failed read sets its follow-up all the same.
  const settlesAnniversary = !!template.settlesAnniversary;
  const afterEvent = !!template.followUp && "monthsAfterEvent" in template.followUp;
  const welcomes = !!template.confirmsBooking || !!template.confirmsCovered;
  const waitsForReply = template.followUp?.waitsFor === "reply";
  let others: { id: string; name: string; followUpAt?: string; followUpNote?: string }[] = [];
  let confirms: { bookingId: string; ids: string[]; names: Map<string, string> } | undefined;
  let thisName = "";
  let booking: SendEffectsBooking | undefined;
  let bookingFailed = !!before && "failed" in before;
  if ((afterEvent || settlesAnniversary || welcomes || waitsForReply) && record.bundleId && !bookingFailed) {
    try {
      const view = before && "view" in before ? before.view : await bookingOf(record, route);
      // Still a session of it: one taken out since the page read it plans as
      // a one-off, and clears nothing.
      if (view?.sessions.some((s) => s.id === record.id)) {
        const members = sameBooking(record, view.sessions);
        // A session whose pair was changed by hand is never touched from
        // here, and its leaving out is reported.
        if (members.length < view.sessions.length) {
          Sentry.captureMessage("A booking session's people differ from the sending session's", {
            tags: { route, stage: "pair" },
            level: "warning",
          });
        }
        const names = sessionNames(view.sessions);
        const nameOf = (s: ClientRecordFull) => names.get(s.id) ?? sessionName(s);
        booking = sendEffectsBooking(record, view);
        thisName = nameOf(members.find((s) => s.id === record.id) ?? record);
        if (afterEvent || settlesAnniversary) {
          others = members
            .filter((s) => s.id !== record.id && holdsAnniversary(s))
            .map((s) => ({ id: s.id, name: nameOf(s), followUpAt: s.followUpAt, followUpNote: s.followUpNote }));
        }
        if (template.confirmsBooking) {
          confirms = { bookingId: view.booking.id, ids: welcomeMoves(record, view), names };
        }
      }
    } catch (err) {
      bookingFailed = true;
      report(err, welcomes ? "welcome" : waitsForReply ? "follow-up" : "anniversary");
    }
  }

  // A delivery's email counts the ones that went before it as out too, read
  // only where they can change what's missing and the status can still move.
  // Without them, how far it moves isn't known, so the status is left alone.
  const delivery = deliveryOf(template.id);
  const readsSent =
    !!delivery &&
    sessionLive(record.status) &&
    statusRank(record.status) < statusRank("delivered") &&
    missing(record, [delivery]).length > 0;
  let emailed: DeliveryKind[] | "unread" | undefined;
  if (readsSent) {
    emailed = "unread";
    await step("status", async () => {
      const went = (await listSentEmails([record.id])).get(record.id) ?? [];
      emailed = emailedDeliveries(sentTemplates(went, record.statusHistory));
    });
  }

  let plan;
  try {
    const [prices, date] = await Promise.all([
      getPrices(),
      checked ?? (template.holdsDate ? readDateCheck(record, route) : undefined),
    ]);
    const plannedWith = (holdDays: number | undefined) => planSendEffects(template, record, {
      today,
      holdDays,
      booking,
      emailed,
      date,
      asksQuestionnaire: questionnaireOutstanding(record, {
        today,
        hasQuestionnaire: hasQuestionnaire(record.serviceType ?? ""),
      }),
    });
    plan = plannedWith(prices.services.find((s) => s.slug === record.serviceType)?.holdDays);
    // How long a hold lasts is only in Studio. Without it, one the email may
    // have promised isn't started, which has to be said.
    if (record.serviceType && prices.unread === "serviceCategory" && plannedWith(1).hold) notMoved.push("hold");
  } catch (err) {
    report(err, "advance");
    return { moved, notMoved: ["status", "hold", "followUp"] };
  }

  const { advanceTo, closeAs, hold, clearFollowUp } = plan;
  const followUp = bookingFailed && afterEvent ? undefined : plan.followUp;
  if (bookingFailed && afterEvent) notMoved.push("followUp");
  // Whether the booking covers this session isn't known, so a session at
  // Booked is left there, and the line says so.
  if (bookingFailed && template.confirmsCovered && record.status === "booked") notMoved.push("status");
  if (closeAs) {
    await step("status", async () => {
      if (await closeProject(record.id, closeAs, note)) moved.status = closeAs;
    });
  }
  if (advanceTo) {
    await step("status", async () => {
      if (await advanceStatus(record.id, advanceTo, note)) moved.status = advanceTo;
    });
  }
  if (hold) {
    await step("hold", async () => {
      await setHold(record.id, hold);
      moved.holdUntil = hold;
    });
  }
  if (followUp) {
    await step("followUp", async () => {
      await setFollowUp(record.id, followUp.at, followUp.note);
      moved.followUpAt = followUp.at;
      moved.followUpNote = followUp.note;
    });
  }
  if (clearFollowUp) {
    await step("followUp", async () => {
      if (await setFollowUp(record.id, null, undefined, record.followUpAt, record.followUpNote ?? "")) {
        moved.followUpCleared = true;
      }
    });
  }
  // The booking's anniversary is set on this session now, or its email has
  // gone, so another session's goes.
  if (bookingFailed && settlesAnniversary && !clearFollowUp) notMoved.push("the booking's other sessions");
  if (moved.followUpAt || settlesAnniversary) {
    const cleared: string[] = [];
    for (const other of others) {
      try {
        if (!(await setFollowUp(other.id, null, undefined, other.followUpAt ?? null, other.followUpNote ?? ""))) continue;
        cleared.push(other.name);
      } catch (err) {
        notMoved.push(`the anniversary email on ${other.name}`);
        report(err, "anniversary");
        continue;
      }
      try {
        await addNote(other.id, (settlesAnniversary ? anniversarySentNote : anniversaryClearedNote)(thisName));
      } catch (err) {
        report(err, "anniversary");
      }
    }
    if (cleared.length) moved.anniversaryCleared = cleared;
  }
  // The booking's other sessions, once this one has moved.
  if (bookingFailed && template.confirmsBooking) notMoved.push("the booking's other sessions");
  if (confirms?.ids.length) {
    const { bookingId, ids, names } = confirms;
    try {
      const done = await confirmBookingSessions(bookingId, ids, {
        note: BOOKING_NOTE.welcomedOn(thisName),
        settles: earlierFollowUps("contract-signed"),
      });
      if (done.outcome !== "confirmed") throw new Error(`The booking's other sessions weren't updated: ${done.outcome}`);
      const alsoMoved = ids.filter((id) => done.moved.includes(id)).flatMap((id) => names.get(id) ?? []);
      if (alsoMoved.length) moved.alsoMoved = alsoMoved;
    } catch (err) {
      notMoved.push("the booking's other sessions");
      report(err, "welcome");
    }
  }
  // A follow-up on the quote sent on or after its hold's last day settles
  // the Today row about that hold, as it settles the project page's step.
  if (template.id === "proposal-follow-up" && record.holdUntil && record.holdUntil <= today) {
    try {
      await dismissToday(record.id, holdKey(record.holdUntil), "handled");
    } catch (err) {
      report(err, "hold-row");
    }
  }
  return { moved, notMoved, ...(plan.noHold ? { noHold: true } : {}) };
}
