import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import type { Breadcrumb, ErrorEvent, Event } from "@sentry/nextjs";
import {
  cspForward,
  scrub,
  scrubBreadcrumb,
  scrubCspReport,
  scrubTransaction,
  securityEndpoint,
  sentryEnabled,
  sharedOptions,
  withoutBlobPaths,
} from "../../sentry.shared";
import {
  addressOnly,
  campaignAddress,
  fromAd,
  recordable,
  safeReferrer,
  speedInsightsEvent,
  transitionTarget,
  vercelAnalyticsEvent,
} from "../../src/lib/recording";

// What reaches Sentry from a request (sentry.shared.ts): a file address sent to
// Blob as ?url=, a Supabase filter on an email, a search for a client or a
// sign-in link's token never appears in a breadcrumb, a span or the event's own
// request, and a stored file's own Blob address never carries its path (the
// file's name) anywhere in the event. Run without a browser or server. Below
// them, the rule for which pages analytics may count and what its hits carry
// (src/lib/recording.ts), the CSP reports the site forwards, and when Sentry
// runs at all.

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

// The real SDK set up as the Node server's is, in a process of its own
// (support/sentry-send.ts). It holds the whole path, so an update that starts
// collecting something new, or stops calling a scrubber, fails here. The edge
// and browser SDKs take the same options but don't run in this test.
test("nothing private in a request reaches Sentry, in an error, a message or a trace", async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "tests/e2e/support/sentry-send.ts"],
    { timeout: 30_000 },
  );
  const { sent, secrets } = JSON.parse(stdout) as { sent: { type: string; text: string }[]; secrets: string[] };
  expect(sent.filter((s) => s.type === "event")).toHaveLength(3);
  // Two clients with the same trouble are two reports.
  for (const project of ["first", "second"]) {
    expect(sent.filter((s) => s.text.includes(`"project":"${project}"`)), project).toHaveLength(1);
  }
  expect(sent.some((s) => s.type === "transaction")).toBe(true);
  for (const { type, text } of sent) {
    for (const secret of secrets) expect(text, `${type} holds ${secret}`).not.toContain(secret);
    expect(text, `${type} names a visitor`).not.toMatch(/"(ip_address|user)":/);
  }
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
        status: "ok",
        data: { url: "/admin/projects?q=someone%40example.com&_rsc=1", type: "fetch" },
      },
      {
        span_id: "b",
        trace_id: "t",
        start_timestamp: 0,
        status: "ok",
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
        status: "ok",
        data: {
          "url.full": BLOB_LOOKUP,
          "http.url": BLOB_LOOKUP,
          "http.query": `url=${FILE}`,
          "url.fragment": "top",
          "http.fragment": "top",
          "http.method": "GET",
        },
      },
      { span_id: "b", trace_id: "t", start_timestamp: 0, status: "ok", data: { "db.system": "postgresql" } },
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
        status: "ok",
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
        status: "ok",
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
        status: "ok",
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

// ── Analytics (src/lib/recording.ts) ──

const SITE = "https://site.example";
const PROJECT = "0f0e3c1a-1111-4222-8333-444455556666";
const FILE_KEY = "0123456789abcdef";

test("analytics counts public pages, and form pages whose query holds only a service, a bundle, campaign tags or click ids", () => {
  for (const path of [
    "/",
    "/portfolio?utm_source=ig",
    "/questionnaire/weddings",
    "/inquire",
    "/inquire?service=weddings",
    "/inquire?service=maternity&bundle=maternity-newborn",
    "/inquire?utm_source=ig&fbclid=x",
    // Only the private routes themselves, not a path that starts with the same letters.
    "/administrator",
    "/portalx",
  ]) {
    expect(recordable(`${SITE}${path}`), path).toBe(true);
  }
  // A URL object as well as a string.
  expect(recordable(new URL(`${SITE}/inquire?service=weddings`))).toBe(true);
});

