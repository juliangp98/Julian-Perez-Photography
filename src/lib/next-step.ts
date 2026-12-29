// The one next step on a project, for the owner: worked out from where the
// project stands with rules, not AI, and shown at the top of the project page
// with one button. A step that waits on the client says so, and its button is
// the thing to do meanwhile (or none). The couple's writing counts whoever of
// them wrote (the client or the partner), and the steps name the client by
// their first name, as the Today list does; only a held email's detail names
// whoever of them sent it. Pure, so the page and the specs share it.

import {
  CLIENT_STATUS_TERMINAL,
  reachedStatus,
  statusRank,
  type ClientStatus,
  type StageProject,
} from "./client-status";
import { nextPayment, paymentOrder } from "./booking-money";
import type { BookingContactOn, BookingPaper, BookingPayment, BookingStepContext, BookingTodayOn } from "./bookings";
import { dateGone, type DateCheck } from "./date-check";
import {
  addNext,
  BOTH_READY,
  comesNext,
  DELIVERIES,
  deliverablesWord,
  deliveriesOn,
  deliveryDue,
  deliveryNames,
  emailedDeliveries,
  hasTimeline,
  missing,
  owes,
  READY,
  type DeliveryKind,
} from "./deliveries";
import { EMAIL_TEMPLATES } from "./email/email-pipeline";
import {
  dayAgo,
  daysBetween,
  eventDay,
  formatHumanDate,
  settledEventDate,
  shiftDay,
  studioDayOf,
  weekdayOf,
} from "./field-format";
import { ANNIVERSARY_NOTE, liveFollowUp } from "./follow-up";
import { formatDollars } from "./money";
import { openInvoice } from "./project-links";
import { firstName } from "./project-name";
import { bookingPosition, hiddenByMark, holdKey, lostAt, replyKey } from "./project-state";
import { shootPassed } from "./shoot-passed";
import {
  answeredByHand,
  bookingMoneyHref,
  heldKey,
  heldWaiting,
  inquiryWaiting,
  reminderHref,
} from "./today";
import { draftReplyHref } from "./triage";
import { fileHref } from "./uploads";

export type NextStep = {
  // What to do, or what it's waiting on.
  title: string;
  // Why, or what comes after, in a sentence.
  detail?: string;
  action?: { label: string; href: string };
  // The template the action sends, when it goes once: the owner can record
  // that it already went another way (from Gmail, say), which moves the
  // project on as sending it would.
  once?: string;
  // For a step the Today list shows too (a client's message waiting on an
  // answer, a date hold that ran out), the row it shares (src/lib/today.ts):
  // marking it handled settles both.
  handled?: string;
  // The project the shared row is marked on, when it isn't this one: on a
  // booking's session, the session that holds the answer.
  handledOn?: string;
};

// Templates a step may offer again and again, so "already sent" doesn't
// settle them.
const REPEATS = new Set(["payment-reminder", "proposal-follow-up", "questionnaire-reminder"]);

// The parts of a project the rules read.
export type NextStepProject = {
  id: string;
  status?: string;
  // What it hands over at the end is worked out from these two (owes in
  // src/lib/deliveries.ts).
  serviceType?: string;
  package?: string;
  clientName?: string;
  email?: string;
  eventDate?: string;
  holdUntil?: string;
  // The follow-up as stored; the rules read it as it stands today
  // (liveFollowUp in src/lib/follow-up.ts).
  followUpAt?: string;
  followUpNote?: string;
  questionnaireSnapshot?: string;
  documents?: { id?: string; type?: string; uploadedBy?: string; dueAt?: string; paidAt?: string }[];
  calls?: { discovery?: { heldAt?: string; notes?: string; answers?: Record<string, string> } };
  // When each side last wrote (the conversation only, as the board counts it:
  // the couple's own writing, the client's or the partner's, and Julian's to
  // them).
  lastInAt?: string;
  lastOutAt?: string;
  // When the newest email from the client's or the partner's address that
  // couldn't be verified came, held for the owner to check (heldFromClient).
  lastHeldAt?: string;
  // Who of the couple sent that email, by first name, when it wasn't the
  // client (the partner's). The step's detail names them; its title and key
  // stay the client's, as Today's row.
  heldFrom?: string;
  // It was held because its sender is a surprise's partner, left out until
  // the day has passed (LEFT_OUT_DETAIL), not because it couldn't be verified.
  heldLeftOut?: boolean;
  // The Today rows marked handled or snoozed (src/lib/today.ts): a client's
  // message marked handled there needs no answer here either.
  todayDismissed?: Record<string, string>;
  // Its moves, for when a lost lead was closed.
  statusHistory?: { status?: string; changedAt?: string; kind?: string }[];
  // On a booking's session, the booking's last contact as this session reads
  // it (bookingContact in src/lib/bookings.ts), as Today's rows read it, and
  // whether the booking's contract stands in for its own (bookingTodayOn
  // there). Absent on a one-off.
  booking?: BookingContactOn & Partial<BookingTodayOn>;
};

