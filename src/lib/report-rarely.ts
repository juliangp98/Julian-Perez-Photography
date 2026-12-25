// Reports a failure that would otherwise repeat with every page made, such as
// another site's API refusing the site's key: each message goes to Sentry at
// most once a day, or an hour, as a warning. The message is what's counted, so
// it stays the same from one failure to the next, and what differs (a status,
// the error underneath) goes in `extra` or `cause`. Sentry groups by the message
// too, so one failure is one issue whichever page or deploy it's seen in. Never
// throws: a page is worth more than a report about it.
//
// On Vercel nearly every page is made by a server of its own, so what one
// server remembers holds nothing back. The report is kept the way Next keeps an
// answer, which every server shares: while it's fresh, none sends another. A
// few that fail in the same moment can each send one. With no such cache (a
// script) or when it fails, each server goes by its own memory.

import * as Sentry from "@sentry/nextjs";
import { unstable_cache } from "next/cache";

const HOUR = 60 * 60;

type Context = { tags: { route: string; stage: string }; extra?: Record<string, unknown>; cause?: unknown };

// When this server last had each message reported, by itself or another.
const reportedAt = new Map<string, number>();

async function reportAtMost(everySeconds: number, message: string, { cause, ...context }: Context): Promise<void> {
  const now = Date.now();
  if (now - (reportedAt.get(message) ?? -Infinity) < everySeconds * 1000) return;
  reportedAt.set(message, now);
  let sent = false;
  const report = async () => {
    sent = true;
    Sentry.captureException(new Error(message, { cause }), { ...context, level: "warning", fingerprint: [message] });
    return now;
  };
  try {
    await unstable_cache(report, ["report-rarely", message], { revalidate: everySeconds })();
  } catch {
    if (!sent) await report().catch(() => {});
  }
}

// Awaited where the page or the answer ends right after, so the note that it
// was sent is kept.
export const reportDaily = (message: string, context: Context) => reportAtMost(24 * HOUR, message, context);
export const reportHourly = (message: string, context: Context) => reportAtMost(HOUR, message, context);
