// What an email about a project says of its contract, package and payments:
// the project's own, and on a booking's session what the booking itself
// holds (BookingMoney in src/lib/bookings.ts). emailTokens fills the
// templates from moneyTokens, and the AI drafter reads emailMoney for its
// facts, so a draft and a template name the same payment. Pure.
//
// An email names one payment at a time: its link, due day, name, amount and
// how to pay it all come from the same one (EmailPayment). The booking's
// money goes only in an email to the people on every session: while one has
// other people on it (a pair changed by hand), it fills nothing. On a one-off
// every token reads the project's own. Julian's own pages and alerts name the
// booking's links by paperLinks.

import { addOnText, type ProjectAddOn } from "../add-ons";
import { nextPayment, paymentOrder } from "../booking-money";
import {
  bookingPaper,
  openLead,
  sameBooking,
  sessionUnderway,
  type BookingMoney,
  type BookingPaper,
  type BookingPayment,
  type BookingSession,
  type BookingView,
} from "../bookings";
import { bundleInclusions, bundleNamed, matchSessions, type Bundle, type BundleDefinition } from "../bundles";
import { formatHumanDate } from "../field-format";
import { FOR_WHOLE_BOOKING } from "../labels";
import { formatDollars } from "../money";
import { bookingLinks, openInvoice, projectLink, type StudioLink } from "../project-links";
import { projectDisplayName, sessionName, sessionNames } from "../project-name";
import type { Package, ServiceCategory } from "../types";
import { fileHref } from "../uploads";
import type { EmailToken } from "./email-pipeline";

type EmailSession = Omit<BookingSession, "documents"> & {
  documents?: { id?: string; type?: string; uploadedBy?: string; url?: string; dueAt?: string; paidAt?: string }[];
};

// The payment an email names: an invoice on the session itself, or, with
// `ofBooking`, one of the booking's payments.
export type EmailPayment = { url?: string; dueAt?: string; ofBooking?: BookingPayment };

// The booking's part of an email's money, and the payment the email names.
export type EmailMoney = {
  // The booking's own contract, payments and terms, when this email may name
  // them.
  money?: BookingMoney;
  // The booking's contract and retainer, while this session reads those and
  // not its own.
  paper?: BookingPaper;
  payment?: EmailPayment;
  // The booking's package and total are what it quotes, and not the
  // session's own package.
  quotesBooking: boolean;
};

// Text Julian typed as an email carries it: on one line, its square brackets
// round, since anything left in square ones is a detail to fill in and
// blocks the send.
export const typedText = (text: string) =>
  text.replace(/\[/g, "(").replace(/\]/g, ")").replace(/\s+/g, " ").trim();

// The sessions holding a package of this name.
const holding = (name: string, sessions: readonly BookingSession[]) =>
  sessions.filter((s) => s.package?.trim() === name.trim());

const servicesOf = (sessions: readonly BookingSession[]) => [...new Set(sessions.map((s) => s.serviceType ?? ""))];

// The session's package is the booking's: the names match, and every session
// holding that name is of one service (two services can each offer a
// "Premium"). In a bundle's booking so is each of the bundle's sessions, one
// swapped to another package too, since the bundle's price is for it.
function holdsBookingPackage(session: BookingSession, name: string | undefined, sessions: readonly BookingSession[]) {
  if (!name) return false;
  if (session.package?.trim() === name.trim() && servicesOf(holding(name, sessions)).length === 1) return true;
  const bundle = bundleNamed(name);
  return !!bundle && matchSessions(bundle, sessions).some((m) => !!m.planned && m.session.id === session.id);
}

// A lead added to a booking already under way, whose package isn't the
// booking's: its quote is a new sale, so it names its own package and none of
// the booking's payments still to come. With no contract or retainer on the
// booking, it's under way once a session is from Booked up to Delivered.
function quotesItsOwn(session: BookingSession, view: BookingView): boolean {
  if (!openLead(session.status)) return false;
  const paper = bookingPaper(null, view);
  const running = paper ? paper.running : view.sessions.some((s) => sessionUnderway(s.status));
  return running && !holdsBookingPackage(session, view.booking.money?.packageName, view.sessions);
}