export type NextStepContext = {
  // The studio's calendar day.
  today: string;
  // The templates already sent on this project, each with the studio day it
  // last went out ("" when only the activity log tells of it).
  sent: ReadonlyMap<string, string>;
  // Whether the service has a planning questionnaire.
  questionnaire: boolean;
  // Days from the shoot to the delivery, when the service says.
  turnaroundDays?: number;
  // On a session of a booking, what the booking says about it
  // (bookingStepContext in src/lib/bookings.ts): the welcome sent on another
  // session, the one review session the review and referral asks go out on,
  // and the booking's own contract, retainer and payments. `sent` then holds
  // those two asks as the booking's (bookingAsks).
  // Absent on a one-off, whose steps read only its own sends.
  booking?: BookingStepContext;
  // Who else is on its date (readDateCheck in src/lib/date-check-store.ts).
  // Without it, or with a check that failed, no step says the date is gone.
  date?: DateCheck;
  // The email that gets this session ready in the weeks before it, when one
  // fits (prepEmailFor in src/lib/what-to-wear.ts).
  prep?: "session-prep" | "surprise-plan";
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

// When a named thing is due, in a sentence: "The retainer was due June 1,
// 2027." Nothing without a calendar day.
const dueSentence = (what: string, dueAt: string | undefined, today: string) =>
  dueAt && DAY.test(dueAt)
    ? dueAt < today
      ? `${what} was due ${formatHumanDate(dueAt)}.`
      : `${what} is due ${dueAt === today ? "today" : formatHumanDate(dueAt)}.`
    : undefined;

// How far ahead of the shoot planning starts: the booking welcome tells the
// client the questionnaire comes closer to the date.
const PLANNING_WINDOW_DAYS = 60;

// How many days before the shoot the prep email is offered, both ends
// included: near enough to plan an outfit for, and done before the week-of
// email's turn.
const PREP_DAYS = { from: 21, to: 8 };

// What a booking's step calls the session the review waits on, should the
// booking's context name none (it names one for every live session).
const LAST_SESSION = "the last session";

// Each template's subject as a pattern, its {{tokens}} standing for any
// text, and the subject it had before, when it was renamed.
const SUBJECT_PATTERNS = EMAIL_TEMPLATES.flatMap((t) =>
  [t.subject, t.formerly?.subject].flatMap((subject) =>
    subject
      ? [
          {
            id: t.id,
            pattern: new RegExp(
              `^${subject
                .split(/\{\{\w+\}\}/)
                .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
                .join(".+?")}$`,
              "i",
            ),
          },
        ]
      : [],
  ),
);

// The template an activity-log note names, by its name now or before.
const templateNoted = (note: string | undefined, says: (templateName: string) => string) =>
  EMAIL_TEMPLATES.find((t) => [t.name, t.formerly?.name].some((name) => !!name && note === says(name)));

// An outgoing email as the rules read it: whether it went out, and the
// template it started from or its subject (sentEmail in messages.ts).
export type SentEmail = { direction: string; template?: string; subject?: string; sentAt?: string; wentOut: boolean };

// The templates already sent on a project, from its outgoing emails, with
// the studio day each last went out. An email records the template it started
// from, and counts once it went out (a bounced or failed one doesn't). An
// email sent before that was recorded counts when its subject still reads as
// a template's, or when the activity log notes the send ("<template name>
// sent", written when it moved the project) and no recorded email carries
// that template, so a step done before then isn't offered again. One the
// owner noted as sent another way ("<template name> noted as sent") always
// counts. A send the log tells of is dated by its entry (an entry with no
// time leaves it undated, ""), and the latest day wins either way, so an ask
// noted as sent after a booking was made counts from then.
export function sentTemplates(
  messages: SentEmail[],
  history: { note?: string; changedAt?: string }[] = [],
): Map<string, string> {
  const sent = new Map<string, string>();
  const recorded = new Set<string>();
  const mark = (id: string, at?: string) => {
    const day = at ? studioDayOf(at) : "";
    if (!sent.has(id) || day > (sent.get(id) ?? "")) sent.set(id, day);
  };
  for (const m of messages) {
    if (m.direction !== "out") continue;
    if (m.template) {
      recorded.add(m.template);
      if (m.wentOut) mark(m.template, m.sentAt);
      continue;
    }
    if (!m.wentOut) continue;
    const subject = m.subject?.trim() ?? "";
    for (const t of SUBJECT_PATTERNS) if (subject && t.pattern.test(subject)) mark(t.id, m.sentAt);
  }
  for (const h of history) {
    const noted = templateNoted(h.note, notedAsSent);
    const moved = templateNoted(h.note, (name) => `${name} sent`);
    const t = noted ?? (moved && !recorded.has(moved.id) ? moved : undefined);
    if (t) mark(t.id, h.changedAt);
  }
  return sent;
}

// What the activity log says when the owner notes a template as sent another
// way (Already sent on the next step).
export const notedAsSent = (templateName: string) => `${templateName} noted as sent`;

// The template a step's action sends once, if it sends one (a reminder can go
// again and again).
function onceTemplate(step: NextStep): string | undefined {
  const template = step.action?.href.match(/[?&]compose=([a-z-]+)/)?.[1];
  return template && !REPEATS.has(template) ? template : undefined;
}

export function ownerNextStep(p: NextStepProject, ctx: NextStepContext): NextStep {
  const step = stepFor(p, ctx);
  if (step.once || step.handled) return step;
  const template = onceTemplate(step);
  return template ? { ...step, once: template } : step;
}

function stepFor(p: NextStepProject, ctx: NextStepContext): NextStep {
  const page = `/admin/projects/${p.id}`;
  const compose = (template: string) => `${page}?compose=${template}#compose`;
  const tab = (name: string) => `${page}?tab=${name}`;
  const first = firstName(p.clientName) ?? "the client";
  const First = first.charAt(0).toUpperCase() + first.slice(1);
  const { today, sent } = ctx;
  // The booking this project is a session of, when it is one; its own
  // contract and retainer, when this session reads those (bookingPaper) and
  // not its own; and its payments.
  const ofBooking = ctx.booking;
  const paper = ofBooking?.paper;
  const payments = ofBooking?.money?.payments ?? [];
  const openBooking = { label: "Open the booking", href: bookingMoneyHref(page) };
  // A payment reminder. On a booking with payments of its own it names the
  // one the step is about, since the email could name another.
  const remind = (id?: string) => ({
    label: "Send a reminder",
    href: reminderHref(page, payments.length ? id : undefined),
  });
  const status = p.status as ClientStatus | undefined;

  // A kind Julian adds, his own entry (a client can't stand in for it).
  const docs = p.documents ?? [];
  const has = (type: string) => docs.some((d) => d.type === type && d.uploadedBy !== "client");
  const invoices = docs.filter((d) => d.type === "invoice" && d.uploadedBy !== "client");
  const unpaid = invoices.filter((d) => !d.paidAt);
  // The invoice the client pays next (the one a reminder names), and how it
  // stands.
  const nextDue = openInvoice(p, today);
  const late = (dueAt?: string) => !!dueAt && DAY.test(dueAt) && dueAt < today;
  const itsDue = (dueAt?: string) =>
    dueAt && DAY.test(dueAt)
      ? late(dueAt)
        ? `It was due ${formatHumanDate(dueAt)}.`
        : `It's due ${dueAt === today ? "today" : formatHumanDate(dueAt)}.`
      : undefined;
  const dueLine = itsDue(nextDue?.dueAt);
  const overdue = late(nextDue?.dueAt);

  // The client (or the partner) wrote last and hasn't had an answer, unless
  // that message was marked handled (or snoozed) on the Today list. On a
  // booking's session that's the booking's last contact, as Today's reply
  // row reads it, hidden by a mark on any of its sessions; the answer goes
  // from the session that holds it, so on another session the step names
  // that session, opens its Compose and is marked handled there.
  const inAt = p.booking ? p.booking.lastInAt : p.lastInAt;
  const outAt = p.booking ? p.booking.lastOutAt : p.lastOutAt;
  const unanswered =
    !!inAt &&
    (!outAt || inAt > outAt) &&
    !p.booking?.replyHidden &&
    !hiddenByMark(p.todayDismissed?.[replyKey(inAt)], today);
  const elsewhere = p.booking && !p.booking.holder ? p.booking : undefined;
  const answer = (): NextStep => ({
    title: `Answer ${first}`,
    detail: [
      `${First} wrote ${dayAgo(studioDayOf(inAt ?? ""), today)}.`,
      elsewhere?.holderName ? `Session: ${elsewhere.holderName}.` : "",
    ]
      .filter(Boolean)
      .join(" "),
    action: {
      label: "Write a reply",
      href: `${elsewhere ? `/admin/projects/${elsewhere.holderId}` : page}?tab=messages#compose`,
    },
    handled: replyKey(inAt ?? ""),
    ...(elsewhere ? { handledOn: elsewhere.holderId } : {}),
  });
  // An email from the client's or the partner's address that couldn't be
  // verified, newer than anything since (heldWaiting in today.ts, as the
  // Today list's held-reply row, which it shares): the owner checks it's
  // theirs before answering.
  const held = (closedAt?: string) =>
    heldWaiting(p, closedAt) && !hiddenByMark(p.todayDismissed?.[heldKey(p.lastHeldAt ?? "")], today);
  const check = (): NextStep => ({
    title: `Check ${first}'s held reply`,
    detail: `It came from ${p.heldFrom ?? first}'s address ${dayAgo(studioDayOf(p.lastHeldAt ?? ""), today)}, ${
      p.heldLeftOut
        ? "and they're left out until the day has passed. Only you can see it."
        : "but it couldn't be verified. Check on the thread that it's theirs."
    }`,
    action: { label: "Open the thread", href: tab("messages") },
    handled: heldKey(p.lastHeldAt ?? ""),
  });

  if (CLIENT_STATUS_TERMINAL.includes(status as ClientStatus)) {
    if (status === "lost") {
      // A lost lead writing back after the close is the point of the check-in.
      const closedAt = lostAt(p.statusHistory);
      if (held(closedAt)) return check();
      if (unanswered && (!closedAt || Date.parse(inAt ?? "") > Date.parse(closedAt))) return answer();
      if (sent.has("re-engagement")) {
        return { title: "Closed as lost", detail: "A check-in went out. If they write back, it shows here." };
      }
      const day = eventDay(p.eventDate);
      return {
        title: "Closed as lost",
        // Nothing of the date once their day has passed.
        detail:
          day && day < today
            ? undefined
            : dateGone(ctx.date)
              ? "Another booking has this date now."
              : "If the date is still open, a check-in can bring them back.",
        action: { label: "Write a check-in", href: compose("re-engagement") },
      };
    }
    return { title: "Closed", detail: "Nothing left to do. Change the status to reopen it." };
  }

  if (!p.email?.trim()) {
    return {
      title: "Add the client's email",
      detail: "Emails and the portal both need it.",
      action: { label: "Open details", href: tab("details") },
    };
  }

  // A lead answered outside the site (answeredByHand in today.ts).
  const byHand = answeredByHand(p.todayDismissed);

  // A held email from the client, then an unanswered client, come before
  // the stage's step. A new inquiry nothing has gone to yet, and none was
  // marked handled on Today, gets the inquiry reply, unless the answer goes
  // from another session of its booking.
  if (held()) return check();
  if (unanswered) {
    const lead = !elsewhere && inquiryWaiting(p);
    return lead ? { ...answer(), action: { label: "Draft a reply", href: draftReplyHref(page) } } : answer();
  }

  const call = p.calls?.discovery;
  // Held means the summary was saved after a call; a project moved to In
  // conversation by hand had no call.
  const callHeld = !!call?.heldAt;
  const shoot = eventDay(p.eventDate);

  // The email that carries a gallery, a full film or a first look, by the kind
  // of its link.
  const send = (title: string, template: string, detail?: string): NextStep => ({
    title,
    ...(detail ? { detail } : {}),
    action: { label: "Write the email", href: compose(template) },
  });
  const sendDelivery = (kind: DeliveryKind): NextStep =>
    kind === "film" ? send("Send the full film", "film-delivery") : send("Send the gallery", "gallery-delivery");
  // The deliveries whose email went, and those on the project whose email
  // hasn't, in the order they were added.
  const emailed = emailedDeliveries(sent);
  const on = deliveriesOn(p);
  const unsent = on.filter((kind) => !emailed.includes(kind));

  // After the shoot: the thank-you, which moves it to Editing.
  const thankYou = (): NextStep => ({
    title: "Send the thank-you",
    detail: `The shoot was ${formatHumanDate(shoot)}.`,
    action: { label: "Write the thank-you", href: compose("post-shoot-thank-you") },
  });

  // The email that gets them ready, while its days are here and it hasn't gone.
  const prep = (): NextStep | undefined => {
    const days = shoot ? daysBetween(today, shoot) : undefined;
    if (!ctx.prep || sent.has(ctx.prep) || days === undefined || days > PREP_DAYS.from || days < PREP_DAYS.to) {
      return undefined;
    }
    return {
      title: ctx.prep === "surprise-plan" ? "Send the proposal plan" : "Send the session prep",
      detail: `The shoot is in ${days} days.`,
      action: { label: "Write the email", href: compose(ctx.prep) },
    };
  };

  // What's left once the plans are set: the date if there's none, the prep email
  // in its days, the week-of email in the last seven, and the thank-you after.
  // In Planning it's the step of a session with no timeline to send.
  const untilTheShoot = (): NextStep => {
    const days = shoot ? daysBetween(today, shoot) : undefined;
    // Until the shoot (or with no day set), a booking left undone comes
    // first, as the client's page reads it (stillReserving).
    if (unreserved && (days === undefined || days >= 0)) return reserving();
    if (days === undefined) {
      return {
        title: "Set the shoot date",
        action: { label: "Open details", href: tab("details") },
      };
    }
    if (days < 0) return thankYou();
    if (days <= 7 && !sent.has("week-of")) {
      return {
        title: "Send the week-of email",
        detail: `The shoot is ${days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`}.`,
        action: { label: "Write the email", href: compose("week-of") },
      };
    }
    return (
      prep() ?? {
        title: days === 0 ? "Shoot today" : `Shoot ${days === 1 ? "tomorrow" : `in ${days} days`}`,
        detail: `${formatHumanDate(shoot)}. Nothing to send yet.`,
      }
    );
  };

  // Notes typed on the Call tab and the summary not saved yet.
  const typed = !!call?.notes?.trim() || Object.values(call?.answers ?? {}).some((a) => a.trim());
  const saveSummary: NextStep = {
    title: "Save the call summary",
    detail: "Your call notes are in. Summarize them, then add the contract and invoice or send the recap.",
    action: { label: "Open the call", href: tab("call") },
  };

  // The email that carries the contract and the retainer's invoice, and the
  // booking welcome once the retainer is paid.
  const sendBoth: NextStep = {
    title: "Send the contract and retainer",
    action: { label: "Write the email", href: compose("contract-deposit") },
  };
  const sendWelcome: NextStep = {
    title: "Send the booking welcome",
    detail: "The retainer is paid.",
    action: { label: "Write the welcome", href: compose("booking-welcome") },
  };
  // The short email to a session added once its booking was confirmed.
  const welcomeToSession: NextStep = {
    title: "Welcome them to this session",
    action: { label: "Write the email", href: compose("next-session") },
  };

  // Reserving the date from the booking's own contract and retainer, which
  // the sessions reading them share: whatever is missing is added on the
  // booking, and an email sent from any of them counts here.
  const sharedReserving = (shared: BookingPaper): NextStep => {
    const { retainer } = shared;
    if (!shared.contract) {
      return {
        title: "Add the contract",
        detail: retainer?.paidAt ? "The retainer is paid." : "The retainer is on the booking. One email sends them both.",
        action: openBooking,
      };
    }
    // Set to Booked once the rest of the booking was confirmed.
    if (shared.covered && status === "booked") return welcomeToSession;
    if (!retainer) {
      return {
        title: "Add the retainer",
        detail: "The contract is on the booking. One email sends them both.",
        action: openBooking,
      };
    }
    if (retainer.paidAt) return sendWelcome;
    if (!shared.emailed) {
      return retainer.url
        ? sendBoth
        : { title: "Add the retainer's link", detail: "The email with the contract needs it.", action: openBooking };
    }
    if (late(retainer.dueAt)) {
      return { title: "The retainer is overdue", detail: itsDue(retainer.dueAt), action: remind(retainer.id) };
    }
    return {
      title: "Waiting on the signed contract and retainer",
      detail: [itsDue(retainer.dueAt), "Mark it paid on the booking when it comes in."].filter(Boolean).join(" "),
      action: openBooking,
    };
  };

  // Reserving the date: the Square paperwork, the email that carries it, the
  // retainer, then the booking welcome once it's paid (a balance invoice
  // left open belongs to delivery). On a booking's session, the booking's
  // own when it reads that; and while no session has any, it's asked for on
  // the booking.
  const reserving = (): NextStep => {
    if (paper) return sharedReserving(paper);
    if (ofBooking?.nothingAdded) {
      return {
        title: "Add the contract and retainer",
        detail: `They cover all of ${ofBooking.label}, and one email sends them both.`,
        action: openBooking,
      };
    }
    if (!has("contract") || !invoices.length) {
      return {
        title: "Add the Square contract and invoice",
        detail: "The client signs and pays the retainer from these.",
        action: { label: "Add a link", href: tab("links") },
      };
    }
    if (invoices.some((d) => d.paidAt)) return sendWelcome;
    // Set to Booked by hand: the email with the signing and payment links
    // hasn't gone yet.
    if (!sent.has("contract-deposit")) return sendBoth;
    if (overdue) {
      return { title: "The retainer is overdue", detail: dueLine, action: remind(nextDue?.id) };
    }
    return {
      title: "Waiting on the signed contract and retainer",
      detail: [dueLine, "Mark the invoice paid when it comes in."].filter(Boolean).join(" "),
      action: { label: "Mark it paid", href: tab("links") },
    };
  };
  // A project moved past Booked before the booking was done (the client's
  // questionnaire moves a booked project to Planning): while its Square
  // contract and invoice are on the project and the welcome hasn't gone,
  // that comes first. Its steps offer Already sent only for the email they
  // send: once the retainer is marked paid, the welcome step offers it for
  // a welcome that went another way. The booking's own contract and retainer
  // stand in for the project's when this session reads those.
  const unreserved = bookingOpen(p, sent.has("booking-welcome"), paper);

  // A Square contract on a lead means they said yes, whatever came before (a
  // quote skipped, a booking made on the call): with the retainer paid,
  // the booking welcome (a balance invoice left open belongs to delivery);
  // with an invoice to pay, the email that sends them both; without one, the
  // invoice. The booking's own contract says yes for every lead sharing it,
  // until its email goes from one of them or a session is under way: from
  // then on the others are leads again, but one that another session's
  // package includes only needs its status set.
  const booking = (): NextStep | undefined => {
    if (paper) {
      if (!paper.contract) return undefined;
      if (!paper.running) return sharedReserving(paper);
      return ofBooking?.includedIn
        ? {
            title: "Set this session to Booked",
            detail: `It's included in ${ofBooking.includedIn}, and ${ofBooking.label}'s contract and retainer cover it.`,
          }
        : undefined;
    }
    // A booking already confirmed (the welcome went out) and set back to a
    // lead isn't asked for again, as the client's page reads it.
    if (!has("contract") || bookingConfirmed(p, sent.has("booking-welcome"))) return undefined;
    if (invoices.some((d) => d.paidAt)) return sendWelcome;
    if (unpaid.length) return sendBoth;
    return {
      title: "Add the invoice",
      detail: "The contract is added. The email sends them both.",
      action: { label: "Add a link", href: tab("links") },
    };
  };

  // Once they've talked, the contract and invoice, with the email that gives
  // a package and price first as the other way to go: the recap after a held
  // call, or the quote without one. A proposal is optional: with its link on
  // the project, the email that carries it is the step. On a booking whose
  // contract and retainer are the booking's, or that has none yet, the
  // contract goes on the booking, or is there already.
  const orSend = callHeld
    ? "Or send the recap first, with a package and price."
    : "Or send a quote first, with a package and price.";
  const bookingFirst = (): NextStep | undefined => {
    if (!ofBooking) return undefined;
    // No quote is offered once the booking's retainer is paid, or while it
    // has payments to come and no retainer: its email asks for a retainer,
    // and has none to name (moneyTokens in src/lib/email/money-tokens.ts).
    const noRetainer = paper?.retainer ? !!paper.retainer.paidAt : !!paper && payments.some((d) => !d.paidAt);
    const quote = noRetainer ? "" : orSend;
    if (paper?.contract) {
      return {
        title: "Set this session to Booked",
        detail: [`When they say yes, ${ofBooking.label}'s contract and retainer cover it.`, quote].filter(Boolean).join(" "),
      };
    }
    if (paper) {
      const add = sharedReserving(paper);
      return { ...add, detail: [add.detail, quote].filter(Boolean).join(" ") };
    }
    if (ofBooking.nothingAdded) {
      return {
        title: "Add the contract and retainer",
        detail: `They cover all of ${ofBooking.label}. ${orSend}`,
        action: openBooking,
      };
    }
    return undefined;
  };
  const quoteOrBook = (): NextStep => {
    if (!has("proposal")) {
      const onBooking = bookingFirst();
      if (onBooking) return onBooking;
      // Booked and welcomed, then set back to a lead by hand (`booking` above
      // leaves it alone): there's no paperwork to ask for, only the status.
      if (has("contract")) {
        return {
          title: "Check the status",
          detail: "The contract is on and the booking welcome went out. Set the status this project is really at.",
        };
      }
      return {
        title: "Add the contract and invoice",
        detail: orSend,
        action: { label: "Add a link", href: tab("links") },
      };
    }
    return callHeld
      ? {
          title: "Send the recap and proposal",
          action: { label: "Write the recap", href: compose("discovery-recap") },
        }
      : {
          title: "Send the proposal",
          action: { label: "Write the email", href: compose("proposal") },
        };
  };

  // While a quote waits on its answer, what a yes needs: the paperwork on the
  // project, or on a booking's session, on the booking, or only its status
  // when the booking's contract is in and under way.
  const onceTheySayYes = (): Omit<NextStep, "title"> => {
    if (paper?.contract) {
      return {
        detail: `When they say yes, set this session to Booked. ${ofBooking?.label}'s contract and retainer cover it.`,
      };
    }
    if (paper) return { detail: "When they say yes, add the contract on the booking.", action: openBooking };
    if (ofBooking?.nothingAdded) {
      return { detail: "When they say yes, add the contract and retainer on the booking.", action: openBooking };
    }
    return {
      detail: "When they say yes, add the Square contract and invoice.",
      action: { label: "Add the contract", href: tab("links") },
    };
  };

  // A payment still open on the booking, by its name there. A reminder needs
  // its link and a due day, so with either missing the booking opens instead.
  const bookingPayment = (owed: BookingPayment): NextStep => {
    const due = dueSentence(owed.label, owed.dueAt, today);
    return {
      title: late(owed.dueAt) ? "A booking payment is overdue" : "Waiting on the booking's payments",
      detail: [
        due ?? `${owed.label} isn't paid yet.`,
        owed.url ? "" : "It has no link yet.",
        due ? "" : "Give it a due day to send a reminder.",
      ]
        .filter(Boolean)
        .join(" "),
      action: owed.url && due ? remind(owed.id) : openBooking,
    };
  };

  // Past the reply: call notes waiting on their summary first (the recap comes
  // from it), else the contract and invoice, or the proposal's email.
  const afterCall = (): NextStep => (!callHeld && typed ? saveSummary : quoteOrBook());

  // A new inquiry that has had an answer (one written without the inquiry
  // reply, or one outside the site) is past replying to. A snooze on Today
  // only puts it off.
  const answered = (!status || status === "new-inquiry") && (!!p.lastOutAt || byHand);

  // The review and referral asks: on a booking, the booking's (sent on any
  // of its sessions since it was made), else this project's own.
  const askedReview = ofBooking ? ofBooking.review.asked : sent.has("review-request");
  const askedReferral = ofBooking ? ofBooking.review.referred : sent.has("referral-ask");
  const askReview = (): NextStep => ({
    title: "Ask for a review",
    action: { label: "Write the request", href: compose("review-request") },
  });
  // Nothing left but the anniversary email, promised only while its follow-up
  // is set and still ahead, and the step once that's due. On a booking it's
  // the booking's, on whichever session holds it, if one does.
  const allDone = (): NextStep => {
    const next = liveFollowUp(p, today);
    if (next?.note === ANNIVERSARY_NOTE) {
      return next.at > today
        ? { title: "All done", detail: "The anniversary email is there when the date comes around." }
        : send("Send the anniversary email", "anniversary");
    }
    const elsewhereOn = ofBooking?.review.anniversaryOn;
    return elsewhereOn
      ? { title: "All done", detail: `The anniversary email is on ${elsewhereOn}.` }
      : { title: "All done" };
  };

  switch (answered ? "responded" : status) {
    case undefined:
    case "new-inquiry":
      // The proposal link added before any reply: its email comes next, as
      // the client's page reads it as ready.
      return (
        booking() ??
        (has("proposal")
          ? afterCall()
          : {
              title: "Reply to the inquiry",
              detail: "Compose opens on the inquiry reply.",
              action: { label: "Draft a reply", href: draftReplyHref(page) },
            })
      );

    case "responded": {
      const yes = booking();
      if (yes) return yes;
      // A call already held (its summary saved) is past: what follows it comes
      // next.
      if (callHeld) return quoteOrBook();
      if (typed) return saveSummary;
      // The proposal link added without a call: its email comes next, as the
      // client's page reads it as ready.
      if (has("proposal")) return afterCall();
      // The inquiry reply carries the call link too.
      if (sent.has("discovery-invite") || sent.has("inquiry-reply")) {
        return {
          title: "Hold the discovery call",
          detail: "The invite is out. The guide for the call is ready.",
          action: { label: "Open the call guide", href: tab("call") },
        };
      }
      return {
        title: "Invite them to a discovery call",
        action: { label: "Write the invite", href: compose("discovery-invite") },
      };
    }

    case "in-conversation":
      return booking() ?? afterCall();

    case "proposal-sent": {
      const yes = booking();
      if (yes) return yes;
      // Set to Quote sent by hand, or the email bounced: it hasn't reached them.
      if (!sent.has("discovery-recap") && !sent.has("proposal")) return quoteOrBook();
      // A hold that ran out, until its Today row is settled: marked handled
      // or snoozed on Today, marked handled here, or by a quote follow-up
      // sent from Compose on or after the hold's last day (the send marks
      // the row), so the page and Today read the same mark.
      if (
        p.holdUntil &&
        DAY.test(p.holdUntil) &&
        p.holdUntil < today &&
        !hiddenByMark(p.todayDismissed?.[holdKey(p.holdUntil)], today)
      ) {
        return {
          title: "The date hold ended",
          detail: dateGone(ctx.date)
            ? `It ran until ${formatHumanDate(p.holdUntil)}, and another booking has the date now.`
            : `It ran until ${formatHumanDate(p.holdUntil)}. Follow up, or let the date go.`,
          action: { label: "Write a follow-up", href: compose("proposal-follow-up") },
          handled: holdKey(p.holdUntil),
        };
      }
      // A follow-up that's due, whatever its words, as Today shows it.
      const followUp = liveFollowUp(p, today);
      if (followUp && followUp.at <= today) {
        return {
          title: "Follow up on the quote",
          action: { label: "Write a follow-up", href: compose("proposal-follow-up") },
        };
      }
      return { title: `Waiting on ${first}'s answer`, ...onceTheySayYes() };
    }

    case "booked":
      return reserving();

    case "contract-signed": {
      // Set to Contract signed by hand: the welcome hasn't gone yet. On a
      // booking's session, the welcome is its own booking welcome or its own
      // short "next session" email, or the booking welcome sent on another
      // session on or after the day this one was made (sessions entered
      // together with the package). A session added after the booking
      // welcome went out gets the short email; with no booking welcome
      // anywhere in the booking, the booking welcome comes first.
      const welcomed = sent.has("booking-welcome") || sent.has("next-session") || !!ofBooking?.welcomedOn;
      if (!welcomed) {
        if (ofBooking?.anyWelcome) return welcomeToSession;
        return {
          title: "Send the booking welcome",
          action: { label: "Write the welcome", href: compose("booking-welcome") },
        };
      }
      // The shoot came and went with no planning email moving it on (the
      // client's page reads it as past, shootPassed).
      if (shootPassed(p, today)) return thankYou();
      if (shoot && daysBetween(today, shoot) > PLANNING_WINDOW_DAYS) {
        const start = formatHumanDate(shiftDay(shoot, { days: -PLANNING_WINDOW_DAYS }));
        return {
          title: "Booked",
          detail: `Planning starts about two months before the shoot, around ${start}. Nothing to send yet.`,
        };
      }
      return {
        title: "Start planning",
        detail:
          ctx.questionnaire && !p.questionnaireSnapshot?.trim() ? "The kickoff email sends the questionnaire." : undefined,
        action: { label: "Write the kickoff", href: compose("planning-kickoff") },
      };
    }

    case "planning": {
      if (unreserved) return reserving();
      if (shootPassed(p, today)) return thankYou();
      // The prep email comes before the timeline, and before the questionnaire
      // once they've been reminded of it, since that may never come back.
      const ready = prep();
      if (ctx.questionnaire && !p.questionnaireSnapshot?.trim()) {
        const reminded = sent.has("questionnaire-reminder");
        if (reminded && ready) return ready;
        return {
          title: "Waiting on the questionnaire",
          detail: reminded ? "A reminder went out." : undefined,
          action: { label: "Send a reminder", href: compose("questionnaire-reminder") },
        };
      }
      if (ready) return ready;
      if (has("timeline")) {
        return {
          title: "Send the timeline details",
          action: { label: "Write the email", href: compose("timeline-details") },
        };
      }
      if (hasTimeline(p.serviceType)) {
        return {
          title: "Add the timeline",
          detail: "The timeline email carries it.",
          action: { label: "Add a link", href: tab("links") },
        };
      }
      return untilTheShoot();
    }

    case "scheduled":
      return untilTheShoot();

    case "shot":
      return {
        title: "Send the thank-you",
        action: { label: "Write the thank-you", href: compose("post-shoot-thank-you") },
      };

    case "editing": {
      const left = missing(p, emailed);
      const due =
        shoot && ctx.turnaroundDays && left.length
          ? `${deliveryDue(left)} ${formatHumanDate(shiftDay(shoot, { days: ctx.turnaroundDays }))}.`
          : undefined;
      // A gallery or a full film already on: its email next.
      if (unsent.length) return sendDelivery(unsent[0]);
      // Then a first look nobody was told about, while what it looks ahead to
      // is still to come; with both, the one added first.
      const out = (kind: DeliveryKind) => on.includes(kind) || emailed.includes(kind);
      const added = (type: string) => docs.findIndex((d) => d.type === type && d.uploadedBy !== "client");
      const sneakPeek = has("highlights") && !sent.has("sneak-peek") && !out("gallery");
      const highlightFilm = has("highlight-film") && !sent.has("highlight-film") && !out("film");
      if (sneakPeek && !(highlightFilm && added("highlight-film") < added("highlights"))) {
        return send("Send the sneak peek", "sneak-peek", due);
      }
      if (highlightFilm) return send("Send the highlight film", "highlight-film", due);
      if (left.length) {
        return {
          title: addNext(left, {
            highlights: has("highlights") || sent.has("sneak-peek"),
            highlightFilm: has("highlight-film") || sent.has("highlight-film"),
          }),
          detail: [due, "Adding a link emails no one."].filter(Boolean).join(" "),
          action: { label: "Add a link", href: tab("links") },
        };
      }
      // Everything it owes is out and sent, and the status was set back, or
      // its package changed.
      return { title: "Set the status to Delivered" };
    }

    case "delivered":
      // A status set by hand wins: with either one on, the other is never
      // asked for.
      if (!on.length) {
        return {
          title: addNext(owes(p), { highlights: true, highlightFilm: true }),
          action: { label: "Add a link", href: tab("links") },
        };
      }
      if (unsent.length) return sendDelivery(unsent[0]);
      if (unpaid.length) {
        return {
          title: overdue ? "The final invoice is overdue" : "Waiting on the final invoice",
          detail: dueLine,
          action: remind(nextDue?.id),
        };
      }
      // The booking's own payments wait on its review session alone, so no
      // other session is held back by them.
      if (ofBooking?.review.session) {
        const owed = nextPayment(payments);
        if (owed) return bookingPayment(owed);
      }
      // On a booking, the review is asked once, on its review session: any
      // other session at Delivered waits for it, then is set to Complete.
      if (ofBooking && !ofBooking.review.session) {
        const { asked, name, waitingOn } = ofBooking.review;
        if (!asked) {
          return { title: `The review comes after ${waitingOn ?? name ?? LAST_SESSION}`, detail: "Set this one to Complete." };
        }
        return {
          title: "Set this one to Complete",
          detail: name ? `The review went out on ${name}.` : "The review went out.",
        };
      }
      // Asked for already, while the status hasn't moved to Complete.
      if (askedReview) {
        return { title: "Review asked for", detail: "Set the status to Complete once it's in." };
      }
      return askReview();

    case "complete": {
      // A full film added after everything else: its email first. A missing
      // one is never asked for here, since it may have gone outside the site.
      if (unsent.includes("film")) return sendDelivery("film");
      // On a booking, the review and referral asks go once, on its review
      // session, which asks for the review here when every session got to
      // Complete before it was asked; another session at Complete waits.
      if (ofBooking && !ofBooking.review.session) {
        const { asked, name, waitingOn } = ofBooking.review;
        if (!asked) {
          return {
            title: "Done for now",
            detail: `The review and referral asks come after ${waitingOn ?? name ?? LAST_SESSION}.`,
          };
        }
        if (!askedReferral) {
          return {
            title: "Done for now",
            detail: `The referral ask goes out on ${name ?? waitingOn ?? LAST_SESSION}.`,
          };
        }
        return allDone();
      }
      if (ofBooking && !askedReview) return askReview();
      if (!askedReferral) {
        return {
          title: "Ask for a referral",
          action: { label: "Write the email", href: compose("referral-ask") },
        };
      }
      return allDone();
    }

    default:
      return { title: "Open the project", action: { label: "Open details", href: tab("details") } };
  }
}

