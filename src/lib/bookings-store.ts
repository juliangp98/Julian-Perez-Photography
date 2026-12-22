// Server-only: every read and write of the bookings table and its SQL
// functions (supabase/schema.sql). A booking's row holds only what spans its
// sessions (its name, the owner's notes and when it was made); its sessions
// are projects whose `bundle_id` is the booking's id, read through
// src/lib/clients.ts, which this module imports and which never imports it.
// Every write that puts a session in a booking, takes one out or changes the
// pair of addresses its sessions share is one SQL function call, which takes
// the booking's row lock first, so the pair holds whoever writes at once. The
// rules over the sessions are src/lib/bookings.ts's.
//
// A store without the bookings SQL (a deploy ahead of it): a read that finds
// the table missing answers as if no booking existed, so every project reads
// as a one-off, and is reported once per process at warning; a write answers
// `sql-missing`, which its route answers with 503 (BOOKING_REFUSAL.sqlMissing).
//
// Portal code reads a booking through getBooking, listBookings and
// getBookingSessionsForEmail alone, never bookingOf, which reads the owner's
// projection. What the AI tools saved for a booking (its thread summary) is
// read only when an owner's read asks for it (getBooking's `aiResults`,
// bookingOf). A store without the column reads the booking without it, noted
// once and reported at warning.

import "server-only";
import * as Sentry from "@sentry/nextjs";
import {
  countBookingMembers,
  db,
  isClientsStoreConfigured,
  isRecordId,
  listBookingMembers,
  normalizeEmail,
  ownedBookingRows,
  type ClientRecordFull,
  type OwnedProject,
} from "@/lib/clients";
import {
  BOOKING_LABEL_MAX,
  BOOKING_NOTES_MAX,
  addedEntry,
  bookingContact,
  bookingPair,
  contactOn,
  currentSession,
  sessionOrder,
  type BookingAiKind,
  type BookingAiResults,
  type BookingContactOn,
  type BookingRow,
  type BookingTag,
  type BookingView,
  type ContactSession,
} from "@/lib/bookings";
import { listSentEmails } from "@/lib/messages";
import { missingColumn, missingFunction, missingTable } from "@/lib/missing-column";
import { sentTemplates } from "@/lib/next-step";
import { sessionName, sessionNames } from "@/lib/project-name";
import { studioToday } from "@/lib/field-format";

const TABLE = "bookings";
const ROW_SELECT = "id, label, notes, createdAt:created_at";
const AI_SELECT = ", aiResults:ai_results";
const TABLE_NAME = /\bbookings\b/;
const AI_COLUMN = /\bai_results\b/;
const FUNCTIONS =
  /\b(join_booking|leave_booking|dissolve_booking|merge_bookings|rename_booking|add_booking_session|replace_booking_address|save_booking_ai_result)\b/;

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

// ── Reads ──

// One booking by its id, or null: no such row, an id that isn't one, or no
// table yet. With `aiResults` (an owner's read), what the AI tools saved for
// it too, while the store has the column.
export async function getBooking(
  id: string | null | undefined,
  route = STORE_ROUTE,
  { aiResults = false }: { aiResults?: boolean } = {},
): Promise<BookingRow | null> {
  if (!id || !isRecordId(id) || !usable()) return null;
  const read = () =>
    db()
      .from(TABLE)
      .select(ROW_SELECT + (aiResults && aiColumnPresent ? AI_SELECT : ""))
      .eq("id", id)
      .maybeSingle();
  let { data, error } = await read();
  if (tableMissing(error, route)) return null;
  if (aiColumnMissing(error, route)) ({ data, error } = await read());
  if (error) throw error;
  const row = (data as BookingRow | null) ?? null;
  if (!row || !aiResults) return row;
  return { ...row, aiResults: row.aiResults ?? {} };
}

// Ids per read, so a long list never makes an address too long to send.
const IDS_PER_READ = 100;

// The bookings among these ids (blanks, repeats and ids that aren't one
// left out), by id. Empty before the table exists.
export async function listBookings(
  ids: readonly (string | null | undefined)[],
  route = STORE_ROUTE,
): Promise<Map<string, BookingRow>> {
  const out = new Map<string, BookingRow>();
  const wanted = [...new Set(ids.filter((id): id is string => !!id && isRecordId(id)))];
  if (!wanted.length || !usable()) return out;
  const chunks: string[][] = [];
  for (let i = 0; i < wanted.length; i += IDS_PER_READ) chunks.push(wanted.slice(i, i + IDS_PER_READ));
  const results = await Promise.all(chunks.map((chunk) => db().from(TABLE).select(ROW_SELECT).in("id", chunk)));
  for (const { data, error } of results) {
    if (tableMissing(error, route)) return new Map();
    if (error) throw error;
    for (const row of (data as BookingRow[] | null) ?? []) out.set(row.id, row);
  }
  return out;
}

// The booking a project is a session of, read whole for the owner's pages
// and routes: its row, every session in session order (the owner's full
// projection) and the templates each has been sent (sentTemplates, from one
// read of their emails). Null for a one-off: no `bundle_id`, or one no
// booking names. Never called by portal code.
export async function bookingOf(
  record: { bundleId?: string | null },
  route = STORE_ROUTE,
): Promise<BookingView<ClientRecordFull> | null> {
  const booking = await getBooking(record.bundleId, route, { aiResults: true });
  if (!booking) return null;
  const sessions = sessionOrder(await listBookingMembers(booking.id));
  const sends = await listSentEmails(sessions.map((s) => s.id));
  const sent = new Map(sessions.map((s) => [s.id, sentTemplates(sends.get(s.id) ?? [], s.statusHistory ?? [])]));
  return { booking, sessions, sent };
}

