// Which of a project's files the shoot plan can hold, and which start ticked:
// maps and floor plans, timelines, moodboards, general files, and what came with
// the questionnaire, one tick for each question. A proposal, a contract, an
// invoice, a gallery, a film or a plan PDF is never among them, nor a file from
// answers still waiting for his check.
//
// Every file is looked up in the very list the file links open from
// (projectFiles): on his own copy the owner's, and on the copy to hand over what
// a second photographer of the project can already open, so a tick can never put
// anything else on it. A tick names a file by its key in those links, and a key
// that isn't listed is nothing. On his copy the maps and timelines of the
// booking's other sessions are offered too. For the server.

import { sameBooking } from "./bookings";
import type { ClientDocumentEntry } from "./clients";
import { STUDIO_TIME_ZONE, eventDay, formatHumanDate } from "./field-format";
import { firstName } from "./first-name";
import { documentTypeLabel } from "./labels";
import { collaboratorDocuments, projectFiles, type ProjectFile } from "./project-files";
import { shootAnswers } from "./questionnaire-digest";
import { fileQuestions, type PlanProject } from "./shoot-plan-pages";
import type { PanelFile } from "./shoot-plan-lines";
import type { SectionId } from "./shoot-plan";
import { fileHref, fileKey, isPrivateBlobUrl } from "./uploads";
import { webUrl } from "./web-url";

// The kinds of a project's files a plan can hold: the section each belongs with,
// and how its pictures print.
const KINDS = {
  map: { section: "places", prints: "pages" },
  timeline: { section: "timeline", prints: "pages" },
  moodboard: { section: "feel", prints: "pictures" },
  other: { section: "also", prints: "pages" },
} as const satisfies Record<string, { section: SectionId; prints: "pages" | "pictures" }>;
type FileKindName = keyof typeof KINDS;

// One thing to tick: a file or a link on the project, or every file one question
// was sent.
export type PlanFile = {
  kind: FileKindName | "answer";
  // Its keys in the file links: one, or a question's files' each.
  keys: string[];
  name: string;
  // The section it belongs with, which names it at its end.
  section: SectionId;
  prints: "pages" | "pictures";
  ticked: boolean;
  // The files, to read from storage. None for a link, which has its address.
  stored: ProjectFile[];
  link?: string;
  // Who sent it and the day, where the project knows: for his copy alone.
  from?: string;
  day?: string;
  // The other session of the booking it's on.
  session?: string;
  // The question it was sent for: its id, and what it asks for.
  question?: { id: string; name: string };
  // Where it opens from the hub.
  href?: string;
};

export type FilesProject = PlanProject & { documents?: ClientDocumentEntry[] };

export type FilesInput<P extends FilesProject> = {
  project: P;
  full: boolean;
  // The site's own store (blobStoreHost). Without one there's nothing to read,
  // and only links are listed.
  storeHost: string | null;
  formPackage?: string;
  // The booking's sessions, in session order, and what each is called.
  sessions?: readonly P[];
  nameOf?: (session: P) => string;
};

// What a second photographer's page has of a project: the kinds of file meant
// for them, and the answers about the shoot (getProjectForViewer).
const asPhotographer = <P extends FilesProject>(project: P): P => ({
  ...project,
  documents: collaboratorDocuments(project.documents),
  questionnaireSnapshot: shootAnswers(project.serviceType, project.questionnaireSnapshot),
});

const madeAt = (d: ClientDocumentEntry) => Date.parse(d.uploadedAt ?? "") || 0;
const isKind = (type: string): type is FileKindName => Object.hasOwn(KINDS, type);

// The first kinds a plan is made better by, then what might be anything.
const ORDER: FileKindName[] = ["map", "timeline", "moodboard"];

// Every file of these kinds on one project, newest first, each once.
function listed(project: FilesProject, kinds: readonly FileKindName[], open: ReadonlyMap<string, ProjectFile>, full: boolean): PlanFile[] {
  const seen = new Set<string>();
  return kinds.flatMap((kind) => {
    const entries = (project.documents ?? [])
      .map((entry, i) => ({ entry, i }))
      .filter(({ entry }) => typeof entry?.url === "string" && (isKind(entry.type ?? "") ? entry.type : "other") === kind)
      .filter(({ entry }) => kind !== "other" || !entry.type || entry.type === "other")
      // Of two alike, the later in the list is newer.
      .sort((a, b) => madeAt(b.entry) - madeAt(a.entry) || b.i - a.i)
      .map(({ entry }) => entry);
    const files = entries.flatMap((entry): PlanFile[] => {
      const key = fileKey(entry.url);
      const stored = open.get(key);
      const isLink = !isPrivateBlobUrl(entry.url) && webUrl.safeParse(entry.url).success;
      if (seen.has(key) || (!stored && !isLink)) return [];
      seen.add(key);
      return [
        {
          kind,
          keys: [key],
          name: entry.label?.trim() || documentTypeLabel(kind),
          ...KINDS[kind],
          ticked: kind !== "other",
          stored: stored ? [stored] : [],
          ...(stored ? {} : { link: entry.url }),
          ...(full ? sentBy(project, entry) : {}),
          href: fileHref(project.id, entry.url),
        },
      ];
    });
    // The newest timeline alone, so an old version never prints by itself.
    return kind === "timeline" ? files.map((file, i) => ({ ...file, ticked: i === 0 })) : files;
  });
}

