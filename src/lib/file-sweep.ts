// The daily file cleanup: which stored files no project or booking uses, since
// when, and what a run does about them. A file counts as linked when the
// random part Blob adds to its name appears anywhere in a project's or a
// booking's row, so a new column is covered without a change here. Each run
// notes the day it first found a file unlinked; one that stays unlinked for
// its folder's days is due, and one that is linked again starts over. The run
// reports by default and deletes only once `file-sweep` in app_settings says
// "on". Whatever can't be read or told for certain keeps the file.
//
// The storage, the store, the clock and the email are passed in (SweepWorld;
// the real ones are in file-sweep-store.ts), so the specs run all of it
// without a server.

import type { StoredPage } from "./blob";
import { isSet } from "./config";
import { daysBetween, shiftDay } from "./field-format";
import { PLAN_PDF_PREFIX } from "./plan-pdfs";
import {
  PROJECT_UPLOAD_PREFIX,
  QUESTIONNAIRE_UPLOAD_PREFIX,
  isProjectFile,
  normalFileUrl,
  storeHostFromToken,
} from "./uploads";

// The folders a run goes through, and how many days a file in each stays once
// it's unlinked.
export const SWEPT_FOLDERS = [
  { folder: QUESTIONNAIRE_UPLOAD_PREFIX, label: "Questionnaire uploads", days: 60 },
  { folder: PROJECT_UPLOAD_PREFIX, label: "Portal uploads", days: 7 },
  { folder: PLAN_PDF_PREFIX, label: "Plan PDFs", days: 7 },
] as const;

// How long a file has been unlinked when the one report goes.
const REPORT_AFTER_DAYS = 7;
// The most days between two complete runs for the first days noted to stand.
// After a longer gap a file may have been linked and let go in between.
const LONGEST_GAP_DAYS = 2;
// The most files one run, or one deleted project's answers, may delete.
export const MOST_DELETED = 50;
// Deletes that fail one after another before the rest are left.
const FAILURES_IN_A_ROW = 3;
// More stored files than this and not one linked is a fault (another
// database, say), so nothing is deleted.
const FEW_FILES = 10;
// How many deleted paths are kept.
const GONE_KEPT = 200;
// How far into the daily job the last piece of work may start.
export const LATEST_START_MS = 240_000;

// Where the cleanup keeps what it knows in app_settings: its mode, the
// unlinked files with the day each was first found, the day the report went,
// the last run's result, and the last paths deleted. The day a run deletes on
// is claimed under a name of its own, since claiming clears earlier keys that
// start with it.
export const SWEEP_KEYS = {
  mode: "file-sweep",
  seen: "file-sweep:seen",
  reported: "file-sweep:reported",
  last: "file-sweep:last",
  gone: "file-sweep:gone",
} as const;
export const SWEEP_CLAIM = "file-sweep-day";

export type SweepMode = "off" | "report" | "on";

// What a run counted. `due` is every file past its days, and `deleted` and
// `failed` are this run's. `kept` files carry no random part.
export type SweepCounts = {
  mode: Exclude<SweepMode, "off">;
  stored: number;
  linked: number;
  unlinked: number;
  due: number;
  deleted: number;
  failed: number;
  kept: number;
};
export type SweepResult = "skipped" | "off" | "failed" | SweepCounts;

// Whether so many files with not one linked looks like a fault.
const noneToGoBy = (counts: SweepCounts) => counts.stored > FEW_FILES && counts.linked === 0;

// An unlinked file: its folder and path, when it was uploaded, the day it was
// first found unlinked, and the day it goes.
export type UnlinkedFile = {
  folder: string;
  url: string;
  pathname: string;
  uploadedAt: Date;
  since: string;
  goesOn: string;
};

// What the report is written from: every unlinked file, whether no stored file
// is linked, whether that would hold back every delete, and the day.
export type SweepReport = { files: UnlinkedFile[]; noneLinked: boolean; heldBack: boolean; today: string };

