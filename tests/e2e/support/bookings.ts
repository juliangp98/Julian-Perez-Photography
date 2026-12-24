import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { newProject, patchProject, seededSummary, stampedAddress, testStore, type SummarySeed } from "./test-store";
import type { SavedThreadSummary } from "../../../src/lib/ai/thread-summary";
import type { BookingPayment, BookingPlan } from "../../../src/lib/bookings";
import { shiftDay, studioToday } from "../../../src/lib/field-format";
import { projectDisplayName, sessionName } from "../../../src/lib/project-name";

// The one home of the specs' booking helpers: making a booking, adding a
// session, and linking projects in or taking one out through the owner's own
// route (/api/admin/booking, as the signed-in adminRequest), seeding a group
// the way older code made one (a raw `bundle_id` that no booking names),
// running the backfill, calling a booking's SQL functions straight on the
// test store (supabase/schema.sql), with the service role, as
// src/lib/bookings-store.ts does, setting and reading the contract, payments
// and terms a booking holds, and seeding and reading the thread summary it
// keeps.
//
// The test store is shared by every shard, every local run and every other
// branch, so each helper touches only the rows a test names: the backfill is
// always given the test's own group ids (a bare run would turn another
// test's group into a booking, or clear another branch's lone `bundle_id`),
// and a group seeded for anything but the backfill's own tests is seeded
// with different people on it, so no backfill makes a booking of it or
// clears it.

const ROUTE = "/api/admin/booking";

const idOf = (project: string | { id: string }) => (typeof project === "string" ? project : project.id);

// A route's answer as a line for a thrown error: its status and its words.
async function refusal(res: { status(): number; text(): Promise<string> }): Promise<string> {
  const text = await res.text().catch(() => "");
  return `${res.status()}${text ? `: ${text.slice(0, 200)}` : ""}`;
}

// Makes a booking named `label` of these projects through the owner's route:
// "Turn into a booking" on the first, then "Add projects" with the rest.
// Answers the booking's id. Throws when the route refuses either.
export async function newBooking(
  request: APIRequestContext,
  projects: readonly (string | { id: string })[],
  label: string,
): Promise<string> {
  const [first, ...rest] = projects.map(idOf);
  if (!first) throw new Error("A test booking needs a project.");
  const made = await request.post(ROUTE, { data: { action: "create", projectId: first, label } });
  if (!made.ok()) throw new Error(`Making the test booking failed (${await refusal(made)}).`);
  const { bookingId } = (await made.json()) as { bookingId?: string };
  if (!bookingId) throw new Error("Making the test booking answered no booking id.");
  if (rest.length) await linkProjects(request, bookingId, rest);
  return bookingId;
}

// "Add projects": puts these projects in the booking through the owner's
// route. Throws when the route refuses.
export async function linkProjects(
  request: APIRequestContext,
  bookingId: string,
  projects: readonly (string | { id: string })[],
): Promise<void> {
  const linked = await request.post(ROUTE, { data: { action: "link", bookingId, projectIds: projects.map(idOf) } });
  if (!linked.ok()) throw new Error(`Adding projects to the test booking failed (${await refusal(linked)}).`);
}

// "Take out": takes a session out of its booking through the owner's route,
// and answers whether that ended the booking. Throws when the route refuses.
export async function takeOut(request: APIRequestContext, project: string | { id: string }): Promise<boolean> {
  const res = await request.post(ROUTE, { data: { action: "unlink", projectId: idOf(project) } });
  if (!res.ok()) throw new Error(`Taking the test session out failed (${await refusal(res)}).`);
  return ((await res.json()) as { dissolved?: boolean }).dissolved === true;
}

// One session of a test booking: the project as newProject answers it, its
// day, its name inside the booking (`session`, sessionNames') and the
// project's own name (`title`, projectDisplayName's), as the pages show them.
export type TestSession = Awaited<ReturnType<typeof newProject>> & { day: string; session: string; title: string };

