import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { test, expect, hasTestStore, type FakeCall } from "./support/fixtures";
import { newBooking } from "./support/bookings";
import { newProject, patchProject, readProject, stampedAddress } from "./support/test-store";
import { formKeyFor } from "./support/auth-secret";
import { advanceToLastSection, completeQuestionnaire, satisfyVisible } from "./support/questionnaire";
import { BLOB_STORE_HOST } from "./support/blob";
import { NEVER_PRINTED, wedding as MADE_UP } from "./support/made-up-shoots";
import { pdfText } from "./support/pdf-text";
import { PLAN_PDFS, PLAN_PDF_PREFIX, PLAN_PDF_ROUTE, planPdfFor, planPdfKey } from "../../src/lib/plan-pdfs";
import { siblingForm } from "../../src/lib/questionnaire-bundles";
import { firstUnanswered } from "../../src/lib/questionnaire-merge";
import {
  getQuestionnaire,
  isAnswerEmpty,
  parseFiles,
  type Field,
  type Questionnaire,
} from "../../src/lib/questionnaires";

// The plan PDFs: which questionnaires have one and where it's stored
// (src/lib/plan-pdfs.ts), and the answer rules every route and the form
// share (src/lib/questionnaires.ts), checked without a server. Then
// /api/plan-pdf's refusals, a file answer that isn't the form's own upload
// among them, and a weddings and a films questionnaire walked to the end in
// the browser: the plan is rendered with nothing in it but what the couple
// wrote, attached to both emails, stored privately, linked on the project
// and downloaded, and the answers the form sent are posted back to
// /api/plan-pdf. The client's confirmation joins the project's conversation,
// under its subject once it has one; the owner's alert keeps its own, with
// Reply-To the project's reply address when a project holds the answers (the
// client's without one), and a footer saying where an answer goes. The
// redirects from the old plan routes are checked in uploads.spec.ts. The
// weddings walk opens the project's keyed link, so its answers are trusted
// there and applied as sent. A booking's session's keyed form leaves out the
// package, and its Preview and Download post the form's link and say so, so
// the plan renders without it. The route draws only the answers it's sent,
// never ones the project has.

