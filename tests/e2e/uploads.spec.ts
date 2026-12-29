import { BlobAccessError, BlobContentTypeNotAllowedError } from "@vercel/blob";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { test, expect, FAKE_PROVIDERS_URL, hasTestStore } from "./support/fixtures";
import { refusing } from "./support/asked";
import { BLOB_STORE_HOST, BLOB_TOKEN, getPayloadFromClientToken } from "./support/blob";
import { reportsOf } from "./support/page-reports";
import { shareRow } from "./support/portal";
import { advanceToLastSection, satisfyVisible } from "./support/questionnaire";
import { newProject, patchProject, readProject, stampedAddress } from "./support/test-store";
import { refuseFiles } from "./public/support/viewer";
import { ADMIN_SESSION_COOKIE, SESSION_COOKIE } from "../../src/lib/auth";
import {
  PROJECT_FILE_PREFIXES,
  UPLOAD_KINDS,
  UPLOAD_ROUTE,
  canonicalFileUrl,
  fileKey,
  normalFileUrl,
  isProjectFile,
  projectFileRefusal,
  projectUploadFolder,
  projectUploadPath,
  questionnaireUploadPath,
  safeName,
  storeHostFromToken,
  storeHostOf,
  uploadFailureWords,
  uploadKindFor,
  uploadProjectId,
} from "../../src/lib/uploads";
import { QUESTIONNAIRES, parseFiles } from "../../src/lib/questionnaires";

// The one upload-token route, /api/upload. The path picks the kind: a
// questionnaire's file field (anyone on the site's own pages) or a project's
// file, in the project's own folder (its client or partner, or the owner from
// the admin). Tokens are read by decoding them, as Vercel would. The browser
// tests upload through the real controls, with Vercel's PUT handed to the Blob
// stand-in: each upload asks for private access, a questionnaire's list names
// its files without linking them, the admin's file opens through the file
// route, and a file that can't go up says why, in the portal and the admin. A
// questionnaire page never prefills a file field from its address. The upload
// rules themselves (src/lib/uploads.ts) are checked without a server at the
// end.

const MB = 1024 * 1024;
// An id no project has.
const NO_PROJECT = "0f0e3c1a-1111-4222-8333-444455556666";
const PROJECT_PATH = `portal/${NO_PROJECT}/floor-plan.pdf`;
const QUESTIONNAIRE_PATH = "questionnaires/weddings/1700000000000-plan.pdf";

const tokenRequest = (pathname: string) => ({
  type: "blob.generate-client-token",
  payload: { pathname, clientPayload: null, multipart: false },
});

// The site's own origin, which a browser on its pages sends.
const siteOrigin = (baseURL: string | undefined) => new URL(baseURL!).origin;

// An address of its own for this run, so a bucket filled on an earlier run
// against a reused server can't answer first.
const freshIp = () =>
  `172.${16 + Math.floor(Math.random() * 16)}.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;

function askForToken(
  request: APIRequestContext,
  pathname: string,
  headers: Record<string, string> = {},
) {
  return request.post(UPLOAD_ROUTE, { headers, data: tokenRequest(pathname) });
}

// The decoded token of a 200 answer.
async function tokenOf(res: { status(): number; json(): Promise<unknown> }) {
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { type?: string; clientToken?: string };
  expect(body.type).toBe("blob.generate-client-token");
  expect(body.clientToken).toMatch(/^vercel_blob_client_store_/);
  return getPayloadFromClientToken(body.clientToken!);
}

// What every token carries, whatever its kind: the path asked for, a random
// suffix, and no payload or upload-completed callback (so nothing about the
// uploader, such as their email, rides along).
function expectPlainToken(token: Record<string, unknown>, pathname: string) {
  expect(token.pathname).toBe(pathname);
  expect(token.addRandomSuffix).toBe(true);
  expect(token).not.toHaveProperty("onUploadCompleted");
  expect(token).not.toHaveProperty("tokenPayload");
  expect(JSON.stringify(token)).not.toContain("@");
}

test("upload: a token goes only to the site's own pages", async ({ request }) => {
  for (const pathname of [PROJECT_PATH, QUESTIONNAIRE_PATH]) {
    for (const origin of [null, "https://evil.example", "https://evil.vercel.app"]) {
      const res = await askForToken(request, pathname, origin ? { origin } : {});
      expect(res.status(), `${pathname} from ${origin}`).toBe(403);
      expect(await res.json()).toEqual({ error: "Forbidden" });
    }
  }
});

test("upload: a path no kind allows is refused", async ({ request, baseURL }) => {
  const origin = siteOrigin(baseURL);
  for (const pathname of [
    "client-plans/x.pdf",
    "wedding-films/x.mp4",
    // With no project's folder, as a page loaded before there were any asks.
    "portal/floor-plan.pdf",
    // A folder that isn't a project's id, or isn't written as one.
    "portal/a/b.pdf",
    `portal/${NO_PROJECT.slice(0, -1)}/b.pdf`,
    `portal/${NO_PROJECT.toUpperCase()}/b.pdf`,
    `client-plans/${NO_PROJECT}/b.pdf`,
    `portal/${NO_PROJECT}/..`,
    `portal/${NO_PROJECT}/../b.pdf`,
    `portal/${NO_PROJECT}//b.pdf`,
    `portal//${NO_PROJECT}/b.pdf`,
    `portal/${NO_PROJECT}/a/b.pdf`,
    `portal/${NO_PROJECT}/a\\b.pdf`,
    `portal/${NO_PROJECT}/${"a".repeat(201)}`,
    "questionnaires/Weddings/1700000000000-plan.pdf",
  ]) {
    const res = await askForToken(request, pathname, { origin });
    expect(res.status(), pathname).toBe(400);
    expect(await res.json()).toEqual({ error: "That file path isn't allowed." });
  }
});

test("upload: only a token request is taken, never Vercel's callback", async ({ request, baseURL }) => {
  const origin = siteOrigin(baseURL);
  const completed = await request.post(UPLOAD_ROUTE, {
    headers: { origin },
    data: {
      type: "blob.upload-completed",
      payload: { blob: { url: `https://${BLOB_STORE_HOST}/portal/x.pdf`, pathname: "portal/x.pdf" }, tokenPayload: null },
    },
  });
  expect(completed.status()).toBe(400);
  expect(await completed.json()).toEqual({ error: "Invalid upload request." });
  for (const pathname of ["", `portal/${"a".repeat(400)}`]) {
    const res = await askForToken(request, pathname, { origin });
    expect(res.status(), `a ${pathname.length}-character path`).toBe(400);
  }
});

