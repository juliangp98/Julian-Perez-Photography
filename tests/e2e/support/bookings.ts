import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { patchProject, testStore } from "./test-store";

// The one home of the specs' booking helpers: making a booking and adding a
// session through the owner's own route (/api/admin/booking, as the
// signed-in adminRequest), seeding a group the way older code made one (a
// raw `bundle_id` that no booking names), running the backfill, and calling
// a booking's SQL functions straight on the test store (supabase/schema.sql),
// with the service role, as src/lib/bookings-store.ts does.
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
  if (rest.length) {
    const linked = await request.post(ROUTE, { data: { action: "link", bookingId, projectIds: rest } });
    if (!linked.ok()) throw new Error(`Adding projects to the test booking failed (${await refusal(linked)}).`);
  }
  return bookingId;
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
  | "backfill_bookings";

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
