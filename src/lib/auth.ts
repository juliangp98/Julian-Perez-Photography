// Pure JWT helpers for the client portal — magic-link tokens and session
// tokens, both HS256-signed with `AUTH_SECRET`. Kept free of `next/headers` so
// the token sign/verify logic stays a small, dependency-light unit usable from
// the `proxy` gate and the route handlers alike. Cookie read/write helpers live
// in `auth-cookies.ts` (they use `next/headers` `cookies()`), keeping this
// module's concern limited to the tokens themselves and the pages a sign-in
// link may return to (portalReturnPath, adminReturnPath).
//
// The `proxy` gate and the route handlers all run on the Node.js runtime, so
// there's no Edge bundling constraint here. `AUTH_SECRET` is a non-public env
// var — it never reaches the browser, and portal code never imports this
// client-side.

import { SignJWT, errors, jwtVerify } from "jose";
import { CONTENT_TABS, PROJECT_TABS, SHOW_KEYS } from "./admin-tabs";
import { EMAIL_TEMPLATES } from "./email/email-pipeline";
import { RECORD_ID_PATTERN, isRecordId } from "./record-id";
import { FILE_KEY_PATTERN } from "./uploads";

export const SESSION_COOKIE = "jpp_portal_session";
export const ADMIN_SESSION_COOKIE = "jpp_admin_session";

// Magic links are short-lived and single-use-by-expiry; sessions are long.
const MAGIC_TTL = "20m";
const SESSION_TTL = "30d";

// The portal session is keyed by the person's email. A person can have several
// projects; the portal lists + authorizes them by this email (project ids come
// from the DB scoped to the email, never from the token).
export type SessionClaims = { email: string };
// A magic link may also carry the portal page to open after signing in.
export type MagicClaims = SessionClaims & { next?: string };

// A project's id in a path (record-id.ts). A booking's id has the same
// shape.
const PROJECT_ID = RECORD_ID_PATTERN;

// The pages sign-in may return to: the projects list, one project's page by its
// id, one booking's page by its id, and one of a project's files
// (/files/<id>/<key>, the file route's own key pattern). Same-origin paths
// only, anchored, with no query and no fragment.
const RETURN_PATH = new RegExp(
  `^(?:/portal/(?:dashboard|projects/${PROJECT_ID}|bookings/${PROJECT_ID})|/files/${PROJECT_ID}/${FILE_KEY_PATTERN})$`,
);

// A page to return to after signing in, or nothing: no query, no other host,
// and none of the portal's routes that aren't pages, like sign-out.
export function portalReturnPath(path: unknown): string | undefined {
  if (typeof path !== "string") return undefined;
  return RETURN_PATH.test(path) ? path : undefined;
}

// The query keys a studio page keeps through sign-in, each with the values it
// may hold, in the order the return path writes them.
type ReturnKeys = readonly (readonly [key: string, ok: (value: string) => boolean])[];

const oneOf = (values: readonly string[]) => (value: string) => values.includes(value);
const tabKeys = (tabs: readonly { key: string }[]) => tabs.map((t) => t.key).filter(Boolean);

// A project's page: its tab, the Compose template it opens on, the link
// entry a hand-off names, and the thread's filter.
const PROJECT_KEYS: ReturnKeys = [
  ["tab", oneOf(tabKeys(PROJECT_TABS))],
  ["compose", oneOf(EMAIL_TEMPLATES.map((t) => t.id))],
  ["doc", (value) => /^[A-Za-z0-9-]{1,64}$/.test(value)],
  ["show", oneOf(SHOW_KEYS)],
];
// The Content page: its tab, the service whose call guide it shows, and the
// project a journal post is started from, with whether it's about its whole
// booking.
const CONTENT_KEYS: ReturnKeys = [
  ["tab", oneOf(tabKeys(CONTENT_TABS))],
  ["service", (value) => /^[a-z0-9-]{1,60}$/.test(value)],
  ["project", isRecordId],
  ["sessions", oneOf(["all"])],
];

// The studio pages sign-in may return to, each with the query keys it keeps:
// the board (never with its search), a project, its View as client, Content,
// Links, and a project's file. Matched against the text before the first "?"
// exactly as given, so a tab, a newline, "#", "..", a backslash, "//" or
// another host fails.
const ADMIN_RETURN_PATHS: readonly { path: RegExp; keys: ReturnKeys }[] = [
  { path: /^\/admin\/projects$/, keys: [] },
  { path: new RegExp(`^/admin/projects/${PROJECT_ID}$`), keys: PROJECT_KEYS },
  { path: new RegExp(`^/admin/projects/${PROJECT_ID}/client$`), keys: [] },
  { path: /^\/admin\/content$/, keys: CONTENT_KEYS },
  { path: /^\/admin\/links$/, keys: [] },
  { path: new RegExp(`^/files/${PROJECT_ID}/${FILE_KEY_PATTERN}$`), keys: [] },
];

