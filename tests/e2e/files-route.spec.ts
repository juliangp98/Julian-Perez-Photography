import type { APIRequestContext, APIResponse } from "@playwright/test";
import { test, expect, hasTestStore, magicLinkFor, ADMIN_EMAIL, type Fakes } from "./support/fixtures";
import { BLOB_STORE_HOST, uniqueFile } from "./support/blob";
import { newProject, patchProject, seedPeople, stampedAddress } from "./support/test-store";
import { ccTo, sentTo } from "./support/inbound";
import {
  SERVED_PREFIXES,
  UPLOAD_KINDS,
  fileHref,
  fileKey,
  isPrivateBlobUrl,
  projectUploadFolder,
} from "../../src/lib/uploads";
import {
  FALLBACK_TYPE,
  disposition,
  downloadName,
  heldPdfName,
  projectFiles,
  servedType,
} from "../../src/lib/project-files";
import { shootAnswers } from "../../src/lib/questionnaire-digest";

// The file route, /files/<projectId>/<key>: every stored file a page or email
// shows opens through it, since the Blob store is private. The rules it reads
// are checked first without a server: which addresses are private Blob files
// (isPrivateBlobUrl), the key that names one on its project (fileKey), the link
// a page builds (fileHref), the files a viewer may open (projectFiles), and the
// type and name each download is served with. Then the route itself: a signed-
// out visitor is sent to sign in, to the portal or the studio, and comes back
// to the file, and, over the test store, who opens which of a project's files,
// how each is served, and what a refusal says. The couple open the same
// files: the partner saved on a project as the client does, until they're
// taken off it; an address on its Cc list never signs in, so never opens one.
// Every file is seeded in the Blob stand-in at an address of its own.
//
// The route checks the owner's session first, and adminRequest and
// portalRequest share one cookie jar (as adminPage and portalPage share
// another), so the owner asks through adminRequest and anyone else through
// their own browser context, (await portalPage(email)).request. Every viewer
// that gets a file also gets a 404 in the same context, so a session that
// leaked from the owner would show.

const host = BLOB_STORE_HOST;
const OTHER_STORE = "other.private.blob.vercel-storage.com";
const PROJECT = "11111111-2222-4333-8444-555555555555";
const stored = (path: string, storeHost = host) => `https://${storeHost}/${path}`;
const files = (...urls: string[]) => JSON.stringify(urls.map((url, i) => ({ url, name: `answer-${i}.png`, size: 1 })));

