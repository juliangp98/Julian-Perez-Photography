// Server-only: what the file cleanup (src/lib/file-sweep.ts) works with on the
// live site. The daily job's last stage runs it here, and deleting a project
// clears its answers' uploads with the same read and the same match.

import "server-only";
import * as Sentry from "@sentry/nextjs";
import { claimDay, getSetting, setSetting } from "@/lib/app-settings";
import { deleteStoredFile, listStoredPage } from "@/lib/blob";
import { bookingRowsAfter } from "@/lib/bookings-store";
import { clientRowsAfter } from "@/lib/clients";
import { getSiteSettings } from "@/lib/content";
import { ownerAddress } from "@/lib/email/notify";
import { EmailError, sendEmail } from "@/lib/email/send";
import { studioToday } from "@/lib/field-format";
import { fileReportEmail } from "@/lib/file-report-email";
import {
  deleteLooseFiles,
  runSweep,
  sweptStoreHost,
  type RowPage,
  type SweepReport,
  type SweepResult,
} from "@/lib/file-sweep";

// Every table whose rows can hold a stored file's address.
const TABLES: readonly RowPage[] = [clientRowsAfter, bookingRowsAfter];

// Reports a failure at warning. The store's errors are plain objects whose
// details may quote a row, so only their message goes.
const reporter = (route: string, stage: string) => (err: unknown) => {
  const message = (err as { message?: unknown } | null)?.message;
  Sentry.captureException(err instanceof Error ? err : new Error(String(message ?? "The store failed.")), {
    tags: { route, stage },
    level: "warning",
  });
};

// Sends Julian the report. The key is fixed, so two runs at once send one
// email, and a key Resend knows from a send with other words means the report
// has gone.
async function sendReport(report: SweepReport): Promise<void> {
  const to = ownerAddress(await getSiteSettings());
  try {
    await sendEmail({ to, ...fileReportEmail(report), sender: "site", idempotencyKey: "file-sweep-report" });
  } catch (err) {
    if (!(err instanceof EmailError && err.reason === "already-sent")) throw err;
  }
}

// One run of the cleanup, for the daily job that began at `startedAt`.
export function sweepStoredFiles(startedAt: number): Promise<SweepResult> {
  return runSweep({
    env: process.env,
    today: studioToday(),
    elapsed: () => Date.now() - startedAt,
    get: getSetting,
    set: setSetting,
    claimDay,
    list: listStoredPage,
    tables: TABLES,
    remove: deleteStoredFile,
    sendReport,
    report: reporter("cron/keepalive", "file-sweep"),
  });
}

// Deletes the uploads a deleted project's answers listed (`urls`), but for any
// another project or a booking still holds. Only where the cleanup may run:
// with another database no row there can say what the store's files are for.
// Never throws: what's left is reported, and the cleanup takes it.
export async function deleteAnswerUploads(urls: readonly string[], route: string): Promise<void> {
  if (urls.length === 0 || !sweptStoreHost(process.env)) return;
  const report = reporter(route, "answer-files");
  try {
    await deleteLooseFiles(urls, { tables: TABLES, remove: deleteStoredFile, report });
  } catch (err) {
    report(err);
  }
}
