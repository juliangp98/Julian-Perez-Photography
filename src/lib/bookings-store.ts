// Server-only: every read and write of the bookings table and its SQL
// functions (supabase/schema.sql). A booking's row holds only what spans its
// sessions (its name, the owner's notes, when it was made, and its own
// contract, payments and terms); its sessions are projects whose `bundle_id` is the booking's id, read through
// src/lib/clients.ts, which this module imports and which never imports it.
// Every write that puts a session in a booking, takes one out or changes the
// pair of addresses its sessions share is one SQL function call, which takes
// the booking's row lock first, so the pair holds whoever writes at once, and
// so is every write of its money. The rules over the sessions are
// src/lib/bookings.ts's.
//
// A store without the bookings SQL (a deploy ahead of it): a read that finds
// the table missing answers as if no booking existed, so every project reads
// as a one-off, and is reported once per process at warning; a write answers
// `sql-missing`, which its route answers with 503 (BOOKING_REFUSAL.sqlMissing).
//
// Portal code reads a booking through getBooking, listBookings and
// getBookingSessionsForEmail (listBookingSessionsForEmail for several) alone,
// never bookingOf or bookingWithSessions, which read the owner's projection. It
// passes surprisesAmong to the project reads, which answers
// which ids to leave out and nothing more. What the AI tools saved for a
// booking (its thread summary) is read only when an owner's read asks for it
// (getBooking's `aiResults`, bookingOf). A store without the column reads the
// booking without it, noted once and reported at warning.
//
// A booking's contract, payments and terms are read only when a read asks
// (`money`): "client" for the portal, which never selects the credit's note,
// or "owner". A store without those columns reads every booking as holding
// none, noted once and reported at warning, and the functions that write them
// answer `sql-missing`.

import "server-only";
import { randomUUID } from "node:crypto";
import * as Sentry from "@sentry/nextjs";
import {
  PAGE_ROWS,
  bookingSizes,
  db,
  isClientsStoreConfigured,
  isRecordId,
  listBookingMembers,
  listSurpriseRows,
  normalizeEmail,
  ownedBookingRows,
  type ClientRecordFull,
  type OwnedProject,
  type SurpriseCheck,
  type Surprises,
} from "@/lib/clients";
import { BOOKING_LABEL_MAX } from "@/lib/booking-fields";
import {
  BOOKING_NOTES_MAX,
  addedEntry,
  bookingContact,
  bookingPair,
  bookingTodayOn,
  contactOn,
  currentSession,
  sessionOrder,
  type BookingAiKind,
  type BookingAiResults,
  type BookingContactOn,
  type BookingMoney,
  type BookingPayment,
  type BookingPlan,
  type BookingRow,
  type BookingSession,
  type BookingTag,
  type BookingTodayOn,
  type BookingView,
  type ContactSession,
} from "@/lib/bookings";
import type { StartPlan } from "@/lib/bundle-start";
import { isSurprise } from "@/lib/bundles";
import { listSentEmails, sentEmails, type ClientMessage } from "@/lib/messages";
import { missingColumn, missingFunction, missingTable } from "@/lib/missing-column";
import { sentTemplates, type SentEmail } from "@/lib/next-step";
import { projectPeople, withoutPartner, type PeopleRecord, type ProjectPeople } from "@/lib/project-people";
import { sessionName, sessionNames } from "@/lib/project-name";
import { studioToday } from "@/lib/field-format";

const TABLE = "bookings";
const ROW_SELECT = "id, label, notes, createdAt:created_at";
const AI_SELECT = ", aiResults:ai_results";
const CLIENT_MONEY_SELECT =
  ", contractUrl:contract_url, contractAddedAt:contract_added_at, payments, plan" +
  ", packageName:package_name, totalCents:total_cents, creditCents:credit_cents";
const OWNER_MONEY_SELECT = `${CLIENT_MONEY_SELECT}, creditNote:credit_note`;
const TABLE_NAME = /\bbookings\b/;
const AI_COLUMN = /\bai_results\b/;
const MONEY_COLUMNS =
  /\b(contract_url|contract_added_at|payments|plan|package_name|total_cents|credit_cents|credit_note)\b/;
const FUNCTIONS = new RegExp(
  `\\b(${[
    "join_booking",
    "leave_booking",
    "dissolve_booking",
    "merge_bookings",
    "rename_booking",
    "add_booking_session",
    "replace_booking_address",
    "save_booking_ai_result",
    "booking_holds_money",
    "join_booking_as_client",
    "set_booking_contract",
    "add_booking_payment",
    "patch_booking_payment",
    "remove_booking_payment",
    "set_booking_terms",
    "set_booking_payment_method",
    "move_to_booking",
    "confirm_booking_sessions",
    "start_bundle_booking",
  ].join("|")})\\b`,
);

// The route a read is tagged with when its caller names none.
const STORE_ROUTE = "bookings";

// ── The table, when it's missing ──

// Off once a read or write found the table missing, for the rest of the
// process (a restart looks again), as the projects' optional columns are.
let tablePresent = true;

type StoreError = { code?: string; message?: string } | null;

// Whether an error says the table is missing; the first time, it's noted and
// reported at warning under the caller's route.
function tableMissing(error: StoreError, route: string): boolean {
  if (!missingTable(error, TABLE_NAME)) return false;
  if (tablePresent) {
    tablePresent = false;
    Sentry.captureException(error, { tags: { route, stage: "bookings-missing" }, level: "warning" });
  }
  return true;
}

const usable = () => isClientsStoreConfigured() && tablePresent;

// Off once a read found the AI results column missing, for the rest of the
// process: the booking is then read without it, and the summary saves on the
// session (its route reports that).
let aiColumnPresent = true;

// Whether an error says the AI results column is missing; the first time,
// it's noted and reported at warning under the caller's route.
function aiColumnMissing(error: StoreError, route: string): boolean {
  if (!missingColumn(error, AI_COLUMN)) return false;
  if (aiColumnPresent) {
    aiColumnPresent = false;
    Sentry.captureException(error, { tags: { route, stage: "booking-summary" }, level: "warning" });
  }
  return true;
}