// ── The client's next step ──
//
// The one thing a client does next (or is waiting on), shown at the top of
// their portal page with one button and sometimes a second: the same stages
// as the owner's steps, said to the client. Links come from the caller, so
// this stays pure: the questionnaire (prefilled), the call bookings, the
// review page and the how-to-pay line.

type BookingDoc = { type?: string; uploadedBy?: string; paidAt?: string };

// Julian's own entry of a kind is on the project (a client's upload never
// stands in for it).
const julians = (docs: BookingDoc[] = [], type: string) =>
  docs.some((d) => d.type === type && d.uploadedBy !== "client");

// Julian's Square contract on a lead means they said yes, whatever came
// before (a quote skipped, a booking made on the call). Both next steps
// read it so.
const LEAD_STATUSES: readonly (string | undefined)[] = [
  undefined,
  "new-inquiry",
  "responded",
  "in-conversation",
  "proposal-sent",
];

type BookingProject = {
  status?: string;
  documents?: BookingDoc[];
  statusHistory?: { status?: string; kind?: string; from?: string }[];
};

// The booking is confirmed once the welcome went out, or while it last stood
// at Contract signed (set by hand, that says so). A booking's coverage reads
// it on each of its sessions (bookingCovered in src/lib/bookings.ts). A
// session that shares its booking's own paper (`paper`, bookingPaper there)
// reads that instead: the welcome sent from any session sharing it counts.
export const bookingConfirmed = (p: BookingProject, welcomed: boolean, paper?: ClientPaper) =>
  paper ? paper.confirmed : welcomed || bookingPosition(p) === "contract-signed";

