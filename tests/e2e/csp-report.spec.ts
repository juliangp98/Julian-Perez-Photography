import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "./support/fixtures";
import type { Forwarded, Receiver } from "./support/csp-forward";
import { runScript } from "./support/run-script";
import { CSP_REPORT_MAX_BYTES } from "../../sentry.shared";

// /api/csp-report, the report-uri of the site's report-only CSP
// (next.config.ts). A browser posts each violation as application/csp-report;
// the route scrubs it and answers 204. What the scrub keeps and what the
// forward to Sentry carries are checked without a server in
// sentry-scrub.spec.ts; the suite's Sentry is off, so the site it runs forwards
// nothing, and the forward itself is run in a script with Sentry on
// (support/csp-forward.ts). A body that isn't a report is a 400, and one over the cap a 413,
// whether its length is declared or it arrives as a stream with none. Each
// test posts from an address of its own, so the route's rate limit never
// carries over from one to the next.

const post = (request: APIRequestContext, body: string, ip: string) =>
  request.post("/api/csp-report", {
    headers: { "content-type": "application/csp-report", "x-forwarded-for": ip },
    data: body,
  });

// A violation as Chromium reports it, from a page with a query.
const report = {
  "csp-report": {
    "document-uri": "http://localhost:3100/?utm_source=probe&x=1",
    referrer: "",
    "violated-directive": "connect-src",
    "effective-directive": "connect-src",
    "original-policy": "default-src 'self'; report-uri /api/csp-report",
    disposition: "report",
    "blocked-uri": "https://example.com/?probe=1",
    "status-code": 200,
    "script-sample": "",
  },
};

test("a browser's violation report is taken with a 204", async ({ request }) => {
  const res = await post(request, JSON.stringify(report), "10.99.26.1");
  expect(res.status()).toBe(204);
  expect(await res.text()).toBe("");
});

test("a body that isn't a violation report is a 400", async ({ request }) => {
  const notJson = await post(request, "not json", "10.99.26.2");
  expect(notJson.status()).toBe(400);
  expect(await notJson.json()).toEqual({ error: "Invalid JSON" });

  for (const body of [{}, { "csp-report": "x" }, { report: report["csp-report"] }]) {
    const res = await post(request, JSON.stringify(body), "10.99.26.2");
    expect(res.status(), JSON.stringify(body)).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid request." });
  }
});

test("a report over the size cap is a 413", async ({ request }) => {
  const body = JSON.stringify({
    "csp-report": { ...report["csp-report"], "script-sample": "x".repeat(CSP_REPORT_MAX_BYTES + 1024) },
  });
  expect(body.length).toBeGreaterThan(9 * 1024);
  const res = await post(request, body, "10.99.26.3");
  expect(res.status()).toBe(413);
  expect(await res.json()).toEqual({ error: "Too large." });
});

test("a streamed report over the size cap is a 413", async ({ baseURL }) => {
  // A streamed body has no Content-Length, so the cap is met while reading.
  const prefix = new TextEncoder().encode('{"csp-report":{"script-sample":"');
  const chunk = new TextEncoder().encode("x".repeat(1024));
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(prefix);
    },
    pull(controller) {
      if (sent > CSP_REPORT_MAX_BYTES + 4096) return controller.close();
      sent += chunk.length;
      controller.enqueue(chunk);
    },
  });
  const init: RequestInit & { duplex: "half" } = {
    method: "POST",
    headers: { "content-type": "application/csp-report", "x-forwarded-for": "10.99.26.4" },
    body,
    duplex: "half",
  };
  const res = await fetch(new URL("/api/csp-report", baseURL), init);
  expect(res.status).toBe(413);
  expect(await res.json()).toEqual({ error: "Too large." });
});

test("the forward to Sentry carries the scrubbed report, and a refusal or a silence is reported at warning", async () => {
  const receivers: Receiver[] = ["takes it", "refuses it", "never answers"];
  const [taken, refused, silent] = await runScript<Forwarded[]>("csp-forward", { report, receivers });

  // Whatever the endpoint does, the browser is answered the same.
  expect([taken.status, refused.status, silent.status]).toEqual([204, 204, 204]);
  for (const sent of [taken, refused, silent]) {
    expect(sent.url).toMatch(/^https:\/\/[^/]+\/api\/\d+\/security\/\?sentry_key=\w+$/);
    expect(sent.headers).toEqual({ "Content-Type": "application/csp-report", "User-Agent": "A visitor's browser" });
    expect(JSON.parse(sent.body)["csp-report"]).toMatchObject({
      "document-uri": "http://localhost:3100/",
      "blocked-uri": "https://example.com/",
    });
    expect(sent.body).not.toContain("probe");
    expect(sent.waits).toEqual([5_000]);
  }

  expect(taken.reports).toEqual([]);
  expect(refused.reports.map((r) => [r.level, r.tags, r.errors])).toEqual([
    ["warning", { route: "csp-report", stage: "forward", status: "403" }, ["Error: Sentry's security endpoint answered 403."]],
  ]);
  expect(silent.reports.map((r) => [r.level, r.tags])).toEqual([
    ["warning", { route: "csp-report", stage: "forward", status: "none" }],
  ]);
  expect(silent.reports[0].errors.join()).toContain("TimeoutError");
});