// One page of a table's whole rows, in id order: the ones after `after`, or
// the first. Empty past the last. Throws when it can't be read.
export type RowPage = (after: string | null) => Promise<Record<string, unknown>[]>;

export type SweepWorld = {
  env: Record<string, string | undefined>;
  // The studio's day.
  today: string;
  // How long the daily job has been running, in milliseconds.
  elapsed: () => number;
  get: (key: string) => Promise<unknown>;
  set: (key: string, value: unknown) => Promise<void>;
  claimDay: (name: string, day: string) => Promise<boolean>;
  list: (folder: string, cursor?: string) => Promise<StoredPage>;
  tables: readonly RowPage[];
  remove: (url: string) => Promise<void>;
  sendReport: (report: SweepReport) => Promise<void>;
  report: (err: unknown) => void;
};

// ── Where it runs ──

// The host of the store whose files this site may clean up, or null where it
// may not: only the live site, or the suite with its stand-in, since a copy of
// the site with the real store's token and another database would find every
// file unlinked. Null too with no token to name the store.
export function sweptStoreHost(env: Record<string, string | undefined>): string | null {
  if (env.VERCEL_ENV !== "production" && !isSet("VERCEL_BLOB_API_URL", env)) return null;
  return storeHostFromToken(env.BLOB_READ_WRITE_TOKEN);
}

// The mode a stored value names. Unset, or anything else, reports.
export function sweepMode(value: unknown): SweepMode {
  return value === "off" || value === "on" ? value : "report";
}

// ── What counts as linked ──

// The random part Blob adds to a stored file's name: a hyphen, then 30 letters
// and digits, before the extension. Null for a name without one, which the
// site didn't make.
export function randomPart(address: string): string | null {
  return /-([A-Za-z0-9]{30})(?:\.[^./]*)?$/.exec(address)?.[1] ?? null;
}

// Which of these random parts appear anywhere in the tables' rows. Each table
// is read until a page comes back empty, so a row added or deleted meanwhile
// changes nothing; an error on any page is thrown, since a part missing from
// some of the rows says nothing. `beforePage` may throw to stop.
export async function linkedParts(
  parts: Iterable<string>,
  tables: readonly RowPage[],
  beforePage: () => void = () => {},
): Promise<Set<string>> {
  const loose = new Set(parts);
  const linked = new Set<string>();
  for (const rowsAfter of tables) {
    let after: string | null = null;
    for (;;) {
      beforePage();
      const rows = await rowsAfter(after);
      if (rows.length === 0) break;
      for (const row of rows) {
        const text = JSON.stringify(row);
        for (const part of loose) {
          if (!text.includes(part)) continue;
          linked.add(part);
          loose.delete(part);
        }
      }
      const last: unknown = rows[rows.length - 1].id;
      if (typeof last !== "string" || last === after) throw new Error("A page of rows named no row to go on from.");
      after = last;
    }
  }
  return linked;
}

// ── The clock ──

type Seen = { day: string; files: Record<string, unknown> };

const isDay = (value: unknown): value is string =>
  typeof value === "string" && value !== "" && shiftDay(value, {}) === value;

// The notes the last complete run left, or null when their first days can't
// stand: none, not readable, or from more than two days ago (or a day still
// to come).
function standingNotes(value: unknown, today: string): Seen | null {
  if (!value || typeof value !== "object") return null;
  const { day, files } = value as Partial<Seen>;
  if (!isDay(day) || !files || typeof files !== "object" || Array.isArray(files)) return null;
  const gap = daysBetween(day, today);
  return gap >= 0 && gap <= LONGEST_GAP_DAYS ? { day, files } : null;
}

// The day a file was first found unlinked, by the notes, else today.
function unlinkedSince(notes: Seen | null, pathname: string, today: string): string {
  const since = notes && Object.hasOwn(notes.files, pathname) ? notes.files[pathname] : undefined;
  return notes && isDay(since) && since <= notes.day ? since : today;
}

// ── The run ──

