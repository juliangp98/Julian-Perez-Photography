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
// a note naming where it went. A session whose follow-up changed since it
// was read keeps it and is named in `notMoved`. A template for a booking's
// sessions alone (bookingOnly) is refused on a one-off before it's sent or
// noted (bookingOnlyRefused).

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
import { getAnyService } from "@/lib/content";
import type { ClientStatus } from "@/lib/client-status";
import type { EmailTemplate } from "@/lib/email/email-pipeline";
import { planSendEffects, sendEffectsBooking, type SendEffectsBooking } from "@/lib/email/send-effects";
import { studioToday } from "@/lib/field-format";
import { holdsAnniversary, sameBooking } from "@/lib/bookings";
import { bookingOf, getBooking } from "@/lib/bookings-store";
import { sessionName, sessionNames } from "@/lib/project-name";

// What the send changed on the project, for the caller to confirm, and what
// it meant to change but couldn't. `anniversaryCleared` names the booking's
// other sessions whose anniversary email it cleared.
export type SendMoved = {
  status?: ClientStatus;
  followUpAt?: string;
  followUpNote?: string;
  holdUntil?: string;
  followUpCleared?: boolean;
  anniversaryCleared?: string[];
};
export type SendNotMoved = "status" | "hold" | "followUp" | `the anniversary email on ${string}`;

// The note on a session whose anniversary email a send on another session
// of its booking cleared.
const anniversaryClearedNote = (name: string) => `Anniversary email cleared. The booking's is on ${name}.`;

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

// Each step is applied on its own, so a failed one doesn't undo the record of
// the ones that worked. A failure is reported at warning, tagged with the
// caller's route: the email has gone either way. `note` is what the status
// move says in the activity log.
export async function applySendEffects(
  record: ClientRecordFull,
  template: EmailTemplate,
  { note, route }: { note: string; route: string },
): Promise<{ moved: SendMoved; notMoved: SendNotMoved[] }> {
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
  // and says so, rather than one from this session's own date.
  const afterEvent = !!template.followUp && "monthsAfterEvent" in template.followUp;
  let others: { id: string; name: string; followUpAt?: string }[] = [];
  let thisName = "";
  let booking: SendEffectsBooking | undefined;
  let bookingFailed = false;
  if (afterEvent && record.bundleId) {
    try {
      const view = await bookingOf(record, route);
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
        others = members
          .filter((s) => s.id !== record.id && holdsAnniversary(s))
          .map((s) => ({ id: s.id, name: nameOf(s), followUpAt: s.followUpAt }));
      }
    } catch (err) {
      bookingFailed = true;
      report(err, "anniversary");
    }
  }

  let plan;
  try {
    const service = record.serviceType ? await getAnyService(record.serviceType) : undefined;
    plan = planSendEffects(template, record, { today: studioToday(), holdDays: service?.holdDays, booking });
  } catch (err) {
    report(err, "advance");
    return { moved, notMoved: ["status", "hold", "followUp"] };
  }

  const { closeAs, advanceTo, hold, clearFollowUp } = plan;
  const followUp = bookingFailed ? undefined : plan.followUp;
  if (bookingFailed) notMoved.push("followUp");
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
      await setFollowUp(record.id, null);
      moved.followUpCleared = true;
    });
  }
  // The booking's anniversary is set on this session now, so another
  // session's goes, unless its follow-up changed since it was read (the day
  // it held is the guard).
  if (moved.followUpAt && others.length) {
    const cleared: string[] = [];
    for (const other of others) {
      try {
        if (!(await setFollowUp(other.id, null, undefined, other.followUpAt ?? null))) {
          notMoved.push(`the anniversary email on ${other.name}`);
          continue;
        }
        cleared.push(other.name);
      } catch (err) {
        notMoved.push(`the anniversary email on ${other.name}`);
        report(err, "anniversary");
        continue;
      }
      try {
        await addNote(other.id, anniversaryClearedNote(thisName));
      } catch (err) {
        report(err, "anniversary");
      }
    }
    if (cleared.length) moved.anniversaryCleared = cleared;
  }
  // A follow-up on the proposal sent on or after its hold's last day settles
  // the Today row about that hold, as it settles the project page's step.
  if (template.id === "proposal-follow-up" && record.holdUntil && record.holdUntil <= studioToday()) {
    try {
      await dismissToday(record.id, `hold:${record.holdUntil}`, "handled");
    } catch (err) {
      report(err, "hold-row");
    }
  }
  return { moved, notMoved };
}
