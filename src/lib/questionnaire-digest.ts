// Turn a stored questionnaire snapshot (JSON keyed by field id) into a readable
// "Label: value" digest, grouped under the questionnaire's own sections so order
// and grouping carry meaning for whatever reads it next. The digest is what the
// project AI tools read (`projectAnswers` in src/lib/ai/project-context.ts),
// so it leaves out the client's contact details, and for words a client reads
// (`forClient`) how they found Julian too. The same file builds the
// grouped read-out for the admin and portal pages (`buildAnswerGroups`) and a
// second photographer's answers (`shootAnswers`). An answer that lists uploaded
// files (`fileAnswers`) is never shown as its stored JSON: the digest names the
// files, and the read-out lists them, each linked through the file route when a
// project is given. A question the form no longer asks reads like the others,
// under its old label and at the end of its old section (`readSections` in
// src/lib/retired-questions.ts), but for an old name's answer the client has
// given again since (`withoutReplaced`), and an answer is given in the words it
// was saved in, though its choice has others now. Server-safe: it pulls the schema
// from `questionnaires.ts` to resolve field ids back to human labels.

import {
  answerLabel,
  fileAnswers,
  getQuestionnaire,
  unlistedAnswerLabel,
  type FileAnswer,
  type Questionnaire,
} from "./questionnaires";
import { readSections, withoutReplaced } from "./retired-questions";
import { fileHref, isPrivateBlobUrl } from "./uploads";

const MAX_DIGEST_CHARS = 12_000;

// An answer as words: a list's picks joined, blanks left out.
export function formatVal(v: unknown): string {
  if (Array.isArray(v)) {
    return v
      .filter((x) => x != null && String(x).trim())
      .map((x) => String(x).trim())
      .join("; ");
  }
  if (v == null) return "";
  return String(v).trim();
}

// The answers that list uploaded files (fileAnswers), by key. A file field
// listing none is left out of both read-outs, as an empty answer is, so its
// stored value ("[]", say) never shows.
function filesByKey(q: Questionnaire | undefined, answers: Record<string, unknown>): Map<string, FileAnswer> {
  return new Map(fileAnswers(q, answers).map((a) => [a.key, a]));
}

// A file answer in the digest: how many, and their names.
function fileLine({ files }: FileAnswer): string {
  return `${files.length} ${files.length === 1 ? "file" : "files"}: ${files.map((f) => f.name).join(", ")}`;
}

// Answers that are the client's contact details. A model never needs them, and
// the project's facts already name the client.
const CONTACT_IDS = new Set(["fullName", "email", "phone", "instagram"]);
const isContact = (id: string, type?: string) =>
  CONTACT_IDS.has(id) || type === "email" || type === "tel";
// How they found Julian, and the detail beside it: his to know, so a digest
// for words a client reads (`forClient`) leaves them out too.
const REFERRAL_IDS = new Set(["referral", "referralOther"]);

// Returns the grouped digest, without contact details (and, `forClient`,
// without how they found Julian), or null when the snapshot can't be parsed
// into a non-empty set of answers (so callers can no-op cleanly). `forShoot`
// is for what goes on the shoot plan, which holds nothing about the booking
// itself and no answer the form neither asks nor used to: both are left out,
// and so is how they found him.
export function buildAnswerDigest(
  serviceType: string | undefined,
  snapshot: string,
  { forClient = false, forShoot = false }: { forClient?: boolean; forShoot?: boolean } = {},
): string | null {
  const leftOut = (id: string, type?: string, booking?: boolean) =>
    isContact(id, type) || ((forClient || forShoot) && REFERRAL_IDS.has(id)) || (forShoot && !!booking);
  let answers: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(snapshot);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    answers = withoutReplaced(serviceType ?? "", parsed as Record<string, unknown>);
  } catch {
    return null;
  }

  const q = serviceType ? getQuestionnaire(serviceType) : undefined;
  const files = filesByKey(q, answers);
  const used = new Set<string>();
  const lines: string[] = [];

  if (q) {
    for (const section of readSections(q)) {
      const sectionLines: string[] = [];
      for (const field of section.fields) {
        if (leftOut(field.id, field.type, field.booking)) {
          used.add(field.id);
          continue;
        }
        const listed = files.get(field.id);
        if (!listed && field.type === "file") {
          used.add(field.id);
          continue;
        }
        const val = listed ? fileLine(listed) : formatVal(answers[field.id]);
        if (!val) continue;
        used.add(field.id);
        sectionLines.push(`- ${answerLabel(field)}: ${val}`);
      }
      if (sectionLines.length) {
        lines.push(`## ${section.title}`, ...sectionLines, "");
      }
    }
  }

  // Answers the form neither asks nor used to: by their own label, or by key.
  const extras: string[] = [];
  for (const [key, raw] of forShoot ? [] : Object.entries(answers)) {
    if (used.has(key) || leftOut(key)) continue;
    const listed = files.get(key);
    const val = listed ? fileLine(listed) : formatVal(raw);
    if (!val) continue;
    extras.push(`- ${unlistedAnswerLabel(key)}: ${val}`);
  }
  if (extras.length) lines.push("## Other", ...extras, "");

  const digest = lines.join("\n").trim();
  if (!digest) return null;
  return digest.length > MAX_DIGEST_CHARS
    ? `${digest.slice(0, MAX_DIGEST_CHARS)}\n…(truncated)`
    : digest;
}

