// Options every Sentry config shares (server, edge, browser). Client details
// never leave: request bodies, headers and cookies are dropped, and so are the
// local variables of stack frames, which would carry emails and messages.
// Queries and fragments are stripped from breadcrumbs, spans, the event's own
// request and Next's request context, and their addresses cut to the origin
// and path: a file address sent to Blob as ?url=, a Supabase filter on an
// email, a search for a client or a sign-in link's token never reaches Sentry
// in an error, a transaction or a breadcrumb. A stored file's own Blob address
// holds its name in the path, so wherever one appears (a request, a
// breadcrumb's url or message, any text in a span's or the trace's data, a
// span's description) it is cut to the store's origin plus "/[file]", and a
// span sent to a Blob host loses its path too. The site's /files/<id>/<key>
// links name no file and are left as they are. The browser records no Session
// Replay: a replay keeps link addresses and each page's full address where
// none of these hooks reach. CSP violation reports reach Sentry only through
// the site's /api/csp-report route, which cuts their addresses the same way
// (scrubCspReport) before forwarding them. sentryEnabled says whether Sentry
// runs at all: not in local dev unless asked, and never in the e2e suite.

import type { Breadcrumb, ErrorEvent, Event, ExhaustiveDataCollection } from "@sentry/nextjs";
import { canonicalFileUrl } from "./src/lib/uploads";

export const DSN =
  process.env.NEXT_PUBLIC_SENTRY_DSN ||
  "https://f2af901b1c20bb748d4c8b37f7d938d6@o4511373294764032.ingest.us.sentry.io/4511373373341696";

// Whether Sentry runs: off in local dev unless the dev flag is "1" (SENTRY_DEV
// on the server and edge, NEXT_PUBLIC_SENTRY_DEV in the browser), and off
// wherever NEXT_PUBLIC_SENTRY_OFF is "1", as the e2e suite sets it. The
// defaults are literal reads, so Next inlines them in the browser bundle.
export function sentryEnabled(
  devFlag: string | undefined,
  nodeEnv: string | undefined = process.env.NODE_ENV,
  off: string | undefined = process.env.NEXT_PUBLIC_SENTRY_OFF,
): boolean {
  return (nodeEnv !== "development" || devFlag === "1") && off !== "1";
}

