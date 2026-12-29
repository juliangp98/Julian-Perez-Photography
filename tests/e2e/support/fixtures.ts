import {
  test as base,
  expect,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

// Shared fixtures for the e2e suite:
// - every request from a test carries its own x-forwarded-for, so the
//   in-memory rate-limit buckets never collide between tests;
// - `adminRequest`, `adminPage`, `portalRequest(email)` and `portalPage(email)`
//   arrive signed in, and `keyless` never does: it has no cookies at all, as
//   a visitor without a project's link or a sign-in posts a form (the
//   fixtures' `request` shares adminRequest's jar);
// - `fakes` reads and steers the stand-in providers (tests/e2e/support/
//   fake-providers.mjs), the Blob store's files among them; it resets before
//   every test;
// - `gmailSend` and `gmailSentEvent` stand for Julian's mail from Gmail as
//   Resend's SMTP hands it over: one Resend email per recipient.

export const ADMIN_EMAIL = "admin@example.com";
// playwright.config.ts runs a production build exactly when CI is set; some
// pages show production-only notices (the setup list).
export const productionBuild = !!process.env.CI;
export const FAKE_PROVIDERS_URL = `http://localhost:${process.env.FAKE_PROVIDERS_PORT ?? 4010}`;
// Whether this run has a store of its own, which playwright.config.ts says.
export const hasTestStore = process.env.E2E_STORE === "1";

type Provider = "resend" | "ai" | "twilio" | "blob";
export type FakeCall = {
  provider: Provider;
  method: string;
  path: string;
  // The parsed query string ({ url } on a Blob lookup, { pathname } on an upload).
  query: Record<string, string>;
  headers: Record<string, string>;
  // An upload's body is { size }: the stand-in keeps the bytes with the file,
  // but the call record holds only their count.
  body: Record<string, unknown> | null;
  // What the stand-in answered: its status and body ({ id } for a send), or
  // { size } for bytes. Unset while a held call is still waiting.
  status?: number;
  response?: unknown;
};
// A file in the Blob stand-in, as a lookup (head) answers it: never with its
// bytes, which only a read with the suite's token gets.
export type FakeBlob = {
  url: string;
  downloadUrl: string;
  pathname: string;
  size: number;
  contentType: string;
  contentDisposition: string;
  cacheControl: string;
  uploadedAt: string;
  etag: string;
};
export type Fakes = {
  calls(provider?: Provider): Promise<FakeCall[]>;
  script(script: {
    replies?: string[];
    models?: unknown[];
    retired?: string[];
    rateLimited?: string[];
    tooLarge?: string[];
    cutOff?: string[];
    // How long each AI answer, and each text's, is held first.
    aiDelayMs?: number;
    // Holds each AI answer asked for while it's set, until release().
    aiHold?: boolean;
    smsDelayMs?: number;
    emailFailures?: number;
    blobDeleteFailures?: number;
    blobHeadFailures?: number;
    blobReadFailures?: number;
    blobDelayMs?: number;
    // The most files one page of a Blob listing answers, whatever its limit
    // asks (0, the default, for no cap), and the page of every listing that
    // answers 503 (1 is the first; 0, the default, for none).
    blobListPageSize?: number;
    blobListFailPage?: number;
    // How many upcoming attachment listings of a received email answer 503.
    receivingAttachmentFailures?: number;
    // The most entries one attachments listing page answers, whatever its
    // limit asks (0, the default, for no cap).
    receivingAttachmentPageSize?: number;
    // The message_id each row of GET /emails (the list) carries: none (false,
    // the default), one made from each email's id (true), or the id given per
    // email id. Resend's get of a sent email has none.
    messageIds?: boolean | Record<string, string | null>;
    // How long each send (POST /emails), and each GET /emails/:id, is held
    // before it answers.
    emailSendDelayMs?: number;
    emailGetDelayMs?: number;
    // The last_event GET /emails/:id answers per email id, in place of
    // "delivered" (the daily check reads it). Naming it replaces the whole
    // map.
    lastEvents?: Record<string, string>;
    // The created_at GET /emails/:id and the list answer per email id, in
    // place of when it was sent. Naming it replaces the whole map.
    createdAt?: Record<string, string>;
    // How many upcoming GET /emails/:id answer 500.
    emailGetFailures?: number;
    // The status and error name the next GET /emails/:id answers, once (a 429
    // rate_limit_exceeded, a 404 not_found), before any emailGetFailures.
    emailGetStatus?: { status: number; name?: string } | null;
  }): Promise<void>;
  // Lets the held AI answers go.
  release(): Promise<void>;
  // Clears everything the stand-ins hold (DELETE /__calls): the record of
  // calls, the sends and the idempotency keys Resend's stand-in remembers,
  // received mail, the script and the Blob files, as a day later when
  // Resend's keys have expired. Earlier sends then answer GET /emails/:id
  // with 404.
  reset(): Promise<void>;
  // Seeds a received email as GET /emails/receiving/:id answers it. Besides
  // Resend's own fields it may carry `listing` (its files, each with
  // `content` as base64 and an optional `downloadStatus`), `rawText` (the raw
  // copy raw.download_url serves; made from the seed's fields when left
  // out), `raw: null` (no raw copy) and `rawStatus` (the raw download's
  // answer). See tests/e2e/support/fake-providers.mjs.
  inbound(email: Record<string, unknown>): Promise<void>;
  // Keeps a sent email in the fake Resend as POST /emails does (it is
  // recorded as a call like any send), so its get answers it; returns its
  // Resend id. For mail the site didn't send, as Julian's from Gmail.
  sent(email: Record<string, unknown>): Promise<string>;
  blobs(): Promise<FakeBlob[]>;
  // Puts a file in the stand-in store at `url`. Fields left out get defaults;
  // `pathname` defaults to the address's decoded path, and may be set to
  // something else, as Blob can know a file by another path. `body` is the
  // file's bytes as base64 (none by default), which a read answers with
  // `contentType`; `size` defaults to their length.
  seedBlob(record: { url: string; body?: string } & Partial<FakeBlob>): Promise<void>;
};

function ipFor(id: string): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `10.${(h >>> 16) & 255}.${(h >>> 8) & 255}.${(h & 253) + 1}`;
}