// Off once a read found the money columns missing, for the rest of the
// process: every booking is then read as holding none.
let moneyColumnsPresent = true;

// Whether an error says a money column is missing; the first time, it's
// noted and reported at warning under the caller's route.
function moneyColumnsMissing(error: StoreError, route: string): boolean {
  if (!missingColumn(error, MONEY_COLUMNS)) return false;
  if (moneyColumnsPresent) {
    moneyColumnsPresent = false;
    Sentry.captureException(error, { tags: { route, stage: "booking-money" }, level: "warning" });
  }
  return true;
}

// ── Reads ──

// Who a read of a booking's money is for: the portal ("client"), which never
// selects the credit's note, or the owner.
export type MoneyReader = "client" | "owner";

type ReadOptions = { aiResults?: boolean; money?: MoneyReader };

// The projection a read asks for, without the columns this store was found
// to lack.
const bookingSelect = ({ aiResults, money }: ReadOptions) =>
  ROW_SELECT +
  (aiResults && aiColumnPresent ? AI_SELECT : "") +
  (money && moneyColumnsPresent ? (money === "owner" ? OWNER_MONEY_SELECT : CLIENT_MONEY_SELECT) : "");

// One read of the table, made again without the columns the store turns out
// to lack (what the AI tools saved, the money: once for each).
async function readBookings<R extends { error: StoreError }>(
  options: ReadOptions,
  route: string,
  run: (select: string) => PromiseLike<R>,
): Promise<R> {
  let result = await run(bookingSelect(options));
  for (let again = 0; again < 2; again++) {
    if (!aiColumnMissing(result.error, route) && !moneyColumnsMissing(result.error, route)) break;
    result = await run(bookingSelect(options));
  }
  return result;
}

// A booking's row as the store answers it: every column flat, unset ones
// null.
type StoredBooking = Omit<BookingRow, "money" | "aiResults"> & {
  aiResults?: BookingAiResults | null;
} & { [K in keyof BookingMoney]?: BookingMoney[K] | null };

const setValue = <K extends string, V>(key: K, value: V | null | undefined) =>
  (value === null || value === undefined ? {} : { [key]: value }) as { [P in K]?: V };

// The row as the rules read it: `aiResults` and `money` only on a read that
// asked for them, unset money left out, and none at all on a store without
// the columns.
function bookingRow(stored: StoredBooking, { aiResults, money }: ReadOptions): BookingRow {
  const { id, label, notes, createdAt } = stored;
  const terms = (): BookingMoney => ({
    ...setValue("contractUrl", stored.contractUrl),
    ...setValue("contractAddedAt", stored.contractAddedAt),
    payments: Array.isArray(stored.payments) ? stored.payments : [],
    ...setValue("plan", stored.plan),
    ...setValue("packageName", stored.packageName),
    ...setValue("totalCents", stored.totalCents),
    ...setValue("creditCents", stored.creditCents),
    ...(money === "owner" ? setValue("creditNote", stored.creditNote) : {}),
  });
  return {
    id,
    label,
    notes,
    createdAt,
    ...(money ? { money: terms() } : {}),
    ...(aiResults ? { aiResults: stored.aiResults ?? {} } : {}),
  };
}

// One booking by its id, or null: no such row, an id that isn't one, or no
// table yet. With `aiResults` (an owner's read), what the AI tools saved for
// it too, while the store has the column; with `money`, its contract,
// payments and terms, as the client or the owner may read them.
export async function getBooking(
  id: string | null | undefined,
  route = STORE_ROUTE,
  options: ReadOptions = {},
): Promise<BookingRow | null> {
  if (!id || !isRecordId(id) || !usable()) return null;
  const { data, error } = await readBookings(options, route, (select) =>
    db().from(TABLE).select(select).eq("id", id).maybeSingle(),
  );
  if (tableMissing(error, route)) return null;
  if (error) throw error;
  return data ? bookingRow(data as unknown as StoredBooking, options) : null;
}

// Ids per read, so a long list never makes an address too long to send.
const IDS_PER_READ = 100;

// The bookings among these ids (blanks, repeats and ids that aren't one
// left out), by id, with their contracts, payments and terms when `money`
// says who they're read for, by a request of its own when given a `signal`
// (surprisesAmong). Empty before the table exists.
export async function listBookings(
  ids: readonly (string | null | undefined)[],
  route = STORE_ROUTE,
  { signal, ...options }: Pick<ReadOptions, "money"> & { signal?: AbortSignal } = {},
): Promise<Map<string, BookingRow>> {
  const out = new Map<string, BookingRow>();
  const wanted = [...new Set(ids.filter((id): id is string => !!id && isRecordId(id)))];
  if (!wanted.length || !usable()) return out;
  const chunks: string[][] = [];
  for (let i = 0; i < wanted.length; i += IDS_PER_READ) chunks.push(wanted.slice(i, i + IDS_PER_READ));
  const results = await Promise.all(
    chunks.map((chunk) =>
      readBookings(options, route, (select) => {
        const read = db().from(TABLE).select(select).in("id", chunk);
        return signal ? read.abortSignal(signal) : read;
      }),
    ),
  );
  for (const { data, error } of results) {
    if (tableMissing(error, route)) return new Map();
    if (error) throw error;
    for (const row of (data as unknown as StoredBooking[] | null) ?? []) out.set(row.id, bookingRow(row, options));
  }
  return out;
}

// One page of whole booking rows, as clientRowsAfter (src/lib/clients.ts)
// reads the projects', for the same file cleanup: every column, in id order,
// empty past the last. A missing table is thrown like any other failure, since
// what a booking holds is then unknown.
export async function bookingRowsAfter(after: string | null): Promise<Record<string, unknown>[]> {
  if (!isClientsStoreConfigured()) throw new Error("The client store isn't configured.");
  const rows = db().from(TABLE).select("*");
  const { data, error } = await (after ? rows.gt("id", after) : rows).order("id").limit(PAGE_ROWS);
  if (error) throw error;
  if (!data) throw new Error("The store answered no rows and no error.");
  return data;
}

