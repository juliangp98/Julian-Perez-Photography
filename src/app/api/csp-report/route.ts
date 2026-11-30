// POST /api/csp-report: public. The report-uri of the site's report-only
// Content-Security-Policy (next.config.ts). A browser posts each violation
// here as application/csp-report. The route cuts the report's addresses to
// their origin and path and drops its script sample (scrubCspReport) before
// anything else, then forwards it to the Sentry project's security endpoint,
// so no query, fragment or file name from a visitor's page reaches Sentry.
// Nothing is forwarded where Sentry is off (local dev, the e2e suite). The
// answer is always 204 to a well-formed report, whatever the forward does; a
// failed forward is reported to Sentry through the normal DSN, so a wrong
// endpoint shows up instead of failing silently.

export const runtime = "nodejs";

import { z } from "zod";
import * as Sentry from "@sentry/nextjs";
import { defineRoute } from "@/lib/api-route";
import { CSP_REPORT_MAX_BYTES, DSN, cspForward, scrubCspReport, sentryEnabled } from "../../../../sentry.shared";

// How long the forward may take before it counts as failed.
const FORWARD_TIMEOUT_MS = 5_000;

export const POST = defineRoute({
  route: "csp-report",
  auth: "public",
  schema: z.object({ "csp-report": z.record(z.string(), z.unknown()) }),
  // A page can raise several violations at once; 60 per 10 minutes per IP
  // keeps a burst while bounding a runaway page or abuse.
  rateLimit: { max: 60, windowMs: 10 * 60 * 1000 },
  maxBytes: CSP_REPORT_MAX_BYTES,
  run: async (data, { req }) => {
    const report = scrubCspReport(data["csp-report"]);
    if (sentryEnabled(process.env.SENTRY_DEV)) {
      try {
        const { url, init } = cspForward(report, req.headers.get("user-agent"), DSN);
        const res = await fetch(url, { ...init, signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS) });
        if (!res.ok) {
          Sentry.captureException(new Error(`Sentry's security endpoint answered ${res.status}.`), {
            tags: { route: "csp-report", stage: "forward", status: String(res.status) },
            level: "warning",
          });
        }
      } catch (err) {
        Sentry.captureException(err, {
          tags: { route: "csp-report", stage: "forward", status: "none" },
          level: "warning",
        });
      }
    }
    return new Response(null, { status: 204 });
  },
});