test("analytics never counts a private page, a keyed or prefilled form link, or an address it can't parse", () => {
  for (const path of [
    "/admin",
    "/admin/projects?q=x",
    `/portal/projects/${PROJECT}`,
    `/files/${PROJECT}/${FILE_KEY}`,
    "/studio",
    "/client/x",
    `/questionnaire/weddings?project=${PROJECT}&key=k`,
    "/inquire?email=someone%40example.com",
    "/inquire?service=weddings&email=a",
    "/inquire?service=Bad%20Value",
    "/inquire?service=maternity&bundle=Bad%20Value",
    "/inquire?service=maternity&bundle=someone%40example.com",
    // A service or a bundle only on /inquire.
    "/questionnaire/weddings?service=weddings",
    "/questionnaire/maternity?bundle=maternity-newborn",
    // Campaign keys are exact-case.
    "/inquire?UTM_SOURCE=x",
    // An escaped spelling of a private or form path.
    "/%61dmin/projects?q=x",
    "/inquir%65?email=a",
    "/%E0%A4%A",
  ]) {
    expect(recordable(`${SITE}${path}`), path).toBe(false);
  }
  for (const bad of ["/portfolio", "portfolio", "", null, undefined]) {
    expect(recordable(bad), String(bad)).toBe(false);
  }
});

test("a visit is from an ad when its address carries a click id with a value", () => {
  for (const path of ["/?gclid=x", "/services/weddings?fbclid=x", "/inquire?utm_source=ig&fbclid=x"]) {
    expect(fromAd(`${SITE}${path}`), path).toBe(true);
  }
  for (const path of ["/", "/?gclid=", "/?fbclid=", "/?utm_medium=cpc", "/portfolio#gclid=x"]) {
    expect(fromAd(`${SITE}${path}`), path).toBe(false);
  }
  for (const bad of ["/?gclid=x", null, undefined]) {
    expect(fromAd(bad), String(bad)).toBe(false);
  }
});

test("a router transition is judged by the address it resolves to", () => {
  const project = `${SITE}/admin/projects/${PROJECT}`;
  expect(recordable(transitionTarget("?compose=x#compose", project))).toBe(false);
  expect(recordable(transitionTarget("#top", `${SITE}/admin/links`))).toBe(false);
  expect(recordable(transitionTarget("/admin/projects?q=x", `${SITE}/`))).toBe(false);
  expect(recordable(transitionTarget("?a=1", `${SITE}/portfolio`))).toBe(true);
  expect(transitionTarget("?a=1", `${SITE}/portfolio`)?.href).toBe(`${SITE}/portfolio?a=1`);
  // An href that can't resolve gives nothing, which is never counted.
  expect(transitionTarget("/x", "not an address")).toBeNull();
  expect(recordable(transitionTarget("/x", "not an address"))).toBe(false);
});

test("a counted address keeps its origin, path and campaign tags, and nothing else", () => {
  expect(campaignAddress(`${SITE}/?utm_source=ig&utm_medium=bio&fbclid=x&email=a%40b.c#f`)).toBe(
    `${SITE}/?utm_source=ig&utm_medium=bio`,
  );
  // Exact-case keys, and only tags with a value.
  expect(campaignAddress(`${SITE}/?UTM_SOURCE=x`)).toBe(`${SITE}/`);
  expect(campaignAddress(`${SITE}/?utm_source=`)).toBe(`${SITE}/`);
  // Each tag once, in a fixed order.
  expect(campaignAddress(`${SITE}/p?utm_medium=bio&utm_source=ig&utm_source=fb&utm_id=7`)).toBe(
    `${SITE}/p?utm_source=ig&utm_medium=bio&utm_id=7`,
  );
  expect(addressOnly(`${SITE}/portfolio?utm_source=ig#top`)).toBe(`${SITE}/portfolio`);
});

test("a referrer never names a private page or carries a query", () => {
  expect(safeReferrer("", SITE)).toBe("");
  expect(safeReferrer("https://google.com/search?q=x", SITE)).toBe("https://google.com/search");
  expect(safeReferrer(`${SITE}/portfolio?utm=1`, SITE)).toBe(`${SITE}/portfolio`);
  for (const path of ["/admin/projects?q=x", `/portal/projects/${PROJECT}`, "/questionnaire/weddings?key=k"]) {
    expect(safeReferrer(`${SITE}${path}`, SITE), path).toBe(SITE);
  }
});