// The sign-in link from the most recent email the fake Resend received for
// `email` — the same link a real inbox would get.
export async function magicLinkFor(email: string): Promise<string> {
  const res = await fetch(`${FAKE_PROVIDERS_URL}/__calls?provider=resend`);
  const calls = (await res.json()) as FakeCall[];
  const sent = calls
    .filter((c) => c.path === "/emails" && [c.body?.to].flat().includes(email))
    .at(-1);
  const link = String(sent?.body?.text ?? "").match(/https?:\/\/\S+\/verify\?token=\S+/)?.[0];
  expect(link, `no sign-in email reached ${email}`).toBeTruthy();
  return link!;
}

// The session cookie arrives on the verify redirect, so the redirect isn't
// followed: that would render the landing page, which is slow on a cold compile
// and says nothing about the test at hand.
async function signIn(request: APIRequestContext, path: string, email: string) {
  await request.post(path, { data: { email, hp_company: "" } });
  const res = await request.get(await magicLinkFor(email), { maxRedirects: 0 });
  expect(res.headers()["set-cookie"], `no session cookie for ${email}`).toBeTruthy();
}

export const test = base.extend<{
  summaryAutoRun: boolean;
  clientIp: string;
  adminRequest: APIRequestContext;
  adminPage: Page;
  portalRequest: (email: string) => Promise<APIRequestContext>;
  portalPage: (email: string) => Promise<Page>;
  keyless: APIRequestContext;
  fakes: Fakes;
}>({
  // The Messages tab makes a project's first thread summary itself, once per
  // browser tab, which would take a scripted AI reply or add an AI call to
  // any test that opens the tab. So, unless a test turns this on
  // (test.use({ summaryAutoRun: true })), every page reads as if this tab
  // had already made one: the sessionStorage marker ThreadSummary checks
  // (thread-summary-auto:<projectId>, or booking-<id> for a booking's) is
  // always there.
  summaryAutoRun: [false, { option: true }],
  context: async ({ context, summaryAutoRun }, provide) => {
    if (!summaryAutoRun) {
      await context.addInitScript(() => {
        const getItem = Storage.prototype.getItem;
        Storage.prototype.getItem = function (this: Storage, key: string) {
          if (this === window.sessionStorage && key.startsWith("thread-summary-auto:")) return "1";
          return getItem.call(this, key);
        };
      });
    }
    await provide(context);
  },
  clientIp: async ({}, provide, testInfo) => {
    await provide(ipFor(testInfo.testId));
  },
  extraHTTPHeaders: async ({ extraHTTPHeaders, clientIp }, provide) => {
    await provide({ ...extraHTTPHeaders, "x-forwarded-for": clientIp });
  },
  adminRequest: async ({ request }, provide) => {
    await signIn(request, "/api/admin/request-link", ADMIN_EMAIL);
    await provide(request);
  },
  // A browser page that shares the signed-in admin session.
  adminPage: async ({ page }, provide) => {
    await signIn(page.request, "/api/admin/request-link", ADMIN_EMAIL);
    await provide(page);
  },
  portalRequest: async ({ request }, provide) => {
    await provide(async (email) => {
      await signIn(request, "/api/portal/request-link", email);
      return request;
    });
  },
  // The browser page signed in to the portal as `email` (a client, or a second
  // photographer with access). Signing in again as someone else replaces the
  // session, so one test can look at a project as each of them in turn.
  portalPage: async ({ page }, provide) => {
    await provide(async (email) => {
      await signIn(page.request, "/api/portal/request-link", email);
      return page;
    });
  },
  keyless: async ({ playwright, baseURL }, provide) => {
    const ctx = await playwright.request.newContext({ baseURL });
    await provide(ctx);
    await ctx.dispose();
  },
  // Automatic, so every test starts with an empty record of provider calls
  // (and it resets before the sign-in fixtures read their email).
  fakes: [async ({ playwright }, provide) => {
    const ctx = await playwright.request.newContext({ baseURL: FAKE_PROVIDERS_URL });
    await ctx.delete("/__calls");
    await provide({
      calls: async (provider) =>
        (await ctx.get(`/__calls${provider ? `?provider=${provider}` : ""}`)).json(),
      script: async (script) => {
        await ctx.post("/__script", { data: script });
      },
      release: async () => {
        await ctx.post("/__release");
      },
      inbound: async (email) => {
        await ctx.post("/__inbound", { data: email });
      },
      sent: async (email) => {
        const res = await ctx.post("/emails", { data: email });
        expect(res.ok(), await res.text()).toBe(true);
        return String(((await res.json()) as { id?: string }).id);
      },
      blobs: async () => (await ctx.get("/__blobs")).json(),
      seedBlob: async (record) => {
        const res = await ctx.post("/__blobs", { data: record });
        expect(res.ok(), await res.text()).toBe(true);
      },
      reset: async () => {
        const res = await ctx.delete("/__calls");
        expect(res.ok(), await res.text()).toBe(true);
      },
    });
    await ctx.dispose();
  }, { auto: true }],
});