test.describe("the plan table", () => {
  test("weddings and films have a plan; nothing else does", () => {
    expect(planPdfFor("weddings")).toEqual({ slug: "weddings", label: "Wedding Day Plan", filename: "Wedding-Day-Plan.pdf" });
    expect(planPdfFor("wedding-films")).toEqual({
      slug: "wedding-films",
      label: "Wedding Films Plan",
      filename: "Wedding-Films-Plan.pdf",
    });
    for (const slug of ["portraiture", "unknown", "", "__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(planPdfFor(slug), slug).toBeNull();
    }
  });

  test("a plan is stored under client-plans/ by its filename, lower-cased", () => {
    expect(PLAN_PDF_PREFIX).toBe("client-plans/");
    expect(planPdfKey("weddings")).toBe("client-plans/wedding-day-plan.pdf");
    expect(planPdfKey("wedding-films")).toBe("client-plans/wedding-films-plan.pdf");
    expect(Object.keys(PLAN_PDFS).sort()).toEqual(["wedding-films", "weddings"]);
  });
});

const uploaded = `https://${BLOB_STORE_HOST}/questionnaires/weddings/1700000000000-x.pdf`;
const file = JSON.stringify([{ url: uploaded, name: "x.pdf", size: 1 }]);

// An answer of the right shape for a field, to fill a form with.
const answerFor = (f: Field): string | string[] => {
  if (f.type === "checkbox") return [f.options?.[0] ?? "E2E"];
  if (f.type === "file") return file;
  if (f.type === "package") return "Still deciding";
  return f.options?.[0] ?? "E2E";
};

// Answers every required question the way the form would, one at a time, so a
// question revealed by an earlier answer is answered too. `given` are answers to
// start from.
function complete(q: Questionnaire, given: Record<string, string> = {}): Record<string, string | string[]> {
  const answers: Record<string, string | string[]> = { ...given };
  for (let i = 0; i < 500; i++) {
    const missing = firstUnanswered(q, answers);
    if (!missing) return answers;
    answers[missing.field.id] = answerFor(missing.field);
  }
  throw new Error(`${q.slug} never completes`);
}

test.describe("the answer rules", () => {
  test("a file field's value is parsed into its files", () => {
    expect(parseFiles(file)).toEqual([{ url: uploaded, name: "x.pdf", size: 1 }]);
    expect(parseFiles(JSON.stringify([{ url: "u", name: "n" }, { url: 1, name: "n" }, null, "x"]))).toEqual([
      { url: "u", name: "n" },
    ]);
    for (const v of ["", "[]", "not json", '{"url":"u","name":"n"}', ["[]"], undefined, null, 3]) {
      expect(parseFiles(v), JSON.stringify(v)).toEqual([]);
    }
  });

  test("an answer is empty when missing, blank, an empty list, or a file field with no files", () => {
    for (const v of [undefined, "", []]) expect(isAnswerEmpty("text", v), JSON.stringify(v)).toBe(true);
    expect(isAnswerEmpty("checkbox", [])).toBe(true);
    expect(isAnswerEmpty("file", "[]")).toBe(true);
    expect(isAnswerEmpty("file", "not json")).toBe(true);
    expect(isAnswerEmpty("file", file)).toBe(false);
    expect(isAnswerEmpty("text", "[]")).toBe(false);
    expect(isAnswerEmpty("checkbox", ["Yes"])).toBe(false);
    expect(isAnswerEmpty("text", " ")).toBe(false);
  });

  test("the first required question left unanswered is named, in the form's order", () => {
    const q = getQuestionnaire("weddings");
    expect(q).toBeTruthy();
    const answers = complete(q!);
    expect(firstUnanswered(q!, answers)).toBeNull();

    // A required checkbox group with no box ticked.
    const unticked = firstUnanswered(q!, { ...answers, firstLook: [] });
    expect(unticked?.field.id).toBe("firstLook");
    expect(q!.sections.find((s) => s.title === unticked?.section)?.fields).toContain(unticked?.field);

    const withoutFirstLook = { ...answers };
    delete withoutFirstLook.firstLook;
    expect(firstUnanswered(q!, withoutFirstLook)?.field.id).toBe("firstLook");

    // Nothing answered names the first required question of the first section.
    const first = firstUnanswered(q!, {});
    expect(first?.section).toBe(q!.sections[0].title);
    expect(first?.field).toBe(q!.sections[0].fields.find((f) => f.required));
  });

  test("a required file field holding \"[]\" is unanswered; hidden questions aren't required", () => {
    const q: Questionnaire = {
      slug: "portraiture",
      title: "E2E",
      intro: "",
      estimatedMinutes: 1,
      sections: [
        {
          title: "Files",
          fields: [
            { id: "files", label: "Your files", type: "file", required: true },
            { id: "why", label: "Why", type: "text", required: true, showIf: { id: "files", equals: "never" } },
          ],
        },
        { title: "Hidden", showIf: { id: "files", equals: "never" }, fields: [{ id: "x", label: "X", type: "text", required: true }] },
      ],
    };
    expect(firstUnanswered(q, { files: "[]" })?.field.id).toBe("files");
    expect(firstUnanswered(q, {})?.field.id).toBe("files");
    expect(firstUnanswered(q, { files: file })).toBeNull();
  });
});

test.describe("POST /api/plan-pdf", () => {
  test("a service with no plan is refused", async ({ request }) => {
    for (const service of ["portraiture", "not-a-real-service", "__proto__", "constructor"]) {
      const res = await request.post(PLAN_PDF_ROUTE, { data: { service, answers: {} } });
      expect(res.status(), service).toBe(400);
      expect((await res.json()).error, service).toBe("There's no plan PDF for that service.");
    }
  });

  test("empty answers are refused, naming the first required question", async ({ request }) => {
    for (const service of Object.keys(PLAN_PDFS)) {
      const res = await request.post(PLAN_PDF_ROUTE, { data: { service, answers: {} } });
      expect(res.status(), service).toBe(400);
      const first = firstUnanswered(getQuestionnaire(service)!, {})!.field.label;
      expect((await res.json()).error, service).toBe(`Missing required field: ${first}`);
    }
  });

  test("a file answer that isn't one of the form's own uploads is refused", async ({ request }) => {
    // Another questionnaire's upload, in an optional file field.
    const answers = {
      ...complete(getQuestionnaire("weddings")!),
      inspirationFiles: JSON.stringify([
        { url: `https://${BLOB_STORE_HOST}/questionnaires/maternity/1700000000000-mood.png`, name: "mood.png", size: 1 },
      ]),
    };
    // From its own address, so a rerun on a server still up stays under the
    // route's limit.
    const res = await request.post(PLAN_PDF_ROUTE, {
      data: { service: "weddings", answers },
      headers: { "x-forwarded-for": `10.252.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}` },
    });
    expect(res.status()).toBe(400);
    expect((await res.json()).error).toBe(
      `A file in ${fieldLabel("weddings", "inspirationFiles")} isn't one of this form's uploads.`,
    );
  });

  test("an answer under a question's old name prints in its place, and one to a question no longer asked where the plan has a line for it", async ({
    request,
  }) => {
    const words = async (service: string, more: Record<string, string>, leaveOut: string[]) => {
      const answers = complete(getQuestionnaire(service)!, more);
      for (const id of leaveOut) delete answers[id];
      const res = await request.post(PLAN_PDF_ROUTE, {
        data: { service, answers },
        headers: { "x-forwarded-for": `10.252.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}` },
      });
      expect(res.status(), service).toBe(200);
      return pdfText(await res.body()).replace(/\s+/g, " ");
    };
    const day = await words("weddings", { package: "Silver", moodVibe: "Warm and easy", speeches: "Yes, three" }, ["vibe"]);
    expect(day).toContain("Mood Warm and easy");
    expect(day).toContain("Speeches / toasts Yes, three");
    const films = await words("wedding-films", { gettingReadyStart: "11:05", plannerContact: "Sam Hill, 555-0142" }, ["gettingReadyTime", "plannerInfo"]);
    expect(films).toContain("Getting ready start 11:05 AM");
    expect(films).toContain("Planner / coordinator Sam Hill, 555-0142");
  });

  test("a filled honeypot gets a silent success, not a PDF", async ({ request }) => {
    const res = await request.post(PLAN_PDF_ROUTE, {
      data: { service: "weddings", hp_company: "bot-filled", answers: {} },
    });
    expect(res.status()).toBe(200);
    const body = await res.body();
    expect(body.subarray(0, 4).toString()).not.toBe("%PDF");
    expect(JSON.parse(body.toString())).toEqual({ ok: true });
  });
});

type Answers = Record<string, string | string[]>;
type Attachment = { filename?: string; content?: unknown };

const OWNER = "owner@example.com";
// The form alert's footer on reply+, as its text part ends: who an answer
// reaches, then how to copy someone in.
const REPLY_PLUS_FOOTER =
  /\n\nReply to this email and it goes to [^\n]+ from the studio address, on the thread\.\nTo copy someone in, add them under Who gets the emails on the project first, then reply without Cc or Bcc\. Gmail's Cc or Bcc would send them this whole email\.$/;
// The same two lines in the HTML, one paragraph each.
const REPLY_PLUS_HTML =
  /<p[^>]*>Reply to this email and it goes to [^<]+ from the studio address, on the thread\.<\/p><p[^>]*>To copy someone in, add them under Who gets the emails on the project first, then reply without Cc or Bcc\. Gmail&#x27;s Cc or Bcc would send them this whole email\.<\/p>/;
const fieldLabel = (slug: string, id: string) =>
  getQuestionnaire(slug)!.sections.flatMap((s) => s.fields).find((f) => f.id === id)!.label;

// An emailed attachment's bytes: the email library sends a Buffer as
// { type: "Buffer", data: [...] }, and base64 text as is.
function bytesOf(content: unknown): Buffer {
  if (typeof content === "string") return Buffer.from(content, "base64");
  return Buffer.from((content as { data?: number[] } | null)?.data ?? []);
}

function attachmentsOf(call: FakeCall | undefined): Attachment[] {
  return (call?.body?.attachments ?? []) as Attachment[];
}

// What a project holds that only Julian has seen.
const WHAT_HE_KNOWS = {
  calls: MADE_UP.calls,
  plan_summary: NEVER_PRINTED.planSummary,
  budget: NEVER_PRINTED.budget,
};

// A plan the couple gets opens with what they told him and holds nothing else
// that he knows, nor how they found him.
function expectTheirsAlone(pdf: Buffer, answers: Answers) {
  const words = pdfText(pdf).replace(/\s+/g, " ");
  expect(words).toContain("What you told me The feel Style");
  expect(words).toContain(String(answers.stylePreference));
  for (const his of [...Object.values(NEVER_PRINTED), "walking shots", "on the call", "How they found me"]) expect(words, his).not.toContain(his);
}

// Every email the fake Resend was asked to send to `address`, refused or not.
async function emailsTo(fakes: { calls(p: "resend"): Promise<FakeCall[]> }, address: string) {
  return (await fakes.calls("resend")).filter(
    (c) => c.path === "/emails" && [c.body?.to].flat().includes(address),
  );
}

// The owner's alert for the questionnaire just sent.
async function ownerAlert(fakes: { calls(p: "resend"): Promise<FakeCall[]> }) {
  return (await emailsTo(fakes, OWNER))
    .filter((c) => String(c.body?.subject).startsWith("New questionnaire:"))
    .at(-1);
}

// Walks the questionnaire to its last section and submits it. Answers the
// route's reply and the answers the form sent.
async function submitQuestionnaire(page: Page, slug: string, params: Record<string, string>) {
  await page.goto(`/questionnaire/${slug}?${new URLSearchParams(params).toString()}`);
  await advanceToLastSection(page);
  await satisfyVisible(page);
  const submitted = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/questionnaire" && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Submit questionnaire" }).click();
  const res = await submitted;
  expect(res.status(), await res.text()).toBe(200);
  const answers = (res.request().postDataJSON() as { answers: Answers }).answers;
  await expect(page.getByRole("heading", { name: "Thank you." })).toBeVisible();
  return { reply: (await res.json()) as Record<string, unknown>, answers };
}