// One client's engagement (a hundred days out) and wedding (two hundred) in a
// booking named `label`, so the engagement comes first in session order.
// `engagement` and `wedding` set columns on each before they join: a status,
// or the people when the two hold them in different roles (the pair of
// addresses must still match).
export async function engagementAndWedding(
  request: APIRequestContext,
  tag: string,
  {
    label = `E2E ${tag} booking`,
    engagement = {},
    wedding = {},
  }: { label?: string; engagement?: Record<string, unknown>; wedding?: Record<string, unknown> } = {},
): Promise<{ id: string; label: string; engagement: TestSession; wedding: TestSession }> {
  const email = stampedAddress(`${tag} client`);
  const make = async (
    kind: string,
    serviceType: string,
    days: number,
    columns: Record<string, unknown>,
  ): Promise<TestSession> => {
    const day = shiftDay(studioToday(), { days });
    const p = await newProject(request, `${tag} ${kind}`, { email, serviceType, eventDate: day });
    if (Object.keys(columns).length) await patchProject(p.id, columns);
    const given = columns as { email?: string; client_name?: string; project_name?: string };
    const name = given.client_name ?? p.name;
    const named = { clientName: name, projectName: given.project_name, serviceType, eventDate: day };
    return {
      ...p,
      email: given.email ?? p.email,
      name,
      day,
      session: sessionName(named),
      title: projectDisplayName(named),
    };
  };
  const made = {
    wedding: await make("wedding", "weddings", 200, wedding),
    engagement: await make("engagement", "engagements-couples", 100, engagement),
  };
  return { id: await newBooking(request, [made.wedding, made.engagement], label), label, ...made };
}

// What "Add a session" takes, as the route's add-session action does. The
// package: none yet, the session's own (a package of its service), or the
// package of another session of the booking that includes it. `label` names
// the booking made first when `from` is a one-off.
export type SessionFields = {
  serviceType: string;
  status: string;
  pkg?: { kind: "none" } | { kind: "own"; name: string } | { kind: "included"; name: string };
  eventDate?: string;
  label?: string;
};

// Adds a session through the owner's route, from `from` (a session of the
// booking, or a one-off with `label`). Answers the new session's id, its name
// and whether the booking covered it. Throws when the route refuses; a spec
// that checks a refusal posts the action itself.
export async function addSession(
  request: APIRequestContext,
  from: string | { id: string },
  fields: SessionFields,
): Promise<{ id: string; name: string; covered: boolean }> {
  const res = await request.post(ROUTE, {
    data: { ...fields, action: "add-session", projectId: idOf(from), pkg: fields.pkg ?? { kind: "none" } },
  });
  if (!res.ok()) throw new Error(`Adding the test session failed (${await refusal(res)}).`);
  const body = (await res.json()) as { id?: string; name?: string; covered?: boolean };
  if (!body.id) throw new Error("Adding the test session answered no session id.");
  return { id: body.id, name: body.name ?? "", covered: body.covered === true };
}

// Puts projects in a group the way older code did: the same `bundle_id`
// (a fresh one unless given) and `bundle_label` written straight onto each,
// with no booking. Answers the id. Only the backfill's own tests seed a
// group whose people match; any other test seeds one with different people
// on it (a partner on one only, say), which no backfill makes a booking of.
export async function seedBundle(
  projects: readonly (string | { id: string })[],
  bundleId: string = randomUUID(),
  label = "E2E group",
): Promise<string> {
  for (const project of projects) await patchProject(idOf(project), { bundle_id: bundleId, bundle_label: label });
  return bundleId;
}

// What a backfill did, within the ids it was given.
export type BackfillCounts = { made: number; cleared: number; leftMixed: number };

// Runs backfill_bookings on these group ids alone. Never bare: the store is
// shared, and a bare run acts on every group in it.
export async function runBackfill(bundleIds: readonly string[]): Promise<BackfillCounts> {
  if (!bundleIds.length) throw new Error("A test backfill is always given the test's own group ids.");
  const rows = (await callBookingFunction("backfill_bookings", { p_bundle_ids: [...bundleIds] })) as
    | { made?: number; cleared?: number; left_mixed?: number }[]
    | null;
  const row = rows?.[0] ?? {};
  return { made: row.made ?? 0, cleared: row.cleared ?? 0, leftMixed: row.left_mixed ?? 0 };
}

// The booking functions a spec may call straight on the store.
export type BookingFunction =
  | "booking_pair"
  | "join_booking"
  | "dissolve_booking"
  | "leave_booking"
  | "merge_bookings"
  | "rename_booking"
  | "add_booking_session"
  | "replace_booking_address"
  | "save_booking_ai_result"
  | "backfill_bookings"
  | "booking_holds_money"
  | "join_booking_as_client"
  | "set_booking_contract"
  | "add_booking_payment"
  | "patch_booking_payment"
  | "remove_booking_payment"
  | "set_booking_terms"
  | "set_booking_payment_method"
  | "move_to_booking"
  | "confirm_booking_sessions"
  | "start_bundle_booking";