// A studio page to return to after signing in, or nothing. The path must be
// one of ADMIN_RETURN_PATHS as written; the query is rebuilt from that page's
// own keys whose values pass, in a fixed order, so no other query text (a
// search, say) and no fragment survives.
export function adminReturnPath(path: unknown): string | undefined {
  if (typeof path !== "string") return undefined;
  const mark = path.indexOf("?");
  const pathname = mark === -1 ? path : path.slice(0, mark);
  const page = ADMIN_RETURN_PATHS.find((p) => p.path.test(pathname));
  if (!page) return undefined;
  const given = new URLSearchParams(mark === -1 ? "" : path.slice(mark + 1).split("#")[0]);
  const kept = new URLSearchParams();
  for (const [key, ok] of page.keys) {
    const value = given.get(key);
    if (value !== null && ok(value)) kept.set(key, value);
  }
  const query = kept.toString();
  return query ? `${pathname}?${query}` : pathname;
}

// Each sign-in link's purpose, and the filter its return path goes through.
const RETURN_PATH_FOR = { magic: portalReturnPath, "admin-magic": adminReturnPath } as const;

function secretKey(): Uint8Array {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 16) {
    throw new Error("AUTH_SECRET is not set (or is too short).");
  }
  return new TextEncoder().encode(s);
}

export function isAuthConfigured(): boolean {
  const s = process.env.AUTH_SECRET;
  return typeof s === "string" && s.length >= 16;
}

async function sign(
  claims: MagicClaims,
  purpose: "magic" | "session",
  ttl: string,
): Promise<string> {
  return new SignJWT({ ...claims, purpose })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(ttl)
    .sign(secretKey());
}

async function verify(
  token: string,
  purpose: "magic" | "session",
): Promise<MagicClaims | null> {
  try {
    const { payload } = await jwtVerify(token, secretKey());
    if (payload.purpose !== purpose) return null;
    if (typeof payload.email !== "string") return null;
    const next = purpose === "magic" ? portalReturnPath(payload.next) : undefined;
    return next ? { email: payload.email, next } : { email: payload.email };
  } catch {
    return null;
  }
}

// The page an expired sign-in link was opening, so the fresh link asked for
// keeps it. Only a link whose signature checks out and whose time alone ran
// out counts (jose checks the signature before the expiry), and only one with
// the purpose the verify route expects (a portal link at the portal, a studio
// link at the studio); the page is held to that purpose's return-path filter.
export async function expiredMagicReturnPath(
  token: string,
  purpose: keyof typeof RETURN_PATH_FOR,
): Promise<string | undefined> {
  try {
    await jwtVerify(token, secretKey());
    return undefined;
  } catch (err) {
    if (!(err instanceof errors.JWTExpired)) return undefined;
    const payload = err.payload as Record<string, unknown> | undefined;
    return payload?.purpose === purpose ? RETURN_PATH_FOR[purpose](payload.next) : undefined;
  }
}

export const signMagicToken = (c: MagicClaims) =>
  sign(c.next ? { email: c.email, next: c.next } : { email: c.email }, "magic", MAGIC_TTL);
export const verifyMagicToken = (t: string) => verify(t, "magic");
export const signSessionToken = (c: SessionClaims) =>
  sign({ email: c.email }, "session", SESSION_TTL);
export const verifySessionToken = (t: string) => verify(t, "session");

// ── Admin auth ──
//
// The owner-only admin area (`/admin`) uses the same magic-link mechanism but a
// distinct purpose + cookie, and is restricted to the configured `ADMIN_EMAIL`
// (comma-separated for more than one). Admin tokens carry the email and no
// record id; the admin sees every record. A sign-in link may also carry the
// studio page to open after signing in, held to adminReturnPath when it's
// signed and again when it's read; the session carries the email alone.

export type AdminClaims = { email: string };
export type AdminMagicClaims = AdminClaims & { next?: string };

// Every address in ADMIN_EMAIL, trimmed and in lower case.
export function adminEmails(): string[] {
  return (process.env.ADMIN_EMAIL || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function isAdminEmail(email: string): boolean {
  return adminEmails().includes(email.trim().toLowerCase());
}

export function isAdminConfigured(): boolean {
  return isAuthConfigured() && (process.env.ADMIN_EMAIL || "").trim().length > 0;
}

async function signAdmin(
  claims: AdminMagicClaims,
  purpose: "admin-magic" | "admin-session",
  ttl: string,
): Promise<string> {
  return new SignJWT({ ...claims, purpose })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(ttl)
    .sign(secretKey());
}

async function verifyAdmin(
  token: string,
  purpose: "admin-magic" | "admin-session",
): Promise<AdminMagicClaims | null> {
  try {
    const { payload } = await jwtVerify(token, secretKey());
    if (payload.purpose !== purpose) return null;
    if (typeof payload.email !== "string") return null;
    // Re-check the allowlist on every verify, so removing an email from
    // ADMIN_EMAIL revokes access even on an unexpired token.
    if (!isAdminEmail(payload.email)) return null;
    const next = purpose === "admin-magic" ? adminReturnPath(payload.next) : undefined;
    return next ? { email: payload.email, next } : { email: payload.email };
  } catch {
    return null;
  }
}

export const signAdminMagicToken = (email: string, next?: string) => {
  const path = adminReturnPath(next);
  return signAdmin(path ? { email, next: path } : { email }, "admin-magic", MAGIC_TTL);
};
export const verifyAdminMagicToken = (t: string) => verifyAdmin(t, "admin-magic");
export const signAdminSessionToken = (email: string) =>
  signAdmin({ email }, "admin-session", SESSION_TTL);
export const verifyAdminSessionToken = (t: string): Promise<AdminClaims | null> =>
  verifyAdmin(t, "admin-session");