// A page response or an API response holding the plan's PDF.
type PdfResponse = { status(): number; headers(): Record<string, string>; body(): Promise<Buffer> };

// The answer's status and headers, and its bytes unless `bytes` is false: the
// page reads the response it turns into a download, so the browser's copy of
// the body can come back empty, and the download's own file is checked instead.
async function expectPdf(res: PdfResponse, filename: string, { bytes = true }: { bytes?: boolean } = {}) {
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toBe("application/pdf");
  expect(res.headers()["content-disposition"]).toBe(`attachment; filename="${filename}"`);
  if (bytes) expect((await res.body()).subarray(0, 4).toString()).toBe("%PDF");
}

test("weddings: the plan is emailed to both, stored, linked on the project, and downloads", async ({
  page,
  adminRequest,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  test.slow();
  const p = await newProject(adminRequest, "Plan PDF");
  // A call behind it, and a plan he wrote: neither is theirs to find in a PDF
  // that goes out before anyone reads it.
  await patchProject(p.id, WHAT_HE_KNOWS);
  // The conversation so far: Julian's first email, then one under a new subject.
  for (const data of [
    { subject: "Your wedding inquiry", body: "Hi,\n\nThanks for writing.\n\nJulian" },
    { subject: "Planning your wedding day", newSubject: true, body: "Hi,\n\nThe questionnaire is ready.\n\nJulian" },
  ]) {
    expect((await adminRequest.post("/api/admin/send-email", { data: { projectId: p.id, ...data } })).status()).toBe(200);
  }
  // The project's keyed link: what the project knows wins over the address,
  // and a package is never carried, so the walk picks one on the form.
  const { reply, answers } = await submitQuestionnaire(page, "weddings", {
    project: p.id,
    key: formKeyFor(p.id),
    fullName: p.name,
    email: p.email,
    phone: "(703) 555-0177",
    partnerFullName: "E2E Partner",
    bookingStatus: "I'm already booked, let's plan",
  });
  expect(reply).toEqual({ ok: true, attachedToProject: true, planEmailed: true });
  // The required checkbox group was answered by ticking one box.
  expect(answers.firstLook).toHaveLength(1);

  // Both emails carry the PDF under the plan's filename, and say so. The
  // confirmation goes under the conversation's newest subject; the alert
  // keeps its own, with Reply-To the project's reply address and the footer
  // that says so, in its HTML and at the end of its text.
  const owner = await ownerAlert(fakes);
  const confirmation = (await emailsTo(fakes, p.email)).at(-1);
  expect(confirmation?.body?.subject).toBe("Re: Planning your wedding day");
  expect(String(owner?.body?.subject)).toMatch(new RegExp(`^New questionnaire: .*${p.name}`));
  const { reply_token: token } = await readProject(p.id, "reply_token");
  expect(owner?.body?.reply_to).toBe(`reply+${token}@in.example.test`);
  expect(String(owner?.body?.text)).toMatch(REPLY_PLUS_FOOTER);
  expect(String(owner?.body?.html)).toMatch(REPLY_PLUS_HTML);
  for (const sent of [owner, confirmation]) {
    const attached = attachmentsOf(sent);
    expect(attached.map((a) => a.filename)).toEqual(["Wedding-Day-Plan.pdf"]);
    const pdf = bytesOf(attached[0].content);
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    expectTheirsAlone(pdf, answers);
  }
  for (const part of [owner?.body?.html, owner?.body?.text]) {
    expect(String(part)).toContain("Wedding Day Plan PDF is attached to this email.");
  }
  expect(String(confirmation?.body?.html)).toContain("Your Wedding Day Plan");
  for (const part of [confirmation?.body?.html, confirmation?.body?.text]) {
    expect(String(part)).toContain(
      "A PDF copy of your Wedding Day Plan is attached to this email. Save or print it if you like.",
    );
  }

  // Stored once under the plan's key, and linked on the project.
  const puts = (await fakes.calls("blob")).filter((c) => c.method === "PUT");
  expect(puts.map((c) => c.query.pathname)).toEqual([planPdfKey("weddings")]);
  expect(puts[0].headers["x-content-type"]).toBe("application/pdf");
  // The store is private: a public upload would be refused.
  expect(puts[0].headers["x-vercel-blob-access"]).toBe("private");
  const stored = (await fakes.blobs()).find((b) => b.pathname.startsWith("client-plans/wedding-day-plan-"));
  expect(stored?.url).toMatch(
    new RegExp(`^https://${BLOB_STORE_HOST.replaceAll(".", "\\.")}/client-plans/wedding-day-plan-[^/]+\\.pdf$`),
  );
  const { documents } = await readProject(p.id, "documents");
  const plans = (documents as { label: string; type: string; url: string }[]).filter(
    (d) => d.type === "questionnaire-pdf",
  );
  expect(plans).toEqual([expect.objectContaining({ label: "Wedding Day Plan", url: stored!.url })]);

  // The thank-you says a copy was emailed, and the plan downloads.
  await expect(page.getByText("Your Wedding Day Plan", { exact: true })).toBeVisible();
  await expect(page.getByText("A PDF copy was also sent to your email.", { exact: true })).toBeVisible();
  const rendered = page.waitForResponse((r) => new URL(r.url()).pathname === PLAN_PDF_ROUTE);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download Wedding Day Plan (PDF)" }).click();
  await expectPdf(await rendered, "Wedding-Day-Plan.pdf", { bytes: false });
  const saved = await download;
  expect(saved.suggestedFilename()).toBe("Wedding-Day-Plan.pdf");
  expect((await readFile(await saved.path())).subarray(0, 4).toString()).toBe("%PDF");

  // The answers the form sent render the plan, and the route checks them the
  // way the submit route does: required questions first, then the length cap.
  const post = (a: Answers) => page.request.post(PLAN_PDF_ROUTE, { data: { service: "weddings", answers: a } });
  await expectPdf(await post(answers), "Wedding-Day-Plan.pdf");
  const unticked = await post({ ...answers, firstLook: [] });
  expect(unticked.status()).toBe(400);
  expect((await unticked.json()).error).toBe(`Missing required field: ${fieldLabel("weddings", "firstLook")}`);
  const tooLong = await post({ ...answers, partnerFullName: "x".repeat(5001) });
  expect(tooLong.status()).toBe(400);
  expect((await tooLong.json()).error).toContain("too long");
});

test("weddings: on a project that has answers the route draws only what it's sent, and its refusal says none of them, with the project's key or signed in", async ({
  adminRequest,
  keyless,
  portalPage,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "Plan earlier answers");
  const who = { fullName: p.name, email: p.email, partnerFullName: "Sam Lane" };
  const { answers } = completeQuestionnaire("weddings", p.id, { ...who, weddingParty: "The Millpond cousins" });
  await patchProject(p.id, { ...WHAT_HE_KNOWS, questionnaire_snapshot: JSON.stringify(answers) });
  const first = firstUnanswered(getQuestionnaire("weddings")!, who)!.field.label;
  const link = { service: "weddings", project: p.id, key: formKeyFor(p.id) };
  for (const ctx of [keyless, (await portalPage(p.email)).request]) {
    const res = await ctx.post(PLAN_PDF_ROUTE, { data: { ...link, answers: who } });
    expect(res.status()).toBe(400);
    expect(await res.json()).toEqual({ error: `Missing required field: ${first}` });
  }
  const drawn = await keyless.post(PLAN_PDF_ROUTE, { data: { ...link, answers } });
  await expectPdf(drawn, "Wedding-Day-Plan.pdf");
  expectTheirsAlone(await drawn.body(), answers);
});

test("weddings: a booking's session's keyed form previews and downloads its plan with no package", async ({
  page,
  adminRequest,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  test.slow();
  const email = stampedAddress("plan booking");
  const wedding = await newProject(adminRequest, "Plan booking wedding", { eventDate: "2030-06-01", email });
  const engagement = await newProject(adminRequest, "Plan booking engagement", {
    serviceType: "engagements-couples",
    eventDate: "2030-03-01",
    email,
  });
  await newBooking(adminRequest, [wedding, engagement], `E2E Plan booking ${Date.now()}`);
  const key = formKeyFor(wedding.id);
  type PlanPost = { service?: string; answers: Answers; project?: string; key?: string; bookingForm?: boolean };

  await page.goto(
    `/questionnaire/weddings?${new URLSearchParams({
      project: wedding.id,
      key,
      phone: "(703) 555-0177",
      partnerFullName: "E2E Partner",
      bookingStatus: "I'm already booked, let's plan",
    })}`,
  );
  await advanceToLastSection(page);
  await satisfyVisible(page);

  // Preview posts the form's link and that it's the booking's form, with no
  // package, and gets the plan back.
  const previewed = page.waitForResponse((r) => new URL(r.url()).pathname === PLAN_PDF_ROUTE);
  await page.getByRole("button", { name: "Preview my plan (PDF)" }).click();
  const preview = await previewed;
  const previewPost = preview.request().postDataJSON() as PlanPost;
  expect(previewPost).toMatchObject({ service: "weddings", project: wedding.id, key, bookingForm: true });
  expect(previewPost.answers).not.toHaveProperty("package");
  await expectPdf(preview, "Wedding-Day-Plan.pdf", { bytes: false });
  await expect(page.getByText("Your preview is ready.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open the PDF" })).toHaveAttribute("href", /^blob:/);
  await expect(page.getByText(/Missing required field|Please answer/)).toHaveCount(0);

  const submitted = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/questionnaire" && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Submit questionnaire" }).click();
  const res = await submitted;
  expect(res.status(), await res.text()).toBe(200);
  expect(await res.json()).toEqual({
    ok: true,
    attachedToProject: true,
    planEmailed: true,
    siblings: {
      "engagements-couples": {
        project: engagement.id,
        key: formKeyFor(engagement.id),
        ...siblingForm("weddings", "engagements-couples"),
      },
    },
    booking: true,
  });
  await expect(page.getByRole("heading", { name: "Thank you." })).toBeVisible();

  // Download the same way.
  const rendered = page.waitForResponse((r) => new URL(r.url()).pathname === PLAN_PDF_ROUTE);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download Wedding Day Plan (PDF)" }).click();
  const downloaded = await rendered;
  expect(downloaded.request().postDataJSON()).toMatchObject({ project: wedding.id, key, bookingForm: true });
  await expectPdf(downloaded, "Wedding-Day-Plan.pdf", { bytes: false });
  const saved = await download;
  expect((await readFile(await saved.path())).subarray(0, 4).toString()).toBe("%PDF");
  await expect(page.getByText(/Missing required field|Please answer/)).toHaveCount(0);

  // The route itself: the same answers render with the session's link, and
  // without it the package is missing.
  const answers = previewPost.answers;
  const post = (link: { project?: string; key?: string }) =>
    page.request.post(PLAN_PDF_ROUTE, { data: { service: "weddings", answers, ...link } });
  await expectPdf(await post({ project: wedding.id, key }), "Wedding-Day-Plan.pdf");
  const bare = await post({});
  expect(bare.status()).toBe(400);
  expect((await bare.json()).error).toBe(`Missing required field: ${fieldLabel("weddings", "package")}`);
});