// A booking as the owner's pages and routes read it, before the emails its
// sessions were sent: its row with its money, and every session in session
// order (the owner's full projection).
export type BookingRead = Omit<BookingView<ClientRecordFull>, "sent">;

// The booking a project is a session of, without the emails, for a page that
// reads its sessions' threads whole and works those out from them
// (bookingViewFrom). Null for a one-off: no `bundle_id`, or one no booking
// names. Never called by portal code.
export async function bookingWithSessions(
  record: { bundleId?: string | null },
  route = STORE_ROUTE,
): Promise<BookingRead | null> {
  const booking = await getBooking(record.bundleId, route, { aiResults: true, money: "owner" });
  return booking && { booking, sessions: sessionOrder(await listBookingMembers(booking.id)) };
}

// A booking with the templates each session has been sent (sentTemplates), from
// the emails sent on each.
function withSent(read: BookingRead, sends: ReadonlyMap<string, SentEmail[]>): BookingView<ClientRecordFull> {
  const { sessions } = read;
  const sent = new Map(sessions.map((s) => [s.id, sentTemplates(sends.get(s.id) ?? [], s.statusHistory ?? [])]));
  return { ...read, sent };
}

// The booking a project is a session of, read whole for the owner's routes
// (bookingWithSessions), with the templates each session has been sent, from
// one read of their emails. Null for a one-off. Never called by portal code.
export async function bookingOf(
  record: { bundleId?: string | null },
  route = STORE_ROUTE,
): Promise<BookingView<ClientRecordFull> | null> {
  const read = await bookingWithSessions(record, route);
  return read && withSent(read, await listSentEmails(read.sessions.map((s) => s.id)));
}

// The same from what a page has read: the booking, and the thread of one of its
// sessions (listBookingMessages in src/lib/booking-thread.ts: its rows, and the
// ids of the sessions they are of). A session that thread leaves out, one with
// other people on it, still counts for the booking, so its emails are read.
export async function bookingViewFrom(
  read: BookingRead,
  thread: { messages: readonly ClientMessage[]; sessions: readonly string[] },
): Promise<BookingView<ClientRecordFull>> {
  const left = read.sessions.map((s) => s.id).filter((id) => !thread.sessions.includes(id));
  const others = left.length ? await listSentEmails(left) : [];
  return withSent(read, new Map([...sentEmails(thread.messages), ...others]));
}

// ── A surprise ──

// Which of these projects are a surprise their partner must not learn of
// (isSurprise in src/lib/bundles.ts, over the project's whole booking): what
// every read made for a person takes (SurpriseCheck in src/lib/clients.ts), so
// a partner's portal, files, thread, forms and sign-in never reach one. It
// never throws. A read that fails is tried once more, as a request of its own:
// while a page is drawn, Next answers a read asked twice from the first one's
// answer, the failed one too, unless it carries a signal. A project that still
// can't be read, or whose booking can't, is named as `unread`, so a failed
// read leaves the partner out like a surprise does; the failure is reported at
// warning. While the bookings table is missing, the projects that share a
// `bundle_id` count as one booking here, for the same reason.
export async function surprisesAmong(projectIds: readonly string[], route = STORE_ROUTE): Promise<Surprises> {
  const wanted = [...new Set(projectIds)];
  if (!wanted.length) return new Map();
  try {
    return await readSurprises(wanted, route).catch(() =>
      readSurprises(wanted, route, new AbortController().signal),
    );
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage: "surprise" }, level: "warning" });
    return new Map(wanted.map((id) => [id, "unread"] as const));
  }
}

async function readSurprises(wanted: readonly string[], route: string, signal?: AbortSignal): Promise<Surprises> {
  const rows = new Map((await listSurpriseRows("id", wanted, signal)).map((r) => [r.id, r]));
  const bookingIds = [...rows.values()].map((r) => r.bundleId).filter((id): id is string => !!id);
  const [bookings, members] = await Promise.all([
    listBookings(bookingIds, route, { money: "client", signal }),
    listSurpriseRows("bundle_id", bookingIds, signal),
  ]);
  const found = new Map<string, "surprise" | "unread">();
  for (const id of wanted) {
    const row = rows.get(id);
    if (!row) {
      found.set(id, "unread");
      continue;
    }
    const booking =
      row.bundleId && (bookings.has(row.bundleId) || !tablePresent)
        ? {
            packageName: bookings.get(row.bundleId)?.money?.packageName,
            sessions: sessionOrder(members.filter((m) => m.bundleId === row.bundleId)),
          }
        : null;
    if (isSurprise(row, booking)) found.set(id, "surprise");
  }
  return found;
}

// surprisesAmong for one page's render, made anew for each: a project is read
// once, however many of the page's reads ask about it.
export function surprisesOnce(): SurpriseCheck {
  const asked = new Map<string, Promise<Surprises>>();
  return async (projectIds) => {
    const fresh = projectIds.filter((id) => !asked.has(id));
    const reading = surprisesAmong(fresh);
    for (const id of fresh) asked.set(id, reading);
    const found = new Map<string, "surprise" | "unread">();
    for (const id of projectIds) {
      const answer = (await asked.get(id))?.get(id);
      if (answer) found.set(id, answer);
    }
    return found;
  };
}

// Whether one project is a surprise (surprisesAmong); none is none.
export async function surpriseOn(projectId: string | null | undefined, route = STORE_ROUTE): Promise<boolean> {
  return !!projectId && (await surprisesAmong([projectId], route)).has(projectId);
}

// surpriseOn for the owner's page of a project, answered from what it has read:
// the project, and its booking (bookingWithSessions), null when that found
// none. What the page's read can't answer for is asked of the store as anywhere
// else: a `bundle_id` that named no booking, which counts as one while the table
// is missing, and a session that left between the two reads.
export async function surpriseFrom(
  record: ClientRecordFull,
  read: BookingRead | null,
  route = STORE_ROUTE,
): Promise<boolean> {
  if (!record.bundleId) return isSurprise(record);
  const session = read?.sessions.find((s) => s.id === record.id);
  if (!read || !session) return surpriseOn(record.id, route);
  return isSurprise(session, { packageName: read.booking.money?.packageName, sessions: read.sessions });
}