test("upload: a project's file needs a session", async ({ request, baseURL }) => {
  const res = await askForToken(request, PROJECT_PATH, { origin: siteOrigin(baseURL) });
  expect(res.status()).toBe(401);
  expect(await res.json()).toEqual({ error: "Not signed in." });
});

test("upload: the owner gets a token for any project, 15 MB, no gif", async ({ adminRequest, baseURL }) => {
  // The project isn't looked for, so one deleted meanwhile gets a token too;
  // linking the file to it is what's refused.
  const token = await tokenOf(await askForToken(adminRequest, PROJECT_PATH, { origin: siteOrigin(baseURL) }));
  expectPlainToken(token, PROJECT_PATH);
  expect(token.maximumSizeInBytes).toBe(15 * MB);
  expect(token.allowedContentTypes).toEqual(UPLOAD_KINDS.project.contentTypes);
  expect(token.allowedContentTypes).not.toContain("image/gif");
});

test("upload: a project's client and partner get a token for it, and nobody else signed in does", async ({
  adminRequest,
  portalPage,
  baseURL,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  test.slow();
  const origin = siteOrigin(baseURL);
  const partner = stampedAddress("upload partner");
  const second = stampedAddress("upload second");
  const p = await newProject(adminRequest, "Upload client", { partner: { email: partner, name: "Sam Lane" } });
  const other = await newProject(adminRequest, "Upload other client");
  const grant = await adminRequest.post("/api/admin/collaborators", {
    data: { action: "add", projectId: p.id, email: second, sendInvite: false },
  });
  expect(grant.status()).toBe(200);
  const path = projectUploadPath(p.id, "floor-plan.pdf");
  // Signed in on the page, whose cookies are its own, so the owner's session
  // can't be what passes.
  const signedInAs = async (email: string) => {
    const page = await portalPage(email);
    return { page, ask: (pathname: string) => askForToken(page.request, pathname, { origin }) };
  };
  const expectNotFound = async (res: { status(): number; json(): Promise<unknown> }, who: string) => {
    expect(res.status(), who).toBe(404);
    expect(await res.json(), who).toEqual({ error: "Not found." });
  };

  const client = await signedInAs(p.email);
  const token = await tokenOf(await client.ask(path));
  expectPlainToken(token, path);
  expect(token.maximumSizeInBytes).toBe(15 * MB);
  expect(token.allowedContentTypes).not.toContain("image/gif");
  await expectNotFound(await client.ask(projectUploadPath(other.id, "floor-plan.pdf")), "the client, on another's project");
  await expectNotFound(await client.ask(PROJECT_PATH), "the client, on a project that isn't there");

  const stranger = await signedInAs(other.email);
  await expectNotFound(await stranger.ask(path), "another client");

  // A second photographer has no upload on the page, and no token either.
  const shooter = await signedInAs(second);
  await expectNotFound(await shooter.ask(path), "a second photographer");
  await shooter.page.goto(`/portal/projects/${p.id}`);
  await expect(shooter.page.getByRole("region", { name: "Call sheet" })).toBeVisible();
  await expect(shooter.page.getByText("Share a file with me")).toHaveCount(0);

  // The partner, until they're taken off the project; the session is the same.
  const sam = await signedInAs(partner);
  expectPlainToken(await tokenOf(await sam.ask(path)), path);
  await patchProject(p.id, { partner_email: null });
  await expectNotFound(await sam.ask(path), "a partner since removed");
});

test("upload: no token while the store can't say whose project it is", async ({ adminRequest, portalPage, baseURL }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "Upload store down");
  const client = await portalPage(p.email);
  const ask = () =>
    askForToken(client.request, projectUploadPath(p.id, "floor-plan.pdf"), { origin: siteOrigin(baseURL) });

  let res!: Awaited<ReturnType<typeof ask>>;
  const refusedOne = await refusing("GET client_records", 1, async () => {
    res = await ask();
  });
  expect(refusedOne).toBe(true);
  expect(res.status()).toBe(500);
  expect(await res.json()).toEqual({ error: "Couldn't start the upload. Try again." });
  expect((await ask()).status()).toBe(200);
});

test("upload: the owner, signed in to the portal too as someone's client, still gets a token for any project", async ({
  adminRequest,
  portalRequest,
  baseURL,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "Upload both");
  const theirs = await newProject(adminRequest, "Upload both client");
  // The two share a jar, so each request carries both sessions.
  const both = await portalRequest(theirs.email);
  const cookies = (await both.storageState()).cookies.map((c) => c.name);
  expect(cookies).toEqual(expect.arrayContaining([ADMIN_SESSION_COOKIE, SESSION_COOKIE]));
  for (const id of [p.id, theirs.id, NO_PROJECT]) {
    const path = projectUploadPath(id, "floor-plan.pdf");
    expectPlainToken(await tokenOf(await askForToken(both, path, { origin: siteOrigin(baseURL) })), path);
  }
});

test("upload: anyone on the site gets a questionnaire token, 10 MB, gif allowed", async ({ request, baseURL }) => {
  const token = await tokenOf(await askForToken(request, QUESTIONNAIRE_PATH, { origin: siteOrigin(baseURL) }));
  expectPlainToken(token, QUESTIONNAIRE_PATH);
  expect(token.maximumSizeInBytes).toBe(10 * MB);
  expect(token.allowedContentTypes).toEqual(UPLOAD_KINDS.questionnaire.contentTypes);
  expect(token.allowedContentTypes).toContain("image/gif");
});

test("upload: each kind has its own rate-limit bucket", async ({ request, baseURL }) => {
  // Signed out, so every project-kind request is refused, but each one counts.
  const headers = { origin: siteOrigin(baseURL), "x-forwarded-for": freshIp() };
  const statuses: number[] = [];
  for (let i = 0; i < 21; i++) statuses.push((await askForToken(request, PROJECT_PATH, headers)).status());
  expect(statuses.slice(0, 20)).toEqual(Array(20).fill(401));
  expect(statuses[20]).toBe(429);
  const questionnaire = await askForToken(request, QUESTIONNAIRE_PATH, headers);
  expectPlainToken(await tokenOf(questionnaire), QUESTIONNAIRE_PATH);
});