// What attachBookings reads of a row: its id and `bundle_id`, and for the
// booking's last contact, its pair, status, when each side last wrote, its
// marks, and what names and orders it as a session.
export type BookingTagRecord = ContactSession & {
  bundleId?: string;
  email?: string;
  partnerEmail?: string;
  projectName?: string;
  serviceType?: string;
  eventDate?: string;
  createdAt?: string;
};

// Tags rows (the board's, listClients()) with their booking (BookingTag),
// from one read of the bookings their `bundle_id`s name: `booking` on a
// session, and `rawGroup` on a row whose `bundle_id` no booking names while
// two or more of these rows hold it. A lone raw `bundle_id` tags nothing.
// A session's `booking` carries the booking's last contact (bookingContact
// over the view's values of the sessions among these rows that share its
// pair, so a session whose pair was broken by hand counts alone, as on its
// page), as that session reads it (contactOn), the holder named as the
// booking names its sessions. `today` is the studio's day the marks are read
// on (the day Today's rows are worked out for).
export async function attachBookings<T extends { id: string } & BookingTagRecord>(
  records: readonly T[],
  route = STORE_ROUTE,
  { today = studioToday() }: { today?: string } = {},
): Promise<(T & BookingTag)[]> {
  const bookings = await listBookings(
    records.map((r) => r.bundleId),
    route,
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
  for (const list of members.values()) {
    const ordered = sessionOrder(list);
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
    if (booking) return { ...r, booking: { id: booking.id, label: booking.label, ...contactOf(r) } };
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
// no booking.
export type BookingSessionsForEmail = { sessions: OwnedProject[]; currentId?: string; total: number };

export async function getBookingSessionsForEmail(
  booking: Pick<BookingRow, "id"> | null | undefined,
  email: string,
): Promise<BookingSessionsForEmail> {
  if (!booking) return { sessions: [], total: 0 };
  const e = normalizeEmail(email);
  const [rows, total] = await Promise.all([ownedBookingRows(booking.id, e), countBookingMembers(booking.id)]);
  const ordered = sessionOrder(rows);
  const current = currentSession(ordered);
  const sessions = ordered.map((row) => {
    const { createdAt: _created, matchedBy, ...record } = row;
    void _created;
    return { ...record, viewer: { email: e, as: matchedBy } };
  });
  return { sessions, total, ...(current ? { currentId: current.id } : {}) };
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
  const res = await callFunction<{ outcome?: string; booking_id?: string | null }[]>("join_booking", {
    p_booking: input.bookingId || null,
    p_label: input.label ?? null,
    p_ids: projectIds,
  });
  if ("outcome" in res) return res;
  const row = res.data?.[0];
  if (row?.outcome === "joined" && row.booking_id) return { outcome: "joined", bookingId: row.booking_id };
  return { outcome: pick(row?.outcome, ["missing", "other-booking", "no-email", "mixed"] as const, "missing") };
}

export type LeaveOutcome =
  | { outcome: "left"; dissolved: boolean }
  | { outcome: "missing" | "last" }
  | SqlMissing;

// Takes one session out of its booking (leave_booking): it loses its
// booking id, the copy of the name and any included package, and the
// booking ends if that left it bare (`dissolved`: no sessions, or one and no
// notes). With `keepOne` (the portal), a booking's only session is refused
// (`last`). `missing` when the session isn't in that booking.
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
  return { outcome: pick(row?.outcome, ["missing", "last"] as const, "missing") };
}

export type DissolveOutcome = { outcome: "dissolved" | "kept" } | SqlMissing;

// Ends a booking left bare (dissolve_booking): no sessions, or one session
// and no notes; the session left loses its booking id, the copy of the name
// and any included package. `kept` otherwise, or when there's no such
// booking. Called after a session's project is deleted.
export async function dissolveBooking(bookingId: string): Promise<DissolveOutcome> {
  if (!isClientsStoreConfigured() || !ids([bookingId])) return { outcome: "kept" };
  const res = await callFunction<boolean>("dissolve_booking", { p_booking: bookingId });
  if ("outcome" in res) return res;
  return { outcome: res.data === true ? "dissolved" : "kept" };
}

export type MergeOutcome = { outcome: "merged" | "missing" | "mixed" | "notes-too-long" } | SqlMissing;

// Joins one booking into another (merge_bookings): `fromId`'s sessions move
// to `intoId` with their addresses stored normalised, its notes follow
// after a blank line, the earlier made date is kept, and `fromId` ends.
// Refused, writing nothing: `mixed` (the two don't share one pair),
// `notes-too-long` (the joined notes would pass 5,000 characters, the limit
// a save of the notes has), `missing` (either is gone, or they're one).
export async function mergeBookings(intoId: string, fromId: string): Promise<MergeOutcome> {
  if (!isClientsStoreConfigured() || !ids([intoId, fromId])) return MISSING;
  const res = await callFunction<string>("merge_bookings", { p_into: intoId, p_from: fromId });
  if ("outcome" in res) return res;
  return { outcome: pick(res.data, ["merged", "missing", "mixed", "notes-too-long"] as const, "missing") };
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
