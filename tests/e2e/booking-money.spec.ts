import { randomUUID } from "node:crypto";
import { test as plainTest, expect, type APIRequestContext, type APIResponse, type Page } from "@playwright/test";
import { test, hasTestStore } from "./support/fixtures";
import {
  bookingMoney,
  callBookingFunction,
  engagementAndWedding,
  newBooking,
  readBooking,
  readBookingMoney,
  takeOut,
  type MoneyColumns,
} from "./support/bookings";
import { calendarButton, dateBox, openCalendar } from "./support/calendar";
import { expectLandsUnderMenu } from "./support/menu";
import { expectFitsPhone } from "./support/page-width";
import { newProject, patchProject, readProject } from "./support/test-store";
import {
  balance,
  bookingEndsLine,
  endsOneFewer,
  holdsMoney,
  lastSessionLine,
  moneyParts,
  moneyStaysLine,
  nextPayment,
  paidCents,
  paidUnpriced,
  paymentOrder,
  retainerOf,
  scheduleGap,
  termsClash,
  totalLines,
} from "../../src/lib/booking-money";
import {
  BOOKING_NOTE,
  BOOKING_REFUSAL,
  bookingCovered,
  bookingPaper,
  bookingStepContext,
  contractLeaves,
  groupableBooking,
  nothingAdded,
  sessionOrder,
  sessionUnderway,
  welcomeMoves,
  type BookingMoney,
  type BookingPayment,
  type BookingSession,
  type BookingView,
} from "../../src/lib/bookings";
import { CLIENT_STATUS_OPTIONS } from "../../src/lib/client-status";
import { formatHumanDate, shiftDay, studioToday } from "../../src/lib/field-format";
import { CENTS_MAX, formatDollars, parseDollars } from "../../src/lib/money";
import { bookingConfirmed, sentTemplates, stillReserving } from "../../src/lib/next-step";
import { fileHref, isStoredFileLink } from "../../src/lib/uploads";

// A booking's own contract, payments and terms: BookingMoney in
// src/lib/bookings.ts, the sums over it in src/lib/booking-money.ts and the
// amounts in src/lib/money.ts. These specs check:
// - an amount as it's typed and shown, and a stored file in every form;
// - the order payments are asked for in, what is paid and left of one total,
//   and the lines and words that name what a booking holds;
// - whose contract and retainer a session reads (bookingPaper), when it
//   covers a session, and which sessions the booking welcome moves;
// - the owner's booking route on them (/api/admin/booking): each action's
//   refusals and what it writes, leaving and joining included;
// - "Contract and payments" on the project page's booking panel: its forms,
//   its lines, a form left open while something else changed, and what the
//   Links & files and Details tabs say on a booking's session.
// Every booking on the test store is the test's own.

// ── Amounts ──

plainTest("an amount: what is typed, the cents saved and what is shown", () => {
  const FORMAT = "Enter an amount like $1,400 or $1,400.50.";
  const LARGE = "That's over $1,000,000. Check the amount.";
  const saved: [string, number, string][] = [
    ["$1,400", 140_000, "$1,400"],
    ["1400", 140_000, "$1,400"],
    ["$ 1,400", 140_000, "$1,400"],
    [" 1400 ", 140_000, "$1,400"],
    ["1,400.50", 140_050, "$1,400.50"],
    ["1400.5", 140_050, "$1,400.50"],
    ["0.01", 1, "$0.01"],
    ["1,400", 140_000, "$1,400"],
    ["007", 700, "$7"],
    ["999.05", 99_905, "$999.05"],
    ["1,000,000", CENTS_MAX, "$1,000,000"],
    ["$1000000.00", CENTS_MAX, "$1,000,000"],
  ];
  for (const [typed, cents, shown] of saved) {
    expect(parseDollars(typed), typed).toEqual({ cents });
    expect(formatDollars(cents), typed).toBe(shown);
  }
  for (const typed of ["", "   ", "\t"]) expect(parseDollars(typed), JSON.stringify(typed)).toEqual({ cents: null });
  for (const typed of ["-5", "abc", "0", "0.00", "1,40", "14,00", "1.005", "1.4k", "$", "$1,400 USD", "1 400", "1,400,", ".5", "1.", "+5"]) {
    expect(parseDollars(typed), typed).toEqual({ error: FORMAT });
  }
  for (const typed of ["1000000.01", "$1,000,001", "10000000", "99999999999999999999"]) {
    expect(parseDollars(typed), typed).toEqual({ error: LARGE });
  }
});

plainTest("a stored file is told from a link in every form it could be pasted in", () => {
  const stored = "https://abc123.private.blob.vercel-storage.com/portal/contract.pdf";
  const project = "8c2f7f0e-0000-4000-8000-000000000001";
  for (const url of [
    stored,
    `${stored}?download=1`,
    `${stored}#page=2`,
    stored.replace("https:", "http:"),
    stored.replace(".com/", ".com:8443/"),
    stored.replace(".com/", ".com./"),
    stored.replace(".private.", ".public."),
    stored.replace("abc123", "ABC123"),
    stored.replace("//", "//user:pass@"),
    `https://example.com${fileHref(project, stored)}`,
    `https://example.com${fileHref(project, stored)}?x=1`,
    `http://localhost:3000/files/${project}/0123456789abcdef/`,
  ]) {
    expect(isStoredFileLink(url), url).toBe(true);
  }
  for (const url of [
    "https://square.link/u/abc",
    "https://app.squareup.com/pay-invoice/invtmp:5ea",
    "https://example.com/files/readme",
    "https://example.com/blob.vercel-storage.com/contract.pdf",
    "https://notblob.vercel-storage.com.example.com/contract.pdf",
    "not a link",
    "",
  ]) {
    expect(isStoredFileLink(url), url).toBe(false);
  }
});

// ── The sums ──

const at = (day: string) => `${day}T17:00:00Z`;
const ADDED = "2026-12-05";

const payment = (id: string, over: Partial<BookingPayment> = {}): BookingPayment => ({
  id,
  kind: "payment",
  label: id,
  url: `https://sq.example/${id}`,
  addedAt: at(ADDED),
  ...over,
});
const retainer = (over: Partial<BookingPayment> = {}) =>
  payment("retainer", { kind: "retainer", label: "Retainer", ...over });
const PAID = { paidAt: "2026-12-10" };

// One total of $2,800, paid on a schedule.
const total = (payments: BookingPayment[], over: Partial<BookingMoney> = {}): BookingMoney => ({
  payments,
  plan: "total",
  totalCents: 280_000,
  ...over,
});

plainTest("the next payment: the unpaid retainer, else the soonest due, else the first undated", () => {
  const ids = (payments: BookingPayment[]) => paymentOrder(payments).map((p) => p.id);
  // No payments, or none left.
  expect(nextPayment([])).toBeUndefined();
  expect(nextPayment([retainer(PAID), payment("a", PAID)])).toBeUndefined();
  // The retainer first, wherever it is listed and whatever its day.
  const list = [
    payment("undated"),
    payment("june", { dueAt: "2027-06-01" }),
    payment("overdue", { dueAt: "2026-11-01" }),
    retainer({ dueAt: "2027-12-28" }),
    payment("undated-too"),
    payment("paid", { dueAt: "2026-10-01", ...PAID }),
  ];
  expect(ids(list)).toEqual(["retainer", "overdue", "june", "undated", "undated-too"]);
  expect(nextPayment(list)?.id).toBe("retainer");
  expect(list.map((p) => p.id), "the list itself keeps its order").toEqual([
    "undated", "june", "overdue", "retainer", "undated-too", "paid",
  ]);
  // Once it's paid, the soonest due, an overdue one first by its date.
  expect(nextPayment(list.map((p) => (p.kind === "retainer" ? { ...p, ...PAID } : p)))?.id).toBe("overdue");
  // Two due the same day: the first in the list. One with no amount can be
  // next, and an empty paid day set by hand reads unpaid.
  expect(ids([payment("b", { dueAt: "2027-06-01" }), payment("a", { dueAt: "2027-06-01", amountCents: 100 })])).toEqual(["b", "a"]);
  expect(nextPayment([payment("b", { paidAt: "" })])?.id).toBe("b");
  // A due day that isn't one is undated.
  expect(ids([payment("odd", { dueAt: "soon" }), payment("dated", { dueAt: "2027-06-01" })])).toEqual(["dated", "odd"]);
});

plainTest("what is paid, what is left of one total, and whether the payments add up to it", () => {
  const cases: [string, BookingMoney, { paid: number; due: number; over: number; unpriced: number; gap?: { cents: number; unpriced: number }; lines: string[] }][] = [
    ["no payments", total([]), { paid: 0, due: 280_000, over: 0, unpriced: 0, lines: ["Balance: $2,800."] }],
    [
      "no payments, a credit",
      total([], { creditCents: 30_000 }),
      { paid: 0, due: 250_000, over: 0, unpriced: 0, lines: ["Balance: $2,500."] },
    ],
    [
      "the retainer paid, the rest to come",
      total([retainer({ amountCents: 84_000, ...PAID }), payment("a", { amountCents: 98_000 }), payment("b", { amountCents: 98_000 })]),
      {
        paid: 84_000, due: 196_000, over: 0, unpriced: 0, gap: { cents: 0, unpriced: 0 },
        lines: ["Balance: $1,960.", "The payments add up to the total."],
      },
    ],
    [
      "an unpaid payment with no amount",
      total([retainer({ amountCents: 84_000, ...PAID }), payment("a")]),
      {
        paid: 84_000, due: 196_000, over: 0, unpriced: 0, gap: { cents: 196_000, unpriced: 1 },
        lines: ["Balance: $1,960.", "1 payment has no amount yet."],
      },
    ],
    [
      "one paid with no amount",
      total([retainer(PAID)]),
      {
        paid: 0, due: 280_000, over: 0, unpriced: 1, gap: { cents: 280_000, unpriced: 1 },
        lines: ["Balance: $2,800.", "1 paid payment has no amount, so this may be too high.", "1 payment has no amount yet."],
      },
    ],
    [
      "two paid with no amount",
      total([retainer(PAID), payment("a", PAID)]),
      {
        paid: 0, due: 280_000, over: 0, unpriced: 2, gap: { cents: 280_000, unpriced: 2 },
        lines: ["Balance: $2,800.", "2 paid payments have no amount, so this may be too high.", "2 payments have no amount yet."],
      },
    ],
    [
      "paid over the total",
      total([retainer({ amountCents: 140_000, ...PAID }), payment("a", { amountCents: 160_000, ...PAID })]),
      {
        paid: 300_000, due: 0, over: 20_000, unpriced: 0, gap: { cents: -20_000, unpriced: 0 },
        lines: ["Paid in full.", "Paid $200 over the total.", "The payments come to $200 more than the total."],
      },
    ],
    [
      "paid in full with a credit",
      total([retainer({ amountCents: 250_000, ...PAID })], { creditCents: 30_000 }),
      {
        paid: 250_000, due: 0, over: 0, unpriced: 0, gap: { cents: 0, unpriced: 0 },
        lines: ["Paid in full.", "The payments add up to the total after the credit."],
      },
    ],
    [
      "short of the total",
      total([retainer({ amountCents: 260_000 })]),
      {
        paid: 0, due: 280_000, over: 0, unpriced: 0, gap: { cents: 20_000, unpriced: 0 },
        lines: ["Balance: $2,800.", "The payments come to $200 less than the total."],
      },
    ],
    [
      "a credit over the total, left by a join",
      total([payment("a", { amountCents: 10_000 })], { totalCents: 30_000, creditCents: 50_000 }),
      {
        paid: 0, due: 0, over: 0, unpriced: 0, gap: { cents: -10_000, unpriced: 0 },
        lines: ["Paid in full.", "The payments come to $100 more than the total after the credit."],
      },
    ],
    [
      "two due the same day, one of them paid",
      total([payment("a", { amountCents: 100_000, dueAt: "2027-06-01", ...PAID }), payment("b", { amountCents: 180_000, dueAt: "2027-06-01" })]),
      {
        paid: 100_000, due: 180_000, over: 0, unpriced: 0, gap: { cents: 0, unpriced: 0 },
        lines: ["Balance: $1,800.", "The payments add up to the total."],
      },
    ],
  ];
  for (const [what, money, want] of cases) {
    expect(paidCents(money.payments), what).toBe(want.paid);
    expect(paidUnpriced(money.payments), what).toBe(want.unpriced);
    expect(balance(money), what).toEqual({ dueCents: want.due, overCents: want.over, unpriced: want.unpriced });
    expect(scheduleGap(money), what).toEqual(want.gap);
    expect(totalLines(money), what).toEqual(want.lines);
  }
  // Only on one total, with the total set.
  for (const money of [
    undefined,
    { payments: [retainer({ amountCents: 84_000 })] },
    { payments: [retainer({ amountCents: 84_000 })], totalCents: 280_000 },
    { payments: [retainer({ amountCents: 84_000 })], totalCents: 280_000, plan: "per-session" as const },
    { payments: [retainer({ amountCents: 84_000 })], plan: "total" as const },
  ]) {
    expect(balance(money)).toBeUndefined();
    expect(scheduleGap(money)).toBeUndefined();
    expect(totalLines(money)).toEqual([]);
  }
});

