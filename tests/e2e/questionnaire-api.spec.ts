import { test, expect, hasTestStore, type FakeCall } from "./support/fixtures";
import { BLOB_STORE_HOST, uniqueFile } from "./support/blob";
import { formKeyFor } from "./support/auth-secret";
import { bccOf, ccOf, toOf } from "./support/inbound";
import { newProject, patchProject, readProject, stampedAddress, testStore } from "./support/test-store";
import {
  fileAnswerProblem,
  getQuestionnaire,
  missingRequired,
  type Field,
  type Questionnaire,
} from "../../src/lib/questionnaires";
import { fileKey } from "../../src/lib/uploads";

// Coverage for /api/questionnaire. The honeypot, a missing or unknown service,
// missing required fields and a file answer that isn't one of the form's own
// uploads all return before the route captures a client record, so none of
// these writes to the store. With the test store, a valid submission attaches
// to its project: a booked project moves on to Planning, a prospect keeps its
// place, and the owner's email links each uploaded file through the file route.
// The project's link takes the partner's answers too (their own email with the
// project's id): those are read from the partner's side, so the client's own
// name and email are never filled from them, and the confirmation goes to the
// partner alone. Without the link, the partner's email still starts a project
// of their own, since the keyless match reads the client's address only.
// The check that submitted answers name only the form's own uploads
// (fileAnswerProblem) is checked without a server at the end.

test("questionnaire: honeypot (hp_company) triggers a silent success", async ({
  request,
}) => {
  const res = await request.post("/api/questionnaire", {
    headers: { "x-forwarded-for": "10.99.7.1" },
    data: { service: "weddings", hp_company: "bot-filled", answers: {} },
  });
  expect(res.status()).toBe(200);
  const json = await res.json();
  expect(json.ok).toBe(true);
});

test("questionnaire: a stray `company` key is NOT treated as the honeypot", async ({
  request,
}) => {
  // The honeypot key is hp_company (matching the form's hidden input + the
  // inquiry route). A value under `company` must be ignored — so it falls
  // through to normal required-field validation (here, 400) rather than a silent
  // honeypot success. Guards the form/route key-alignment from regressing.
  const res = await request.post("/api/questionnaire", {
    headers: { "x-forwarded-for": "10.99.7.5" },
    data: { service: "weddings", company: "bot-filled", answers: {} },
  });
  expect(res.status()).toBe(400);
});

test("questionnaire: missing service → 400", async ({ request }) => {
  const res = await request.post("/api/questionnaire", {
    headers: { "x-forwarded-for": "10.99.7.2" },
    data: { answers: {} },
  });
  expect(res.status()).toBe(400);
});

test("questionnaire: unknown service slug → 400", async ({ request }) => {
  // Inherited names too: they are no service, not a crash.
  // One request per address, so a rerun on a server still up stays under the
  // submission limit.
  for (const [i, service] of ["not-a-real-service", "constructor", "__proto__"].entries()) {
    const res = await request.post("/api/questionnaire", {
      headers: { "x-forwarded-for": `10.99.7.${30 + i}` },
      data: { service, answers: {} },
    });
    expect(res.status(), service).toBe(400);
    expect((await res.json()).error, service).toBe("Unknown questionnaire");
  }
});

test("questionnaire: missing required fields → 400 (not a 500)", async ({
  request,
}) => {
  // An empty answers object should fail required-field validation cleanly —
  // never reach (or crash in) the capture code that runs after a valid submit.
  const res = await request.post("/api/questionnaire", {
    headers: { "x-forwarded-for": "10.99.7.4" },
    data: { service: "weddings", answers: {} },
  });
  expect(res.status()).toBe(400);
  const text = await res.text();
  expect(text.toLowerCase()).toContain("missing required field");
});

// A complete portraiture questionnaire (the shortest one) for this project.
const portraiture = (email: string, project: string) => ({
  service: "portraiture",
  project,
  hp_company: "",
  answers: {
    fullName: "E2E Questionnaire",
    email,
    phone: "(703) 555-0177",
    bookingStatus: "I'm strongly considering and want an accurate quote",
    package: "Still deciding",
    eventDate: "2027-05-02",
    vibe: "Soft / outdoor / golden hour",
    wardrobeHelp: "No",
    locationPreference: "Outdoor only",
  },
});