// The people an email about a project may reach: its people (projectPeople),
// without the partner while it's a surprise (withoutPartner). Everything that
// decides who gets an email, or says who would, asks this. projectPeople alone
// still names the partner to the owner and keeps their address out of the Cc
// list and the second photographers. Reads the store only for a project with a
// partner.
export function mailPeople(record: PeopleRecord & { id: string }, route = STORE_ROUTE): Promise<ProjectPeople> {
  return mailPeopleOf(record.id, projectPeople(record), route);
}

// The same, over people already read, and with whether it's a surprise when the
// caller has that too (surpriseFrom).
export async function mailPeopleOf<P extends Pick<ProjectPeople, "client" | "partner" | "cc">>(
  projectId: string,
  people: P,
  route = STORE_ROUTE,
  { surprise }: { surprise?: boolean } = {},
): Promise<P> {
  return people.partner && (surprise ?? (await surpriseOn(projectId, route))) ? withoutPartner(people) : people;
}

// What attachBookings reads of a row: its id and `bundle_id`, and for the
// booking's last contact and its Today rows, its pair, status, when each side
// last wrote, its marks, its documents and moves (with when each was made,
// since a message from before a lead was closed waits for nobody), the
// package that includes it, and what names and orders it as a session.
export type BookingTagRecord = ContactSession &
  Pick<
    BookingSession,
    | "email"
    | "partnerEmail"
    | "projectName"
    | "serviceType"
    | "eventDate"
    | "createdAt"
    | "documents"
    | "statusHistory"
    | "includedIn"
  > & { bundleId?: string };

// Tags rows (the board's, listClients()) with their booking (BookingTag),
// from one read of the bookings their `bundle_id`s name: `booking` on a
// session, and `rawGroup` on a row whose `bundle_id` no booking names while
// two or more of these rows hold it. A lone raw `bundle_id` tags nothing.
// A session's `booking` carries the booking's last contact (bookingContact
// over the view's values of the sessions among these rows that share its
// pair, so a session whose pair was broken by hand counts alone, as on its
// page), as that session reads it (contactOn), the holder named as the
// booking names its sessions; and what Today shows of the booking's own
// contract and payments on it (bookingTodayOn, over the sessions among these
// rows). `today` is the studio's day the marks and due days are read on (the
// day Today's rows are worked out for).
export async function attachBookings<T extends { id: string } & BookingTagRecord>(
  records: readonly T[],
  route = STORE_ROUTE,
  { today = studioToday() }: { today?: string } = {},
): Promise<(T & BookingTag)[]> {
  const bookings = await listBookings(
    records.map((r) => r.bundleId),
    route,
    { money: "owner" },
  );
  const held = new Map<string, number>();
  for (const r of records) if (r.bundleId) held.set(r.bundleId, (held.get(r.bundleId) ?? 0) + 1);
  // Each booking's sessions among these rows, in session order.
  const members = new Map<string, T[]>();
  for (const r of records) {
    if (!r.bundleId || !bookings.has(r.bundleId)) continue;
    members.set(r.bundleId, [...(members.get(r.bundleId) ?? []), r]);
  }
  const contacts = new Map<string, BookingContactOn>();
  const onToday = new Map<string, BookingTodayOn>();
  for (const [bookingId, list] of members) {
    const ordered = sessionOrder(list);
    const row = bookings.get(bookingId);
    if (row) for (const [id, on] of bookingTodayOn(row, ordered, today)) onToday.set(id, on);
    const names = sessionNames(ordered);
    const byPair = new Map<string, T[]>();
    for (const s of ordered) {
      const pair = bookingPair(s.email, s.partnerEmail).join(" ");
      byPair.set(pair, [...(byPair.get(pair) ?? []), s]);
    }
    for (const group of byPair.values()) {
      const contact = bookingContact(group, today);
      if (!contact) continue;
      const holder = group.find((s) => s.id === contact.holderId);
      const holderName = names.get(contact.holderId) ?? (holder ? sessionName(holder) : "");
      for (const s of group) contacts.set(s.id, contactOn(s.id, contact, holderName));
    }
  }
  // Each session's contact; one no group above held would read its own
  // values, as a session alone does.
  const contactOf = (r: T): BookingContactOn =>
    contacts.get(r.id) ??
    contactOn(r.id, bookingContact([r], today) ?? { holderId: r.id, replyHidden: false }, sessionName(r));
  return records.map((r): T & BookingTag => {
    const booking = r.bundleId ? bookings.get(r.bundleId) : undefined;
    if (booking) {
      return { ...r, booking: { id: booking.id, label: booking.label, ...onToday.get(r.id), ...contactOf(r) } };
    }
    const raw = !!r.bundleId && (held.get(r.bundleId) ?? 0) >= 2;
    return { ...r, ...(raw ? { rawGroup: true } : {}) };
  });
}

// A booking's sessions as one person owns them, for the portal: each in the
// client's one-project projection with who they are on it (`viewer`, as
// getProjectForEmail gives it), in session order, worked out here from when
// each was made, which no page receives; the current session's id
// (currentSession, of the owned ones); and how many sessions the booking
// holds whoever owns them (`total`). A session the person doesn't own isn't
// listed (a pair changed by hand), so fewer than `total` says so. Empty for
// no booking, and for the partner while the booking is a surprise, which
// `surprises` answers.
export type BookingSessionsForEmail = { sessions: OwnedProject[]; currentId?: string; total: number };

export async function getBookingSessionsForEmail(
  booking: Pick<BookingRow, "id"> | null | undefined,
  email: string,
  surprises: SurpriseCheck = surprisesAmong,
): Promise<BookingSessionsForEmail> {
  const read = booking && (await listBookingSessionsForEmail([booking.id], email, surprises)).get(booking.id);
  return read || { sessions: [], total: 0 };
}

