// The files chosen for a shoot plan, read from storage and opened: a full page
// for each map, timeline and general file and each page of a PDF, and small
// pictures to go by. One file at a time, since a phone's photo takes hundreds
// of megabytes once it's open, and nothing is kept once the plan is drawn. A
// file that can't be opened, or that there's no room for, is named in the words
// instead, and the plan prints without it. Server-only.
//
// What a file is comes from its first bytes, read before the rest. Reading
// stops at the most an upload may be, a picture's size is checked from its
// header, and no new file is started once START_WITHIN_MS has passed. An error
// report says the kind of file and where opening it failed, never its name,
// its address or the error's own words.

import "server-only";
import * as Sentry from "@sentry/nextjs";
import type { StoredFile } from "@/lib/blob";
import type { PlanFile } from "@/lib/shoot-plan-files";
import { PICTURES_FIT } from "@/lib/shoot-plan-lines";
import type { FileSaid, PlanFilesSaid } from "@/lib/shoot-plan-pages";
import { settleOrThrow } from "@/lib/settle-within";
import { UPLOAD_KINDS } from "@/lib/uploads";
import { fileKind, openPdf, redrawPicture, type FileKind, type OpenedPdf } from "./files";
import { FRAMES, sheetShape, type SheetShape } from "./sheets";
import { withoutWords } from "./without-words";

// The most full pages: one timeline's, any other file's, and all together.
const TIMELINE_PAGES = 12;
const FILE_PAGES = 4;
const PAGES_FIT = 16;
const START_WITHIN_MS = 40_000;
// How long one file may take to arrive, once storage has answered.
const READ_WITHIN_MS = 12_000;
const MOST_BYTES = UPLOAD_KINDS.project.maxBytes;

// How large a picture is redrawn: enough to read small labels on a full page,
// a tall screenshot's words too, and enough for one of six.
const FULL = { edge: 2_200, least: 1_000 };
const SMALL = { edge: 900 };
// A picture this many times longer than it's wide stands thin on a full page.
const LONG = 2.5;

// A full page after the words. Its picture is drawn with the plan, and another
// PDF's page into its empty frame afterwards (`fill`).
export type Sheet = {
  title: string;
  // Who sent it and when, and which page of it this is.
  under: string;
  // Said of a page made for a bigger sheet, or a long picture.
  small?: string;
  // Said when a mark made on it can't be drawn here.
  unshown?: string;
  shape: SheetShape;
  picture?: Buffer;
  fill?: { from: OpenedPdf; sheet: number };
};

// Small pictures under the question they answered, or the moodboard they're on.
export type PictureGroup = { name: string; pictures: { jpeg: Buffer; caption: string }[] };

export type OpenedFiles = { sheets: Sheet[]; pictures: PictureGroup[]; words: PlanFilesSaid };

// Reads a stored file (readStoredFile in src/lib/blob.ts): null for one storage
// doesn't have.
type Read = (url: string) => Promise<StoredFile | null>;

// Timelines are first in line for the room, then maps, general files, and PDFs
// sent as pictures. They print in another order: maps, timelines, the rest.
const IN_LINE: PlanFile["kind"][] = ["timeline", "map", "other", "moodboard", "answer"];
const PRINTED: PlanFile["kind"][] = ["map", "timeline", "other", "moodboard", "answer"];

const WHERE = { files: "It's in Files.", answers: "It's in their answers." };

export async function openPlanFiles(
  chosen: readonly PlanFile[],
  { read, route, now = Date.now }: { read: Read; route: string; now?: () => number },
): Promise<OpenedFiles> {
  const started = now();
  const sheets = new Map<PlanFile, Sheet[]>();
  const pictures = new Map<PlanFile, PictureGroup["pictures"]>();
  const said = new Map<PlanFile, FileSaid[]>();
  let pagesLeft = PAGES_FIT;
  let picturesLeft = PICTURES_FIT;

  for (const file of [...chosen].sort((a, b) => IN_LINE.indexOf(a.kind) - IN_LINE.indexOf(b.kind))) {
    const lines: FileSaid[] = [];
    const say = (label: FileSaid["label"], text: string, href?: string) =>
      lines.push({ section: file.section, label, text, ...(href ? { href } : {}) });
    const onSession = file.session ? `, on ${file.session}` : "";
    if (file.link) say("Link", `${file.name}${onSession}`, file.link);
    const drawn: Sheet[] = [];
    const small: PictureGroup["pictures"] = [];

    for (const stored of file.stored) {
      const name = file.question ? stored.name : file.name;
      const where = file.question ? WHERE.answers : WHERE.files;
      const most = Math.min(pagesLeft, file.kind === "timeline" ? TIMELINE_PAGES : FILE_PAGES);
      const roomFor = (kind: FileKind) => (kind !== "pdf" && file.prints === "pictures" ? picturesLeft : pagesLeft) > 0;
      const opened =
        now() - started > START_WITHIN_MS
          ? "failed"
          : pagesLeft || (file.prints === "pictures" && picturesLeft)
            ? await openOne(stored.url, { prints: file.prints, most, roomFor }, { read, route })
            : "no room";
      if (opened === "failed") say("Not added", `Couldn't add this one: ${name}. ${where}`);
      else if (opened === "no room") say("Not added", `Not enough room for this one: ${name}. ${where}`);
      else if ("small" in opened) {
        picturesLeft--;
        small.push({ jpeg: opened.small, caption: file.question ? "" : name });
      } else {
        const about = [file.from ? `From ${file.from}${file.day ? `, ${file.day}` : ""}${onSession}.` : ""].filter(Boolean);
        const of = opened.pages.length;
        const pages = opened.pages.slice(0, most);
        pagesLeft -= pages.length;
        pages.forEach(({ unshown, ...page }, i) =>
          drawn.push({
            ...page,
            ...(unshown ? { unshown: `Some marks on it aren't shown here. Open the original in ${file.question ? "their answers" : "Files"}.` } : {}),
            title: name,
            under: [...about, ...(page.fill ? [`Page ${i + 1} of ${of}.`] : [])].join(" "),
          }),
        );
        const range = pages.length === 1 ? "page 1" : `pages 1 to ${pages.length}`;
        say("At the end", `${name}${onSession}${pages.length < of ? `, ${range} of ${of}` : ""}`);
      }
    }
    if (small.length) {
      const pics = `${small.length} ${small.length === 1 ? "picture" : "pictures"}`;
      lines.unshift({ section: file.section, label: "At the end", text: file.question ? pics : file.name });
    }
    if (drawn.length) sheets.set(file, drawn);
    if (small.length) pictures.set(file, small);
    said.set(file, lines);
  }

  const printed = [...chosen].sort((a, b) => PRINTED.indexOf(a.kind) - PRINTED.indexOf(b.kind));
  // The moodboards are one group, and each question another.
  const groups = new Map<string, PictureGroup>();
  for (const file of printed) {
    const group = pictures.get(file);
    if (!group) continue;
    const name = file.question ? `${file.question.name}, on the questionnaire` : "Moodboard";
    groups.set(name, { name, pictures: [...(groups.get(name)?.pictures ?? []), ...group] });
  }
  return {
    sheets: printed.flatMap((file) => sheets.get(file) ?? []),
    pictures: [...groups.values()],
    words: {
      said: printed.flatMap((file) => said.get(file) ?? []),
      questions: chosen.flatMap((file) => (file.question && said.get(file)?.length ? [file.question.id] : [])),
    },
  };
}