// The page's side of the plan, its answers made up in the browser: the link a
// preview leaves, and what a failure says.
test("weddings: a ready preview leaves a link that any changed answer takes away, and a failed preview or download says why with none", async ({
  page,
}) => {
  test.slow();
  let answer: { status: number; contentType: string; body: string } = {
    status: 200,
    contentType: "application/pdf",
    body: "%PDF-1.4",
  };
  await page.route(`**${PLAN_PDF_ROUTE}`, (route) => route.fulfill(answer));
  await page.route("**/api/questionnaire", (route) => route.fulfill({ json: { ok: true, attachedToProject: false } }));
  await page.goto(
    `/questionnaire/weddings?${new URLSearchParams({
      fullName: "E2E Preview",
      email: "e2e-preview@example.com",
      phone: "(703) 555-0177",
      partnerFullName: "E2E Partner",
      bookingStatus: "I'm already booked, let's plan",
    })}`,
  );
  await advanceToLastSection(page);
  const preview = page.getByRole("button", { name: "Preview my plan (PDF)" });
  const link = page.getByRole("link", { name: "Open the PDF" });
  await expect(link).toHaveCount(0);
  await preview.click();
  await expect(page.getByRole("status").filter({ hasText: "Your preview is ready." })).toBeVisible();
  await expect(link).toHaveAttribute("href", /^blob:/);
  await expect(link).toHaveAttribute("target", "_blank");
  const box = page.getByRole("checkbox").first();
  await box.setChecked(!(await box.isChecked()));
  await expect(link).toHaveCount(0);
  await expect(page.getByText("Your preview is ready.")).toHaveCount(0);

  const busy = "Too many requests. Wait a moment and try again.";
  answer = { status: 429, contentType: "application/json", body: JSON.stringify({ error: busy }) };
  await preview.click();
  await expect(page.getByRole("alert").filter({ hasText: busy })).toBeVisible();
  await expect(link).toHaveCount(0);

  // The host's own page, which holds no words for a visitor.
  answer = { status: 504, contentType: "text/html", body: "<h1>FUNCTION_INVOCATION_TIMEOUT</h1>" };
  await page.getByRole("button", { name: "Submit questionnaire" }).click();
  await page.getByRole("button", { name: "Download Wedding Day Plan (PDF)" }).click();
  await expect(
    page.getByText(
      "Couldn't generate the PDF. Please try again, or reply to the confirmation email and I'll send it over.",
    ),
  ).toBeVisible();
});

