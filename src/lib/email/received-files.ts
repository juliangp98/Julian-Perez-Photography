// The files of an email received on a project's address, read from Resend
// when they have to travel on: with Julian's reply relayed to the client, on
// the alert about a verified client's or second photographer's message, on
// the follow-up once a held message is confirmed, and again when a held reply
// is released (Resend's download links last an hour). Nothing is stored: each
// file is downloaded into memory and sent as base64 content, never as a link,
// so a repeated send under the same key carries the same body.
//
// The set of files and their sizes come from the received email itself;
// images its HTML shows are left out of the files, and those over
// SKIPPED_IMAGE_NOTE_BYTES (likely photos, not a signature logo) are returned
// apart, for the caller to send on or note. Files Resend won't send (a
// blocked type, or more than FILES_MAX_BYTES in all) are refused before
// anything is fetched. Then the attachments listing is read, page by page,
// each file matched to its entry by id, and each file downloaded. A 5xx, a
// 429 or no answer is thrown, so the webhook answers 500 and Resend retries;
// a 4xx, or a file missing from the listing, comes back as a refusal for the
// caller to report and act on. Server-only.

import "server-only";
import { Resend, type CreateEmailOptions } from "resend";
import { TransientError } from "@/lib/retry";
import type { MessageAttachment } from "@/lib/messages";
import { isEmbeddedImage } from "./inbound";

// The extensions Resend refuses to send as attachments (its docs, "What
// attachment types are not supported?"). Receiving them is fine; sending one
// on is not.
export const BLOCKED_EXTENSIONS: readonly string[] = [
  "adp", "app", "asp", "bas", "bat", "cer", "chm", "cmd", "com", "cpl", "crt", "csh", "der", "exe", "fxp",
  "gadget", "hlp", "hta", "inf", "ins", "isp", "its", "js", "jse", "ksh", "lib", "lnk", "mad", "maf", "mag",
  "mam", "maq", "mar", "mas", "mat", "mau", "mav", "maw", "mda", "mdb", "mde", "mdt", "mdw", "mdz", "msc",
  "msh", "msh1", "msh2", "mshxml", "msh1xml", "msh2xml", "msi", "msp", "mst", "ops", "pcd", "pif", "plg",
  "prf", "prg", "reg", "scf", "scr", "sct", "shb", "shs", "sys", "ps1", "ps1xml", "ps2", "ps2xml", "psc1",
  "psc2", "tmp", "url", "vb", "vbe", "vbs", "vps", "vsmacros", "vss", "vst", "vsw", "vxd", "ws", "wsc",
  "wsf", "wsh", "xnk",
];

// The most an email's files may weigh in all to be sent on. Resend takes 40
// MB per email after base64, which adds a third; this leaves room for the
// text.
export const FILES_MAX_BYTES = 29_000_000;

// The most files may weigh on mail to Julian (alerts and the follow-up after
// "It's from …"). His address may be julian@, which Cloudflare Email Routing
// takes up to 25 MiB; base64 and its line breaks make files about 1.37 times
// larger, and this leaves room for the text. Above it, an alert names the
// files instead of attaching them.
export const OWNER_FILES_MAX_BYTES = 18_000_000;

// An embedded image larger than this is likely a photo, not a logo: in
// mail from anyone but Julian it travels as a file, and left out of one of
// his relays it is worth a word on the row.
export const SKIPPED_IMAGE_NOTE_BYTES = 100_000;

// How long one listing page or one download may take.
const FETCH_MS = 20_000;

// A file of a received email as the site handles it: Resend's id for it, the
// name it goes under (never blank), its type and its size.
export type ReceivedFile = { id: string; filename: string; contentType: string; size: number };

// A file ready to attach, and the files as a row lists them.
export type OutgoingFile = NonNullable<CreateEmailOptions["attachments"]>[number] & {
  filename: string;
  content: string;
  contentType: string;
};
export type LoadedFiles = { files: ReceivedFile[]; attachments: OutgoingFile[] };

// Why files can never go: a type Resend blocks, or too much in all.
export type FileProblem = { file: string; reason: "too-large" | "blocked" };

