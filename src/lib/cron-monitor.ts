// Watches the daily job (/api/cron/keepalive) through a cron monitor in
// Sentry: one check-in when the job starts and one when it ends. A run that
// never started, or was refused, shows there as missed; one cut off before
// its end as timed out; one that couldn't reach the database, or threw, as
// failed. A stage that fails on its own sends its own warning, and the run
// still counts as good.
//
// A check-in holds its id, the monitor's name and settings, how the run went,
// how long it took, the release, the environment, the route's name and the
// trace's ids. It passes none of the scrubbers in sentry.shared.ts, so nothing
// read from a project may ever be put in one.
//
// The job comes first: it runs and answers the same whether Sentry is off,
// slow or broken, and waits for it at most FLUSH_MS, once the work is done.

import * as Sentry from "@sentry/nextjs";
import vercel from "../../vercel.json";
import { settleWithin } from "@/lib/settle-within";

const PATH = "/api/cron/keepalive";
const MONITOR = "daily-job";
// The longest the answer waits for the last check-in to leave: once a
// function has answered, nothing else keeps it running for the send.
const FLUSH_MS = 2000;

type MonitorSettings = Parameters<typeof Sentry.captureCheckIn>[1];

// What the first check-in creates the monitor with, and each later one keeps
// it at. The schedule is vercel.json's own. On the Hobby plan Vercel may start
// the job any time in its hour, so a run is missed only 75 minutes after the
// hour. Vercel ends a run at 300 seconds, so one still open after 6 minutes
// was cut off. One bad day opens an issue, and one good one closes it.
function monitorSettings(): MonitorSettings {
  const schedule = vercel.crons.find((cron) => cron.path === PATH)?.schedule;
  if (!schedule) return undefined;
  return {
    schedule: { type: "crontab", value: schedule },
    timezone: "UTC",
    checkinMargin: 75,
    maxRuntime: 6,
    failureIssueThreshold: 1,
    recoveryThreshold: 1,
  };
}

// Runs the job with a check-in on each side, and gives back its own answer, or
// throws what it threw. An answer that isn't a success counts as failed. Only
// the live site checks in: Vercel runs the schedule nowhere else, so a run
// started by hand on a preview would leave a monitor that reads as missed
// every day after.
export async function watchDailyJob(job: () => Promise<Response>): Promise<Response> {
  if (process.env.VERCEL_ENV !== "production") return job();
  const startedAt = Date.now();
  const checkInId = checkIn({ monitorSlug: MONITOR, status: "in_progress" }, monitorSettings());
  const finish = async (status: "ok" | "error") => {
    if (!checkInId) return;
    checkIn({ monitorSlug: MONITOR, status, checkInId, duration: (Date.now() - startedAt) / 1000 });
    await sent();
  };
  let answer: Response;
  try {
    answer = await job();
  } catch (err) {
    // Next reports what a route throws (onRequestError in instrumentation.ts).
    await finish("error");
    throw err;
  }
  await finish(answer.ok ? "ok" : "error");
  return answer;
}

// Sends a check-in and returns its id, or nothing when Sentry couldn't take it.
function checkIn(...args: Parameters<typeof Sentry.captureCheckIn>): string | undefined {
  try {
    return Sentry.captureCheckIn(...args);
  } catch (err) {
    report(err, "check-in");
    return undefined;
  }
}

// Waits for what Sentry still has to send, up to FLUSH_MS in all: its own
// limit counts twice, once for its queue and once for the network.
async function sent(): Promise<void> {
  try {
    await settleWithin(Sentry.flush(FLUSH_MS), FLUSH_MS);
  } catch (err) {
    report(err, "check-in-flush");
  }
}

function report(err: unknown, stage: string): void {
  try {
    Sentry.captureException(err, { tags: { route: "cron/keepalive", stage }, level: "warning" });
  } catch {
    // Nothing is left to tell.
  }
}