test("questionnaire: a prospect keeps their status; a booked project moves on to Planning", async ({
  request,
  adminRequest,
  adminPage,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const make = (tag: string) => newProject(adminRequest, `Questionnaire ${tag}`, { serviceType: "portraiture" });
  const prospect = await make("prospect");
  await patchProject(prospect.id, { status: "proposal-sent" });
  const booked = await make("booked");
  await patchProject(booked.id, { status: "contract-signed" });

  for (const p of [prospect, booked]) {
    const res = await request.post("/api/questionnaire", { data: portraiture(p.email, p.id) });
    expect(res.status()).toBe(200);
    const json = await res.json();
    // The answers went to the project the link named.
    expect(json.attachedToProject).toBe(true);
    // Portraiture has no plan PDF, so the thank-you claims no emailed copy.
    expect(json.planEmailed).toBeUndefined();
  }
  // Another email lands them elsewhere, and the reply says only that.
  // From its own address, so a rerun on a server still up stays under the
  // submission limit.
  const other = await request.post("/api/questionnaire", {
    data: portraiture(`e2e-q-other-${Date.now()}@example.com`, prospect.id),
    headers: { "x-forwarded-for": `10.251.${Math.floor(Math.random() * 250)}.1` },
  });
  expect(other.status()).toBe(200);
  const otherJson = await other.json();
  expect(otherJson.attachedToProject).toBe(false);
  expect(JSON.stringify(otherJson)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);

  await adminPage.goto(`/admin/projects/${prospect.id}`);
  await expect(adminPage.locator("#project-status")).toHaveValue("proposal-sent");
  await adminPage.goto(`/admin/projects/${booked.id}`);
  await expect(adminPage.locator("#project-status")).toHaveValue("planning");
});

// The answers are saved before the owner's alert goes, so the alert links to
// the project, and they stay saved if the alert can't go out.
test("questionnaire: the alert links to the project the answers were saved on, and a failed alert loses nothing", async ({
  request,
  adminRequest,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const email = `e2e-q-alert-${Date.now()}@example.com`;
  const res = await adminRequest.post("/api/admin/create-project", {
    data: { email, clientName: "E2E Questionnaire", serviceType: "portraiture", force: true },
  });
  const id = (await res.json()).id as string;

  expect((await request.post("/api/questionnaire", { data: portraiture(email, id) })).status()).toBe(200);
  const alert = (await fakes.calls("resend")).find(
    (c) => c.path === "/emails" && [c.body?.to].flat().includes("owner@example.com"),
  );
  expect(String(alert?.body?.text)).toContain(`Open the project: `);
  expect(String(alert?.body?.text)).toContain(`/admin/projects/${id}`);
  expect(String(alert?.body?.html)).toContain(`/admin/projects/${id}`);
  expect(String(alert?.body?.text)).not.toContain("named another project");
  // The client's text is in Julian's voice.
  const sms = (await fakes.calls("twilio")).find((c) => c.body?.To === "+17035550177");
  expect(sms?.body?.Body).toBe(
    "Thanks, E2E. Your portrait session questionnaire is in my inbox. I'll read it and reply within 48 hours. Julian",
  );

  // Every try of the alert fails: the visitor hears so, and the answers are kept.
  await patchProject(id, { questionnaire_snapshot: null });
  await fakes.script({ emailFailures: 3 });
  const failed = await request.post("/api/questionnaire", { data: portraiture(email, id) });
  expect(failed.status()).toBe(500);
  expect((await readProject(id, "questionnaire_snapshot")).questionnaire_snapshot).toBeTruthy();
});

// From its own address, so a rerun on a server still up stays under the
// submission limit.
const freshAddress = () => `10.251.${Math.floor(Math.random() * 250)}.${2 + Math.floor(Math.random() * 250)}`;

test("questionnaire: a file answer that isn't one of the form's own uploads → 400", async ({ request }) => {
  const answers = {
    ...portraiture("e2e-q-files@example.com", "").answers,
    inspirationFiles: JSON.stringify([
      { url: `https://${BLOB_STORE_HOST}/questionnaires/weddings/1700000000000-mood.png`, name: "mood.png", size: 1 },
    ]),
  };
  const res = await request.post("/api/questionnaire", {
    headers: { "x-forwarded-for": freshAddress() },
    data: { service: "portraiture", hp_company: "", answers },
  });
  expect(res.status()).toBe(400);
  const label = getQuestionnaire("portraiture")!
    .sections.flatMap((s) => s.fields)
    .find((f) => f.id === "inspirationFiles")!.label;
  expect((await res.json()).error).toBe(`A file in ${label} isn't one of this form's uploads.`);
});

test("questionnaire: the owner's email links each uploaded file through the file route", async ({
  request,
  adminRequest,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const p = await newProject(adminRequest, "Questionnaire files", { serviceType: "portraiture" });
  const url = uniqueFile("questionnaires/portraiture/", "mood board.png").replace(" ", "%20");
  await fakes.seedBlob({ url, body: Buffer.from("e2e mood board").toString("base64"), contentType: "image/png" });
  const submission = portraiture(p.email, p.id);
  const res = await request.post("/api/questionnaire", {
    headers: { "x-forwarded-for": freshAddress() },
    data: {
      ...submission,
      answers: { ...submission.answers, inspirationFiles: JSON.stringify([{ url, name: "mood board.png", size: 14 }]) },
    },
  });
  expect(res.status()).toBe(200);
  expect((await res.json()).attachedToProject).toBe(true);

  const alert = (await fakes.calls("resend")).find(
    (c) => c.path === "/emails" && [c.body?.to].flat().includes("owner@example.com"),
  );
  const link = `/files/${p.id}/${fileKey(url)}`;
  const text = String(alert?.body?.text);
  const html = String(alert?.body?.html);
  expect(text).toMatch(new RegExp(`• mood board\\.png: https?://[^\\s/]+${link}\\n`));
  expect(html).toContain(link);
  for (const part of [text, html]) {
    expect(part).not.toContain("blob.vercel-storage.com");
    expect(part).not.toContain("questionnaires/");
  }
  // The answers were saved to the project, so the note about storage isn't there.
  expect(text).not.toContain("in storage under");
  // Signed in to the studio, the link opens the file.
  const opened = await adminRequest.get(link, { maxRedirects: 0 });
  expect(opened.status()).toBe(200);
  expect((await opened.body()).toString()).toBe("e2e mood board");
});

// The engagements-couples questionnaire, the shortest one that asks for the
// partner's name, with every required question answered the way the form
// would, one at a time, so a question an earlier answer reveals is answered
// too. `who` is the details section as submitted.
const engagements = getQuestionnaire("engagements-couples")!;
const answerFor = (f: Field): string | string[] => {
  if (f.type === "checkbox") return [f.options?.[0] ?? "E2E"];
  if (f.type === "date") return "2027-05-02";
  if (f.type === "time") return "12:00";
  if (f.type === "number") return "1";
  if (f.type === "package") return "Still deciding";
  return f.options?.[0] ?? "E2E test";
};
function engagement(
  project: string | undefined,
  who: { fullName: string; email: string; partnerFullName: string },
) {
  const answers: Record<string, string | string[]> = { ...who, phone: "(703) 555-0177", eventDate: "2027-05-02" };
  for (let i = 0; i < 100; i++) {
    const missing = missingRequired(engagements, answers);
    if (!missing) break;
    answers[missing.field.id] = answerFor(missing.field);
  }
  expect(missingRequired(engagements, answers)).toBeNull();
  return { service: "engagements-couples", hp_company: "", ...(project ? { project } : {}), answers };
}

// The emails the fake Resend took with `address` in To.
const sendsTo = (calls: FakeCall[], address: string) =>
  calls.filter((c) => c.method === "POST" && c.path === "/emails" && toOf(c).includes(address));

// The projects whose client's address is this one.
async function projectsOf(email: string) {
  const { data, error } = await testStore()!
    .from("client_records")
    .select("id, source, questionnaire_snapshot")
    .eq("email", email);
  if (error) throw new Error(`Reading the test projects failed: ${error.message}`);
  return (data ?? []) as { id: string; source: string; questionnaire_snapshot: string | null }[];
}

test.describe("the partner's answers", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  test("questionnaire: the partner's answers on the project's link attach there; the client's name and email and the partner's saved name stay, and the confirmation goes to the partner alone", async ({
    request,
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("questionnaire partner");
    const p = await newProject(adminRequest, "Questionnaire couple", {
      serviceType: "engagements-couples",
      partner: { email: partner, name: "Sam Lane" },
    });
    // Their own name in the form's full name, and the client's in the
    // partner's name.
    const res = await request.post("/api/questionnaire", {
      headers: { "x-forwarded-for": freshAddress() },
      data: engagement(p.id, { fullName: "Samuel Lane", email: partner, partnerFullName: p.name }),
    });
    expect(res.status()).toBe(200);
    expect((await res.json()).attachedToProject).toBe(true);

    const row = await readProject(p.id, "email, client_name, partner_email, partner_name, questionnaire_snapshot");
    expect(row).toMatchObject({ email: p.email, client_name: p.name, partner_email: partner, partner_name: "Sam Lane" });
    expect(String(row.questionnaire_snapshot)).toContain("Samuel Lane");
    // Attached, so the partner has no project of their own.
    expect(await projectsOf(partner)).toEqual([]);

    // The confirmation goes to whoever submitted, alone; nothing goes to the
    // client.
    const calls = await fakes.calls("resend");
    const confirmations = sendsTo(calls, partner);
    expect(confirmations).toHaveLength(1);
    expect(toOf(confirmations[0])).toEqual([partner]);
    expect(ccOf(confirmations[0])).toEqual([]);
    expect(bccOf(confirmations[0])).toEqual([]);
    expect(String(confirmations[0].body?.subject)).toContain("Thanks for your");
    expect(sendsTo(calls, p.email)).toEqual([]);
  });

  test("questionnaire: with no partner's name saved, the partner's own name fills it in, and a client's name left empty stays empty", async ({
    request,
    adminRequest,
  }) => {
    // The client's name saved: it stays, and the partner's name is the
    // partner's own full name.
    const unnamed = stampedAddress("questionnaire unnamed partner");
    const p = await newProject(adminRequest, "Questionnaire unnamed", {
      serviceType: "engagements-couples",
      partner: { email: unnamed },
    });
    const first = await request.post("/api/questionnaire", {
      headers: { "x-forwarded-for": freshAddress() },
      data: engagement(p.id, { fullName: "Sam Lane", email: unnamed, partnerFullName: p.name }),
    });
    expect(first.status()).toBe(200);
    expect((await first.json()).attachedToProject).toBe(true);
    expect(await readProject(p.id, "email, client_name, partner_name")).toEqual({
      email: p.email,
      client_name: p.name,
      partner_name: "Sam Lane",
    });

    // No client's name on the project: the partner's submit never fills it.
    const partner = stampedAddress("questionnaire nameless client");
    const q = await newProject(adminRequest, "Questionnaire nameless", {
      serviceType: "engagements-couples",
      partner: { email: partner },
    });
    await patchProject(q.id, { client_name: null });
    const second = await request.post("/api/questionnaire", {
      headers: { "x-forwarded-for": freshAddress() },
      data: engagement(q.id, { fullName: "Sam Lane", email: partner, partnerFullName: "Avery Client" }),
    });
    expect(second.status()).toBe(200);
    expect((await second.json()).attachedToProject).toBe(true);
    expect(await readProject(q.id, "email, client_name, partner_name")).toEqual({
      email: q.email,
      client_name: null,
      partner_name: "Sam Lane",
    });
  });

  test("questionnaire: the partner who keeps the keyed link's name and changes only the email attaches, and their partner's name saves as the client's would", async ({
    request,
    adminRequest,
    page,
  }) => {
    const partner = stampedAddress("questionnaire keyed partner");
    const p = await newProject(adminRequest, "Questionnaire keyed", {
      serviceType: "engagements-couples",
      partner: { email: partner, name: "Sam Lane" },
    });
    // The link opens with the client's details.
    await page.goto(`/questionnaire/engagements-couples?project=${p.id}&key=${formKeyFor(p.id)}`);
    await expect(page.getByLabel("Your full name")).toHaveValue(p.name);
    await expect(page.getByLabel("Email address")).toHaveValue(p.email);

    // Only the email changed: it attaches, and nothing about the client moves.
    const kept = await request.post("/api/questionnaire", {
      headers: { "x-forwarded-for": freshAddress() },
      data: engagement(p.id, { fullName: p.name, email: partner, partnerFullName: "Sam Lane" }),
    });
    expect(kept.status()).toBe(200);
    expect((await kept.json()).attachedToProject).toBe(true);
    expect(await readProject(p.id, "email, client_name, partner_name")).toEqual({
      email: p.email,
      client_name: p.name,
      partner_name: "Sam Lane",
    });

    // The form still reads as the client's (the name compared trimmed and in
    // any case), so the partner's name field is synced, as for the client.
    const synced = await request.post("/api/questionnaire", {
      headers: { "x-forwarded-for": freshAddress() },
      data: engagement(p.id, {
        fullName: `  ${p.name.toUpperCase()} `,
        email: partner,
        partnerFullName: "Samantha Lane",
      }),
    });
    expect(synced.status()).toBe(200);
    expect((await synced.json()).attachedToProject).toBe(true);
    expect(await readProject(p.id, "email, client_name, partner_name")).toEqual({
      email: p.email,
      client_name: p.name,
      partner_name: "Samantha Lane",
    });
    expect(await projectsOf(partner)).toEqual([]);
  });

  test("questionnaire: without the project's link, the partner's email still starts a project of their own", async ({
    request,
    adminRequest,
  }) => {
    const partner = stampedAddress("questionnaire keyless partner");
    const p = await newProject(adminRequest, "Questionnaire keyless", {
      serviceType: "engagements-couples",
      partner: { email: partner, name: "Sam Lane" },
    });
    const res = await request.post("/api/questionnaire", {
      headers: { "x-forwarded-for": freshAddress() },
      data: engagement(undefined, { fullName: "Sam Lane", email: partner, partnerFullName: p.name }),
    });
    expect(res.status()).toBe(200);
    expect((await res.json()).attachedToProject).toBe(false);

    const own = await projectsOf(partner);
    expect(own).toHaveLength(1);
    expect(own[0].id).not.toBe(p.id);
    expect(own[0].source).toBe("questionnaire");
    expect(String(own[0].questionnaire_snapshot)).toContain("Sam Lane");
    // The couple's project gained nothing.
    expect((await readProject(p.id, "questionnaire_snapshot")).questionnaire_snapshot).toBeNull();
  });
});

test.describe("the file answers check", () => {
  const host = BLOB_STORE_HOST;
  const maternity = getQuestionnaire("maternity")!;
  const labelOf = (q: Questionnaire, id: string) =>
    q.sections.flatMap((s) => s.fields).find((f) => f.id === id)!.label;
  const label = labelOf(maternity, "inspirationFiles");
  const own = (name = "1700000000000-mood.png") => `https://${host}/questionnaires/maternity/${name}`;
  const entry = (over: Record<string, unknown> = {}) => ({ url: own(), name: "mood.png", size: 1024, ...over });
  const list = (...entries: unknown[]) => JSON.stringify(entries);
  const notOurs = (l: string) => `A file in ${l} isn't one of this form's uploads.`;
  const notAList = (l: string) => `${l} isn't a list of uploaded files.`;
  const check = (answers: Record<string, unknown>, storeHost: string | null = host) =>
    fileAnswerProblem(maternity, answers, storeHost);

  test("the form's own uploads pass, and so does no file at all", () => {
    expect(check({ inspirationFiles: list(entry()) })).toBeNull();
    expect(check({ inspirationFiles: list(entry(), entry({ url: own("1700000000001-b.pdf"), name: "b.pdf", size: 0 })) })).toBeNull();
    expect(check({ inspirationFiles: list(entry({ name: "a".repeat(200) })) })).toBeNull();
    for (const v of [undefined, "", "[]"]) expect(check({ inspirationFiles: v }), String(v)).toBeNull();
    expect(check({})).toBeNull();
  });

  test("a file field's value must be a JSON list", () => {
    for (const v of [
      "not json",
      JSON.stringify(entry()),
      JSON.stringify("[]"),
      "null",
      "3",
      ["[]"],
      [own()],
      { url: own() },
      3,
      null,
    ]) {
      expect(check({ inspirationFiles: v }), JSON.stringify(v)).toBe(notAList(label));
    }
  });

  test("every file must be an upload to this form's folder in the site's own store", () => {
    for (const url of [
      `https://${host}/questionnaires/weddings/1700000000000-mood.png`,
      `${own()}?download=1`,
      `${own()}?`,
      `${own()}#top`,
      own().replace(`https://${host}/`, "https://store.public.blob.vercel-storage.com/"),
      own().replace(`https://${host}/`, "https://other.private.blob.vercel-storage.com/"),
      own().replace("https://", "http://"),
      `https://${host}/portal/mood.png`,
      `https://${host}/client-plans/wedding-day-plan.pdf`,
      `https://${host}/questionnaires/maternity/`,
      // Spellings that would step out of the folder if storage resolved them.
      `https://${host}/questionnaires/maternity/..%2F..%2Fportal%2Fx.pdf`,
      `https://${host}/questionnaires/maternity//1700000000000-mood.png`,
      "https://example.com/questionnaires/maternity/1-mood.png",
      "not an address",
    ]) {
      expect(check({ inspirationFiles: list(entry({ url })) }), url).toBe(notOurs(label));
    }
    // One stranger among good ones is enough.
    expect(check({ inspirationFiles: list(entry(), entry({ url: `https://${host}/portal/x.pdf` })) })).toBe(notOurs(label));
  });

  test("every file needs a name of 1 to 200 characters, a size and an address", () => {
    for (const bad of [
      { url: own(), size: 1 },
      { name: "mood.png", size: 1 },
      { url: own(), name: "mood.png" },
      entry({ name: "" }),
      entry({ name: "a".repeat(201) }),
      entry({ name: 3 }),
      entry({ size: "1024" }),
      entry({ size: -1 }),
      entry({ size: null }),
      entry({ url: 3 }),
      "mood.png",
      null,
      [entry()],
    ]) {
      expect(check({ inspirationFiles: list(bad) }), JSON.stringify(bad)).toBe(notOurs(label));
    }
    // JSON can carry a size too big to be a number.
    expect(check({ inspirationFiles: `[{"url":"${own()}","name":"mood.png","size":1e999}]` })).toBe(notOurs(label));
  });

  test("with no store, no upload could have happened, so any file is refused", () => {
    expect(check({ inspirationFiles: list(entry()) }, null)).toBe(notOurs(label));
    expect(check({ inspirationFiles: "[]" }, null)).toBeNull();
    expect(check({}, null)).toBeNull();
  });

  test("files in other answers are checked too: extras and other fields", () => {
    const weddings = `https://${host}/questionnaires/weddings/1700000000000-mood.png`;
    // A key the form doesn't declare is named by its key.
    expect(check({ notes: list(entry({ url: weddings })) })).toBe(notOurs("notes"));
    expect(check({ notes: list(entry()) })).toBeNull();
    // A declared field of another type is named by its label.
    expect(check({ inspiration: list(entry({ url: weddings })) })).toBe(notOurs(labelOf(maternity, "inspiration")));
    // Text that isn't a list of files is not a file answer.
    expect(check({ notes: "see https://example.com/x.png", inspiration: "[]" })).toBeNull();
  });

  test("a hidden file field is checked as well", () => {
    const family = getQuestionnaire("family-portraits")!;
    const hidden = {
      package: "Signature",
      inspirationFiles: list(entry({ url: `https://${host}/questionnaires/weddings/1700000000000-mood.png` })),
    };
    expect(fileAnswerProblem(family, hidden, host)).toBe(notOurs(labelOf(family, "inspirationFiles")));
    const ownUpload = { ...hidden, inspirationFiles: list(entry({ url: `https://${host}/questionnaires/family-portraits/1-a.png` })) };
    expect(fileAnswerProblem(family, ownUpload, host)).toBeNull();
  });
});