// The booking isn't finished: Julian's Square contract and its invoice are on
// the project and the booking isn't confirmed, whatever the status says (the
// client's questionnaire moves a booked project to Planning). While it last
// stood at Booked, either piece alone counts, so the other is still asked
// for; a lone invoice on a project never booked is something else. With the
// booking's own paper, its contract and its retainer are the two.
function bookingOpen(p: BookingProject, welcomed: boolean, paper?: ClientPaper): boolean {
  const docs = p.documents ?? [];
  if (bookingConfirmed(p, welcomed, paper)) return false;
  const contract = paper ? paper.contract : julians(docs, "contract");
  const invoice = paper ? !!paper.retainer : julians(docs, "invoice");
  const heldBooked = bookingPosition(p) === "booked";
  return (contract && invoice) || (heldBooked && (contract || invoice));
}

// Past Booked, a date can wait on its contract and retainer until the shoot:
// in Planning, or in Scheduled up to its day.
function beforeShoot(p: { status?: string; eventDate?: string }, today: string): boolean {
  if (p.status === "planning") return true;
  if (p.status !== "scheduled") return false;
  const shoot = eventDay(p.eventDate);
  return !shoot || daysBetween(today, shoot) >= 0;
}

// For the client, a project whose date is being reserved though its status
// says otherwise: a lead with Julian's contract on it, or a project moved
// past Booked while its booking is open and none of its invoices is paid
// (in Planning, or in Scheduled up to the shoot, the projects the owner's
// step sends back to the booking). Their page asks them to sign and pay, and
// its status and tracker read Reserving your date. On a session that shares
// its booking's own paper, a lead still goes by a contract of its own, and
// past Booked the paper's contract and retainer decide.
export function stillReserving(
  p: BookingProject & { eventDate?: string },
  welcomed: boolean,
  today: string,
  paper?: BookingPaper,
): boolean {
  if (LEAD_STATUSES.includes(p.status)) return julians(p.documents, "contract") && !bookingConfirmed(p, welcomed, paper);
  if (!bookingOpen(p, welcomed, paper)) return false;
  const paid = paper
    ? !!paper.retainer?.paidAt
    : p.documents?.some((d) => d.type === "invoice" && d.uploadedBy !== "client" && d.paidAt);
  return !paid && beforeShoot(p, today);
}