// The payment an email from this session names, first match: the one `pay`
// names (an invoice's id or a booking payment's), while it's unpaid; the
// booking's unpaid retainer, when this session reads the booking's paper; the
// session's own open invoice; and then the booking's next payment, on the
// same condition. Any other session names a booking's payment only by `pay`.
function chosenPayment(
  session: EmailSession,
  { money, paper, pay, today }: { money?: BookingMoney; paper?: BookingPaper; pay?: string; today: string },
): EmailPayment | undefined {
  const own = (d?: { url?: string; dueAt?: string }) => d && { url: d.url, dueAt: d.dueAt };
  const theirs = (p?: BookingPayment) => p && { url: p.url, dueAt: p.dueAt, ofBooking: p };
  const named = pay
    ? (own(
        session.documents?.find((d) => d.id === pay && d.type === "invoice" && d.uploadedBy !== "client" && !d.paidAt),
      ) ?? theirs(money?.payments.find((p) => p.id === pay && !p.paidAt)))
    : undefined;
  return (
    named ??
    (paper?.retainer && !paper.retainer.paidAt ? theirs(paper.retainer) : undefined) ??
    own(openInvoice(session, today)) ??
    (paper && money ? theirs(nextPayment(money.payments)) : undefined)
  );
}

// Every session of the view has this session's people, and it's one of them.
const allTheirs = (session: BookingSession, view: BookingView) =>
  view.sessions.some((s) => s.id === session.id) &&
  sameBooking(session, view.sessions).length === view.sessions.length;

// The money an email from this session may name. `view` is its booking, or
// none for a one-off; `pay` the payment it was opened for; `today` the
// studio's day.
export function emailMoney(
  session: EmailSession,
  view: BookingView | null | undefined,
  { pay, today }: { pay?: string; today: string },
): EmailMoney {
  const shared = view && allTheirs(session, view) ? view : undefined;
  const money = shared?.booking.money;
  const paper = shared && bookingPaper(session, shared);
  const quotable = !!money && (money.packageName !== undefined || money.totalCents !== undefined);
  return {
    ...(money ? { money } : {}),
    ...(paper ? { paper } : {}),
    payment: chosenPayment(session, { money, paper, pay, today }),
    quotesBooking: !!shared && quotable && !quotesItsOwn(session, shared),
  };
}

// The add-ons an email from this session lists after the package: its own,
// and where it quotes the whole booking's price, those of the other sessions
// that price is for (a lead or one under way, not one whose quote is its
// own), so the quote leaves none out. Once another session has any, each
// names its session (`on`).
export function quotedAddOns(
  session: BookingSession,
  view: BookingView | null | undefined,
  { quotesBooking }: Pick<EmailMoney, "quotesBooking">,
): (ProjectAddOn & { on?: string })[] {
  const own = session.addOns ?? [];
  if (!view || !quotesBooking) return own;
  const covered = view.sessions.filter(
    (s) =>
      s.addOns?.length &&
      (s.id === session.id || ((openLead(s.status) || sessionUnderway(s.status)) && !quotesItsOwn(s, view))),
  );
  if (covered.every((s) => s.id === session.id)) return own;
  const names = sessionNames(view.sessions);
  return covered.flatMap((s) => (s.addOns ?? []).map((a) => ({ ...a, on: names.get(s.id) ?? sessionName(s) })));
}

// The booking's own links by the words the templates give them, for Julian's
// pages and alerts (siteLinkWords' `bookingLinks`): its contract, wherever
// the booking's paper has it, and its payments' invoices.
export function paperLinks(view: BookingView): StudioLink[] {
  const holderId = bookingPaper(null, view)?.holderId;
  return bookingLinks(
    view.booking.money,
    view.sessions.find((s) => s.id === holderId),
  );
}

// ── The words ──

// The names a payment is given that read as words in a sentence, so their
// capital goes ("your second payment of $980"). Any other name stays as
// Julian typed it.
const PLAIN_LABEL = /^(?:Retainer|Payment|Balance|First|Second|Third|Fourth|Final)\b/;

const amount = (cents?: number) => (cents === undefined ? undefined : formatDollars(cents));

