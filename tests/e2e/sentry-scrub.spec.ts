import { test, expect } from "@playwright/test";
import type { Breadcrumb, ErrorEvent, Event } from "@sentry/nextjs";
import { scrub, scrubBreadcrumb, scrubTransaction, sharedOptions } from "../../sentry.shared";

// What reaches Sentry from a request (sentry.shared.ts): a file address sent to
// Blob as ?url=, a Supabase filter on an email, a search for a client or a
// sign-in link's token never appears in a breadcrumb, a span or the event's own
// request. Run without a browser or server.

const FILE = "https://store.public.blob.vercel-storage.com/portal/x";
const BLOB_LOOKUP = `https://vercel.com/api/blob?url=${encodeURIComponent(FILE)}`;

test("every Sentry config gets the scrubbers", () => {
  expect(sharedOptions.beforeBreadcrumb).toBe(scrubBreadcrumb);
  expect(sharedOptions.beforeSendTransaction).toBe(scrubTransaction);
});

test("a request breadcrumb loses its query and fragment", () => {
  const crumb: Breadcrumb = {
    type: "http",
    category: "http",
    data: {
      "http.method": "GET",
      url: "https://vercel.com/api/blob",
      "http.query": `?url=${FILE}`,
      "http.fragment": "#top",
      status_code: 200,
    },
  };
  const scrubbed = scrubBreadcrumb(crumb);
  expect(scrubbed.data).toEqual({ "http.method": "GET", url: "https://vercel.com/api/blob", status_code: 200 });
  // The original is left as it was.
  expect(crumb.data?.["http.query"]).toBe(`?url=${FILE}`);
});

test("a fetch or XHR breadcrumb's url is cut to the origin and path", () => {
  for (const category of ["fetch", "xhr"]) {
    const scrubbed = scrubBreadcrumb({
      category,
      data: { method: "GET", url: `https://example.supabase.co/rest/v1/client_records?email=eq.someone%40example.com#x` },
    });
    expect(scrubbed.data?.url, category).toBe("https://example.supabase.co/rest/v1/client_records");
  }
  // A relative address too.
  expect(scrubBreadcrumb({ category: "fetch", data: { url: "/api/upload?x=1" } }).data?.url).toBe("/api/upload");
});

test("a navigation breadcrumb's ends lose their queries", () => {
  const crumb: Breadcrumb = {
    category: "navigation",
    data: { from: "/admin/projects?q=someone%40example.com", to: "/portal/verify?token=abc#x" },
  };
  expect(scrubBreadcrumb(crumb).data).toEqual({ from: "/admin/projects", to: "/portal/verify" });
  expect(crumb.data?.from).toBe("/admin/projects?q=someone%40example.com");
});

test("other breadcrumbs pass through untouched", () => {
  const crumb: Breadcrumb = { category: "ui.click", message: "button" };
  expect(scrubBreadcrumb(crumb)).toBe(crumb);
  const plain: Breadcrumb = { category: "fetch", message: "no data" };
  expect(scrubBreadcrumb(plain)).toBe(plain);
});

test("an incoming request's target, a browser fetch span and the event's request lose their queries", () => {
  const event: Event = {
    type: "transaction",
    request: {
      url: "https://site.example/admin/projects?q=someone%40example.com",
      method: "GET",
      query_string: "q=someone%40example.com",
      headers: { Referer: "https://site.example/admin/projects?q=someone%40example.com" },
    },
    contexts: {
      trace: { trace_id: "t", span_id: "s", data: { "http.target": "/portal/verify?token=abc", "http.method": "GET" } },
    },
    spans: [
      {
        span_id: "a",
        trace_id: "t",
        start_timestamp: 0,
        data: { url: "/admin/projects?q=someone%40example.com&_rsc=1", type: "fetch" },
      },
      {
        span_id: "b",
        trace_id: "t",
        start_timestamp: 0,
        data: { url: "https://vercel.com/api/blob/?pathname=questionnaires/s/1-a.jpg", type: "fetch" },
      },
    ],
  };
  const scrubbed = scrubTransaction(event);
  expect(scrubbed.request).toEqual({ url: "https://site.example/admin/projects", method: "GET" });
  expect(scrubbed.contexts?.trace?.data).toEqual({ "http.target": "/portal/verify", "http.method": "GET" });
  expect(scrubbed.spans?.[0].data).toEqual({ url: "/admin/projects", type: "fetch" });
  expect(scrubbed.spans?.[1].data.url).toBe("https://vercel.com/api/blob/");
  const text = JSON.stringify(scrubbed);
  for (const kept of ["someone", "token=", "pathname="]) expect(text).not.toContain(kept);
});

test("an error event's request keeps only its address without the query, and its method", () => {
  const event: ErrorEvent = {
    type: undefined,
    request: {
      url: "https://site.example/portal/verify?token=abc",
      method: "GET",
      query_string: "token=abc",
      headers: { Referer: "https://site.example/portal?email=someone%40example.com" },
      data: "body",
    },
  };
  expect(scrub(event).request).toEqual({ url: "https://site.example/portal/verify", method: "GET" });
});

test("Next's request context keeps its path without the query", () => {
  const event: ErrorEvent = {
    type: undefined,
    contexts: {
      nextjs: {
        request_path: "/admin/projects?q=someone%40example.com",
        router_kind: "App Router",
        router_path: "/admin/projects",
        route_type: "render",
      },
    },
  };
  expect(scrub(event).contexts?.nextjs).toEqual({
    request_path: "/admin/projects",
    router_kind: "App Router",
    router_path: "/admin/projects",
    route_type: "render",
  });
});

test("a transaction's trace and spans carry no query, and full addresses are cut", () => {
  const event: Event = {
    type: "transaction",
    contexts: {
      trace: {
        trace_id: "t",
        span_id: "s",
        data: { "url.full": "https://site.example/api/x?email=someone%40example.com", "url.query": "email=someone%40example.com", "http.route": "/api/x" },
      },
    },
    spans: [
      {
        span_id: "a",
        trace_id: "t",
        start_timestamp: 0,
        data: {
          "url.full": BLOB_LOOKUP,
          "http.url": BLOB_LOOKUP,
          "http.query": `url=${FILE}`,
          "url.fragment": "top",
          "http.fragment": "top",
          "http.method": "GET",
        },
      },
      { span_id: "b", trace_id: "t", start_timestamp: 0, data: { "db.system": "postgresql" } },
    ],
  };
  const scrubbed = scrubTransaction(event);
  expect(scrubbed.contexts?.trace?.data).toEqual({ "url.full": "https://site.example/api/x", "http.route": "/api/x" });
  expect(scrubbed.spans?.[0].data).toEqual({
    "url.full": "https://vercel.com/api/blob",
    "http.url": "https://vercel.com/api/blob",
    "http.method": "GET",
  });
  expect(scrubbed.spans?.[1].data).toEqual({ "db.system": "postgresql" });
  expect(JSON.stringify(scrubbed)).not.toContain("someone");
  expect(JSON.stringify(scrubbed)).not.toContain("portal/x");
  // The original is left as it was.
  expect(event.spans?.[0].data["url.full"]).toBe(BLOB_LOOKUP);
});