// Whether a project is still getting ready for its shoot: not closed, not yet
// past the shoot in how far it has come, and with no shoot day or one not yet
// past. Prompts to prepare (the questionnaire, setting up a service) stop
// once it isn't. The portal and the emails read the same rule.
export function preparingForShoot(p: StageProject & { eventDate?: string }, today: string): boolean {
  if (CLIENT_STATUS_TERMINAL.includes(p.status as ClientStatus)) return false;
  if (statusRank(reachedStatus(p)) >= statusRank("shot")) return false;
  const shoot = eventDay(p.eventDate);
  return !shoot || shoot >= today;
}

// Whether the client still has a planning questionnaire to send: their
// service has one, none is back, and the project is preparing for its shoot.
// Every client email before the shoot asks for it while this holds.
export function questionnaireOutstanding(
  p: StageProject & { eventDate?: string; questionnaireSnapshot?: string },
  opts: { today: string; hasQuestionnaire: boolean },
): boolean {
  return opts.hasQuestionnaire && !p.questionnaireSnapshot?.trim() && preparingForShoot(p, opts.today);
}

// The one next step on the client's own project page, with the thing to do
// as its button. A button to a stored file (a contract, an invoice PDF) opens
// through the file route, so the link checks who is signed in.
export type ClientStep = {
  title: string;
  detail?: string;
  action?: ClientAction;
  secondary?: ClientAction;
};

