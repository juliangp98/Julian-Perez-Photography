// Files a browser uploads straight to Vercel Blob, and the files the site keeps
// for a project. One token route (/api/upload) serves every kind of upload;
// each kind has its own path, file types, size cap, audience and rate-limit
// bucket, and the route, the upload controls and the specs all read them from
// here. The store is private: no browser can open a stored file's address, so
// every page and email links a file through the site's own route
// (/files/<projectId>/<key>, fileHref), which checks who is signed in. Pure, so
// the browser builds paths and links with the same rules the routes check.

import { PLAN_PDF_PREFIX } from "./plan-pdfs";
import { RECORD_ID_PATTERN } from "./record-id";

export const UPLOAD_ROUTE = "/api/upload";

// Where every project's uploads go, from the portal (its client or partner) or
// the admin (the owner), each project's in a folder of its own
// (projectUploadFolder). Older uploads sit here with no folder.
export const PROJECT_UPLOAD_PREFIX = "portal/";

export type UploadKindName = "project" | "questionnaire";

export type UploadKind = {
  name: UploadKindName;
  // The whole path a token may be issued for. Not a `u` pattern, so lengths
  // count UTF-16 units, as safeName cuts them.
  pattern: RegExp;
  contentTypes: string[];
  maxBytes: number;
  // "signed-in": the owner, or the client or partner of the project the path
  // names, with a session. "anyone": any visitor on the site's own pages.
  who: "signed-in" | "anyone";
  rateLimit: { key: string; max: number; windowMs: number };
};

const IMAGES_AND_PDF = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
  "application/pdf",
];

const MB = 1024 * 1024;
const TEN_MINUTES = 10 * 60 * 1000;

// A project id in lower case, as the store writes it, so a project has one
// folder whatever case its id was asked for in.
const FOLDER_ID_PATTERN = RECORD_ID_PATTERN.replace(/A-F/g, "");

export const UPLOAD_KINDS: Record<UploadKindName, UploadKind> = {
  // A file for a project: portal/<projectId>/<name>. The id is captured
  // (uploadProjectId).
  project: {
    name: "project",
    pattern: new RegExp(`^${PROJECT_UPLOAD_PREFIX}(${FOLDER_ID_PATTERN})/(?!\\.\\.?$)[^/\\\\]{1,200}$`),
    contentTypes: IMAGES_AND_PDF,
    maxBytes: 15 * MB,
    who: "signed-in",
    rateLimit: { key: "upload:project", max: 20, windowMs: TEN_MINUTES },
  },
  // A questionnaire file field's upload: questionnaires/<slug>/<time>-<name>.
  // The answers carry the addresses to the owner on submit.
  questionnaire: {
    name: "questionnaire",
    pattern: /^questionnaires\/[a-z0-9-]{1,60}\/\d{1,15}-[^/\\]{1,200}$/,
    contentTypes: [...IMAGES_AND_PDF, "image/gif"],
    maxBytes: 10 * MB,
    who: "anyone",
    rateLimit: { key: "upload:questionnaire", max: 20, windowMs: TEN_MINUTES },
  },
};

// The kind a path belongs to, or null when no kind allows it.
export function uploadKindFor(pathname: string): UploadKind | null {
  return Object.values(UPLOAD_KINDS).find((k) => k.pattern.test(pathname)) ?? null;
}

// The project a project upload's path names, or null for any other path.
export function uploadProjectId(pathname: string): string | null {
  return UPLOAD_KINDS.project.pattern.exec(pathname)?.[1] ?? null;
}

// What the person uploading a file to a project reads when it can't go up.
export const UPLOAD_WORDS = {
  tooBig: `That file is over ${UPLOAD_KINDS.project.maxBytes / MB} MB. Choose a smaller one.`,
  wrongType: "That file type can't be uploaded. Use a photo or a PDF.",
  // Anything else: a dropped connection, a session that ended, or a project
  // that isn't theirs now. Another tab tells which, while a reload here would
  // lose an unsent message or details typed on the same page.
  failed: "Upload failed. Try again. If it keeps failing, open this page in another tab to check you're still signed in.",
} as const;

