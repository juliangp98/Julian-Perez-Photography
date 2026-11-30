import { test, expect } from "@playwright/test";
import type { Breadcrumb, ErrorEvent, Event } from "@sentry/nextjs";
import { scrub, scrubBreadcrumb, scrubTransaction, sharedOptions, withoutBlobPaths } from "../../sentry.shared";

// What reaches Sentry from a request (sentry.shared.ts): a file address sent to
// Blob as ?url=, a Supabase filter on an email, a search for a client or a
// sign-in link's token never appears in a breadcrumb, a span or the event's own
// request, and a stored file's own Blob address never carries its path (the
// file's name) anywhere in the event. Run without a browser or server.

const STORE = "https://store.private.blob.vercel-storage.com";
const FILE = `${STORE}/portal/x`;
const BLOB_LOOKUP = `https://vercel.com/api/blob?url=${encodeURIComponent(FILE)}`;
// A stored file the server reads straight from its own address, as the file
// route does: the path holds the file's name.
const FILE_NAME = "1714000000000-floor-plan";
const OBJECT = `${STORE}/portal/${FILE_NAME}.pdf`;
const CUT = `${STORE}/[file]`;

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

test("a Blob file address is cut to its store's origin, wherever it is in a text", () => {
  expect(withoutBlobPaths(OBJECT)).toBe(CUT);
  expect(withoutBlobPaths(`GET ${OBJECT}`)).toBe(`GET ${CUT}`);
  // Several in one text, a query, a fragment, a port, an encoded name, either access,
  // any case.
  expect(
    withoutBlobPaths(
      `read ${OBJECT}?download=1 then https://STORE.Public.Blob.Vercel-Storage.com:443/films/a%20b.mp4#t=1 done`,
    ),
  ).toBe(`read ${CUT} then https://STORE.Public.Blob.Vercel-Storage.com:443/[file] done`);
  // An address keeps apostrophes, commas and brackets unencoded, so they don't end the cut.
  expect(withoutBlobPaths(`${STORE}/portal/it's,%20a%20plan%20(1).pdf`)).toBe(CUT);
  // A double quote ends it, so the text around stays.
  expect(withoutBlobPaths(`{"url":"${OBJECT}","ok":true}`)).toBe(`{"url":"${CUT}","ok":true}`);
  // Already cut, it stays the same.
  expect(withoutBlobPaths(CUT)).toBe(CUT);
  // The site's own file links name no file; other addresses and a bare store origin stay.
  for (const kept of [
    "/files/7d1c1c3e-1f0a-4b7e-9a39-0c6f3c3b2f10/0123456789abcdef",
    "https://site.example/files/7d1c1c3e-1f0a-4b7e-9a39-0c6f3c3b2f10/0123456789abcdef",
    "https://vercel.com/api/blob/",
    "https://blob.vercel-storage.com/portal/x.pdf",
    STORE,
    "GET",
  ]) {
    expect(withoutBlobPaths(kept), kept).toBe(kept);
  }
});