// `pays` marks a press that opens an invoice, so the page never guesses it from
// the words: "now" stands filled, and "with-contract" is the quiet one beside a
// contract still to sign.
export type ClientAction = {
  label: string;
  href: string;
  external?: boolean;
  pays?: "now" | "with-contract";
};

export type ClientStepProject = {
  // The project's id: a stored file's button opens through the file route
  // (fileHref).
  id: string;
  status?: string;
  // What it hands over at the end is worked out from these two (owes in
  // src/lib/deliveries.ts).
  serviceType?: string;
  package?: string;
  eventDate?: string;
  questionnaireSnapshot?: string;
  documents?: { type?: string; url?: string; uploadedBy?: string; dueAt?: string; paidAt?: string }[];
  planSummary?: string;
  // The quote went out by email: the recap after a call, or the one without.
  proposalSent?: boolean;
  // The deliveries whose email went out, whether or not their link is on the
  // project (emailedDeliveries in src/lib/deliveries.ts).
  deliveriesEmailed?: readonly DeliveryKind[];
  // The date is being reserved though the status says otherwise (a lead with
  // Julian's contract, or a project moved past Booked before the booking was
  // done: stillReserving, worked out with the emails sent).
  reserving?: boolean;
};

export type ClientStepContext = {
  today: string;
  // The date hold running, if any.
  holdUntil?: string;
  // The service's planning questionnaire, prefilled; unset when it has none.
  questionnaireUrl?: string;
  discoveryCallUrl?: string;
  // The call that plans the shoot (planningCallFor): the timeline call for a
  // wedding, the planning call otherwise.
  planningCall?: { kind: "timeline" | "planning"; url: string };
  reviewUrl?: string;
  // Where a client signs in to their galleries (Pic-Time).
  galleryLoginUrl?: string;
  // How to pay with the method chosen.
  paymentLine?: string;
  // On a booking's session with no review ask of its own (the review goes
  // out on the review session alone), the name of the session the booking
  // stands at now (currentSession in src/lib/bookings.ts), while one is still
  // open: a finished session looks ahead to it.
  lookingForwardTo?: string;
  // On a booking's page that shows the booking's own contract and payments at
  // its top (`#payments`), those as this session reads them (bookingPaper in
  // src/lib/bookings.ts). Absent when the session reads its own contract and
  // invoices, and wherever that panel doesn't show.
  paper?: ClientPaper;
};

// What the client's steps read of a booking's own paper. A portal read has
// no activity log, so `confirmed` is the one listStageFacts answers
// (src/lib/clients.ts).
export type ClientPaper = Pick<BookingPaper, "contract" | "retainer" | "confirmed" | "running">;

// Asking for a contract and its retainer, said to the client: whichever is in,
// what's left to do, and once both are, that the confirmation is coming.
// `contract` and the retainer's `href` are where each opens.
function reservation(r: {
  contract?: string;
  retainer?: { paid: boolean; dueAt?: string; href?: string };
  today: string;
  paymentLine?: string;
  // More than one date is reserved by them.
  dates?: boolean;
}): ClientStep {
  const { contract, retainer } = r;
  const open = (label: string, href?: string) => (href ? { label, href, external: true } : undefined);
  const pay = (pays: ClientAction["pays"]): ClientAction | undefined =>
    retainer?.href ? { label: "Pay the retainer", href: retainer.href, external: true, pays } : undefined;
  const due = dueSentence("The retainer", retainer?.dueAt, r.today);
  if (!contract) {
    // The invoice can come before the contract.
    if (retainer?.paid) return { title: "Your retainer is in", detail: "Thank you. Your contract is on its way." };
    if (retainer) {
      return {
        title: "Your contract is on its way",
        detail: [due, r.paymentLine].filter(Boolean).join(" ") || undefined,
        secondary: pay("now"),
      };
    }
    return { title: "Your contract is on its way", detail: "It comes with the invoice for the retainer." };
  }
  if (retainer?.paid) {
    return {
      title: "Your retainer is in",
      detail: "Thank you. Your booking confirmation is on its way.",
      action: open("View your contract", contract),
    };
  }
  if (!retainer) {
    return {
      title: "Sign your contract",
      detail: "The invoice for the retainer is on its way.",
      action: open("Sign the contract", contract),
    };
  }
  return {
    title: "Sign your contract and pay the retainer",
    detail: [
      due,
      r.paymentLine,
      r.dates ? "Your dates are reserved once both are in." : "Your date is reserved once both are in.",
    ]
      .filter(Boolean)
      .join(" "),
    action: open("Sign the contract", contract),
    secondary: pay("with-contract"),
  };
}