test("Vercel Analytics and Speed Insights drop events from pages that aren't counted", () => {
  expect(vercelAnalyticsEvent({ type: "pageview", url: `${SITE}/questionnaire/weddings?key=k` })).toBeNull();
  expect(vercelAnalyticsEvent({ type: "event", url: `${SITE}/?utm_source=ig&x=1` })).toEqual({
    type: "event",
    url: `${SITE}/?utm_source=ig`,
  });
  expect(speedInsightsEvent({ type: "vital", url: `${SITE}/portal/projects/${PROJECT}` })).toBeNull();
  expect(speedInsightsEvent({ type: "vital", url: `${SITE}/?utm_source=ig`, route: "/" })).toEqual({
    type: "vital",
    url: `${SITE}/`,
    route: "/",
  });
});

// ── CSP violation reports (/api/csp-report) ──

const LIVE_DSN =
  "https://f2af901b1c20bb748d4c8b37f7d938d6@o4511373294764032.ingest.us.sentry.io/4511373373341696";
const LIVE_ENDPOINT =
  "https://o4511373294764032.ingest.us.sentry.io/api/4511373373341696/security/?sentry_key=f2af901b1c20bb748d4c8b37f7d938d6";

test("a CSP report's addresses are cut, and its script sample goes", () => {
  const report = {
    "document-uri": `${SITE}/questionnaire/weddings?project=${PROJECT}&key=k`,
    referrer: `${SITE}/admin/projects?q=someone%40example.com`,
    "blocked-uri": `${OBJECT}?download=1`,
    "source-file": `${SITE}/_next/static/chunks/app.js?v=1`,
    "script-sample": "const email = 'someone@example.com'",
    "violated-directive": "connect-src",
    "line-number": 12,
  };
  expect(scrubCspReport(report)).toEqual({
    "document-uri": `${SITE}/questionnaire/weddings`,
    referrer: `${SITE}/admin/projects`,
    "blocked-uri": CUT,
    "source-file": `${SITE}/_next/static/chunks/app.js`,
    "violated-directive": "connect-src",
    "line-number": 12,
  });
  // The original is left as it was.
  expect(report["script-sample"]).toBeDefined();
  // A field that isn't there stays away; one that holds no address is dropped.
  const plain = scrubCspReport({ "document-uri": `${SITE}/`, "blocked-uri": "inline" });
  expect(plain).toEqual({ "document-uri": `${SITE}/`, "blocked-uri": "inline" });
  expect("source-file" in plain).toBe(false);
  expect(scrubCspReport({ "document-uri": 42, "violated-directive": "img-src" })).toEqual({
    "violated-directive": "img-src",
  });
  // Never throws, whatever arrives.
  for (const odd of [null, [], "text", { referrer: null }]) {
    expect(() => scrubCspReport(odd as unknown as Record<string, unknown>), JSON.stringify(odd)).not.toThrow();
  }
});

test("a DSN gives its project's security endpoint", () => {
  expect(securityEndpoint(LIVE_DSN)).toBe(LIVE_ENDPOINT);
  expect(securityEndpoint("https://key123@o1.ingest.example/42")).toBe(
    "https://o1.ingest.example/api/42/security/?sentry_key=key123",
  );
});

test("a CSP report is forwarded scrubbed, with the visitor's browser", () => {
  const { url, init } = cspForward(
    { "document-uri": `${SITE}/inquire?email=someone%40example.com`, "script-sample": "x", "violated-directive": "img-src" },
    "Mozilla/5.0 Test",
    LIVE_DSN,
  );
  expect(url).toBe(LIVE_ENDPOINT);
  expect(init.method).toBe("POST");
  expect(init.headers).toEqual({ "Content-Type": "application/csp-report", "User-Agent": "Mozilla/5.0 Test" });
  expect(JSON.parse(String(init.body))).toEqual({
    "csp-report": { "document-uri": `${SITE}/inquire`, "violated-directive": "img-src" },
  });
  expect(String(init.body)).not.toContain("someone");
});

// ── When Sentry runs ──

test("Sentry runs outside local dev, in dev only when asked, and never in the e2e suite", () => {
  expect(sentryEnabled(undefined, "development", undefined)).toBe(false);
  expect(sentryEnabled("1", "development", undefined)).toBe(true);
  expect(sentryEnabled(undefined, "production", undefined)).toBe(true);
  expect(sentryEnabled(undefined, "production", "1")).toBe(false);
  expect(sentryEnabled("1", "development", "1")).toBe(false);
});