function sentBy(project: FilesProject, entry: ClientDocumentEntry): Pick<PlanFile, "from" | "day"> {
  const from =
    entry.uploadedBy === "julian"
      ? "you"
      : entry.uploadedBy === "client"
        ? firstName(entry.uploadedAs === "partner" ? project.partnerName : project.clientName)
        : undefined;
  const day = formatHumanDate(entry.uploadedAt, { timeZone: STUDIO_TIME_ZONE, withYear: false });
  return { ...(from ? { from } : {}), ...(day ? { day } : {}) };
}

const openable = (project: FilesProject, storeHost: string | null) =>
  new Map(projectFiles(project, storeHost, { answers: true }).map((file) => [file.key, file]));

// What a file question asks for, in a few words: "Upload inspiration photos
// (optional)" is "Inspiration photos".
export function askedFor(label: string): string {
  const words = label.replace(/^upload\s+/i, "").replace(/\s*\(optional\)\s*$/i, "").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const LOOKS_LIKE_PDF = /\.pdf$/i;
const isPdf = (file: ProjectFile) => LOOKS_LIKE_PDF.test(file.name) || LOOKS_LIKE_PDF.test(new URL(file.url).pathname);

// Everything there is to tick for one copy, in the order the panel lists it.
export function planFiles<P extends FilesProject>({ project, full, storeHost, formPackage, sessions = [], nameOf }: FilesInput<P>): PlanFile[] {
  const seen = full ? project : asPhotographer(project);
  const open = openable(seen, storeHost);
  const own = listed(seen, ORDER, open, full);
  const others = !full
    ? []
    : sameBooking(project, sessions)
        .filter((s) => s.id !== project.id)
        .flatMap((s) => {
          const sameDay = !!eventDay(s.eventDate) && eventDay(s.eventDate) === eventDay(project.eventDate);
          return listed(s, ["map", "timeline"], openable(s, storeHost), full).map((file) => ({
            ...file,
            ticked: file.ticked && sameDay,
            session: nameOf?.(s) ?? "another session",
          }));
        });
  const answers = fileQuestions(project, { full, formPackage }).flatMap(({ field, home, files }): PlanFile[] => {
    const stored = files.flatMap((file) => open.get(fileKey(file.url)) ?? []);
    if (!stored.length) return [];
    const what = stored.some(isPdf) ? "file" : "picture";
    return [
      {
        kind: "answer",
        keys: stored.map((file) => file.key),
        name: `${stored.length} ${what}${stored.length === 1 ? "" : "s"}`,
        section: home.section,
        prints: field.prints ?? "pictures",
        // They can be the couple's own family, and a paper copy stays with
        // whoever has it, so on the one to hand over he ticks them himself.
        ticked: full,
        stored,
        question: { id: field.id, name: askedFor(field.label) },
      },
    ];
  });
  // This project's own, all of them, then the other sessions'. A file on two
  // lists is offered once, where it's found first.
  const once = new Set<string>();
  return [...own, ...answers, ...listed(seen, ["other"], open, full), ...others].flatMap((file) => {
    const keys = file.keys.filter((key) => !once.has(key));
    for (const key of keys) once.add(key);
    return keys.length ? [{ ...file, keys, stored: file.stored.filter((s) => keys.includes(s.key)) }] : [];
  });
}

// What the page showed as on and as off when the button was pressed, by key. A
// file it didn't show goes by its own tick, so a map that arrives while the page
// is open is still on the plan.
export type Ticks = { on: readonly string[]; off: readonly string[] };

// What goes on the plan, and how many of the keys shown as on aren't listed:
// taken off the project since the page loaded, or never its to print. Those are
// never opened.
export function chosenFiles(files: readonly PlanFile[], { on, off }: Ticks = { on: [], off: [] }): { chosen: PlanFile[]; gone: number } {
  const known = new Set(files.flatMap((file) => file.keys));
  const chosen = files.filter((file) => {
    if (file.keys.some((key) => off.includes(key))) return false;
    return file.ticked || file.keys.some((key) => on.includes(key));
  });
  return { chosen, gone: new Set(on.filter((key) => !known.has(key))).size };
}

// The same, as the panel lists them: a name that opens it, what it is, who sent
// it and when.
export function panelFiles(files: readonly PlanFile[]): PanelFile[] {
  return files.map((file) => ({
    keys: file.keys,
    name: file.name,
    ...(file.href ? { href: file.href } : {}),
    detail: file.question
      ? `${file.question.name}, on the questionnaire`
      : [file.link ? "Link" : "", documentTypeLabel(file.kind), file.from ? `from ${file.from}` : "", file.day].filter(Boolean).join(", "),
    ticked: file.ticked,
    ...(file.session ? { session: file.session } : {}),
    pictures: file.prints === "pictures" ? file.stored.filter((s) => !isPdf(s)).length : 0,
  }));
}