function paymentName(p: BookingPayment): string {
  const label = typedText(p.label);
  const words = PLAIN_LABEL.test(label) ? label.charAt(0).toLowerCase() + label.slice(1) : label;
  return [words, amount(p.amountCents)].filter(Boolean).join(" of ");
}

// A payment still to come, in a line: its name, then its amount and its day
// when it has them ("Second payment: $980, due June 1, 2027").
export function paymentLine(p: BookingPayment): string {
  const cost = amount(p.amountCents);
  const due = formatHumanDate(p.dueAt);
  return `${typedText(p.label)}${cost ? `: ${cost}` : ""}${due ? `, due ${due}` : ""}`;
}

// What the drafter's facts say of the retainer to book, by the words
// `{{retainer}}` fills with: the booking's by its amount while the email names
// it, nothing once it's paid, while it has no amount or beside another of the
// booking's payments, and the service's percent everywhere else.
export function retainerFact({ paper, payment }: EmailMoney, percent?: string): string | undefined {
  if (!paper?.retainer) return payment?.ofBooking ? undefined : percent && `${percent}%`;
  const cost = payment?.ofBooking?.id === paper.retainer.id ? amount(paper.retainer.amountCents) : undefined;
  return cost && `${cost} for the whole booking`;
}

// A package's price with its note when it has one ("$125, per person ·
// minimum 5 people"), so a per-person or base price doesn't read as the total.
const priceOf = (pkg: Package) =>
  [pkg.price, pkg.priceNote && pkg.priceNote[0].toLowerCase() + pkg.priceNote.slice(1)].filter(Boolean).join(", ");

const listed = (inclusions?: readonly string[]) => inclusions?.map((i) => `- ${i}`).join("\n");

type OfferedBy = Pick<ServiceCategory, "slug" | "packages" | "addOns">;

// What the booking's package includes, as one service offers it: the service
// whose sessions hold a package of that name or, when none does, the one
// among the sessions' that offers it. None when that isn't one service.
function bookingInclusions(name: string, sessions: readonly BookingSession[], services: readonly OfferedBy[]) {
  const offered = (slug: string) =>
    services.find((s) => s.slug === slug)?.packages.find((p) => p.name.trim() === name.trim());
  const holders = servicesOf(holding(name, sessions));
  const from = holders.length ? holders : servicesOf(sessions).filter(offered);
  return from.length === 1 ? listed(offered(from[0])?.inclusions) : undefined;
}

// The package tokens of a bundle that isn't one of the session's service's
// own packages: its proper name, its price today and a line for each of its
// sessions, never with that session's price alone. In a booking (`booked`), a
// session swapped to another package is described by that one. A bundle that
// can't be described now has its name alone.
function bundleTokens(
  { id, name }: BundleDefinition,
  bundles: readonly Bundle[],
  booked?: Parameters<typeof bundleInclusions>[1],
) {
  const bundle = bundles.find((b) => b.id === id);
  return {
    packageName: name,
    packagePrice: amount(bundle?.priceCents),
    packageInclusions: bundle && listed(bundleInclusions(bundle, booked)),
  };
}

export type MoneyToken = Extract<
  EmailToken,
  | "contractUrl"
  | "invoiceUrl"
  | "invoiceDueDate"
  | "packageName"
  | "packagePrice"
  | "packageInclusions"
  | "addOns"
  | "retainer"
  | "paymentName"
  | "paymentFor"
  | "paymentSchedule"
  | "bookedSessions"
>;

