// The daily job (vercel.json): one query against the client store so the
// Supabase free tier never pauses, settle thread messages whose delivery
// event never arrived (a send with several recipients, or a Compose send with
// the owner's copy beside it, is never marked bounced from Resend's one
// answer for the whole email: it stays sent, with a note; Julian's mail from
// Gmail is settled copy by copy), file Julian's mail from Gmail that no
// webhook filed, from one walk of Resend's list of sent emails over the days
// since the last complete pass (30 on the first run), fill in from that walk
// the Message-IDs of site sends and alerts whose delivery event never
// arrived (so later mail threads under them), email the owner the day's
// Today list (once a studio day, on days with something on it), re-check the
// AI models against the provider's catalogue, and look for stored files no
// project uses, which are reported once and, when that is turned on, deleted
// (src/lib/file-sweep.ts). Each stage after the ping has its own try, so one
// failing never stops the rest; the JSON reports what each did. The Gmail
// stage keeps to its own budget (120 seconds), and the file cleanup starts no
// work later than 240 seconds into the job, inside the 300 seconds fluid
// compute gives a function, so no maxDuration is set here. A run that gets
// past the secret and the store check is watched from Sentry, which hears when
// it starts and how it ends (src/lib/cron-monitor.ts); one refused, or with no
// store, sends it nothing.

export const runtime = "nodejs";
// Every run must reach Postgres to count as activity.
export const dynamic = "force-dynamic";

import { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { pingClientsStore, isClientsStoreConfigured } from "@/lib/clients";
import { fillMessageIds, reconcileUnsettledSends } from "@/lib/email/relay";
import { fileMissedGmailSends, type ListedEmail } from "@/lib/email/gmail-filing";
import { SITE_URL } from "@/lib/site-settings-data";
import { bearerMatches } from "@/lib/secret-match";
import { sendMorningEmail } from "@/lib/morning-email";
import { aiEnabled, refreshAiModels } from "@/lib/ai/ai";
import { sweepStoredFiles } from "@/lib/file-sweep-store";
import { watchDailyJob } from "@/lib/cron-monitor";

export async function GET(req: Request) {
  const startedAt = Date.now();
  // Vercel sends `Authorization: Bearer $CRON_SECRET`. Without a secret the
  // route only runs outside production, so a misconfigured deploy can't be
  // triggered by anyone.
  const secret = process.env.CRON_SECRET;
  if (!secret && process.env.NODE_ENV === "production") {
    return NextResponse.json({ ok: false, error: "CRON_SECRET is not set." }, { status: 503 });
  }
  if (secret && !bearerMatches(req, secret)) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  // No store configured (e.g. a fresh clone) — nothing to keep alive.
  if (!isClientsStoreConfigured()) {
    return NextResponse.json({ ok: true, skipped: "store-unconfigured" });
  }

  return watchDailyJob(() => runDailyJob(startedAt));
}

// The job itself. A store that can't be reached is its one failure (a 500):
// every stage after the ping only reports its own.
async function runDailyJob(startedAt: number): Promise<Response> {
  let count: number;
  try {
    count = await pingClientsStore();
  } catch (err) {
    Sentry.captureException(err, {
      tags: { route: "cron/keepalive", stage: "ping" },
    });
    return NextResponse.json({ ok: false }, { status: 500 });
  }

  // Settle thread messages whose delivery webhook never arrived.
  let settled = 0;
  try {
    settled = await reconcileUnsettledSends();
  } catch (err) {
    Sentry.captureException(err, {
      tags: { route: "cron/keepalive", stage: "reconcile" },
      level: "warning",
    });
  }
  // Julian's mail from Gmail that no webhook filed (the rows filed), before
  // the morning email, so a filing shows on that day's Today. Its walk of
  // Resend's list is kept for the next stage.
  let gmail = 0;
  let listed: ListedEmail[] = [];
  try {
    const pass = await fileMissedGmailSends(SITE_URL);
    gmail = pass.filed;
    listed = pass.listed;
  } catch (err) {
    Sentry.captureException(err, {
      tags: { route: "cron/keepalive", stage: "gmail-filing" },
      level: "warning",
    });
  }
  // The Message-IDs no delivery event brought, as the list names them: on
  // site sends, and on the messages alerts were about (the alerts filled).
  let ownerIds = 0;
  try {
    ownerIds = await fillMessageIds(listed);
  } catch (err) {
    Sentry.captureException(err, {
      tags: { route: "cron/keepalive", stage: "owner-ids" },
      level: "warning",
    });
  }
  // The morning email, after the delivery check: a send it settles as bounced
  // puts a reply or inquiry row back on the list. Before the model check,
  // which can email the owner too.
  let morning: string;
  try {
    morning = await sendMorningEmail();
  } catch (err) {
    // Reported once, here; a failed send has given the day back already.
    Sentry.captureException(err, {
      tags: { route: "cron/keepalive", stage: "morning-email" },
      level: "warning",
    });
    morning = "failed";
  }
  // Re-choose the AI models from the live catalogue (the owner hears if they
  // change). The answer names all three, null for one there isn't.
  let models: { primary: string; fallback: string | null; vision: string | null } | undefined;
  if (aiEnabled()) {
    try {
      const { primary, fallback = null, vision = null } = await refreshAiModels("daily check");
      models = { primary, fallback, vision };
    } catch (err) {
      Sentry.captureException(err, {
        tags: { route: "cron/keepalive", stage: "ai-models" },
        level: "warning",
      });
    }
  }
  // The stored files no project uses, last, so it takes only the time the rest
  // left. Its try is its own: it reports a failure and answers "failed".
  const files = await sweepStoredFiles(startedAt);
  return NextResponse.json({ ok: true, count, settled, gmail, ownerIds, morning, models, files });
}