// One run of the cleanup. Never throws: a failure is reported and answers
// "failed", with nothing deleted. Every result but "skipped" is kept with its
// day, so a copy of the site that may not run it can't write over the live
// site's.
export async function runSweep(world: SweepWorld): Promise<SweepResult> {
  const storeHost = sweptStoreHost(world.env);
  if (!storeHost) return "skipped";
  let result: SweepResult;
  try {
    result = await sweep(world, storeHost);
  } catch (err) {
    world.report(err);
    result = "failed";
  }
  try {
    await world.set(SWEEP_KEYS.last, { day: world.today, result });
  } catch (err) {
    world.report(err);
  }
  return result;
}

async function sweep(world: SweepWorld, storeHost: string): Promise<SweepResult> {
  const mode = sweepMode(await world.get(SWEEP_KEYS.mode));
  if (mode === "off") return "off";
  const { today } = world;
  const outOfTime = () => world.elapsed() >= LATEST_START_MS;
  const inTime = () => {
    if (outOfTime()) throw new Error("The daily job had no time left for the file cleanup.");
  };

  const files = await listStored(world, inTime);
  const counts: SweepCounts = {
    mode,
    stored: files.length,
    linked: 0,
    unlinked: 0,
    due: 0,
    deleted: 0,
    failed: 0,
    kept: 0,
  };
  if (files.length === 0) {
    await world.set(SWEEP_KEYS.seen, { day: today, files: {} });
    return counts;
  }

  // Only a file at a plain address in its own folder of the site's own store,
  // with a random part, can be told from the rest and deleted.
  const told = files.flatMap((file) => {
    const part = isProjectFile(file.url, storeHost, [file.folder]) ? randomPart(file.pathname) : null;
    return part && file.url.includes(part) ? [{ ...file, part }] : [];
  });
  const linked = await linkedParts(told.map((f) => f.part), world.tables, inTime);
  const loose = told.filter((f) => !linked.has(f.part));

  const notes = standingNotes(await world.get(SWEEP_KEYS.seen), today);
  const unlinked: UnlinkedFile[] = loose
    .map(({ folder, days, url, pathname, uploadedAt }) => {
      const since = unlinkedSince(notes, pathname, today);
      return { folder, url, pathname, uploadedAt, since, goesOn: shiftDay(since, { days }) };
    })
    .sort((a, b) => a.since.localeCompare(b.since) || a.pathname.localeCompare(b.pathname));
  await world.set(SWEEP_KEYS.seen, {
    day: today,
    files: Object.fromEntries(unlinked.map((f) => [f.pathname, f.since])),
  });

  const due = unlinked.filter((f) => f.goesOn <= today);
  counts.kept = files.length - told.length;
  counts.linked = told.length - loose.length;
  counts.unlinked = unlinked.length;
  counts.due = due.length;

  if (mode === "report") {
    if (!outOfTime()) await reportOnce(world, unlinked, counts);
    return counts;
  }
  return deleteDue(world, due, counts, outOfTime);
}