// ── What a booking holds ──

// Each column that keeps a booking, alone (booking_holds_money's list).
const ALONE: [string, BookingMoney][] = [
  ["contract", { payments: [], contractUrl: "https://sq.example/c", contractAddedAt: at(ADDED) }],
  ["payments", { payments: [payment("a")] }],
  ["plan", { payments: [], plan: "per-session" }],
  ["package", { payments: [], packageName: "Silver" }],
  ["total", { payments: [], totalCents: 280_000 }],
  ["credit", { payments: [], creditCents: 30_000 }],
];
const EVERYTHING: BookingMoney = Object.assign({}, ...ALONE.map(([, money]) => money), { payments: [payment("a")] });

plainTest("a booking holds money with any one part of it alone, and none with a credit's note alone", () => {
  for (const [part, money] of ALONE) {
    expect(moneyParts(money), part).toEqual([part]);
    expect(holdsMoney(money), part).toBe(true);
    // It can't be regrouped in the portal, whatever its sessions are.
    expect(groupableBooking([{ status: "in-conversation" }], money), part).toBe(false);
  }
  for (const money of [undefined, { payments: [] }, { payments: [], creditNote: "A thank-you" }]) {
    expect(holdsMoney(money)).toBe(false);
    expect(groupableBooking([{ status: "in-conversation" }], money)).toBe(true);
  }
  expect(groupableBooking([], { payments: [] })).toBe(false);
});

plainTest("the lines about a booking's money name only what it holds", () => {
  const label = "Lane wedding";
  const [contract, payments, , pkg, sum] = ALONE.map(([, money]) => money);
  const both = { ...contract, ...payments, contractUrl: contract.contractUrl };
  const terms = { ...pkg, totalCents: sum.totalCents };

  expect(moneyStaysLine(both, label)).toBe("The booking's contract and payments stay with Lane wedding.");
  expect(moneyStaysLine(payments, label)).toBe("The booking's payments stay with Lane wedding.");
  expect(moneyStaysLine(contract, label)).toBe("The booking's contract stays with Lane wedding.");
  expect(moneyStaysLine({ payments: [] }, label)).toBe("");

  expect(lastSessionLine(terms, label)).toBe(
    "That's the booking's last session, and Lane wedding still holds a package and a total. Clear those first.",
  );
  expect(lastSessionLine(contract, label)).toBe(
    "That's the booking's last session, and Lane wedding still holds a contract. Clear that first.",
  );
  expect(lastSessionLine(payments, label)).toBe(
    "That's the booking's last session, and Lane wedding still holds payments. Clear those first.",
  );
  expect(lastSessionLine(undefined, label)).toBe("");

  expect(bookingEndsLine(label, { notes: true, money: EVERYTHING })).toBe(
    "Lane wedding ends with it. That deletes its notes, contract link, payment records, plan, package, total and credit.",
  );
  expect(bookingEndsLine(label, { notes: false, money: payments })).toBe(
    "Lane wedding ends with it. That deletes its payment records.",
  );
  // With notes alone, or nothing, the words a booking without money has.
  expect(bookingEndsLine(label, { notes: true, money: { payments: [] } })).toBe(
    "Lane wedding ends with it. Its notes are deleted.",
  );
  expect(bookingEndsLine(label, { notes: false })).toBe("Lane wedding ends with it.");
});

plainTest("two bookings' terms clash on the first both hold, and on two different plans", () => {
  const of = (over: Partial<BookingMoney>): BookingMoney => ({ payments: [], ...over });
  expect(termsClash(EVERYTHING, EVERYTHING)).toBe("package");
  expect(termsClash(of({ totalCents: 1, creditCents: 1 }), of({ totalCents: 2, creditCents: 2 }))).toBe("total");
  expect(termsClash(of({ creditCents: 1 }), of({ creditCents: 1 }))).toBe("credit");
  expect(termsClash(of({ plan: "total" }), of({ plan: "per-session" }))).toBe("plan");
  expect(termsClash(of({ plan: "total" }), of({ plan: "total" }))).toBeUndefined();
  expect(termsClash(of({ plan: "total", totalCents: 1 }), of({ packageName: "Silver" }))).toBeUndefined();
  expect(termsClash(undefined, EVERYTHING)).toBeUndefined();
  expect(BOOKING_REFUSAL.bothTerms("total")).toBe("Both bookings have a total. Clear it on one of them first.");
  expect(BOOKING_REFUSAL.paymentsFull).toBe("A booking holds up to 24 payments.");
});

// ── Whose contract and retainer a session reads ──

const COUPLE = { clientName: "Avery Lane", email: "avery@example.com", partnerEmail: "sam@example.com" };
const WEDDING = { serviceType: "weddings", eventDate: "2027-10-09" };
const ENGAGEMENT = { serviceType: "engagements-couples", eventDate: "2027-04-10" };
const PORTRAIT = { serviceType: "portraiture", eventDate: "2025-06-01" };
const CONTRACT = { type: "contract", uploadedBy: "julian" };
const INVOICE = { type: "invoice", uploadedBy: "julian" };
const LEADS = ["new-inquiry", "responded", "in-conversation", "proposal-sent"];

const session = (id: string, over: Partial<BookingSession> = {}): BookingSession => ({
  id,
  ...COUPLE,
  createdAt: at("2026-12-01"),
  ...over,
});
const wedding = (over: Partial<BookingSession> = {}) => session("w", { ...WEDDING, ...over });
const engagement = (over: Partial<BookingSession> = {}) => session("e", { ...ENGAGEMENT, ...over });
// A one-off finished before the booking was made, on its own contract.
const portrait = (over: Partial<BookingSession> = {}) =>
  session("p", { ...PORTRAIT, status: "complete", documents: [CONTRACT, { ...INVOICE, paidAt: "2025-05-01" }], ...over });

// The booking's contract, added on ADDED, and its retainer.
const paperwork = (over: Partial<BookingMoney> = {}): BookingMoney => ({
  contractUrl: "https://sq.example/c",
  contractAddedAt: at(ADDED),
  payments: [retainer()],
  ...over,
});
const retainerAlone = (over: Partial<BookingPayment> = {}): BookingMoney => ({ payments: [retainer(over)] });

const EMAILED = { "contract-deposit": "2026-12-06" };
const WELCOMED = { ...EMAILED, "booking-welcome": "2026-12-11" };

function viewOf(
  sessions: BookingSession[],
  money: BookingMoney | undefined,
  sent: Record<string, Record<string, string>> = {},
): BookingView {
  const ordered = sessionOrder(sessions);
  return {
    booking: { id: "booking", label: "Lane wedding", notes: "", createdAt: at("2026-12-01"), ...(money ? { money } : {}) },
    sessions: ordered,
    sent: new Map(ordered.map((s) => [s.id, new Map(Object.entries(sent[s.id] ?? {}))])),
  };
}
const on = (view: BookingView, id: string): BookingSession => {
  const found = view.sessions.find((s) => s.id === id);
  if (!found) throw new Error(`No session ${id} in the booking.`);
  return found;
};
const paperOn = (view: BookingView, id: string | null) => bookingPaper(id ? on(view, id) : null, view);
const coveredOn = (view: BookingView, id: string | null) =>
  bookingCovered(id ? { id } : null, view.sessions, view.sent, view.booking);

plainTest("with no contract or retainer on the booking, a session reads its own, whatever else the booking holds", () => {
  const sessions = [wedding({ status: "contract-signed", documents: [CONTRACT] }), engagement({ status: "booked" })];
  const others: BookingMoney = { ...EVERYTHING, contractUrl: undefined, contractAddedAt: undefined };
  for (const money of [undefined, { payments: [] }, others]) {
    const view = viewOf(sessions, money);
    for (const id of ["w", "e", null]) expect(paperOn(view, id)).toBeUndefined();
    // Covered as a booking without money is: by the wedding's own contract.
    expect(coveredOn(view, "e")).toBe(true);
    expect(coveredOn(view, "w")).toBe(false);
    expect(coveredOn(view, null)).toBe(true);
    expect(welcomeMoves(on(view, "w"), view)).toEqual([]);
    const context = bookingStepContext(on(view, "e"), view);
    expect(context.paper).toBeUndefined();
    expect(context.nothingAdded).toBe(false);
  }
});

plainTest("both links on the booking: every session shares them until one brings its own contract", () => {
  const view = viewOf(
    [
      wedding({ status: "booked" }),
      engagement({ status: "proposal-sent" }),
      session("n", { serviceType: "newborn", status: "booked", documents: [CONTRACT] }),
      session("u", { serviceType: "newborn", status: "booked", documents: [{ type: "contract", uploadedBy: "client" }] }),
      session("x", { serviceType: "newborn", status: "archived", documents: [CONTRACT] }),
    ],
    paperwork(),
  );
  for (const id of ["w", "e", "u", null]) {
    expect(paperOn(view, id), String(id)).toEqual({
      contract: true,
      contractUrl: "https://sq.example/c",
      retainer: retainer(),
      sharing: ["e", "w", "u"],
      emailed: false,
      welcomed: false,
      confirmed: false,
      covered: false,
      running: true,
    });
  }
  // Its own contract keeps a session on its own steps, whatever its status.
  expect(paperOn(view, "n")).toBeUndefined();
  expect(paperOn(view, "x")).toBeUndefined();
  expect(coveredOn(view, "n")).toBe(false);
});

