// Server-only access to the site's own Vercel Blob store: storing a generated
// plan PDF, reading a stored file for the file route, deleting a project's
// stored file when its entry or its project goes, and listing and deleting for
// the daily file cleanup (src/lib/file-sweep.ts).
//
// The store is pinned from the token (blobStoreHost), the way the Blob library
// builds addresses, so an address in any other store is never sent to Blob.
// Every call goes through blobCall, which gives up at BLOB_CALL_MS, so a slow
// Blob can't hold a request open. The token is passed on every call, so the
// library never picks other credentials from the environment.
//
// The store is private: a file opens only with the store's token, so no
// browser can open a stored address. Every page and email links a file through
// /files/<projectId>/<key>, which checks who is signed in and reads the file
// here (readStoredFile). A random suffix keeps each address unique. Without a
// token nothing is stored, read or deleted.

import "server-only";
import * as Sentry from "@sentry/nextjs";
import { BlobNotFoundError, del, head, list, put, type HeadBlobResult } from "@vercel/blob";
import { fileListed } from "@/lib/clients";
import { isSet } from "@/lib/config";
import { PLAN_PDF_PREFIX } from "@/lib/plan-pdfs";
import { settleOrThrow } from "@/lib/settle-within";
import { SERVED_PREFIXES, isProjectFile, normalFileUrl, storeHostFromToken } from "@/lib/uploads";

export function blobConfigured(): boolean {
  return isSet("BLOB_READ_WRITE_TOKEN");
}

// The store's read-write token, trimmed, or null without one.
export function blobToken(): string | null {
  return blobConfigured() ? (process.env.BLOB_READ_WRITE_TOKEN ?? "").trim() : null;
}

// The host of the site's own private store, from its token. Null without one.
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
      access: "private",
      token,
      contentType: "application/pdf",
      addRandomSuffix: true,
      abortSignal,
    }),
  );
  return result.url;
}

// A stored file as the file route serves it: its bytes as they arrive, the
// type storage holds for it, and its length in bytes when storage gives the
// length of what the stream carries (null otherwise).
export type StoredFile = {
  stream: ReadableStream<Uint8Array>;
  contentType: string | null;
  size: number | null;
};

// Where a stored file's bytes are read: its own address, or, when
// VERCEL_BLOB_API_URL points the suite at its stand-in, the stand-in's
// /object/<host><path>.
function objectAddress(url: string): string {
  const base = (process.env.VERCEL_BLOB_API_URL ?? "").trim().replace(/\/+$/, "");
  if (!base) return url;
  const { host, pathname } = new URL(url);
  return `${base}/object/${host}${pathname}`;
}

// Reads a stored file with the store's token, for the file route. Null, with
// no Blob call, for anything that isn't a served file in the site's own store
// (SERVED_PREFIXES), and null for a file storage doesn't have. Throws when
// storage fails or hasn't started answering at BLOB_CALL_MS; once it has, the
// bytes stream with no cutoff. A plain fetch rather than the library's get(),
// which reads the file's own host and can't be pointed at the stand-in, so the
// suite runs the same read production does. Nothing about the file is logged.
export async function readStoredFile(url: string): Promise<StoredFile | null> {
  const token = blobToken();
  if (!token || !isProjectFile(url, blobStoreHost(), SERVED_PREFIXES)) return null;
  const res = await blobCall((signal) =>
    fetch(objectAddress(url), {
      headers: { authorization: `Bearer ${token}` },
      signal,
      cache: "no-store",
    }),
  );
  if (!res.ok) {
    // The answer's body isn't needed, so its connection is let go.
    res.body?.cancel().catch(() => undefined);
    if (res.status === 404) return null;
    throw new Error(`Storage answered ${res.status} to a file read.`);
  }
  // Node's fetch decodes a compressed body but keeps the compressed length, so
  // a length is passed on only for a body sent as it is stored.
  const length = res.headers.get("content-length");
  const size =
    !res.headers.get("content-encoding") && length && /^\d+$/.test(length) ? Number(length) : null;
  return {
    stream: res.body ?? new ReadableStream<Uint8Array>({ start: (c) => c.close() }),
    contentType: res.headers.get("content-type"),
    size,
  };
}

// Deletes a plan PDF stored a moment ago that no project came to list (its
// capture failed), so it doesn't stay in storage with nothing pointing to it,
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
export function withoutAddresses(err: unknown, addresses: (string | null)[]): unknown {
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

// ── The file cleanup ──

// One page of the files stored under a folder, as storage lists them, and
// where the next page starts when more follow.
export type StoredPage = {
  files: { url: string; pathname: string; uploadedAt: Date }[];
  cursor?: string;
  hasMore: boolean;
};

// Reads one page of a folder's files, up to 1,000, from `cursor` or the start.
// Throws with no token, or when storage fails or doesn't answer in time.
export async function listStoredPage(folder: string, cursor?: string): Promise<StoredPage> {
  const token = blobToken();
  if (!token) throw new Error("File storage isn't set up.");
  const page = await blobCall((abortSignal) => list({ prefix: folder, cursor, limit: 1000, token, abortSignal }));
  return {
    files: page.blobs.map(({ url, pathname, uploadedAt }) => ({ url, pathname, uploadedAt })),
    cursor: page.cursor,
    hasMore: page.hasMore,
  };
}

// Deletes one file the caller has found nothing uses, in the site's own store
// under the served prefixes. Throws for any other address, and when the delete
// fails or doesn't finish in time, with no address in the error.
export async function deleteStoredFile(url: string): Promise<void> {
  const token = blobToken();
  if (!token || !isProjectFile(url, blobStoreHost(), SERVED_PREFIXES)) {
    throw new Error("Not a file in the site's own store.");
  }
  try {
    await blobCall((abortSignal) => del(url, { token, abortSignal }));
  } catch (err) {
    throw withoutAddresses(err, [url, decodedPath(url)]);
  }
}