// The same for several bookings, by id, in one read: each with its own sessions
// and its own `total`.
export async function listBookingSessionsForEmail(
  bookingIds: readonly string[],
  email: string,
  surprises: SurpriseCheck,
): Promise<Map<string, BookingSessionsForEmail>> {
  const e = normalizeEmail(email);
  const [rows, totals] = await Promise.all([ownedBookingRows(bookingIds, e, surprises), bookingSizes(bookingIds)]);
  return new Map(
    bookingIds.map((id) => {
      const ordered = sessionOrder(rows.filter((row) => row.bundleId === id));
      const current = currentSession(ordered);
      const sessions = ordered.map((row) => {
        const { createdAt: _created, matchedBy, ...record } = row;
        void _created;
        return { ...record, viewer: { email: e, as: matchedBy } };
      });
      return [id, { sessions, total: totals.get(id) ?? 0, ...(current ? { currentId: current.id } : {}) }];
    }),
  );
}

// ── Writes ──
//
// Each answers an `outcome`: what it did, or why it wrote nothing. Ids that
// aren't ones answer `missing` without a call. `sql-missing` when the store
// lacks the function (or, for the notes, the table).

export type SqlMissing = { outcome: "sql-missing" };
const SQL_MISSING: SqlMissing = { outcome: "sql-missing" };
const MISSING = { outcome: "missing" } as const;

async function callFunction<T>(fn: string, args: Record<string, unknown>): Promise<{ data: T } | SqlMissing> {
  const { data, error } = await db().rpc(fn, args);
  if (missingFunction(error, FUNCTIONS)) return SQL_MISSING;
  if (error) throw error;
  return { data: data as T };
}

const ids = (list: readonly (string | null | undefined)[]) => list.every((id) => !!id && isRecordId(id));

const pick = <O extends string>(value: unknown, outcomes: readonly O[], otherwise: O): O =>
  outcomes.includes(value as O) ? (value as O) : otherwise;

export type JoinOutcome =
  | { outcome: "joined"; bookingId: string }
  | { outcome: "missing" | "other-booking" | "no-email" | "mixed" }
  | SqlMissing;

// The row join_booking answers, and start_bundle_booking after it, as an
// outcome.
type JoinRow = { outcome?: string; booking_id?: string | null };

function joinedOr(rows: JoinRow[] | null): Exclude<JoinOutcome, SqlMissing> {
  const row = rows?.[0];
  if (row?.outcome === "joined" && row.booking_id) return { outcome: "joined", bookingId: row.booking_id };
  return { outcome: pick(row?.outcome, ["missing", "other-booking", "no-email", "mixed"] as const, "missing") };
}

// Puts projects in a booking (join_booking): into `bookingId`, or into a new
// booking named `label` when it's null. Each joined project's addresses are
// stored normalised; a project taken from a group older code made leaves it,
// and a project of that group left alone is cleared. Refused, writing
// nothing: `missing` (a project or the booking isn't there, or a new booking
// has no name), `other-booking` (a project is in another booking),
// `no-email` (one has no client email), `mixed` (they don't share one pair).
export async function joinBooking(input: {
  bookingId?: string | null;
  label?: string;
  projectIds: readonly string[];
}): Promise<JoinOutcome> {
  const projectIds = [...new Set(input.projectIds)];
  if (!isClientsStoreConfigured() || !projectIds.length || !ids(projectIds)) return MISSING;
  if (input.bookingId && !isRecordId(input.bookingId)) return MISSING;
  const res = await callFunction<JoinRow[]>("join_booking", {
    p_booking: input.bookingId || null,
    p_label: input.label ?? null,
    p_ids: projectIds,
  });
  return "outcome" in res ? res : joinedOr(res.data);
}

export type ClientJoinOutcome = JoinOutcome | { outcome: "money" };

// Puts projects in a booking that exists, for the portal
// (join_booking_as_client): as joinBooking does, but refused with `money`,
// writing nothing, when the booking holds money (holdsMoney), checked under
// the booking's lock.
export async function joinBookingAsClient(
  bookingId: string,
  projects: readonly string[],
): Promise<ClientJoinOutcome> {
  const projectIds = [...new Set(projects)];
  if (!isClientsStoreConfigured() || !projectIds.length || !ids([bookingId, ...projectIds])) return MISSING;
  const res = await callFunction<{ outcome?: string; booking_id?: string | null }[]>("join_booking_as_client", {
    p_booking: bookingId,
    p_ids: projectIds,
  });
  if ("outcome" in res) return res;
  const row = res.data?.[0];
  if (row?.outcome === "joined" && row.booking_id) return { outcome: "joined", bookingId: row.booking_id };
  return { outcome: pick(row?.outcome, ["money", "missing", "other-booking", "no-email", "mixed"] as const, "missing") };
}

export type LeaveOutcome =
  | { outcome: "left"; dissolved: boolean }
  | { outcome: "missing" | "last" | "money" }
  | SqlMissing;

// Takes one session out of its booking (leave_booking): it loses its
// booking id, the copy of the name and any included package, and the
// booking ends if that left it bare (`dissolved`: no sessions, or one, no
// notes and no money). Refused, writing nothing: `money` when the booking
// holds money and this is its last session; with `keepOne` (the portal),
// `money` for any session of a booking that holds money, and `last` for a
// booking's only session. `missing` when the session isn't in that booking.
export async function leaveBooking(
  projectId: string,
  bookingId: string,
  { keepOne = false }: { keepOne?: boolean } = {},
): Promise<LeaveOutcome> {
  if (!isClientsStoreConfigured() || !ids([projectId, bookingId])) return MISSING;
  const res = await callFunction<{ outcome?: string; dissolved?: boolean }[]>("leave_booking", {
    p_id: projectId,
    p_booking: bookingId,
    p_keep_one: keepOne,
  });
  if ("outcome" in res) return res;
  const row = res.data?.[0];
  if (row?.outcome === "left") return { outcome: "left", dissolved: row.dissolved === true };
  return { outcome: pick(row?.outcome, ["missing", "last", "money"] as const, "missing") };
}

