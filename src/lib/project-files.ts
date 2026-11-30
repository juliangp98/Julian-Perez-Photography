// The stored files a project's file route serves, and how it names and types
// each download. A link to /files/<projectId>/<key> (fileHref in uploads.ts)
// opens one of these: the route reads the project as the viewer may see it,
// lists its files here, and serves the one whose key matches. Pure, so the
// specs check the same rules the route applies.

import type { ClientRecordSafe } from "./clients";
import { fileAnswers, getQuestionnaire } from "./questionnaires";
import {
  QUESTIONNAIRE_UPLOAD_PREFIX,
  SERVED_PREFIXES,
  UPLOAD_KINDS,
  fileKey,
  isProjectFile,
} from "./uploads";

// One file the route may serve: its key in the link, its stored address, and
// the name it downloads under.
export type ProjectFile = { key: string; url: string; name: string };

type FilesRecord = Pick<ClientRecordSafe, "serviceType" | "documents" | "questionnaireSnapshot">;

// The answers in a stored snapshot, or none when it isn't a JSON object.
function snapshotAnswers(snapshot: string | undefined): Record<string, unknown> {
  if (!snapshot) return {};
  try {
    const parsed: unknown = JSON.parse(snapshot);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

// The files a viewer of `record` may open, in the site's own store
// (`storeHost`): each link or file under SERVED_PREFIXES, named by its label,
// then, with `answers`, each file in the questionnaire answers under
// questionnaires/, named by its own name. `answers` is for the owner and a
// second photographer; the client's own read leaves the answer files out, since
// anyone can submit answers matched to a client's email. A key listed twice
// serves the first.
export function projectFiles(
  record: FilesRecord,
  storeHost: string | null,
  { answers }: { answers: boolean },
): ProjectFile[] {
  const files: ProjectFile[] = [];
  for (const doc of record.documents ?? []) {
    if (typeof doc?.url !== "string" || !isProjectFile(doc.url, storeHost, SERVED_PREFIXES)) continue;
    files.push({ key: fileKey(doc.url), url: doc.url, name: doc.label ?? "" });
  }
  if (!answers) return files;
  const q = record.serviceType ? getQuestionnaire(record.serviceType) : undefined;
  for (const answer of fileAnswers(q, snapshotAnswers(record.questionnaireSnapshot))) {
    for (const file of answer.files) {
      if (!isProjectFile(file.url, storeHost, [QUESTIONNAIRE_UPLOAD_PREFIX])) continue;
      files.push({ key: fileKey(file.url), url: file.url, name: file.name });
    }
  }
  return files;
}

// What a file is served as when its stored type isn't one an upload may have.
export const FALLBACK_TYPE = "application/octet-stream";

// Every type an upload kind takes.
const SERVED_TYPES: ReadonlySet<string> = new Set(
  Object.values(UPLOAD_KINDS).flatMap((kind) => kind.contentTypes),
);

// The types a browser shows in the tab; anything else downloads.
const INLINE_TYPES: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
]);

// The extensions a download of each type may carry. The first is the one added
// when a name has none of them.
const EXTENSIONS: Record<string, readonly string[]> = {
  "image/jpeg": ["jpg", "jpeg", "jpe"],
  "image/png": ["png"],
  "image/webp": ["webp"],
  "image/gif": ["gif"],
  "application/pdf": ["pdf"],
  "image/heic": ["heic"],
  "image/heif": ["heif"],
  [FALLBACK_TYPE]: ["bin"],
};

// The type a stored file is served as: its stored type when an upload kind
// takes it, else FALLBACK_TYPE.
export function servedType(stored: string | null | undefined): string {
  const type = (stored ?? "").split(";")[0].trim().toLowerCase();
  return SERVED_TYPES.has(type) ? type : FALLBACK_TYPE;
}

const LONGEST_DOWNLOAD_NAME = 150;

// Characters a download name drops: control characters, the bidirectional
// controls that can make a name read with another extension, quotes, and
// slashes.
const DROPPED = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069"'/\\]/gu;

// A name's characters, without any half of a surrogate pair left alone.
function codePoints(text: string): string[] {
  return Array.from(text).filter((c) => !(c.length === 1 && c >= "\uD800" && c <= "\uDFFF"));
}

// The name a file downloads under, from its listed name: the dropped
// characters removed, at most 150 characters, and an extension from the type
// it is served as, never from its stored path. A name already ending in one of
// the type's extensions keeps it (in any case); otherwise its last extension
// is replaced, or one is added. An empty name becomes "file".
export function downloadName(type: string, name: string | null | undefined): string {
  const served = servedType(type);
  const extensions = EXTENSIONS[served] ?? EXTENSIONS[FALLBACK_TYPE];
  const clean = codePoints((name ?? "").replace(DROPPED, "")).join("").trim();
  const last = /\.([A-Za-z0-9]{1,10})$/.exec(clean);
  const keep = !!last && extensions.includes(last[1].toLowerCase());
  const extension = keep && last ? last[0] : `.${extensions[0]}`;
  const stem = (last ? clean.slice(0, -last[0].length) : clean).replace(/[\s.]+$/, "");
  const cut = codePoints(stem).slice(0, LONGEST_DOWNLOAD_NAME - extension.length).join("");
  return `${cut || "file"}${extension}`;
}

// The plain-ASCII form of a download name, for browsers that don't read
// `filename*`: every other character, and "%", becomes "_".
function asciiName(name: string): string {
  return codePoints(name)
    .map((c) => (/^[\x20-\x7e]$/.test(c) && c !== "%" ? c : "_"))
    .join("");
}

// A download name percent-encoded as UTF-8 for `filename*` (RFC 8187), which
// also encodes the characters encodeURIComponent leaves.
function encodedName(name: string): string {
  return encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

// The Content-Disposition a file is served with: inline for images a browser
// shows and PDFs, an attachment otherwise, under its download name, with an
// ASCII fallback and the full name in `filename*`.
export function disposition(type: string, name: string | null | undefined): string {
  const served = servedType(type);
  const file = downloadName(served, name);
  const how = INLINE_TYPES.has(served) ? "inline" : "attachment";
  return `${how}; filename="${asciiName(file)}"; filename*=UTF-8''${encodedName(file)}`;
}