// Why a picked file can't go to a project, or null when it can be sent. The
// type comes first, since a smaller file of the wrong type is refused too. A
// file the browser gives no type (a HEIC photo, on many computers) is sent, and
// storage decides from its name.
export function projectFileRefusal(file: { type: string; size: number }): string | null {
  const { contentTypes, maxBytes } = UPLOAD_KINDS.project;
  if (file.type && !contentTypes.includes(file.type)) return UPLOAD_WORDS.wrongType;
  return file.size > maxBytes ? UPLOAD_WORDS.tooBig : null;
}

// The words for an upload that was sent and failed. Storage's refusal of a
// type is known by the Blob library's message, since its browser build doesn't
// export the error's class.
export function uploadFailureWords(err: unknown): string {
  return err instanceof Error && err.message.includes("Content type mismatch")
    ? UPLOAD_WORDS.wrongType
    : UPLOAD_WORDS.failed;
}

const LONGEST_NAME = 200;

// A file name that fits a single path segment: slashes, backslashes, control
// characters, "?", "#" and "%" become "-", only the last 200 UTF-16 units are
// kept (the end holds the extension), and an empty name, "." or ".." becomes
// "file". The address Blob answers may leave "?", "#" and "%" as they are, and
// a stored file's address carries no query or fragment (isProjectFile).
export function safeName(name: string): string {
  let safe = name.replace(/[/\\?#%\p{Cc}]/gu, "-").slice(-LONGEST_NAME);
  // A cut through a surrogate pair leaves half a character at the start.
  if (/^[\uDC00-\uDFFF]/.test(safe)) safe = safe.slice(1);
  return safe === "" || safe === "." || safe === ".." ? "file" : safe;
}

// The folder one project's uploads go to, and the only one a client's upload is
// attached to that project from.
export function projectUploadFolder(projectId: string): string {
  return `${PROJECT_UPLOAD_PREFIX}${projectId.toLowerCase()}/`;
}

export function projectUploadPath(projectId: string, name: string): string {
  return `${projectUploadFolder(projectId)}${safeName(name)}`;
}

// Where a questionnaire file field's uploads go, each form under its own slug.
export const QUESTIONNAIRE_UPLOAD_PREFIX = "questionnaires/";

// `at` (the time of the upload, in milliseconds) keeps same-named files apart.
export function questionnaireUploadPath(slug: string, name: string, at: number): string {
  return `${QUESTIONNAIRE_UPLOAD_PREFIX}${slug}/${at}-${safeName(name)}`;
}

// The files the site keeps for a project: uploads to it, and stored plan PDFs.
// Removing one from its project deletes it from storage. Questionnaire uploads,
// portfolio films and anything on another host are never such a file.
export const PROJECT_FILE_PREFIXES: readonly string[] = [PROJECT_UPLOAD_PREFIX, PLAN_PDF_PREFIX];

// The stored files the file route serves from a project's links and files: its
// own uploads, its plan PDFs, and a questionnaire upload pasted in as a link.
// Files in the questionnaire answers are served only from QUESTIONNAIRE_UPLOAD_PREFIX.
export const SERVED_PREFIXES: readonly string[] = [
  PROJECT_UPLOAD_PREFIX,
  PLAN_PDF_PREFIX,
  QUESTIONNAIRE_UPLOAD_PREFIX,
];

// Whether `url` is such a file in the site's own Blob store (`storeHost`, from
// its token): https, that exact host, a path under one of `prefixes`, and no
// query or fragment, so the address is the one Blob knows the file by.
export function isProjectFile(
  url: string,
  storeHost: string | null,
  prefixes: readonly string[] = PROJECT_FILE_PREFIXES,
): boolean {
  if (!storeHost || url.includes("?") || url.includes("#")) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.host !== storeHost || u.username || u.password) return false;
  // One spelling per stored file: no empty segment (a doubled or trailing "/")
  // and no segment that decodes to a "/" or "\". safeName and Blob's own
  // pathname rules never make either, so an address that has one can't be the
  // one a file is listed under.
  try {
    const segments = u.pathname.slice(1).split("/");
    if (segments.some((s) => s === "" || /[/\\]/.test(decodeURIComponent(s)))) return false;
  } catch {
    return false; // a malformed escape
  }
  return prefixes.some((p) => u.pathname.startsWith(`/${p}`) && u.pathname.length > p.length + 1);
}

// An address cut to its origin and path, with no query or fragment: how a
// project file is stored, and how the error reports show any address. Text that
// isn't an http(s) address loses everything from its first "?" or "#".
export function canonicalFileUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol === "https:" || u.protocol === "http:") return `${u.origin}${u.pathname}`;
  } catch {
    // Not an absolute address (a relative fetch, say); cut it as text.
  }
  return url.replace(/[?#][\s\S]*$/, "");
}

// A project file's address in one spelling: its origin and path, each path
// segment decoded and encoded again, so "%66loor-plan.pdf" and "floor-plan.pdf"
// are written the same way and the listed check finds either. An address that
// can't be decoded keeps its canonical form.
export function normalFileUrl(url: string): string {
  const canonical = canonicalFileUrl(url);
  try {
    const u = new URL(canonical);
    const path = u.pathname
      .split("/")
      .map((segment) => encodeURIComponent(decodeURIComponent(segment)))
      .join("/");
    return `${u.origin}${path}`;
  } catch {
    return canonical;
  }
}

// A private Blob file lives at https://<store id>.private.blob.vercel-storage.com/<path>,
// and opens only with the store's token.
const STORE_SUFFIX = ".private.blob.vercel-storage.com";

// The host of the private Blob store a read-write token belongs to, the way
// the Blob library builds addresses: the store id is the token's fourth "_"
// part. Lower-cased, as a parsed address's host is. Null with no token or no id.
export function storeHostFromToken(token: string | null | undefined): string | null {
  const [, , , storeId = ""] = (token ?? "").trim().split("_");
  return storeId ? `${storeId}${STORE_SUFFIX}`.toLowerCase() : null;
}

// The host of whichever private Blob store an address is in, or null when it
// isn't one. Only for telling, with no token to pin the site's own store, that
// an entry may be a stored file; never for choosing a store to call.
export function storeHostOf(url: string): string | null {
  try {
    const { host } = new URL(url);
    return host.endsWith(STORE_SUFFIX) && host.length > STORE_SUFFIX.length ? host : null;
  } catch {
    return null;
  }
}

// Whether `url` is a file's address in any private Blob store: https, a host
// with a store id before the private suffix, and no query, fragment or
// credentials. Says nothing about which store; the file route pins the site's own.
export function isPrivateBlobUrl(url: string): boolean {
  if (url.includes("?") || url.includes("#")) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password) return false;
  return u.host.endsWith(STORE_SUFFIX) && u.host.length > STORE_SUFFIX.length;
}