export type DissolveOutcome = { outcome: "dissolved" | "kept" } | SqlMissing;

// Ends a booking left bare (dissolve_booking): no sessions, or one session,
// no notes and no money; the session left loses its booking id, the copy of
// the name and any included package. With no session left its money goes with
// it. `kept` otherwise, or when there's no such booking. Called after a
// session's project is deleted.
export async function dissolveBooking(bookingId: string): Promise<DissolveOutcome> {
  if (!isClientsStoreConfigured() || !ids([bookingId])) return { outcome: "kept" };
  const res = await callFunction<boolean>("dissolve_booking", { p_booking: bookingId });
  if ("outcome" in res) return res;
  return { outcome: res.data === true ? "dissolved" : "kept" };
}

const MERGE_OUTCOMES = [
  "merged",
  "missing",
  "mixed",
  "both-contract",
  "both-retainer",
  "both-terms",
  "notes-too-long",
] as const;
export type MergeOutcome = { outcome: (typeof MERGE_OUTCOMES)[number] } | SqlMissing;

// Joins one booking into another (merge_bookings): `fromId`'s sessions move
// to `intoId` with their addresses stored normalised, its notes follow
// after a blank line, the earlier made date is kept, the payments join
// (`intoId`'s first), the contract and each of the terms come from whichever
// has them, and `fromId` ends. Refused, writing nothing: `mixed` (the two
// don't share one pair), `both-contract` (each has one, a session's own
// counting for a booking with a retainer and no link), `both-retainer`,
// `both-terms` (the same one of package, total or credit on both, or two
// different plans; termsClash in src/lib/booking-money.ts names it),
// `notes-too-long` (the joined notes would pass 5,000 characters, the limit a
// save of the notes has), `missing` (either is gone, or they're one).
export async function mergeBookings(intoId: string, fromId: string): Promise<MergeOutcome> {
  if (!isClientsStoreConfigured() || !ids([intoId, fromId])) return MISSING;
  const res = await callFunction<string>("merge_bookings", { p_into: intoId, p_from: fromId });
  if ("outcome" in res) return res;
  return { outcome: pick(res.data, MERGE_OUTCOMES, "missing") };
}

export type RenameOutcome = { outcome: "renamed" | "missing" | "invalid" } | SqlMissing;

// Renames a booking and every session's copy of its name together
// (rename_booking). `invalid`, writing nothing, for a name that's blank once
// trimmed; one over BOOKING_LABEL_MAX characters is cut there.
export async function renameBooking(bookingId: string, label: string): Promise<RenameOutcome> {
  const name = label.trim().slice(0, BOOKING_LABEL_MAX);
  if (!name) return { outcome: "invalid" };
  if (!isClientsStoreConfigured() || !ids([bookingId])) return MISSING;
  const res = await callFunction<boolean>("rename_booking", { p_id: bookingId, p_label: name });
  if ("outcome" in res) return res;
  return { outcome: res.data === true ? "renamed" : "missing" };
}

// A session to add to a booking. Its people, the client's name, the phone,
// the partner's name and how they pay are copied from `fromId`, one of the
// booking's sessions. It has its own package or is included in another
// session's (never both), and starts at `status`, a status in the flow other
// than New inquiry. `label` and `covered` (bookingCovered when it's added)
// write its first activity entry (addedEntry).
export type NewSession = {
  bookingId: string;
  fromId: string;
  label: string;
  covered: boolean;
  serviceType: string;
  package?: string;
  includedIn?: string;
  eventDate?: string;
  status: string;
};

export type AddSessionOutcome = { outcome: "added"; id: string } | { outcome: "missing" | "invalid" } | SqlMissing;

// Adds a session to a booking (add_booking_session), copying from `fromId`
// in the same statement under the booking's lock, with source `booking`.
// Never a duplicate check and never a new inquiry. `missing` when `fromId`
// isn't in that booking; `invalid`, writing nothing, for both packages at
// once, a New inquiry start or no status.
export async function addBookingSession(input: NewSession): Promise<AddSessionOutcome> {
  const pkg = input.package?.trim() ?? "";
  const included = input.includedIn?.trim() ?? "";
  if ((pkg && included) || !input.status || input.status === "new-inquiry" || !input.serviceType) {
    return { outcome: "invalid" };
  }
  if (!isClientsStoreConfigured() || !ids([input.bookingId, input.fromId])) return MISSING;
  const res = await callFunction<string | null>("add_booking_session", {
    p_booking: input.bookingId,
    p_from: input.fromId,
    p_session: {
      service_type: input.serviceType,
      package: pkg,
      included_in: included,
      event_date: input.eventDate?.trim() ?? "",
      status: input.status,
      status_history: [
        {
          status: input.status,
          changedAt: new Date().toISOString(),
          note: addedEntry(input.label, input.covered, input.status),
        },
      ],
    },
  });
  if ("outcome" in res) return res;
  return res.data ? { outcome: "added", id: res.data } : MISSING;
}

// A bundle's booking as it's started: its name, what changes on the project it
// starts from, the bundle's other sessions in order, its total and its
// payments (startPlan in src/lib/bundle-start.ts works them out).
export type BundleStart = StartPlan & { projectId: string; label: string };

// Starts a bundle's booking from a project in none (start_bundle_booking):
// the booking, its sessions, its terms and its payments, all of them or none.
// Refused, writing nothing, as joinBooking is; a step refused after that
// throws, with everything before it undone.
export async function startBundleBooking(input: BundleStart): Promise<JoinOutcome> {
  if (!isClientsStoreConfigured() || !ids([input.projectId])) return MISSING;
  const at = new Date().toISOString();
  const { project } = input;
  const res = await callFunction<JoinRow[]>("start_bundle_booking", {
    p_id: input.projectId,
    p_label: input.label,
    p_project: { package: project.package, event_date: project.eventDate, project_name: project.projectName },
    p_sessions: input.sessions.map((s) => ({
      service_type: s.serviceType,
      included_in: s.includedIn,
      event_date: s.eventDate,
      project_name: s.projectName,
      status: s.status,
      status_history: [{ status: s.status, changedAt: at, note: addedEntry(input.label, false, s.status) }],
    })),
    p_terms: { plan: "total", package: project.package, total: input.totalCents },
    p_payments: input.payments.map(
      ({ kind, label, amountCents, dueAt }): BookingPayment => ({ id: randomUUID(), kind, label, amountCents, dueAt, addedAt: at }),
    ),
  });
  return "outcome" in res ? res : joinedOr(res.data);
}

