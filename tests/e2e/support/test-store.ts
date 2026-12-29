import { createHash } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { SETTINGS_PREFIX } from "./settings-prefix";
import { STORE_KEY, STORE_URL } from "./own-store";
import type { SavedThreadSummary, ThreadSummaryResult } from "../../../src/lib/ai/thread-summary";
import { shiftDay, studioToday } from "../../../src/lib/field-format";
import { parseRich, textOf } from "../../../src/lib/rich-text";

// Direct access to the test store (the run's own database, store-server.mjs),
// for the suite's setup, for putting a project or its thread into a state the
// site's own routes can't reach in a line or two (a saved questionnaire, an
// alert whose saved id was lost), and for reading back the rows the site
// wrote. Returns null when the run has no store.
export function testStore(): SupabaseClient | null {
  if (process.env.E2E_STORE !== "1") return null;
  return createClient(STORE_URL, STORE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

// Set columns on one project row directly, any column by its name
// (plan_summary_html among them, which seedPlan writes beside its text, and
// included_in, the package that includes a booking's session). A booking's
// own rows and its sessions' membership go through support/bookings.ts.
export async function patchProject(id: string, columns: Record<string, unknown>) {
  const db = testStore();
  if (!db) throw new Error("This run has no store (support/own-store.ts).");
  const { error } = await db.from("client_records").update(columns).eq("id", id);
  if (error) throw new Error(`Patching the test project failed: ${error.message}`);
}

// Writes a project's plan as saving the plan form does: the HTML in
// plan_summary_html and the text derived from it in plan_summary. `text`
// given apart stands for a plan whose two columns disagree (an older page, a
// rollback), which the portal and the editor read from the text. `html: null`
// is a plan of text alone, as written before the editor (the text "" unless
// given).
export async function seedPlan(id: string, plan: { html: string | null; text?: string }) {
  const text = plan.text ?? (plan.html === null ? "" : textOf(parseRich(plan.html)));
  await patchProject(id, { plan_summary: text, plan_summary_html: plan.html });
}

// Read columns of one project row directly.
export async function readProject(id: string, columns: string): Promise<Record<string, unknown>> {
  const db = testStore();
  if (!db) throw new Error("This run has no store (support/own-store.ts).");
  const { data, error } = await db.from("client_records").select(columns).eq("id", id).single();
  if (error) throw new Error(`Reading the test project failed: ${error.message}`);
  return data as unknown as Record<string, unknown>;
}

// A tag as it goes into a stamped address: lower case, runs of anything but
// letters and digits as one dash.
const slugOf = (tag: string) => tag.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

let stampSeq = 0;

// An address no other test or run uses, for a partner or a Cc address:
// e2e-<slug>-<time>-<n>@<domain> (example.com unless named, so "fail.test"
// makes one the fake Resend refuses). The store is shared by every run, so a
// partner or Cc address is never a fixed one.
export function stampedAddress(tag: string, domain = "example.com"): string {
  return `e2e-${slugOf(tag) || "person"}-${Date.now()}-${++stampSeq}@${domain}`;
}

// The people beside the client that a spec puts on a project: the partner
// (their address and, when given, their name) and the Cc list.
export type PeopleSeed = {
  partner?: { email: string; name?: string };
  cc?: string[];
};

// What seedPeople wrote: the addresses as the site stores them (trimmed, lower
// case), and the Cc list ([] when none was given).
export type SeededPeople = {
  partner?: { email: string; name?: string };
  cc: string[];
};

// Writes the partner (partner_email, and partner_name when a name is given)
// and the Cc list (cc_emails) straight onto a project with patchProject, the
// addresses stored as normalizeEmail writes them. Nothing goes to the client:
// a save through POST /api/admin/people or Compose's Keep sends the client a
// notice, which this skips. Only what is given is written, so a spec that
// names neither runs against a store without the people columns. The Cc list
// is written as given (no dedupe, no checks), so a spec can seed an older row
// that disagrees with the one-role rule; the check constraint still holds it
// to five.
export async function seedPeople(id: string, people: PeopleSeed): Promise<SeededPeople> {
  const plain = (address: string) => address.trim().toLowerCase();
  const partner = people.partner
    ? { email: plain(people.partner.email), ...(people.partner.name !== undefined ? { name: people.partner.name } : {}) }
    : undefined;
  const cc = people.cc?.map(plain);
  const columns = {
    ...(partner ? { partner_email: partner.email } : {}),
    ...(partner?.name !== undefined ? { partner_name: partner.name } : {}),
    ...(cc ? { cc_emails: cc } : {}),
  };
  if (Object.keys(columns).length) await patchProject(id, columns);
  return { ...(partner ? { partner } : {}), cc: cc ?? [] };
}

// A day no other test is on: the store is shared with specs that book weddings,
// and one on the same day stops a quote's promise and names itself on the
// project's page. They start past every day a spec names or counts to from
// today (read-once.spec.ts goes furthest, a little over 4,000). Each worker
// counts up through a stretch of days of its own, and one that ends with a
// failed test is followed by a new one with the next number, and so the next
// stretch. A test counts on a day 20,000 before one of these being past.
const FIRST_FREE_DAY = 5000;
const FREE_DAYS_EACH = 300;
const FREE_STRETCHES = 50;
let freeDays = 0;
export function freeDay(worker = Number(process.env.TEST_WORKER_INDEX ?? 0)): string {
  const stretch = (worker % FREE_STRETCHES) * FREE_DAYS_EACH;
  return shiftDay(studioToday(), { days: FIRST_FREE_DAY + stretch + (freeDays++ % FREE_DAYS_EACH) });
}

export type NewProjectOptions = PeopleSeed & {
  // A service slug; null leaves the service unset. Weddings by default.
  serviceType?: string | null;
  eventDate?: string;
  // The client's address; a unique example.com one by default.
  email?: string;
};

// Create a project through the site's own route, as the owner (`request` is
// the signed-in adminRequest): a new inquiry from "E2E <tag>". A spec's own
// wrapper may set its defaults or add to the result, but never makes a create
// call of its own. A `partner` or `cc` is written with seedPeople right after
// the create, before anything is sent, so the site's first send to the
// project already goes To the client and partner with the Cc list, and no
// notice goes to the client.
export async function newProject(request: APIRequestContext, tag: string, opts: NewProjectOptions = {}) {
  const slug = slugOf(tag);
  const email = opts.email ?? `e2e-${slug}-${Date.now()}@example.com`;
  const name = `E2E ${tag}`;
  const serviceType = opts.serviceType === undefined ? "weddings" : opts.serviceType;
  const { eventDate } = opts;
  const res = await request.post("/api/admin/create-project", {
    data: {
      email,
      clientName: name,
      ...(serviceType ? { serviceType } : {}),
      ...(eventDate ? { eventDate } : {}),
      force: true,
    },
  });
  const { id } = (await res.json()) as { id?: string };
  if (!id) throw new Error(`Creating the test project failed (${res.status()}).`);
  const people = await seedPeople(id, { partner: opts.partner, cc: opts.cc });
  return { id, email, name, eventDate, ...people };
}

// Read, write and clear one of the site's own app_settings values directly,
// under this run's prefix, as the site stores them.
export async function readSetting(key: string): Promise<unknown> {
  const db = testStore();
  if (!db) throw new Error("This run has no store (support/own-store.ts).");
  const { data, error } = await db.from("app_settings").select("value").eq("key", SETTINGS_PREFIX + key).maybeSingle();
  if (error) throw new Error(`Reading the test setting failed: ${error.message}`);
  return data?.value ?? null;
}

export async function putSetting(key: string, value: unknown) {
  const db = testStore();
  if (!db) throw new Error("This run has no store (support/own-store.ts).");
  const { error } = await db
    .from("app_settings")
    .upsert({ key: SETTINGS_PREFIX + key, value, updated_at: new Date().toISOString() });
  if (error) throw new Error(`Writing the test setting failed: ${error.message}`);
}

export async function clearSetting(key: string) {
  const db = testStore();
  if (!db) throw new Error("This run has no store (support/own-store.ts).");
  const { error } = await db.from("app_settings").delete().eq("key", SETTINGS_PREFIX + key);
  if (error) throw new Error(`Clearing the test setting failed: ${error.message}`);
}

// Add a message to a project's thread directly: a client's reply ("in") or
// the owner's ("out"), sent at a given time. An incoming message comes from
// the project's own email (the client's) unless `fromAddr` names someone else
// (the partner, a Cc address, a vendor, a second photographer), since who
// wrote is read from that address.
// The thread columns (ccAddr, ownerMessageId, ownerResendId, singleSender),
// a gmail row's copy ids (copyResendIds, copyMessageIds) and the HTML
// (bodyHtml, body_html) are written only when given, so a spec that doesn't
// name them runs against a store whose SQL hasn't added them yet. With
// `bodyHtml` and no `body`, the row's text is the one the site derives from
// the HTML (textOf(parseRich(…))), as a Compose send or a portal post keeps
// it; a received email keeps its own text part, so its spec gives both.
// Returns the new row's id.
export async function addMessage(
  projectId: string,
  message: {
    direction: "in" | "out";
    kind?: string;
    status?: string;
    statusDetail?: string;
    sentAt?: string;
    createdAt?: string;
    body?: string;
    bodyHtml?: string | null;
    fromAddr?: string;
    toAddr?: string;
    ccAddr?: string;
    subject?: string;
    channel?: "email" | "portal";
    resendId?: string;
    messageId?: string;
    ownerMessageId?: string;
    ownerResendId?: string;
    singleSender?: boolean;
    idempotencyKey?: string;
    attachments?: { id?: string; filename: string; contentType?: string; size?: number }[];
    copyResendIds?: string[];
    copyMessageIds?: string[];
  },
): Promise<string> {
  const db = testStore();
  if (!db) throw new Error("This run has no store (support/own-store.ts).");
  let fromAddr = message.fromAddr;
  if (!fromAddr && message.direction === "in") {
    const { data } = await db.from("client_records").select("email").eq("id", projectId).single();
    fromAddr = (data?.email as string | undefined) ?? undefined;
  }
  const given = (column: string, value: unknown) => (value === undefined ? {} : { [column]: value });
  const { data, error } = await db
    .from("client_messages")
    .insert({
      project_id: projectId,
      direction: message.direction,
      channel: message.channel ?? "email",
      kind: message.kind ?? (message.direction === "in" ? "reply" : "compose"),
      status: message.status ?? (message.direction === "in" ? "received" : "sent"),
      body_text:
        message.body ??
        (message.bodyHtml ? textOf(parseRich(message.bodyHtml)) : "A message from the test suite."),
      sent_at: message.sentAt ?? new Date().toISOString(),
      from_addr: fromAddr ?? null,
      to_addr: message.toAddr ?? null,
      subject: message.subject ?? null,
      resend_id: message.resendId ?? null,
      message_id: message.messageId ?? null,
      ...given("status_detail", message.statusDetail),
      ...given("created_at", message.createdAt),
      ...given("idempotency_key", message.idempotencyKey),
      ...given("attachments", message.attachments),
      ...given("cc_addr", message.ccAddr),
      ...given("owner_message_id", message.ownerMessageId),
      ...given("owner_resend_id", message.ownerResendId),
      ...given("single_sender", message.singleSender),
      ...given("copy_resend_ids", message.copyResendIds),
      ...given("copy_message_ids", message.copyMessageIds),
      ...given("body_html", message.bodyHtml),
    })
    .select("id")
    .single();
  if (error) throw new Error(`Adding the test message failed: ${error.message}`);
  return (data as { id: string }).id;
}

// What a seeded thread summary covers and says (seededSummary).
export type SummarySeed = { ids?: string[]; result?: Partial<ThreadSummaryResult>; left?: number };

// A saved thread summary of these projects' messages, as the AI route saves
// one. It covers `ids`, by default every message on the projects now (held
// and dropped rows included, as the store holds them, so the panel may read
// "Changed since this summary."), so the Messages tab neither makes one
// itself nor counts a row as newer. `through` names the newest of the rows it
// covers (by sent_at) and `left` how many of them it couldn't read (0 unless
// given); the result is a short placeholder unless `result` names its parts.
// Its basis is the ids', as the route's would be.
export async function seededSummary(
  projectIds: readonly string[],
  opts: SummarySeed = {},
): Promise<SavedThreadSummary> {
  const db = testStore();
  if (!db) throw new Error("This run has no store (support/own-store.ts).");
  const rows: { id: string; sent_at: string }[] = [];
  if (!opts.ids || opts.ids.length) {
    const read = db.from("client_messages").select("id, sent_at");
    const { data, error } = await (opts.ids ? read.in("id", opts.ids) : read.in("project_id", [...projectIds]));
    if (error) throw new Error(`Reading the test thread for its summary failed: ${error.message}`);
    rows.push(...((data ?? []) as { id: string; sent_at: string }[]));
  }
  rows.sort((a, b) => Date.parse(a.sent_at) - Date.parse(b.sent_at));
  const ids = opts.ids ?? rows.map((r) => r.id);
  const newest = rows.at(-1);
  const at = new Date().toISOString();
  return {
    result: {
      standing: "A summary seeded by the test suite.",
      decided: [],
      openQuestions: [],
      waitingOnJulian: [],
      keyFacts: [],
      ...opts.result,
    },
    at,
    basis: createHash("sha256").update([...ids].sort().join("\n")).digest("hex").slice(0, 16),
    through: {
      ids,
      messageId: newest?.id ?? "",
      sentAt: newest ? new Date(newest.sent_at).toISOString() : "",
      count: ids.length,
      left: opts.left ?? 0,
    },
  };
}

// Writes a saved thread summary (ai_results["thread-summary"], seededSummary)
// straight onto a project, keeping the project's other saved AI results. A
// booking's goes through seedBookingSummary (support/bookings.ts). For tests
// that need a saved summary: the tab's own first run is already kept out of
// every test unless it turns `summaryAutoRun` on (fixtures.ts).
export async function seedSummary(projectId: string, opts: SummarySeed = {}): Promise<void> {
  const db = testStore();
  if (!db) throw new Error("This run has no store (support/own-store.ts).");
  const { error } = await db.rpc("save_ai_result", {
    p_id: projectId,
    p_kind: "thread-summary",
    p_result: await seededSummary([projectId], opts),
  });
  if (error) throw new Error(`Seeding the thread summary failed: ${error.message}`);
}

// Read columns of one message row directly, by its id.
export async function readMessage(id: string, columns = "*"): Promise<Record<string, unknown> | null> {
  const db = testStore();
  if (!db) throw new Error("This run has no store (support/own-store.ts).");
  const { data, error } = await db.from("client_messages").select(columns).eq("id", id).maybeSingle();
  if (error) throw new Error(`Reading the test message failed: ${error.message}`);
  return (data as unknown as Record<string, unknown> | null) ?? null;
}

// Read columns of the message row that holds an idempotency key (a mail key,
// relay-, release-, a Compose key), or null when no row holds it.
export async function readMessageByKey(key: string, columns = "*"): Promise<Record<string, unknown> | null> {
  const db = testStore();
  if (!db) throw new Error("This run has no store (support/own-store.ts).");
  const { data, error } = await db.from("client_messages").select(columns).eq("idempotency_key", key).maybeSingle();
  if (error) throw new Error(`Reading the test message by key failed: ${error.message}`);
  return (data as unknown as Record<string, unknown> | null) ?? null;
}

// Read columns of every message on a project's thread, oldest first.
export async function readMessages(projectId: string, columns = "*"): Promise<Record<string, unknown>[]> {
  const db = testStore();
  if (!db) throw new Error("This run has no store (support/own-store.ts).");
  const { data, error } = await db
    .from("client_messages")
    .select(columns)
    .eq("project_id", projectId)
    .order("sent_at", { ascending: true });
  if (error) throw new Error(`Reading the test thread failed: ${error.message}`);
  return (data as unknown as Record<string, unknown>[] | null) ?? [];
}

// Set columns on one message row directly, as when a spec clears an alert's
// saved id (owner_resend_id) to stand for a save that failed.
export async function patchMessage(id: string, columns: Record<string, unknown>) {
  const db = testStore();
  if (!db) throw new Error("This run has no store (support/own-store.ts).");
  const { error } = await db.from("client_messages").update(columns).eq("id", id);
  if (error) throw new Error(`Patching the test message failed: ${error.message}`);
}

// Clear the Resend id of the alert sent about a message, as if saving it had
// failed, so the next retry of the webhook sends the alert again.
export async function clearOwnerResendId(id: string) {
  await patchMessage(id, { owner_resend_id: null });
}

// Remove the row that holds an idempotency key, as if the send it stands for
// had never been recorded.
export async function deleteMessageByKey(key: string) {
  const db = testStore();
  if (!db) throw new Error("This run has no store (support/own-store.ts).");
  const { error } = await db.from("client_messages").delete().eq("idempotency_key", key);
  if (error) throw new Error(`Deleting the test message failed: ${error.message}`);
}
