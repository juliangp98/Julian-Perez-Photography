import { test, expect, hasTestStore } from "./support/fixtures";
import { uniqueFile } from "./support/blob";
import { newProject, patchProject, testStore } from "./support/test-store";

// Admin project deletion (/api/admin/delete-project). Owner-gated and
// rate-limited. The well-formed delete names an id no project has, so it
// answers `ok: true` without removing anything, with or without a store. A
// project's stored files going with it is checked in project-files.spec.ts;
// the plan PDF of answers held for review going with it is checked here.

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
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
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