export function clientNextStep(p: ClientStepProject, ctx: ClientStepContext): ClientStep | undefined {
  const status = p.status as ClientStatus | undefined;
  if (CLIENT_STATUS_TERMINAL.includes(status as ClientStatus)) return undefined;
  const { today } = ctx;
  const docs = p.documents ?? [];
  // Julian's own entry of a kind, the newest (a client's upload never stands in).
  const own = (type: string) => docs.filter((d) => d.type === type && d.uploadedBy !== "client" && d.url).at(-1);
  // Every button's link: a stored file (a contract, an invoice PDF) opens
  // through the file route, anything else as it is.
  const link = (label: string, url?: string) =>
    url ? { label, href: fileHref(p.id, url), external: true } : undefined;
  // When an invoice is due, as the owner's step words it.
  const dueLine = (what: string, dueAt?: string) => dueSentence(what, dueAt, today);
  const invoice = openInvoice(p, today);
  const toPay = link("Pay the invoice", invoice?.url);
  const invoiceLink: ClientAction | undefined = toPay && { ...toPay, pays: "now" };
  const shoot = eventDay(p.eventDate);
  // What the project hands over: Julian's links to them, the newest of each,
  // and their buttons. The gallery sign-in is for a gallery whose link isn't on
  // the project; it holds no films.
  const deliveries = { gallery: own("gallery"), film: own("film") };
  const open = (kind: DeliveryKind) => link(READY[kind].button, deliveries[kind]?.url);
  const signIn = link("Sign in to your galleries", ctx.galleryLoginUrl);
  // Those on the project, the one added last first.
  const added = (d?: (typeof docs)[number]) => (d ? docs.indexOf(d) : -1);
  const on = DELIVERIES.filter((kind) => deliveries[kind]).sort((a, b) => added(deliveries[b]) - added(deliveries[a]));
  // Sent in an email with no link on the project to open.
  const inYourEmail = (kinds: readonly DeliveryKind[], after?: string): ClientStep => ({
    title: kinds.length > 1 ? BOTH_READY.title : READY[kinds[0]].title,
    detail: [kinds.length > 1 ? "The links are in your email." : "The link is in your email.", after]
      .filter(Boolean)
      .join(" "),
    action: kinds.includes("gallery") ? signIn : undefined,
  });

  // After the shoot, until it's delivered: the newest link leads. A first look
  // drops out once what it looks ahead to is out, by its link or its email.
  const editing = (): ClientStep => {
    const emailed = p.deliveriesEmailed ?? [];
    const out = (kind: DeliveryKind) => !!deliveries[kind] || emailed.includes(kind);
    const left = missing(p, emailed);
    const next = comesNext(left);
    const highlights = out("gallery") ? undefined : own("highlights");
    const highlightFilm = out("film") ? undefined : own("highlight-film");
    const [lead] = [highlights, highlightFilm, deliveries.gallery, deliveries.film]
      .filter((d) => d !== undefined)
      .sort((a, b) => added(b) - added(a));
    // A gallery or a full film that isn't leading has the second button.
    const other = on.find((kind) => deliveries[kind] !== lead);
    const secondary = other && open(other);
    if (lead && lead === highlights) {
      return {
        title: "Your highlights are ready",
        detail: left.length ? `A first look while I finish your ${deliveryNames(left)}.` : undefined,
        action: link("View your highlights", lead.url),
        secondary,
      };
    }
    if (lead && lead === highlightFilm) {
      return {
        title: "Your highlight film is ready",
        detail: next ?? READY.film.line,
        action: link("Watch your highlight film", lead.url),
        secondary,
      };
    }
    if (lead) {
      const kind = lead === deliveries.film ? "film" : "gallery";
      return {
        title: READY[kind].title,
        detail: [READY[kind].line, next].filter(Boolean).join(" "),
        action: open(kind),
        secondary,
      };
    }
    if (emailed.length) return inYourEmail(emailed, next);
    if (left.length > 1) {
      return { title: "I'm editing your photos and film", detail: "I'll email you the moment they're ready." };
    }
    return left[0] === "film"
      ? { title: "I'm editing your film", detail: "I'll email you the moment it's ready." }
      : { title: "I'm editing your photos", detail: "Your gallery comes next. I'll email you the moment it's ready." };
  };

  // Reserving the date, read as the owner's step reads it: the date is
  // reserved once one of Julian's invoices is paid (a balance invoice left
  // open belongs to delivery), and until then the retainer is the invoice
  // the contract email names (openInvoice). On a booking's page with the
  // booking's own contract and retainer at its top, the asking is done there
  // once, and a session's section only points to it.
  const invoices = docs.filter((d) => d.type === "invoice" && d.uploadedBy !== "client");
  const reserving = (): ClientStep => {
    if (ctx.paper) {
      const { contract, retainer, confirmed } = ctx.paper;
      return contract && (retainer ? !!retainer.paidAt : confirmed)
        ? { title: "Your retainer is in", detail: "It covers this session too. I'll confirm it by email." }
        : {
            title: "Reserving your date",
            detail: "Your contract and retainer are at the top of this page.",
            action: { label: "Go to contract and payments", href: "#payments" },
          };
    }
    return reservation({
      contract: link("", own("contract")?.url)?.href,
      retainer: invoices.length
        ? { paid: invoices.some((d) => !!d.paidAt), dueAt: invoice?.dueAt, href: link("", invoice?.url)?.href }
        : undefined,
      today,
      paymentLine: ctx.paymentLine,
    });
  };
  // After delivery, what's still owed: the invoice the button pays, when it's
  // due, and how to pay.
  const unpaid = invoices.filter((d) => !d.paidAt).length;
  const owed = invoiceLink
    ? [
        unpaid > 1 ? `There are ${unpaid} invoices still open.` : "There's one invoice still open.",
        dueLine(unpaid > 1 ? "The next one" : "It", invoice?.dueAt),
        ctx.paymentLine,
      ]
        .filter(Boolean)
        .join(" ")
    : undefined;
  // A lead with Julian's contract on it is reserving its date
  // (stillReserving).
  const lead = (step: ClientStep): ClientStep => (p.reserving ? reserving() : step);
  // A shoot already past: what comes after it, whatever the planning left.
  const shot = shootPassed(p, today);
  // They've talked, or a quote is still to come, and no proposal is on the
  // project: what happens when they're ready, after the date's hold when one
  // is running. A contract that's in already isn't promised.
  const workingOut = (held?: string): ClientStep => ({
    title: "We're working out the details",
    detail:
      [
        held,
        !own("contract") &&
          !ctx.paper?.contract &&
          "When you're ready to book, I'll send your contract and the invoice for the retainer.",
      ]
        .filter(Boolean)
        .join(" ") || undefined,
  });
  // The shoot, said by how soon it is, with the plan when there is one.
  const days = shoot ? daysBetween(today, shoot) : undefined;
  const shootStep = (): ClientStep => {
    const when =
      days === undefined
        ? undefined
        : days === 0
          ? "today"
          : days === 1
            ? "tomorrow"
            : days < 7
              ? `on ${weekdayOf(shoot)}`
              : `on ${formatHumanDate(shoot)}`;
    return {
      title: when ? `Your shoot is ${when}` : "Your shoot is on the calendar",
      detail: [p.planSummary?.trim() ? "Your plan is below." : undefined, "Write to me here with anything that changes."]
        .filter(Boolean)
        .join(" "),
      action: link("View your timeline", own("timeline")?.url),
    };
  };

  switch (status) {
    case undefined:
    case "new-inquiry":
    case "responded":
      return lead(
        // Julian's proposal link on before the email that carries it (no
        // call): it's ready.
        own("proposal")
          ? { title: "Your proposal is ready", action: link("View your proposal", own("proposal")?.url) }
          : // The booking's contract is in and nothing of it has started: the
            // top of the page asks for it, so no call is offered here.
            ctx.paper?.contract && !ctx.paper.running
            ? workingOut()
            : ctx.discoveryCallUrl
          ? {
              title: "Book a discovery call",
              detail:
                "A short call so I can hear what you're planning and answer your questions. Already booked? I'll see you then.",
              action: link("Pick a time", ctx.discoveryCallUrl),
            }
          : { title: "I'll be in touch soon", detail: "I read every inquiry and reply myself." },
      );

    case "in-conversation":
      // Julian's proposal link on before the email that carries it: it's ready.
      return lead(
        own("proposal")
          ? { title: "Your proposal is ready", action: link("View your proposal", own("proposal")?.url) }
          : workingOut(),
      );

    case "proposal-sent": {
      const held = ctx.holdUntil ? `I'm holding your date until ${formatHumanDate(ctx.holdUntil)}.` : undefined;
      return lead(
        own("proposal")
          ? { title: "Your proposal is ready", detail: held, action: link("View your proposal", own("proposal")?.url) }
          : // The quote is in the email itself, or hasn't gone yet.
            p.proposalSent
            ? { title: "Your quote is in your email", detail: held }
            : workingOut(held),
      );
    }

    case "booked":
      return reserving();

    case "contract-signed": {
      if (shot) return editing();
      // The week of the shoot: the shoot itself.
      if (days !== undefined && days < 7) return shootStep();
      // Only a service with a questionnaire gets one, and only once: answers
      // sent before the booking count. Inside the planning window it's due.
      const ahead = days === undefined || days > PLANNING_WINDOW_DAYS ? "closer to the day" : "soon";
      // The questionnaire is on their page already (the callout below).
      const later =
        ctx.questionnaireUrl && !p.questionnaireSnapshot?.trim()
          ? `Your planning questionnaire is below whenever you're ready, and I'll remind you ${ahead}.`
          : `I'll be in touch to plan ${ahead}.`;
      // The date when it's settled, or none claimed (a hedge or "TBD").
      const named = settledEventDate(p.eventDate);
      return {
        title: "You're booked",
        detail: named ? `${named} is yours. ${later}` : `You're all set. ${later}`,
      };
    }

    case "planning": {
      if (p.reserving) return reserving();
      if (shot) return editing();
      // The eve of the shoot, or the day: the shoot itself.
      if (days !== undefined && days <= 1) return shootStep();
      if (ctx.questionnaireUrl && !p.questionnaireSnapshot?.trim()) {
        return {
          title: "Fill in your planning questionnaire",
          detail: "What you already told me is filled in. It goes straight back to this project.",
          action: { label: "Open the questionnaire", href: ctx.questionnaireUrl },
        };
      }
      const timeline = own("timeline");
      if (timeline) {
        return {
          title: "Your timeline is ready",
          detail: "Have a look, and write to me here with anything to change.",
          action: link("View your timeline", timeline.url),
        };
      }
      const call = ctx.planningCall;
      if (call?.url) {
        return call.kind === "timeline"
          ? {
              title: "Book your timeline call",
              detail: "We'll walk through the day together and set the timeline. Already booked? I'll see you then.",
              action: link("Pick a time", call.url),
            }
          : {
              title: "Book your planning call",
              detail: "We'll go over your plans together before the shoot. Already booked? I'll see you then.",
              action: link("Pick a time", call.url),
            };
      }
      return ctx.questionnaireUrl
        ? { title: "Thanks for your answers", detail: "I'll send your timeline soon." }
        : { title: "Your timeline is on its way", detail: "I'll send it before the shoot." };
    }

    case "scheduled":
      // Until the shoot, a booking left undone comes first.
      if (p.reserving) return reserving();
      return shot ? editing() : shootStep();

    case "shot":
    case "editing":
      return editing();

    case "delivered": {
      // By the links alone, whatever is owed. With neither on the project
      // (sent in an email, or set by hand), what it owes is in their email.
      if (!on.length) return { ...inYourEmail(owes(p), owed), secondary: invoiceLink };
      const [newest, other] = on;
      const ready = other ? BOTH_READY : READY[newest];
      return {
        title: ready.title,
        detail: owed ?? ready.line,
        action: open(newest),
        secondary: invoiceLink ?? (other && open(other)),
      };
    }

    case "complete":
      return {
        title: ctx.reviewUrl ? "Leave a review" : "Thank you",
        // An invoice still open (the review asked for first) stays on the card.
        detail: [
          ctx.reviewUrl
            ? `If you loved your ${deliverablesWord(on.length ? on : owes(p))}, a few words help the next client find me.`
            : ctx.lookingForwardTo
              ? `I'm looking forward to ${ctx.lookingForwardTo}.`
              : "It was a joy working with you.",
          owed,
        ]
          .filter(Boolean)
          .join(" "),
        action: link("Write a review", ctx.reviewUrl),
        // The invoice to pay, else back to what they were given: the link
        // added last, else the gallery sign-in where there's a gallery.
        secondary: invoiceLink ?? (on.length ? open(on[0]) : owes(p).includes("gallery") ? signIn : undefined),
      };

    default:
      return undefined;
  }
}

