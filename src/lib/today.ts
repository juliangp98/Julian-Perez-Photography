// The Today list on the projects board: what needs the owner now, worked out
// from the projects with rules, not AI. Each row says why it's there and
// offers one thing to do. Rows can be marked handled or snoozed; a row's key
// names the rule and what set it off, so the same rule firing for something
// new (a later message, a new hold, an invoice gone overdue) shows again.
// The couple's writing counts the same whoever of them wrote (the client or
// the partner, as the client_last_contact view reads it), and every row names
// the client by their first name. A booking's sessions are one conversation,
// so the reply row reads the booking's last contact and shows once, on the
// session that holds the answer (bookingContact in ./bookings). The payments
// due on the booking itself show once too, on the session it stands at
// (bookingTodayOn there); every other row is the session's own. Pure, so the
// board, the morning email and the specs share it.

import type { BookingContactOn, BookingTodayOn } from "./bookings";
import { CLIENT_STATUS_TERMINAL, statusMoves, statusRank, type ClientStatus } from "./client-status";
import { deliveryWas, missing } from "./deliveries";
import { dayAgo, daysBetween, eventDay, formatHumanDate, shiftDay, studioDayOf, weekdayOf } from "./field-format";
import { firstName } from "./project-name";
import { shootPassed } from "./shoot-passed";
import { SITE_URL } from "./site-settings-data";
import { draftReplyHref } from "./triage";

// The parts of a project the rules read.
export type TodayProject = {
  id: string;
  name: string;
  clientName?: string;
  status?: string;
  serviceType?: string;
  // With the service, what it hands over at the end (owes in ./deliveries).
  package?: string;
  eventDate?: string;
  followUpAt?: string;
  followUpNote?: string;
  holdUntil?: string;
  questionnaireSnapshot?: string;
  documents?: { id?: string; type?: string; label?: string; dueAt?: string; paidAt?: string; uploadedBy?: string }[];
  // When the couple (the client or the partner) last wrote, and when Julian
  // last wrote to them (isConversation in src/lib/message-visibility.ts).
  lastInAt?: string;
  lastOutAt?: string;
  // When the newest email from the client's or the partner's address that
  // couldn't be verified came, held for the owner to check it's theirs
  // (heldFromClient).
  lastHeldAt?: string;
  todayDismissed?: Record<string, string>;
  // When questionnaire answers that came without the project's link were
  // held for the owner's review (Accept or Discard on the project's page).
  questionnairePendingAt?: string;
  // When the project was created: an inquiry's arrival.
  createdAt?: string;
  // Its moves, for when a lost lead was closed.
  statusHistory?: { status?: string; changedAt?: string; kind?: string }[];
  // On a booking's session, the booking's last contact as this session reads
  // it (bookingContact in src/lib/bookings.ts, set by attachBookings): the
  // newest either side wrote across the sessions, whether this session holds
  // the answer, the holder's id and name, and whether a mark on any session
  // hides the reply. With it, what Today shows of the booking's own contract
  // and payments on this session (bookingTodayOn there). Absent on a one-off.
  booking?: BookingContactOn & Partial<BookingTodayOn>;
};

export type TodayRule =
  | "follow-up"
  | "reply"
  | "held-reply"
  | "questionnaire-review"
  | "inquiry"
  | "hold"
  | "invoice"
  | "payment"
  | "questionnaire"
  | "thank-you"
  | "editing";

export type TodayRow = {
  projectId: string;
  projectName: string;
  rule: TodayRule;
  // Unique per project: what Mark handled and Snooze are saved under.
  key: string;
  // Why it's here, in a few words.
  reason: string;
  // When it fell due, for sorting: a calendar day.
  due: string;
  // The one thing to do.
  action: { label: string; href: string };
};

