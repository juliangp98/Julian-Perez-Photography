import type { APIRequestContext } from "@playwright/test";
import { test, expect, hasTestStore, type FakeCall } from "./support/fixtures";
import { newProject, readProject, testStore } from "./support/test-store";
import { BLOB_STORE_HOST, uniqueFile } from "./support/blob";
import { fileKey, projectUploadFolder } from "../../src/lib/uploads";

// The files the site stores for a project (portal/ uploads and client-plans/
// plan PDFs in its own Blob store, src/lib/uploads.ts) go with their entry or
// their project. Removing an entry with `deleteFile` deletes its file, unless
// another project lists it, storage knows it by another address or it isn't
// such a file; deleting a project deletes its own files first, and keeps the
// project when one can't go. A client's upload is attached only from the
// project's own folder (portal/<projectId>/) in the site's store, at an address
// no other project lists, stored canonical. Older uploads sit in portal/ with
// no folder, and open and go the same way, so most tests here use one. The
// owner adds a link or file only to a project that's there. Blob is the
// stand-in in fake-providers.mjs, seeded per test, and every address is new,
// since entries are shared across the test store.

const OTHER_STORE = "other.private.blob.vercel-storage.com";

type Entry = { id: string; url: string; label: string };

// A project of its own for one test, with its links and files read straight
// from the test store.
async function filesProject(adminRequest: APIRequestContext, tag: string) {
  const p = await newProject(adminRequest, `Files ${tag}`);
  // Adds an entry as the owner does from the Links tab.
  const add = async (url: string, label = "Floor plan") => {
    const res = await adminRequest.post("/api/admin/update", {
      data: { id: p.id, addDocument: { type: "other", label, url } },
    });
    expect(res.status(), url).toBe(200);
  };
  const documents = async () => ((await readProject(p.id, "documents")).documents ?? []) as Entry[];
  // Removes the first entry listing `url`, asking for its file to go too as
  // the Links tab does, or not, as a tab loaded before that did. Answers the
  // route's JSON.
  const remove = async (url: string, { deleteFile = true } = {}) => {
    const entry = (await documents()).find((d) => d.url === url);
    expect(entry, `an entry lists ${url}`).toBeTruthy();
    const res = await adminRequest.post("/api/admin/update", {
      data: { id: p.id, removeDocumentId: entry!.id, ...(deleteFile ? { deleteFile: true } : {}) },
    });
    expect(res.status()).toBe(200);
    return (await res.json()) as { ok?: boolean; file?: string };
  };
  return { ...p, add, documents, remove };
}

// The Blob calls the app made: the addresses it looked up, and the ones it
// asked to delete (a refused delete included).
function blobCalls(calls: FakeCall[]) {
  return {
    heads: calls.filter((c) => c.method === "GET").map((c) => c.query.url),
    deletes: calls
      .filter((c) => c.path === "/blob/delete")
      .flatMap((c) => (c.body?.urls as string[] | undefined) ?? []),
  };
}

async function projectExists(id: string): Promise<boolean> {
  const { data, error } = await testStore()!.from("client_records").select("id").eq("id", id);
  if (error) throw new Error(`Reading the test project failed: ${error.message}`);
  return (data ?? []).length > 0;
}

const DELETE_PROMPT = (label: string) =>
  `Remove "${label}" and delete the file? This can't be undone.`;
const KEPT_PROJECT = "Couldn't delete the project's files, so the project is kept. Try again.";