// One uploaded file in a read-out: its name, and the file route's link when
// the viewer may open it.
export type AnswerFile = { name: string; href?: string };

// One answer in a read-out: its text, or the files it lists.
export type AnswerItem = { label: string; value: string } | { label: string; files: AnswerFile[] };

export type AnswerGroup = {
  section: string;
  items: AnswerItem[];
};

// Same schema-resolution as `buildAnswerDigest`, but returns the answers as
// structured groups for rich UI rendering (the admin project page) instead of a
// flat string. Uploaded files are listed by name; with `projectId` (the owner,
// and a second photographer) each stored file links through the file route,
// and without it (the client's own view) they stay names, since anyone can
// submit answers matched to a client by email. Returns null when the snapshot
// has no usable answers.
export function buildAnswerGroups(
  serviceType: string | undefined,
  snapshot: string,
  { projectId }: { projectId?: string } = {},
): AnswerGroup[] | null {
  let answers: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(snapshot);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    answers = withoutReplaced(serviceType ?? "", parsed as Record<string, unknown>);
  } catch {
    return null;
  }

  const q = serviceType ? getQuestionnaire(serviceType) : undefined;
  const files = filesByKey(q, answers);
  // A stored file links through the file route; any other address stays a name.
  const listed = (answer: FileAnswer): AnswerFile[] =>
    answer.files.map((f) =>
      projectId && isPrivateBlobUrl(f.url) ? { name: f.name, href: fileHref(projectId, f.url) } : { name: f.name },
    );
  const used = new Set<string>();
  const groups: AnswerGroup[] = [];

  if (q) {
    for (const section of readSections(q)) {
      const items: AnswerItem[] = [];
      for (const field of section.fields) {
        const fileAnswer = files.get(field.id);
        if (fileAnswer) {
          used.add(field.id);
          items.push({ label: answerLabel(field), files: listed(fileAnswer) });
          continue;
        }
        if (field.type === "file") {
          used.add(field.id);
          continue;
        }
        const val = formatVal(answers[field.id]);
        if (!val) continue;
        used.add(field.id);
        items.push({ label: answerLabel(field), value: val });
      }
      if (items.length) groups.push({ section: section.title, items });
    }
  }

  // Answers the form neither asks nor used to: by their own label, or by key.
  const extras: AnswerItem[] = [];
  for (const [key, raw] of Object.entries(answers)) {
    if (used.has(key)) continue;
    const fileAnswer = files.get(key);
    if (fileAnswer) {
      extras.push({ label: unlistedAnswerLabel(key), files: listed(fileAnswer) });
      continue;
    }
    const val = formatVal(raw);
    if (!val) continue;
    extras.push({ label: unlistedAnswerLabel(key), value: val });
  }
  if (extras.length) groups.push({ section: "Other", items: extras });

  return groups.length ? groups : null;
}

// The answers a second photographer reads: the snapshot with only the questions
// of the service's own questionnaire, asked now or once, that are about the
// shoot. Ones marked `booking` (the package, add-ons, booked or still deciding)
// or `confidential` (asked with a promise that nothing is shared) are left out,
// and so is any key the questionnaire doesn't know. Returns undefined when there is
// nothing safe to hand over (no questionnaire for the service, or a snapshot
// that isn't a JSON object).
export function shootAnswers(
  serviceType: string | undefined,
  snapshot: string | undefined,
): string | undefined {
  const q = serviceType ? getQuestionnaire(serviceType) : undefined;
  if (!q || !snapshot) return undefined;
  let answers: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(snapshot);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return undefined;
    }
    answers = withoutReplaced(serviceType ?? "", parsed as Record<string, unknown>);
  } catch {
    return undefined;
  }
  const kept: Record<string, unknown> = {};
  for (const section of readSections(q)) {
    for (const field of section.fields) {
      if (!field.booking && !field.confidential && field.id in answers) kept[field.id] = answers[field.id];
    }
  }
  return JSON.stringify(kept);
}