plainTest("a retainer alone: the contract on a session is the booking's, a finished one-off's only once the welcome went", () => {
  // A stored PDF on the wedding: in for both.
  let view = viewOf([wedding({ status: "booked", documents: [CONTRACT] }), engagement({ status: "booked" })], retainerAlone());
  for (const id of ["w", "e"]) expect(paperOn(view, id)).toMatchObject({ contract: true, holderId: "w", sharing: ["e", "w"] });
  expect(paperOn(view, "e")).not.toHaveProperty("contractUrl");
  // The wedding taken out: no contract is in.
  view = viewOf([engagement({ status: "booked" })], retainerAlone());
  expect(paperOn(view, "e")).toMatchObject({ contract: false, running: true });
  expect(paperOn(view, "e")).not.toHaveProperty("holderId");

  // A one-off finished years ago reads its own, and its contract isn't the
  // booking's; its own old emails count for nothing.
  view = viewOf([portrait(), wedding({ status: "proposal-sent" })], retainerAlone(), {
    p: { "contract-deposit": "2025-04-01", "booking-welcome": "2025-05-02" },
  });
  expect(paperOn(view, "p")).toBeUndefined();
  expect(paperOn(view, "w")).toMatchObject({ contract: false, emailed: false, confirmed: false, running: false, sharing: ["w"] });
  // The same with a new contract on the booking.
  view = viewOf([portrait(), wedding({ status: "proposal-sent" })], paperwork(), {
    p: { "contract-deposit": "2025-04-01", "booking-welcome": "2025-05-02" },
  });
  expect(paperOn(view, "p")).toBeUndefined();
  expect(paperOn(view, "w")).toMatchObject({ contract: true, emailed: false, confirmed: false, running: false });

  // Once the booking's own welcome went, a delivered session that holds the
  // contract still holds it for the booking.
  view = viewOf(
    [wedding({ status: "delivered", documents: [CONTRACT] }), engagement({ status: "booked" })],
    retainerAlone(PAID),
    { w: WELCOMED },
  );
  expect(paperOn(view, "w")).toMatchObject({ contract: true, holderId: "w", confirmed: true, covered: true });
  expect(paperOn(view, "e")).toMatchObject({ contract: true, holderId: "w", covered: true });
  // Of two holders, the one below Delivered; else the last in order.
  const holders = (status: string) =>
    paperOn(
      viewOf(
        [engagement({ status: "delivered", documents: [CONTRACT] }), wedding({ status, documents: [CONTRACT] })],
        retainerAlone(PAID),
        { w: WELCOMED },
      ),
      null,
    )?.holderId;
  expect(holders("planning")).toBe("w");
  expect(holders("complete")).toBe("w");
  // A closed session puts nothing in.
  for (const status of ["archived", "lost", "declined"]) {
    view = viewOf([wedding({ status, documents: [CONTRACT] }), engagement({ status: "booked" })], retainerAlone());
    expect(paperOn(view, "e")?.contract, status).toBe(false);
  }
});

plainTest("a send counts from any session sharing the paper, from the day the contract was added", () => {
  const paper = (sent: Record<string, Record<string, string>>, money = paperwork()) =>
    paperOn(viewOf([wedding({ status: "booked" }), engagement({ status: "booked" })], money, sent), "w");
  expect(paper({ e: EMAILED })).toMatchObject({ emailed: true, welcomed: false, confirmed: false });
  expect(paper({ e: WELCOMED })).toMatchObject({ emailed: true, welcomed: true, confirmed: true });
  // The day itself counts; the day before and an undated send don't.
  expect(paper({ e: { "contract-deposit": ADDED } })?.emailed).toBe(true);
  expect(paper({ e: { "contract-deposit": "2026-12-04" } })?.emailed).toBe(false);
  expect(paper({ e: { "contract-deposit": "" } })?.emailed).toBe(false);
  // A new address counts as added again.
  expect(paper({ w: EMAILED }, paperwork({ contractAddedAt: at("2026-12-15") }))?.emailed).toBe(false);
  // With no contract on the booking, the retainer's day.
  expect(paper({ w: EMAILED }, retainerAlone({ addedAt: at("2026-12-07") }))?.emailed).toBe(false);
  expect(paper({ w: EMAILED }, retainerAlone())?.emailed).toBe(true);
  // Not from a session with its own contract, nor one whose people differ.
  const apart = (over: Partial<BookingSession>) =>
    paperOn(viewOf([wedding({ status: "in-conversation" }), engagement({ status: "booked", ...over })], paperwork(), { e: WELCOMED }), "w");
  expect(apart({ documents: [CONTRACT] })).toMatchObject({ welcomed: false, running: false, sharing: ["w"] });
  expect(apart({ partnerEmail: "someone@example.com" })).toMatchObject({ welcomed: false, running: false, sharing: ["w"] });
});

plainTest("the paper is confirmed by its welcome, or by a session sharing it that is confirmed and under way", () => {
  const confirmed = (over: Partial<BookingSession>, sent: Record<string, Record<string, string>> = {}) =>
    paperOn(viewOf([wedding(over), engagement({ status: "booked" })], paperwork(), sent), "e")?.confirmed;
  expect(confirmed({ status: "booked" })).toBe(false);
  expect(confirmed({ status: "contract-signed" })).toBe(true);
  expect(confirmed({ status: "planning", statusHistory: [{ status: "contract-signed" }] })).toBe(true);
  expect(confirmed({ status: "planning", statusHistory: [{ status: "booked" }] })).toBe(false);
  expect(confirmed({ status: "planning" })).toBe(false);
  // Finished or closed, a session no longer says so; its welcome does.
  for (const status of ["delivered", "complete", "archived", "lost", "declined"]) {
    const signed = { status, statusHistory: [{ status: "contract-signed" }] };
    expect(confirmed(signed), status).toBe(false);
    expect(confirmed(signed, { w: WELCOMED }), status).toBe(true);
  }
});

plainTest("a session is under way from Booked up to Delivered", () => {
  const underway = CLIENT_STATUS_OPTIONS.map((o) => o.value).filter((s) => sessionUnderway(s));
  expect(underway).toEqual(["booked", "contract-signed", "planning", "scheduled", "shot", "editing"]);
  expect(sessionUnderway(undefined)).toBe(false);
});

plainTest("covered: the contract is in, the paper is confirmed and no retainer is unpaid", () => {
  const view = (money: BookingMoney, over: Partial<BookingSession> = {}, sent: Record<string, Record<string, string>> = {}) =>
    viewOf([wedding({ status: "booked", ...over }), engagement({ status: "booked" })], money, sent);
  const signed = { status: "contract-signed" };
  const cases: [string, BookingView, boolean][] = [
    ["the retainer paid, no welcome yet", view(paperwork({ payments: [retainer(PAID)] }), {}, { w: EMAILED }), false],
    ["welcomed, the retainer paid", view(paperwork({ payments: [retainer(PAID)] }), signed, { w: WELCOMED }), true],
    ["welcomed, the retainer unpaid", view(paperwork(), signed, { w: WELCOMED }), false],
    ["the contract alone, moved up from a booked one-off", view(paperwork({ payments: [] }), signed), true],
    ["the contract alone, nobody confirmed", view(paperwork({ payments: [] })), false],
    ["a paid retainer alone, a session added at Contract signed", view(retainerAlone(PAID), signed), false],
    ["a paid retainer, the contract on the wedding", view(retainerAlone(PAID), { ...signed, documents: [CONTRACT] }), true],
  ];
  for (const [what, v, covered] of cases) {
    expect(coveredOn(v, "e"), what).toBe(covered);
    // A session about to be added reads the same.
    expect(coveredOn(v, null), what).toBe(covered);
    expect(bookingStepContext(on(v, "e"), v).covered, what).toBe(covered);
  }
  // A finished one-off's own contract doesn't cover, though it did without
  // the booking's own paper.
  const finished = [portrait({ statusHistory: [{ status: "contract-signed" }] }), wedding({ status: "booked" })];
  const own = { p: { "booking-welcome": "2025-05-02" } };
  expect(coveredOn(viewOf(finished, paperwork(), own), "w")).toBe(false);
  expect(coveredOn(viewOf(finished, { payments: [] }, own), "w")).toBe(true);
  // One that reads its own contract isn't covered by the booking's.
  const kept = viewOf(
    [wedding(signed), engagement({ status: "booked", documents: [CONTRACT] })],
    paperwork({ payments: [retainer(PAID)] }),
    { w: WELCOMED },
  );
  expect(coveredOn(kept, "e")).toBe(false);
  expect(coveredOn(kept, null)).toBe(true);
});

plainTest("running: nothing while every session is a lead, then the first send or a session set to Booked", () => {
  for (const status of LEADS) {
    const leads = [wedding({ status }), engagement({ status })];
    expect(paperOn(viewOf(leads, paperwork()), "w"), status).toMatchObject({ contract: true, running: false });
    expect(paperOn(viewOf(leads, retainerAlone()), "w"), status).toMatchObject({ contract: false, running: false });
    expect(paperOn(viewOf(leads, paperwork(), { w: EMAILED }), "e")?.running, status).toBe(true);
    expect(paperOn(viewOf([wedding({ status: "booked" }), engagement({ status })], paperwork()), "e")?.running, status).toBe(true);
  }
  // A new lead on a booking whose sessions are done: it ran, so it still does.
  const done = viewOf([wedding({ status: "complete" }), engagement({ status: "new-inquiry" })], paperwork(), { w: WELCOMED });
  expect(paperOn(done, "e")?.running).toBe(true);
});

plainTest("nothing is added yet while the booking and its open sessions hold no contract or invoice of Julian's", () => {
  const of = (over: Partial<BookingSession>, money: BookingMoney = { payments: [] }) => {
    const view = viewOf([wedding({ status: "booked", ...over }), engagement({ status: "in-conversation" })], money);
    expect(bookingStepContext(on(view, "e"), view).nothingAdded).toBe(nothingAdded(on(view, "e"), view));
    return nothingAdded(on(view, "e"), view);
  };
  expect(of({})).toBe(true);
  expect(of({ documents: [{ type: "contract", uploadedBy: "client" }, { type: "proposal", uploadedBy: "julian" }] })).toBe(true);
  expect(of({ documents: [CONTRACT] })).toBe(false);
  expect(of({ documents: [INVOICE] })).toBe(false);
  // A closed session's, or one with other people on it, doesn't count.
  expect(of({ status: "complete", documents: [CONTRACT] })).toBe(true);
  expect(of({ partnerEmail: "someone@example.com", documents: [CONTRACT] })).toBe(true);
  // Terms and later payments alone aren't the contract or the retainer.
  expect(of({}, { payments: [payment("a")], plan: "total", totalCents: 280_000 })).toBe(true);
  expect(of({}, paperwork({ payments: [] }))).toBe(false);
  expect(of({}, retainerAlone())).toBe(false);
});

plainTest("a step's context carries the booking's money, its paper, the package that includes the session and where the review waits", () => {
  const money = paperwork({ payments: [retainer(PAID)], creditNote: "A thank-you" });
  const view = viewOf(
    [wedding({ status: "planning" }), engagement({ status: "delivered", includedIn: " Premium " })],
    money,
    { w: WELCOMED },
  );
  const e = bookingStepContext(on(view, "e"), view);
  expect(e).toMatchObject({ money, paper: paperOn(view, "e"), includedIn: "Premium", nothingAdded: false });
  expect(retainerOf(e.money)?.paidAt).toBe(PAID.paidAt);
  // The wedding is still ahead, so the review waits on it.
  expect(e.review).toMatchObject({ session: false, waitsHere: false });
  const w = bookingStepContext(on(view, "w"), view);
  expect(w.review).toMatchObject({ session: false, waitsHere: true });
  expect(w).not.toHaveProperty("includedIn");
  expect(bookingStepContext(on(viewOf([wedding()], undefined), "w"), viewOf([wedding()], undefined))).not.toHaveProperty("money");
});