test("upload: the old paths answer 308 to the routes that replaced them", async ({ request, baseURL }) => {
  for (const [from, to] of [
    ["/api/portal/upload", UPLOAD_ROUTE],
    ["/api/questionnaire-upload", UPLOAD_ROUTE],
    ["/api/wedding-plan", "/api/plan-pdf"],
    ["/api/wedding-films-plan", "/api/plan-pdf"],
  ]) {
    const res = await request.post(from, { data: tokenRequest(QUESTIONNAIRE_PATH), maxRedirects: 0 });
    expect(res.status(), from).toBe(308);
    expect(new URL(res.headers()["location"] ?? "", baseURL).pathname, from).toBe(to);
  }
});

// Hands the browser's upload to the Blob stand-in, where the page would reach
// Vercel. The stand-in reads the upload's token as Blob does: the stored name
// gets the random part the token asks for, and a type the token doesn't allow
// is refused. Records each upload's path, authorization and access, and the
// stored file's address (null for a refused one).
async function answerBlobUploads(page: Page) {
  const uploads: { pathname: string; authorization: string; access: string; url: string | null }[] = [];
  await page.route(
    (url) => url.searchParams.has("pathname") && /\/blob\/?$/.test(url.pathname),
    async (route) => {
      const request = route.request();
      const headers = await request.allHeaders();
      const { search, searchParams } = new URL(request.url());
      const sent = Object.entries(headers).filter(
        ([name]) => name === "authorization" || name === "content-type" || name.startsWith("x-"),
      );
      const answer = await fetch(`${FAKE_PROVIDERS_URL}/blob/${search}`, {
        method: "PUT",
        headers: Object.fromEntries(sent),
        body: new Uint8Array(request.postDataBuffer() ?? []),
      });
      const json = (await answer.json()) as { url?: string };
      uploads.push({
        pathname: searchParams.get("pathname") ?? "",
        authorization: headers["authorization"] ?? "",
        access: headers["x-vercel-blob-access"] ?? "",
        url: json.url ?? null,
      });
      await route.fulfill({ status: answer.status, headers: { "access-control-allow-origin": "*" }, json });
    },
  );
  return uploads;
}

// Picks a file as a person would. It is made in the page: Playwright gives a
// file with no type one of its own, and a large one needn't be sent over.
async function pick(picker: Locator, file: { name: string; type: string; bytes?: number }) {
  await picker.evaluate(
    (input: HTMLInputElement, { name, type, bytes }) => {
      const list = new DataTransfer();
      list.items.add(new File([new Uint8Array(bytes)], name, { type }));
      input.files = list.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    },
    { bytes: 12, ...file },
  );
}

// Picks a file that doesn't go up, until the page says why: a pick made before
// the page is listening does nothing.
async function pickRefused(box: Locator, file: Parameters<typeof pick>[1], words: string) {
  await expect(async () => {
    await pick(box.locator('input[type="file"]'), file);
    await expect(box.getByRole("alert")).toHaveText(words, { timeout: 3_000 });
  }).toPass({ timeout: 45_000 });
}

// The page's next token request to the upload route, and the path it asked for.
async function nextTokenRequest(page: Page) {
  const res = await page.waitForResponse(
    (r) => new URL(r.url()).pathname === UPLOAD_ROUTE && r.request().method() === "POST",
  );
  const pathname = String((res.request().postDataJSON() as { payload?: { pathname?: string } }).payload?.pathname);
  return { pathname, token: await tokenOf(res) };
}

// Opens the maternity questionnaire with these details in its address, and
// walks it to the section with the file field.
async function toFileField(page: Page, extra: Record<string, string> = {}) {
  const params = new URLSearchParams({
    fullName: "E2E Upload",
    email: `e2e-upload-${Date.now()}@example.com`,
    phone: "(703) 555-7777",
    bookingStatus: "I'm already booked, let's plan",
    package: "Still deciding",
    ...extra,
  });
  await page.goto(`/questionnaire/maternity?${params.toString()}`);
  const picker = page.locator('input[type="file"]');
  for (let i = 0; i < 20 && !(await picker.isVisible()); i++) {
    await satisfyVisible(page);
    await page.getByRole("button", { name: /Next →/ }).click();
  }
  await expect(picker).toBeVisible();
  return picker;
}

test("upload: a questionnaire's file field uploads through the route", async ({ page }) => {
  test.slow();
  const uploads = await answerBlobUploads(page);
  const picker = await toFileField(page);

  const asked = nextTokenRequest(page);
  await picker.setInputFiles({ name: "mood board.png", mimeType: "image/png", buffer: Buffer.from("e2e image") });
  const { pathname, token } = await asked;
  expect(pathname).toMatch(/^questionnaires\/maternity\/\d+-mood board\.png$/);
  expect(uploadKindFor(pathname)?.name).toBe("questionnaire");
  expectPlainToken(token, pathname);
  expect(token.maximumSizeInBytes).toBe(10 * MB);

  await expect(page.getByRole("status").filter({ hasText: "Uploaded 1 file." })).toBeVisible();
  expect(uploads.map((u) => u.pathname)).toEqual([pathname]);
  expect(uploads[0].authorization).toMatch(/^Bearer vercel_blob_client_store_/);
  expect(uploads[0].access).toBe("private");
  // The list names the file. There is no link: the visitor may not be signed
  // in, and the file is on no project yet.
  const listed = page.getByRole("listitem").filter({ hasText: "mood board.png" });
  await expect(listed).toBeVisible();
  await expect(listed.getByRole("link")).toHaveCount(0);
  await expect(page.locator('a[href*="blob.vercel-storage.com"]')).toHaveCount(0);
  // The picker offers what the questionnaire kind takes.
  await expect(picker).toHaveAttribute("accept", UPLOAD_KINDS.questionnaire.contentTypes.join(","));

  // A name over 200 characters, with "?", "#" and "%" in it, is stored as its
  // safe name: the last 200 characters, none of those three in the path.
  const long = `${"a".repeat(239)} 100%?#.png`;
  expect(long).toHaveLength(250);
  const safe = safeName(long);
  expect(safe).toBe(`${"a".repeat(189)} 100---.png`);
  expect(safe).toHaveLength(200);
  const askedLong = nextTokenRequest(page);
  await picker.setInputFiles({ name: long, mimeType: "image/png", buffer: Buffer.from("e2e long name") });
  const { pathname: longPath } = await askedLong;
  expect(longPath).toMatch(new RegExp(`^questionnaires/maternity/\\d+-${safe.replace(".", "\\.")}$`));
  await expect(page.getByRole("status").filter({ hasText: "Uploaded 1 file." })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: safe })).toBeVisible();
  expect(uploads.map((u) => u.access)).toEqual(["private", "private"]);

  // The answers carry both files by their stored names, and the submit check
  // takes them as this form's own uploads.
  await advanceToLastSection(page);
  await satisfyVisible(page);
  const submitted = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/questionnaire" && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Submit questionnaire" }).click();
  const res = await submitted;
  expect(res.status(), await res.text()).toBe(200);
  const answers = (res.request().postDataJSON() as { answers: Record<string, string> }).answers;
  const sent = parseFiles(answers.inspirationFiles);
  expect(sent.map((f) => f.name)).toEqual(["mood board.png", safe]);
  expect(sent.map((f) => f.url)).toEqual(uploads.map((u) => u.url));
});

