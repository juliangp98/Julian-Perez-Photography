// Runs once per server start. Loads the Sentry config for the runtime, and on
// a production Node server logs any setting production needs but doesn't have
// (src/lib/config.ts). onRequestError sends unhandled server errors to Sentry,
// but for a read of Studio that failed and stopped a page being stored. It's
// reported where it's read, once an hour, however often the page tries again
// (src/lib/studio-read.ts).
import * as Sentry from "@sentry/nextjs";
import type { Instrumentation } from "next";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("../sentry.server.config");
    const { unfinishedSetup } = await import("./lib/config");
    for (const s of unfinishedSetup()) {
      console.warn(`[config] ${s.name} is not set. ${s.without}`);
    }
  }
  if (process.env.NEXT_RUNTIME === "edge") {
    await import("../sentry.edge.config");
  }
}

export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  const { isStudioUnread } = await import("./lib/studio-unread");
  if (!isStudioUnread(err)) Sentry.captureRequestError(err, request, context);
};
