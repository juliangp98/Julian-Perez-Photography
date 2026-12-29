import type { APIRequestContext } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { newProject as createProject, patchProject, readProject } from "./support/test-store";
import { editor, richText, writeRich } from "./support/rich-text";
import { uniqueFile } from "./support/blob";
import { answerProblem, lineText, proseText } from "../../src/lib/ai/answer-shapes";
import { z } from "zod";

// The AI tools on a project, behind one route (/api/admin/ai) chosen by
// `kind`: the inquiry assessment and the shoot brief are saved on the project,
// so its page shows them without asking the AI again; the plan summary is a
// draft for the edit form and isn't saved. The fake provider is scripted with
// the model's answers. A prompt names uploaded files, never their addresses,
// and an address the plan summary's draft makes up comes back as "[link]".
// An answer with nothing in it, or a request that fails, says so beside the
// button that was pressed, and what was there stays.
//
// Without the test store, the guards still run: the auth check, the schema and
// an id no project has (accepted, nothing generated).

test("ai: rejects an unauthenticated request", async ({ request }) => {
  const res = await request.post("/api/admin/ai", { data: { projectId: "p1", kind: "triage" } });
  expect(res.status()).toBe(401);
});

test("ai: rejects a kind it doesn't know", async ({ adminRequest: request }) => {
  const res = await request.post("/api/admin/ai", { data: { projectId: "p1", kind: "reply" } });
  expect(res.status()).toBe(400);
});

test("ai: an unknown project is accepted and nothing is generated", async ({ adminRequest: request }) => {
  for (const kind of ["triage", "shoot-brief", "plan-summary"]) {
    const res = await request.post("/api/admin/ai", { data: { projectId: "p1", kind } });
    expect(res.status(), kind).toBe(200);
    expect(await res.json(), kind).toEqual({ ok: true, generated: false });
  }
});

// A model's answer is read leniently: a part asked for as text that comes
// back as a list or null still reads, an over-long one is cut to its limit,
// and an answer that can't be used says why by field name only.
test("ai: answers are read leniently, and a bad one is described without its text", () => {
  const prose = proseText(20);
  expect(prose.parse("  A garden wedding. ")).toBe("A garden wedding.");
  expect(prose.parse(["One.", " Two. ", "", 3])).toBe("One. Two.");
  expect(prose.parse(null)).toBe("");
  expect(prose.parse(undefined)).toBe("");
  expect(prose.parse("x".repeat(30))).toBe("x".repeat(20));

  const lines = lineText(200);
  expect(lines.parse("- Send the proposal\n- Book the walk")).toBe("- Send the proposal\n- Book the walk");
  expect(lines.parse(["Send the proposal", "- Book the walk"])).toBe("- Send the proposal\n- Book the walk");
  expect(lines.parse(null)).toBe("");

  // A part left out reads as empty; a required one left out fails.
  expect(z.object({ part: lineText(50) }).parse({})).toEqual({ part: "" });
  expect(z.object({ part: proseText(50).refine(Boolean) }).safeParse({}).success).toBe(false);

  const schema = z.object({ summary: proseText(100).refine(Boolean), keyDetails: z.array(z.string()) });
  const bad = { summary: "", keyDetails: "not a list", private: "Their budget is $4,000" };
  const result = schema.safeParse(bad);
  expect(result.success).toBe(false);
  const problem = answerProblem(bad, result.error);
  expect(problem).toEqual({ reason: "shape", fields: ["summary", "keyDetails"] });
  expect(JSON.stringify(problem)).not.toContain("$4,000");
  // No JSON object at all: most often a reply cut off at its length limit.
  expect(answerProblem(null)).toEqual({ reason: "unreadable", fields: [] });
});

const assessment = JSON.stringify({
  summary: "A spring garden wedding for about 90 guests.",
  fit: "good",
  fitReason: "Weddings are the core service.",
  urgency: "medium",
  urgencyReason: "The date is a year out.",
  keyDetails: ["About 90 guests"],
});
const brief = JSON.stringify({
  headline: "E2E AI wedding, May 2 2027, 90 guests",
  sections: [{ heading: "Timeline", bullets: ["Getting ready at 1 PM"] }],
});

const newProject = async (request: APIRequestContext, tag: string) =>
  (await createProject(request, `AI ${tag}`, { eventDate: "2027-05-02" })).id;

