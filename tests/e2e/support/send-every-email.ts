// Sends every email the site sends, with made-up people, through the site's own
// routes and senders, and prints each one as Resend was handed it. The store
// is in memory, Resend and the AI are stand-ins, and the clock stands still,
// so two runs of the same code print the same words. Nothing leaves this
// computer.
//
// Given a file of replies in the first argument, it sends none of that: it
// hands the site each one as Julian's answer from his mail app on a thread, and
// prints what the site sent on. Run with node --import tsx.

import "./offline";
import "next/dist/server/node-environment-baseline";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { TodayRow } from "../../../src/lib/today";
import type { ReceivedFile } from "../../../src/lib/email/received-files";
import { AUTH_SECRET, formKeyFor } from "./auth-secret";
import { BLOB_STORE_HOST, BLOB_TOKEN } from "./blob";
import { chosen, matches, reply, type Row } from "./store-rows";
import { signedWebhook, WEBHOOK_SECRET } from "./webhook-sign";

// One email as it went. `to` says whose inbox it's for, and `template` marks
// one started from Compose's list, whose words are Julian's to change.
export type SentEmail = {
  name: string;
  to: "client" | "julian";
  subject: string;
  html: string | null;
  text: string;
  replyTo: string | null;
  template?: true;
};
// Julian's answer to an alert, as his mail app sends it.
export type OwnerReply = { text: string | null; html: string | null };
// What the site sent for one: to the people on the project, and to Julian.
export type AfterReply = { toPeople: { html: string; text: string }[]; notices: { text: string }[] };
// The file holds a list of them, as JSON: a long one is too much for an argument.
export type SendInput = { replies?: string };

const ORIGIN = "https://studio.example.com";
export const ALERTS = "noreply@studio.example.com";
const OWNER = "owner@example.com";
const AVERY = "avery@example.com";
const JORDAN = "jordan@example.com";
const PLANNER = "planner@plans.example.test";
const SAM = "sam@shooters.example.com";
const NOW = Date.UTC(2026, 10, 30, 15, 0);
const EARLIER = "2026-11-02T14:00:00.000Z";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const LANE = id(1);
const BOOKING = id(90);

// Projects as the store holds them, each reached at reply+<token>@.
const project = (n: number, token: string, over: Row): Row => ({
  id: id(n),
  client_name: "Avery Lane",
  email: AVERY,
  phone: "(555) 555-0140",
  partner_name: null,
  partner_email: null,
  project_name: null,
  service_type: "weddings",
  status: "booked",
  event_date: "2027-06-12",
  created_at: EARLIER,
  updated_at: EARLIER,
  reply_token: token,
  collaborators: [],
  collaborator_emails: [],
  cc_emails: [],
  documents: [],
  locations: [],
  status_history: [],
  add_ons: [],
  ...over,
});

function freshStore(): Record<string, Row[]> {
  return {
    client_records: [
      project(1, "lane", {
        partner_name: "Jordan Reed",
        partner_email: JORDAN,
        project_name: "Avery & Jordan's Wedding",
        cc_emails: [PLANNER],
        collaborators: [{ email: SAM, name: "Sam Lee" }],
        collaborator_emails: [SAM],
        locations: [{ label: "Ceremony", address: "The Mill House, 4 Mill Lane, Purcellville, VA" }],
        questionnaire_service: "weddings",
        questionnaire_at: EARLIER,
      }),
      project(2, "portraits", { service_type: "portraiture", event_date: "2027-04-17", bundle_id: BOOKING }),
      project(5, "newborn", { service_type: "maternity", event_date: "2027-08-02", bundle_id: BOOKING }),
      project(3, "surprise", {
        service_type: "engagements-couples",
        partner_name: "Jordan Reed",
        partner_email: JORDAN,
        package: "Surprise Proposal",
        event_date: "2027-02-14",
      }),
      // Someone else on the date of the inquiry below.
      project(4, "fall", { client_name: "Casey Brook", email: "casey@example.com", event_date: "2027-10-02" }),
    ],
    bookings: [{ id: BOOKING, label: "Avery's First Year", created_at: EARLIER, payments: [] }],
    client_messages: [],
    app_settings: [],
  };
}

const TRIAGE = {
  summary: "A fall wedding for about ninety guests at a farm in Loudoun County.",
  fit: "good",
  fitReason: "The date, the place and the budget all match your packages.",
  urgency: "high",
  urgencyReason: "They want to book this month.",
  keyDetails: ["Guest count: 90", "Grandmother flies in on Friday"],
};