plainTest("the welcome moves the other live sessions sharing the paper at Booked or later, and no lead", () => {
  const others = [
    session("booked", { status: "booked" }),
    session("unpaid", { status: "booked", documents: [INVOICE] }),
    session("planning", { status: "planning" }),
    session("complete", { status: "complete" }),
    session("own", { status: "booked", documents: [CONTRACT] }),
    session("people", { status: "booked", partnerEmail: "someone@example.com" }),
    ...LEADS.map((status) => session(status, { status })),
    ...["archived", "lost", "declined"].map((status) => session(status, { status })),
  ];
  const sessions = [wedding({ status: "booked" }), ...others];
  const view = viewOf(sessions, paperwork({ payments: [retainer(PAID)] }), { w: EMAILED });
  expect(welcomeMoves(on(view, "w"), view).sort()).toEqual(["booked", "complete", "planning", "unpaid"]);
  // From a session with its own contract, or a booking without a contract
  // or retainer, it moves no other.
  expect(welcomeMoves(on(view, "own"), view)).toEqual([]);
  const bare = viewOf(sessions, { payments: [payment("a")], totalCents: 280_000 });
  expect(welcomeMoves(on(bare, "w"), bare)).toEqual([]);
  // The note on each moved session isn't read as that session's own send.
  const note = BOOKING_NOTE.welcomedOn("Wedding on 10/9/2027");
  expect(note).toBe("Booking welcome sent on Wedding on 10/9/2027");
  expect(sentTemplates([], [{ note, changedAt: at("2026-12-11") }]).size).toBe(0);
  expect(BOOKING_NOTE.movedUp("Lane wedding", "Retainer invoice")).toBe("Moved to Lane wedding: Retainer invoice.");
});

plainTest("the client's date is still reserved past Booked while the booking's own paper is open", () => {
  const TODAY = "2026-12-21";
  const reserving = (over: Partial<BookingSession>, money: BookingMoney, sent: Record<string, Record<string, string>> = {}) => {
    const view = viewOf([wedding(over), engagement({ status: "booked" })], money, sent);
    const w = on(view, "w");
    return stillReserving(w, view.sent.get("w")!.has("booking-welcome"), TODAY, bookingPaper(w, view));
  };
  const planning = { status: "planning", statusHistory: [{ status: "booked" }, { status: "planning" }] };
  expect(reserving(planning, paperwork())).toBe(true);
  expect(reserving({ ...planning, status: "scheduled" }, paperwork())).toBe(true);
  // The retainer's paid day, or the welcome from another session, ends it;
  // the session's own paid invoice doesn't.
  expect(reserving(planning, paperwork({ payments: [retainer(PAID)] }))).toBe(false);
  expect(reserving(planning, paperwork(), { e: WELCOMED })).toBe(false);
  expect(reserving({ ...planning, documents: [{ ...INVOICE, paidAt: "2026-12-10" }] }, paperwork())).toBe(true);
  // A retainer alone on a project never booked is something else.
  expect(reserving({ status: "planning" }, retainerAlone())).toBe(false);
  expect(reserving(planning, retainerAlone())).toBe(true);
  // A lead goes by a contract of its own, never the booking's.
  expect(reserving({ status: "in-conversation" }, paperwork())).toBe(false);
  expect(reserving({ status: "in-conversation", documents: [CONTRACT] }, retainerAlone())).toBe(true);
  // Without a paper, as on a one-off.
  expect(bookingConfirmed({ status: "contract-signed" }, false)).toBe(true);
  expect(bookingConfirmed({ status: "booked" }, false)).toBe(false);
});

plainTest("taking a session out: when the booking ends, and when its contract goes with the session", () => {
  const noted = (notes: string, money?: BookingMoney) => ({ notes, money });
  expect(endsOneFewer(1, noted("Kept."))).toBe(true);
  expect(endsOneFewer(2, noted("  "))).toBe(true);
  expect(endsOneFewer(2, noted("", { payments: [] }))).toBe(true);
  expect(endsOneFewer(2, noted("Kept."))).toBe(false);
  for (const [name, money] of ALONE) expect(endsOneFewer(2, noted("", money)), name).toBe(false);
  expect(endsOneFewer(3, noted(""))).toBe(false);

  const held = { status: "booked", documents: [CONTRACT] };
  const leaves = (sessions: BookingSession[], money: BookingMoney) => {
    const view = viewOf(sessions, money);
    return view.sessions.filter((s) => contractLeaves(s, view)).map((s) => s.id);
  };
  // The booking holds the retainer alone, and the wedding the contract.
  expect(leaves([wedding(held), engagement({ status: "booked" })], retainerAlone())).toEqual(["w"]);
  // A link on the booking stays with it, and so does another session's own.
  expect(leaves([wedding(held), engagement({ status: "booked" })], paperwork())).toEqual([]);
  expect(leaves([wedding(held), engagement(held)], retainerAlone())).toEqual([]);
  // With no contract or retainer on the booking, nothing reads another's.
  expect(leaves([wedding(held), engagement({ status: "booked" })], { payments: [payment("a")] })).toEqual([]);
});

plainTest("a session added beside a one-off's own contract reads the retainer moved up as paid", () => {
  const booked = wedding({ status: "contract-signed", documents: [CONTRACT] });
  const view = viewOf([booked, engagement({ status: "booked" })], paperwork({ payments: [retainer(PAID)] }));
  expect(paperOn(view, "w")).toBeUndefined();
  expect(paperOn(view, "e")?.retainer?.paidAt).toBe(PAID.paidAt);
});

// ── The route ──

const ROUTE = "/api/admin/booking";
const post = (request: APIRequestContext, data: Record<string, unknown>) => request.post(ROUTE, { data });
const link = (path: string) => `https://links.example.com/${path}`;
const STORED = "https://abc123.private.blob.vercel-storage.com/client-uploads/contract.pdf";

// An answer as its status and its words.
async function answer(res: APIResponse): Promise<[number, string | undefined]> {
  return [res.status(), ((await res.json()) as { error?: string }).error];
}

// Posts an action that must be taken.
async function taken(request: APIRequestContext, data: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await post(request, data);
  expect(res.status(), `${JSON.stringify(data)}: ${await res.text()}`).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}

const moneyOf = async (id: string): Promise<MoneyColumns> => {
  const money = await readBookingMoney(id);
  if (!money) throw new Error(`There is no test booking ${id}.`);
  return money;
};

// A label no other test or run uses.
let labelSeq = 0;
const stamp = (tag: string) => `E2E money ${tag} ${Date.now()}-${++labelSeq}`;

// Julian's entry on a session's links.
const entry = (id: string, type: string, more: Record<string, string> = {}) => ({
  id,
  type,
  label: type,
  url: link(id),
  uploadedBy: "julian",
  uploadedAt: "2026-11-02T15:00:00.000Z",
  ...more,
});
const entriesOf = async (id: string) =>
  ((await readProject(id, "documents")) as { documents: { id: string }[] }).documents.map((d) => d.id);
const notesOf = async (id: string) =>
  ((await readProject(id, "status_history")) as { status_history: { note?: string }[] | null }).status_history?.map(
    (h) => h.note ?? "",
  ) ?? [];
const statusOf = async (id: string) => (await readProject(id, "status")).status;

// Every money action, well formed.
const everyAction = (bookingId: string) => [
  { action: "contract", bookingId, url: link("contract") },
  { action: "payment-add", bookingId, kind: "payment" },
  { action: "payment-edit", bookingId, paymentId: "p1", label: "Second payment" },
  { action: "payment-remove", bookingId, paymentId: "p1" },
  { action: "terms", bookingId, plan: "total" },
  { action: "method", bookingId, method: "zelle" },
  { action: "move-paper", bookingId, projectId: randomUUID(), documentId: "d1", as: "contract" },
];

test("the booking route's money actions: signed out it's 401, and malformed it's 400", async ({ keyless, adminRequest }) => {
  const bookingId = randomUUID();
  for (const data of everyAction(bookingId)) {
    expect((await keyless.post(ROUTE, { data })).status(), data.action).toBe(401);
  }
  for (const data of [
    { action: "contract", bookingId },
    { action: "payment-add", bookingId, kind: "deposit" },
    { action: "payment-add", bookingId, kind: "payment", label: "l".repeat(81) },
    { action: "payment-add", bookingId, kind: "payment", due: "June 1" },
    { action: "payment-edit", bookingId, label: "Second payment" },
    { action: "payment-edit", bookingId, paymentId: "p1", paid: true },
    { action: "terms", bookingId, plan: "monthly" },
    { action: "terms", bookingId, package: "p".repeat(201) },
    { action: "terms", bookingId, note: "n".repeat(501) },
    { action: "method", bookingId, method: "barter" },
    { action: "method", bookingId },
    { action: "move-paper", bookingId, projectId: randomUUID(), documentId: "d1", as: "gallery" },
  ]) {
    expect((await post(adminRequest, data)).status(), JSON.stringify(data).slice(0, 90)).toBe(400);
  }
});