export { expect };

// Julian's mail from Gmail as julian@, as Resend's SMTP makes it: one Resend
// email per recipient (a "copy"), each with its own Resend id and SES
// Message-ID, To that one address (as the header named it, with its display
// name or bare), no Cc, no Bcc and no tags, all carrying Gmail's own id in
// X-Gmail-Original-Message-ID. `gmailId` is that id as the header carries it
// (in angle brackets); `headers` are any more (In-Reply-To, References,
// Auto-Submitted).
export type GmailMail = {
  from: string;
  gmailId: string;
  subject: string;
  text?: string | null;
  html?: string | null;
  headers?: Record<string, string>;
};
export type GmailCopy = {
  id: string;
  to: string;
  from: string;
  subject: string;
  messageId: string;
  headers: Record<string, string>;
};

// Keeps one copy per recipient in the fake Resend (fakes.sent), in order, so
// each one's get answers it, and returns them.
export async function gmailSend(
  fakes: Pick<Fakes, "sent">,
  mail: GmailMail,
  recipients: readonly string[],
): Promise<GmailCopy[]> {
  const headers = { "X-Gmail-Original-Message-ID": mail.gmailId, ...mail.headers };
  const copies: GmailCopy[] = [];
  for (const to of recipients) {
    const id = await fakes.sent({
      from: mail.from,
      to: [to],
      subject: mail.subject,
      text: mail.text ?? null,
      html: mail.html ?? null,
      headers,
    });
    copies.push({ id, to, from: mail.from, subject: mail.subject, messageId: `<${id}@email.amazonses.com>`, headers });
  }
  return copies;
}

// The email.sent event Resend sends for a copy: the whole From line, `to`
// naming its one recipient, its SES Message-ID, and its headers as a list of
// { name, value }, with no body and no tags.
export function gmailSentEvent(copy: GmailCopy) {
  const at = new Date().toISOString();
  return {
    type: "email.sent",
    created_at: at,
    data: {
      email_id: copy.id,
      created_at: at,
      from: copy.from,
      to: [copy.to],
      subject: copy.subject,
      message_id: copy.messageId,
      headers: Object.entries(copy.headers).map(([name, value]) => ({ name, value })),
    },
  };
}