type OpenedPage = Pick<Sheet, "shape" | "picture" | "fill" | "small"> & { unshown?: boolean };
type Opened = { small: Buffer } | { pages: OpenedPage[] };

// One file, opened, or why it isn't. Never throws.
async function openOne(
  url: string,
  // How its pictures print, the most pages of it that will, and whether there's
  // room for a kind of file at all.
  { prints, most, roomFor }: { prints: PlanFile["prints"]; most: number; roomFor: (kind: FileKind) => boolean },
  { read, route }: { read: Read; route: string },
): Promise<Opened | "failed" | "no room"> {
  let kind: FileKind | null = null;
  try {
    const stored = await read(url);
    if (!stored) return "failed";
    const reader = stored.stream.getReader();
    const reading = readStarting(reader, (start) => {
      kind = fileKind(start);
      return !!kind && roomFor(kind);
    });
    const file = await settleOrThrow(reading, READ_WITHIN_MS, () => void reader.cancel().catch(() => undefined));
    if (!kind) return "failed";
    if (!file) return roomFor(kind) ? "failed" : "no room";
    if (kind === "pdf") {
      const from = await openPdf(file, most);
      return {
        pages: from.sheets.map(({ unshown, ...size }, sheet) => {
          const small = madeFor(size);
          return { shape: sheetShape(size), fill: { from, sheet }, ...(small ? { small } : {}), unshown };
        }),
      };
    }
    if (prints === "pictures") return { small: (await redrawPicture(file, kind, SMALL)).jpeg };
    const picture = await redrawPicture(file, kind, FULL);
    const long = Math.max(picture.width, picture.height) > LONG * Math.min(picture.width, picture.height);
    return { pages: [{ shape: sheetShape(picture), picture: picture.jpeg, ...(long ? { small: `It's long, so ${SMALL_HERE}` } : {}) }] };
  } catch (err) {
    Sentry.captureException(withoutWords(err, "A file couldn't be opened for a shoot plan"), {
      tags: { route, stage: "file", kind: kind ?? "unread" },
      level: "warning",
    });
    return "failed";
  }
}

// The bytes a kind of file is told by.
const START = 1_024;

// Reads a file, asking `wanted` once its start is in whether to go on. Null when
// it isn't, or when it runs past the most an upload may be; the rest is then
// left unread.
async function readStarting(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  wanted: (start: Uint8Array) => boolean,
): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  let asked = false;
  const joined = () => (chunks.length === 1 ? chunks[0] : new Uint8Array(Buffer.concat(chunks)));
  for (;;) {
    const { done, value } = await reader.read();
    if (value) {
      size += value.byteLength;
      chunks.push(value);
    }
    if (!asked && (done || size >= START)) {
      asked = true;
      if (!wanted(joined())) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
    }
    if (size > MOST_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    if (done) return joined();
  }
}

// A page drawn at well under its own size says what it was made for: "Made for
// 24 x 36 in".
function madeFor(size: { width: number; height: number }): string | undefined {
  const frame = FRAMES[sheetShape(size)].frame;
  if (Math.min(frame.width / size.width, frame.height / size.height) >= 0.6) return undefined;
  const inches = (points: number) => Math.round(points / 72);
  return `Made for ${inches(size.width)} x ${inches(size.height)} in, so ${SMALL_HERE}`;
}
const SMALL_HERE = "it's small here. Zoom in on screen, or print the original.";