// What the rules need to know about each service.
export type TodayServiceTerms = {
  // Days from the shoot to the delivery.
  turnaroundDays?: number;
  // Whether the service has a planning questionnaire.
  questionnaire: boolean;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

// An unpaid invoice or payment is on the list from a week before its due day.
const DUE_AHEAD_DAYS = 7;
export const dueSoon = (due: { dueAt?: string; paidAt?: string }, today: string): boolean =>
  !due.paidAt && !!due.dueAt && DAY.test(due.dueAt) && due.dueAt <= shiftDay(today, { days: DUE_AHEAD_DAYS });

// The thank-you is asked for until this many days after the shoot.
const THANK_YOU_DAYS = 30;

// How many days past its due day a delivery stays on the list for a project
// whose status never moved past the shoot, so one left open long ago doesn't
// fill it. One at Captured or Editing stays until it's delivered.
const UNMOVED_DELIVERY_DAYS = 60;

// How a due day reads after what's due: "due today", "overdue since June 1,
// 2027".
const dueWords = (dueAt: string, today: string) =>
  dueAt < today
    ? `overdue since ${formatHumanDate(dueAt)}`
    : `due ${dueAt === today ? "today" : formatHumanDate(dueAt)}`;
// Going overdue is a new row, so one handled while it was coming due still
// shows once it's late.
const dueKey = (dueAt: string, today: string) => `${dueAt}:${dueAt < today ? "overdue" : "due"}`;

const isClosed = (status?: string) => CLIENT_STATUS_TERMINAL.includes(status as ClientStatus);
// The studio's calendar day of a stored timestamp, so an evening message
// counts on the day it was sent there.
const dayOf = (iso?: string) => (iso ? studioDayOf(iso) : "");

// The rows for one project, before dismissals.
function rowsFor(
  p: TodayProject,
  today: string,
  terms: TodayServiceTerms | undefined,
): TodayRow[] {
  const rows: TodayRow[] = [];
  const page = `/admin/projects/${p.id}`;
  const compose = (template: string) => `${page}?compose=${template}#compose`;
  const add = (rule: TodayRule, key: string, reason: string, due: string, action: TodayRow["action"]) =>
    rows.push({ projectId: p.id, projectName: p.name, rule, key, reason, due, action });
  const rank = statusRank(p.status);
  const closed = isClosed(p.status);
  const first = firstName(p.clientName) ?? "The client";
  // Booked by phone, or a yes before the date's hold ran out: a contract of
  // its own, or the booking's while that stands in for one (bookingTodayOn in
  // ./bookings).
  const booked = hasOwnContract(p.documents) || !!p.booking?.contractIn;

  // A follow-up that's due, on any project (a closed lead's last check-in too).
  if (p.followUpAt && DAY.test(p.followUpAt) && p.followUpAt <= today) {
    const when = p.followUpAt === today ? "due today" : `due ${formatHumanDate(p.followUpAt)}`;
    add(
      "follow-up",
      `follow-up:${p.followUpAt}`,
      `${p.followUpNote || "Follow up"} (${when})`,
      p.followUpAt,
      { label: "Open", href: page },
    );
  }
  // Questionnaire answers held for review, on any project (a closed one's
  // too): they wait for Accept or Discard whatever the project's status. A
  // newer held set is a new row.
  const heldDay = dayOf(p.questionnairePendingAt);
  if (heldDay) {
    add(
      "questionnaire-review",
      `questionnaire-review:${p.questionnairePendingAt}`,
      `Questionnaire answers came without the link, review them (${dayAgo(heldDay, today)})`,
      heldDay,
      { label: "Review", href: `${page}#held-answers` },
    );
  }
  // A closed project has nothing more to do, except a lost lead writing back
  // after it was closed: the check-in worked.
  if (closed && p.status !== "lost") return rows;

  // The client (or the partner) wrote last, and hasn't had an answer. A new
  // inquiry nothing has gone to yet gets the inquiry reply; otherwise Compose
  // opens on no template, as the project page's next step does. On a
  // booking's session the row reads the booking's last contact and shows on
  // the session that holds the answer alone, hidden too by a mark on any
  // session; whether the inquiry still waits reads this session's own.
  const closedAt = closed ? lostAt(p.statusHistory) : undefined;
  const unanswered = (inAt?: string, outAt?: string): inAt is string =>
    !!inAt && (!outAt || inAt > outAt) && (!closedAt || Date.parse(inAt) > Date.parse(closedAt));
  const contact = p.booking ?? p;
  // The unanswered message this project's reply row stands for.
  const mine = !p.booking || (p.booking.holder && !p.booking.replyHidden);
  const replyAt = mine && unanswered(contact.lastInAt, contact.lastOutAt) ? contact.lastInAt : undefined;
  if (replyAt) {
    const day = dayOf(replyAt);
    // Answered outside the site (the inquiry or an earlier message marked
    // handled): a plain reply, as on the project page.
    const lead = inquiryWaiting(p);
    add("reply", replyKey(replyAt), `${first} wrote ${dayAgo(day, today)}, not answered yet`, day, {
      label: "Reply",
      href: lead ? draftReplyHref(page) : `${page}?tab=messages#compose`,
    });
  }
  // An email from the client's or the partner's address that couldn't be
  // verified, newer than anything either side wrote since (and than a lost
  // lead's close): the owner checks it's theirs on the thread. Confirming it
  // makes it the usual "wrote" row; answering it clears this one.
  if (heldWaiting(p, closedAt)) {
    const day = dayOf(p.lastHeldAt);
    add("held-reply", heldKey(p.lastHeldAt ?? ""), `${first}'s reply is held, check it's theirs (${dayAgo(day, today)})`, day, {
      label: "Open",
      href: `${page}?tab=messages`,
    });
  }
  if (closed) return rows;

  // A new inquiry nobody has answered, at any age: due from the day it came.
  // Its reply row takes its place, and so does a mark on the last message
  // written on this very project. On a booking's session, neither an answer
  // sent from another session nor a mark on another's message settles it.
  const settled = !!p.lastInAt && hiddenByMark(p.todayDismissed?.[replyKey(p.lastInAt)], today);
  if (p.status === "new-inquiry" && !p.lastOutAt && !replyAt && !settled && !booked) {
    const since = dayOf(p.createdAt) || today;
    add("inquiry", "inquiry", `New inquiry ${dayAgo(since, today)}, not answered yet`, since, {
      label: "Draft a reply",
      href: draftReplyHref(page),
    });
  }

  // A date hold that ran out before they booked.
  if (p.holdUntil && DAY.test(p.holdUntil) && p.holdUntil < today && rank < statusRank("booked") && !booked) {
    add(
      "hold",
      `hold:${p.holdUntil}`,
      `Date hold ended ${formatHumanDate(p.holdUntil)}, not booked`,
      p.holdUntil,
      { label: "Follow up", href: compose("proposal-follow-up") },
    );
  }

  // Unpaid invoices due within a week, or overdue, each with a reminder that
  // names it.
  for (const doc of p.documents ?? []) {
    if (doc.type !== "invoice" || !doc.dueAt || !dueSoon(doc, today)) continue;
    const label = doc.label || "Invoice";
    add(
      "invoice",
      `invoice:${doc.id ?? label}:${dueKey(doc.dueAt, today)}`,
      `${label} ${dueWords(doc.dueAt, today)}`,
      doc.dueAt,
      { label: "Send a reminder", href: reminderHref(page, doc.id) },
    );
  }

  // The same for the booking's own payments, on the one session that carries
  // them. A reminder needs the payment's link, so one without is asked for on
  // the booking.
  for (const payment of p.booking?.due ?? []) {
    if (!payment.dueAt) continue;
    const reason = `${payment.label} for ${p.booking?.label ?? "the booking"} ${dueWords(payment.dueAt, today)}`;
    add(
      "payment",
      paymentKey(payment.id, payment.dueAt, today),
      payment.url ? reason : `${reason}, no invoice yet`,
      payment.dueAt,
      payment.url
        ? { label: "Send a reminder", href: reminderHref(page, payment.id) }
        : { label: "Add its invoice", href: bookingMoneyHref(page) },
    );
  }

  // A booked shoot two weeks out with no questionnaire back.
  const shoot = eventDay(p.eventDate);
  if (
    terms?.questionnaire &&
    shoot &&
    rank >= statusRank("booked") &&
    rank < statusRank("shot") &&
    !p.questionnaireSnapshot?.trim()
  ) {
    const days = daysBetween(today, shoot);
    if (days >= 0 && days <= 14) {
      add(
        "questionnaire",
        `questionnaire:${shoot}`,
        `Shoot ${days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`}, no questionnaire yet`,
        shoot,
        { label: "Send a reminder", href: compose("questionnaire-reminder") },
      );
    }
  }

  // After the shoot, one row at a time: the gallery or the film once it's past
  // the service's turnaround, while one the project owes isn't on it, and until
  // then the thank-you, from the day after the shoot. A status that never moved
  // past the shoot counts too (shootPassed). Sending the thank-you moves the
  // project to Editing, which is what clears its row: which emails went out
  // isn't read here.
  const unmoved = shootPassed(p, today);
  if (shoot && (unmoved || p.status === "shot" || p.status === "editing")) {
    const turnaround = terms?.turnaroundDays;
    const deliveryDue = turnaround ? shiftDay(shoot, { days: turnaround }) : "";
    const since = daysBetween(shoot, today);
    if (deliveryDue && deliveryDue < today) {
      if (missing(p).length && (!unmoved || daysBetween(deliveryDue, today) <= UNMOVED_DELIVERY_DAYS)) {
        add(
          "editing",
          `editing:${shoot}`,
          `${deliveryWas(p)} was due ${formatHumanDate(deliveryDue)} (${turnaround}-day turnaround)`,
          deliveryDue,
          { label: "Open", href: page },
        );
      }
    } else if (p.status !== "editing" && since > 0 && since <= THANK_YOU_DAYS) {
      add("thank-you", `thank-you:${shoot}`, `Shoot was ${dayAgo(shoot, today)}, no thank-you yet`, shoot, {
        label: "Write the thank-you",
        href: compose("post-shoot-thank-you"),
      });
    }
  }
  return rows;
}

// Whether a row's mark hides it: marked handled, or snoozed until a day after
// today. The project page's next step reads the same marks.
export function hiddenByMark(mark: string | undefined, today: string): boolean {
  if (!mark) return false;
  return mark === "handled" || (DAY.test(mark) && mark > today);
}

// Whether a Square contract of Julian's is on the project: a lead with one
// said yes, so it's past the inquiry reply and the quote's follow-ups (the
// project page's next step reads it the same way).
export function hasOwnContract(docs?: { type?: string; uploadedBy?: string }[]): boolean {
  return !!docs?.some((d) => d.type === "contract" && d.uploadedBy !== "client");
}

// A lead answered outside the site: its inquiry, or a message of theirs,
// marked handled on Today.
export function answeredByHand(todayDismissed?: Record<string, string>): boolean {
  return Object.entries(todayDismissed ?? {}).some(
    ([k, v]) => (k === "inquiry" || k.startsWith("reply:")) && v === "handled",
  );
}

// A lead whose first inquiry still waits for its reply: a new inquiry (or one
// with no status yet) that nothing has gone out to, with nothing of theirs
// marked handled on Today and no contract of Julian's. The inquiry reply
// template answers it, and moves it on.
export function inquiryWaiting(p: {
  status?: string;
  lastOutAt?: string;
  todayDismissed?: Record<string, string>;
  documents?: { type?: string; uploadedBy?: string }[];
}): boolean {
  return (
    (!p.status || p.status === "new-inquiry") &&
    !p.lastOutAt &&
    !answeredByHand(p.todayDismissed) &&
    !hasOwnContract(p.documents)
  );
}

// The key of the row for the couple's message that hasn't had an answer.
export const replyKey = (lastInAt: string) => `reply:${lastInAt}`;

// The key of the row for the couple's held email.
export const heldKey = (lastHeldAt: string) => `held:${lastHeldAt}`;

// The key of the row for a booking's payment.
export const paymentKey = (id: string, dueAt: string, today: string) => `payment:${id}:${dueKey(dueAt, today)}`;

// Compose on the payment reminder, on a project's page, naming the invoice
// or the booking's payment it's about when its id is known. The next step's
// reminders open it too.
export const reminderHref = (page: string, id?: string) =>
  `${page}?compose=payment-reminder${id ? `&pay=${encodeURIComponent(id)}` : ""}#compose`;

// The booking's contract and payments, on the page of one of its sessions.
export const bookingMoneyHref = (page: string) => `${page}?tab=details#booking-money`;

// Whether the couple's newest held email still waits for the owner: it came
// after their last message that counts, after the owner last wrote,
// and after a lost lead was closed. The project page's next step reads it
// too.
export function heldWaiting(
  p: { lastHeldAt?: string; lastInAt?: string; lastOutAt?: string },
  closedAt?: string,
): boolean {
  const held = p.lastHeldAt ? Date.parse(p.lastHeldAt) : NaN;
  if (Number.isNaN(held)) return false;
  const after = (iso?: string) => !iso || held > Date.parse(iso);
  return after(p.lastInAt) && after(p.lastOutAt) && after(closedAt);
}

// When a lead was last closed as lost: a message from before then had its
// answer in the closing.
export function lostAt(
  history?: { status?: string; changedAt?: string; kind?: string; from?: string }[],
): string | undefined {
  // A note added since carries the status too, but isn't the close.
  return statusMoves(history ?? []).filter((h) => h.status === "lost").at(-1)?.changedAt;
}

function dismissed(row: TodayRow, p: TodayProject, today: string): boolean {
  return hiddenByMark(p.todayDismissed?.[row.key], today);
}

// Today's rows across projects, by the day each fell due: the
// longest-waiting first.
export function todayRows(
  projects: TodayProject[],
  today: string,
  terms: (serviceType?: string) => TodayServiceTerms | undefined,
): TodayRow[] {
  return projects
    .flatMap((p) => rowsFor(p, today, terms(p.serviceType)).filter((r) => !dismissed(r, p, today)))
    .sort((a, b) => a.due.localeCompare(b.due) || a.projectName.localeCompare(b.projectName));
}

// One project's rows on the board, under its name once.
export type TodayGroup = { projectId: string; projectName: string; rows: TodayRow[] };

// The rows grouped by project, for the board: each project where its most
// urgent row falls in the list's order, its rows in that order. The morning
// email keeps the flat list.
export function groupTodayRows(rows: readonly TodayRow[]): TodayGroup[] {
  const groups = new Map<string, TodayGroup>();
  for (const row of rows) {
    const group = groups.get(row.projectId);
    if (group) group.rows.push(row);
    else groups.set(row.projectId, { projectId: row.projectId, projectName: row.projectName, rows: [row] });
  }
  return [...groups.values()];
}

// The morning email: the day's rows, in the board's order, each with its one
// thing to do. Links are on the site's own address, since the daily job may
// reach the site at another. Only each row's project name, reason and action
// go in; the subject and preview carry no names, as they can show on a lock
// screen. Null on a day with no rows: nothing is sent.
export type MorningEmail = {
  subject: string;
  preview: string;
  heading: string;
  lines: string[];
  items: { title: string; text: string; link: { label: string; href: string } }[];
  cta: { label: string; href: string };
};

export function morningEmail(rows: TodayRow[], today: string): MorningEmail | null {
  if (!rows.length) return null;
  const day = formatHumanDate(today, { withYear: false });
  const weekday = weekdayOf(today);
  const count = rows.length === 1 ? "1 thing needs" : `${rows.length} things need`;
  return {
    // Dated, so a mail app doesn't thread one day's email into the last.
    subject: `Today, ${day}: ${count} you`,
    preview: `${weekday}'s list, longest waiting first.`,
    heading: `${weekday}, ${day}`,
    lines: ["Longest waiting first. Mark each one handled, or snooze it, on the board."],
    items: rows.map((r) => ({
      title: r.projectName,
      text: r.reason,
      link: { label: r.action.label, href: `${SITE_URL}${r.action.href}` },
    })),
    cta: { label: "Open the board →", href: `${SITE_URL}/admin/projects` },
  };
}
