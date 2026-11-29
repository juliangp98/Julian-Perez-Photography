// Server-only access to the site's own Vercel Blob store: storing a generated
// plan PDF, and deleting a project's stored file when its entry or its project
// goes.
//
// The store is pinned from the token (blobStoreHost), the way the Blob library
// builds addresses, so an address in any other store is never sent to Blob.
// Every call goes through blobCall, which gives up at BLOB_CALL_MS, so a slow
// Blob can't hold a request open. The token is passed on every call, so the
// library never picks other credentials from the environment.
//
// Files are `access: "public"` with a random suffix: the address is unguessable
// but not access-controlled, and stops working once the file is deleted.
// Without a token nothing is stored and nothing is deleted.

import "server-only";
import * as Sentry from "@sentry/nextjs";
import { BlobNotFoundError, del, head, put, type HeadBlobResult } from "@vercel/blob";
import { fileListed } from "@/lib/clients";
import { isSet } from "@/lib/config";
import { PLAN_PDF_PREFIX } from "@/lib/plan-pdfs";
import { settleOrThrow } from "@/lib/settle-within";
import { isProjectFile, normalFileUrl, storeHostFromToken } from "@/lib/uploads";

export function blobConfigured(): boolean {
  return isSet("BLOB_READ_WRITE_TOKEN");
}

function blobToken(): string | null {
  return blobConfigured() ? (process.env.BLOB_READ_WRITE_TOKEN ?? "").trim() : null;
}

// The public host of the site's own store, from its token. Null without one.
export function blobStoreHost(): string | null {
  return storeHostFromToken(process.env.BLOB_READ_WRITE_TOKEN);
}

// How long one Blob call may take.
export const BLOB_CALL_MS = 8000;

// Runs one Blob call with an abort signal, and rejects with a DeadlineError at
// BLOB_CALL_MS. At the cutoff the signal is aborted with no reason: that is an
// AbortError, which the library gives up on, where AbortSignal.timeout()'s
// TimeoutError would be retried with backoff. The race settles at the cutoff
// even while the library sleeps between retries.
export async function blobCall<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  return settleOrThrow(fn(controller.signal), BLOB_CALL_MS, () => controller.abort());
}

// Stores a plan PDF and answers its address, or null without a token. Throws
// when Blob fails or doesn't answer in time.
export async function storePdf(opts: {
  key: string;
  data: Buffer;
}): Promise<string | null> {
  const token = blobToken();
  if (!token) return null;
  const result = await blobCall((abortSignal) =>
    put(opts.key, opts.data, {
      access: "public",
      token,
      contentType: "application/pdf",
      addRandomSuffix: true,
      abortSignal,
    }),
  );
  return result.url;
}

// Deletes a plan PDF stored a moment ago that no project came to list (its
// capture failed), so it doesn't stay at a public address nothing points to,
// once the store confirms no project lists it.
// Only a plan PDF in the site's own store qualifies. Never throws: a failure
// is reported to Sentry, at warning, with no address.
export async function discardUnlinkedPlanPdf(url: string): Promise<void> {
  const token = blobToken();
  if (!token || !isProjectFile(url, blobStoreHost(), [PLAN_PDF_PREFIX])) return;
  try {
    // A save whose answer was lost may still have linked it: a listed file,
    // or one that can't be checked, stays.
    if (await fileListed(url)) return;
    await blobCall((abortSignal) => del(url, { token, abortSignal }));
  } catch (err) {
    Sentry.captureException(withoutAddresses(err, [url]), {
      tags: { route: "questionnaire", stage: "unlinked-pdf" },
      level: "warning",
    });
  }
}

// What happened to a stored file:
// - deleted: it was deleted;
// - gone: storage no longer had it;
// - shared: another entry still lists it, so it stays;
// - kept: storage knows it by another address, or outside the project files,
//   so it stays;
// - failed: it couldn't be checked or deleted, so it stays.
export type StoredFileOutcome = "deleted" | "gone" | "shared" | "kept" | "failed";

// The path an address names, decoded, as Blob reports a file's pathname. Null
// when the address can't be read that way.
function decodedPath(url: string): string | null {
  try {
    return decodeURIComponent(new URL(url).pathname.slice(1));
  } catch {
    return null;
  }
}

type DiscardOptions = { route: string; level: "warning" | "error"; exceptProject?: string };

// A failure as Sentry gets it: with the file's addresses taken out of its
// message, since a Blob "bad request" answer may quote one.
function withoutAddresses(err: unknown, addresses: (string | null)[]): unknown {
  if (!(err instanceof Error)) return err;
  const quoted = addresses.filter((a): a is string => !!a && err.message.includes(a));
  if (quoted.length === 0) return err;
  const clean = new Error(quoted.reduce((m, a) => m.replaceAll(a, "[file]"), err.message));
  clean.name = err.name;
  return clean;
}

// Reports a failed check or delete at the caller's level, and answers "failed".
function failed(
  err: unknown,
  stage: "file-check" | "file-delete",
  addresses: (string | null)[],
  opts: DiscardOptions,
): "failed" {
  Sentry.captureException(withoutAddresses(err, addresses), {
    tags: { route: opts.route, stage },
    level: opts.level,
  });
  return "failed";
}

// Deletes a project's stored file once nothing lists it. Null, with no Blob
// call, for anything that isn't a project file in the site's own store (a
// link, a questionnaire upload, a film, another store). Otherwise storage is
// asked for the file first, and only the file it knows by this same address,
// under the project prefixes, is deleted, unless an entry still lists it
// (`exceptProject` leaves out a project about to go). Never throws: a failure
// is "failed", reported to Sentry with the stage that failed.
export async function discardStoredFile(
  url: string,
  opts: DiscardOptions,
): Promise<StoredFileOutcome | null> {
  const storeHost = blobStoreHost();
  if (!isProjectFile(url, storeHost)) return null;
  const token = blobToken();
  if (!token) return "failed";
  const path = decodedPath(url);

  let file: HeadBlobResult;
  try {
    file = await blobCall((abortSignal) => head(url, { token, abortSignal }));
  } catch (err) {
    if (err instanceof BlobNotFoundError) return "gone";
    return failed(err, "file-check", [url, path], opts);
  }
  // The same file: the same store, and the address's path, decoded, as its
  // pathname. A different file, or one outside the project prefixes, stays.
  if (!path || file.pathname !== path || !isProjectFile(file.url, storeHost)) return "kept";
  const stored = file.url;
  const addresses = [url, path, stored];

  try {
    // The entry's address, the one storage gives and the one spelling entries
    // are written in, when they differ (in percent-encoding, say): an entry
    // listing any of them still uses the file.
    for (const address of new Set([stored, url, normalFileUrl(stored)])) {
      if (await fileListed(address, opts.exceptProject)) return "shared";
    }
  } catch (err) {
    return failed(err, "file-check", addresses, opts);
  }

  try {
    await blobCall((abortSignal) => del(stored, { token, abortSignal }));
  } catch (err) {
    return failed(err, "file-delete", addresses, opts);
  }
  return "deleted";
}
