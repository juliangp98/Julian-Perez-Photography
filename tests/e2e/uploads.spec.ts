import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect, hasTestStore, type Fakes } from "./support/fixtures";
import { BLOB_STORE_HOST, BLOB_TOKEN, getPayloadFromClientToken } from "./support/blob";
import { advanceToLastSection, satisfyVisible } from "./support/questionnaire";
import { newProject } from "./support/test-store";
import {
  PROJECT_FILE_PREFIXES,
  UPLOAD_KINDS,
  UPLOAD_ROUTE,
  canonicalFileUrl,
  fileKey,
  normalFileUrl,
  isProjectFile,
  projectUploadPath,
  questionnaireUploadPath,
  safeName,
  storeHostFromToken,
  storeHostOf,
  uploadKindFor,
} from "../../src/lib/uploads";
import { QUESTIONNAIRES, parseFiles } from "../../src/lib/questionnaires";

// The one upload-token route, /api/upload. The path picks the kind: a
// questionnaire's file field (anyone on the site's own pages) or a project's
// file (a signed-in client, or the owner from the admin). Tokens are read by
// decoding them, as Vercel would. Two browser tests upload a file through the
// real controls, with Vercel's PUT answered in the page: each upload asks for
// private access, a questionnaire's list names its files without linking them,
// and the admin's file opens through the file route. A questionnaire page
// never prefills a file field from its address. The upload rules themselves
// (src/lib/uploads.ts) are checked without a server at the end.

const MB = 1024 * 1024;
const PROJECT_PATH = "portal/floor-plan.pdf";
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
    "portal/a/b.pdf",
    "portal/..",
    "portal/a\\b.pdf",
    `portal/${"a".repeat(201)}`,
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

test("upload: a project's file needs a signed-in client or the owner", async ({ request, baseURL }) => {
  const res = await askForToken(request, PROJECT_PATH, { origin: siteOrigin(baseURL) });
  expect(res.status()).toBe(401);
  expect(await res.json()).toEqual({ error: "Not signed in." });
});

test("upload: the owner gets a project token, 15 MB, no gif", async ({ adminRequest, baseURL }) => {
  const token = await tokenOf(await askForToken(adminRequest, PROJECT_PATH, { origin: siteOrigin(baseURL) }));
  expectPlainToken(token, PROJECT_PATH);
  expect(token.maximumSizeInBytes).toBe(15 * MB);
  expect(token.allowedContentTypes).toEqual(UPLOAD_KINDS.project.contentTypes);
  expect(token.allowedContentTypes).not.toContain("image/gif");
});