test.describe("the booking route on a booking's contract and payments", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("a booking id that isn't one, and one no booking has, answer 404 to every action", async ({ adminRequest }) => {
    for (const bookingId of ["not-a-booking", randomUUID()]) {
      for (const data of everyAction(bookingId)) {
        const [status, words] = await answer(await post(adminRequest, data));
        expect(status, `${data.action} on ${bookingId}`).toBe(404);
        expect(words, data.action).toBe(
          data.action === "payment-edit" || data.action === "payment-remove" ? BOOKING_REFUSAL.paymentGone : BOOKING_REFUSAL.gone,
        );
      }
    }
  });

  test("each column alone reads as money in SQL as it does in the code", async () => {
    const columns: [keyof BookingMoney, Partial<MoneyColumns>, unknown][] = [
      ["contractUrl", { contract_url: link("contract") }, link("contract")],
      ["payments", { payments: [payment("a")] }, [payment("a")]],
      ["plan", { plan: "per-session" }, "per-session"],
      ["packageName", { package_name: "Silver" }, "Silver"],
      ["totalCents", { total_cents: 1 }, 1],
      ["creditCents", { credit_cents: 1 }, 1],
    ];
    const holds = (row: Partial<MoneyColumns>) =>
      callBookingFunction("booking_holds_money", { b: { id: randomUUID(), payments: [], ...row } });
    expect(await holds({})).toBe(false);
    expect(holdsMoney({ payments: [] })).toBe(false);
    for (const [key, row, value] of columns) {
      expect(await holds(row), key).toBe(true);
      expect(holdsMoney({ payments: [], [key]: value }), key).toBe(true);
    }
  });

  test("the contract: a web address is saved with the day it was added and removed again; anything else is refused", async ({
    adminRequest,
  }) => {
    const b = await engagementAndWedding(adminRequest, "money link", { label: stamp("link") });
    const contract = (url: string | null) => post(adminRequest, { action: "contract", bookingId: b.id, url });
    for (const url of ["", "  ", "square.link/u/abc", "javascript:alert(1)", "ftp://links.example.com/c"]) {
      expect(await answer(await contract(url)), url).toEqual([422, "Enter the full link, starting with https://"]);
    }
    for (const url of [
      STORED,
      `${STORED}?download=1`,
      `${STORED}#page=2`,
      STORED.replace("https:", "http:"),
      STORED.replace(".com/", ".com:8443/"),
      STORED.replace(".private.", ".public."),
      STORED.replace(".com/", ".com./"),
      `https://example.com${fileHref(b.wedding.id, STORED)}`,
    ]) {
      expect(await answer(await contract(url)), url).toEqual([422, "Add a stored PDF to a session's links."]);
    }
    expect(await moneyOf(b.id)).toMatchObject({ contract_url: null, contract_added_at: null });

    for (const url of ["https://square.link/u/abc", "https://app.squareup.com/pay-invoice/invtmp:5ea"]) {
      expect((await contract(` ${url} `)).status(), url).toBe(200);
      expect((await moneyOf(b.id)).contract_url).toBe(url);
    }
    expect((await moneyOf(b.id)).contract_added_at).not.toBeNull();
    // Nothing is noted on the sessions: the booking's row is the record.
    expect((await notesOf(b.wedding.id)).join(" ")).not.toContain("contract");
    expect((await contract(null)).status()).toBe(200);
    expect(await moneyOf(b.id)).toMatchObject({ contract_url: null, contract_added_at: null });
  });

  test("an amount is saved as typed or refused in its words, on a payment, the total and the credit", async ({ adminRequest }) => {
    const b = await engagementAndWedding(adminRequest, "money amounts", { label: stamp("amounts") });
    const added = await taken(adminRequest, { action: "payment-add", bookingId: b.id, kind: "payment", amount: "$1,400" });
    const paymentId = String(added.paymentId);
    const edit = (amount: string | null) => post(adminRequest, { action: "payment-edit", bookingId: b.id, paymentId, amount });
    const amountOf = async () => (await moneyOf(b.id)).payments[0].amountCents;
    expect(await amountOf()).toBe(140_000);
    for (const [typed, cents] of [
      ["1,400.50", 140_050],
      ["1400.5", 140_050],
      ["$ 1,400", 140_000],
      ["1000000", CENTS_MAX],
    ] as const) {
      expect((await edit(typed)).status(), typed).toBe(200);
      expect(await amountOf(), typed).toBe(cents);
    }
    const FORMAT = "Enter an amount like $1,400 or $1,400.50.";
    for (const typed of ["-5", "abc", "0", "1,40", "1.005", "1.4k"]) {
      expect(await answer(await edit(typed)), typed).toEqual([422, FORMAT]);
      expect(await answer(await post(adminRequest, { action: "terms", bookingId: b.id, total: typed })), typed).toEqual([422, FORMAT]);
      expect(await answer(await post(adminRequest, { action: "terms", bookingId: b.id, credit: typed })), typed).toEqual([422, FORMAT]);
    }
    const add = { action: "payment-add", bookingId: b.id, kind: "payment", amount: "1000000.01" };
    expect(await answer(await post(adminRequest, add))).toEqual([422, "That's over $1,000,000. Check the amount."]);
    expect(await amountOf()).toBe(CENTS_MAX);
    expect(await moneyOf(b.id)).toMatchObject({ total_cents: null, credit_cents: null });
    // An empty box is no amount.
    for (const empty of ["  ", null]) {
      expect((await edit("5")).status()).toBe(200);
      expect((await edit(empty)).status()).toBe(200);
      expect(await amountOf()).toBeUndefined();
    }
  });

  test("a payment is added, changed only where it's told to, and removed", async ({ adminRequest }) => {
    const b = await engagementAndWedding(adminRequest, "money payment", { label: stamp("payment") });
    const { paymentId } = await taken(adminRequest, {
      action: "payment-add",
      bookingId: b.id,
      kind: "payment",
      label: "",
      amount: "980",
      due: "2027-09-01",
      link: link("second"),
    });
    const first = (await moneyOf(b.id)).payments[0];
    // With no name given, it takes its kind's.
    expect(first).toMatchObject({ id: paymentId, kind: "payment", label: "Payment", amountCents: 98_000, dueAt: "2027-09-01", url: link("second") });
    expect(first.paidAt).toBeUndefined();

    const edit = (changes: Record<string, unknown>) => post(adminRequest, { action: "payment-edit", bookingId: b.id, paymentId, ...changes });
    expect((await edit({ paid: "2026-12-10" })).status()).toBe(200);
    expect((await edit({ label: "Second payment" })).status()).toBe(200);
    expect((await moneyOf(b.id)).payments).toEqual([{ ...first, label: "Second payment", paidAt: "2026-12-10" }]);
    expect((await edit({ amount: null, due: null, link: null, paid: null, label: "" })).status()).toBe(200);
    expect((await moneyOf(b.id)).payments).toEqual([{ id: paymentId, kind: "payment", label: "Payment", addedAt: first.addedAt }]);
    // A link is checked as the contract's is.
    expect(await answer(await edit({ link: "square" }))).toEqual([422, BOOKING_REFUSAL.notALink]);
    expect(await answer(await edit({ link: STORED }))).toEqual([422, BOOKING_REFUSAL.storedFile]);
    expect(await answer(await post(adminRequest, { action: "payment-add", bookingId: b.id, kind: "payment", link: STORED }))).toEqual([
      422,
      BOOKING_REFUSAL.storedFile,
    ]);

    // Removed in one tab, then changed or removed again in another: nothing
    // comes back.
    await taken(adminRequest, { action: "payment-remove", bookingId: b.id, paymentId });
    const gone = [404, "That payment isn't on the booking any more. Reload the page."];
    expect(await answer(await edit({ label: "Back again" }))).toEqual(gone);
    expect(await answer(await edit({ label: "" }))).toEqual(gone);
    expect(await answer(await post(adminRequest, { action: "payment-remove", bookingId: b.id, paymentId }))).toEqual(gone);
    expect((await moneyOf(b.id)).payments).toEqual([]);
  });

  test("a booking takes one retainer and up to 24 payments", async ({ adminRequest }) => {
    const b = await engagementAndWedding(adminRequest, "money retainer", { label: stamp("retainer") });
    const add = (kind: string) => post(adminRequest, { action: "payment-add", bookingId: b.id, kind });
    expect((await add("payment")).status()).toBe(200);
    // Two added at once: one is saved, and the other refused.
    const answers = await Promise.all((await Promise.all([add("retainer"), add("retainer")])).map(answer));
    expect(answers.map(([status]) => status).sort()).toEqual([200, 422]);
    expect(answers.find(([status]) => status === 422)?.[1]).toBe(
      "This booking has a retainer already. Edit that one, or add this as a payment.",
    );
    const { payments } = await moneyOf(b.id);
    expect(payments.map((p) => p.kind).sort()).toEqual(["payment", "retainer"]);
    expect(payments.map((p) => p.label).sort()).toEqual(["Payment", "Retainer"]);

    // Another payment can't become a second one.
    const paymentId = payments.find((p) => p.kind === "payment")!.id;
    const become = await post(adminRequest, { action: "payment-edit", bookingId: b.id, paymentId, kind: "retainer" });
    expect(await answer(become)).toEqual([422, "This booking has a retainer already."]);

    await bookingMoney(b.id, { payments: Array.from({ length: 24 }, (_, i) => payment(`p${i}`)) });
    expect(await answer(await add("payment"))).toEqual([422, "A booking holds up to 24 payments."]);
    await patchProject(b.wedding.id, { documents: [entry("i1", "invoice")] });
    const move = { action: "move-paper", bookingId: b.id, projectId: b.wedding.id, documentId: "i1", as: "payment" };
    expect(await answer(await post(adminRequest, move))).toEqual([422, "A booking holds up to 24 payments."]);
    expect(await entriesOf(b.wedding.id)).toEqual(["i1"]);
    expect((await moneyOf(b.id)).payments).toHaveLength(24);
  });

  test("the terms: a credit over the total is refused, a note needs its credit, and a plan saves whatever a merge left", async ({
    adminRequest,
  }) => {
    const b = await engagementAndWedding(adminRequest, "money terms", { label: stamp("terms") });
    const terms = (changes: Record<string, unknown>) => post(adminRequest, { action: "terms", bookingId: b.id, ...changes });
    expect((await terms({ plan: "total", package: " Silver ", total: "2,800", note: "The portrait" })).status()).toBe(200);
    expect(await moneyOf(b.id)).toMatchObject({
      plan: "total",
      package_name: "Silver",
      total_cents: 280_000,
      credit_cents: null,
      credit_note: null,
    });
    expect(await answer(await terms({ credit: "2,800.01" }))).toEqual([422, "The credit is more than the total."]);
    expect((await terms({ credit: "250", note: "The portrait" })).status()).toBe(200);
    expect(await answer(await terms({ total: "200" }))).toEqual([422, "The credit is more than the total."]);
    expect(await moneyOf(b.id)).toMatchObject({ total_cents: 280_000, credit_cents: 25_000, credit_note: "The portrait" });

    // Left over the total by a merge or by hand, the credit doesn't stop
    // another change.
    await bookingMoney(b.id, { credit_cents: 300_000 });
    expect((await terms({ plan: "per-session" })).status()).toBe(200);
    expect(await moneyOf(b.id)).toMatchObject({ plan: "per-session", credit_cents: 300_000 });
    expect((await terms({ plan: null, package: null, total: null, credit: null })).status()).toBe(200);
    expect(await moneyOf(b.id)).toMatchObject({
      plan: null,
      package_name: null,
      total_cents: null,
      credit_cents: null,
      credit_note: null,
    });
  });

  test("how they'll pay is set on every session at once, and cleared the same way", async ({ adminRequest }) => {
    const b = await engagementAndWedding(adminRequest, "money method", {
      label: stamp("method"),
      wedding: { payment_method: "cash" },
    });
    const methods = async () =>
      Promise.all([b.wedding, b.engagement].map(async (p) => (await readProject(p.id, "payment_method")).payment_method));
    await taken(adminRequest, { action: "method", bookingId: b.id, method: "zelle" });
    expect(await methods()).toEqual(["zelle", "zelle"]);
    await taken(adminRequest, { action: "method", bookingId: b.id, method: null });
    expect(await methods()).toEqual([null, null]);
  });

  test("a contract and an invoice move up with their days and leave the session; a stored file, a client's file and an entry gone don't", async ({
    adminRequest,
  }) => {
    const b = await engagementAndWedding(adminRequest, "money move", { label: stamp("move") });
    const long = "n".repeat(95);
    await patchProject(b.wedding.id, {
      documents: [
        entry("c1", "contract", { label: "Wedding contract" }),
        entry("c2", "contract", { url: STORED }),
        entry("c3", "contract"),
        entry("mine", "contract", { uploadedBy: "client" }),
        entry("i1", "invoice", { label: "Retainer invoice", dueAt: "2026-11-20", paidAt: "2026-11-18" }),
        entry("i2", "invoice", { label: long }),
        entry("i3", "invoice", { label: "l".repeat(80) }),
      ],
    });
    const move = (documentId: string, as: string, projectId = b.wedding.id) =>
      post(adminRequest, { action: "move-paper", bookingId: b.id, projectId, documentId, as });
    const linkGone = [404, "That link isn't on the session any more. Reload the page."];

    expect(await answer(await move("c2", "contract"))).toEqual([422, "Add a stored PDF to a session's links."]);
    for (const [documentId, as, projectId] of [
      ["mine", "contract"],
      ["removed", "contract"],
      ["c1", "payment"],
      ["i1", "contract"],
      ["c1", "contract", b.engagement.id],
    ]) {
      expect(await answer(await move(documentId!, as!, projectId)), `${documentId} as ${as}`).toEqual(linkGone);
    }
    expect(await entriesOf(b.wedding.id)).toEqual(["c1", "c2", "c3", "mine", "i1", "i2", "i3"]);
    expect(await moneyOf(b.id)).toMatchObject({ contract_url: null, payments: [] });

    expect((await move("c1", "contract")).status()).toBe(200);
    const money = await moneyOf(b.id);
    expect(money.contract_url).toBe(link("c1"));
    expect(new Date(money.contract_added_at!).toISOString()).toBe("2026-11-02T15:00:00.000Z");
    expect(await answer(await move("c3", "contract"))).toEqual([422, "The booking has a contract already. Remove it first."]);

    // Moved as a payment, then made the retainer: it keeps its link and days.
    expect((await move("i1", "payment")).status()).toBe(200);
    const moved = {
      id: "i1",
      kind: "payment",
      label: "Retainer invoice",
      url: link("i1"),
      dueAt: "2026-11-20",
      paidAt: "2026-11-18",
      addedAt: "2026-11-02T15:00:00.000Z",
    };
    expect((await moneyOf(b.id)).payments).toEqual([moved]);
    await taken(adminRequest, { action: "payment-edit", bookingId: b.id, paymentId: "i1", kind: "retainer" });
    expect((await moneyOf(b.id)).payments).toEqual([{ ...moved, kind: "retainer" }]);
    expect(await answer(await move("i2", "retainer"))).toEqual([
      422,
      "This booking has a retainer already. Edit that one, or add this as a payment.",
    ]);

    // A name longer than a payment's is cut to 80 characters.
    expect((await move("i2", "payment")).status()).toBe(200);
    expect((await move("i3", "payment")).status()).toBe(200);
    expect((await moneyOf(b.id)).payments.map((p) => p.label)).toEqual(["Retainer invoice", long.slice(0, 80), "l".repeat(80)]);
    const become = { action: "payment-edit", bookingId: b.id, paymentId: "i2", kind: "retainer" };
    expect(await answer(await post(adminRequest, become))).toEqual([422, "This booking has a retainer already."]);

    expect(await entriesOf(b.wedding.id)).toEqual(["c2", "c3", "mine"]);
    const notes = await notesOf(b.wedding.id);
    expect(notes).toContain(`Moved to ${b.label}: Wedding contract.`);
    expect(notes).toContain(`Moved to ${b.label}: Retainer invoice.`);
  });

  test("a payment's name: 80 characters are saved, and 81 refused", async ({ adminRequest }) => {
    const b = await engagementAndWedding(adminRequest, "money name", { label: stamp("name") });
    const add = (label: string) => post(adminRequest, { action: "payment-add", bookingId: b.id, kind: "payment", label });
    expect((await add("n".repeat(81))).status()).toBe(400);
    expect((await add("n".repeat(80))).status()).toBe(200);
    expect((await moneyOf(b.id)).payments.map((p) => p.label)).toEqual(["n".repeat(80)]);
  });

  test("the last session of a booking that holds money can't be taken out, and the refusal names what's there", async ({
    adminRequest,
  }) => {
    const b = await engagementAndWedding(adminRequest, "money leave", { label: stamp("leave") });
    await bookingMoney(b.id, { package_name: "Silver", total_cents: 280_000 });
    // Two sessions and no notes: with money, the booking stays with one.
    expect(await takeOut(adminRequest, b.engagement)).toBe(false);
    expect(await answer(await post(adminRequest, { action: "unlink", projectId: b.wedding.id }))).toEqual([
      422,
      `That's the booking's last session, and ${b.label} still holds a package and a total. Clear those first.`,
    ]);
    expect((await readProject(b.wedding.id, "bundle_id")).bundle_id).toBe(b.id);
    await taken(adminRequest, { action: "terms", bookingId: b.id, package: null, total: null });
    expect(await takeOut(adminRequest, b.wedding)).toBe(true);
    expect(await readBooking(b.id)).toBeNull();
  });

  test("two bookings that hold the same thing don't join, and nothing is written; otherwise each value comes from whichever has it", async ({
    adminRequest,
  }) => {
    const kept = await newProject(adminRequest, "Money merge wedding");
    const moving = await newProject(adminRequest, "Money merge engagement", {
      email: kept.email,
      serviceType: "engagements-couples",
      eventDate: shiftDay(studioToday(), { days: 90 }),
    });
    const into = await newBooking(adminRequest, [kept], stamp("merge into"));
    const from = await newBooking(adminRequest, [moving], stamp("merge from"));
    const NONE: MoneyColumns = {
      contract_url: null,
      contract_added_at: null,
      payments: [],
      plan: null,
      package_name: null,
      total_cents: null,
      credit_cents: null,
      credit_note: null,
    };
    const merge = () => post(adminRequest, { action: "merge", bookingId: into, fromBookingId: from });
    const contract = { contract_url: link("contract"), contract_added_at: "2026-12-05T17:00:00+00:00" };
    const cases: [string, Partial<MoneyColumns>, Partial<MoneyColumns>, string, unknown[]?][] = [
      ["contracts", contract, contract, "Both bookings have a contract. Remove one first."],
      ["retainers", { payments: [retainer()] }, { payments: [retainer()] }, "Both bookings have a retainer. Remove one first."],
      ["totals", { total_cents: 1 }, { total_cents: 2 }, "Both bookings have a total. Clear it on one of them first."],
      ["packages", { package_name: "A" }, { package_name: "B", total_cents: 2 }, "Both bookings have a package. Clear it on one of them first."],
      ["credits", { credit_cents: 1 }, { credit_cents: 2 }, "Both bookings have a credit. Clear it on one of them first."],
      ["plans", { plan: "total" }, { plan: "per-session" }, "The two bookings are paid in different ways. Clear one's plan first."],
      [
        "a link beside a session's contract and its booking's retainer",
        contract,
        { payments: [retainer()] },
        "Both bookings have a contract. Remove one first.",
        [entry("c1", "contract")],
      ],
    ];
    for (const [name, a, z, words, documents = []] of cases) {
      await bookingMoney(into, { ...NONE, ...a });
      await bookingMoney(from, { ...NONE, ...z });
      await patchProject(moving.id, { documents });
      const before = [await moneyOf(into), await moneyOf(from)];
      expect(await answer(await merge()), name).toEqual([422, words]);
      expect([await moneyOf(into), await moneyOf(from)], name).toEqual(before);
      expect((await readProject(moving.id, "bundle_id")).bundle_id, name).toBe(from);
    }

    await patchProject(moving.id, { documents: [] });
    await bookingMoney(into, { ...NONE, ...contract, plan: "total", payments: [payment("a")] });
    await bookingMoney(from, { ...NONE, plan: "total", payments: [retainer()], total_cents: 280_000, credit_cents: 25_000 });
    expect((await merge()).status()).toBe(200);
    const joined = await moneyOf(into);
    expect(joined).toMatchObject({ contract_url: contract.contract_url, plan: "total", total_cents: 280_000, credit_cents: 25_000 });
    expect(joined.payments).toEqual([payment("a"), retainer()]);
    expect(await readBooking(from)).toBeNull();
  });
});