// Every file in the three folders, each once, with its folder and its days.
// Throws when any page can't be read, or says more follow without saying where.
async function listStored(world: SweepWorld, inTime: () => void) {
  const files = new Map<string, StoredPage["files"][number] & { folder: string; days: number }>();
  for (const { folder, days } of SWEPT_FOLDERS) {
    let cursor: string | undefined;
    do {
      inTime();
      const page = await world.list(folder, cursor);
      for (const file of page.files) files.set(file.pathname, { ...file, folder, days });
      if (page.hasMore && (!page.cursor || page.cursor === cursor)) {
        throw new Error("Storage said more files follow, but not where.");
      }
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
  }
  return [...files.values()];
}

// Sends the one report, the first time any file has been unlinked for a week,
// and marks it sent only once it has gone, so a failed send is tried again the
// next day. A failure is reported and leaves the run's result as it is.
async function reportOnce(world: SweepWorld, unlinked: UnlinkedFile[], counts: SweepCounts): Promise<void> {
  if (!unlinked.some((f) => daysBetween(f.since, world.today) >= REPORT_AFTER_DAYS)) return;
  try {
    if (await world.get(SWEEP_KEYS.reported)) return;
    await world.sendReport({
      files: unlinked,
      noneLinked: counts.linked === 0,
      heldBack: noneToGoBy(counts),
      today: world.today,
    });
    await world.set(SWEEP_KEYS.reported, world.today);
  } catch (err) {
    world.report(err);
  }
}

// Deletes the files that are due, the longest unlinked first, in one run a
// day. Each path is recorded right after its delete, marked `unsure` when the
// delete failed or gave no answer in time, since the file may be gone all the
// same. A record that can't be saved ends the run, so at most one delete goes
// unrecorded.
async function deleteDue(
  world: SweepWorld,
  due: UnlinkedFile[],
  counts: SweepCounts,
  outOfTime: () => boolean,
): Promise<SweepCounts> {
  if (due.length === 0) return counts;
  if (noneToGoBy(counts)) {
    world.report(new Error(`None of the ${counts.stored} stored files is linked, so none was deleted.`));
    return counts;
  }
  if (outOfTime()) return counts;
  const kept = await world.get(SWEEP_KEYS.gone);
  let gone: ({ path?: unknown } | null)[] = Array.isArray(kept) ? kept : [];
  if (!(await world.claimDay(SWEEP_CLAIM, world.today))) return counts;
  const { deleted, failed } = await deleteInTurn(due, {
    remove: world.remove,
    report: world.report,
    stop: outOfTime,
    record: async ({ pathname }, sure) => {
      // One entry a path, so a file that fails every day takes one place, and
      // a delete that goes through replaces the unsure one.
      const entry = { path: pathname, day: world.today, ...(sure ? {} : { unsure: true }) };
      gone = [...gone.filter((g) => g?.path !== pathname), entry].slice(-GONE_KEPT);
      await world.set(SWEEP_KEYS.gone, gone);
    },
  });
  return { ...counts, deleted, failed };
}

// Deletes files one after another, at most MOST_DELETED of them, and tells
// `record` of each whether it surely went. A failed delete is counted and the
// next is tried; three in a row, a `record` that throws, or `stop` ends it.
// The first failure is reported, and the rest only counted. Never throws.
export async function deleteInTurn<F extends { url: string }>(
  files: readonly F[],
  how: {
    remove: (url: string) => Promise<void>;
    report: (err: unknown) => void;
    stop?: () => boolean;
    record?: (file: F, sure: boolean) => Promise<void>;
  },
): Promise<{ deleted: number; failed: number }> {
  let deleted = 0;
  let failed = 0;
  let inARow = 0;
  for (const file of files.slice(0, MOST_DELETED)) {
    if (how.stop?.()) break;
    let sure = true;
    try {
      await how.remove(file.url);
      deleted++;
      inARow = 0;
    } catch (err) {
      sure = false;
      failed++;
      inARow++;
      if (failed === 1) how.report(err);
    }
    try {
      await how.record?.(file, sure);
    } catch (err) {
      how.report(err);
      break;
    }
    if (inARow === FAILURES_IN_A_ROW) break;
  }
  return { deleted, failed };
}

// ── A deleted project's answers ──

// Deletes the files a deleted project's answers listed, each only when it has
// a random part that no project's or booking's row holds. Each address is read
// in its one plain spelling first, so the file that is checked is the file that
// goes: answers hold an address as it was sent, and one written with "..", a
// backslash or an escape could carry one file's part and name another. Throws
// when the rows can't all be read, with nothing deleted.
export async function deleteLooseFiles(
  urls: readonly string[],
  world: Pick<SweepWorld, "tables" | "remove" | "report">,
): Promise<{ deleted: number; failed: number }> {
  const told = [...new Set(urls.map(normalFileUrl))].flatMap((url) => {
    const part = randomPart(url);
    return part ? [{ url, part }] : [];
  });
  if (told.length === 0) return { deleted: 0, failed: 0 };
  const linked = await linkedParts(told.map((f) => f.part), world.tables);
  return deleteInTurn(told.filter((f) => !linked.has(f.part)), world);
}
