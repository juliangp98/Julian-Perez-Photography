import type { APIRequestContext } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { suffixedFile, uniqueFile } from "./support/blob";
import { bookingMoney, newBooking, readBooking, readBookingMoney } from "./support/bookings";
import { newProject, patchProject, readProject, testStore } from "./support/test-store";

// Admin project deletion (/api/admin/delete-project). Owner-gated and
// rate-limited. The well-formed delete names an id no project has, so it
// answers `ok: true` without removing anything, with or without a store. A
// project's stored files going with it is checked in project-files.spec.ts;
// the plan PDF of answers held for review going with it is checked here, as
// are the uploads its answers list, and a session leaving its booking, or
// ending it, as it goes.

test("delete-project: rejects an unauthenticated request", async ({ request }) => {
  const res = await request.post("/api/admin/delete-project", {
    headers: { "x-forwarded-for": "10.99.21.1" },
    data: { projectId: "some-id" },
  });
  expect(res.status()).toBe(401);
});

test("delete-project: rejects a malformed body when authenticated", async ({ adminRequest: request }) => {
  // Missing `projectId` — a schema violation (400), proving the session worked.
  const res = await request.post("/api/admin/delete-project", { data: {} });
  expect(res.status()).toBe(400);
});

test("delete-project: accepts a well-formed request for a project that doesn't exist", async ({ adminRequest: request }) => {
  const res = await request.post("/api/admin/delete-project", {
    data: { projectId: "00000000-0000-0000-0000-000000000000" },
  });
  expect(res.status()).toBe(200);
  const json = await res.json();
  expect(json.ok).toBe(true);
});

async function projectExists(id: string): Promise<boolean> {
  const { data, error } = await testStore()!.from("client_records").select("id").eq("id", id);
  if (error) throw new Error(`Reading the test project failed: ${error.message}`);
  return (data ?? []).length > 0;
}

// Answers held for review keep their plan PDF in the four
// questionnaire_pending columns, outside the project's links and files.
const heldSet = (pdf: string) => ({
  questionnaire_pending: JSON.stringify({ gettingReady: "Yes" }),
  questionnaire_pending_service: "weddings",
  questionnaire_pending_at: new Date().toISOString(),
  questionnaire_pending_pdf: pdf,
});

test("delete-project: the plan PDF of answers held for review goes with the project, unless another project holds it", async ({
  adminRequest,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "Delete held");
  const other = await newProject(adminRequest, "Delete held other");
  const held = uniqueFile("client-plans/", "wedding-day-plan.pdf");
  const shared = uniqueFile("client-plans/", "wedding-day-plan.pdf");
  for (const url of [held, shared]) await fakes.seedBlob({ url });
  await patchProject(p.id, {
    questionnaire_snapshot: JSON.stringify({ gettingReady: "No" }),
    documents: [{ id: "pl", type: "questionnaire-pdf", label: "Wedding Day Plan", url: shared, uploadedBy: "julian" }],
    ...heldSet(held),
  });
  // Another project's held answers point to the listed plan PDF.
  await patchProject(other.id, heldSet(shared));

  const res = await adminRequest.post("/api/admin/delete-project", { data: { projectId: p.id } });
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
  expect(await projectExists(p.id)).toBe(false);
  // The held PDF is deleted; the one the other project's held answers still
  // point to stays.
  expect((await fakes.blobs()).map((f) => f.url)).toEqual([shared]);
  const deletes = (await fakes.calls("blob"))
    .filter((c) => c.path === "/blob/delete")
    .flatMap((c) => (c.body?.urls as string[] | undefined) ?? []);
  expect(deletes).toEqual([held]);
});

// ── The uploads its answers list ──
//
// They go once the project has, each only when no other project or booking
// holds it. Anyone can send answers, so nothing about them keeps a project.