test("a fetch span to a stored file keeps no path: description, addresses and url.path", () => {
  // Shaped as Node's fetch instrumentation (undici) records the file route's read.
  const event: Event = {
    type: "transaction",
    transaction: "GET /files/[projectId]/[key]",
    contexts: {
      trace: {
        trace_id: "t",
        span_id: "s",
        data: { "http.route": "/files/[projectId]/[key]", "otel.status_description": `fetch failed: ${OBJECT}` },
      },
    },
    spans: [
      {
        span_id: "a",
        trace_id: "t",
        start_timestamp: 0,
        op: "http.client",
        description: `GET ${OBJECT}`,
        data: {
          "http.request.method": "GET",
          "http.request.method_original": "GET",
          "url.full": OBJECT,
          "url.path": `/portal/${FILE_NAME}.pdf`,
          "url.query": "",
          "url.scheme": "https",
          "server.address": "store.private.blob.vercel-storage.com",
          "server.port": 443,
          url: OBJECT,
          "http.response.status_code": 200,
          "sentry.op": "http.client",
        },
      },
      {
        // An older http span names its path http.target.
        span_id: "b",
        trace_id: "t",
        start_timestamp: 0,
        data: {
          "server.address": "store.private.blob.vercel-storage.com",
          "http.target": `/portal/${FILE_NAME}.pdf?x=1`,
          "error.type": [`read ${OBJECT}`, "aborted"],
        },
      },
      {
        // A request elsewhere keeps its path.
        span_id: "c",
        trace_id: "t",
        start_timestamp: 0,
        description: "PUT https://vercel.com/api/blob/",
        data: { "server.address": "vercel.com", "url.path": "/api/blob/", "url.full": "https://vercel.com/api/blob/" },
      },
    ],
  };
  const scrubbed = scrubTransaction(event);
  expect(scrubbed.transaction).toBe("GET /files/[projectId]/[key]");
  expect(scrubbed.contexts?.trace?.data).toEqual({
    "http.route": "/files/[projectId]/[key]",
    "otel.status_description": `fetch failed: ${CUT}`,
  });
  expect(scrubbed.spans?.[0].description).toBe(`GET ${CUT}`);
  expect(scrubbed.spans?.[0].data).toEqual({
    "http.request.method": "GET",
    "http.request.method_original": "GET",
    "url.full": CUT,
    "url.path": "/[file]",
    "url.scheme": "https",
    "server.address": "store.private.blob.vercel-storage.com",
    "server.port": 443,
    url: CUT,
    "http.response.status_code": 200,
    "sentry.op": "http.client",
  });
  expect(scrubbed.spans?.[1].data).toEqual({
    "server.address": "store.private.blob.vercel-storage.com",
    "http.target": "/[file]",
    "error.type": [`read ${CUT}`, "aborted"],
  });
  expect(scrubbed.spans?.[2].description).toBe("PUT https://vercel.com/api/blob/");
  expect(scrubbed.spans?.[2].data).toEqual(event.spans?.[2].data);
  const text = JSON.stringify(scrubbed);
  for (const kept of [FILE_NAME, "floor-plan", ".pdf", "/portal/"]) expect(text).not.toContain(kept);
  // The original is left as it was.
  expect(event.spans?.[0].description).toBe(`GET ${OBJECT}`);
  expect(event.spans?.[0].data["url.path"]).toBe(`/portal/${FILE_NAME}.pdf`);
});

test("a breadcrumb for a stored file keeps no path, in its url or its message", () => {
  const request: Breadcrumb = {
    type: "http",
    category: "http",
    data: { url: OBJECT, "http.method": "GET", "http.query": "?download=1", status_code: 200 },
  };
  const logged: Breadcrumb = { category: "console", level: "warning", message: `Couldn't read ${OBJECT} for now` };
  const scrubbedRequest = scrubBreadcrumb(request);
  const scrubbedLogged = scrubBreadcrumb(logged);
  expect(scrubbedRequest.data).toEqual({ url: CUT, "http.method": "GET", status_code: 200 });
  expect(scrubbedLogged).toEqual({ category: "console", level: "warning", message: `Couldn't read ${CUT} for now` });
  // An error event's own request is cut the same way.
  const event: ErrorEvent = { type: undefined, request: { url: `${OBJECT}?download=1`, method: "GET" } };
  const scrubbedEvent = scrub(event);
  expect(scrubbedEvent.request).toEqual({ url: CUT, method: "GET" });
  const text = JSON.stringify({ ...scrubbedEvent, breadcrumbs: [scrubbedRequest, scrubbedLogged] });
  for (const kept of [FILE_NAME, "floor-plan", ".pdf", "/portal/", "download"]) expect(text).not.toContain(kept);
  // The originals are left as they were.
  expect(request.data?.url).toBe(OBJECT);
  expect(logged.message).toBe(`Couldn't read ${OBJECT} for now`);
});