// Calls one of a booking's SQL functions with the service role, its
// arguments by their SQL names (p_booking, p_ids, ...), and answers what it
// returned as the store sends it (a table function's rows as an array).
// Throws when the call fails. backfill_bookings goes through runBackfill,
// which always passes the test's own ids.
export async function callBookingFunction(name: BookingFunction, args: Record<string, unknown>): Promise<unknown> {
  const db = testStore();
  if (!db) throw new Error("The test store isn't configured (.env.test).");
  if (name === "backfill_bookings" && !(Array.isArray(args.p_bundle_ids) && args.p_bundle_ids.length)) {
    throw new Error("A test backfill is always given the test's own group ids.");
  }
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(`Calling ${name} on the test store failed: ${error.message}`);
  return data;
}

// A booking's row as the store holds it, or null when there's none.
export async function readBooking(
  id: string,
): Promise<{ id: string; label: string; notes: string; created_at: string; updated_at: string } | null> {
  const db = testStore();
  if (!db) throw new Error("The test store isn't configured (.env.test).");
  const { data, error } = await db
    .from("bookings")
    .select("id, label, notes, created_at, updated_at")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`Reading the test booking failed: ${error.message}`);
  return (data as { id: string; label: string; notes: string; created_at: string; updated_at: string } | null) ?? null;
}

// A booking's money columns, by their SQL names. `payments` holds each
// payment as it's stored (BookingPayment in src/lib/bookings.ts).
export type MoneyColumns = {
  contract_url: string | null;
  contract_added_at: string | null;
  payments: BookingPayment[];
  plan: BookingPlan | null;
  package_name: string | null;
  total_cents: number | null;
  credit_cents: number | null;
  credit_note: string | null;
};

// Writes money columns straight onto a booking, past the route's checks: a
// contract link with the day it was added, payments, or the terms. A
// contract link given without its day counts as added now.
export async function bookingMoney(id: string, columns: Partial<MoneyColumns>): Promise<void> {
  const db = testStore();
  if (!db) throw new Error("The test store isn't configured (.env.test).");
  const dated =
    columns.contract_url && columns.contract_added_at === undefined
      ? { ...columns, contract_added_at: new Date().toISOString() }
      : columns;
  const { data, error } = await db.from("bookings").update(dated).eq("id", id).select("id");
  if (error) throw new Error(`Setting the test booking's money failed: ${error.message}`);
  if (!data?.length) throw new Error(`There is no test booking ${id} to set money on.`);
}

// A booking's money columns as the store holds them, or null when there's no
// such booking.
export async function readBookingMoney(id: string): Promise<MoneyColumns | null> {
  const db = testStore();
  if (!db) throw new Error("The test store isn't configured (.env.test).");
  const { data, error } = await db
    .from("bookings")
    .select(
      "contract_url, contract_added_at, payments, plan, package_name, total_cents, credit_cents, credit_note",
    )
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`Reading the test booking's money failed: ${error.message}`);
  return (data as MoneyColumns | null) ?? null;
}

// The thread summary a booking keeps (its ai_results["thread-summary"]), or
// undefined when it has none or there's no such booking.
export async function bookingSummary(id: string): Promise<SavedThreadSummary | undefined> {
  const db = testStore();
  if (!db) throw new Error("The test store isn't configured (.env.test).");
  const { data, error } = await db.from("bookings").select("ai_results").eq("id", id).maybeSingle();
  if (error) throw new Error(`Reading the test booking's summary failed: ${error.message}`);
  return (data?.ai_results as Record<string, SavedThreadSummary> | null | undefined)?.["thread-summary"];
}

// Writes a saved thread summary straight onto a booking, as the AI route
// saves one: it read these sessions, and covers their messages (seededSummary
// says which, and what it reads as).
export async function seedBookingSummary(
  id: string,
  sessions: readonly (string | { id: string })[],
  opts: SummarySeed = {},
): Promise<void> {
  const ids = sessions.map(idOf);
  const saved = await seededSummary(ids, opts);
  await callBookingFunction("save_booking_ai_result", {
    p_id: id,
    p_kind: "thread-summary",
    p_result: { ...saved, through: { ...saved.through, sessions: ids } },
  });
}