test.describe("deleting a project whose answers list uploads", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const photo = () => suffixedFile("questionnaires/weddings/1700000000000-", "mood.png");
  const answers = (...urls: string[]) =>
    JSON.stringify({ inspirationFiles: JSON.stringify(urls.map((url) => ({ url, name: "mood.png" }))) });
  const held = (...urls: string[]) => ({
    questionnaire_pending: answers(...urls),
    questionnaire_pending_service: "weddings",
    questionnaire_pending_at: new Date().toISOString(),
  });
  const portalDocument = (url: string) => ({
    documents: [{ id: "d1", type: "other", label: "Floor plan", url, uploadedBy: "client" }],
  });

  test("the uploads in its answers and its held answers go with it; ones another project's answers or held answers list stay, and so does one with a name the site didn't make", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "Delete answers");
    const other = await newProject(adminRequest, "Delete answers other");
    const [own, ownHeld, inAnswers, inHeld] = [photo(), photo(), photo(), photo()];
    const byHand = uniqueFile("questionnaires/weddings/", "mood.png");
    for (const url of [own, ownHeld, inAnswers, inHeld, byHand]) await fakes.seedBlob({ url });
    await patchProject(p.id, {
      questionnaire_snapshot: answers(own, inAnswers, inHeld, byHand),
      ...held(ownHeld, own),
    });
    await patchProject(other.id, { questionnaire_snapshot: answers(inAnswers), ...held(inHeld) });

    const res = await adminRequest.post("/api/admin/delete-project", { data: { projectId: p.id } });
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await projectExists(p.id)).toBe(false);
    expect((await fakes.blobs()).map((f) => f.url).sort()).toEqual([inAnswers, inHeld, byHand].sort());
  });

  test("storage failing on the project's own file keeps the project and its answers' uploads; failing on an answer's upload doesn't", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "Delete answers failing");
    const own = suffixedFile(`portal/${p.id}/`, "floor-plan.pdf");
    const upload = photo();
    for (const url of [own, upload]) await fakes.seedBlob({ url });
    await patchProject(p.id, { ...portalDocument(own), questionnaire_snapshot: answers(upload) });

    await fakes.script({ blobDeleteFailures: 1 });
    const refused = await adminRequest.post("/api/admin/delete-project", { data: { projectId: p.id } });
    expect(refused.status()).toBe(502);
    expect(await projectExists(p.id)).toBe(true);
    expect((await fakes.blobs()).map((f) => f.url).sort()).toEqual([own, upload].sort());

    // With no file of its own, the answer's upload is the one that fails.
    await patchProject(p.id, { documents: [] });
    await fakes.script({ blobDeleteFailures: 1 });
    const res = await adminRequest.post("/api/admin/delete-project", { data: { projectId: p.id } });
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await projectExists(p.id)).toBe(false);
    expect((await fakes.blobs()).map((f) => f.url)).toContain(upload);
  });

  test("51 uploads in its answers: the project goes with 50 of them", async ({ adminRequest, fakes }) => {
    const p = await newProject(adminRequest, "Delete answers many");
    const uploads = Array.from({ length: 51 }, photo);
    for (const url of uploads) await fakes.seedBlob({ url });
    await patchProject(p.id, { questionnaire_snapshot: answers(...uploads) });
    const res = await adminRequest.post("/api/admin/delete-project", { data: { projectId: p.id } });
    expect(res.status()).toBe(200);
    expect(await projectExists(p.id)).toBe(false);
    expect((await fakes.blobs()).map((f) => f.url)).toEqual([uploads[50]]);
  });
});

// ── A session of a booking ──
//
// Deleting a session takes it out of its booking, and a booking it leaves
// bare (no sessions, or one session with no notes and no contract, payments
// or terms) ends with it (dissolve_booking). The danger zone says which
// before anything goes, and the last session of a booking that holds any of
// those is deleted only from a page that said so.

const BOOKING = "/api/admin/booking";

// Two projects of one client, made into a booking named per run, with the
// owner's notes on it when given.
async function twoSessions(request: APIRequestContext, tag: string, notes = "") {
  const first = await newProject(request, `Delete ${tag} first`);
  const second = await newProject(request, `Delete ${tag} second`, { email: first.email });
  const label = `E2E Delete ${tag} ${Date.now()}`;
  const bookingId = await newBooking(request, [first, second], label);
  if (notes) await saveNotes(request, bookingId, notes);
  return { first, second, label, bookingId };
}