test("upload: a client gets a project token too", async ({ adminRequest, portalPage, baseURL }) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const p = await newProject(adminRequest, "Upload client");
  // A context of its own, so the owner's session can't be what passes.
  const client = (await portalPage(p.email)).request;
  const token = await tokenOf(await askForToken(client, PROJECT_PATH, { origin: siteOrigin(baseURL) }));
  expectPlainToken(token, PROJECT_PATH);
  expect(token.maximumSizeInBytes).toBe(15 * MB);
  expect(token.allowedContentTypes).not.toContain("image/gif");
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

// Answers the browser's upload to Vercel Blob in the page, the way Blob does:
// the stored file's address in the site's private store, with a random suffix
// before the extension. The file goes into the Blob stand-in with the bytes and
// type the browser sent, so it opens afterwards. Records each upload's path,
// authorization and access.
async function answerBlobUploads(page: Page, fakes: Fakes) {
  const uploads: { pathname: string; authorization: string; access: string; url: string }[] = [];
  await page.route(
    (url) => url.searchParams.has("pathname") && /\/blob\/?$/.test(url.pathname),
    async (route) => {
      const request = route.request();
      const headers = await request.allHeaders();
      const pathname = new URL(request.url()).searchParams.get("pathname") ?? "";
      const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      const stored = pathname.replace(/(\.[^./]*)?$/, `-${suffix}$1`);
      const url = new URL(stored, `https://${BLOB_STORE_HOST}`).href;
      // The type an upload names, else the one the browser sent the file as,
      // where Blob would work it out from the name.
      const contentType = headers["x-content-type"] ?? headers["content-type"] ?? "application/octet-stream";
      uploads.push({
        pathname,
        authorization: headers["authorization"] ?? "",
        access: headers["x-vercel-blob-access"] ?? "",
        url,
      });
      const body = (request.postDataBuffer() ?? Buffer.alloc(0)).toString("base64");
      await fakes.seedBlob({ url, body, contentType });
      await route.fulfill({
        status: 200,
        headers: { "access-control-allow-origin": "*" },
        json: {
          url,
          downloadUrl: `${url}?download=1`,
          pathname: stored,
          contentType,
          contentDisposition: "inline",
          etag: `"${suffix}"`,
        },
      });
    },
  );
  return uploads;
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

test("upload: a questionnaire's file field uploads through the route", async ({ page, fakes }) => {
  test.slow();
  const uploads = await answerBlobUploads(page, fakes);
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
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const p = await newProject(adminRequest, "Upload button");
  const uploads = await answerBlobUploads(adminPage, fakes);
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
  expect(pathname).toBe(projectUploadPath(long));
  expect(pathname).not.toMatch(/[?#%]/);
  expectPlainToken(token, pathname);
  expect(token.maximumSizeInBytes).toBe(15 * MB);

  await expect(links.getByRole("status").filter({ hasText: "Uploaded." })).toBeVisible();
  expect(uploads.map((u) => u.pathname)).toEqual([pathname]);
  expect(uploads[0].authorization).toMatch(/^Bearer vercel_blob_client_store_/);
  expect(uploads[0].access).toBe("private");
  // The file is linked through the file route, never at its stored address,
  // and opens there for the owner with the bytes that were posted.
  const href = `/files/${p.id}/${fileKey(uploads[0].url)}`;
  await expect(links.getByRole("link", { name: safe })).toHaveAttribute("href", href);
  await expect(links.locator('a[href*="blob.vercel-storage.com"]')).toHaveCount(0);
  const opened = await adminPage.request.get(href, { maxRedirects: 0 });
  expect(opened.status()).toBe(200);
  expect(opened.headers()["content-type"]).toBe("application/pdf");
  expect((await opened.body()).toString()).toBe("%PDF-1.4 e2e");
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
    expect(uploadKindFor("portal/floor-plan.pdf")?.name).toBe("project");
    expect(uploadKindFor(`portal/${"a".repeat(200)}`)?.name).toBe("project");
    expect(uploadKindFor("questionnaires/weddings/1700000000000-plan.pdf")?.name).toBe("questionnaire");
    for (const path of [
      "client-plans/x.pdf",
      "wedding-films/x.mp4",
      "portal/a/b.pdf",
      "portal/.",
      "portal/..",
      "portal/",
      "portal/a\\b.pdf",
      `portal/${"a".repeat(201)}`,
      "questionnaires/Weddings/1700000000000-plan.pdf",
      "questionnaires/weddings/plan.pdf",
      "questionnaires/weddings/1700000000000-a/b.pdf",
      `questionnaires/${"a".repeat(61)}/1700000000000-plan.pdf`,
      "/portal/x.pdf",
      "x.pdf",
    ]) {
      expect(uploadKindFor(path), path).toBeNull();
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
      expect(uploadKindFor(projectUploadPath(name))?.name, name).toBe("project");
      expect(projectUploadPath(name), name).not.toMatch(/[?#%]/);
      // Stored at that path, the address is one of the site's own files.
      expect(isProjectFile(`https://${BLOB_STORE_HOST}/${projectUploadPath(name)}`, BLOB_STORE_HOST), name).toBe(true);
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