async function main() {
  const { replies: given }: SendInput = JSON.parse(process.argv[2] ?? "null") ?? {};
  const replies: OwnerReply[] | undefined = given && JSON.parse(readFileSync(given, "utf8"));
  const RealDate = Date;
  globalThis.Date = class extends RealDate {
    constructor(...given: [] | [number | string | Date]) {
      if (given.length) super(...given);
      else super(NOW);
    }
    static now() {
      return NOW;
    }
  } as DateConstructor;
  Object.assign(process.env, {
    NEXT_PUBLIC_SANITY_PROJECT_ID: "",
    SUPABASE_URL: "http://store.test",
    SUPABASE_SERVICE_ROLE_KEY: "none",
    AUTH_SECRET,
    ADMIN_EMAIL: "admin@example.com",
    INQUIRY_TO: OWNER,
    RESEND_API_KEY: "re_none",
    RESEND_BASE_URL: "http://resend.test",
    RESEND_FROM: "Julian Perez <julian@studio.example.com>",
    RESEND_INBOUND_DOMAIN: "in.example.test",
    RESEND_WEBHOOK_SECRET: WEBHOOK_SECRET,
    GROQ_API_KEY: "none",
    AI_BASE_URL: "http://ai.test",
    NOTIFY_CLIENT_EDITS: "",
  });
  for (const name of ["BLOB_READ_WRITE_TOKEN", "TWILIO_ACCOUNT_SID", "MAIL_FILING_SECRET"]) delete process.env[name];
  // The site's own log lines would stand among the results. One of an error is
  // this script's own mistake.
  console.log = () => {};

  // Who is signed in, for the portal's and the hub's routes.
  const { ADMIN_SESSION_COOKIE, SESSION_COOKIE, signAdminSessionToken, signSessionToken } = await import("../../../src/lib/auth");
  const tokens: Record<string, string> = {};
  const asClient = async (email: string) => {
    tokens[SESSION_COOKIE] = await signSessionToken({ email });
  };
  tokens[ADMIN_SESSION_COOKIE] = await signAdminSessionToken("admin@example.com");
  const nextOwn = createRequire(__filename);
  Object.assign(nextOwn("next/headers"), {
    cookies: async () => ({ get: (name: string) => (tokens[name] ? { value: tokens[name] } : undefined) }),
  });
  Object.assign(nextOwn("next/server"), { after: () => undefined });
  // The PDF library keeps the fonts it's given, and out of Next's build this
  // process would load it twice, once with them and once without.
  const pdfLibrary = nextOwn.resolve("@react-pdf/renderer");
  nextOwn.cache[pdfLibrary] = { id: pdfLibrary, filename: pdfLibrary, loaded: true, exports: await import("@react-pdf/renderer") } as NodeJS.Module;

  let store = freshStore();
  let storeDown = false;
  let resendRefuses = false;
  let made = 100;
  const sent: { to: string[]; subject: string; html?: string; text: string; reply_to?: string }[] = [];
  const received = new Map<string, Row>();
  const files = new Map<string, string>();

  const answerStore = (what: string, isFunction: boolean, params: URLSearchParams, init?: RequestInit) => {
    if (storeDown) return reply({ message: "The store is down" }, 400);
    const body = init?.body ? (JSON.parse(String(init.body)) as Row) : {};
    if (what === "note_delivery") {
      const row = store.client_messages.find((m) => m.resend_id === body.p_resend_id);
      return reply(row ? [{ project_id: row.project_id, status: body.p_status }] : []);
    }
    if (what === "join_booking") {
      for (const row of store.client_records) if ((body.p_ids as unknown[]).includes(row.id)) row.bundle_id = BOOKING;
      return reply([{ outcome: "joined", booking_id: BOOKING }]);
    }
    if (what === "leave_booking") {
      const members = store.client_records.filter((row) => row.bundle_id === body.p_booking);
      const dissolved = members.length <= 2;
      for (const row of members) if (dissolved || row.id === body.p_id) row.bundle_id = null;
      return reply([{ outcome: "left", dissolved }]);
    }
    if (isFunction) return reply(true);
    const table = (store[what] ??= []);
    const one = String(new Headers(init?.headers).get("accept")).includes("vnd.pgrst.object");
    const answered = (rows: Row[]) => {
      const shown = rows.map((row) => chosen(row, params.get("select")));
      return reply(one ? (shown[0] ?? null) : shown);
    };
    const holds = (row: Row) =>
      matches(row, params) &&
      [...params].every(([column, filter]) => {
        // A file's address, asked of the files on a project.
        if (filter.startsWith("cs.[")) {
          const listed = ((row[column] as Row[]) ?? []).map((file) => file.url);
          return (JSON.parse(filter.slice(3)) as Row[]).every(({ url }) => listed.includes(url));
        }
        const list = /^cs\.\{(.*)\}$/.exec(filter)?.[1];
        return list === undefined || ((row[column] as unknown[]) ?? []).includes(list.replace(/^"|"$/g, ""));
      });
    if (init?.method === "POST") {
      const key = body.idempotency_key;
      if (key && table.some((row) => row.idempotency_key === key)) return reply({ code: "23505", message: "taken" }, 409);
      const row = { id: id(++made), reply_token: `made${made}`, created_at: EARLIER, sent_at: new Date().toISOString(), ...body };
      table.push(row);
      return answered([row]);
    }
    const found = table.filter(holds);
    if (init?.method === "PATCH") for (const row of found) Object.assign(row, body);
    return answered(found.slice(0, Number(params.get("limit") ?? found.length)));
  };

  globalThis.fetch = async (input, init) => {
    const { origin, pathname, searchParams } = new URL(input instanceof Request ? input.url : String(input));
    if (origin === "http://store.test") {
      return answerStore(pathname.split("/").at(-1)!, pathname.includes("/rpc/"), searchParams, init);
    }
    if (origin === "http://ai.test" && pathname.endsWith("/models")) {
      return reply({ data: ["openai/gpt-oss-120b", "qwen/qwen3-32b"].map((model) => ({ id: model, context_window: 131_072 })) });
    }
    if (origin === "http://ai.test") {
      return reply({ choices: [{ message: { content: JSON.stringify(TRIAGE) }, finish_reason: "stop" }] });
    }
    if (origin === "http://files.test") return new Response(files.get(pathname));
    if (origin === "http://resend.test") {
      if (pathname === "/emails") {
        const email = JSON.parse(String(init?.body));
        if (resendRefuses && ![email.to].flat().includes(OWNER)) {
          return reply({ statusCode: 422, name: "validation_error", message: "bad address" }, 422);
        }
        sent.push(email);
        return reply({ id: `email-${sent.length}` });
      }
      const [, emailId, listing] = /^\/emails\/receiving\/([^/]+)(\/attachments)?$/.exec(pathname) ?? [];
      const email = received.get(emailId);
      if (email) return reply(listing ? { object: "list", has_more: false, data: email.listing } : email);
    }
    throw new Error(`Nothing here answers ${origin}${pathname}`);
  };

  const out: SentEmail[] = [];
  // Runs one thing the site does, on a store of its own, and keeps the emails
  // it sent under `name`. One that sends nothing is a mistake here.
  const when = async (name: string, run: () => Promise<unknown>, opts: { template?: true } = {}) => {
    store = freshStore();
    sent.length = 0;
    const answer = await run();
    const failed = answer instanceof Response && !answer.ok ? `${answer.status} ${await answer.text()}` : "";
    if (failed || !sent.length) throw new Error(`"${name}" sent no email. ${failed}`);
    for (const { to, subject, html, text, reply_to } of sent) {
      const julians = [to].flat().every((address) => address === OWNER || address === "admin@example.com");
      out.push({
        name,
        to: julians ? "julian" : "client",
        subject,
        html: html ?? null,
        text,
        replyTo: reply_to ?? null,
        ...opts,
      });
    }
  };

  let visitor = 0;
  const post = async (route: { POST: (req: Request) => Promise<Response> }, path: string, body: unknown) =>
    route.POST(
      new Request(`${ORIGIN}/api/${path}`, {
        method: "POST",
        body: JSON.stringify(body),
        // Each from an address of its own, so none meets a route's limit.
        headers: { "content-type": "application/json", "x-forwarded-for": `10.0.${++visitor >> 8}.${visitor & 255}` },
      }),
    );
  const webhook = await import("../../../src/app/api/email/webhook/route");
  const tell = async (type: string, data: Row) => {
    const { data: body, headers } = signedWebhook({ type, created_at: new Date().toISOString(), data });
    return webhook.POST(new Request(`${ORIGIN}/api/email/webhook`, { method: "POST", body, headers }));
  };

  const PASS = { spf: "pass", dkim: "pass", dmarc: "pass" };
  type Mail = {
    from: string;
    text: string | null;
    html?: string | null;
    token?: string;
    subject?: string;
    cc?: string[];
    unverified?: boolean;
    fromLines?: number;
    files?: { filename: string; content_type: string; inline?: boolean; size?: number }[];
    headers?: Record<string, string>;
  };
  // An email arriving on a project's thread.
  const receive = (m: Mail) => {
    const emailId = `in-${received.size + 1}`;
    const address = /<([^<>]+)>$/.exec(m.from)?.[1] ?? m.from;
    const to = [`reply+${m.token ?? "lane"}@in.example.test`];
    const cc = m.cc ?? [];
    const messageId = `<${emailId}@mail.example.com>`;
    const listing = (m.files ?? []).map((file, i) => {
      const path = `/${emailId}/${i}`;
      files.set(path, "made up");
      return {
        id: `file-${i}`,
        filename: file.filename,
        size: file.size ?? 7,
        content_type: file.content_type,
        content_disposition: file.inline ? "inline" : "attachment",
        content_id: file.inline ? "photo" : null,
        download_url: `http://files.test${path}`,
      };
    });
    files.set(`/${emailId}/raw`, `${`From: ${m.from}\r\n`.repeat(m.fromLines ?? 1)}\r\n`);
    received.set(emailId, {
      id: emailId,
      from: address,
      to,
      cc,
      subject: m.subject ?? "Re: Your wedding",
      text: m.text,
      html: m.html ?? null,
      headers: { from: m.from, to: to.join(", "), ...(cc.length ? { cc: cc.join(", ") } : {}), ...m.headers },
      authentication: m.unverified ? { spf: "pass", dkim: "gray", dmarc: "fail" } : PASS,
      message_id: messageId,
      created_at: new Date().toISOString(),
      attachments: listing,
      listing,
      raw: { download_url: `http://files.test/${emailId}/raw` },
    });
    return tell("email.received", {
      email_id: emailId,
      created_at: new Date().toISOString(),
      from: address,
      to,
      cc,
      bcc: [],
      received_for: [],
      message_id: messageId,
      subject: m.subject ?? "Re: Your wedding",
      attachments: [],
    });
  };
  const fromJulian = (m: Partial<Mail>) => receive({ from: `Julian Perez <${OWNER}>`, text: "Saturday at two works.", ...m });

  if (replies) {
    const after: AfterReply[] = [];
    for (const { text, html } of replies) {
      store = freshStore();
      sent.length = 0;
      const answer = await fromJulian({ text, html });
      if (!answer.ok) throw new Error(`The webhook answered ${answer.status}`);
      const julians = (email: (typeof sent)[number]) => [email.to].flat().includes(OWNER);
      after.push({
        toPeople: sent.filter((email) => !julians(email)).map(({ html = "", text }) => ({ html, text })),
        notices: sent.filter(julians).map(({ text }) => ({ text })),
      });
    }
    return after;
  }

  // ── Signing in ──
  const portalLink = await import("../../../src/app/api/portal/request-link/route");
  const adminLink = await import("../../../src/app/api/admin/request-link/route");
  await when("Sign-in link: the portal", () => post(portalLink, "portal/request-link", { email: AVERY }));
  await when("Sign-in link: the hub", () => post(adminLink, "admin/request-link", { email: "admin@example.com" }));

  // ── The public forms ──
  const inquire = await import("../../../src/app/api/inquire/route");
  const inquiry = {
    name: "Riley Stone",
    email: "riley@example.com",
    phone: "(555) 555-0177",
    service: "weddings",
    eventDate: "2027-10-02",
    location: "Stone Barn, Leesburg, VA",
    budget: "$4,000 to $6,000",
    referral: "venue",
    referralOther: "Stone Barn",
    message: "Hi Julian,\n\nWe loved the barn photos. Are you free on October 2?\n\nRiley",
  };
  await when("Inquiry", () => post(inquire, "inquire", inquiry));
  await when("Inquiry about a bundle, with no assessment", () => {
    delete process.env.GROQ_API_KEY;
    return post(inquire, "inquire", { ...inquiry, service: "maternity", bundle: "maternity-newborn", eventDate: "" });
  });
  process.env.GROQ_API_KEY = "none";
  await when("Inquiry that came again without its link", () => {
    store.client_records[0].inquiry_message = "Are you free on June 12?";
    return post(inquire, "inquire", { ...inquiry, name: "Avery Lane", email: AVERY, message: "Hi again. Could we add an hour?" });
  });
  await when("Inquiry on a date someone is holding", () => {
    Object.assign(store.client_records.at(-1)!, { status: "proposal-sent", hold_until: "2027-01-15" });
    return post(inquire, "inquire", inquiry);
  });
  await when("Inquiry with no reply address set up", () => {
    process.env.RESEND_INBOUND_DOMAIN = "";
    return post(inquire, "inquire", inquiry).finally(() => (process.env.RESEND_INBOUND_DOMAIN = "in.example.test"));
  });
  await when("Inquiry while the store is down", () => {
    storeDown = true;
    return post(inquire, "inquire", inquiry).finally(() => (storeDown = false));
  });

  const { getQuestionnaire } = await import("../../../src/lib/questionnaires");
  const { firstUnanswered } = await import("../../../src/lib/questionnaire-merge");
  // A questionnaire answered with its first options and these answers.
  const answered = (slug: string, given: Record<string, string | string[]>) => {
    const answers = { ...given };
    for (;;) {
      const missing = firstUnanswered(getQuestionnaire(slug)!, answers);
      if (!missing) return answers;
      const { id, type, options } = missing.field;
      const first = options?.[0] ?? "Made up";
      answers[id] = type === "checkbox" ? [first] : type === "package" ? "Still deciding" : first;
    }
  };
  const questionnaire = await import("../../../src/app/api/questionnaire/route");
  const wedding = answered("weddings", {
    fullName: "Avery Lane",
    partnerFullName: "Jordan Reed",
    email: AVERY,
    phone: "(555) 555-0140",
    eventDate: "2027-06-12",
    venueName: "The Mill House",
    ceremonyStartTime: "16:00",
    guestCount: "90",
    brideParentsNames: "Pat and Robin Lane",
    anythingElse: "My grandmother walks slowly.\nShe'd love a photo by the oak.",
  });
  const keyed = { service: "weddings", project: LANE, key: formKeyFor(LANE) };
  await when("Questionnaire, the first answers", () => post(questionnaire, "questionnaire", { ...keyed, answers: wedding }));
  await when("Questionnaire, changed answers", () => {
    store.client_records[0].questionnaire_snapshot = JSON.stringify(wedding);
    const changed = { weddingParty: "Five each", ceremonyStartTime: "16:30" };
    return post(questionnaire, "questionnaire", {
      ...keyed,
      answers: { ...wedding, ...changed },
      changed: Object.keys(changed),
    });
  });
  await when("Questionnaire that came without its link", () => {
    store.client_records[0].questionnaire_snapshot = JSON.stringify(wedding);
    return post(questionnaire, "questionnaire", { service: "weddings", answers: { ...wedding, guestCount: "110" } });
  });
  await when("Questionnaire with a file and no plan, from a new address", () => {
    process.env.BLOB_READ_WRITE_TOKEN = BLOB_TOKEN;
    const upload = `https://${BLOB_STORE_HOST}/questionnaires/portraiture/1700000000000-mood.png`;
    return post(questionnaire, "questionnaire", {
      service: "portraiture",
      answers: answered("portraiture", {
        fullName: "Riley Stone",
        email: "riley@example.com",
        phone: "(555) 555-0177",
        inspirationFiles: JSON.stringify([{ url: upload, name: "mood & <light>.png", size: 7 }]),
      }),
    }).finally(() => delete process.env.BLOB_READ_WRITE_TOKEN);
  });

  // ── The portal ──
  await asClient(AVERY);
  const details = await import("../../../src/app/api/portal/update/route");
  await when("The client changed their details", () =>
    post(details, "portal/update", { projectId: LANE, phone: "(555) 555-0199", guestCount: 95 }),
  );
  const started = await import("../../../src/app/api/portal/create-project/route");
  await when("The client started a project", () =>
    post(started, "portal/create-project", { serviceType: "newborn", eventDate: "2027-09-01", force: true }),
  );
  const portalPost = await import("../../../src/app/api/portal/messages/route");
  await when("Alert: a message in the portal", () =>
    post(portalPost, "portal/messages", {
      projectId: LANE,
      bodyHtml:
        '<p>Could we start <strong>an hour earlier</strong>?</p><ul><li>Hair at nine</li><li>Photos at eleven</li></ul><p>Here is <a href="https://maps.example.test/barn">the barn</a>.</p>',
    }),
  );
  const attach = await import("../../../src/app/api/portal/attach-document/route");
  const uploads = () => {
    process.env.BLOB_READ_WRITE_TOKEN = BLOB_TOKEN;
    const url = `https://${BLOB_STORE_HOST}/portal/${LANE}/1700000000000-list.pdf`;
    return post(attach, "portal/attach-document", { projectId: LANE, url, label: "Shot list", type: "moodboard" }).finally(
      () => delete process.env.BLOB_READ_WRITE_TOKEN,
    );
  };
  await when("The client uploaded a file", uploads);
  await asClient(JORDAN);
  await when("The partner uploaded a file", uploads);
  await asClient(AVERY);
  const group = await import("../../../src/app/api/portal/booking/route");
  // Two projects nobody has booked yet, in a booking or out of it.
  const open = (over: Row) => {
    for (const row of store.client_records) if ([id(2), id(5)].includes(String(row.id))) Object.assign(row, { status: "responded", ...over });
  };
  await when("The client grouped two projects", () => {
    open({ bundle_id: null });
    return post(group, "portal/booking", { action: "join", projectIds: [id(2), id(5)], label: "Avery's First Year" });
  });
  await when("The client took a project out of a booking, which ended it", () => {
    open({});
    return post(group, "portal/booking", { action: "leave", projectId: id(5) });
  });

  // ── What the daily job tells Julian, as text alone ──
  const { sendEmail } = await import("../../../src/lib/email/send");
  const { refreshModels } = await import("../../../src/lib/ai/models");
  await when("The AI's models changed", () => {
    const was = { ok: true, summary: "openai/gpt-oss-120b / llama-3.3-70b-versatile / none", at: EARLIER };
    store.app_settings.push({ key: "notice:ai-models", value: was });
    return refreshModels("The daily check found a change.", async () => true);
  });
  const { fileReportEmail } = await import("../../../src/lib/file-report-email");
  await when("The files no project uses", () => {
    const file = (folder: string, name: string, goesOn: string) => ({
      folder,
      url: `https://${BLOB_STORE_HOST}/${folder}${name}`,
      pathname: `${folder}${name}`,
      uploadedAt: new Date(EARLIER),
      since: "2026-11-02",
      goesOn,
    });
    const files = [file("portal/", `${LANE}/old-list.pdf`, "2026-12-09"), file("questionnaires/", "weddings/mood.png", "2027-01-31")];
    return sendEmail({ to: OWNER, ...fileReportEmail({ files, noneLinked: true, heldBack: true, today: "2026-11-30" }), sender: "site" });
  });

  // ── Invites, notices to a client, the morning email ──
  const { sendCollaboratorInviteEmail, sendPartnerInviteEmail, sendPeopleNotice, emailOwner } =
    await import("../../../src/lib/email/notify");
  const inviteLink = `${ORIGIN}/portal/verify?token=made-up`;
  await when("Invite: a second photographer", () =>
    sendCollaboratorInviteEmail({ to: SAM, projectName: "Avery & Jordan's Wedding", inviteLink }),
  );
  const lane = { id: LANE, email: AVERY, clientName: "Avery Lane", projectName: "Avery & Jordan's Wedding", serviceType: "weddings" };
  await when("Invite: a partner", () =>
    sendPartnerInviteEmail({ to: JORDAN, project: lane, inviteLink, replyTo: "reply+lane@in.example.test", key: "invite" }),
  );
  await when("Note to the client: a partner was added", () =>
    sendPeopleNotice({ project: lane, role: "partner", address: JORDAN, key: "partner" }),
  );
  await when("Note to the client: someone is copied", () =>
    sendPeopleNotice({ project: lane, role: "cc", address: PLANNER, key: "cc" }),
  );
  const { morningEmail } = await import("../../../src/lib/today");
  const today = (n: number, projectName: string, reason: string, label: string): TodayRow => ({
    projectId: id(n),
    projectName,
    rule: "inquiry-unanswered" as TodayRow["rule"],
    key: `row-${n}`,
    reason,
    due: "2026-11-28",
    action: { label, href: `/admin/projects/${id(n)}` },
  });
  await when("The morning email", () =>
    emailOwner(
      morningEmail(
        [
          today(1, "Avery & Jordan's Wedding", "Avery wrote on November 28, not answered yet", "Reply"),
          today(4, "Casey's Wedding", "Second payment due Friday", "Send a reminder"),
        ],
        "2026-11-30",
        ["First Year Bundle isn't offered. Its package was renamed in Studio."],
      )!,
    ),
  );

  // ── Mail on a thread, as Julian's alerts carry it ──
  const words = "Could we start an hour earlier?\n\nThe barn opens at nine: https://maps.example.test/barn";
  const shotList: Mail["files"] = [{ filename: "shot-list.pdf", content_type: "application/pdf" }];
  const avery = { from: `Avery Lane <${AVERY}>`, text: words };
  const jordan = { from: `Jordan Reed <${JORDAN}>`, text: words };
  const planner = { from: `The Planner <${PLANNER}>`, text: words };
  const sam = { from: `Sam Lee <${SAM}>`, text: words, subject: "Parking on the day" };
  await when("Alert: the client replied", () => receive(avery));
  await when("Alert: the client replied with a file", () => receive({ ...avery, files: shotList }));
  await when("Alert: the client replied with a file too large to pass on", () =>
    receive({ ...avery, files: [{ filename: "a-long-film.mov", content_type: "video/quicktime", size: 90_000_000 }] }),
  );
  await when("Alert: the client, not verified", () => receive({ ...avery, unverified: true, files: shotList }));
  await when("Alert: the client, under two From lines", () => receive({ ...avery, fromLines: 2 }));
  await when("Alert: the client on a booking's session", () => receive({ ...avery, token: "portraits" }));
  await when("Alert: the client answered a note about someone", () => {
    store.client_messages.push({
      id: id(70),
      project_id: LANE,
      direction: "out",
      channel: "email",
      kind: "update",
      status: "sent",
      subject: `I added ${JORDAN} to your wedding`,
      to_addr: AVERY,
      message_id: "<note@mail.example.com>",
      sent_at: EARLIER,
      attachments: [],
    });
    return receive({ ...avery, text: "That isn't the right address.", headers: { "in-reply-to": "<note@mail.example.com>" } });
  });
  await when("Alert: the partner replied", () => receive(jordan));
  await when("Alert: a surprise's partner replied", () => receive({ ...jordan, token: "surprise" }));
  await when("Alert: someone on the Cc list replied", () => receive(planner));
  await when("Alert: someone on the Cc list, not verified", () => receive({ ...planner, unverified: true }));
  await when("Alert: a second photographer replied", () => receive(sam));
  await when("Alert: a second photographer, not verified", () => receive({ ...sam, unverified: true }));
  await when("Alert: a stranger wrote", () => receive({ from: "Stranger <stranger@elsewhere.example>", text: words, files: shotList }));

  // ── Julian's own answers from Gmail ──
  await when("His answer from Gmail, passed on", () =>
    fromJulian({
      text: "Saturday at two works.\n\nThe map <https://maps.example.test/barn> shows the gate.\nSee you there!",
      html: '<div dir="ltr">Saturday at two works.<br><br><a href="https://maps.example.test/barn">The map</a> shows the gate.<br>See you there!</div>',
    }),
  );
  await when("Notice: his answer also went to someone else", () => fromJulian({ cc: ["events@venue.example"] }));
  await when("Notice: his answer still held the alert", () =>
    fromJulian({ text: "Saturday works.\n\nReply to this email and it goes to Avery from the studio address, on the thread." }),
  );
  await when("Notice: he answered inside the quote", () =>
    fromJulian({ text: "Yes.\n\nOn Mon, Nov 30, 2026 at 9:00 AM Avery wrote:\n> Could we start earlier?\nYes, at one.\n> Thanks" }),
  );
  await when("Notice: his answer wasn't verified", () => fromJulian({ unverified: true }));
  await when("Notice: a file that can't go by email", () =>
    fromJulian({ files: [{ filename: "setup.exe", content_type: "application/octet-stream" }] }),
  );
  await when("Notice: his answer was only a photo", () =>
    fromJulian({
      text: "[image: barn.jpg]",
      html: '<div dir="ltr"><img src="cid:photo" alt="barn.jpg"></div>',
      files: [{ filename: "barn.jpg", content_type: "image/jpeg", inline: true, size: 400_000 }],
    }),
  );
  await when("Notice: his answer took the alert straight to them", () =>
    fromJulian({
      cc: [AVERY, JORDAN],
      text: "Saturday works.\n\nOn Mon, Nov 30, 2026 at 9:00 AM Avery via the site wrote:\n> Reply to this email and it goes to Avery from the studio address, on the thread.",
    }),
  );
  await when("Notice: Resend refused his answer", () => {
    resendRefuses = true;
    return fromJulian({}).finally(() => (resendRefuses = false));
  });
  const confirmFiles = async (from: string) => {
    const { sendConfirmedFiles } = await import("../../../src/lib/email/relay");
    await receive({ from, text: words, unverified: true, files: shotList });
    sent.length = 0;
    const attachments: ReceivedFile[] = [{ id: "file-0", filename: "shot-list.pdf", contentType: "application/pdf", size: 7 }];
    await sendConfirmedFiles(
      {
        id: id(71),
        projectId: LANE,
        kind: "reply",
        fromAddr: from,
        subject: "Re: Your wedding",
        messageId: "<confirmed@mail.example.com>",
        resendId: `in-${received.size}`,
        attachments,
        sentAt: new Date().toISOString(),
      },
      ORIGIN,
    );
  };
  await when("Alert: a confirmed message's files", () => confirmFiles(AVERY));

  // ── What happened to an email ──
  const happened = (type: string, to: string[], extra: Row = {}) => {
    store.client_messages.push({
      id: id(72),
      project_id: LANE,
      direction: "out",
      channel: "email",
      kind: "compose",
      status: "sent",
      subject: "Your wedding",
      to_addr: `${AVERY}, ${JORDAN}`,
      cc_addr: PLANNER,
      resend_id: "went",
      sent_at: EARLIER,
      attachments: [],
    });
    return tell(type, {
      email_id: "went",
      created_at: new Date().toISOString(),
      from: "julian@studio.example.com",
      to,
      subject: "Your wedding",
      ...extra,
    });
  };
  const bounce = { bounce: { message: "the mailbox is full", type: "Transient", subType: "MailboxFull" } };
  await when("Notice: an email bounced", () => happened("email.bounced", [AVERY], bounce));
  await when("Notice: an email to the Cc list bounced", () => happened("email.bounced", [PLANNER], bounce));
  await when("Notice: an email missed someone", () => happened("email.bounced", [], bounce));
  await when("Notice: an email was marked as spam", () => happened("email.complained", [AVERY]));
  await when("Notice: Resend won't send to the client", () => happened("email.suppressed", [AVERY]));
  await when("Notice: Resend won't send to the Cc list", () => happened("email.suppressed", [PLANNER]));

  // ── Written in Compose ──
  const compose = await import("../../../src/app/api/admin/send-email/route");
  const write = (body: Row) => post(compose, "admin/send-email", { projectId: LANE, subject: "Your wedding day", ...body });
  await when("Written email, formatted", () =>
    write({
      bodyHtml: [
        "<p>Hi Avery,</p>",
        "<p>So good talking today! Here's <strong>what's next</strong>, <em>in order</em>, <u>with dates</u> and a guess:</p>",
        "<ul><li>The timeline<ul><li>Hair at nine</li><li>First look at two</li></ul></li><li>The family list</li></ul>",
        "<ol><li>Read the plan</li><li>Tell me what's off</li></ol>",
        "<blockquote><p>We'd love a photo by the oak.</p></blockquote>",
        '<p>The whole plan is in <a href="https://links.example.com/day-plan">the day plan</a>.<br>Reply with anything I missed.</p>',
        "<p>Thanks,<br>Julian</p>",
      ].join(""),
    }),
  );
  await when("Written email, as plain text", () =>
    write({ body: "Hi Avery,\n\nThe plan is at https://links.example.com/day-plan.\nTell me what's off.\n\nThanks,\nJulian" }),
  );
  const { EMAIL_TEMPLATES } = await import("../../../src/lib/email/email-pipeline");
  const { textToHtml } = await import("../../../src/lib/rich-text");
  const filled = (text: string) =>
    text
      .replace(/\{\{\w*Url\}\}/g, "https://links.example.com/made-up")
      .replace(/\{\{firstName\}\}/g, "Avery")
      .replace(/\{\{[^}]*\}\}/g, "something made up")
      .replace(/\[[^\]]*\]/g, "A line written by hand.");
  const { BrandedEmailLayout, PipelineEmailTemplate } = await import("../../../src/lib/email/email-templates");
  const { parseRich } = await import("../../../src/lib/rich-text");
  const { render } = await import("@react-email/components");
  for (const t of EMAIL_TEMPLATES) {
    const [subject, text] = [filled(t.subject), filled(t.body)];
    // As the route draws it, without the checks on what the project has.
    await when(
      `Compose: ${t.name}`,
      async () => {
        const children = PipelineEmailTemplate({ nodes: parseRich(textToHtml(text)) });
        await sendEmail({ to: AVERY, subject, text, html: await render(BrandedEmailLayout({ preview: subject, children })) });
      },
      { template: true },
    );
  }
  return out;
}

void main().then(
  (result) => process.stdout.write(`\n${JSON.stringify(result)}`, () => process.exit(0)),
  (err) => {
    process.stderr.write(`${(err as Error).stack}\n`);
    process.exit(1);
  },
);