export type AddressOutcome =
  | { outcome: "done" | "cc" | "taken" | "changed" | "client-elsewhere" | "missing" }
  | SqlMissing;

// Changes one address of a booking's pair on every session, or on none
// (replace_booking_address), both addresses normalised first. `from` becomes
// `to` wherever it is the client's or the partner's; `from` null sets `to`
// as every session's partner (none had one); `to` null takes the partner
// `from` off every session. Refused, writing nothing: `cc` (`to` is on a
// session's Cc list), `taken` (`to` is already in the pair), `changed` (a
// session's pair no longer holds `from`, or already has a partner),
// `client-elsewhere` (the partner to take off is a session's client),
// `missing` (no booking, no sessions, or neither address given).
export async function replaceBookingAddress(
  bookingId: string,
  from: string | null,
  to: string | null,
): Promise<AddressOutcome> {
  const was = from ? normalizeEmail(from) || null : null;
  const now = to ? normalizeEmail(to) || null : null;
  if (!isClientsStoreConfigured() || !ids([bookingId]) || (!was && !now)) return MISSING;
  const res = await callFunction<string>("replace_booking_address", { p_booking: bookingId, p_from: was, p_to: now });
  if ("outcome" in res) return res;
  return {
    outcome: pick(res.data, ["done", "cc", "taken", "changed", "client-elsewhere", "missing"] as const, "missing"),
  };
}

export type SaveAiOutcome = { outcome: "saved" | "missing" } | SqlMissing;

// Saves one kind of what the AI tools worked out for a booking
// (save_booking_ai_result), leaving its other kinds as they are. `missing`
// for an id that isn't one, and for a booking that ended meanwhile, with
// nothing saved; `sql-missing` when the store lacks the function
// or the column (the caller then saves on the session, and reports it).
export async function saveBookingAiResult<K extends BookingAiKind>(
  bookingId: string,
  kind: K,
  result: NonNullable<BookingAiResults[K]>,
): Promise<SaveAiOutcome> {
  if (!isClientsStoreConfigured() || !ids([bookingId])) return MISSING;
  const { data, error } = await db().rpc("save_booking_ai_result", { p_id: bookingId, p_kind: kind, p_result: result });
  if (missingFunction(error, FUNCTIONS) || missingColumn(error, AI_COLUMN)) return SQL_MISSING;
  if (error) throw error;
  return data === true ? { outcome: "saved" } : MISSING;
}

export type NotesOutcome = { outcome: "saved" | "missing" | "invalid" } | SqlMissing;

// Saves the owner's notes on a booking, whole but trimmed: notes of only
// spaces, tabs or blank lines are saved as none, as the page's "has notes"
// and the SQL's btrim (dissolve_booking, merge_bookings) both then read them.
// `invalid`, writing nothing, past BOOKING_NOTES_MAX characters (never cut);
// `missing` when there's no such booking.
export async function setBookingNotes(bookingId: string, written: string): Promise<NotesOutcome> {
  if (written.length > BOOKING_NOTES_MAX) return { outcome: "invalid" };
  const notes = written.trim();
  if (!isClientsStoreConfigured() || !ids([bookingId])) return MISSING;
  const { data, error } = await db()
    .from(TABLE)
    .update({ notes, updated_at: new Date().toISOString() })
    .eq("id", bookingId)
    .select("id");
  if (tableMissing(error, "admin/booking")) return SQL_MISSING;
  if (error) throw error;
  return { outcome: data?.length ? "saved" : "missing" };
}

// ── The booking's money ──
//
// Each is one SQL function, which locks the booking before it checks
// anything. The caller has checked what it was given (a web address that
// isn't a stored file, an amount in cents, a calendar day, the lengths in
// src/lib/bookings.ts); the store keeps the rules that need the row.

export type SavedOutcome = { outcome: "saved" | "missing" } | SqlMissing;

// Sets the contract's link, or with null takes it off (set_booking_contract).
// A new address counts as added now; the same one keeps its day.
export async function setBookingContract(bookingId: string, url: string | null): Promise<SavedOutcome> {
  if (!isClientsStoreConfigured() || !ids([bookingId])) return MISSING;
  const res = await callFunction<boolean>("set_booking_contract", { p_booking: bookingId, p_url: url });
  if ("outcome" in res) return res;
  return res.data === true ? { outcome: "saved" } : MISSING;
}

export type NewPayment = Omit<BookingPayment, "id" | "addedAt">;
export type AddPaymentOutcome =
  | { outcome: "added"; id: string }
  | { outcome: "missing" | "retainer" | "full" }
  | SqlMissing;

// Adds a payment at the end of the list (add_booking_payment), added now.
// `retainer` when it would be a second one; `full` past BOOKING_PAYMENTS_MAX.
export async function addBookingPayment(bookingId: string, payment: NewPayment): Promise<AddPaymentOutcome> {
  if (!isClientsStoreConfigured() || !ids([bookingId])) return MISSING;
  const id = randomUUID();
  const { kind, label, amountCents, dueAt, url, paidAt } = payment;
  const added: BookingPayment = { id, kind, label, amountCents, dueAt, url, paidAt, addedAt: new Date().toISOString() };
  const res = await callFunction<string>("add_booking_payment", { p_booking: bookingId, p_payment: added });
  if ("outcome" in res) return res;
  if (res.data === "added") return { outcome: "added", id };
  return { outcome: pick(res.data, ["missing", "retainer", "full"] as const, "missing") };
}