test.describe("removing an entry", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("a stored file listed nowhere else is deleted with its entry", async ({ adminRequest, fakes }) => {
    const p = await filesProject(adminRequest, "deleted");
    const upload = uniqueFile(projectUploadFolder(p.id), "floor-plan.pdf");
    // An upload from before each project had its folder.
    const older = uniqueFile("portal/", "floor-plan.pdf");
    const plan = uniqueFile("client-plans/", "wedding-day-plan.pdf");
    const files = [upload, older, plan];
    for (const url of files) {
      await fakes.seedBlob({ url });
      await p.add(url);
      const opened = await adminRequest.get(`/files/${p.id}/${fileKey(url)}`, { maxRedirects: 0 });
      expect(opened.status(), url).toBe(200);
    }
    const before = (await fakes.calls("blob")).length;

    for (const url of files) expect(await p.remove(url), url).toEqual({ ok: true, file: "deleted" });
    expect(blobCalls((await fakes.calls("blob")).slice(before))).toEqual({ heads: files, deletes: files });
    expect(await fakes.blobs()).toEqual([]);
    expect(await p.documents()).toEqual([]);
  });

  test("a file another project lists, or this one lists twice, stays", async ({ adminRequest, fakes }) => {
    const a = await filesProject(adminRequest, "shared a");
    const b = await filesProject(adminRequest, "shared b");
    const both = uniqueFile("portal/", "timeline.pdf");
    const twice = uniqueFile("portal/", "moodboard.pdf");
    await fakes.seedBlob({ url: both });
    await fakes.seedBlob({ url: twice });
    await a.add(both);
    await b.add(both);
    await a.add(twice, "Moodboard");
    await a.add(twice, "Moodboard again");

    expect(await a.remove(both)).toEqual({ ok: true, file: "shared" });
    expect(await a.remove(twice)).toEqual({ ok: true, file: "shared" });
    expect(blobCalls(await fakes.calls("blob")).deletes).toEqual([]);
    expect((await fakes.blobs()).map((f) => f.url).sort()).toEqual([both, twice].sort());
    expect((await a.documents()).map((d) => d.url)).toEqual([twice]);
    expect((await b.documents()).map((d) => d.url)).toEqual([both]);
  });

  test("a pasted ?download=1 address is stored canonical, so it still lists the file", async ({
    adminRequest,
    fakes,
  }) => {
    const a = await filesProject(adminRequest, "download a");
    const b = await filesProject(adminRequest, "download b");
    const file = uniqueFile("portal/", "contract.pdf");
    await fakes.seedBlob({ url: file });
    await a.add(file);
    await b.add(`${file}?download=1`, "Contract download");
    expect((await b.documents()).map((d) => d.url)).toEqual([file]);

    expect(await a.remove(file)).toEqual({ ok: true, file: "shared" });
    expect(blobCalls(await fakes.calls("blob")).deletes).toEqual([]);
    expect((await fakes.blobs()).map((f) => f.url)).toEqual([file]);
  });

  test("a pasted questionnaire upload with ?download=1 is stored canonical and links through the file route", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await filesProject(adminRequest, "pasted upload");
    const file = uniqueFile("questionnaires/weddings/", "mood.png");
    await fakes.seedBlob({ url: file, contentType: "image/png" });
    await p.add(`${file}?download=1`, "Mood");
    expect((await p.documents()).map((d) => d.url)).toEqual([file]);
    const opened = await adminRequest.get(`/files/${p.id}/${fileKey(file)}`, { maxRedirects: 0 });
    expect(opened.status()).toBe(200);
    // A pasted questionnaire upload is unlinked on removal, never deleted.
    expect(await p.remove(file)).toEqual({ ok: true });
    expect(blobCalls(await fakes.calls("blob")).deletes).toEqual([]);
  });

  test("another percent-encoding of a listed file is written in the one spelling, so it still lists the file", async ({
    adminRequest,
    fakes,
  }) => {
    const a = await filesProject(adminRequest, "spelling a");
    const b = await filesProject(adminRequest, "spelling b");
    const file = uniqueFile("portal/", "floor-plan.pdf");
    const variant = file.replace(/floor-plan\.pdf$/, "%66loor-plan.pdf");
    expect(variant).not.toBe(file);
    await fakes.seedBlob({ url: file });
    await a.add(variant);
    expect((await a.documents()).map((d) => d.url)).toEqual([file]);
    await b.add(file);

    expect(await b.remove(file)).toEqual({ ok: true, file: "shared" });
    expect(blobCalls(await fakes.calls("blob")).deletes).toEqual([]);
    expect((await fakes.blobs()).map((f) => f.url)).toEqual([file]);
  });

  test("a link, a questionnaire upload, a film or another store's file is only unlinked", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await filesProject(adminRequest, "unlinked");
    const files = [
      uniqueFile("questionnaires/weddings/", "mood.png"),
      uniqueFile("wedding-films/", "highlight.mp4"),
      uniqueFile("portal/", "foreign.pdf").replace(BLOB_STORE_HOST, OTHER_STORE),
    ];
    const link = `https://links.example.com/${Date.now().toString(36)}/gallery`;
    for (const url of files) await fakes.seedBlob({ url });
    for (const url of [link, ...files]) await p.add(url);

    // Even asked to, the route leaves these alone: no Blob call, no `file`.
    for (const url of [link, ...files]) expect(await p.remove(url), url).toEqual({ ok: true });
    expect(await fakes.calls("blob")).toEqual([]);
    expect((await fakes.blobs()).map((f) => f.url).sort()).toEqual([...files].sort());
    expect(await p.documents()).toEqual([]);
  });

  test("a file storage no longer has is gone, with no delete", async ({ adminRequest, fakes }) => {
    const p = await filesProject(adminRequest, "gone");
    const file = uniqueFile("portal/", "gone.pdf");
    await p.add(file);

    expect(await p.remove(file)).toEqual({ ok: true, file: "gone" });
    expect(blobCalls(await fakes.calls("blob"))).toEqual({ heads: [file], deletes: [] });
  });

  test("storage's own path decides: a percent-encoded address is the same file, one outside the prefixes is kept", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await filesProject(adminRequest, "same file");
    // Blob reports a file's pathname decoded, as "floor plan.pdf".
    const encoded = uniqueFile("portal/", "floor%20plan.pdf");
    await fakes.seedBlob({ url: encoded });
    expect((await fakes.blobs())[0].pathname).toMatch(/^portal\/.+-floor plan\.pdf$/);
    const elsewhere = uniqueFile("portal/", "elsewhere.pdf");
    await fakes.seedBlob({ url: elsewhere, pathname: "questionnaires/weddings/1700000000000-elsewhere.pdf" });
    await p.add(encoded);
    await p.add(elsewhere, "Elsewhere");

    expect(await p.remove(encoded)).toEqual({ ok: true, file: "deleted" });
    expect(await p.remove(elsewhere)).toEqual({ ok: true, file: "kept" });
    expect(blobCalls(await fakes.calls("blob"))).toEqual({ heads: [encoded, elsewhere], deletes: [encoded] });
    expect((await fakes.blobs()).map((f) => f.url)).toEqual([elsewhere]);
  });

  test("a delete or a lookup Blob refuses still removes the entry, and the file stays", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await filesProject(adminRequest, "refused");
    const refusedDelete = uniqueFile("portal/", "refused-delete.pdf");
    const refusedLookup = uniqueFile("portal/", "refused-lookup.pdf");
    for (const url of [refusedDelete, refusedLookup]) {
      await fakes.seedBlob({ url });
      await p.add(url);
    }

    await fakes.script({ blobDeleteFailures: 1 });
    expect(await p.remove(refusedDelete)).toEqual({ ok: true, file: "failed" });
    await fakes.script({ blobHeadFailures: 1 });
    expect(await p.remove(refusedLookup)).toEqual({ ok: true, file: "failed" });

    // One try each (the suite runs Blob with no retries); a refused lookup
    // never gets as far as a delete.
    expect(blobCalls(await fakes.calls("blob"))).toEqual({
      heads: [refusedDelete, refusedLookup],
      deletes: [refusedDelete],
    });
    expect((await fakes.blobs()).map((f) => f.url).sort()).toEqual([refusedDelete, refusedLookup].sort());
    expect(await p.documents()).toEqual([]);
  });

  test("a Blob that doesn't answer is given up on at the cutoff", async ({ adminRequest, fakes }) => {
    test.slow();
    const p = await filesProject(adminRequest, "slow");
    const file = uniqueFile("portal/", "slow.pdf");
    await fakes.seedBlob({ url: file });
    await p.add(file);
    // Held far longer than the app waits for one Blob call (BLOB_CALL_MS in
    // src/lib/blob.ts).
    await fakes.script({ blobDelayMs: 30_000 });

    const started = Date.now();
    expect(await p.remove(file)).toEqual({ ok: true, file: "failed" });
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(blobCalls(await fakes.calls("blob"))).toEqual({ heads: [file], deletes: [] });
    expect(await p.documents()).toEqual([]);
  });

  test("without deleteFile a removal only unlinks, and with a stale entry id it's refused, no file touched", async ({ adminRequest, fakes }) => {
    const p = await filesProject(adminRequest, "old tab");
    const file = uniqueFile("portal/", "old-tab.pdf");
    await fakes.seedBlob({ url: file });
    await p.add(file);

    expect(await p.remove(file, { deleteFile: false })).toEqual({ ok: true });
    const stale = await adminRequest.post("/api/admin/update", {
      data: { id: p.id, removeDocumentId: "no-such-entry", deleteFile: true },
    });
    expect(stale.status()).toBe(404);
    expect((await stale.json()).error).toBe("That link isn't on the session any more. Reload the page.");

    expect(await fakes.calls("blob")).toEqual([]);
    expect((await fakes.blobs()).map((f) => f.url)).toEqual([file]);
    expect(await p.documents()).toEqual([]);
  });

  test("the Links tab names the delete in its prompt and says what happened to the file", async ({
    adminRequest,
    adminPage: page,
    fakes,
  }) => {
    const p = await filesProject(adminRequest, "links tab");
    const deleted = uniqueFile("portal/", "floor-plan.pdf");
    const refused = uniqueFile(projectUploadFolder(p.id), "seating%20chart.pdf");
    const kept = uniqueFile("portal/", "elsewhere.pdf");
    const questionnaire = uniqueFile("questionnaires/weddings/", "mood.png");
    const link = `https://links.example.com/${Date.now().toString(36)}/gallery`;
    await fakes.seedBlob({ url: deleted });
    await fakes.seedBlob({ url: refused });
    await fakes.seedBlob({ url: kept, pathname: "questionnaires/weddings/1700000000000-elsewhere.pdf" });
    await fakes.seedBlob({ url: questionnaire });
    await p.add(deleted, "Floor plan");
    await p.add(refused, "Seating chart");
    await p.add(kept, "Elsewhere");
    await p.add(link, "Gallery link");
    await p.add(questionnaire, "Mood board");

    const prompts: string[] = [];
    page.on("dialog", (dialog) => {
      prompts.push(dialog.message());
      void dialog.accept();
    });
    await page.goto(`/admin/projects/${p.id}?tab=links`);
    const links = page.locator("#links");
    const status = links.getByRole("status");
    const alert = links.getByRole("alert");
    // Removes one row, and waits for the refreshed list to drop it.
    const removeRow = async (label: string) => {
      const row = links.getByRole("listitem").filter({ has: page.getByRole("link", { name: label }) });
      await row.getByRole("button", { name: "Remove" }).click();
      await expect(links.getByRole("link", { name: label })).toHaveCount(0);
    };

    await removeRow("Floor plan");
    expect(prompts.at(-1)).toBe(DELETE_PROMPT("Floor plan"));
    await expect(status).toHaveText("Removed, and the file deleted.");
    await expect(alert).toHaveCount(0);

    await fakes.script({ blobDeleteFailures: 1 });
    await removeRow("Seating chart");
    expect(prompts.at(-1)).toBe(DELETE_PROMPT("Seating chart"));
    await expect(status).toHaveText("Removed.");
    // The stored path, folder included and decoded, as Vercel Blob's
    // dashboard lists it.
    const refusedPath = refused.replace(`https://${BLOB_STORE_HOST}/`, "").replace("%20", " ");
    expect(refusedPath).toMatch(new RegExp(`^portal/${p.id}/.+-seating chart\\.pdf$`));
    await expect(alert).toHaveText(
      `The file couldn't be deleted, so it's still in storage. Delete ${refusedPath} in Vercel Blob.`,
    );

    await removeRow("Elsewhere");
    expect(prompts.at(-1)).toBe(DELETE_PROMPT("Elsewhere"));
    await expect(status).toHaveText("Removed. The file wasn't deleted, since storage knows it by another address.");
    await expect(alert).toHaveCount(0);

    // Anything else keeps the plain question and line.
    for (const label of ["Gallery link", "Mood board"]) {
      await removeRow(label);
      expect(prompts.at(-1)).toBe(`Remove "${label}" from this project?`);
      await expect(status).toHaveText("Removed.");
      await expect(alert).toHaveCount(0);
    }

    expect(blobCalls(await fakes.calls("blob"))).toEqual({
      heads: [deleted, refused, kept],
      deletes: [deleted, refused],
    });
    expect((await fakes.blobs()).map((f) => f.url).sort()).toEqual([refused, kept, questionnaire].sort());
    expect(await p.documents()).toEqual([]);
  });
});

