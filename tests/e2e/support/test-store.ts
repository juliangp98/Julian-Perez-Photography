import type { APIRequestContext } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Direct access to the test store (the separate Supabase project in .env.test),
// for the suite's reset, for putting a project or its thread into a state the
// site's own routes can't reach in a line or two (a saved questionnaire, an
// alert whose saved id was lost), and for reading back the rows the site
// wrote. Returns null when the test store isn't configured.
export function testStore(): SupabaseClient | null {
  const url = process.env.TEST_SUPABASE_URL;
  const key = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

// Set columns on one project row directly.
export async function patchProject(id: string, columns: Record<string, unknown>) {
  const db = testStore();
  if (!db) throw new Error("The test store isn't configured (.env.test).");
  const { error } = await db.from("client_records").update(columns).eq("id", id);
  if (error) throw new Error(`Patching the test project failed: ${error.message}`);
}

// Read columns of one project row directly.
export async function readProject(id: string, columns: string): Promise<Record<string, unknown>> {
  const db = testStore();
  if (!db) throw new Error("The test store isn't configured (.env.test).");
  const { data, error } = await db.from("client_records").select(columns).eq("id", id).single();
  if (error) throw new Error(`Reading the test project failed: ${error.message}`);
  return data as unknown as Record<string, unknown>;
}

export type NewProjectOptions = {
  // A service slug; null leaves the service unset. Weddings by default.
  serviceType?: string | null;
  eventDate?: string;
  // The client's address; a unique example.com one by default.
  email?: string;
};

// Create a project through the site's own route, as the owner (`request` is
// the signed-in adminRequest): a new inquiry from "E2E <tag>". A spec's own
// wrapper may set its defaults or add to the result, but never makes a create
// call of its own.
export async function newProject(request: APIRequestContext, tag: string, opts: NewProjectOptions = {}) {
  const slug = tag.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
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
  return { id, email, name, eventDate };
}

// Read, write and clear one of the site's own app_settings values directly.
export async function readSetting(key: string): Promise<unknown> {
  const db = testStore();
  if (!db) throw new Error("The test store isn't configured (.env.test).");
  const { data, error } = await db.from("app_settings").select("value").eq("key", key).maybeSingle();
  if (error) throw new Error(`Reading the test setting failed: ${error.message}`);
  return data?.value ?? null;
}

export async function putSetting(key: string, value: unknown) {
  const db = testStore();
  if (!db) throw new Error("The test store isn't configured (.env.test).");
  const { error } = await db.from("app_settings").upsert({ key, value, updated_at: new Date().toISOString() });
  if (error) throw new Error(`Writing the test setting failed: ${error.message}`);
}

export async function clearSetting(key: string) {
  const db = testStore();
  if (!db) throw new Error("The test store isn't configured (.env.test).");
  const { error } = await db.from("app_settings").delete().eq("key", key);
  if (error) throw new Error(`Clearing the test setting failed: ${error.message}`);
}

// Add a message to a project's thread directly: a client's reply ("in") or
// the owner's ("out"), sent at a given time. An incoming message comes from
// the project's own email unless `fromAddr` names someone else (a vendor, a
// second photographer), as only the client's writing counts as them writing.
// The thread columns (ccAddr, ownerMessageId, ownerResendId, singleSender) are
// written only when given, so a spec that doesn't name them runs against a
// store whose SQL hasn't added them yet. Returns the new row's id.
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
  },
): Promise<string> {
  const db = testStore();
  if (!db) throw new Error("The test store isn't configured (.env.test).");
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
      body_text: message.body ?? "A message from the test suite.",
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
    })
    .select("id")
    .single();
  if (error) throw new Error(`Adding the test message failed: ${error.message}`);
  return (data as { id: string }).id;
}

// Read columns of one message row directly, by its id.
export async function readMessage(id: string, columns = "*"): Promise<Record<string, unknown> | null> {
  const db = testStore();
  if (!db) throw new Error("The test store isn't configured (.env.test).");
  const { data, error } = await db.from("client_messages").select(columns).eq("id", id).maybeSingle();
  if (error) throw new Error(`Reading the test message failed: ${error.message}`);
  return (data as unknown as Record<string, unknown> | null) ?? null;
}

// Read columns of the message row that holds an idempotency key (a mail key,
// relay-, release-, a Compose key), or null when no row holds it.
export async function readMessageByKey(key: string, columns = "*"): Promise<Record<string, unknown> | null> {
  const db = testStore();
  if (!db) throw new Error("The test store isn't configured (.env.test).");
  const { data, error } = await db.from("client_messages").select(columns).eq("idempotency_key", key).maybeSingle();
  if (error) throw new Error(`Reading the test message by key failed: ${error.message}`);
  return (data as unknown as Record<string, unknown> | null) ?? null;
}

// Read columns of every message on a project's thread, oldest first.
export async function readMessages(projectId: string, columns = "*"): Promise<Record<string, unknown>[]> {
  const db = testStore();
  if (!db) throw new Error("The test store isn't configured (.env.test).");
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
  if (!db) throw new Error("The test store isn't configured (.env.test).");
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
  if (!db) throw new Error("The test store isn't configured (.env.test).");
  const { error } = await db.from("client_messages").delete().eq("idempotency_key", key);
  if (error) throw new Error(`Deleting the test message failed: ${error.message}`);
}
