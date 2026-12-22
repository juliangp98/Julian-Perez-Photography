// The sums and the words for a booking's own contract, payments and terms
// (BookingMoney in src/lib/bookings.ts): whether it holds any, the order its
// payments are asked for in, what is paid and left on one total, whether the
// payments add up to it, and the lines that name what a booking holds when a
// session leaves, a project is deleted or two bookings join. Whose paperwork
// a session reads is bookingPaper's, in src/lib/bookings.ts, and amounts are
// parsed and written by src/lib/money.ts. Pure.
//
// Everything about one total reads "the total" as the total less the credit,
// never below zero. What is left to pay is Julian's alone to see.

import type { BookingMoney, BookingPayment } from "./bookings";
import { listOf } from "./field-format";
import { formatDollars } from "./money";

const present = (value: unknown) => value !== undefined && value !== null;

// ── What a booking holds ──

export type MoneyPart = "contract" | "payments" | "plan" | "package" | "total" | "credit";

// The parts a booking holds, in the order the lines name them. The credit's
// note counts with its credit: it isn't kept without one.
export function moneyParts(money: BookingMoney | undefined): MoneyPart[] {
  if (!money) return [];
  const held: [MoneyPart, boolean][] = [
    ["contract", present(money.contractUrl)],
    ["payments", money.payments.length > 0],
    ["plan", present(money.plan)],
    ["package", present(money.packageName)],
    ["total", present(money.totalCents)],
    ["credit", present(money.creditCents)],
  ];
  return held.filter(([, has]) => has).map(([part]) => part);
}

// The booking holds a contract, a payment or any of its terms, so it stays
// with one session and clients can't regroup it. The same columns as
// booking_holds_money in supabase/schema.sql.
export function holdsMoney(money: BookingMoney | undefined): boolean {
  return moneyParts(money).length > 0;
}

// A booking of this many sessions ends when one of them leaves: none is
// left, or one on a booking with no notes and no money. The same rule as
// dissolve_booking in supabase/schema.sql. (Taking the last session out of
// one with money is refused instead: lastSessionLine.)
export function endsOneFewer(sessions: number, booking: { notes: string; money?: BookingMoney }): boolean {
  return sessions <= 1 || (sessions === 2 && !booking.notes.trim() && !holdsMoney(booking.money));
}

// The first of the terms two bookings both hold, which stops them joining,
// in the order merge_bookings checks them; two plans clash only when they
// differ.
export function termsClash(
  into: BookingMoney | undefined,
  from: BookingMoney | undefined,
): "package" | "total" | "credit" | "plan" | undefined {
  const a = moneyParts(into);
  const b = moneyParts(from);
  const both = (["package", "total", "credit"] as const).find((part) => a.includes(part) && b.includes(part));
  if (both) return both;
  return into?.plan && from?.plan && into.plan !== from.plan ? "plan" : undefined;
}

// ── The payments ──

export function retainerOf(money: BookingMoney | undefined): BookingPayment | undefined {
  return money?.payments.find((p) => p.kind === "retainer");
}

// The unpaid payments in the order they're asked for: the retainer, then
// those with a due day, soonest first (an overdue one comes first by its
// date), then the undated. Ties keep the list's order, and a due day that
// isn't a calendar day reads as none.
export function paymentOrder(payments: readonly BookingPayment[]): BookingPayment[] {
  const due = (p: BookingPayment) => (/^\d{4}-\d{2}-\d{2}$/.test(p.dueAt ?? "") ? (p.dueAt as string) : "");
  const rank = (p: BookingPayment) => (p.kind === "retainer" ? 0 : due(p) ? 1 : 2);
  return payments
    .filter((p) => !p.paidAt)
    .sort((a, b) => rank(a) - rank(b) || (rank(a) === 1 ? due(a).localeCompare(due(b)) : 0));
}

// The payment to ask for next, or none when every one is paid.
export function nextPayment(payments: readonly BookingPayment[]): BookingPayment | undefined {
  return paymentOrder(payments)[0];
}

const sum = (payments: readonly BookingPayment[]) => payments.reduce((cents, p) => cents + (p.amountCents ?? 0), 0);
const unpriced = (payments: readonly BookingPayment[]) => payments.filter((p) => !present(p.amountCents)).length;

// What the paid payments come to. One with no amount adds nothing
// (paidUnpriced counts those).
export function paidCents(payments: readonly BookingPayment[]): number {
  return sum(payments.filter((p) => p.paidAt));
}