// ── The panel ──

const details = (id: string) => `/admin/projects/${id}?tab=details`;
const panelOf = (page: Page) => page.locator("#booking-money");
const payments = (page: Page) => panelOf(page).getByRole("region", { name: "Payments", exact: true });
// The line after an action in one part of the panel.
const says = (part: ReturnType<Page["locator"]>, text: string) =>
  expect(part.getByRole("status").getByText(text, { exact: true })).toBeVisible();
const refuses = (part: ReturnType<Page["locator"]>, text: string) =>
  expect(part.getByRole("alert").getByText(text, { exact: true })).toBeVisible();

// Accepts the next confirm, and gives its question.
function confirming(page: Page): Promise<string> {
  return new Promise((resolve) => {
    page.once("dialog", (dialog) => {
      resolve(dialog.message());
      void dialog.accept();
    });
  });
}

test.describe("the panel's contract and payments", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("with a contract, a retainer and two named payments, no two buttons share a name", async ({ adminRequest, adminPage: page }) => {
    const b = await engagementAndWedding(adminRequest, "money names", {
      label: stamp("names"),
      wedding: { package: "Silver", documents: [entry("c1", "contract", { label: "Contract" }), entry("i1", "invoice", { label: "Invoice" })] },
      engagement: { documents: [entry("i2", "invoice", { label: "Invoice" })] },
    });
    await bookingMoney(b.id, {
      contract_url: link("contract"),
      payments: [retainer(), payment("p1", { label: "Second payment", ...PAID }), payment("p2", { label: "Final payment" })],
    });
    await page.goto(details(b.wedding.id));
    const panel = panelOf(page);
    await expect(panel.getByRole("heading", { name: "Contract and payments", level: 3 })).toBeVisible();
    await expect(
      panel.getByText("The client sees these at the top of their booking page as soon as you save. Nothing is emailed."),
    ).toBeVisible();
    const names = await panel
      .getByRole("button")
      .evaluateAll((all) => all.map((button) => button.getAttribute("aria-label") ?? button.textContent ?? ""));
    expect(new Set(names).size, names.join(" | ")).toBe(names.length);
    for (const name of [
      "Save contract",
      "Remove the contract",
      "Mark paid Retainer",
      "Mark unpaid Second payment",
      "Edit Final payment",
      "Remove Second payment",
      "Add payment",
      "Use Silver",
      "Save plan",
      "Save for every session",
      `Move to the booking Contract from ${b.wedding.session}`,
      `Move as a payment Invoice from ${b.wedding.session}`,
      `Move as a payment Invoice from ${b.engagement.session}`,
    ]) {
      await expect(panel.getByRole("button", { name, exact: true }), name).toHaveCount(1);
    }
    // With a retainer on the booking, an invoice moves as a payment alone.
    await expect(panel.getByRole("button", { name: /^Move as the retainer/ })).toHaveCount(0);
    await expect(payments(page).getByLabel("Kind").getByRole("option")).toHaveText(["Payment"]);
  });

  test("payments that share a name are numbered past a name already taken", async ({ adminRequest, adminPage: page }) => {
    const b = await engagementAndWedding(adminRequest, "money same names", { label: stamp("same names") });
    await bookingMoney(b.id, {
      payments: ["Payment", "Payment 2", "Payment"].map((label, i) => payment(`p${i}`, { label })),
    });
    await page.goto(details(b.wedding.id));
    for (const name of ["Edit Payment", "Edit Payment 2", "Edit Payment 3"]) {
      await expect(panelOf(page).getByRole("button", { name, exact: true }), name).toHaveCount(1);
    }
  });

  test("the contract: saved, refused in the route's words, and removed after asking", async ({ adminRequest, adminPage: page }) => {
    const b = await engagementAndWedding(adminRequest, "money contract form", { label: stamp("contract form") });
    await page.goto(details(b.wedding.id));
    const form = panelOf(page).getByRole("form", { name: "Contract" });
    const field = form.getByLabel("Contract link");
    const save = form.getByRole("button", { name: "Save contract" });
    await expect(form.getByText("Square's contract for the whole booking.")).toBeVisible();
    await expect(save).toBeDisabled();
    await field.fill("square.link/u/abc");
    await save.click();
    await refuses(form, "Enter the full link, starting with https://");
    await field.fill(STORED);
    await save.click();
    await refuses(form, "Add a stored PDF to a session's links.");
    await field.fill("https://square.link/u/abc");
    await save.click();
    await says(form, "Saved.");
    await expect(form.getByText(`Added ${formatHumanDate(studioToday())}`)).toBeVisible();
    await expect(save).toBeDisabled();
    // Emptying the field doesn't remove the contract: Remove does.
    await field.fill("");
    await expect(save).toBeDisabled();
    await field.fill("https://square.link/u/abc");

    const asked = confirming(page);
    await form.getByRole("button", { name: "Remove the contract" }).click();
    expect(await asked).toBe(`Remove the contract from ${b.label}? The client won't see it any more.`);
    await says(form, "Removed.");
    await expect(field).toHaveValue("");
    await expect(form.getByRole("button", { name: "Remove the contract" })).toHaveCount(0);
    expect(await moneyOf(b.id)).toMatchObject({ contract_url: null });
  });

  test("payments: added, edited, marked and removed, each with its line", async ({ adminRequest, adminPage: page }) => {
    const b = await engagementAndWedding(adminRequest, "money payments form", { label: stamp("payments form") });
    await page.goto(details(b.wedding.id));
    const part = payments(page);
    const add = part.getByRole("form", { name: "Add a payment" });
    const addButton = add.getByRole("button", { name: "Add payment" });
    await expect(add.getByLabel("Kind").getByRole("option")).toHaveText(["Retainer", "Payment"]);

    // An amount it can't read is refused under its box, which takes the cursor,
    // and nothing is sent. The cursor moves a frame after the words show, so
    // the test waits for it before it types elsewhere.
    for (const [typed, words] of [
      ["1.4k", "Enter an amount like $1,400 or $1,400.50."],
      ["1,000,000.01", "That's over $1,000,000. Check the amount."],
    ]) {
      await add.getByLabel("Amount (optional)").fill(typed);
      await addButton.click();
      await expect(add.getByText(words)).toBeVisible();
      await expect(add.getByLabel("Amount (optional)")).toBeFocused();
    }
    // A day half typed isn't dropped.
    await add.getByLabel("Amount (optional)").fill("$ 840");
    await dateBox(add, "Due (optional)").fill("0110");
    await addButton.click();
    await expect(add.getByText("Enter the full date, like 06/07/2027, or leave it blank.")).toBeVisible();
    expect((await moneyOf(b.id)).payments).toEqual([]);
    await dateBox(add, "Due (optional)").fill("01102027");
    await addButton.click();
    await says(add, "Added.");
    const row = (name: string) => part.getByRole("listitem").filter({ hasText: name });
    await expect(row("Retainer")).toContainText("$840");
    await expect(row("Retainer")).toContainText("Due January 10, 2027");
    await expect(row("Retainer")).toContainText("No link yet");
    // The form is ready for the next one, which can only be a payment now.
    await expect(add.getByLabel("Amount (optional)")).toHaveValue("");
    await expect(add.getByLabel("Kind")).toHaveValue("payment");
    await add.getByLabel("Shown as (optional)").fill("Second payment");
    await addButton.click();
    await expect(row("Second payment")).toContainText("No amount yet");
    await expect(row("Second payment")).toContainText("Not paid yet");

    // Edit posts what changed.
    await part.getByRole("button", { name: "Edit Second payment" }).click();
    const edit = part.getByRole("form", { name: "Edit Second payment" });
    await expect(edit.getByRole("button", { name: "Save payment" })).toBeDisabled();
    await expect(edit.getByLabel("Kind").getByRole("option")).toHaveText(["Payment"]);
    await edit.getByLabel("Amount (optional)").fill("1,960");
    await edit.getByLabel("Link (optional)").fill(link("second"));
    await dateBox(edit, "Paid on (optional)").fill("12102026");
    await edit.getByRole("button", { name: "Save payment" }).click();
    await says(part, "Saved.");
    await expect(edit).toHaveCount(0);
    await expect(row("Second payment")).toContainText("$1,960");
    await expect(row("Second payment")).toContainText("Paid December 10, 2026");
    await expect(row("Second payment").getByRole("link", { name: "Open the invoice" })).toHaveAttribute("href", link("second"));

    // Cancel leaves it as it was.
    await part.getByRole("button", { name: "Edit Second payment" }).click();
    await edit.getByLabel("Shown as (optional)").fill("Something else");
    await edit.getByRole("button", { name: "Cancel" }).click();
    await expect(edit).toHaveCount(0);

    await part.getByRole("button", { name: "Mark unpaid Second payment" }).click();
    await says(part, "Marked unpaid.");
    await part.getByRole("button", { name: "Mark paid Second payment" }).click();
    await says(part, "Marked paid.");
    await expect(row("Second payment")).toContainText("Paid ");

    const paid = confirming(page);
    await part.getByRole("button", { name: "Remove Second payment" }).click();
    expect(await paid).toBe(`Remove "Second payment" from ${b.label}? The record that it was paid goes with it.`);
    await says(part, "Removed.");
    await expect(row("Second payment")).toHaveCount(0);
    const unpaid = confirming(page);
    await part.getByRole("button", { name: "Remove Retainer" }).click();
    expect(await unpaid).toBe(`Remove "Retainer" from ${b.label}?`);
    await expect(part.getByRole("listitem")).toHaveCount(0);
    expect((await moneyOf(b.id)).payments).toEqual([]);
  });

  test("a payment called by its kind takes the new kind's name, and one with a name of its own keeps it", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const b = await engagementAndWedding(adminRequest, "money kinds", { label: stamp("kinds") });
    await bookingMoney(b.id, { payments: [payment("p1", { label: "Payment" })] });
    await page.goto(details(b.wedding.id));
    const part = payments(page);
    await part.getByRole("button", { name: "Edit Payment" }).click();
    const edit = part.getByRole("form", { name: /^Edit / });
    await edit.getByLabel("Kind").selectOption({ label: "Retainer" });
    await expect(edit.getByLabel("Shown as (optional)")).toHaveValue("Retainer");
    await edit.getByRole("button", { name: "Save payment" }).click();
    await says(part, "Saved.");
    expect((await moneyOf(b.id)).payments[0]).toMatchObject({ kind: "retainer", label: "Retainer" });

    await part.getByRole("button", { name: "Edit Retainer" }).click();
    await edit.getByLabel("Shown as (optional)").fill("To hold the date");
    await edit.getByLabel("Kind").selectOption({ label: "Payment" });
    await expect(edit.getByLabel("Shown as (optional)")).toHaveValue("To hold the date");
  });

  test("the retainer marked paid, unpaid and, after the welcome, paid again: the lines say what comes next, and no status changes", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const b = await engagementAndWedding(adminRequest, "money welcome", {
      label: stamp("welcome"),
      wedding: { status: "booked" },
      engagement: { status: "booked" },
    });
    await bookingMoney(b.id, { contract_url: link("contract"), payments: [retainer({ addedAt: new Date().toISOString() })] });
    const statuses = async () => [await statusOf(b.wedding.id), await statusOf(b.engagement.id)];
    await page.goto(details(b.wedding.id));
    const part = payments(page);
    await part.getByRole("button", { name: "Mark paid Retainer" }).click();
    await says(part, "Marked paid. The booking welcome comes next.");
    await part.getByRole("button", { name: "Mark unpaid Retainer" }).click();
    await says(part, "Marked unpaid. No session moved back.");
    expect(await statuses()).toEqual(["booked", "booked"]);
    await part.getByRole("button", { name: "Mark paid Retainer" }).click();
    await says(part, "Marked paid. The booking welcome comes next.");

    const noted = await adminRequest.post("/api/admin/update", { data: { id: b.wedding.id, sent: "booking-welcome" } });
    expect(noted.status()).toBe(200);
    const after = await statuses();
    expect(after[0]).toBe("contract-signed");
    await page.reload();
    await part.getByRole("button", { name: "Mark unpaid Retainer" }).click();
    await says(part, "Marked unpaid. No session moved back.");
    await part.getByRole("button", { name: "Mark paid Retainer" }).click();
    await says(part, "Marked paid.");
    expect(await statuses()).toEqual(after);
  });

  test("the plan: the sums under one total, a package from a session, and a credit over the total refused", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const b = await engagementAndWedding(adminRequest, "money plan form", {
      label: stamp("plan form"),
      wedding: { package: "Silver" },
    });
    await bookingMoney(b.id, { payments: [retainer({ amountCents: 84_000, ...PAID }), payment("p1", { amountCents: 196_000 })] });
    await page.goto(details(b.wedding.id));
    const form = panelOf(page).getByRole("form", { name: "Plan" });
    const save = form.getByRole("button", { name: "Save plan" });
    await expect(form.getByLabel("How it's paid").getByRole("option")).toHaveText([
      "Not set yet",
      "A retainer here, then an invoice per session",
      "One total, paid here on a schedule",
    ]);
    await expect(save).toBeDisabled();
    await form.getByLabel("How it's paid").selectOption({ label: "One total, paid here on a schedule" });
    await form.getByRole("button", { name: "Use Silver" }).click();
    await expect(form.getByLabel("Package (optional)")).toHaveValue("Silver");
    await form.getByLabel("Total (optional)").fill("28oo");
    await save.click();
    await expect(form.getByText("Enter an amount like $1,400 or $1,400.50.")).toBeVisible();
    await form.getByLabel("Total (optional)").fill("2800");
    await save.click();
    await says(form, "Saved.");
    await expect(form.getByText("Balance: $1,960.")).toBeVisible();
    await expect(form.getByText("The payments add up to the total.")).toBeVisible();
    // The amount reads the site's way once saved, and nothing is left to save.
    await expect(form.getByLabel("Total (optional)")).toHaveValue("$2,800");
    await expect(save).toBeDisabled();

    const credit = form.getByLabel("Credit (optional)");
    const why = form.getByLabel("What the credit is for (optional)");
    await credit.fill("3,000");
    await save.click();
    await refuses(form, "The credit is more than the total.");
    await credit.fill("200");
    await why.fill("The portrait session");
    await save.click();
    await says(form, "Saved.");
    await expect(form.getByText("Balance: $1,760.")).toBeVisible();
    await expect(form.getByText("The payments come to $200 more than the total after the credit.")).toBeVisible();
    expect(await moneyOf(b.id)).toMatchObject({
      plan: "total",
      package_name: "Silver",
      total_cents: 280_000,
      credit_cents: 20_000,
      credit_note: "The portrait session",
    });
    // The note goes with its credit.
    await credit.fill("");
    await save.click();
    await expect(why).toHaveValue("");
    expect(await moneyOf(b.id)).toMatchObject({ credit_cents: null, credit_note: null });
  });

  test("on a phone, a payment's open calendar doesn't make the page scroll sideways", async ({ adminRequest, adminPage: page }) => {
    const b = await engagementAndWedding(adminRequest, "money calendar", { label: stamp("calendar") });
    await bookingMoney(b.id, { payments: [payment("p1", { label: "Second payment" })] });
    await page.goto(details(b.wedding.id));
    const part = payments(page);
    await part.getByRole("button", { name: "Edit Second payment" }).click();
    const edit = part.getByRole("form", { name: /^Edit / });
    for (const label of ["Due (optional)", "Paid on (optional)"]) {
      const button = calendarButton(edit, label);
      const box = await openCalendar(button);
      await expect(box.getByRole("grid")).toBeVisible();
      await expectFitsPhone(page);
      await button.click();
      await expect(box).toHaveCount(0);
    }
  });

  test("a payment marked paid elsewhere stays paid when its name is saved from a form left open", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const b = await engagementAndWedding(adminRequest, "money open form", { label: stamp("open form") });
    await bookingMoney(b.id, { payments: [payment("p1", { label: "Second payment" })] });
    await page.goto(details(b.wedding.id));
    const part = payments(page);
    await part.getByRole("button", { name: "Edit Second payment" }).click();
    const edit = part.getByRole("form", { name: /^Edit / });
    await expect(dateBox(edit, "Paid on (optional)")).toHaveValue("");
    await taken(adminRequest, { action: "payment-edit", bookingId: b.id, paymentId: "p1", paid: "2026-12-10", amount: "980" });
    await edit.getByLabel("Shown as (optional)").fill("In September");
    await edit.getByRole("button", { name: "Save payment" }).click();
    await says(part, "Saved.");
    expect((await moneyOf(b.id)).payments[0]).toMatchObject({ label: "In September", paidAt: "2026-12-10", amountCents: 98_000 });

    // Removed elsewhere, the form says so and brings nothing back.
    await part.getByRole("button", { name: "Edit In September" }).click();
    await taken(adminRequest, { action: "payment-remove", bookingId: b.id, paymentId: "p1" });
    await edit.getByLabel("Shown as (optional)").fill("Back again");
    await edit.getByRole("button", { name: "Save payment" }).click();
    await refuses(edit, "That payment isn't on the booking any more. Reload the page.");
    expect((await moneyOf(b.id)).payments).toEqual([]);
  });

  test("a join brings a total, a credit and notes to a page left open: fields left alone follow, a typed one stays, and saving keeps them all", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const kept = await newProject(adminRequest, "Money join wedding");
    const moving = await newProject(adminRequest, "Money join engagement", {
      email: kept.email,
      serviceType: "engagements-couples",
    });
    const label = stamp("join into");
    const other = stamp("join from");
    const into = await newBooking(adminRequest, [kept], label);
    const from = await newBooking(adminRequest, [moving], other);
    await bookingMoney(from, { total_cents: 280_000, credit_cents: 25_000, credit_note: "The portrait session" });
    await taken(adminRequest, { action: "notes", bookingId: from, notes: "Bring the film camera." });

    await page.goto(details(kept.id));
    const booking = page.locator("#booking");
    const form = panelOf(page).getByRole("form", { name: "Plan" });
    await expect(booking.getByRole("button", { name: "Save notes" })).toBeDisabled();
    await form.getByLabel("Package (optional)").fill("Silver");
    await booking.locator("#booking-merge").selectOption({ label: other });
    const asked = confirming(page);
    await booking.getByRole("button", { name: `Join it into ${label}` }).click();
    expect(await asked).toBe(
      `Join ${other} into ${label}? Its sessions, contract and payments move here, its notes are added to these, and ${other} ends.`,
    );
    await expect(form.getByLabel("Total (optional)")).toHaveValue("$2,800");
    await expect(form.getByLabel("Credit (optional)")).toHaveValue("$250");
    await expect(form.getByLabel("Package (optional)")).toHaveValue("Silver");
    await expect(booking.locator("#booking-notes")).toHaveValue("Bring the film camera.");
    await expect(booking.getByRole("button", { name: "Save notes" })).toBeDisabled();
    await form.getByLabel("How it's paid").selectOption({ label: "One total, paid here on a schedule" });
    await form.getByRole("button", { name: "Save plan" }).click();
    await says(form, "Saved.");
    expect(await moneyOf(into)).toMatchObject({
      plan: "total",
      package_name: "Silver",
      total_cents: 280_000,
      credit_cents: 25_000,
      credit_note: "The portrait session",
    });
  });

  test("the plan's Package says to set Solo Hybrid on the film session too, while it reads that and no session has it", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const photos = await newProject(adminRequest, "Money hybrid wedding");
    const film = await newProject(adminRequest, "Money hybrid film", { email: photos.email, serviceType: "wedding-films" });
    await newBooking(adminRequest, [photos, film], stamp("hybrid"));
    await page.goto(details(film.id));
    const form = panelOf(page).getByRole("form", { name: "Plan" });
    const field = form.getByLabel("Package (optional)");
    const line = form.getByText(
      "Set Solo Hybrid on the film session too, so the hub waits for both the gallery and the film.",
      { exact: true },
    );
    await expect(line).toHaveCount(0);
    await field.fill("Silver");
    await expect(line).toHaveCount(0);
    await field.fill("Solo Hybrid");
    await expect(line).toBeVisible();
    // Said as the field's own help, and gone with the name.
    await expect(field).toHaveAccessibleDescription(/^Set Solo Hybrid on the film session too/);
    await field.fill("Solo");
    await expect(line).toHaveCount(0);

    // Set on a session, there's nothing left to say.
    await patchProject(film.id, { package: "Solo Hybrid" });
    await page.reload();
    await field.fill("Solo Hybrid");
    await expect(line).toHaveCount(0);
  });

  test("how they'll pay: saved for every session, and saving Details on another session leaves it", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const b = await engagementAndWedding(adminRequest, "money method form", {
      label: stamp("method form"),
      wedding: { payment_method: "cash" },
    });
    // The engagement's Details, opened before the change.
    const other = await page.context().newPage();
    await other.goto(details(b.engagement.id));
    await expect(
      other.getByText("How they’ll pay is set for the whole booking, under Contract and payments."),
    ).toBeVisible();
    await expect(other.locator("#a-payment")).toHaveCount(0);

    await page.goto(details(b.wedding.id));
    const panel = panelOf(page);
    const field = panel.locator("#booking-method");
    const save = panel.getByRole("button", { name: "Save for every session" });
    const form = panel.locator("form").filter({ has: page.getByRole("button", { name: "Save for every session" }) });
    await expect(field.getByRole("option")).toHaveText([
      "Not chosen yet",
      "Card through Square",
      "Cash",
      "Zelle",
      "Venmo",
      "Apple Pay",
    ]);
    // Different ones now, so the one shown can be saved for them all.
    await expect(form.getByText("The sessions have different ones now. Saving sets them all.")).toBeVisible();
    await expect(field).toHaveValue("cash");
    await expect(save).toBeEnabled();
    await field.selectOption({ label: "Zelle" });
    await save.click();
    await says(form, "Saved for every session.");
    await expect(save).toBeDisabled();
    await expect(form.getByText("The sessions have different ones now. Saving sets them all.")).toHaveCount(0);

    await other.locator("#a-guests").fill("2");
    await other.getByRole("button", { name: "Save changes" }).click();
    await expect(other.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
    for (const p of [b.wedding, b.engagement]) {
      expect((await readProject(p.id, "payment_method")).payment_method, p.session).toBe("zelle");
    }
    await other.close();

    // Taken out with the page still open, it keeps the method saved for every
    // session: its Details follow the page, and a save of another field leaves it.
    await page.goto(details(b.engagement.id));
    await expect(field).toHaveValue("zelle");
    await field.selectOption({ label: "Venmo" });
    await save.click();
    await says(form, "Saved for every session.");
    page.once("dialog", (dialog) => void dialog.accept());
    await page.locator("#booking").getByRole("button", { name: `Take out ${b.engagement.session}` }).click();
    await expect(page.locator("#a-payment")).toHaveValue("venmo");
    await page.locator("#a-guests").fill("3");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
    expect(await readProject(b.engagement.id, "payment_method, guest_count, bundle_id")).toEqual({
      payment_method: "venmo",
      guest_count: 3,
      bundle_id: null,
    });
    // Changed there, it's saved, and cleared too.
    await page.locator("#a-payment").selectOption({ label: "Cash" });
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect.poll(async () => (await readProject(b.engagement.id, "payment_method")).payment_method).toBe("cash");

    // A one-off keeps its own in Details.
    const oneOff = await newProject(adminRequest, "Money method one-off");
    await page.goto(details(oneOff.id));
    await expect(page.locator("#a-payment")).toBeVisible();
    await expect(panel).toHaveCount(0);
  });

  test("the sessions' contracts and invoices move up after asking, a stored PDF can't, and the balance counts a moved retainer once", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const b = await engagementAndWedding(adminRequest, "money papers", {
      label: stamp("papers"),
      wedding: {
        status: "contract-signed",
        documents: [
          entry("c1", "contract", { label: "Contract" }),
          entry("c2", "contract", { label: "Signed copy", url: STORED }),
          entry("i1", "invoice", { label: "Retainer invoice", paidAt: "2026-11-18" }),
          entry("g1", "gallery", { label: "Gallery" }),
          entry("mine", "invoice", { label: "From the client", uploadedBy: "client" }),
        ],
      },
      engagement: { status: "booked" },
    });
    await page.goto(details(b.engagement.id));
    const part = panelOf(page).getByRole("region", { name: "On the sessions" });
    await expect(part.getByRole("listitem")).toHaveCount(3);
    const row = (name: string) => part.getByRole("listitem").filter({ hasText: name });
    await expect(row("Signed copy")).toContainText("A stored PDF stays on its session.");
    await expect(row("Signed copy").getByRole("button")).toHaveCount(0);
    await expect(row("Retainer invoice")).toContainText(`${b.wedding.session} · Paid November 18, 2026`);

    const from = `from ${b.wedding.session}`;
    const tail = "It leaves that session's links, and the client sees it at the top of the booking.";
    let asked = confirming(page);
    await part.getByRole("button", { name: `Move as the retainer Retainer invoice ${from}` }).click();
    expect(await asked).toBe(`Move "Retainer invoice" ${from} to ${b.label} as the retainer? ${tail}`);
    await says(part, "Moved.");
    await expect(row("Retainer invoice")).toHaveCount(0);
    const list = payments(page);
    await expect(list.getByRole("listitem").filter({ hasText: "Retainer invoice" })).toContainText("No amount yet");

    // The wedding keeps its own contract, a new one goes on the booking, and
    // the retainer is given its amount.
    await taken(adminRequest, { action: "contract", bookingId: b.id, url: link("new-contract") });
    await taken(adminRequest, { action: "payment-edit", bookingId: b.id, paymentId: "i1", amount: "840" });
    await taken(adminRequest, { action: "terms", bookingId: b.id, plan: "total", total: "2,800" });
    await page.reload();
    await expect(panelOf(page).getByText("Balance: $1,960.")).toBeVisible();
    await expect(row("Contract")).toHaveCount(1);
    asked = confirming(page);
    await part.getByRole("button", { name: `Move to the booking Contract ${from}` }).click();
    expect(await asked).toBe(`Move "Contract" ${from} to ${b.label}? ${tail}`);
    await refuses(part, "The booking has a contract already. Remove it first.");
    expect(await entriesOf(b.wedding.id)).toEqual(["c1", "c2", "g1", "mine"]);
  });

  test("taking a session out says what stays with the booking and when its contract goes; the last one stays, with a line naming what's there", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const b = await engagementAndWedding(adminRequest, "money take out", {
      label: stamp("take out"),
      wedding: { status: "booked", documents: [entry("c1", "contract")] },
      engagement: { status: "booked" },
    });
    await bookingMoney(b.id, { payments: [retainer()] });
    await page.goto(details(b.engagement.id));
    const sessions = page.locator("#booking").getByRole("region", { name: "Sessions", exact: true });
    const asked = confirming(page);
    await sessions.getByRole("button", { name: `Take out ${b.wedding.session}` }).click();
    expect(await asked).toBe(
      `Take ${b.wedding.session} out of ${b.label}? Its mail and files stay with it. ` +
        `The booking's payments stay with ${b.label}. Its contract goes with it, so ${b.label} will need one.`,
    );
    await says(sessions, "Taken out.");
    await expect(sessions.getByRole("listitem")).toHaveCount(1);

    // Nothing is asked for the last one.
    let dialogs = 0;
    page.on("dialog", (dialog) => {
      dialogs += 1;
      void dialog.dismiss();
    });
    await sessions.getByRole("button", { name: `Take out ${b.engagement.session}` }).click();
    await refuses(sessions, `That's the booking's last session, and ${b.label} still holds payments. Clear those first.`);
    expect(dialogs).toBe(0);
    expect((await readProject(b.engagement.id, "bundle_id")).bundle_id).toBe(b.id);
  });

  test("Links & files on a booking's session leads to the panel, and an invoice moved up since the tab opened can't be marked paid or removed there", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const b = await engagementAndWedding(adminRequest, "money links tab", {
      label: stamp("links tab"),
      wedding: { documents: [entry("i1", "invoice", { label: "Retainer invoice" })] },
    });
    await page.goto(`/admin/projects/${b.wedding.id}?tab=links`);
    const links = page.locator("#links");
    await expect(links.getByText(`A contract or payments for all of ${b.label} go on the Details tab.`)).toBeVisible();
    await taken(adminRequest, {
      action: "move-paper",
      bookingId: b.id,
      projectId: b.wedding.id,
      documentId: "i1",
      as: "retainer",
    });
    await links.getByRole("button", { name: "Mark paid" }).click();
    await refuses(links, "That link isn't on the session any more. Reload the page.");
    page.once("dialog", (dialog) => void dialog.accept());
    await links.getByRole("button", { name: "Remove" }).click();
    await refuses(links, "That link isn't on the session any more. Reload the page.");
    await expect(links.getByText("Removed.")).toHaveCount(0);
    const [moved] = (await moneyOf(b.id)).payments;
    expect(moved).toMatchObject({ id: "i1", kind: "retainer" });
    expect(moved.paidAt).toBeUndefined();
    expect(await entriesOf(b.wedding.id)).toEqual([]);

    await links.getByRole("link", { name: "Open contract and payments" }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/projects/${b.wedding.id}\\?tab=details#booking-money$`));
    await expectLandsUnderMenu(page, panelOf(page));

    const oneOff = await newProject(adminRequest, "Money links one-off");
    await page.goto(`/admin/projects/${oneOff.id}?tab=links`);
    await expect(links.getByRole("heading", { name: "Add a link or file" })).toBeVisible();
    await expect(links.getByText("go on the Details tab.")).toHaveCount(0);
  });
});