test("upload: a file field is never filled in from the page's address", async ({ page }) => {
  const planted = `https://${BLOB_STORE_HOST}/portal/contract-abc.pdf`;
  await toFileField(page, {
    inspirationFiles: JSON.stringify([{ url: planted, name: "planted.pdf", size: 1 }]),
  });
  // The rest of the address still prefilled the form, which is how the walk
  // reached this section; the file field starts empty.
  await expect(page.getByText("planted.pdf")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "remove" })).toHaveCount(0);
});

test("upload: the admin Links tab uploads a file to the project, which opens through the file route", async ({
  adminRequest,
  adminPage,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "Upload button");
  const uploads = await answerBlobUploads(adminPage);
  await adminPage.goto(`/admin/projects/${p.id}?tab=links`);
  const links = adminPage.locator("#links");
  const picker = links.locator('input[type="file"]');
  await expect(picker).toHaveAttribute("accept", UPLOAD_KINDS.project.contentTypes.join(","));

  // A name past the 200 characters a label allows, with characters a stored
  // path can't keep: it is stored and linked under its safe name.
  const long = `${"a".repeat(239)} 100%?#.pdf`;
  const safe = safeName(long);
  const asked = nextTokenRequest(adminPage);
  await picker.setInputFiles({ name: long, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 e2e") });
  const { pathname, token } = await asked;
  expect(pathname).toBe(`portal/${p.id}/${safe}`);
  expect(pathname).not.toMatch(/[?#%]/);
  expectPlainToken(token, pathname);
  expect(token.maximumSizeInBytes).toBe(15 * MB);

  await expect(links.getByRole("status").filter({ hasText: "Uploaded." })).toBeVisible();
  expect(uploads.map((u) => u.pathname)).toEqual([pathname]);
  expect(uploads[0].authorization).toMatch(/^Bearer vercel_blob_client_store_/);
  expect(uploads[0].access).toBe("private");
  // It's stored in the project's folder, with Blob's random part before the
  // extension.
  const stored = uploads[0].url!;
  expect(decodeURIComponent(new URL(stored).pathname)).toMatch(new RegExp(`^/portal/${p.id}/.+-[A-Za-z0-9]{30}\\.pdf$`));
  // The file is linked through the file route, never at its stored address,
  // and opens there for the owner with the bytes that were posted.
  const href = `/files/${p.id}/${fileKey(stored)}`;
  await expect(links.getByRole("link", { name: safe })).toHaveAttribute("href", href);
  await expect(links.locator('a[href*="blob.vercel-storage.com"]')).toHaveCount(0);
  const opened = await adminPage.request.get(href, { maxRedirects: 0 });
  expect(opened.status()).toBe(200);
  expect(opened.headers()["content-type"]).toBe("application/pdf");
  expect((await opened.body()).toString()).toBe("%PDF-1.4 e2e");
});

const TOO_BIG = "That file is over 15 MB. Choose a smaller one.";
const WRONG_TYPE = "That file type can't be uploaded. Use a photo or a PDF.";
const NOT_UPLOADED =
  "Upload failed. Try again. If it keeps failing, open this page in another tab to check you're still signed in.";
const WORD_FILE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

// A file too big or of the wrong type is refused in its own words with nothing
// sent. One the browser gives no type is sent, and goes up or is refused by
// storage, in the words for the wrong type.
async function expectRefusals(page: Page, box: Locator, done: string, projectId: string) {
  const asked: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === UPLOAD_ROUTE) asked.push(r.url());
  });
  const uploads = await answerBlobUploads(page);
  const picker = box.locator('input[type="file"]');
  const alert = box.getByRole("alert");
  const uploaded = box.getByRole("status").filter({ hasText: done });

  await pickRefused(box, { name: "scan.pdf", type: "application/pdf", bytes: 16 * MB }, TOO_BIG);
  // The picker is emptied, so the same file can be picked again, and the same
  // words come back as a new line, which a screen reader reads out again.
  await expect(picker).toHaveValue("");
  const first = await alert.elementHandle();
  await pickRefused(box, { name: "scan.pdf", type: "application/pdf", bytes: 16 * MB }, TOO_BIG);
  await expect.poll(() => first?.evaluate((el) => el.isConnected)).toBe(false);
  await expect(alert).toHaveText(TOO_BIG);
  await pickRefused(box, { name: "timeline.docx", type: WORD_FILE }, WRONG_TYPE);
  expect(asked).toEqual([]);

  await pick(picker, { name: "venue.heic", type: "" });
  await expect(uploaded).toBeVisible();
  await expect(alert).toHaveCount(0);
  await pick(picker, { name: "notes.pages", type: "" });
  await expect(alert).toHaveText(WRONG_TYPE);
  await expect(uploaded).toHaveCount(0);
  expect(asked).toHaveLength(2);
  expect(uploads.map((u) => [u.pathname, u.url !== null])).toEqual([
    [`portal/${projectId}/venue.heic`, true],
    [`portal/${projectId}/notes.pages`, false],
  ]);
  const { documents } = (await readProject(projectId, "documents")) as { documents: { label: string }[] };
  expect(documents.map((d) => d.label)).toEqual(["venue.heic"]);
}

test("upload: in the portal, a file that can't go up says why, and one with no type is left to storage", async ({
  adminRequest,
  portalPage,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  test.slow();
  const p = await newProject(adminRequest, "Upload words portal");
  const page = await portalPage(p.email);
  await page.goto(`/portal/projects/${p.id}`);
  // It asks what the file is before it opens the picker.
  const box = shareRow(page);
  const press = async () => {
    const opened = page.waitForEvent("filechooser", { timeout: 2_000 }).then(() => true, () => false);
    await box.getByRole("button", { name: "Upload a document" }).click();
    return opened;
  };
  await expect(async () => {
    expect(await press()).toBe(false);
    await expect(box.getByRole("alert")).toHaveText("What is it?", { timeout: 1_000 });
  }).toPass();
  await box.getByLabel("What is it?").selectOption({ label: "Map or floor plan" });
  await expect(box.getByRole("alert")).toHaveCount(0);
  expect(await press()).toBe(true);
  await expectRefusals(page, box, "Uploaded!", p.id);
  // Under the kind that was chosen, and the next file is asked about afresh.
  const { documents } = (await readProject(p.id, "documents")) as { documents: { type: string }[] };
  expect(documents.map((d) => d.type)).toEqual(["map"]);
  await expect(box.getByLabel("What is it?")).toHaveValue("");
});

test("upload: on the admin Links tab, a file that can't go up says why, and one with no type is left to storage", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  test.slow();
  const p = await newProject(adminRequest, "Upload words admin");
  await page.goto(`/admin/projects/${p.id}?tab=links`);
  await expectRefusals(page, page.locator("#links"), "Uploaded.", p.id);
});

test("upload: a partner removed while the page is open is told where to look, never to reload, and nothing is stored", async ({
  adminRequest,
  portalPage,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const partner = stampedAddress("upload open page");
  const p = await newProject(adminRequest, "Upload open page", { partner: { email: partner, name: "Sam Lane" } });
  const page = await portalPage(partner);
  await answerBlobUploads(page);
  await page.goto(`/portal/projects/${p.id}`);
  const box = shareRow(page);
  await expect(box).toBeVisible();
  await patchProject(p.id, { partner_email: null });
  await pickRefused(box, { name: "floor-plan.pdf", type: "application/pdf" }, NOT_UPLOADED);
  expect(await fakes.blobs()).toEqual([]);
});

test("upload: the admin says the same when the session has ended, and names a project deleted meanwhile", async ({
  adminRequest,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  test.slow();
  const p = await newProject(adminRequest, "Upload gone");
  await answerBlobUploads(page);
  await page.goto(`/admin/projects/${p.id}?tab=links`);
  const links = page.locator("#links");
  const file = { name: "floor-plan.pdf", type: "application/pdf" };

  const cookies = await page.context().cookies();
  await page.context().clearCookies();
  await pickRefused(links, file, NOT_UPLOADED);
  expect(await fakes.blobs()).toEqual([]);
  await page.context().addCookies(cookies);

  // The owner's token isn't tied to the project, so the file is stored, and
  // linking it is what fails.
  const gone = await adminRequest.post("/api/admin/delete-project", { data: { projectId: p.id } });
  expect(gone.status()).toBe(200);
  await pick(links.locator('input[type="file"]'), file);
  await expect(links.getByRole("alert")).toHaveText("That project wasn't found.");
  await expect(links.getByRole("status")).toHaveCount(0);
  expect((await fakes.blobs()).map((b) => b.pathname)).toEqual([
    expect.stringMatching(new RegExp(`^portal/${p.id}/floor-plan-[A-Za-z0-9]{30}\\.pdf$`)),
  ]);
});

test("upload: a file that didn't go up is kept, and Try again beside the line sends it, in the portal and on the Links tab", async ({
  adminRequest,
  // Signed in both ways: the two fixtures share one page.
  adminPage: page,
  portalPage,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  test.slow();
  const p = await newProject(adminRequest, "Upload again");
  await portalPage(p.email);
  const uploads = await answerBlobUploads(page);
  const file = { name: "floor-plan.pdf", type: "application/pdf" };

  for (const { path, box, name, done, choose } of [
    {
      path: `/portal/projects/${p.id}`,
      box: shareRow(page),
      name: "Upload a document",
      done: "Uploaded!",
      choose: async (box: Locator) => void (await box.getByLabel("What is it?").selectOption("timeline")),
    },
    { path: `/admin/projects/${p.id}?tab=links`, box: page.locator("#links"), name: "Upload a file instead", done: "Uploaded.", choose: async () => {} },
  ]) {
    uploads.length = 0;
    await page.goto(path);
    await page.route(`**${UPLOAD_ROUTE}`, (route) => route.fulfill({ status: 500, json: {} }));
    await choose(box);
    const again = box.getByRole("button", { name: "Try again", exact: true });
    await expect(again).toHaveCount(0);
    await pickRefused(box, file, NOT_UPLOADED);
    // It fails once more, and is offered once more, to a keyboard too.
    await again.press("Enter");
    await expect(again).toBeFocused();
    await expect(box.getByRole("alert")).toHaveText(NOT_UPLOADED);
    // One refused for what it is can't be sent again.
    await pickRefused(box, { name: "timeline.docx", type: WORD_FILE }, WRONG_TYPE);
    await expect(again).toHaveCount(0);

    // The files of the uploader itself can't be had, which Sentry hears of. It
    // comes with the first upload, so the page is opened afresh.
    await page.unroute(`**${UPLOAD_ROUTE}`);
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await choose(box);
    const reports = await reportsOf(page);
    const allow = await refuseFiles(page);
    await pick(box.locator('input[type="file"]'), file);
    await expect(box.getByRole("alert")).toHaveText(NOT_UPLOADED);
    expect(await reports()).toEqual([{ level: "warning", tags: { boundary: "uploader" } }]);
    await allow();
    await again.click();
    await expect(box.getByRole("status").filter({ hasText: done })).toBeVisible();
    await expect(again).toHaveCount(0);
    await expect(box.getByRole("button", { name, exact: true })).toBeFocused();
    expect(uploads.map((u) => u.pathname), path).toEqual([`portal/${p.id}/floor-plan.pdf`]);
    expect(await reports()).toHaveLength(1);
  }
  const { documents } = (await readProject(p.id, "documents")) as { documents: { label: string; type: string }[] };
  expect(documents.map((d) => d.label)).toEqual(["floor-plan.pdf", "floor-plan.pdf"]);
});

test("upload: the kind can be put right after an upload fails, and Try again sends the same file under the new one, in the portal and on the Links tab", async ({
  adminRequest,
  // Signed in both ways: the two fixtures share one page.
  adminPage: page,
  portalPage,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  test.slow();
  const p = await newProject(adminRequest, "Upload other kind");
  await portalPage(p.email);
  const uploads = await answerBlobUploads(page);
  const file = { name: "floor-plan.pdf", type: "application/pdf" };

  for (const { path, box, label, first, done } of [
    { path: `/portal/projects/${p.id}`, box: shareRow(page), label: "What is it?", first: "timeline", done: "Uploaded!" },
    { path: `/admin/projects/${p.id}?tab=links`, box: page.locator("#links"), label: "Kind", first: "contract", done: "Uploaded." },
  ]) {
    uploads.length = 0;
    await page.goto(path);
    await page.route(`**${UPLOAD_ROUTE}`, (route) => route.fulfill({ status: 500, json: {} }));
    const kind = box.getByLabel(label, { exact: true });
    const alert = box.getByRole("alert");
    const again = box.getByRole("button", { name: "Try again", exact: true });
    await kind.selectOption(first);
    await pickRefused(box, file, NOT_UPLOADED);
    if (label === "Kind") {
      // A film takes no file, so the line and its button wait for another kind.
      await kind.selectOption({ label: "Full film" });
      await expect(box.getByRole("button", { name: "Upload a file instead" })).toHaveCount(0);
      await expect(again).toHaveCount(0);
      await expect(alert).toHaveCount(0);
    }
    await kind.selectOption("map");
    await expect(alert).toHaveText(NOT_UPLOADED);
    await expect(again).toBeVisible();
    await page.unroute(`**${UPLOAD_ROUTE}`);
    await again.click();
    await expect(box.getByRole("status").filter({ hasText: done })).toBeVisible();
    await expect(alert).toHaveCount(0);
    expect(uploads.map((u) => u.pathname), path).toEqual([`portal/${p.id}/floor-plan.pdf`]);
  }
  const { documents } = (await readProject(p.id, "documents")) as { documents: { label: string; type: string }[] };
  expect(documents.map((d) => [d.label, d.type])).toEqual([
    ["floor-plan.pdf", "map"],
    ["floor-plan.pdf", "map"],
  ]);
});

test("upload: a file that's stored but couldn't be linked says why beside its button, and keeps the kind chosen and the name typed", async ({
  adminRequest,
  // Signed in both ways: the two fixtures share one page.
  adminPage: page,
  portalPage,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  test.slow();
  const p = await newProject(adminRequest, "Upload not linked");
  await portalPage(p.email);
  const UNSURE = "tell whether that went through. Open this page in another tab to check before trying again.";
  const SIGNED_OUT = "You're signed out. Sign in again in another tab, then try again.";
  const file = { name: "floor-plan.pdf", type: "application/pdf" };
  await answerBlobUploads(page);

  for (const { path, box, api, lines, pick, kept } of [
    {
      path: `/portal/projects/${p.id}`,
      box: shareRow(page),
      api: "**/api/portal/attach-document",
      lines: [NOT_UPLOADED, SIGNED_OUT, `I couldn't ${UNSURE}`],
      pick: async (box: Locator) => void (await box.getByLabel("What is it?").selectOption("timeline")),
      kept: async (box: Locator) => expect(box.getByLabel("What is it?")).toHaveValue("timeline"),
    },
    {
      path: `/admin/projects/${p.id}?tab=links`,
      box: page.locator("#links"),
      api: "**/api/admin/update",
      // The hub's route lists a file before it moves the project on, so one
      // that failed may have listed it.
      lines: [
        `Couldn't ${UNSURE} What you typed is still here.`,
        `${SIGNED_OUT} What you typed is still here.`,
        `Couldn't ${UNSURE} What you typed is still here.`,
      ],
      pick: async (box: Locator) => box.getByLabel("Shown as (optional)").fill("Floor plan"),
      kept: async (box: Locator) => expect(box.getByLabel("Shown as (optional)")).toHaveValue("Floor plan"),
    },
  ]) {
    await page.goto(path);
    let answer: { status: number; json: unknown } | null = null;
    await page.route(api, (route) => (answer ? route.fulfill(answer) : route.abort()));
    await pick(box);
    for (const [i, given] of [
      { status: 500, json: { error: "An internal detail" } },
      { status: 401, json: { error: "Not signed in." } },
      null,
    ].entries()) {
      answer = given;
      await pickRefused(box, file, lines[i]);
      await kept(box);
      // Pressing it again opens the picker as before.
      await expect(box.getByRole("button", { name: /^Upload a/ })).toBeEnabled();
    }
  }
  expect((await readProject(p.id, "documents")).documents ?? []).toEqual([]);
});

test.describe("the upload rules", () => {
  const host = BLOB_STORE_HOST;

  test("each kind has its own types, size, audience and bucket", () => {
    const { project, questionnaire } = UPLOAD_KINDS;
    expect(project.contentTypes).not.toContain("image/gif");
    expect(project.contentTypes).toContain("application/pdf");
    expect(project.maxBytes).toBe(15 * MB);
    expect(project.who).toBe("signed-in");
    expect(project.rateLimit).toEqual({ key: "upload:project", max: 20, windowMs: 10 * 60 * 1000 });
    expect(questionnaire.contentTypes).toEqual([...project.contentTypes, "image/gif"]);
    expect(questionnaire.maxBytes).toBe(10 * MB);
    expect(questionnaire.who).toBe("anyone");
    expect(questionnaire.rateLimit).toEqual({ key: "upload:questionnaire", max: 20, windowMs: 10 * 60 * 1000 });
  });

  test("a path belongs to a kind only in its exact shape", () => {
    expect(uploadKindFor(PROJECT_PATH)?.name).toBe("project");
    expect(uploadProjectId(PROJECT_PATH)).toBe(NO_PROJECT);
    expect(uploadKindFor(`portal/${NO_PROJECT}/${"a".repeat(200)}`)?.name).toBe("project");
    expect(uploadKindFor("questionnaires/weddings/1700000000000-plan.pdf")?.name).toBe("questionnaire");
    for (const path of [
      "client-plans/x.pdf",
      "wedding-films/x.mp4",
      "portal/floor-plan.pdf",
      "portal/a/b.pdf",
      "portal/",
      `portal/${NO_PROJECT}`,
      `portal/${NO_PROJECT}/`,
      `portal/${NO_PROJECT}/.`,
      `portal/${NO_PROJECT}/..`,
      `portal/${NO_PROJECT}//b.pdf`,
      `portal/${NO_PROJECT}/a/b.pdf`,
      `portal/${NO_PROJECT}/a\\b.pdf`,
      `portal/${NO_PROJECT}/${"a".repeat(201)}`,
      `portal/${NO_PROJECT.toUpperCase()}/b.pdf`,
      `portal/${NO_PROJECT}0/b.pdf`,
      `/portal/${NO_PROJECT}/b.pdf`,
      "questionnaires/Weddings/1700000000000-plan.pdf",
      "questionnaires/weddings/plan.pdf",
      "questionnaires/weddings/1700000000000-a/b.pdf",
      `questionnaires/${"a".repeat(61)}/1700000000000-plan.pdf`,
      "/portal/x.pdf",
      "x.pdf",
    ]) {
      expect(uploadKindFor(path), path).toBeNull();
      expect(uploadProjectId(path), path).toBeNull();
    }
    // A questionnaire's upload is on no project.
    expect(uploadProjectId("questionnaires/weddings/1700000000000-plan.pdf")).toBeNull();
  });

  test("a project has one folder, whatever case its id is written in", () => {
    expect(projectUploadFolder(NO_PROJECT)).toBe(`portal/${NO_PROJECT}/`);
    expect(projectUploadFolder(NO_PROJECT.toUpperCase())).toBe(`portal/${NO_PROJECT}/`);
    expect(projectUploadPath(NO_PROJECT.toUpperCase(), "a/b.pdf")).toBe(`portal/${NO_PROJECT}/a-b.pdf`);
  });

  test("an address is in a project's folder only as Blob writes it", () => {
    const inFolder = (url: string) => isProjectFile(url, host, [projectUploadFolder(NO_PROJECT)]);
    expect(inFolder(`https://${host}/portal/${NO_PROJECT}/x.pdf`)).toBe(true);
    const another = NO_PROJECT.replace(/6$/, "7");
    for (const path of [
      "portal/x.pdf",
      `portal/${another}/x.pdf`,
      `portal/${NO_PROJECT}`,
      `portal/${NO_PROJECT}/`,
      `portal/${NO_PROJECT}-x.pdf`,
      `portal/${NO_PROJECT}/../${another}/x.pdf`,
      `portal/${NO_PROJECT}/%2e%2e/${another}/x.pdf`,
      `portal/${NO_PROJECT}/..%2F${another}%2Fx.pdf`,
      `portal/${NO_PROJECT.toUpperCase()}/x.pdf`,
      `client-plans/${NO_PROJECT}/x.pdf`,
    ]) {
      expect(inFolder(`https://${host}/${path}`), path).toBe(false);
    }
  });

  test("a picked file is refused by its type, then its size, and one with no type is sent", () => {
    const pdf = "application/pdf";
    expect(projectFileRefusal({ type: pdf, size: 15 * MB })).toBeNull();
    expect(projectFileRefusal({ type: pdf, size: 15 * MB + 1 })).toBe(TOO_BIG);
    expect(projectFileRefusal({ type: "", size: 15 * MB })).toBeNull();
    expect(projectFileRefusal({ type: "", size: 16 * MB })).toBe(TOO_BIG);
    for (const type of UPLOAD_KINDS.project.contentTypes) {
      expect(projectFileRefusal({ type, size: 1 }), type).toBeNull();
    }
    for (const type of [WORD_FILE, "image/gif", "text/html", "video/mp4"]) {
      expect(projectFileRefusal({ type, size: 1 }), type).toBe(WRONG_TYPE);
      expect(projectFileRefusal({ type, size: 16 * MB }), type).toBe(WRONG_TYPE);
    }
  });

  test("storage's refusal of a type is told apart by the Blob library's own message", () => {
    expect(uploadFailureWords(new BlobContentTypeNotAllowedError('"contentType" text/plain is not allowed'))).toBe(WRONG_TYPE);
    for (const err of [new BlobAccessError(), new Error("attach failed"), new TypeError("Failed to fetch"), "no", undefined]) {
      expect(uploadFailureWords(err), String(err)).toBe(NOT_UPLOADED);
    }
  });

  test("a file name is made safe for one path segment", () => {
    expect(safeName("plan.pdf")).toBe("plan.pdf");
    expect(safeName("a/b\\c.pdf")).toBe("a-b-c.pdf");
    expect(safeName("tab\there\u0000.pdf")).toBe("tab-here-.pdf");
    // Blob may answer "?", "#" and "%" unencoded, and a stored file's address
    // has no query or fragment.
    expect(safeName("plan?v=2#top 100%.pdf")).toBe("plan-v=2-top 100-.pdf");
    expect(safeName("%66loor.pdf")).toBe("-66loor.pdf");
    for (const name of ["", ".", ".."]) expect(safeName(name), name).toBe("file");
    // The last 200 UTF-16 units stay, so the extension survives.
    const long = `${"a".repeat(296)}.pdf`;
    expect(safeName(long)).toBe(long.slice(-200));
    const emoji = "📷".repeat(150);
    expect(safeName(emoji)).toBe("📷".repeat(100));
    // A cut through a surrogate pair drops the half character it leaves.
    expect(safeName(`${"📷".repeat(150)}a`)).toBe(`${"📷".repeat(99)}a`);
  });

  test("every built path belongs to its own kind", () => {
    const awkward = [
      "",
      ".",
      "..",
      "a/b\\c.pdf",
      "bad\u0007name.png",
      "a".repeat(300),
      "📷".repeat(150),
      "plan.pdf",
      "what?.pdf",
      "#1 pick.png",
      "50% off.jpg",
      "?#%",
      `${"a".repeat(250)}?.pdf`,
    ];
    const slugs = Object.keys(QUESTIONNAIRES);
    expect(slugs.length).toBeGreaterThan(0);
    for (const name of awkward) {
      const upload = projectUploadPath(NO_PROJECT, name);
      expect(uploadKindFor(upload)?.name, name).toBe("project");
      expect(uploadProjectId(upload), name).toBe(NO_PROJECT);
      expect(upload, name).not.toMatch(/[?#%]/);
      // Stored at that path, the address is one of the site's own files, in
      // the project's folder.
      expect(isProjectFile(`https://${BLOB_STORE_HOST}/${upload}`, BLOB_STORE_HOST), name).toBe(true);
      expect(
        isProjectFile(`https://${BLOB_STORE_HOST}/${upload}`, BLOB_STORE_HOST, [projectUploadFolder(NO_PROJECT)]),
        name,
      ).toBe(true);
      for (const slug of slugs) {
        const path = questionnaireUploadPath(slug, name, Date.now());
        expect(uploadKindFor(path)?.name, path).toBe("questionnaire");
        expect(path, path).not.toMatch(/[?#%]/);
        expect(isProjectFile(`https://${BLOB_STORE_HOST}/${path}`, BLOB_STORE_HOST, [`questionnaires/${slug}/`]), path).toBe(true);
      }
    }
  });

  test("a project file is a portal/ or client-plans/ address in the site's own store", () => {
    expect(PROJECT_FILE_PREFIXES).toEqual(["portal/", "client-plans/"]);
    // In a project's folder, or with none as older uploads are.
    expect(isProjectFile(`https://${host}/portal/${NO_PROJECT}/x.pdf`, host)).toBe(true);
    expect(isProjectFile(`https://${host}/portal/x.pdf`, host)).toBe(true);
    expect(isProjectFile(`https://${host}/client-plans/wedding-day-plan-abc.pdf`, host)).toBe(true);
    // Hosts compare as a parsed address has them, lower-cased.
    expect(isProjectFile(`https://STORE.private.blob.vercel-storage.com/portal/x.pdf`, host)).toBe(true);
    for (const url of [
      `http://${host}/portal/x.pdf`,
      `https://${host}/portal/x.pdf?download=1`,
      `https://${host}/portal/x.pdf#page=2`,
      `https://${host}/portal/x.pdf?`,
      `https://${host}/portal/`,
      // Spellings no stored file has: a doubled or trailing "/", a segment
      // that decodes to a separator, a malformed escape.
      `https://${host}/portal//x.pdf`,
      `https://${host}/portal/x.pdf/`,
      `https://${host}/portal/..%2Fx.pdf`,
      `https://${host}/portal/..%5Cx.pdf`,
      `https://${host}/portal/%2Fx.pdf`,
      `https://${host}/portal/%E0%A4%A.pdf`,
      `https://${host}/questionnaires/weddings/1-x.pdf`,
      `https://${host}/wedding-films/x.mp4`,
      `https://${host}:8443/portal/x.pdf`,
      `https://user@${host}/portal/x.pdf`,
      "https://other.private.blob.vercel-storage.com/portal/x.pdf",
      "https://store.public.blob.vercel-storage.com/portal/x.pdf",
      "https://example.com/portal/x.pdf",
      "not an address",
    ]) {
      expect(isProjectFile(url, host), url).toBe(false);
    }
    expect(isProjectFile(`https://${host}/portal/x.pdf`, null)).toBe(false);
    expect(isProjectFile(`https://${host}/client-plans/x.pdf`, host, ["portal/"])).toBe(false);
  });

  test("a file's address is stored as its origin and path", () => {
    expect(canonicalFileUrl(`https://${host}/portal/x.pdf?download=1`)).toBe(`https://${host}/portal/x.pdf`);
    expect(canonicalFileUrl(`https://${host}/portal/x.pdf#page=2`)).toBe(`https://${host}/portal/x.pdf`);
    expect(canonicalFileUrl(`https://${host}/portal/a b.pdf`)).toBe(`https://${host}/portal/a%20b.pdf`);
    expect(canonicalFileUrl("/api/upload?x=1")).toBe("/api/upload");
    // One spelling for a file, however its path was percent-encoded.
    expect(normalFileUrl(`https://${host}/portal/%66loor%20plan.pdf?download=1`)).toBe(`https://${host}/portal/floor%20plan.pdf`);
    expect(normalFileUrl(`https://${host}/portal/a+b@c.pdf`)).toBe(`https://${host}/portal/a%2Bb%40c.pdf`);
    expect(normalFileUrl(`https://${host}/portal/%E0%A4%A.pdf`)).toBe(`https://${host}/portal/%E0%A4%A.pdf`);
    const pasted = `https://${host}/portal/x.pdf?download=1`;
    expect(isProjectFile(canonicalFileUrl(pasted), host)).toBe(true);
  });

  test("the store host comes from the token, the way Blob builds a private store's addresses", () => {
    expect(storeHostFromToken(BLOB_TOKEN)).toBe(BLOB_STORE_HOST);
    expect(storeHostFromToken(BLOB_TOKEN)).toBe("store.private.blob.vercel-storage.com");
    expect(storeHostFromToken("vercel_blob_rw_AbC123xYz_secret")).toBe("abc123xyz.private.blob.vercel-storage.com");
    for (const token of [undefined, null, "", "  ", "vercel_blob_rw", "vercel_blob_rw__secret"]) {
      expect(storeHostFromToken(token), String(token)).toBeNull();
    }
  });

  test("with no token, any private Blob store's address is recognized as one", () => {
    expect(storeHostOf(`https://${host}/portal/x.pdf`)).toBe(host);
    expect(storeHostOf("https://Other.private.blob.vercel-storage.com/portal/x.pdf")).toBe(
      "other.private.blob.vercel-storage.com",
    );
    for (const url of [
      "https://private.blob.vercel-storage.com/portal/x.pdf",
      "https://.private.blob.vercel-storage.com/portal/x.pdf",
      "https://store.public.blob.vercel-storage.com/portal/x.pdf",
      "https://store.blob.vercel-storage.com/portal/x.pdf",
      "https://example.com/portal/x.pdf",
      "not an address",
    ]) {
      expect(storeHostOf(url), url).toBeNull();
    }
  });
});