export function paidUnpriced(payments: readonly BookingPayment[]): number {
  return unpriced(payments.filter((p) => p.paidAt));
}

// ── One total ──

// The total less the credit, on the plan "One total" with a total set.
function netTotal(money: BookingMoney | undefined): number | undefined {
  if (money?.plan !== "total" || money.totalCents === undefined) return undefined;
  return Math.max(0, money.totalCents - (money.creditCents ?? 0));
}

export type BookingBalance = {
  // What is left to pay, never below zero, and what was paid past the total.
  dueCents: number;
  overCents: number;
  // Paid payments with no amount, which the balance can't count.
  unpriced: number;
};

// What is left of one total. None on any other plan, or with no total.
export function balance(money: BookingMoney | undefined): BookingBalance | undefined {
  const net = netTotal(money);
  if (!money || net === undefined) return undefined;
  const paid = paidCents(money.payments);
  return {
    dueCents: Math.max(0, net - paid),
    overCents: Math.max(0, paid - net),
    unpriced: paidUnpriced(money.payments),
  };
}

export type ScheduleGap = {
  // One total less every payment's amount: zero when they add up to it,
  // below zero when they pass it.
  cents: number;
  // Payments with no amount yet, which leave the gap unknown.
  unpriced: number;
};

// Whether the payments add up to one total. None on any other plan, with no
// total, or with no payments.
export function scheduleGap(money: BookingMoney | undefined): ScheduleGap | undefined {
  const net = netTotal(money);
  if (!money || net === undefined || !money.payments.length) return undefined;
  return { cents: net - sum(money.payments), unpriced: unpriced(money.payments) };
}

const paymentCount = (n: number, paid = "") => `${n} ${paid}${n === 1 ? "payment has" : "payments have"} no amount`;

// The lines the panel shows Julian under one total: the balance, then
// whether the payments add up to it. Empty on any other plan, or with no
// total.
export function totalLines(money: BookingMoney | undefined): string[] {
  const left = balance(money);
  if (!left) return [];
  const total = money?.creditCents ? "the total after the credit" : "the total";
  const lines = [left.dueCents ? `Balance: ${formatDollars(left.dueCents)}.` : "Paid in full."];
  if (left.overCents) lines.push(`Paid ${formatDollars(left.overCents)} over ${total}.`);
  if (left.dueCents && left.unpriced) {
    lines.push(`${paymentCount(left.unpriced, "paid ")}, so this may be too high.`);
  }
  const gap = scheduleGap(money);
  if (gap?.unpriced) lines.push(`${paymentCount(gap.unpriced)} yet.`);
  else if (gap) {
    lines.push(
      gap.cents === 0
        ? `The payments add up to ${total}.`
        : `The payments come to ${formatDollars(Math.abs(gap.cents))} ${gap.cents > 0 ? "less" : "more"} than ${total}.`,
    );
  }
  return lines;
}

// ── The words for what a booking holds ──

const one = (parts: readonly MoneyPart[]) => parts.length === 1 && parts[0] !== "payments";

// Taking a session out: what stays behind with the booking. "" when it holds
// none.
export function moneyStaysLine(money: BookingMoney | undefined, label: string): string {
  const parts = moneyParts(money);
  return parts.length ? `The booking's ${listOf(parts)} ${one(parts) ? "stays" : "stay"} with ${label}.` : "";
}

// Taking out a booking's last session, refused while it holds money, naming
// what to clear. "" when it holds none.
export function lastSessionLine(money: BookingMoney | undefined, label: string): string {
  const parts = moneyParts(money);
  if (!parts.length) return "";
  const named = parts.map((part) => (part === "payments" ? part : `a ${part}`));
  const clear = one(parts) ? "Clear that first." : "Clear those first.";
  return `That's the booking's last session, and ${label} still holds ${listOf(named)}. ${clear}`;
}

const DELETED_WORDS: Record<MoneyPart, string> = {
  contract: "contract link",
  payments: "payment records",
  plan: "plan",
  package: "package",
  total: "total",
  credit: "credit",
};

// Deleting the project a booking ends with: what goes with it, its notes
// included when it has any.
export function bookingEndsLine(label: string, { notes, money }: { notes: boolean; money?: BookingMoney }): string {
  const parts = moneyParts(money).map((part) => DELETED_WORDS[part]);
  const ends = `${label} ends with it.`;
  if (parts.length) return `${ends} That deletes its ${listOf([...(notes ? ["notes"] : []), ...parts])}.`;
  return notes ? `${ends} Its notes are deleted.` : ends;
}