// The changes to one payment: only the keys named are written, and a null
// clears one.
export type PaymentPatch = Partial<Pick<BookingPayment, "kind" | "label">> & {
  [K in "amountCents" | "dueAt" | "url" | "paidAt"]?: BookingPayment[K] | null;
};
export type PatchPaymentOutcome = { outcome: "saved" | "missing" | "retainer" } | SqlMissing;

// Changes one payment (patch_booking_payment). `missing` when the booking or
// the payment is gone; `retainer`, writing nothing, when it would become a
// second one.
export async function patchBookingPayment(
  bookingId: string,
  paymentId: string,
  patch: PaymentPatch,
): Promise<PatchPaymentOutcome> {
  if (!isClientsStoreConfigured() || !ids([bookingId]) || !paymentId) return MISSING;
  // A key left undefined is dropped on the way, so it changes nothing.
  const { kind, label, amountCents, dueAt, url, paidAt } = patch;
  const res = await callFunction<string>("patch_booking_payment", {
    p_booking: bookingId,
    p_payment_id: paymentId,
    p_patch: { kind, label, amountCents, dueAt, url, paidAt },
  });
  if ("outcome" in res) return res;
  return { outcome: pick(res.data, ["saved", "missing", "retainer"] as const, "missing") };
}

export type RemovePaymentOutcome = { outcome: "removed" | "missing" } | SqlMissing;

// Takes a payment off the booking, its paid day with it
// (remove_booking_payment). `missing` when the booking or the payment is gone.
export async function removeBookingPayment(bookingId: string, paymentId: string): Promise<RemovePaymentOutcome> {
  if (!isClientsStoreConfigured() || !ids([bookingId]) || !paymentId) return MISSING;
  const res = await callFunction<boolean>("remove_booking_payment", { p_booking: bookingId, p_payment_id: paymentId });
  if ("outcome" in res) return res;
  return res.data === true ? { outcome: "removed" } : MISSING;
}

// The changes to a booking's terms: only the keys named are written, and a
// null (or a name or note left blank) clears one.
export type TermsPatch = {
  plan?: BookingPlan | null;
  packageName?: string | null;
  totalCents?: number | null;
  creditCents?: number | null;
  creditNote?: string | null;
};
export type TermsOutcome = { outcome: "saved" | "missing" | "credit" } | SqlMissing;

const written = (text: string | null | undefined) => (text === undefined ? undefined : text?.trim() || null);

// Changes a booking's plan, package, total and credit (set_booking_terms).
// `credit`, writing nothing, when a new total or credit would leave the
// credit over the total. A note isn't kept without a credit.
export async function setBookingTerms(bookingId: string, patch: TermsPatch): Promise<TermsOutcome> {
  if (!isClientsStoreConfigured() || !ids([bookingId])) return MISSING;
  const res = await callFunction<string>("set_booking_terms", {
    p_booking: bookingId,
    p_patch: {
      plan: patch.plan,
      package: written(patch.packageName),
      total: patch.totalCents,
      credit: patch.creditCents,
      note: written(patch.creditNote),
    },
  });
  if ("outcome" in res) return res;
  return { outcome: pick(res.data, ["saved", "missing", "credit"] as const, "missing") };
}

// Sets how they'll pay on every session of a booking together, or with null
// clears it (set_booking_payment_method).
export async function setBookingPaymentMethod(bookingId: string, method: string | null): Promise<SavedOutcome> {
  if (!isClientsStoreConfigured() || !ids([bookingId])) return MISSING;
  const res = await callFunction<boolean>("set_booking_payment_method", { p_booking: bookingId, p_method: method });
  if ("outcome" in res) return res;
  return res.data === true ? { outcome: "saved" } : MISSING;
}

export type MovePaperOutcome =
  | { outcome: "moved" | "missing" | "contract" | "retainer" | "full" }
  | SqlMissing;

// Moves Julian's contract or invoice from a session's links up to its
// booking (move_to_booking), with the day it was added and an invoice's due
// and paid days; an invoice arrives with no amount, a contract without its
// label. The entry is matched by its id and the address the caller checked.
// Refused, writing nothing: `missing` (the booking, the session in it or the
// entry is gone), `contract` or `retainer` (the booking has one), `full`.
export async function moveToBooking(input: {
  bookingId: string;
  projectId: string;
  documentId: string;
  url: string;
  as: "contract" | "retainer" | "payment";
}): Promise<MovePaperOutcome> {
  if (!isClientsStoreConfigured() || !ids([input.bookingId, input.projectId]) || !input.documentId) return MISSING;
  const res = await callFunction<string>("move_to_booking", {
    p_booking: input.bookingId,
    p_id: input.projectId,
    p_doc_id: input.documentId,
    p_url: input.url,
    p_as: input.as,
  });
  if ("outcome" in res) return res;
  return { outcome: pick(res.data, ["moved", "missing", "contract", "retainer", "full"] as const, "missing") };
}

export type ConfirmSessionsOutcome =
  | { outcome: "confirmed"; moved: string[] }
  | { outcome: "missing" }
  | SqlMissing;

// What the booking welcome does to the booking's other sessions
// (confirm_booking_sessions): `sessionIds` are welcomeMoves'. Each still at
// Booked moves to Contract signed with `note` in its log, and a follow-up
// whose note is one of `settles` is cleared on any of them. Answers the ids
// moved (none for no ids, without a call); `missing` when the booking is
// gone.
export async function confirmBookingSessions(
  bookingId: string,
  sessionIds: readonly string[],
  { note, settles }: { note: string; settles: Iterable<string> },
): Promise<ConfirmSessionsOutcome> {
  if (!sessionIds.length) return { outcome: "confirmed", moved: [] };
  if (!isClientsStoreConfigured() || !ids([bookingId, ...sessionIds])) return MISSING;
  const res = await callFunction<string[] | null>("confirm_booking_sessions", {
    p_booking: bookingId,
    p_ids: [...sessionIds],
    p_entry: { status: "contract-signed", changedAt: new Date().toISOString(), note },
    p_settles: [...settles],
  });
  if ("outcome" in res) return res;
  return res.data ? { outcome: "confirmed", moved: res.data } : MISSING;
}