test.describe("the file route's rules", () => {
  test("a private Blob address is https on a private store's host, with nothing after the path", () => {
    for (const url of [
      stored("portal/x.pdf"),
      stored("client-plans/wedding-day-plan-abc.pdf"),
      stored("questionnaires/weddings/1-x.png"),
      stored("portal/x.pdf", OTHER_STORE),
      "https://Other.PRIVATE.blob.vercel-storage.com/portal/x.pdf",
    ]) {
      expect(isPrivateBlobUrl(url), url).toBe(true);
    }
    for (const url of [
      `${stored("portal/x.pdf")}?download=1`,
      `${stored("portal/x.pdf")}?`,
      `${stored("portal/x.pdf")}#page=2`,
      stored("portal/x.pdf").replace("https://", "http://"),
      `https://user:pass@${host}/portal/x.pdf`,
      `https://${host}:8443/portal/x.pdf`,
      "https://private.blob.vercel-storage.com/portal/x.pdf",
      "https://store.public.blob.vercel-storage.com/portal/x.pdf",
      "https://abcd1234.public.blob.vercel-storage.com/wedding-films/alex-jordan.mp4",
      "https://store.blob.vercel-storage.com/portal/x.pdf",
      "https://square.link/u/abc123",
      "/files/x/0123456789abcdef",
      "not an address",
      "",
    ]) {
      expect(isPrivateBlobUrl(url), url).toBe(false);
    }
  });

  test("a file's key is 16 lower-case hex characters of FNV-1a over its address", () => {
    // The published FNV-1a 64-bit values.
    expect(fileKey("")).toBe("cbf29ce484222325");
    expect(fileKey("a")).toBe("af63dc4c8601ec8c");
    expect(fileKey("foobar")).toBe("85944171f73967e8");
    const url = stored("portal/floor-plan-abc123.pdf");
    expect(fileKey(url)).toBe(fileKey(url));
    // The address as stored: another spelling is another key.
    expect(fileKey(url)).not.toBe(fileKey(url.toUpperCase()));
    const keys = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const key = fileKey(stored(`portal/${i}-📷 plan.pdf`));
      expect(key).toMatch(/^[0-9a-f]{16}$/);
      keys.add(key);
    }
    expect(keys.size).toBe(500);
  });

  test("a page links a private Blob file through the route, and anything else as it is", () => {
    const url = stored("portal/contract-abc.pdf");
    expect(fileHref(PROJECT, url)).toBe(`/files/${PROJECT}/${fileKey(url)}`);
    expect(fileHref(PROJECT, url, "https://site.example")).toBe(`https://site.example/files/${PROJECT}/${fileKey(url)}`);
    // Another store's address still maps; the route serves only its own store's.
    const other = stored("portal/contract-abc.pdf", OTHER_STORE);
    expect(fileHref(PROJECT, other)).toBe(`/files/${PROJECT}/${fileKey(other)}`);
    for (const link of [
      "https://square.link/u/abc123",
      "https://example.pic-time.com/-gallery",
      "https://abcd1234.public.blob.vercel-storage.com/wedding-films/alex-jordan.mp4",
      `${url}?download=1`,
      `${url}#page=2`,
      "not an address",
    ]) {
      expect(fileHref(PROJECT, link), link).toBe(link);
      expect(fileHref(PROJECT, link, "https://site.example"), link).toBe(link);
    }
  });

  test("the served folders are the project's uploads, its plan PDFs and questionnaire uploads", () => {
    expect(SERVED_PREFIXES).toEqual(["portal/", "client-plans/", "questionnaires/"]);
  });

  test("a viewer's files: the stored links by label, then, for the owner and a second photographer, the answer files", () => {
    const upload = stored("portal/floor-plan-abc.pdf");
    const plan = stored("client-plans/wedding-day-plan-abc.pdf");
    const pasted = stored("questionnaires/weddings/1700000000000-pasted.png");
    const answer = stored("questionnaires/weddings/1700000000001-mood.png");
    const record = {
      serviceType: "weddings",
      documents: [
        { label: "Floor plan", type: "other", url: upload },
        { label: "Wedding Day Plan", type: "timeline", url: plan },
        { label: "Inspiration", type: "moodboard", url: pasted },
        { label: "Invoice", type: "invoice", url: "https://square.link/u/abc123" },
        { label: "Film", type: "other", url: "https://abcd1234.public.blob.vercel-storage.com/wedding-films/x.mp4" },
        { label: "Elsewhere", type: "other", url: stored("portal/x.pdf", OTHER_STORE) },
        { label: "Film folder", type: "other", url: stored("wedding-films/x.mp4") },
        { label: "With a query", type: "other", url: `${upload}?download=1` },
      ],
      questionnaireSnapshot: JSON.stringify({ fullName: "E2E", inspirationFiles: files(answer) }),
    };
    const docs = [
      { key: fileKey(upload), url: upload, name: "Floor plan" },
      { key: fileKey(plan), url: plan, name: "Wedding Day Plan" },
      { key: fileKey(pasted), url: pasted, name: "Inspiration" },
    ];
    // The client's own read: the links and files, never the answer files.
    expect(projectFiles(record, host, { answers: false })).toEqual(docs);
    // The owner's read adds the answer files, by their own names.
    expect(projectFiles(record, host, { answers: true })).toEqual([
      ...docs,
      { key: fileKey(answer), url: answer, name: "answer-0.png" },
    ]);
    // With no store to pin, nothing is served.
    expect(projectFiles(record, null, { answers: true })).toEqual([]);
    // A link's key finds its file.
    const key = fileHref(PROJECT, plan).split("/").at(-1);
    expect(projectFiles(record, host, { answers: false }).find((f) => f.key === key)?.url).toBe(plan);
  });

  test("a second photographer's read serves the answers they are shown", () => {
    const timeline = stored("portal/timeline-abc.pdf");
    const answer = stored("questionnaires/weddings/1700000000001-mood.png");
    const snapshot = JSON.stringify({ package: "Gold", inspirationFiles: files(answer) });
    // Their read, as getProjectForViewer narrows it: only their kinds of links,
    // and the answers about the shoot.
    const record = {
      serviceType: "weddings",
      documents: [{ label: "Timeline", type: "timeline", url: timeline }],
      questionnaireSnapshot: shootAnswers("weddings", snapshot),
    };
    expect(projectFiles(record, host, { answers: true })).toEqual([
      { key: fileKey(timeline), url: timeline, name: "Timeline" },
      { key: fileKey(answer), url: answer, name: "answer-0.png" },
    ]);
  });

  test("answer files open only from questionnaires/ in the site's own store, extras included", () => {
    const own = stored("questionnaires/weddings/1700000000001-mood.png");
    const seeded = stored("portal/contract-abc.pdf");
    const plan = stored("client-plans/wedding-day-plan-abc.pdf");
    const elsewhere = stored("questionnaires/weddings/1-x.png", OTHER_STORE);
    // A weddings snapshot on a films project: its inspirationFiles is a key the
    // films questionnaire doesn't declare.
    const record = {
      serviceType: "wedding-films",
      documents: [],
      questionnaireSnapshot: JSON.stringify({
        inspirationFiles: files(own, seeded, plan, elsewhere, `${own}?download=1`),
      }),
    };
    expect(projectFiles(record, host, { answers: true })).toEqual([
      { key: fileKey(own), url: own, name: "answer-0.png" },
    ]);
    // A portal/ address in the answers is never served from them.
    expect(projectFiles(record, host, { answers: true }).map((f) => f.key)).not.toContain(fileKey(seeded));
    // A project with no service reads every answer as an extra.
    expect(projectFiles({ ...record, serviceType: undefined }, host, { answers: true }).map((f) => f.url)).toEqual([own]);
    // A snapshot that isn't a JSON object has no answer files.
    for (const questionnaireSnapshot of ["not json", "[]", "null", JSON.stringify(files(own)), undefined]) {
      expect(projectFiles({ ...record, questionnaireSnapshot }, host, { answers: true }), String(questionnaireSnapshot)).toEqual([]);
    }
  });

  test("answers held for review add their plan PDF and their files, for the studio's read alone", () => {
    const plan = stored("client-plans/wedding-day-plan-abc.pdf");
    const heldPlan = stored("client-plans/wedding-films-plan-held.pdf");
    const own = stored("questionnaires/weddings/1700000000001-mood.png");
    const heldPhoto = stored("questionnaires/wedding-films/1700000000002-held.png");
    const record = {
      serviceType: "weddings",
      documents: [{ label: "Wedding Day Plan", type: "questionnaire-pdf", url: plan }],
      questionnaireSnapshot: JSON.stringify({ inspirationFiles: files(own) }),
      // Held answers to another questionnaire, with a file under a key it
      // doesn't declare, and one outside questionnaires/.
      questionnairePending: JSON.stringify({
        inspirationFiles: files(heldPhoto),
        extraFiles: files(stored("portal/seeded.pdf")),
      }),
      questionnairePendingService: "wedding-films",
      questionnairePendingPdf: heldPlan,
    };
    const docs = [{ key: fileKey(plan), url: plan, name: "Wedding Day Plan" }];
    const ownAnswer = { key: fileKey(own), url: own, name: "answer-0.png" };
    // The client's and a second photographer's reads never carry them.
    expect(projectFiles(record, host, { answers: false })).toEqual(docs);
    expect(projectFiles(record, host, { answers: true })).toEqual([...docs, ownAnswer]);
    // The studio's: the held plan PDF under its plan's name, marked held,
    // then the held answers' files by their own names.
    expect(projectFiles(record, host, { answers: true, pending: true })).toEqual([
      ...docs,
      ownAnswer,
      { key: fileKey(heldPlan), url: heldPlan, name: "Wedding Films Plan (held)" },
      { key: fileKey(heldPhoto), url: heldPhoto, name: "answer-0.png" },
    ]);
    // A held PDF outside client-plans/ or in another store isn't served, nor
    // is anything with no store to pin.
    for (const questionnairePendingPdf of [stored("portal/x.pdf"), stored("client-plans/x.pdf", OTHER_STORE), "not an address"]) {
      expect(
        projectFiles({ ...record, questionnairePendingPdf }, host, { answers: true, pending: true }).map((f) => f.url),
        questionnairePendingPdf,
      ).toEqual([plan, own, heldPhoto]);
    }
    expect(projectFiles(record, null, { answers: true, pending: true })).toEqual([]);
    // Held answers that aren't a JSON object have no files.
    expect(
      projectFiles({ ...record, questionnairePending: "not json" }, host, { answers: false, pending: true }).map((f) => f.url),
    ).toEqual([plan, heldPlan]);
    // The held PDF's name follows its plan, or the questionnaire PDF's.
    expect(heldPdfName("weddings")).toBe("Wedding Day Plan (held)");
    expect(heldPdfName("portraiture")).toBe("Questionnaire PDF (held)");
    expect(heldPdfName(null)).toBe("Questionnaire PDF (held)");
  });

  test("a key listed twice serves the first entry", () => {
    const url = stored("questionnaires/weddings/1700000000001-mood.png");
    const record = {
      serviceType: "weddings",
      documents: [{ label: "Mood board", type: "moodboard", url }],
      questionnaireSnapshot: JSON.stringify({ inspirationFiles: files(url) }),
    };
    const list = projectFiles(record, host, { answers: true });
    expect(list.map((f) => f.key)).toEqual([fileKey(url), fileKey(url)]);
    expect(list.find((f) => f.key === fileKey(url))?.name).toBe("Mood board");
  });

  test("a file is served as its stored type when an upload may have it, else as bytes", () => {
    const allowed = new Set(Object.values(UPLOAD_KINDS).flatMap((k) => k.contentTypes));
    for (const type of allowed) expect(servedType(type), type).toBe(type);
    expect(servedType("IMAGE/JPEG")).toBe("image/jpeg");
    expect(servedType("application/pdf; charset=binary")).toBe("application/pdf");
    for (const type of ["text/html", "image/svg+xml", "application/javascript", "video/mp4", "", null, undefined]) {
      expect(servedType(type), String(type)).toBe(FALLBACK_TYPE);
    }
    expect(FALLBACK_TYPE).toBe("application/octet-stream");
  });

  test("images a browser shows and PDFs open in the tab; anything else downloads", () => {
    const how = (type: string) => disposition(type, "x").split(";")[0];
    for (const type of ["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"]) {
      expect(how(type), type).toBe("inline");
    }
    for (const type of ["image/heic", "image/heif", "text/html", "image/svg+xml", ""]) {
      expect(how(type), type).toBe("attachment");
    }
  });

  test("a download takes its extension from the type it is served as", () => {
    expect(downloadName("image/heic", "Timeline.html")).toBe("Timeline.heic");
    expect(downloadName("image/jpeg", "IMG_1.JPEG")).toBe("IMG_1.JPEG");
    expect(downloadName("image/jpeg", "IMG_2.jpe")).toBe("IMG_2.jpe");
    expect(downloadName("image/jpeg", "IMG_3.jpg")).toBe("IMG_3.jpg");
    expect(downloadName("image/jpeg", "my.photo")).toBe("my.jpg");
    expect(downloadName("image/png", "mood board")).toBe("mood board.png");
    expect(downloadName("application/pdf", "plan.PDF")).toBe("plan.PDF");
    expect(downloadName("image/heif", "x.heic")).toBe("x.heif");
    // Served as bytes, a name never keeps an extension a browser would act on.
    expect(downloadName("application/x-msdownload", "x.exe")).toBe("x.bin");
    expect(downloadName("text/html", "page.html")).toBe("page.bin");
    expect(downloadName(FALLBACK_TYPE, "x.pdf")).toBe("x.bin");
  });

  test("a download name drops what a header or a file system can't take, and stays short", () => {
    for (const name of [undefined, null, "", "   ", '""', "/\\", ".pdf"]) {
      expect(downloadName("application/pdf", name), String(name)).toBe("file.pdf");
    }
    expect(downloadName("application/pdf", 'Our "big" day/plan\\v2.pdf')).toBe("Our big dayplanv2.pdf");
    expect(downloadName("image/png", "the couple's pick.png")).toBe("the couples pick.png");
    expect(downloadName("image/png", "tab\there\u0000.png")).toBe("tabhere.png");
    // A right-to-left override can't make "gnp.exe" read as "exe.png".
    expect(downloadName("image/png", "photo\u202Egnp.exe")).toBe("photognp.png");
    expect(downloadName("image/png", "📷 shoot.png")).toBe("📷 shoot.png");
    const long = downloadName("application/pdf", `${"a".repeat(300)}.pdf`);
    expect(long).toBe(`${"a".repeat(146)}.pdf`);
    expect(Array.from(downloadName("image/png", "📷".repeat(300)))).toHaveLength(150);
    expect(downloadName("image/png", "📷".repeat(300))).toBe(`${"📷".repeat(146)}.png`);
  });

  test("the disposition carries an ASCII name and the full name in filename*", () => {
    expect(disposition("image/jpeg", "IMG_1.JPEG")).toBe(`inline; filename="IMG_1.JPEG"; filename*=UTF-8''IMG_1.JPEG`);
    expect(disposition("text/html", "x.exe")).toBe(`attachment; filename="x.bin"; filename*=UTF-8''x.bin`);
    expect(disposition("image/heic", "Timeline.html")).toBe(
      `attachment; filename="Timeline.heic"; filename*=UTF-8''Timeline.heic`,
    );
    expect(disposition("image/png", "📷 shoot.png")).toBe(
      `inline; filename="_ shoot.png"; filename*=UTF-8''%F0%9F%93%B7%20shoot.png`,
    );
    expect(disposition("application/pdf", "plan (final) 100%*.pdf")).toBe(
      `inline; filename="plan (final) 100_*.pdf"; filename*=UTF-8''plan%20%28final%29%20100%25%2A.pdf`,
    );
    expect(disposition("application/pdf", undefined)).toBe(`inline; filename="file.pdf"; filename*=UTF-8''file.pdf`);
    // Whatever the name, the header is printable ASCII with one quoted name.
    for (const name of ['a"b\\c/d\r\ne.pdf', "📷".repeat(300), "\uD800x.pdf", "é".repeat(200)]) {
      const header = disposition("application/pdf", name);
      expect(header, name).toMatch(/^inline; filename="[\x20-\x21\x23-\x5b\x5d-\x7e]*"; filename\*=UTF-8''[A-Za-z0-9%!#$&+\-.^_`|~]+$/);
    }
  });
});

const NOT_FOUND = "That file isn't available.";
const FAILED = "Couldn't open the file. Try again.";

// A file in the stand-in: its address, its bytes and the type it was stored as.
type StoredFile = { url: string; bytes: Buffer; contentType: string };

// Puts a file of its own in the stand-in under `prefix`.
async function storeFile(fakes: Fakes, prefix: string, name: string, contentType = "application/pdf"): Promise<StoredFile> {
  const url = uniqueFile(prefix, name);
  const bytes = Buffer.from(`e2e ${name} ${Math.random().toString(36).slice(2)}`);
  await fakes.seedBlob({ url, body: bytes.toString("base64"), contentType });
  return { url, bytes, contentType };
}

const linkOf = (projectId: string, url: string) => `/files/${projectId}/${fileKey(url)}`;
const answerFiles = (...list: { url: string; name: string }[]) =>
  JSON.stringify(list.map((f) => ({ url: f.url, name: f.name, size: 1 })));

// A link as a viewer opens it. A redirect isn't followed, so a session that
// went missing shows as the sign-in redirect rather than the sign-in page.
const open = (viewer: APIRequestContext, path: string) => viewer.get(path, { maxRedirects: 0 });

async function expectServed(res: APIResponse, file: StoredFile) {
  expect(res.status(), res.url()).toBe(200);
  expect((await res.body()).toString(), res.url()).toBe(file.bytes.toString());
}

// A refusal is a short plain-text line, and the same one whatever the reason.
async function expectRefused(res: APIResponse, status = 404, text = NOT_FOUND) {
  expect(res.status(), res.url()).toBe(status);
  expect(res.headers()["content-type"]).toBe("text/plain; charset=utf-8");
  expect(await res.text()).toBe(text);
}

// How many files the app read from the stand-in.
const fileReads = async (fakes: Fakes) =>
  (await fakes.calls("blob")).filter((c) => c.path.startsWith("/blob/object/")).length;

// A wedding with a file of each kind: the client's floor plan, in the project's
// own folder, and moodboard, in portal/ alone as older uploads are, Julian's
// contract and timeline, the plan PDF the site filed, a Square invoice, and an
// inspiration photo in the questionnaire answers.
async function weddingWithFiles(adminRequest: APIRequestContext, fakes: Fakes, tag: string) {
  const p = await newProject(adminRequest, `Files route ${tag}`);
  const upload = await storeFile(fakes, projectUploadFolder(p.id), "floor-plan.pdf");
  const moodboard = await storeFile(fakes, "portal/", "moodboard.png", "image/png");
  const contract = await storeFile(fakes, "portal/", "contract.pdf");
  const timeline = await storeFile(fakes, "portal/", "timeline.pdf");
  const plan = await storeFile(fakes, "client-plans/", "wedding-day-plan.pdf");
  const inspiration = await storeFile(fakes, "questionnaires/weddings/", "mood.png", "image/png");
  const square = `https://square.link/u/${Date.now().toString(36)}`;
  await patchProject(p.id, {
    documents: [
      { id: "up", type: "other", label: "Floor plan", url: upload.url, uploadedBy: "client" },
      { id: "mb", type: "moodboard", label: "Moodboard", url: moodboard.url, uploadedBy: "client" },
      { id: "c", type: "contract", label: "Contract", url: contract.url, uploadedBy: "julian" },
      { id: "tl", type: "timeline", label: "Day-of timeline", url: timeline.url, uploadedBy: "julian" },
      { id: "pl", type: "questionnaire-pdf", label: "Wedding Day Plan", url: plan.url, uploadedBy: "julian" },
      { id: "i", type: "invoice", label: "Retainer", url: square, uploadedBy: "julian" },
    ],
    questionnaire_snapshot: JSON.stringify({
      gettingReady: "Yes",
      inspirationFiles: answerFiles({ url: inspiration.url, name: "mood.png" }),
    }),
  });
  const link = (file: StoredFile) => linkOf(p.id, file.url);
  return { ...p, upload, moodboard, contract, timeline, plan, inspiration, square, link };
}

// A wedding films project holding a weddings questionnaire's inspiration photo,
// under a key the films questionnaire doesn't declare.
async function filmsWithExtra(adminRequest: APIRequestContext, fakes: Fakes, tag: string) {
  const p = await newProject(adminRequest, `Files route films ${tag}`, { serviceType: "wedding-films" });
  const extra = await storeFile(fakes, "questionnaires/weddings/", "extra.png", "image/png");
  // A moodboard a second photographer may open, so their refusal of the extra
  // can only come from the answers' narrowing, not a missing grant.
  const moodboard = await storeFile(fakes, "portal/", "moodboard.png", "image/png");
  await patchProject(p.id, {
    questionnaire_snapshot: JSON.stringify({ inspirationFiles: answerFiles({ url: extra.url, name: "extra.png" }) }),
    documents: [{ id: "mb", type: "moodboard", label: "Moodboard", url: moodboard.url, uploadedBy: "client" }],
  });
  return { ...p, extra, link: linkOf(p.id, extra.url), moodboard, moodboardLink: linkOf(p.id, moodboard.url) };
}

test.describe("the file route", () => {
  test("signed out, a file link sends the visitor to sign in, and the sign-in page offers the studio's", async ({
    request,
    page,
    fakes,
  }) => {
    const path = linkOf(PROJECT, stored("portal/contract-abc.pdf"));
    const res = await request.get(path, { maxRedirects: 0 });
    expect(res.status()).toBe(307);
    const signIn = new URL(res.headers()["location"] ?? "");
    expect(signIn.pathname).toBe("/portal");
    expect([...signIn.searchParams]).toEqual([["from", path]]);
    expect(await fileReads(fakes)).toBe(0);

    await page.goto(`${signIn.pathname}${signIn.search}`);
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await expect(page.getByText("Opening a file as the studio? Sign in to the studio.")).toBeVisible();
    // The studio's sign-in, with the file to come back to.
    await expect(page.getByRole("link", { name: "Sign in to the studio" })).toHaveAttribute(
      "href",
      `/admin?from=${encodeURIComponent(path)}`,
    );
    // Sent from a portal page, the line isn't there.
    await page.goto("/portal?from=/portal/dashboard");
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await expect(page.getByText("Opening a file as the studio?")).toHaveCount(0);
  });

  test("a link that can't name a file is refused before anyone is asked to sign in, and nothing is read", async ({
    request,
    fakes,
  }) => {
    const key = "0123456789abcdef";
    for (const path of [
      `/files/not-a-project/${key}`,
      `/files/${PROJECT.slice(0, -1)}/${key}`,
      `/files/${PROJECT}/0123456789abcde`,
      `/files/${PROJECT}/0123456789abcdef0`,
      `/files/${PROJECT}/0123456789ABCDEF`,
      `/files/${PROJECT}/0123456789abcdeg`,
    ]) {
      await expectRefused(await request.get(path, { maxRedirects: 0 }));
    }
    expect(await fileReads(fakes)).toBe(0);
  });

  test("robots.txt keeps crawlers out of /files", async ({ request }) => {
    const res = await request.get("/robots.txt");
    expect(res.status()).toBe(200);
    expect((await res.text()).split("\n").map((line) => line.trim())).toContain("Disallow: /files");
  });
});

test.describe("who opens a project's files", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  test("signing in from a file link comes back to the file", async ({ adminRequest, page, fakes }) => {
    const p = await weddingWithFiles(adminRequest, fakes, "return");
    const path = p.link(p.contract);
    // Signed out: sent to sign in, with the file to come back to.
    const res = await page.request.get(path, { maxRedirects: 0 });
    expect(res.status()).toBe(307);
    const signIn = new URL(res.headers()["location"] ?? "");
    expect(signIn.searchParams.get("from")).toBe(path);
    await page.goto(`${signIn.pathname}${signIn.search}`);
    await page.getByLabel("Email").fill(p.email);
    await page.getByRole("button", { name: /send/i }).click();
    await expect(page.getByText(/sign-in link is on its way/)).toBeVisible();

    // The emailed link lands on the file, which then opens.
    const landing = await page.request.get(await magicLinkFor(p.email), { maxRedirects: 0 });
    expect(landing.status()).toBe(307);
    expect(new URL(landing.headers()["location"] ?? "").pathname).toBe(path);
    await expectServed(await open(page.request, path), p.contract);
    await expectRefused(await open(page.request, p.link(p.inspiration)));
  });

  test("signing in to the studio from a file link comes back to the file", async ({ adminRequest, page, fakes }) => {
    const p = await weddingWithFiles(adminRequest, fakes, "studio return");
    const path = p.link(p.contract);
    // Signed out, the file link offers the studio's sign-in beside the portal's.
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await page.getByRole("link", { name: "Sign in to the studio" }).click();
    await expect(page).toHaveURL(`/admin?from=${encodeURIComponent(path)}`);
    await page.getByLabel("Email").fill(ADMIN_EMAIL);
    await page.getByRole("button", { name: /send/i }).click();
    await expect(page.getByText(/sign-in link is on its way/)).toBeVisible();

    // The emailed link lands on the file, which then opens for the owner.
    const landing = await page.request.get(await magicLinkFor(ADMIN_EMAIL), { maxRedirects: 0 });
    expect(landing.status()).toBe(307);
    expect(new URL(landing.headers()["location"] ?? "").pathname).toBe(path);
    await expectServed(await open(page.request, path), p.contract);
  });

  test("the client opens their project's links and files, never the questionnaire uploads", async ({
    adminRequest,
    portalPage,
    fakes,
  }) => {
    const p = await weddingWithFiles(adminRequest, fakes, "client");
    const client = (await portalPage(p.email)).request;
    for (const file of [p.upload, p.moodboard, p.contract, p.timeline, p.plan]) {
      await expectServed(await open(client, p.link(file)), file);
    }
    // Anyone can submit answers matched to a client's email, so the uploads in
    // them aren't the client's to open; their page lists them by name.
    await expectRefused(await open(client, p.link(p.inspiration)));
    await expectRefused(await open(client, `/files/${p.id}/0123456789abcdef`));
  });

  test("the partner opens the couple's links and files as the client does, never the questionnaire uploads, until moved to the Cc list", async ({
    adminRequest,
    portalPage,
    fakes,
  }) => {
    const p = await weddingWithFiles(adminRequest, fakes, "partner");
    const partner = stampedAddress("files partner");
    await seedPeople(p.id, { partner: { email: partner, name: "Sam Lane" } });
    const sam = (await portalPage(partner)).request;
    for (const file of [p.upload, p.moodboard, p.contract, p.timeline, p.plan]) {
      await expectServed(await open(sam, p.link(file)), file);
    }
    // The answers' uploads aren't the couple's to open, whoever of them asks.
    await expectRefused(await open(sam, p.link(p.inspiration)));
    await expectRefused(await open(sam, `/files/${p.id}/0123456789abcdef`));

    // Taken off as the partner and put on the Cc list: the same session opens
    // none of them at its next request.
    await patchProject(p.id, { partner_email: null, cc_emails: [partner] });
    for (const file of [p.upload, p.moodboard, p.contract, p.timeline, p.plan, p.inspiration]) {
      await expectRefused(await open(sam, p.link(file)));
    }
  });

  test("an address on the Cc list gets no sign-in link, so a file link only sends it to sign in", async ({
    adminRequest,
    page,
    fakes,
  }) => {
    const p = await weddingWithFiles(adminRequest, fakes, "cc");
    const planner = stampedAddress("files planner");
    await seedPeople(p.id, { cc: [planner] });
    const path = p.link(p.contract);
    const asked = await page.request.post("/api/portal/request-link", {
      data: { email: planner, hp_company: "", next: path },
    });
    expect(asked.status()).toBe(200);
    const calls = await fakes.calls("resend");
    expect(sentTo(calls, planner)).toEqual([]);
    expect(ccTo(calls, planner)).toEqual([]);
    const res = await open(page.request, path);
    expect(res.status()).toBe(307);
    expect(new URL(res.headers()["location"] ?? "").searchParams.get("from")).toBe(path);
    expect(await fileReads(fakes)).toBe(0);
  });

  test("another client, signed in, gets the same 404 for each of them", async ({ adminRequest, portalPage, fakes }) => {
    const p = await weddingWithFiles(adminRequest, fakes, "theirs");
    const other = await newProject(adminRequest, "Files route other client");
    const own = await storeFile(fakes, "portal/", "own.pdf");
    await patchProject(other.id, {
      documents: [{ id: "o", type: "other", label: "Own file", url: own.url, uploadedBy: "client" }],
    });
    const stranger = (await portalPage(other.email)).request;
    await expectServed(await open(stranger, linkOf(other.id, own.url)), own);
    for (const file of [p.upload, p.moodboard, p.contract, p.timeline, p.plan, p.inspiration]) {
      await expectRefused(await open(stranger, p.link(file)));
    }
    // Their own file asked for under someone else's project is no file either.
    await expectRefused(await open(stranger, linkOf(p.id, own.url)));
  });

  test("a second photographer opens the files meant for them and the inspiration uploads, not the paperwork", async ({
    adminRequest,
    portalPage,
    fakes,
  }) => {
    const p = await weddingWithFiles(adminRequest, fakes, "second");
    const films = await filmsWithExtra(adminRequest, fakes, "second");
    const second = `e2e-files-second-${Date.now()}@example.com`;
    for (const projectId of [p.id, films.id]) {
      const grant = await adminRequest.post("/api/admin/collaborators", {
        data: { action: "add", projectId, email: second, sendInvite: false },
      });
      expect(grant.status()).toBe(200);
    }
    const shooter = (await portalPage(second)).request;
    for (const file of [p.timeline, p.moodboard, p.upload, p.inspiration]) {
      await expectServed(await open(shooter, p.link(file)), file);
    }
    for (const file of [p.contract, p.plan]) {
      await expectRefused(await open(shooter, p.link(file)));
    }
    // Their read keeps only the answers the films questionnaire declares
    // (shootAnswers), so a weddings answer kept on a films project isn't on
    // their page, and doesn't open for them.
    await expectServed(await open(shooter, films.moodboardLink), films.moodboard);
    await expectRefused(await open(shooter, films.link));
    // A HEAD answers the same headers with no body.
    const head = await shooter.head(films.moodboardLink, { maxRedirects: 0 });
    expect(head.status()).toBe(200);
    expect(head.headers()["content-type"]).toBe("image/png");
    expect((await head.body()).length).toBe(0);
  });

  test("the files in answers held for review open for the studio, and 404 for the couple and a second photographer", async ({
    adminRequest,
    portalPage,
    fakes,
  }) => {
    const p = await weddingWithFiles(adminRequest, fakes, "held");
    const heldPlan = await storeFile(fakes, "client-plans/", "wedding-day-plan-held.pdf");
    const heldPhoto = await storeFile(fakes, "questionnaires/weddings/", "held.png", "image/png");
    const partner = stampedAddress("files held partner");
    await seedPeople(p.id, { partner: { email: partner, name: "Sam Lane" } });
    const second = stampedAddress("files held second");
    const grant = await adminRequest.post("/api/admin/collaborators", {
      data: { action: "add", projectId: p.id, email: second, sendInvite: false },
    });
    expect(grant.status()).toBe(200);
    await patchProject(p.id, {
      questionnaire_pending: JSON.stringify({ inspirationFiles: answerFiles({ url: heldPhoto.url, name: "held.png" }) }),
      questionnaire_pending_service: "weddings",
      questionnaire_pending_at: new Date().toISOString(),
      questionnaire_pending_pdf: heldPlan.url,
    });

    // The studio opens both, the PDF under its plan's name, marked held.
    const pdf = await open(adminRequest, p.link(heldPlan));
    await expectServed(pdf, heldPlan);
    expect(pdf.headers()["content-disposition"]).toBe(
      `inline; filename="Wedding Day Plan (held).pdf"; filename*=UTF-8''Wedding%20Day%20Plan%20%28held%29.pdf`,
    );
    await expectServed(await open(adminRequest, p.link(heldPhoto)), heldPhoto);

    // The client, the partner and the second photographer each open a file
    // of theirs, and get the same 404 for the held ones.
    const viewers: [string, StoredFile][] = [
      [p.email, p.contract],
      [partner, p.contract],
      [second, p.timeline],
    ];
    for (const [email, theirs] of viewers) {
      const viewer = (await portalPage(email)).request;
      await expectServed(await open(viewer, p.link(theirs)), theirs);
      for (const file of [heldPlan, heldPhoto]) await expectRefused(await open(viewer, p.link(file)));
    }

    // Once nothing is held, they're no file for the studio either.
    await patchProject(p.id, {
      questionnaire_pending: null,
      questionnaire_pending_service: null,
      questionnaire_pending_at: null,
      questionnaire_pending_pdf: null,
    });
    for (const file of [heldPlan, heldPhoto]) await expectRefused(await open(adminRequest, p.link(file)));
  });

  test("the owner opens every file on any project, and each link View as client shows", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const p = await weddingWithFiles(adminRequest, fakes, "owner");
    for (const file of [p.upload, p.moodboard, p.contract, p.timeline, p.plan, p.inspiration]) {
      await expectServed(await open(adminRequest, p.link(file)), file);
    }
    // A weddings answer kept on a films project opens for the owner too.
    const films = await filmsWithExtra(adminRequest, fakes, "owner");
    await expectServed(await open(adminRequest, films.link), films.extra);
    await expectRefused(await open(adminRequest, `/files/${p.id}/0123456789abcdef`));

    // View as client links the project's files through the route, and names
    // the questionnaire upload without a link.
    await adminPage.goto(`/admin/projects/${p.id}/client`);
    await expect(adminPage.getByText("Viewing as the client")).toBeVisible();
    await expect(adminPage.locator('a[href*="blob.vercel-storage.com"]')).toHaveCount(0);
    const hrefs = await adminPage
      .locator('a[href^="/files/"]')
      .evaluateAll((links) => links.map((a) => a.getAttribute("href") ?? ""));
    expect([...new Set(hrefs)].sort()).toEqual(
      [p.upload, p.moodboard, p.contract, p.timeline, p.plan].map((f) => p.link(f)).sort(),
    );
    for (const href of new Set(hrefs)) expect((await open(adminRequest, href)).status(), href).toBe(200);
  });

  test("only the site's own stored files on a project open: never a pasted link, another store or a foreign answer", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "Files route foreign");
    const square = `https://square.link/u/${Date.now().toString(36)}`;
    const elsewhere = uniqueFile("portal/", "elsewhere.pdf").replace(BLOB_STORE_HOST, OTHER_STORE);
    await fakes.seedBlob({ url: elsewhere, body: Buffer.from("elsewhere").toString("base64") });
    const film = await storeFile(fakes, "wedding-films/", "film.mp4", "video/mp4");
    const seeded = await storeFile(fakes, "portal/", "seeded.pdf");
    const plan = await storeFile(fakes, "client-plans/", "wedding-day-plan.pdf");
    await patchProject(p.id, {
      documents: [
        { id: "i", type: "invoice", label: "Retainer", url: square, uploadedBy: "julian" },
        { id: "e", type: "other", label: "Elsewhere", url: elsewhere, uploadedBy: "julian" },
        { id: "f", type: "other", label: "Film", url: film.url, uploadedBy: "julian" },
      ],
      // Addresses written into the answers outside questionnaires/.
      questionnaire_snapshot: JSON.stringify({
        inspirationFiles: answerFiles({ url: seeded.url, name: "seeded.pdf" }, { url: plan.url, name: "plan.pdf" }),
      }),
    });
    // A pasted link is linked as it is, and the route has no key for it.
    expect(fileHref(p.id, square)).toBe(square);
    await expectRefused(await open(adminRequest, linkOf(p.id, square)));
    // Another store's address still makes a link, which the route never reads.
    expect(fileHref(p.id, elsewhere)).toBe(linkOf(p.id, elsewhere));
    await expectRefused(await open(adminRequest, linkOf(p.id, elsewhere)));
    // A folder the route doesn't serve.
    await expectRefused(await open(adminRequest, linkOf(p.id, film.url)));
    // A portal/ or client-plans/ address in the answers is never served from them.
    await expectRefused(await open(adminRequest, linkOf(p.id, seeded.url)));
    await expectRefused(await open(adminRequest, linkOf(p.id, plan.url)));
    // A key no file on the project has.
    await expectRefused(await open(adminRequest, `/files/${p.id}/0123456789abcdef`));
    expect(await fileReads(fakes)).toBe(0);
  });

  test("a file is served as its stored type, inline or as a download, with headers that keep it private", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "Files route types");
    const jpeg = await storeFile(fakes, "portal/", "photo.jpg", "image/jpeg");
    const pdf = await storeFile(fakes, "portal/", "floor-plan.pdf", "application/pdf");
    const heic = await storeFile(fakes, "portal/", "timeline.heic", "image/heic");
    const html = await storeFile(fakes, "portal/", "page.html", "text/html");
    await patchProject(p.id, {
      documents: [
        { id: "j", type: "other", label: "Venue photo", url: jpeg.url, uploadedBy: "client" },
        { id: "p", type: "other", label: "Floor plan", url: pdf.url, uploadedBy: "client" },
        { id: "h", type: "timeline", label: "Timeline.html", url: heic.url, uploadedBy: "client" },
        { id: "x", type: "other", label: "x.exe", url: html.url, uploadedBy: "client" },
      ],
    });
    const cases: [StoredFile, string, string][] = [
      [jpeg, "image/jpeg", `inline; filename="Venue photo.jpg"; filename*=UTF-8''Venue%20photo.jpg`],
      [pdf, "application/pdf", `inline; filename="Floor plan.pdf"; filename*=UTF-8''Floor%20plan.pdf`],
      [heic, "image/heic", `attachment; filename="Timeline.heic"; filename*=UTF-8''Timeline.heic`],
      [html, "application/octet-stream", `attachment; filename="x.bin"; filename*=UTF-8''x.bin`],
    ];
    for (const [file, type, disposition] of cases) {
      const res = await open(adminRequest, linkOf(p.id, file.url));
      await expectServed(res, file);
      expect(res.headers(), file.contentType).toMatchObject({
        "content-type": type,
        "content-disposition": disposition,
        "content-length": String(file.bytes.length),
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "x-robots-tag": "noindex, nofollow",
      });
    }
    await expectRefused(await open(adminRequest, `/files/${p.id}/0123456789abcdef`));
  });

  test("a file storage no longer has is no file, and a failed read names nothing", async ({ adminRequest, fakes }) => {
    const p = await newProject(adminRequest, "Files route storage");
    const kept = await storeFile(fakes, "portal/", "seating-chart.pdf");
    const gone = uniqueFile("portal/", "gone.pdf");
    await patchProject(p.id, {
      documents: [
        { id: "k", type: "other", label: "Seating chart", url: kept.url, uploadedBy: "client" },
        { id: "g", type: "other", label: "Gone", url: gone, uploadedBy: "client" },
      ],
    });
    await expectRefused(await open(adminRequest, linkOf(p.id, gone)));
    // Storage refusing the read is a 502 that says nothing about the file.
    await fakes.script({ blobReadFailures: 1 });
    await expectRefused(await open(adminRequest, linkOf(p.id, kept.url)), 502, FAILED);
    await expectServed(await open(adminRequest, linkOf(p.id, kept.url)), kept);
    expect(await fileReads(fakes)).toBe(3);
  });

  test("a storage read that doesn't answer is given up at the cutoff", async ({ adminRequest, fakes }) => {
    test.slow();
    const p = await newProject(adminRequest, "Files route slow");
    const file = await storeFile(fakes, "portal/", "slow.pdf");
    await patchProject(p.id, {
      documents: [{ id: "s", type: "other", label: "Slow", url: file.url, uploadedBy: "client" }],
    });
    // Held far longer than the app waits for one Blob call (BLOB_CALL_MS in
    // src/lib/blob.ts).
    await fakes.script({ blobDelayMs: 30_000 });
    const started = Date.now();
    await expectRefused(await open(adminRequest, linkOf(p.id, file.url)), 502, FAILED);
    expect(Date.now() - started).toBeLessThan(20_000);
    // The 502 came from the storage read, not the project read.
    expect(await fileReads(fakes)).toBe(1);
  });
});