// Why Resend wouldn't hand the files over: its listing answered a 4xx or
// didn't name a file, or a download answered a 4xx. `text` says so for the
// owner (inside "Resend refused it (…)"); `error` carries no file name or
// address, for Sentry.
export type FileRefusal = { reason: "listing" | "download"; text: string; error: Error };

export type FileLoad =
  | ({ kind: "ready" } & LoadedFiles)
  | { kind: "never"; problem: FileProblem }
  | { kind: "refused"; refusal: FileRefusal };

// The extension a file without a name is given, by its type.
const EXTENSIONS: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/tiff": "tiff",
  "text/calendar": "ics",
  "text/plain": "txt",
  "text/csv": "csv",
  "application/zip": "zip",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "audio/mpeg": "mp3",
  "message/rfc822": "eml",
};

// The name a file goes under everywhere (the row, the alert, any detail):
// its own, cleaned and at most 200 characters (a longer one is cut before its
// extension, which is kept), or "attachment" with an extension from its type
// when it has none.
export function fileName(filename: string | null | undefined, contentType: string | null | undefined): string {
  const whole = (filename ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const kept = whole.length > 200 ? (/\.[^.\s]{1,10}$/.exec(whole)?.[0] ?? "") : "";
  const own = whole.length > 200 ? `${whole.slice(0, 200 - kept.length).trim()}${kept}` : whole;
  if (own) return own;
  const type = (contentType ?? "").split(";")[0].trim().toLowerCase();
  const ext = EXTENSIONS[type];
  return ext ? `attachment.${ext}` : "attachment";
}

type InboundPart = {
  id: string;
  filename?: string | null;
  size?: number | null;
  content_type?: string | null;
  content_id?: string | null;
};

// A received email's files (its parts without the images its HTML shows),
// and apart, the images its HTML shows that are larger than
// SKIPPED_IMAGE_NOTE_BYTES (`inline`: likely photos, not a logo).
export function receivedFiles(full: {
  attachments?: InboundPart[] | null;
  html?: string | null;
}): { files: ReceivedFile[]; inline: ReceivedFile[] } {
  const files: ReceivedFile[] = [];
  const inline: ReceivedFile[] = [];
  for (const part of full.attachments ?? []) {
    const size = typeof part.size === "number" && part.size > 0 ? part.size : 0;
    const contentType = part.content_type?.trim() || "application/octet-stream";
    const file = { id: part.id, filename: fileName(part.filename, contentType), contentType, size };
    if (isEmbeddedImage({ contentType: part.content_type, contentId: part.content_id }, full.html)) {
      if (size > SKIPPED_IMAGE_NOTE_BYTES) inline.push(file);
      continue;
    }
    files.push(file);
  }
  return { files, inline };
}

// The files a stored row lists, as the loader reads them. A file stored
// without Resend's id can't be found in the listing, so it reads as refused.
export function storedFiles(attachments: MessageAttachment[] | null | undefined): ReceivedFile[] {
  return (attachments ?? []).map((a) => ({
    id: a.id ?? "",
    filename: fileName(a.filename, a.contentType),
    contentType: a.contentType?.trim() || "application/octet-stream",
    size: typeof a.size === "number" && a.size > 0 ? a.size : 0,
  }));
}

function extensionOf(name: string): string {
  const clean = name.trim().replace(/[.\s]+$/, "").toLowerCase();
  const dot = clean.lastIndexOf(".");
  return dot >= 0 ? clean.slice(dot + 1) : "";
}

// Why these files can never be sent on, or null when they can: the first
// with a blocked extension, else, when they weigh more than `max` in all
// (FILES_MAX_BYTES unless given), the largest.
export function cantSend(files: ReceivedFile[], max = FILES_MAX_BYTES): FileProblem | null {
  const blocked = files.find((f) => BLOCKED_EXTENSIONS.includes(extensionOf(f.filename)));
  if (blocked) return { file: blocked.filename, reason: "blocked" };
  const total = files.reduce((sum, f) => sum + f.size, 0);
  if (total <= max) return null;
  const largest = files.reduce((a, b) => (b.size > a.size ? b : a));
  return { file: largest.filename, reason: "too-large" };
}

// "<file> can't go by email (too large)", for details and notices.
export function cantSendText(problem: FileProblem): string {
  return `${problem.file} can't go by email (${problem.reason === "too-large" ? "too large" : "that file type is blocked"})`;
}

// Whether an answer means "try again later" rather than "no".
const retryable = (status: number | null | undefined) => status == null || status === 429 || status >= 500;

type ListingEntry = { id: string; content_type?: string | null; download_url: string };

// Every entry of a received email's attachments listing, 100 to a page,
// following `has_more`. A refusal when Resend answers a 4xx; thrown when it
// answers a 5xx or 429, or not at all.
async function listing(resend: Resend, emailId: string): Promise<ListingEntry[] | FileRefusal> {
  const entries: ListingEntry[] = [];
  let after: string | undefined;
  // A bound on the pages read: far more than any email's files.
  for (let page = 0; page < 20; page++) {
    const { data, error } = await resend.emails.receiving.attachments.list(
      after ? { emailId, limit: 100, after } : { emailId, limit: 100 },
      { signal: AbortSignal.timeout(FETCH_MS) },
    );
    if (error) {
      if (retryable(error.statusCode)) {
        throw new TransientError(`Resend's file listing answered ${error.statusCode ?? "nothing"}: ${error.message}`);
      }
      return {
        reason: "listing",
        text: `the file list answered ${error.statusCode}`,
        error: new Error(`Resend's file listing answered ${error.statusCode}: ${error.name}`),
      };
    }
    entries.push(...data.data);
    const last = data.data.at(-1);
    if (!data.has_more || !last) break;
    after = last.id;
  }
  return entries;
}

// One file's bytes as base64, or a refusal when its download answers a 4xx.
// Thrown on a 5xx, a 429 or no answer.
async function download(entry: ListingEntry, name: string): Promise<string | FileRefusal> {
  const res = await fetch(entry.download_url, { signal: AbortSignal.timeout(FETCH_MS) });
  if (retryable(res.status)) throw new TransientError(`A received file's download answered ${res.status}`);
  if (!res.ok) {
    return {
      reason: "download",
      text: `the download of ${name} answered ${res.status}`,
      error: new Error(`A received file's download answered ${res.status}`),
    };
  }
  return Buffer.from(await res.arrayBuffer()).toString("base64");
}

// The files of received email `emailId`, ready to attach: checked first
// (cantSend, against `max`), then listed and downloaded. Each goes under its
// own name with the type the listing gives. Throws when Resend answers a 5xx
// or 429, or not at all.
export async function loadReceivedFiles(
  emailId: string,
  files: ReceivedFile[],
  max = FILES_MAX_BYTES,
): Promise<FileLoad> {
  if (!files.length) return { kind: "ready", files: [], attachments: [] };
  const problem = cantSend(files, max);
  if (problem) return { kind: "never", problem };
  if (!process.env.RESEND_API_KEY) throw new Error("RESEND_API_KEY is not set");
  const resend = new Resend(process.env.RESEND_API_KEY);

  const listed = await listing(resend, emailId);
  if (!Array.isArray(listed)) return { kind: "refused", refusal: listed };
  const byId = new Map(listed.map((entry) => [entry.id, entry]));
  const missing = files.find((f) => !f.id || !byId.has(f.id));
  if (missing) {
    return {
      kind: "refused",
      refusal: {
        reason: "listing",
        text: `${missing.filename} wasn't in the file list`,
        error: new Error("A received file wasn't in Resend's file listing"),
      },
    };
  }

  const downloads = await Promise.all(
    files.map(async (f) => {
      const entry = byId.get(f.id) as ListingEntry;
      const content = await download(entry, f.filename);
      return { f, entry, content };
    }),
  );
  const attachments: OutgoingFile[] = [];
  for (const { f, entry, content } of downloads) {
    if (typeof content !== "string") return { kind: "refused", refusal: content };
    attachments.push({ filename: f.filename, content, contentType: entry.content_type?.trim() || f.contentType });
  }
  return { kind: "ready", files, attachments };
}
