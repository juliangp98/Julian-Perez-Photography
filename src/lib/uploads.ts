// Files a browser uploads straight to Vercel Blob, and the files the site keeps
// for a project. One token route (/api/upload) serves every kind of upload;
// each kind has its own path, file types, size cap, audience and rate-limit
// bucket, and the route, the upload controls and the specs all read them from
// here. Pure, so the browser builds paths with the same rules the route checks.

import { PLAN_PDF_PREFIX } from "./plan-pdfs";

export const UPLOAD_ROUTE = "/api/upload";

// Where a project's uploads go, from the portal (a client) or the admin (the owner).
export const PROJECT_UPLOAD_PREFIX = "portal/";

export type UploadKindName = "project" | "questionnaire";

export type UploadKind = {
  name: UploadKindName;
  // The whole path a token may be issued for. Not a `u` pattern, so lengths
  // count UTF-16 units, as safeName cuts them.
  pattern: RegExp;
  contentTypes: string[];
  maxBytes: number;
  // "signed-in": a client or the owner, with a session. "anyone": any visitor
  // on the site's own pages.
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

export const UPLOAD_KINDS: Record<UploadKindName, UploadKind> = {
  // A file for a project: portal/<name>.
  project: {
    name: "project",
    pattern: /^portal\/(?!\.\.?$)[^/\\]{1,200}$/,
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

const LONGEST_NAME = 200;

// A file name that fits a single path segment: slashes, backslashes and control
// characters become "-", only the last 200 UTF-16 units are kept (the end holds
// the extension), and an empty name, "." or ".." becomes "file".
export function safeName(name: string): string {
  let safe = name.replace(/[/\\\p{Cc}]/gu, "-").slice(-LONGEST_NAME);
  // A cut through a surrogate pair leaves half a character at the start.
  if (/^[\uDC00-\uDFFF]/.test(safe)) safe = safe.slice(1);
  return safe === "" || safe === "." || safe === ".." ? "file" : safe;
}

export function projectUploadPath(name: string): string {
  return `${PROJECT_UPLOAD_PREFIX}${safeName(name)}`;
}

// `at` (the time of the upload, in milliseconds) keeps same-named files apart.
export function questionnaireUploadPath(slug: string, name: string, at: number): string {
  return `questionnaires/${slug}/${at}-${safeName(name)}`;
}

// The files the site keeps for a project: uploads to it, and stored plan PDFs.
// Removing one from its project deletes it from storage. Questionnaire uploads,
// portfolio films and anything on another host are never such a file.
export const PROJECT_FILE_PREFIXES: readonly string[] = [PROJECT_UPLOAD_PREFIX, PLAN_PDF_PREFIX];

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

// A public Blob file lives at https://<store id>.public.blob.vercel-storage.com/<path>.
const PUBLIC_STORE_SUFFIX = ".public.blob.vercel-storage.com";

// The public host of the Blob store a read-write token belongs to, the way the
// Blob library builds addresses: the store id is the token's fourth "_" part.
// Lower-cased, as a parsed address's host is. Null with no token or no id.
export function storeHostFromToken(token: string | null | undefined): string | null {
  const [, , , storeId = ""] = (token ?? "").trim().split("_");
  return storeId ? `${storeId}${PUBLIC_STORE_SUFFIX}`.toLowerCase() : null;
}

// The host of whichever public Blob store an address is in, or null when it
// isn't one. Only for telling, with no token to pin the site's own store, that
// an entry may be a stored file; never for choosing a store to call.
export function publicStoreHostOf(url: string): string | null {
  try {
    const { host } = new URL(url);
    return host.endsWith(PUBLIC_STORE_SUFFIX) && host.length > PUBLIC_STORE_SUFFIX.length ? host : null;
  } catch {
    return null;
  }
}
