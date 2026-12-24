// Reports a failure that would otherwise repeat with every page made, such as
// another site's API refusing the site's key: each message goes to Sentry at
// most once a day from each server, as a warning. The message is what's
// counted, so it stays the same from one failure to the next, and what differs
// (a status, the error underneath) goes in `extra` or `cause`. Never throws: a
// page is worth more than a report about it.

import * as Sentry from "@sentry/nextjs";

const DAY_MS = 24 * 60 * 60 * 1000;

// When each message was last reported, by this server.
const reportedAt = new Map<string, number>();

export function reportDaily(
  message: string,
  { cause, ...context }: { tags: { route: string; stage: string }; extra?: Record<string, unknown>; cause?: unknown },
): void {
  try {
    const now = Date.now();
    if (now - (reportedAt.get(message) ?? -Infinity) < DAY_MS) return;
    reportedAt.set(message, now);
    Sentry.captureException(new Error(message, { cause }), { ...context, level: "warning" });
  } catch {
    // Nothing is left to tell.
  }
}