// Whether an address is a stored file's, in any form it could be pasted in: a
// Blob store's host, public or private, whatever its protocol, port, query or
// fragment, or the file route's path (/files/<projectId>/<key>) on any host. A
// booking's contract and payments take links alone, so its route refuses one.
export function isStoredFileLink(url: string): boolean {
  try {
    const { hostname, pathname } = new URL(url);
    return (
      /(^|\.)blob\.vercel-storage\.com\.?$/i.test(hostname) ||
      new RegExp(`^/files/[^/]+/${FILE_KEY_PATTERN}/?$`, "i").test(pathname)
    );
  } catch {
    return false;
  }
}

// FNV-1a, 64 bits. BigInt(...) rather than n literals, which the ES2017 target
// refuses.
const FNV_OFFSET = BigInt("0xcbf29ce484222325");
const FNV_PRIME = BigInt("0x100000001b3");

// The pattern every fileKey matches, for the file route and its sign-in return
// path.
export const FILE_KEY_PATTERN = "[0-9a-f]{16}";

// The key that names one stored file on its project in a file link: FNV-1a
// over the UTF-8 of the address as stored, as 16 lower-case hex characters. It
// isn't a secret and grants nothing; it only says which of a project's files
// is meant, and the address carries no file name.
export function fileKey(url: string): string {
  let hash = FNV_OFFSET;
  for (const byte of new TextEncoder().encode(url)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * FNV_PRIME);
  }
  return hash.toString(16).padStart(16, "0");
}

// Where a page or an email links a project's link or file: a private Blob
// address opens through the file route (`origin` in front for an email), and
// anything else (a Square invoice, a gallery, a public film) is linked as it
// is. No browser can open a private address directly; the route checks the
// viewer and serves only files in the site's own store.
export function fileHref(projectId: string, url: string, origin = ""): string {
  return isPrivateBlobUrl(url) ? `${origin}/files/${projectId}/${fileKey(url)}` : url;
}