test("wedding films: a refused confirmation means no emailed line, and the plan still renders", async ({
  page,
  fakes,
}) => {
  test.slow();
  const email = `e2e-films-plan-${Date.now()}@fail.test`;
  const { reply, answers } = await submitQuestionnaire(page, "wedding-films", {
    fullName: "E2E Films Plan",
    email,
    phone: "(703) 555-0177",
    partnerFullName: "E2E Partner",
    bookingStatus: "I'm already booked, let's plan",
    package: "Still deciding",
  });
  expect(reply.ok).toBe(true);
  expect(reply.planEmailed).toBeUndefined();

  // Both emails were tried with the films plan attached; the client's was
  // refused. A project's first confirmation keeps its own subject. The alert
  // replies to the reply address of the project the answers made (without
  // the store there is none, and it replies to the client).
  const owner = await ownerAlert(fakes);
  const confirmation = (await emailsTo(fakes, email)).at(-1);
  expect(confirmation?.body?.subject).toBe(
    `Thanks for your ${getQuestionnaire("wedding-films")!.title.toLowerCase()} | Julian Perez Photography`,
  );
  if (hasTestStore) {
    const projectId = String(owner?.body?.text).match(/\/admin\/projects\/([0-9a-f-]{36})/)?.[1];
    expect(projectId, "the alert links no project").toBeTruthy();
    const { reply_token: token } = await readProject(projectId!, "reply_token");
    expect(owner?.body?.reply_to).toBe(`reply+${token}@in.example.test`);
    expect(String(owner?.body?.text)).toMatch(REPLY_PLUS_FOOTER);
  } else {
    expect(owner?.body?.reply_to).toBe(email);
    expect(String(owner?.body?.text)).toContain("These answers aren't on a project, so replying goes straight to E2E.");
  }
  for (const sent of [owner, confirmation]) {
    expect(attachmentsOf(sent).map((a) => a.filename)).toEqual(["Wedding-Films-Plan.pdf"]);
  }
  expect(String(owner?.body?.text)).toContain("Wedding Films Plan PDF is attached to this email.");
  expect(String(confirmation?.body?.text)).toContain("A PDF copy of your Wedding Films Plan is attached to this email.");
  const puts = (await fakes.calls("blob")).filter((c) => c.method === "PUT");
  // Stored only when there is a project to link it on.
  expect(puts.map((c) => c.query.pathname)).toEqual(hasTestStore ? [planPdfKey("wedding-films")] : []);

  // The thank-you offers the download but doesn't claim a copy was emailed.
  await expect(page.getByText("Your Wedding Films Plan", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Download Wedding Films Plan (PDF)" })).toBeVisible();
  await expect(page.getByText("A PDF copy was also sent to your email.")).toHaveCount(0);

  const res = await page.request.post(PLAN_PDF_ROUTE, { data: { service: "wedding-films", answers } });
  await expectPdf(res, "Wedding-Films-Plan.pdf");
});