test.describe("adding to a project that's gone", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("a link or a file is refused in words, on the Links tab too", async ({ adminRequest, adminPage: page }) => {
    const p = await filesProject(adminRequest, "gone project");
    await page.goto(`/admin/projects/${p.id}?tab=links`);
    const links = page.locator("#links");
    await expect(links.getByText(/Nothing here yet/)).toBeVisible();
    const deleted = await adminRequest.post("/api/admin/delete-project", { data: { projectId: p.id } });
    expect(deleted.status()).toBe(200);

    for (const url of [
      "https://links.example.com/gallery",
      uniqueFile(projectUploadFolder(p.id), "floor-plan.pdf"),
    ]) {
      const res = await adminRequest.post("/api/admin/update", {
        data: { id: p.id, addDocument: { type: "gallery", label: "Gallery", url } },
      });
      expect(res.status(), url).toBe(404);
      expect(await res.json(), url).toEqual({ error: "That project wasn't found." });
    }

    // The page was open before the project went.
    await links.getByLabel("Link", { exact: true }).fill("https://links.example.com/gallery");
    await links.getByRole("button", { name: "Add link" }).click();
    await expect(links.getByRole("alert")).toHaveText("That project wasn't found.");
    await expect(links.getByRole("status")).toHaveCount(0);
  });
});

