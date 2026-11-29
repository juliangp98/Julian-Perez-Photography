// Options every Sentry config shares (server, edge, browser). Client details
// never leave: request bodies, headers and cookies are dropped, and so are the
// local variables of stack frames, which would carry emails and messages.
// Queries and fragments are stripped from breadcrumbs, spans, the event's own
// request and Next's request context, and their addresses cut to the origin
// and path: a file address sent to Blob as ?url=, a Supabase filter on an
// email, a search for a client or a sign-in link's token never reaches Sentry
// in an error, a transaction or a breadcrumb. Session Replay records page
// addresses as they are, and passes through none of these hooks.

import type { Breadcrumb, ErrorEvent, Event } from "@sentry/nextjs";
import { canonicalFileUrl } from "./src/lib/uploads";

export const DSN =
  process.env.NEXT_PUBLIC_SENTRY_DSN ||
  "https://f2af901b1c20bb748d4c8b37f7d938d6@o4511373294764032.ingest.us.sentry.io/4511373373341696";

// The request an event records: its address without query or fragment, and
// its method. The query string and headers (the Referer among them) go.
function requestWithoutQuery(request: NonNullable<Event["request"]>): NonNullable<Event["request"]> {
  return {
    ...(typeof request.url === "string" && { url: canonicalFileUrl(request.url) }),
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
// Other breadcrumbs pass through as they are.
export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb {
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
  if (typeof data.url === "string") data.url = canonicalFileUrl(data.url);
  return { ...breadcrumb, data };
}

const QUERY_KEYS = ["http.query", "url.query", "http.fragment", "url.fragment"];
// Full addresses (outgoing requests), the plain `url` a browser fetch span
// keeps, and `http.target`, the path and query of an incoming request.
const URL_KEYS = ["url.full", "http.url", "url", "http.target"];

function withoutQuery<D extends Record<string, unknown>>(data: D): D {
  const out: Record<string, unknown> = { ...data };
  for (const key of QUERY_KEYS) delete out[key];
  for (const key of URL_KEYS) {
    if (typeof out[key] === "string") out[key] = canonicalFileUrl(out[key]);
  }
  return out as D;
}

// A transaction whose trace context, spans and request carry no query or
// fragment, and whose addresses are cut to the origin and path.
export function scrubTransaction<E extends Event>(event: E): E {
  const trace = event.contexts?.trace;
  return {
    ...event,
    ...(event.request && { request: requestWithoutQuery(event.request) }),
    ...(trace?.data && {
      contexts: { ...event.contexts, trace: { ...trace, data: withoutQuery(trace.data) } },
    }),
    ...(event.spans && {
      spans: event.spans.map((span) => (span.data ? { ...span, data: withoutQuery(span.data) } : span)),
    }),
  };
}

export const sharedOptions = {
  // 10% of traces in production stays inside the free tier's quota.
  tracesSampleRate: process.env.NODE_ENV === "production" ? 0.1 : 1,
  sendDefaultPii: false,
  beforeSend: scrub,
  beforeBreadcrumb: scrubBreadcrumb,
  beforeSendTransaction: scrubTransaction,
};