// Whether a booking's contract and retainer are still asked for: a session
// sharing them has its date to reserve, where the owner's step still leads
// back to them (its booking is open, at Booked or up to the shoot), or, with
// none of those sessions under way, a lead has the contract to sign. A
// finished session with the retainer paid leaves a lead nothing to pay here.
function stillToReserve(
  paper: ClientPaper,
  sharing: readonly (BookingProject & { eventDate?: string })[],
  underway: number,
  today: string,
): boolean {
  if (sharing.some((s) => bookingOpen(s, false, paper) && (s.status === "booked" || beforeShoot(s, today)))) return true;
  const leads = sharing.filter((s) => LEAD_STATUSES.includes(s.status));
  return paper.contract && !underway && !!leads.length && (!paper.retainer?.paidAt || leads.length === sharing.length);
}

// How far ahead of its due day the client is asked for a booking's payment.
const PAYMENT_AHEAD_DAYS = 30;

// What the contract and payments at the top of a booking's page ask for next,
// if anything: the contract and retainer until the booking is confirmed or
// the sessions they cover are past reserving, then its first unpaid payment
// that can be paid now (it has a link, and is overdue, due within 30 days or
// has no due day). Given what the page read:
//   - `statuses`: the status of every session;
//   - `paper`: the booking's contract and retainer as a live session reads
//     them (bookingPaper), absent when every live one reads its own;
//   - `sharing`: the live sessions reading that paper, with the moves in
//     their logs;
//   - `contractHref`: where that contract opens;
//   - `underway`: how many sessions sharing it are from Booked up to
//     Delivered (sessionUnderway), so two or more read "Your dates".
export function clientPaymentsStep(
  booking: {
    statuses: readonly (string | undefined)[];
    paper?: ClientPaper;
    sharing: readonly (BookingProject & { eventDate?: string })[];
    contractHref?: string;
    underway: number;
    payments: readonly BookingPayment[];
  },
  { today, paymentLine }: Pick<ClientStepContext, "today" | "paymentLine">,
): ClientStep | undefined {
  const { paper } = booking;
  const isLead = (status?: string) => LEAD_STATUSES.includes(status);
  const live = booking.statuses.filter((status) => !CLIENT_STATUS_TERMINAL.includes(status as ClientStatus));
  // A closed booking asks for nothing, and neither does one still being
  // quoted: a retainer added early waits for its contract.
  if (!live.length || (!paper?.contract && live.every(isLead))) return undefined;
  if (paper && !paper.confirmed && stillToReserve(paper, booking.sharing, booking.underway, today)) {
    const { retainer } = paper;
    return reservation({
      contract: booking.contractHref,
      // A retainer that can't be paid yet is still on its way.
      retainer:
        retainer && (retainer.paidAt || retainer.url)
          ? { paid: !!retainer.paidAt, dueAt: retainer.dueAt, href: retainer.url }
          : undefined,
      today,
      paymentLine,
      dates: booking.underway >= 2,
    });
  }
  const soon = shiftDay(today, { days: PAYMENT_AHEAD_DAYS });
  // Beside a finished session too, a lead's early retainer waits for its
  // contract; the booking's other payments don't.
  const waits = !!paper && !paper.contract && !paper.confirmed && !booking.underway && live.some(isLead);
  const next = paymentOrder(booking.payments).find(
    (p) => !(waits && p.kind === "retainer") && p.url && (!DAY.test(p.dueAt ?? "") || (p.dueAt ?? "") <= soon),
  );
  if (!next?.url) return undefined;
  const amount = next.amountCents === undefined ? "" : `, ${formatDollars(next.amountCents)},`;
  const what = `${next.label}${amount}`;
  const due = dueSentence(what, next.dueAt, today);
  return {
    title: due && (next.dueAt ?? "") < today ? "A payment is overdue" : "Your next payment",
    detail: [due ?? `${what} is ready to pay.`, paymentLine].filter(Boolean).join(" "),
    action: { label: "Pay the invoice", href: next.url, external: true, pays: "now" },
  };
}

// Whether that step wants something of them (signing, or paying), or only says
// what's in and what's coming. With the retainer paid, the contract on it is there
// to read.
export function paymentsStepAsks(step: ClientStep | undefined, retainerPaid: boolean): boolean {
  return [step?.action, step?.secondary].some((press) => !!press && (!!press.pays || !retainerPaid));
}