test("ai: the assessment and the shoot brief are saved and shown without asking again", async ({
  adminRequest: request,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const id = await newProject(request, "saved");
  await patchProject(id, {
    inquiry_message: "We're planning a spring garden wedding for about 90 guests.",
    questionnaire_snapshot: JSON.stringify({ gettingReady: "Yes", gettingReadyAddress: "12 Garden Lane" }),
  });

  await fakes.script({ replies: [assessment, brief] });
  const triage = await (await request.post("/api/admin/ai", { data: { projectId: id, kind: "triage" } })).json();
  expect(triage).toMatchObject({ generated: true, saved: { result: { fit: "good" } } });
  const shoot = await (await request.post("/api/admin/ai", { data: { projectId: id, kind: "shoot-brief" } })).json();
  expect(shoot).toMatchObject({ generated: true, saved: { result: { headline: JSON.parse(brief).headline } } });

  const before = (await fakes.calls("ai")).length;
  await page.goto(`/admin/projects/${id}`);
  await expect(page.getByText("A spring garden wedding for about 90 guests.", { exact: true })).toBeVisible();
  await expect(page.getByText(/^Assessed /)).toBeVisible();
  await expect(page.getByText("Getting ready at 1 PM")).toBeVisible();
  await expect(page.getByRole("button", { name: "Write it again" })).toBeVisible();
  // Opening the page asked the AI nothing.
  expect((await fakes.calls("ai")).length).toBe(before);

  // Running it again replaces the saved one, and the page says so.
  await fakes.script({
    replies: [JSON.stringify({ ...JSON.parse(assessment), summary: "Second look: a garden wedding." })],
  });
  await page.getByRole("button", { name: "Assess again" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Assessed." })).toBeVisible();
  await expect(page.getByText("Second look: a garden wedding.")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Second look: a garden wedding.")).toBeVisible();
});

test("ai: the shoot brief is told the uploaded files by name, never their addresses", async ({
  adminRequest: request,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const id = await newProject(request, "files");
  const upload = (name: string) => ({ url: uniqueFile("questionnaires/weddings/", name), name, size: 1 });
  await patchProject(id, {
    questionnaire_snapshot: JSON.stringify({
      gettingReady: "Yes",
      inspirationFiles: JSON.stringify([upload("mood.png"), upload("dress.jpg")]),
      // A key the weddings questionnaire doesn't declare, as an answer kept
      // from another questionnaire would be.
      engagementFiles: JSON.stringify([upload("venue.png")]),
    }),
  });
  await fakes.script({ replies: [brief] });
  const res = await request.post("/api/admin/ai", { data: { projectId: id, kind: "shoot-brief" } });
  expect(await res.json()).toMatchObject({ generated: true });

  const prompt = JSON.stringify((await fakes.calls("ai")).at(-1)?.body);
  expect(prompt).toContain("- Upload inspiration photos (optional): 2 files: mood.png, dress.jpg");
  // The brief goes on the shoot plan, which has no answer the form doesn't list.
  for (const hidden of ["engagementFiles", "venue.png", "blob.vercel-storage.com", "questionnaires/", '\\"url\\"']) {
    expect(prompt, hidden).not.toContain(hidden);
  }
});

test("ai: the plan summary is a draft for the form, built without private details", async ({
  adminRequest: request,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const id = await newProject(request, "plan");
  await patchProject(id, {
    budget: "$4,500",
    referral: "venue",
    // A second photographer reads the plan, and never the add-ons.
    add_ons: [{ id: "a", name: "ADD-ON-SENTINEL", price: "$275" }],
    // A private note in the activity log.
    status_history: [{ kind: "note", status: "new-inquiry", note: "Prefers texts", changedAt: new Date().toISOString() }],
    // The questionnaire opens with the client's contact details, and asks
    // how they found Julian.
    questionnaire_snapshot: JSON.stringify({
      fullName: "E2E AI",
      email: "e2e-ai-contact@example.com",
      phone: "(703) 555-0164",
      gettingReady: "Yes",
      referral: "REFERRAL-SENTINEL",
    }),
    // What the client said on the call, and Julian's own parts of the summary.
    calls: {
      discovery: {
        notes: "NOTES-SENTINEL",
        summary: {
          background: "Met at a friend's garden wedding.",
          event: "A spring day at the arboretum.",
          priorities: "Candid family moments.",
          logistics: "LOGISTICS-SENTINEL",
          actions: "ACTIONS-SENTINEL",
        },
      },
    },
  });
  await fakes.script({ replies: ['"A relaxed spring day, planned around golden hour."'] });

  const res = await request.post("/api/admin/ai", { data: { projectId: id, kind: "plan-summary" } });
  expect(await res.json()).toEqual({
    ok: true,
    generated: true,
    summary: "A relaxed spring day, planned around golden hour.",
  });
  const prompt = JSON.stringify((await fakes.calls("ai")).at(-1)?.body);
  expect(prompt).toContain("Event date: May 2, 2027");
  // The answers are there, without the contact details.
  expect(prompt).toContain("Would you like getting-ready coverage?: Yes");
  // What the client said on the call.
  for (const said of ["Met at a friend's garden wedding.", "A spring day at the arboretum.", "Candid family moments."]) {
    expect(prompt, said).toContain(said);
  }
  // No budget, referral, internal note, contact detail, or Julian's own call
  // notes and to-dos.
  for (const hidden of [
    "$4,500",
    "Budget",
    "found Julian",
    "Prefers texts",
    "example.com",
    "555-0164",
    "REFERRAL-SENTINEL",
    "LOGISTICS-SENTINEL",
    "ACTIONS-SENTINEL",
    "NOTES-SENTINEL",
    "ADD-ON-SENTINEL",
    "$275",
  ]) {
    expect(prompt, hidden).not.toContain(hidden);
  }
  // The writing rules, and room to reason on a model that reasons apart.
  const asked = (await fakes.calls("ai")).at(-1)?.body;
  const system = String(((asked?.messages ?? []) as { content: string }[])[0]?.content);
  expect(system).toContain("No em dashes");
  expect(system).toContain("Never use these words or phrases");
  expect(asked?.max_tokens).toBe(/gpt-oss/.test(String(asked?.model)) ? 2100 : 600);
});

// A prompt that carries the client's answers says which date and package are
// right when they give others than the project does.
test("ai: a prompt with answers that give another date or package says the project's are right", async ({
  adminRequest: request,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const id = await newProject(request, "apart");
  const answered = (more: Record<string, string>) =>
    patchProject(id, {
      package: "Signature",
      questionnaire_snapshot: JSON.stringify({ gettingReady: "Yes", eventDate: "2027-05-02", package: "Signature", ...more }),
    });
  const promptFor = async (kind: string, reply: string) => {
    await fakes.script({ replies: [reply] });
    const res = await request.post("/api/admin/ai", { data: { projectId: id, kind } });
    expect(await res.json(), kind).toMatchObject({ generated: true });
    return JSON.stringify((await fakes.calls("ai")).at(-1)?.body);
  };
  const kinds: [string, string][] = [
    ["plan-summary", "A relaxed spring day."],
    ["shoot-brief", brief],
  ];
  await answered({ eventDate: "2027-05-04", package: "Essentials" });
  for (const [kind, reply] of kinds) {
    const prompt = await promptFor(kind, reply);
    expect(prompt, kind).toContain("Event date: May 2, 2027");
    expect(prompt, kind).toContain("The right date is May 2, 2027, not the May 4, 2027 in their questionnaire answers.");
    expect(prompt, kind).toContain("The right package is Signature, not the Essentials in their questionnaire answers.");
  }
  await answered({});
  for (const [kind, reply] of kinds) expect(await promptFor(kind, reply), kind).not.toContain("in their questionnaire answers");
});

// The plan summary's draft is given no web address, so one in its answer was
// made up: it comes back as "[link]" for Julian to fill in.
test("ai: an address the model invents in the plan summary draft reads [link], in the same response shape", async ({
  adminRequest: request,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const id = await newProject(request, "plan link");
  await fakes.script({
    replies: ['"A relaxed spring day. The venue map is at https://made-up.example/map, and parking is behind the barn."'],
  });
  const res = await request.post("/api/admin/ai", { data: { projectId: id, kind: "plan-summary" } });
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({
    ok: true,
    generated: true,
    summary: "A relaxed spring day. The venue map is at [link], and parking is behind the barn.",
  });
});

// Answers that came without the project's link onto a project with answers
// are held for the owner's review, in their own columns. Until accepted
// they're not the project's answers, so no AI tool is told them.
test("ai: answers held for review never reach a prompt", async ({ adminRequest: request, fakes }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const id = await newProject(request, "held");
  const heldPhoto = uniqueFile("questionnaires/weddings/", "held-sentinel.png");
  const heldPdf = uniqueFile("client-plans/", "wedding-day-plan.pdf");
  await patchProject(id, {
    inquiry_message: "We're planning a spring garden wedding for about 90 guests.",
    questionnaire_snapshot: JSON.stringify({ gettingReady: "Yes" }),
    questionnaire_pending: JSON.stringify({
      fullName: "HELD-NAME-SENTINEL",
      gettingReady: "HELD-ANSWER-SENTINEL",
      inspirationFiles: JSON.stringify([{ url: heldPhoto, name: "held-sentinel.png", size: 1 }]),
    }),
    questionnaire_pending_service: "weddings",
    questionnaire_pending_at: new Date().toISOString(),
    questionnaire_pending_pdf: heldPdf,
  });
  const kinds = ["triage", "shoot-brief", "plan-summary"];
  await fakes.script({ replies: [assessment, brief, '"A relaxed spring day, planned around golden hour."'] });
  for (const kind of kinds) {
    const res = await request.post("/api/admin/ai", { data: { projectId: id, kind } });
    expect(await res.json(), kind).toMatchObject({ generated: true });
  }
  const prompts = (await fakes.calls("ai")).slice(-kinds.length).map((c) => JSON.stringify(c.body));
  // The project's own answers are there.
  expect(prompts[1]).toContain("Would you like getting-ready coverage?: Yes");
  expect(prompts[2]).toContain("Would you like getting-ready coverage?: Yes");
  for (const [i, prompt] of prompts.entries()) {
    for (const hidden of ["HELD-NAME-SENTINEL", "HELD-ANSWER-SENTINEL", "held-sentinel.png", new URL(heldPdf).pathname]) {
      expect(prompt, `${kinds[i]}: ${hidden}`).not.toContain(hidden);
    }
  }
});

test("ai: an inquiry assessed again names the bundle on the project, and none when its package isn't one", async ({
  adminRequest: request,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const { id } = await createProject(request, "AI bundle", { serviceType: "maternity" });
  const promptWith = async (pkg: string) => {
    await patchProject(id, { inquiry_message: "We'd love photos before and after the baby.", package: pkg });
    await fakes.script({ replies: [assessment] });
    const res = await request.post("/api/admin/ai", { data: { projectId: id, kind: "triage" } });
    expect((await res.json()).generated).toBe(true);
    return JSON.stringify((await fakes.calls("ai")).at(-1)?.body);
  };
  const named = await promptWith("Maternity + Newborn");
  expect(named).toContain("Bundle on the project: Maternity + Newborn (Signature maternity session, Newborn In-Home session)");
  expect(named).not.toContain("Bundle asked about");
  expect(await promptWith("Signature")).not.toContain("Bundle on the project");
});

test("ai: an answer the model garbled says so, and saves nothing", async ({
  adminRequest: request,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const id = await newProject(request, "garbled");
  await patchProject(id, { inquiry_message: "Are you free next June?" });
  // The fake's default reply isn't assessment JSON.
  const res = await request.post("/api/admin/ai", { data: { projectId: id, kind: "triage" } });
  expect(res.status()).toBe(502);
  expect((await res.json()).error).toBe("Couldn't read the AI's answer. Try again.");

  await page.goto(`/admin/projects/${id}`);
  await expect(page.getByRole("button", { name: "Assess this inquiry" })).toBeVisible();
  await expect(page.getByText(/^Assessed /)).toHaveCount(0);
});

// Beside the brief, once something it was written from has changed.
const OLD_BRIEF = "Your brief is out of date, so it isn’t on the PDF.";

test("ai: a saved brief says when the client's answers have changed since", async ({
  adminRequest: request,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const id = await newProject(request, "stale");
  await patchProject(id, { questionnaire_snapshot: JSON.stringify({ gettingReady: "Yes" }) });
  await fakes.script({ replies: [brief] });
  await request.post("/api/admin/ai", { data: { projectId: id, kind: "shoot-brief" } });

  await page.goto(`/admin/projects/${id}`);
  await expect(page.getByText("Getting ready at 1 PM")).toBeVisible();
  await expect(page.getByText(OLD_BRIEF)).toHaveCount(0);

  // The client resubmits with a different answer.
  await patchProject(id, { questionnaire_snapshot: JSON.stringify({ gettingReady: "No" }) });
  await page.reload();
  await expect(page.getByText(OLD_BRIEF)).toBeVisible();
  await fakes.script({ replies: [brief] });
  await page.getByRole("button", { name: "Write it again" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Brief ready." })).toBeVisible();
  await expect(page.getByText(OLD_BRIEF)).toHaveCount(0);
});

test("ai: a brief that comes back empty, or not at all, says so beside its button, and the saved one stays", async ({
  adminRequest: request,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const id = await newProject(request, "nothing back");
  await patchProject(id, { questionnaire_snapshot: JSON.stringify({ gettingReady: "Yes" }) });
  await fakes.script({ replies: [brief, ""] });
  await request.post("/api/admin/ai", { data: { projectId: id, kind: "shoot-brief" } });
  const saved = (await readProject(id, "ai_results")).ai_results;

  await page.goto(`/admin/projects/${id}`);
  const again = page.getByRole("button", { name: "Write it again" });
  const alert = page.locator("section").filter({ has: page.getByRole("heading", { name: "Prep brief" }) }).getByRole("alert");
  // The provider's own empty answer.
  await again.click();
  await expect(alert).toHaveText("Nothing came back. Try again.");
  await expect(page.getByText("Getting ready at 1 PM")).toBeVisible();

  // null: no answer at all.
  let answer: { status: number; json: unknown } | null = null;
  await page.route("**/api/admin/ai", (route) => (answer ? route.fulfill(answer) : route.abort()));
  for (const [given, line] of [
    [{ status: 429, json: { error: "Too many requests. Wait a moment and try again." } }, "Too many requests. Wait a moment and try again."],
    [{ status: 401, json: { error: "Not authorized." } }, "You're signed out. Sign in again in another tab, then try again."],
    [null, "Couldn't reach the site. Check your connection and try again."],
    [{ status: 500, json: { error: "An internal detail" } }, "That didn't work. Try again."],
  ] as const) {
    answer = given;
    await again.click();
    await expect(alert, line).toHaveText(line);
    await expect(page.getByText("Getting ready at 1 PM")).toBeVisible();
  }
  expect((await readProject(id, "ai_results")).ai_results).toEqual(saved);
});

test("ai: a plan summary that comes back empty, not at all or too late says so under its button, and the plan stays as typed", async ({
  adminRequest: request,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const id = await newProject(request, "no plan");
  await page.goto(`/admin/projects/${id}?tab=details`);
  const plan = await editor(page, "Plan summary");
  await writeRich(plan, "Portraits at four.");
  page.on("dialog", (d) => void d.accept());
  await fakes.script({ replies: [""] });
  const draft = page.locator("div", { has: page.locator("#a-plan-label") }).last().getByRole("button", { name: "Draft with AI" });
  await draft.click();
  const alert = page.getByRole("alert").filter({ hasText: "No summary came back. Try again, or write it yourself." });
  await expect(alert).toBeVisible();
  expect(await richText(plan)).toBe("Portraits at four.");

  await page.route("**/api/admin/ai", (route) => route.abort());
  await draft.click();
  await expect(page.getByRole("alert").filter({ hasText: "Couldn't reach the site. Check your connection and try again." })).toBeVisible();
  await expect(alert).toHaveCount(0);
  expect(await richText(plan)).toBe("Portraits at four.");

  // One that lands after more was typed isn't put in; asked again, it is.
  let release = () => {};
  const typed = new Promise<void>((resolve) => (release = resolve));
  await page.unroute("**/api/admin/ai");
  await page.route("**/api/admin/ai", async (route) => {
    await typed;
    await route.fulfill({ json: { ok: true, generated: true, summary: "A relaxed spring day." } });
  });
  await draft.click();
  await expect(page.getByRole("button", { name: "Drafting…" })).toBeVisible();
  await writeRich(plan, "Portraits at five.");
  release();
  await expect(
    page.getByRole("alert").filter({ hasText: "The plan changed while this was drafting, so the draft wasn't used. Draft it again." }),
  ).toBeVisible();
  expect(await richText(plan)).toBe("Portraits at five.");
  await draft.click();
  await expect.poll(() => richText(plan)).toBe("A relaxed spring day.");
});