async function saveNotes(request: APIRequestContext, bookingId: string, notes: string) {
  const res = await request.post(BOOKING, { data: { action: "notes", bookingId, notes } });
  expect(res.status(), await res.text()).toBe(200);
}

const membership = async (id: string) => readProject(id, "bundle_id, bundle_label, included_in");

test.describe("deleting a session of a booking", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("one of two sessions with no notes: the other becomes a one-off and the booking ends", async ({
    adminRequest,
  }) => {
    const b = await twoSessions(adminRequest, "bare");
    const res = await adminRequest.post("/api/admin/delete-project", { data: { projectId: b.first.id } });
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await projectExists(b.first.id)).toBe(false);
    expect(await membership(b.second.id)).toEqual({ bundle_id: null, bundle_label: null, included_in: null });
    expect(await readBooking(b.bookingId)).toBeNull();
  });

  test("one of two sessions with notes: the booking stays, with the other session and its notes", async ({
    adminRequest,
  }) => {
    const b = await twoSessions(adminRequest, "noted", "Album to follow in the spring.");
    const res = await adminRequest.post("/api/admin/delete-project", { data: { projectId: b.first.id } });
    expect(res.status()).toBe(200);
    expect(await projectExists(b.first.id)).toBe(false);
    expect(await membership(b.second.id)).toEqual({ bundle_id: b.bookingId, bundle_label: b.label, included_in: null });
    expect(await readBooking(b.bookingId)).toMatchObject({ label: b.label, notes: "Album to follow in the spring." });
  });

  test("the danger zone says a session leaves its booking, or that the booking ends with it and its notes go", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const warning = page.locator("p").filter({ hasText: "This permanently deletes" });
    const open = async (id: string) => {
      await page.goto(`/admin/projects/${id}?tab=details`);
      await page.getByRole("button", { name: "Delete project" }).click();
      await expect(warning).toBeVisible();
    };

    // Two sessions and notes: the other session keeps the booking.
    const kept = await twoSessions(adminRequest, "leaves", "Notes that keep it.");
    await open(kept.first.id);
    await expect(warning).toContainText(`It can’t be undone. It leaves ${kept.label}. Type DELETE to confirm.`);
    await expect(warning).not.toContainText("ends with it");

    // Two sessions and no notes: the booking ends, with no notes to name.
    const bare = await twoSessions(adminRequest, "ends");
    await open(bare.first.id);
    await expect(warning).toContainText(`It can’t be undone. ${bare.label} ends with it. Type DELETE to confirm.`);
    await expect(warning).not.toContainText("Its notes are deleted.");

    // A one-off says nothing of a booking.
    const single = await newProject(adminRequest, "Delete one-off");
    await open(single.id);
    await expect(warning).toContainText("It can’t be undone. Type DELETE to confirm.");
    // The keyboard goes with what opens, and back when it closes.
    await expect(page.getByLabel("Type DELETE to confirm")).toBeFocused();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("button", { name: "Delete project" })).toBeFocused();
  });

  test("the only session of a booking with notes: the warning says the booking and its notes go, and deleting it ends the booking", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const only = await newProject(adminRequest, "Delete only session");
    const label = `E2E Delete only ${Date.now()}`;
    const bookingId = await newBooking(adminRequest, [only], label);
    await saveNotes(adminRequest, bookingId, "The owner's notes on the booking.");

    await page.goto(`/admin/projects/${only.id}?tab=details`);
    await page.getByRole("button", { name: "Delete project" }).click();
    const warning = page.locator("p").filter({ hasText: "This permanently deletes" });
    await expect(warning).toContainText(
      `It can’t be undone. ${label} ends with it. Its notes are deleted. Type DELETE to confirm.`,
    );
    await page.getByLabel("Type DELETE to confirm").fill("DELETE");
    await page.getByRole("button", { name: "Delete permanently" }).click();
    await expect(page).toHaveURL(/\/admin\/projects(\?.*)?$/);
    expect(await projectExists(only.id)).toBe(false);
    expect(await readBooking(bookingId)).toBeNull();
  });

  test("one of two sessions of a booking with a payment and no notes: the booking stays with the other", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const b = await twoSessions(adminRequest, "paid for");
    const payments = [{ id: "r1", kind: "retainer" as const, label: "Retainer", addedAt: new Date().toISOString() }];
    await bookingMoney(b.bookingId, { payments });
    await page.goto(`/admin/projects/${b.first.id}?tab=details`);
    await page.getByRole("button", { name: "Delete project" }).click();
    const warning = page.locator("p").filter({ hasText: "This permanently deletes" });
    await expect(warning).toContainText(`It can’t be undone. It leaves ${b.label}. Type DELETE to confirm.`);
    const res = await adminRequest.post("/api/admin/delete-project", { data: { projectId: b.first.id } });
    expect(res.status()).toBe(200);
    expect(await membership(b.second.id)).toEqual({ bundle_id: b.bookingId, bundle_label: b.label, included_in: null });
    expect((await readBookingMoney(b.bookingId))!.payments).toEqual(payments);
  });

  test("the last session of a booking with a contract, payments and terms: the warning names what goes, and deleting it ends the booking", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const only = await newProject(adminRequest, "Delete last with money");
    const label = `E2E Delete money ${Date.now()}`;
    const bookingId = await newBooking(adminRequest, [only], label);
    await saveNotes(adminRequest, bookingId, "The owner's notes on the booking.");
    await bookingMoney(bookingId, {
      contract_url: "https://links.example.com/contract",
      payments: [{ id: "r1", kind: "retainer", label: "Retainer", addedAt: new Date().toISOString() }],
      plan: "total",
      package_name: "Silver",
      total_cents: 280_000,
      credit_cents: 25_000,
    });

    await page.goto(`/admin/projects/${only.id}?tab=details`);
    await page.getByRole("button", { name: "Delete project" }).click();
    const warning = page.locator("p").filter({ hasText: "This permanently deletes" });
    await expect(warning).toContainText(
      `It can’t be undone. ${label} ends with it. That deletes its notes, contract link, payment records, plan, package, total and credit. Type DELETE to confirm.`,
    );
    await page.getByLabel("Type DELETE to confirm").fill("DELETE");
    await page.getByRole("button", { name: "Delete permanently" }).click();
    await expect(page).toHaveURL(/\/admin\/projects(\?.*)?$/);
    expect(await projectExists(only.id)).toBe(false);
    expect(await readBooking(bookingId)).toBeNull();
  });

  test("deleting the last session from a page that said it only leaves the booking is refused, and nothing is deleted", async ({
    adminRequest,
    adminPage: page,
    fakes,
  }) => {
    const b = await twoSessions(adminRequest, "stale");
    const file = uniqueFile("client-plans/", "wedding-day-plan.pdf");
    await fakes.seedBlob({ url: file });
    await patchProject(b.first.id, {
      documents: [{ id: "pl", type: "questionnaire-pdf", label: "Wedding Day Plan", url: file, uploadedBy: "julian" }],
    });
    await bookingMoney(b.bookingId, { total_cents: 280_000 });
    await page.goto(`/admin/projects/${b.first.id}?tab=details`);
    await page.getByRole("button", { name: "Delete project" }).click();
    const warning = page.locator("p").filter({ hasText: "This permanently deletes" });
    await expect(warning).toContainText(`It leaves ${b.label}.`);

    // The other session is taken out meanwhile, so this one is the last.
    const out = await adminRequest.post(BOOKING, { data: { action: "unlink", projectId: b.second.id } });
    expect(await out.json()).toEqual({ ok: true, dissolved: false });

    await page.getByLabel("Type DELETE to confirm").fill("DELETE");
    const answered = page.waitForResponse((r) => r.url().endsWith("/api/admin/delete-project"));
    await page.getByRole("button", { name: "Delete permanently" }).click();
    expect((await answered).status()).toBe(409);
    await expect(
      page.getByRole("alert").filter({ hasText: `${b.label} changed since this page loaded. Reload the page.` }),
    ).toBeVisible();
    expect(await projectExists(b.first.id)).toBe(true);
    expect(await readBookingMoney(b.bookingId)).toMatchObject({ total_cents: 280_000 });
    expect((await fakes.blobs()).map((f) => f.url)).toContain(file);
  });
});