test.describe("deleting a project", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("its own stored files go first, and every other file stays", async ({ adminRequest, fakes }) => {
    const p = await filesProject(adminRequest, "delete");
    const other = await filesProject(adminRequest, "delete other");
    const upload = uniqueFile("portal/", "floor-plan.pdf");
    const plan = uniqueFile("client-plans/", "wedding-day-plan.pdf");
    const shared = uniqueFile("portal/", "timeline.pdf");
    const kept = uniqueFile("portal/", "elsewhere.pdf");
    const foreign = uniqueFile("portal/", "foreign.pdf").replace(BLOB_STORE_HOST, OTHER_STORE);
    const questionnaire = uniqueFile("questionnaires/weddings/", "mood.png");
    const link = `https://links.example.com/${Date.now().toString(36)}/gallery`;
    for (const url of [upload, plan, shared, foreign, questionnaire]) await fakes.seedBlob({ url });
    await fakes.seedBlob({ url: kept, pathname: "questionnaires/weddings/1700000000000-elsewhere.pdf" });
    // The upload is listed twice, and deleted once.
    for (const url of [upload, plan, shared, kept, foreign, questionnaire, link, upload]) await p.add(url);
    await other.add(shared);

    const res = await adminRequest.post("/api/admin/delete-project", { data: { projectId: p.id } });
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await projectExists(p.id)).toBe(false);

    expect(blobCalls(await fakes.calls("blob"))).toEqual({
      heads: [upload, plan, shared, kept],
      deletes: [upload, plan],
    });
    expect((await fakes.blobs()).map((f) => f.url).sort()).toEqual(
      [shared, kept, foreign, questionnaire].sort(),
    );
    expect((await other.documents()).map((d) => d.url)).toEqual([shared]);
  });

  test("a file Blob can't check keeps the project, and deleting again finishes", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await filesProject(adminRequest, "delete refused");
    const file = uniqueFile("portal/", "floor-plan.pdf");
    await fakes.seedBlob({ url: file });
    await p.add(file);

    await fakes.script({ blobHeadFailures: 1 });
    const refused = await adminRequest.post("/api/admin/delete-project", { data: { projectId: p.id } });
    expect(refused.status()).toBe(502);
    expect(await refused.json()).toEqual({ error: KEPT_PROJECT });
    expect(await projectExists(p.id)).toBe(true);
    expect(blobCalls(await fakes.calls("blob")).deletes).toEqual([]);
    expect((await p.documents()).map((d) => d.url)).toEqual([file]);

    const again = await adminRequest.post("/api/admin/delete-project", { data: { projectId: p.id } });
    expect(again.status()).toBe(200);
    expect(await projectExists(p.id)).toBe(false);
    expect(await fakes.blobs()).toEqual([]);
  });

  test("the Danger zone shows why a project was kept, and stays on it", async ({
    adminRequest,
    adminPage: page,
    fakes,
  }) => {
    const p = await filesProject(adminRequest, "danger zone");
    const file = uniqueFile("portal/", "floor-plan.pdf");
    await fakes.seedBlob({ url: file });
    await p.add(file);
    await fakes.script({ blobDeleteFailures: 1 });

    await page.goto(`/admin/projects/${p.id}?tab=details`);
    await expect(page.getByText("Permanently remove this project, its record and the files stored with it.")).toBeVisible();
    await page.getByRole("button", { name: "Delete project" }).click();
    await expect(page.getByText("and the files stored with it. It can’t be undone.")).toBeVisible();
    await page.getByLabel("Type DELETE to confirm").fill("DELETE");
    await page.getByRole("button", { name: "Delete permanently" }).click();

    await expect(page.getByRole("alert").filter({ hasText: KEPT_PROJECT })).toHaveText(KEPT_PROJECT);
    await expect(page).toHaveURL(new RegExp(`/admin/projects/${p.id}\\?tab=details$`));
    expect(await projectExists(p.id)).toBe(true);
    expect((await fakes.blobs()).map((f) => f.url)).toEqual([file]);

    // Deleting again deletes the file, then the project, and leaves the page.
    await page.getByRole("button", { name: "Delete permanently" }).click();
    await expect(page).toHaveURL(/\/admin\/projects(\?.*)?$/);
    expect(await projectExists(p.id)).toBe(false);
    expect(await fakes.blobs()).toEqual([]);
    expect(blobCalls(await fakes.calls("blob")).deletes).toEqual([file, file]);
  });
});