// A Blob store's host: a store id, then the private or public suffix.
const BLOB_HOST = /^[a-z0-9-]+\.(?:private|public)\.blob\.vercel-storage\.com$/i;
// A file's Blob address anywhere in a text: the store's origin, then the path,
// query and fragment, up to the first character a written-out address never
// holds unencoded (a space, a double quote, an angle bracket or a backtick).
// A name's apostrophes, commas and brackets stay inside the cut.
const BLOB_ADDRESS = /(https?:\/\/[a-z0-9-]+\.(?:private|public)\.blob\.vercel-storage\.com(?::\d+)?)\/[^\s"<>`]*/gi;
const FILE_PATH = "/[file]";

// Text with every Blob file address in it cut to the store's origin plus
// "/[file]", so no file name (or anything after it) survives.
export function withoutBlobPaths(text: string): string {
  return text.replace(BLOB_ADDRESS, `$1${FILE_PATH}`);
}

// An address as an event may keep it: origin and path only, and no Blob path.
export function scrubUrl(url: string): string {
  return withoutBlobPaths(canonicalFileUrl(url));
}

// The request an event records: its address without query or fragment, and
// its method. The query string and headers (the Referer among them) go.
function requestWithoutQuery(request: NonNullable<Event["request"]>): NonNullable<Event["request"]> {
  return {
    ...(typeof request.url === "string" && { url: scrubUrl(request.url) }),
    ...(request.method && { method: request.method }),
  };
}

export function scrub(event: ErrorEvent): ErrorEvent {
  if (event.request) event.request = requestWithoutQuery(event.request);
  // Next's request-error hook records the path the request reached, query
  // included, in its own context.
  const nextjs = event.contexts?.nextjs;
  if (nextjs && typeof nextjs.request_path === "string") {
    event.contexts = { ...event.contexts, nextjs: { ...nextjs, request_path: canonicalFileUrl(nextjs.request_path) } };
  }
  for (const exception of event.exception?.values ?? []) {
    for (const frame of exception.stacktrace?.frames ?? []) delete frame.vars;
  }
  return event;
}

// The breadcrumbs that record a request: Node's http, fetch and XHR.
const REQUEST_CRUMBS = new Set(["http", "fetch", "xhr"]);

// A request breadcrumb without its query or fragment, and its url cut to the
// origin and path; a navigation breadcrumb with both ends cut the same way.
// Any breadcrumb's message loses its Blob paths. Other breadcrumbs, and any
// with nothing to cut, pass through as they are.
export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb {
  const scrubbed = withoutRequestQuery(breadcrumb);
  if (typeof scrubbed.message !== "string") return scrubbed;
  const message = withoutBlobPaths(scrubbed.message);
  return message === scrubbed.message ? scrubbed : { ...scrubbed, message };
}

function withoutRequestQuery(breadcrumb: Breadcrumb): Breadcrumb {
  if (breadcrumb.category === "navigation" && breadcrumb.data) {
    const data = { ...breadcrumb.data };
    for (const key of ["from", "to"]) {
      if (typeof data[key] === "string") data[key] = canonicalFileUrl(data[key]);
    }
    return { ...breadcrumb, data };
  }
  const isRequest = breadcrumb.type === "http" || REQUEST_CRUMBS.has(breadcrumb.category ?? "");
  if (!isRequest || !breadcrumb.data) return breadcrumb;
  const data = { ...breadcrumb.data };
  delete data["http.query"];
  delete data["http.fragment"];
  if (typeof data.url === "string") data.url = scrubUrl(data.url);
  return { ...breadcrumb, data };
}

const QUERY_KEYS = ["http.query", "url.query", "http.fragment", "url.fragment"];
// Full addresses (outgoing requests), the plain `url` a browser fetch span
// keeps, and `http.target`, the path and query of an incoming request.
const URL_KEYS = ["url.full", "http.url", "url", "http.target"];
// The path of a request sent to a Blob host, which `server.address` names.
const PATH_KEYS = ["url.path", "http.target"];

// A span's or the trace's data with no query or fragment, its addresses cut to
// the origin and path, no Blob path in any text, and no path at all on a
// request to a Blob host.
function scrubData<D extends Record<string, unknown>>(data: D): D {
  const out: Record<string, unknown> = { ...data };
  for (const key of QUERY_KEYS) delete out[key];
  for (const key of URL_KEYS) {
    if (typeof out[key] === "string") out[key] = canonicalFileUrl(out[key]);
  }
  for (const [key, value] of Object.entries(out)) {
    if (typeof value === "string") out[key] = withoutBlobPaths(value);
    else if (Array.isArray(value)) out[key] = value.map((v) => (typeof v === "string" ? withoutBlobPaths(v) : v));
  }
  const server = out["server.address"];
  if (typeof server === "string" && BLOB_HOST.test(server)) {
    for (const key of PATH_KEYS) {
      if (key in out) out[key] = FILE_PATH;
    }
  }
  return out as D;
}

// A transaction whose trace context, spans and request carry no query or
// fragment, whose addresses are cut to the origin and path, and whose span
// descriptions and name hold no Blob path.
export function scrubTransaction<E extends Event>(event: E): E {
  const trace = event.contexts?.trace;
  return {
    ...event,
    ...(typeof event.transaction === "string" && { transaction: withoutBlobPaths(event.transaction) }),
    ...(event.request && { request: requestWithoutQuery(event.request) }),
    ...(trace?.data && {
      contexts: { ...event.contexts, trace: { ...trace, data: scrubData(trace.data) } },
    }),
    ...(event.spans && {
      spans: event.spans.map((span) => ({
        ...span,
        ...(span.data && { data: scrubData(span.data) }),
        ...(typeof span.description === "string" && { description: withoutBlobPaths(span.description) }),
      })),
    }),
  };
}

// The largest CSP violation report /api/csp-report reads, in bytes.
export const CSP_REPORT_MAX_BYTES = 8192;

// The fields of a CSP report that hold an address.
const CSP_URL_FIELDS = ["document-uri", "referrer", "blocked-uri", "source-file"];

// A CSP violation report as it may leave the site: each address cut to its
// origin and path with no Blob path, a field that should hold an address but
// holds something else dropped, and the script sample (the start of an
// inline script, which may hold anything the page wrote) gone. Other fields
// pass through. A new object; never throws.
export function scrubCspReport(report: Record<string, unknown>): Record<string, unknown> {
  if (typeof report !== "object" || report === null || Array.isArray(report)) return {};
  const out: Record<string, unknown> = { ...report };
  for (const field of CSP_URL_FIELDS) {
    if (!(field in out)) continue;
    const value = out[field];
    if (typeof value === "string") out[field] = scrubUrl(value);
    else delete out[field];
  }
  delete out["script-sample"];
  return out;
}

// A Sentry project's security endpoint, which takes CSP reports, from its DSN
// (protocol://key@host[/path]/project). Throws on a DSN without a key or a
// project id.
export function securityEndpoint(dsn: string): string {
  const u = new URL(dsn);
  const segments = u.pathname.split("/").filter(Boolean);
  const project = segments.pop();
  if (!u.username || !project) throw new Error("The Sentry DSN has no key or project id.");
  const path = segments.length ? `/${segments.join("/")}` : "";
  return `${u.protocol}//${u.host}${path}/api/${project}/security/?sentry_key=${u.username}`;
}

// The request that forwards a CSP report to Sentry: a POST to the project's
// security endpoint, carrying the scrubbed report and the visitor's browser
// (Sentry reads it from the User-Agent).
export function cspForward(
  report: Record<string, unknown>,
  userAgent: string | null | undefined,
  dsn: string,
): { url: string; init: RequestInit } {
  const headers: Record<string, string> = { "Content-Type": "application/csp-report" };
  if (userAgent) headers["User-Agent"] = userAgent;
  return {
    url: securityEndpoint(dsn),
    init: { method: "POST", headers, body: JSON.stringify({ "csp-report": scrubCspReport(report) }) },
  };
}

// The Node server's default integrations without the one that drops an event
// like the last one sent. It compares words and stack, never tags, so a
// second client's failure right after a first would be lost. The browser
// keeps it: a page can throw the same error on every render.
export function keepRepeats<T extends { name: string }>(defaults: T[]): T[] {
  return defaults.filter((integration) => integration.name !== "Dedupe");
}

export const sharedOptions = {
  // 10% of traces in production stays inside the free tier's quota.
  tracesSampleRate: process.env.NODE_ENV === "production" ? 0.1 : 1,
  // Sentry collects everything it can unless told not to, visitors' IP
  // addresses and form contents included, so every kind is named here and
  // off. The type fails the build when an update adds a kind to decide on.
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: { request: false, response: false },
    httpBodies: [],
    urlQueryParams: false,
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    stackFrameVariables: false,
    // Lines of the site's own code around each frame, not data.
    frameContextLines: 7,
  } satisfies ExhaustiveDataCollection,
  // A trace is sent whole, once it ends. Sentry's default streams its spans
  // one by one and never calls beforeSendTransaction, so nothing would cut
  // the addresses in them.
  traceLifecycle: "static" as const,
  // A message carries no stack trace, so Sentry groups it by its words.
  attachStacktrace: false,
  beforeSend: scrub,
  beforeBreadcrumb: scrubBreadcrumb,
  beforeSendTransaction: scrubTransaction,
};
