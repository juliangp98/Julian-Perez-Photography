import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import type { FakeCall } from "./fixtures";
import { readMessageByKey, testStore } from "./test-store";
import { deliveryEvent, OWNER, receivedKey, sentTo, type SeededEmail, type Thread } from "./inbound";

// Helpers the specs of a project's thread share: email-webhook.spec.ts,
// thread-people.spec.ts and the other specs that read the thread.

export const VENUE = "events@venue.test";

export const PDF = { filename: "a.pdf", text: "%PDF-1.4 e2e a", contentType: "application/pdf" };

// How long a check waits on Compose's "Sent to the client." line: the send
// waits on the provider and on several writes to the shared test store,
// which on CI can take longer than expect's own 5 seconds.
export const SEND_WAIT = { timeout: 30_000 };

export const b64 = (text: string) => Buffer.from(text).toString("base64");

// The webhook's alerts to the owner (everything sent to him but the notices
// about his own replies).
export const alertsTo = (calls: FakeCall[]) =>
  sentTo(calls, OWNER).filter((c) => !String(c.body?.subject).startsWith("About your reply on"));

export const lastAlert = async (fakes: { calls: (p?: "resend") => Promise<FakeCall[]> }) =>
  alertsTo(await fakes.calls("resend")).at(-1);

// A send's text part and HTML part ("" for one it hasn't). This textOf is an
// email's; the rich-text library's textOf (src/lib/rich-text.ts) reads HTML.
export const textOf = (call: FakeCall | undefined) => String(call?.body?.text ?? "");

export const htmlOf = (call: FakeCall | undefined) => String(call?.body?.html ?? "");

export const attachmentsOf = (call: FakeCall | undefined) =>
  (call?.body?.attachments ?? []) as { filename?: string; content?: string; content_type?: string; path?: string }[];

// The row a received email made on a project (its mail key), or its relay's.
export const keyed = (p: Thread, email: SeededEmail, prefix: "" | "relay-" = "") =>
  readMessageByKey(receivedKey(p.id, String(email.message_id), prefix));

export const thread = (page: Page) => page.getByRole("list", { name: "Messages" });

export const rowOn = (page: Page, text: string) => thread(page).getByRole("listitem").filter({ hasText: text });

export const openThread = (page: Page, p: Thread) => page.goto(`/admin/projects/${p.id}?tab=messages`);

// The row of the opening email startThread sends: subject "Opening note",
// body "Looking forward to it.". Replies carry "Re: Opening note", so the row
// is found by its body.
export const openingRow = (page: Page) => rowOn(page, "Looking forward to it.");

// A row's opened part: the block under its <summary>, with the subject, To
// and Cc, the body, the files, the owner's detail and the row's buttons. Text
// and buttons are read here, not on the whole row: the summary's second line
// repeats who it went to and the start of the body, so a read of the whole
// row can find both.
export const opened = (row: Locator) => row.locator("details > summary + div");

// Opens a row that starts closed, with a click on its summary, and returns
// its opened part. Only the newest message, the Reply row and the rows with a
// Release or Confirm waiting start open. A row already open is left as it is.
export async function openRow(row: Locator): Promise<Locator> {
  const details = row.locator("details");
  if (!(await details.evaluate((d) => (d as HTMLDetailsElement).open))) await row.locator("summary").click();
  await expect(details).toHaveJSProperty("open", true);
  return opened(row);
}

// The status line above the owner's thread, where Confirm, Release and Move
// say what they did (and Move links to "Open it").
export const threadStatus = (page: Page) => page.locator("#thread-status");

// Opens the Messages tab's Compose bar ("Write email") when it is closed. A
// click before the page is interactive is lost, so it's clicked again until
// the panel shows.
export async function openComposeBar(page: Page) {
  const toggle = page.getByRole("button", { name: "Write email", exact: true });
  await expect(async () => {
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click({ timeout: 2_000 });
    await expect(toggle).toHaveAttribute("aria-expanded", "true", { timeout: 1_000 });
  }).toPass({ timeout: 60_000 });
}

// A Release button, whoever it names ("Release to <first>").
export const ANY_RELEASE = /^Release to /;

// Routes that relay or alert can take a while to answer the first time the
// dev server builds them (and again after it restarts), so their calls wait
// longer than the default 30 seconds.
export const FIRST_BUILD = { timeout: 60_000 };

export const act = (request: APIRequestContext, action: "release" | "confirm", projectId: string, messageId: string) =>
  request.post("/api/admin/messages", { data: { action, projectId, messageId }, ...FIRST_BUILD });

// A portal post by the signed-in client: text (`body`, as an older page
// posted it), or the HTML the portal's box posts ({ bodyHtml }), which the
// route cleans and derives the text from.
export const postOnPortal = (client: APIRequestContext, projectId: string, body: string | { bodyHtml: string }) =>
  client.post("/api/portal/messages", {
    data: { projectId, ...(typeof body === "string" ? { body } : { bodyHtml: body.bodyHtml }) },
    ...FIRST_BUILD,
  });

// What the Today list and the next step read: the client's newest message,
// Julian's newest, and the newest held one.
export async function lastContact(projectId: string) {
  const { data, error } = await testStore()!
    .from("client_last_contact")
    .select("last_in_at, last_out_at, last_held_at")
    .eq("project_id", projectId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data ?? {}) as { last_in_at?: string | null; last_out_at?: string | null; last_held_at?: string | null };
}

// Whether a row of Julian's is the newest message the Today list counts as
// him writing on its project.
export async function countsAsJulian(projectId: string, row: Record<string, unknown> | null) {
  const out = (await lastContact(projectId)).last_out_at;
  return !!out && !!row && Date.parse(String(out)) === Date.parse(String(row.sent_at));
}

// A site send's row, by its Resend id.
export async function sendRow(resendId: string) {
  const { data, error } = await testStore()!
    .from("client_messages")
    .select("status, status_detail")
    .eq("resend_id", resendId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as { status: string; status_detail: string | null } | null;
}

// Delivery events as Resend sends them, one per recipient, `to` naming that
// recipient alone (a list stands for an event naming several, which Resend
// doesn't send).
export const NO_MAILBOX = "Mailbox does not exist";

export const bouncedEvent = (id: string, to: string | string[], message = NO_MAILBOX) =>
  deliveryEvent("email.bounced", id, { bounce: { message, type: "Permanent", subType: "General" } }, to);

export const deliveredEvent = (id: string, to: string | string[]) => deliveryEvent("email.delivered", id, {}, to);

export const suppressedEvent = (id: string, to: string | string[]) =>
  deliveryEvent(
    "email.suppressed",
    id,
    { suppressed: { message: "This address is on the suppression list.", type: "OnAccountSuppressionList" } },
    to,
  );

// A send's idempotency key, as the fake recorded it.
export const keyOf = (call: FakeCall | undefined) => String(call?.headers["idempotency-key"] ?? "");

// The alerts a delivery event sent the owner (a bounce, a complaint, a
// suppression), by their keys, whatever the fake answered.
export const deliveryAlerts = (calls: FakeCall[]) =>
  sentTo(calls, OWNER).filter((c) => /^(bounced|complained|failed|suppressed)-/.test(keyOf(c)));

export const SUPPRESSED_DETAIL = "Resend suppressed it (this address bounced or complained before).";