// The money tokens of an email from this session, by emailMoney's answer for
// it. `services` is the catalog with hidden services in it, `bundles` the ones
// offered today (getBundles in src/lib/bundle-catalog.ts), `retainerPercent` the
// session's service's, and `origin` goes in front of a stored file's address.
// A package that names a bundle is described by the bundle, but for the First
// Year Bundle, which is a package of its service like any other. A token with
// no value stays in brackets and blocks the send, or leaves its paragraph out
// (OPTIONAL_PARAGRAPH_TOKENS in email-pipeline.ts):
//   - the contract is the session's own, else the booking's link, else the
//     one on the session that puts the booking's in, through that session's
//     file route;
//   - the retainer has none when this email names another of the booking's
//     payments, so that payment's link never reads as the retainer's, and
//     none once the booking's own is paid, so nobody is asked for a second
//     one: the words for another are Julian's to write;
//   - the sessions a booking reserves are listed when there are two or more,
//     and only where the booking's contract and retainer cover this one.
export function moneyTokens(
  session: EmailSession,
  view: BookingView | null | undefined,
  { money, paper, payment, quotesBooking }: EmailMoney,
  {
    origin,
    services,
    bundles = [],
    retainerPercent,
  }: {
    origin: string;
    services: readonly OfferedBy[];
    bundles?: readonly Bundle[];
    retainerPercent?: number | null;
  },
): Record<MoneyToken, string | undefined> {
  const href = (id: string, url?: string) => (url ? fileHref(id, url, origin) : undefined);
  const holder = paper && view?.sessions.find((s) => s.id === paper.holderId);
  const ofBooking = payment?.ofBooking;
  const sessions = view?.sessions ?? [];
  const bundle = bundleNamed(session.package);
  const chosen = bundle?.name ?? session.package;
  const own = services.find((s) => s.slug === session.serviceType)?.packages.find((p) => p.name === chosen);
  const bookedBundle = bundleNamed(money?.packageName);
  const name = bookedBundle?.name ?? money?.packageName;
  const total = amount(money?.totalCents);
  const packageTokens = quotesBooking
    ? {
        packageName: name && typedText(name),
        packagePrice: total && `${total} ${FOR_WHOLE_BOOKING}`,
        packageInclusions:
          bookedBundle && !bookedBundle.ownPackage
            ? bundleTokens(bookedBundle, bundles, { sessions, services }).packageInclusions
            : name && bookingInclusions(name, sessions, services),
      }
    : bundle && !own
      ? bundleTokens(bundle, bundles)
      : {
          packageName: chosen,
          packagePrice: own && priceOf(own),
          packageInclusions: listed(own?.inclusions),
        };
  const retainer = paper?.retainer;
  const still = paper && money && view && !quotesItsOwn(session, view)
    ? paymentOrder(money.payments).filter((p) => p.kind !== "retainer")
    : [];
  return {
    contractUrl:
      href(session.id, projectLink(session, "contract")?.url) ??
      money?.contractUrl ??
      (holder && href(holder.id, projectLink(holder, "contract")?.url)),
    invoiceUrl: ofBooking ? ofBooking.url : href(session.id, payment?.url),
    invoiceDueDate: formatHumanDate(payment?.dueAt) || undefined,
    ...packageTokens,
    addOns:
      quotedAddOns(session, view, { quotesBooking })
        .map((a) => `- ${typedText(a.on ? `${addOnText(a)} (${a.on})` : addOnText(a))}`)
        .join("\n") || undefined,
    retainer: retainer
      ? ofBooking?.id === retainer.id
        ? `${["retainer", amount(retainer.amountCents)].filter(Boolean).join(" of ")} ${FOR_WHOLE_BOOKING}`
        : undefined
      : ofBooking
        ? undefined
        : `${retainerPercent ?? "[retainerPercent]"}% retainer`,
    paymentName: ofBooking ? paymentName(ofBooking) : "[retainer / balance]",
    paymentFor: ofBooking && view ? typedText(view.booking.label) : projectDisplayName(session),
    paymentSchedule: still.map((p) => `- ${paymentLine(p)}`).join("\n") || undefined,
    bookedSessions: bookedSessions(session, view),
  };
}

// The sessions the booking welcome sent from this one says are booked: the
// ones under way that share the booking's contract and retainer with it, and
// itself. They have this session's people, so they are named whatever other
// sessions the booking holds.
function bookedSessions(session: BookingSession, view: BookingView | null | undefined): string | undefined {
  const sharing = view && bookingPaper(session, view)?.sharing;
  if (!view || !sharing) return undefined;
  const names = sessionNames(view.sessions);
  const booked = view.sessions.filter(
    (s) => sharing.includes(s.id) && (s.id === session.id || sessionUnderway(s.status)),
  );
  return booked.length > 1
    ? booked.map((s) => `- ${typedText(names.get(s.id) ?? sessionName(s))}`).join("\n")
    : undefined;
}