test.describe("attaching a client's upload", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("only an address in the project's own folder in the site's store, on the client's own project, stored canonical", async ({
    adminRequest,
    portalRequest,
    fakes,
  }) => {
    const p = await filesProject(adminRequest, "attach");
    const someoneElse = await filesProject(adminRequest, "attach other");
    const client = await portalRequest(p.email);
    const attach = (projectId: string, url: string) =>
      client.post("/api/portal/attach-document", {
        data: { projectId, url, label: "Floor plan.pdf", type: "other" },
      });

    // A host typed in capitals is still the site's store, and is stored the
    // way Blob writes it.
    const folder = projectUploadFolder(p.id);
    const upload = uniqueFile(folder, "floor-plan.pdf");
    expect((await attach(p.id, upload.replace(BLOB_STORE_HOST, BLOB_STORE_HOST.toUpperCase()))).status()).toBe(200);
    expect((await p.documents()).map((d) => d.url)).toEqual([upload]);
    // The project's id in capitals is the same project, with the same folder.
    const second = uniqueFile(folder, "seating.pdf");
    expect((await attach(p.id.toUpperCase(), second)).status()).toBe(200);
    expect((await p.documents()).map((d) => d.url)).toEqual([upload, second]);

    const theirFolder = projectUploadFolder(someoneElse.id);
    const refused: [string, string][] = [
      ["another project's folder", uniqueFile(theirFolder, "floor-plan.pdf")],
      ["another project's folder, by way of this one", uniqueFile(`${folder}../${someoneElse.id}/`, "floor-plan.pdf")],
      ["no folder, as older uploads have", uniqueFile("portal/", "floor-plan.pdf")],
      ["the folder's id in capitals", uniqueFile(`portal/${p.id.toUpperCase()}/`, "floor-plan.pdf")],
      ["a plan PDF", uniqueFile("client-plans/", "wedding-day-plan.pdf")],
      ["a query", `${uniqueFile(folder, "floor-plan.pdf")}?download=1`],
      ["a fragment", `${uniqueFile(folder, "floor-plan.pdf")}#page=2`],
      ["another store", uniqueFile(folder, "floor-plan.pdf").replace(BLOB_STORE_HOST, OTHER_STORE)],
      ["a questionnaire upload", uniqueFile("questionnaires/weddings/", "mood.png")],
      ["a link", "https://links.example.com/floor-plan.pdf"],
    ];
    for (const [why, url] of refused) {
      const res = await attach(p.id, url);
      expect(res.status(), why).toBe(400);
      expect(await res.json(), why).toEqual({ error: "Unsupported file URL." });
    }

    const theirs = await attach(someoneElse.id, uniqueFile(theirFolder, "floor-plan.pdf"));
    expect(theirs.status()).toBe(404);
    expect(await someoneElse.documents()).toEqual([]);
    expect(await p.documents()).toHaveLength(2);
    // Attaching never asks Blob anything.
    expect(await fakes.calls("blob")).toEqual([]);
  });

  test("an address another project lists is refused, and the file still goes with its own entry", async ({
    adminRequest,
    portalRequest,
    fakes,
  }) => {
    const owner = await filesProject(adminRequest, "listed owner");
    const attacker = await filesProject(adminRequest, "listed attacker");
    // A file in the client's own project's folder that Julian has linked on
    // another project, and not on this one.
    const folder = projectUploadFolder(attacker.id);
    const contract = uniqueFile(folder, "contract.pdf");
    await fakes.seedBlob({ url: contract });
    await owner.add(contract, "Contract");
    const client = await portalRequest(attacker.email);
    const attach = (url: string) =>
      client.post("/api/portal/attach-document", {
        data: { projectId: attacker.id, url, label: "Floor plan.pdf", type: "other" },
      });

    // The listed address in any spelling that is stored as it, and spellings
    // no stored file has (a doubled or trailing "/").
    for (const url of [
      contract,
      contract.replace(BLOB_STORE_HOST, BLOB_STORE_HOST.toUpperCase()),
      contract.replace(/contract\.pdf$/, "%63ontract.pdf"),
      contract.replace("/portal/", "/portal//"),
      `${contract}/`,
    ]) {
      const res = await attach(url);
      expect(res.status(), url).toBe(400);
      expect(await res.json(), url).toEqual({ error: "Unsupported file URL." });
    }
    expect(await attacker.documents()).toEqual([]);

    // A fresh upload attaches, and attaching it again on the same project
    // still works: only another project's listing refuses an address.
    const own = uniqueFile(folder, "floor-plan.pdf");
    expect((await attach(own)).status()).toBe(200);
    expect((await attach(own)).status()).toBe(200);
    expect((await attacker.documents()).map((d) => d.url)).toEqual([own, own]);

    // Listed only on its own project, the file is deleted with its entry there.
    expect(await owner.remove(contract)).toEqual({ ok: true, file: "deleted" });
    expect(blobCalls(await fakes.calls("blob"))).toEqual({ heads: [contract], deletes: [contract] });
  });
});
