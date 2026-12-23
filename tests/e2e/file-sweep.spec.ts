import { test, expect } from "@playwright/test";
import { BLOB_STORE_HOST, BLOB_TOKEN, blobSuffix, suffixedFile } from "./support/blob";
import {
  LATEST_START_MS,
  SWEEP_KEYS,
  deleteLooseFiles,
  linkedParts,
  randomPart,
  runSweep,
  sweepMode,
  type RowPage,
  type SweepCounts,
  type SweepReport,
  type SweepResult,
  type SweepWorld,
} from "../../src/lib/file-sweep";
import { MOST_NAMED, fileReportEmail } from "../../src/lib/file-report-email";
import { shiftDay } from "../../src/lib/field-format";

// The daily file cleanup's rules and the whole of its run (src/lib/
// file-sweep.ts), with a store, a clock and an inbox made up here: what counts
// as linked, how long a file has been unlinked, what a run reports or deletes,
// and what stops it. Nothing is deleted unless every part of a run went right.
// The daily job runs the real one in cron-keepalive.spec.ts.

type Row = Record<string, unknown>;

const LIVE = { VERCEL_ENV: "production", BLOB_READ_WRITE_TOKEN: BLOB_TOKEN };
const DAY = "2026-12-23";
const later = (days: number, from = DAY) => shiftDay(from, { days });

const portal = (name = "floor-plan.pdf") => suffixedFile("portal/11111111-2222-4333-8444-555555555555/", name);
const answer = (name = "mood.png") => suffixedFile("questionnaires/weddings/1700000000000-", name);
const plan = () => suffixedFile("client-plans/", "wedding-day-plan.pdf");
const pathOf = (url: string) => decodeURIComponent(new URL(url).pathname.slice(1));

let ids = 0;
const row = (columns: Row): Row => ({ id: `id-${String(++ids).padStart(8, "0")}`, ...columns });

// A stand-in for everything the cleanup works with. `files` are the store's
// addresses, `clients` and `bookings` the two tables' rows, and `settings`
// what app_settings holds; a run changes them as the real one would.
function fakeWorld(start: { files?: string[]; clients?: Row[]; bookings?: Row[]; mode?: unknown } = {}) {
  const w = {
    files: [...(start.files ?? [])],
    clients: [...(start.clients ?? [])],
    bookings: [...(start.bookings ?? [])],
    settings: new Map<string, unknown>(start.mode === undefined ? [] : [[SWEEP_KEYS.mode, start.mode]]),
    env: LIVE as Record<string, string | undefined>,
    elapsed: 0,
    // What a run did.
    removed: [] as string[],
    tried: [] as string[],
    emails: [] as SweepReport[],
    reports: [] as unknown[],
    pages: { list: 0, rows: 0 },
    claims: new Set<string>(),
    // Ways to fail, each asked before the step it names.
    failList: (() => false) as (folder: string, page: number) => boolean,
    failRows: (() => false) as (table: string, page: number) => boolean,
    failRemove: (() => false) as (url: string) => boolean,
    failSet: (() => false) as (key: string) => boolean,
    failGet: (() => false) as (key: string) => boolean,
    failSend: false,
    failClaim: false,
    onRowPage: (() => {}) as (table: string, page: number) => void,
    onRemove: (() => {}) as (url: string) => void,
    today: DAY,
  };

  async function run(day = w.today): Promise<SweepResult> {
    w.today = day;
    w.removed = [];
    w.tried = [];
    w.reports = [];
    w.pages = { list: 0, rows: 0 };
    const table = (name: "clients" | "bookings"): RowPage => {
      let page = 0;
      return async (after) => {
        page++;
        w.pages.rows++;
        if (w.failRows(name, page)) throw new Error("the read failed");
        const rows = w[name]
          .filter((r) => after === null || String(r.id) > after)
          .sort((a, b) => String(a.id).localeCompare(String(b.id)))
          .slice(0, 1000);
        w.onRowPage(name, page);
        return rows;
      };
    };
    const world: SweepWorld = {
      env: w.env,
      today: day,
      elapsed: () => w.elapsed,
      get: async (key) => {
        if (w.failGet(key)) throw new Error("the setting couldn't be read");
        return structuredClone(w.settings.get(key) ?? null);
      },
      set: async (key, value) => {
        if (w.failSet(key)) throw new Error("the setting couldn't be saved");
        w.settings.set(key, structuredClone(value));
      },
      claimDay: async (name, claimed) => {
        if (w.failClaim) throw new Error("the day couldn't be claimed");
        const key = `${name}:${claimed}`;
        return w.claims.has(key) ? false : !!w.claims.add(key);
      },
      list: async (folder, cursor) => {
        w.pages.list++;
        const from = Number(cursor ?? 0);
        if (w.failList(folder, from / 1000 + 1)) throw new Error("the list failed");
        const all = w.files.filter((url) => pathOf(url).startsWith(folder)).sort();
        const hasMore = all.length > from + 1000;
        return {
          files: all
            .slice(from, from + 1000)
            .map((url) => ({ url, pathname: pathOf(url), uploadedAt: new Date("2026-10-03T16:00:00Z") })),
          hasMore,
          ...(hasMore ? { cursor: String(from + 1000) } : {}),
        };
      },
      tables: [table("clients"), table("bookings")],
      remove: async (url) => {
        w.tried.push(url);
        w.onRemove(url);
        if (w.failRemove(url)) throw new Error("the delete failed");
        w.files = w.files.filter((f) => f !== url);
        w.removed.push(url);
      },
      sendReport: async (report) => {
        if (w.failSend) throw new Error("the email failed");
        w.emails.push(report);
      },
      report: (err) => w.reports.push(err),
    };
    return runSweep(world);
  }
  // A run that counted, for the tests that only read its counts.
  async function counts(day?: string): Promise<SweepCounts> {
    const result = await run(day);
    expect(typeof result, JSON.stringify(result)).toBe("object");
    return result as SweepCounts;
  }
  // The day each unlinked file was first found, by address.
  function since() {
    const seen = w.settings.get(SWEEP_KEYS.seen) as { day: string; files: Record<string, string> } | undefined;
    return (url: string) => seen?.files[pathOf(url)];
  }
  // Notes as a complete run on `day` left them.
  function noted(day: string, files: Record<string, string>) {
    w.settings.set(SWEEP_KEYS.seen, {
      day,
      files: Object.fromEntries(Object.entries(files).map(([url, since]) => [pathOf(url), since])),
    });
  }

  return Object.assign(w, { run, counts, since, noted });
}

const gonePaths = (w: ReturnType<typeof fakeWorld>) =>
  ((w.settings.get(SWEEP_KEYS.gone) ?? []) as { path: string; day: string }[]).map((g) => g.path);

test.describe("what counts as linked", () => {
  const answers = (value: unknown) => JSON.stringify({ inspiration: JSON.stringify(value) });
  const file = (url: string) => ({ url, name: "mood.png", size: 10 });

  for (const [where, columns] of [
    ["the links and files", (url: string) => ({ documents: [{ id: "d", label: "Plan", url }] })],
    ["the current answers", (url: string) => ({ questionnaire_snapshot: answers([file(url)]) })],
    ["the held answers", (url: string) => ({ questionnaire_pending: answers([file(url)]) })],
    ["the held answers' plan PDF", (url: string) => ({ questionnaire_pending_pdf: url })],
    ["an answer with no file name", (url: string) => ({ questionnaire_snapshot: answers([{ url }]) })],
    ["answers that aren't valid JSON", (url: string) => ({ questionnaire_snapshot: `{"inspiration": "[{${url}` })],
    ["a note", (url: string) => ({ status_history: [{ note: `The plan is at ${url} if needed` }] })],
    ["a saved AI result", (url: string) => ({ ai_results: { triage: { result: { text: url } } } })],
    ["a column this code has never heard of", (url: string) => ({ something_new: { deep: [url] } })],
  ] as const) {
    test(`a file in ${where} is linked`, async () => {
      for (const url of [portal(), answer(), plan()]) {
        const w = fakeWorld({ files: [url], clients: [row(columns(url))] });
        expect(await w.counts()).toMatchObject({ stored: 1, linked: 1, unlinked: 0, due: 0, kept: 0 });
        expect(w.since()(url)).toBeUndefined();
      }
    });
  }

  test("a file only a booking's row names is linked, and so is one two projects list", async () => {
    const [booked, shared] = [portal(), portal()];
    const w = fakeWorld({
      files: [booked, shared],
      clients: [row({ documents: [{ url: shared }] }), row({ documents: [{ url: shared }] })],
      bookings: [row({ notes: `See ${booked}` })],
    });
    expect(await w.counts()).toMatchObject({ stored: 2, linked: 2, unlinked: 0 });
  });

  test("an address written another way still links its file", async () => {
    const url = portal("floor plan.pdf").replace(/ /g, "%20");
    for (const written of [
      url.replace("https:", "http:"),
      url.replace(BLOB_STORE_HOST, `${BLOB_STORE_HOST}.`),
      `${url}?download=1`,
      url.replaceAll("%20", " "),
      url.replaceAll("%20", "%2520"),
    ]) {
      const w = fakeWorld({ files: [url], clients: [row({ documents: [{ url: written }] })] });
      expect(await w.counts(), written).toMatchObject({ linked: 1, unlinked: 0, kept: 0 });
    }
  });

  test("a name's random part is a hyphen and 30 letters and digits before its extension", () => {
    const part = blobSuffix();
    for (const name of [`plan-${part}.pdf`, `plan-${part}`, `a.b-c-${part}.tar`, `plan-${part}.`]) {
      expect(randomPart(`portal/${name}`), name).toBe(part);
    }
    for (const name of [
      "plan.pdf",
      `plan-${part.slice(1)}.pdf`,
      `plan-${part}x.pdf`,
      `plan_${part}.pdf`,
      `${part}.pdf`,
      `plan-${part}-2.pdf`,
      `plan-${part}.pdf/more`,
      `plan-${part.slice(0, 29)}_.pdf`,
    ]) {
      expect(randomPart(`portal/${name}`), name).toBeNull();
    }
  });

  test("a file without the random part is kept, never due", async () => {
    const base = `https://${BLOB_STORE_HOST}/portal`;
    const files = [
      `${base}/by-hand.pdf`,
      `${base}/plan-${blobSuffix().slice(1)}.pdf`,
      `${base}/plan-${blobSuffix()}x.pdf`,
      // A folder's own entry, as Vercel's storage page can make one.
      `${base}/${blobSuffix()}/`,
    ];
    const linkedOne = portal();
    const w = fakeWorld({ files: [...files, linkedOne], clients: [row({ documents: [{ url: linkedOne }] })], mode: "on" });
    for (let day = 0; day <= 61; day++) {
      expect(await w.counts(later(day))).toMatchObject({ stored: 5, linked: 1, unlinked: 0, due: 0, deleted: 0, kept: 4 });
    }
    expect(w.files).toHaveLength(5);
  });

  test("a file at an address that isn't plainly the site's own is kept", async () => {
    const files = [
      portal().replace(BLOB_STORE_HOST, "other.private.blob.vercel-storage.com"),
      `${portal()}?v=2`,
    ];
    const w = fakeWorld({ files, mode: "on" });
    w.noted(DAY, Object.fromEntries(files.map((url) => [url, later(-90)])));
    expect(await w.counts()).toMatchObject({ stored: 2, unlinked: 0, due: 0, deleted: 0, kept: 2 });
    expect(w.files).toEqual(files);
  });
});

test.describe("the clock", () => {
  // Each folder's days, counted over the days the clocks change on (March 8
  // and November 1, 2026).
  for (const [what, make, days, from] of [
    ["a portal upload in spring", portal, 7, "2026-03-04"],
    ["a portal upload in fall", portal, 7, "2026-10-29"],
    ["a plan PDF", plan, 7, "2026-10-29"],
    ["a questionnaire upload in spring", answer, 60, "2026-01-20"],
    ["a questionnaire upload in fall", answer, 60, "2026-09-20"],
  ] as const) {
    test(`${what} is due once it has been unlinked for ${days} days, and no sooner`, async () => {
      const url = make();
      const w = fakeWorld({ files: [url], mode: "on" });
      for (let day = 0; day < days; day++) {
        expect(await w.counts(later(day, from)), `day ${day}`).toMatchObject({ unlinked: 1, due: 0, deleted: 0 });
        expect(w.since()(url)).toBe(from);
      }
      expect(await w.counts(later(days, from))).toMatchObject({ unlinked: 1, due: 1, deleted: 1 });
      expect(w.files).toEqual([]);
    });
  }

  test("a file linked again on day 5 and unlinked on day 6 starts over", async () => {
    const url = portal();
    const w = fakeWorld({ files: [url], mode: "on" });
    for (let day = 0; day < 5; day++) await w.run(later(day));
    w.clients.push(row({ documents: [{ url }] }));
    expect(await w.counts(later(5))).toMatchObject({ linked: 1, unlinked: 0 });
    expect(w.since()(url)).toBeUndefined();
    w.clients = [];
    for (let day = 6; day < 13; day++) {
      expect(await w.counts(later(day)), `day ${day}`).toMatchObject({ unlinked: 1, due: 0 });
      expect(w.since()(url)).toBe(later(6));
    }
    expect(await w.counts(later(13))).toMatchObject({ due: 1, deleted: 1 });
  });

  test("one day missed, or one incomplete run, leaves the first day standing", async () => {
    const url = portal();
    const missed = fakeWorld({ files: [url] });
    await missed.run(DAY);
    await missed.run(later(2));
    expect(missed.since()(url)).toBe(DAY);

    const incomplete = fakeWorld({ files: [url] });
    await incomplete.run(DAY);
    incomplete.failRows = () => true;
    expect(await incomplete.run(later(1))).toBe("failed");
    incomplete.failRows = () => false;
    await incomplete.run(later(2));
    expect(incomplete.since()(url)).toBe(DAY);
  });

  test("more than two days since a complete run starts every clock again: missed, failed or off", async () => {
    const url = portal();
    for (const between of ["missed", "failed", "off"] as const) {
      const w = fakeWorld({ files: [url] });
      for (let day = 0; day < 6; day++) await w.run(later(day));
      expect(w.since()(url)).toBe(DAY);
      if (between !== "missed") {
        w.failRows = () => between === "failed";
        if (between === "off") w.settings.set(SWEEP_KEYS.mode, "off");
        expect(await w.run(later(6))).toBe(between);
        expect(await w.run(later(7))).toBe(between);
      }
      w.failRows = () => false;
      w.settings.set(SWEEP_KEYS.mode, "on");
      expect(await w.counts(later(8)), between).toMatchObject({ unlinked: 1, due: 0, deleted: 0 });
      expect(w.since()(url), between).toBe(later(8));
      expect(w.files).toEqual([url]);
    }
  });

  test("notes that are missing or can't be read start every clock today", async () => {
    const url = portal();
    const path = pathOf(url);
    for (const notes of [
      undefined,
      null,
      "2026-01-01",
      [],
      {},
      { day: DAY },
      { files: { [path]: later(-90) } },
      { day: "yesterday", files: { [path]: later(-90) } },
      { day: later(-1), files: [later(-90)] },
      { day: later(-1), files: "none" },
      { day: later(-1), files: { [path]: "a while ago" } },
      { day: later(-1), files: { [path]: 20260101 } },
      { day: later(-1), files: { [path]: "2026-02-30" } },
      // A first day after the notes' own, and notes from a day still to come.
      { day: later(-1), files: { [path]: DAY } },
      { day: later(1), files: { [path]: later(-90) } },
    ]) {
      const w = fakeWorld({ files: [url], mode: "on" });
      if (notes !== undefined) w.settings.set(SWEEP_KEYS.seen, notes);
      expect(await w.counts(), JSON.stringify(notes)).toMatchObject({ unlinked: 1, due: 0, deleted: 0 });
      expect(w.settings.get(SWEEP_KEYS.seen)).toEqual({ day: DAY, files: { [path]: DAY } });
    }
  });
});

test.describe("where and whether it runs", () => {
  test("only the live site or the suite's stand-in, with a token, runs it, and nothing is read or kept elsewhere", async () => {
    for (const env of [
      {},
      { BLOB_READ_WRITE_TOKEN: BLOB_TOKEN },
      { VERCEL_ENV: "preview", BLOB_READ_WRITE_TOKEN: BLOB_TOKEN },
      { VERCEL_ENV: "development", BLOB_READ_WRITE_TOKEN: BLOB_TOKEN },
      { VERCEL_BLOB_API_URL: " ", BLOB_READ_WRITE_TOKEN: BLOB_TOKEN },
      { VERCEL_ENV: "production" },
      { VERCEL_ENV: "production", BLOB_READ_WRITE_TOKEN: "  " },
      { VERCEL_ENV: "production", BLOB_READ_WRITE_TOKEN: "not-a-token" },
    ]) {
      const w = fakeWorld({ files: [portal()], mode: "on" });
      w.env = env;
      w.failGet = () => true;
      expect(await w.run(), JSON.stringify(env)).toBe("skipped");
      expect(w.pages).toEqual({ list: 0, rows: 0 });
      expect([...w.settings.keys()]).toEqual([SWEEP_KEYS.mode]);
      expect(w.reports).toEqual([]);
    }
    const standIn = fakeWorld({ files: [portal()] });
    standIn.env = { VERCEL_BLOB_API_URL: "http://localhost:4010/blob", BLOB_READ_WRITE_TOKEN: BLOB_TOKEN };
    expect(await standIn.run()).toMatchObject({ mode: "report", stored: 1 });
  });

  test("the mode is report unless it says off or on", () => {
    expect(sweepMode("off")).toBe("off");
    expect(sweepMode("on")).toBe("on");
    for (const value of [null, undefined, "report", "On", "yes", "", true, 1, { mode: "on" }, ["on"]]) {
      expect(sweepMode(value), JSON.stringify(value)).toBe("report");
    }
  });

  test("off lists and reads nothing, and is kept as the last result", async () => {
    const w = fakeWorld({ files: [portal()], mode: "off" });
    expect(await w.run()).toBe("off");
    expect(w.pages).toEqual({ list: 0, rows: 0 });
    expect(w.settings.get(SWEEP_KEYS.last)).toEqual({ day: DAY, result: "off" });
    expect(w.settings.has(SWEEP_KEYS.seen)).toBe(false);
  });

  test("with nothing stored the notes are cleared and no row is read", async () => {
    const w = fakeWorld({ clients: [row({})], mode: "on" });
    w.noted(later(-1), { [portal()]: later(-90) });
    expect(await w.run()).toEqual({
      mode: "on", stored: 0, linked: 0, unlinked: 0, due: 0, deleted: 0, failed: 0, kept: 0,
    });
    expect(w.pages).toEqual({ list: 3, rows: 0 });
    expect(w.settings.get(SWEEP_KEYS.seen)).toEqual({ day: DAY, files: {} });
  });
});

test.describe("what stops a run", () => {
  // One file due today and one linked, with the notes of yesterday's run.
  const dueWorld = (mode = "on") => {
    const [due, used] = [portal(), portal()];
    const w = fakeWorld({ files: [due, used], clients: [row({ documents: [{ url: used }] })], mode });
    w.noted(later(-1), { [due]: later(-7) });
    return { w, due, used };
  };
  const untouched = async (w: ReturnType<typeof fakeWorld>, files: string[]) => {
    const before = structuredClone(w.settings.get(SWEEP_KEYS.seen));
    expect(await w.run()).toBe("failed");
    expect(w.tried).toEqual([]);
    expect(w.files).toEqual(files);
    expect(w.settings.get(SWEEP_KEYS.seen)).toEqual(before);
    expect(w.settings.get(SWEEP_KEYS.last)).toEqual({ day: DAY, result: "failed" });
    expect(w.reports).toHaveLength(1);
    expect(w.claims.size).toBe(0);
  };

  test("the same files with nothing in the way: the due one goes, and its path is recorded", async () => {
    const { w, due, used } = dueWorld();
    expect(await w.run()).toEqual({
      mode: "on", stored: 2, linked: 1, unlinked: 1, due: 1, deleted: 1, failed: 0, kept: 0,
    });
    expect(w.files).toEqual([used]);
    expect(w.settings.get(SWEEP_KEYS.gone)).toEqual([{ path: pathOf(due), day: DAY }]);
    expect(w.reports).toEqual([]);
  });

  test("a mode, a list or a page of rows that can't be read deletes nothing and changes no note", async () => {
    for (const fail of [
      (w: ReturnType<typeof fakeWorld>) => (w.failGet = (key) => key === SWEEP_KEYS.mode),
      (w: ReturnType<typeof fakeWorld>) => (w.failGet = (key) => key === SWEEP_KEYS.seen),
      (w: ReturnType<typeof fakeWorld>) => (w.failSet = (key) => key === SWEEP_KEYS.seen),
      (w: ReturnType<typeof fakeWorld>) => (w.failList = (folder) => folder === "client-plans/"),
      (w: ReturnType<typeof fakeWorld>) => (w.failRows = (table) => table === "clients"),
      (w: ReturnType<typeof fakeWorld>) => (w.failRows = (table) => table === "bookings"),
      // The empty page that would have said the table was read to its end.
      (w: ReturnType<typeof fakeWorld>) => (w.failRows = (table, page) => table === "clients" && page === 2),
    ]) {
      const { w, due, used } = dueWorld();
      fail(w);
      await untouched(w, [due, used]);
    }
  });

  test("a list that fails on its second page is no list", async () => {
    const many = Array.from({ length: 1001 }, () => portal());
    const w = fakeWorld({ files: many, clients: [row({ documents: [{ url: many[0] }] })], mode: "on" });
    w.noted(later(-1), Object.fromEntries(many.map((url) => [url, later(-7)])));
    w.failList = (_folder, page) => page === 2;
    await untouched(w, many);
  });

  test("240 seconds into the job nothing starts", async () => {
    const { w, due, used } = dueWorld();
    w.elapsed = LATEST_START_MS;
    await untouched(w, [due, used]);
    expect(w.pages).toEqual({ list: 0, rows: 0 });
    w.elapsed = LATEST_START_MS - 1;
    expect(await w.run()).toMatchObject({ deleted: 1 });
  });

  test("time that runs out while the rows are read leaves the read incomplete", async () => {
    const { w, due, used } = dueWorld();
    w.onRowPage = () => void (w.elapsed = LATEST_START_MS);
    await untouched(w, [due, used]);
  });

  test("time that runs out between two deletes stops there, with what went recorded", async () => {
    const files = [portal(), portal(), portal()];
    const w = fakeWorld({ files, mode: "on" });
    w.noted(later(-1), { [files[0]]: later(-9), [files[1]]: later(-8), [files[2]]: later(-7) });
    w.onRemove = () => void (w.elapsed = LATEST_START_MS);
    expect(await w.run()).toMatchObject({ due: 3, deleted: 1, failed: 0 });
    expect(w.removed).toEqual([files[0]]);
    expect(gonePaths(w)).toEqual([pathOf(files[0])]);
  });

  test("more than 10 stored files and not one linked: nothing is deleted, and it's reported; 3 go on", async () => {
    const unlinked = (count: number) => {
      const files = Array.from({ length: count }, () => portal());
      const w = fakeWorld({ files, clients: [row({ client_name: "Avery" })], mode: "on" });
      w.noted(later(-1), Object.fromEntries(files.map((url) => [url, later(-7)])));
      return w;
    };
    const eleven = unlinked(11);
    expect(await eleven.run()).toMatchObject({ mode: "on", stored: 11, linked: 0, due: 11, deleted: 0, failed: 0 });
    expect(eleven.files).toHaveLength(11);
    expect(eleven.reports.map(String)).toEqual(["Error: None of the 11 stored files is linked, so none was deleted."]);
    expect(eleven.claims.size).toBe(0);

    const three = unlinked(3);
    expect(await three.run()).toMatchObject({ stored: 3, linked: 0, due: 3, deleted: 3 });
    expect(three.reports).toEqual([]);

    // With one of the 11 linked, the rest go.
    const oneLinked = unlinked(11);
    oneLinked.clients.push(row({ documents: [{ url: oneLinked.files[0] }] }));
    expect(await oneLinked.run()).toMatchObject({ stored: 11, linked: 1, due: 10, deleted: 10 });
  });

  test("a second run the same day deletes nothing more", async () => {
    const files = Array.from({ length: 51 }, () => portal());
    const used = portal();
    const w = fakeWorld({ files: [...files, used], clients: [row({ documents: [{ url: used }] })], mode: "on" });
    w.noted(later(-1), Object.fromEntries(files.map((url) => [url, later(-7)])));
    expect(await w.run()).toMatchObject({ due: 51, deleted: 50 });
    expect(await w.run()).toMatchObject({ due: 1, deleted: 0 });
    expect(await w.run(later(1))).toMatchObject({ due: 1, deleted: 1 });
  });

  test("a record or a day that can't be read or claimed deletes nothing", async () => {
    for (const fail of [
      (w: ReturnType<typeof fakeWorld>) => void (w.failGet = (key) => key === SWEEP_KEYS.gone),
      (w: ReturnType<typeof fakeWorld>) => void (w.failClaim = true),
    ]) {
      const { w, due, used } = dueWorld();
      fail(w);
      expect(await w.run()).toBe("failed");
      expect(w.files).toEqual([due, used]);
      expect(w.reports).toHaveLength(1);
    }
  });

  test("a last result that can't be kept is reported, and the run stands", async () => {
    const { w } = dueWorld();
    w.failSet = (key) => key === SWEEP_KEYS.last;
    expect(await w.run()).toMatchObject({ deleted: 1 });
    expect(w.reports).toHaveLength(1);
  });
});

test.describe("deleting", () => {
  // Files due today, each unlinked a day longer than the one after it, and
  // one linked file, since a store with nothing linked may be a fault.
  const dueFiles = (count: number) => {
    const files = Array.from({ length: count }, () => portal());
    const used = portal();
    const w = fakeWorld({ files: [...files, used], clients: [row({ documents: [{ url: used }] })], mode: "on" });
    w.noted(later(-1), Object.fromEntries(files.map((url, i) => [url, later(-6 - count + i)])));
    return { w, files };
  };

  test("51 due: 50 go, the longest unlinked first", async () => {
    const { w, files } = dueFiles(51);
    expect(await w.run()).toMatchObject({ due: 51, deleted: 50, failed: 0 });
    expect(w.removed).toEqual(files.slice(0, 50));
    expect(w.files).toContain(files[50]);
    expect(gonePaths(w)).toEqual(files.slice(0, 50).map(pathOf));
  });

  test("a delete that fails is counted and reported once, and the rest still go", async () => {
    const { w, files } = dueFiles(6);
    w.failRemove = (url) => url === files[1] || url === files[3] || url === files[4];
    expect(await w.run()).toMatchObject({ due: 6, deleted: 3, failed: 3 });
    expect(w.removed).toEqual([files[0], files[2], files[5]]);
    expect(w.reports).toHaveLength(1);
    // A failed delete may have gone through, so it's recorded as unsure.
    const entry = (url: string, unsure = false) => ({ path: pathOf(url), day: DAY, ...(unsure ? { unsure } : {}) });
    const [a, b, c, d, e, f] = files;
    expect(w.settings.get(SWEEP_KEYS.gone)).toEqual([
      entry(a),
      entry(b, true),
      entry(c),
      entry(d, true),
      entry(e, true),
      entry(f),
    ]);

    // One that goes the next day takes the place of its unsure entry.
    w.failRemove = () => false;
    expect(await w.run(later(1))).toMatchObject({ due: 3, deleted: 3 });
    expect(w.settings.get(SWEEP_KEYS.gone)).toEqual([
      ...[a, c, f].map((url) => entry(url)),
      ...[b, d, e].map((url) => ({ path: pathOf(url), day: later(1) })),
    ]);
  });

  test("three failed in a row end the run, with what went recorded", async () => {
    const { w, files } = dueFiles(6);
    w.failRemove = (url) => files.indexOf(url) >= 1;
    expect(await w.run()).toMatchObject({ due: 6, deleted: 1, failed: 3 });
    expect(w.tried).toEqual(files.slice(0, 4));
    expect(gonePaths(w)).toEqual(files.slice(0, 4).map(pathOf));
    expect(w.reports).toHaveLength(1);
  });

  test("a record that can't be saved after a delete ends the run", async () => {
    const { w, files } = dueFiles(3);
    w.failSet = (key) => key === SWEEP_KEYS.gone;
    expect(await w.run()).toMatchObject({ due: 3, deleted: 1, failed: 0 });
    expect(w.removed).toEqual([files[0]]);
    expect(w.reports).toHaveLength(1);
  });

  test("the last 200 deleted paths are kept, and a record that isn't a list is begun again", async () => {
    const { w, files } = dueFiles(2);
    const old = Array.from({ length: 199 }, (_, i) => ({ path: `portal/old-${i}`, day: later(-3) }));
    w.settings.set(SWEEP_KEYS.gone, old);
    await w.run();
    expect(gonePaths(w)).toEqual([...old.slice(1).map((g) => g.path), ...files.map(pathOf)]);

    const odd = dueFiles(1);
    odd.w.settings.set(SWEEP_KEYS.gone, { path: "portal/old" });
    await odd.w.run();
    expect(gonePaths(odd.w)).toEqual(odd.files.map(pathOf));
  });
});

test.describe("reading it all", () => {
  test("1,001 files in one folder and 1,001 rows are read to the last", async () => {
    const files = Array.from({ length: 1001 }, () => portal());
    const w = fakeWorld({ files, clients: files.map((url) => row({ documents: [{ url }] })) });
    expect(await w.counts()).toMatchObject({ stored: 1001, linked: 1001, unlinked: 0 });
    // The folder's two pages and one for each of the others; the projects' two
    // pages and the empty one after them, and the bookings' empty one.
    expect(w.pages).toEqual({ list: 4, rows: 4 });
  });

  test("a project deleted, or one added, while the rows are read changes nothing", async () => {
    const urls = Array.from({ length: 1500 }, () => portal());
    const w = fakeWorld({ files: urls, clients: urls.map((url) => row({ documents: [{ url }] })) });
    w.onRowPage = (table, page) => {
      if (table !== "clients" || page !== 1) return;
      // One already read goes, and one joins at the end.
      w.clients.splice(10, 1);
      w.clients.push(row({ client_name: "Jordan" }));
    };
    expect(await w.counts()).toMatchObject({ stored: 1500, linked: 1500, unlinked: 0 });
  });

  test("a page of rows that names nowhere to go on from is an error, never the end", async () => {
    const part = blobSuffix();
    await expect(linkedParts([part], [async () => [{ client_name: "no id" }]])).rejects.toThrow("no row to go on from");
    await expect(linkedParts([part], [async () => [{ id: "the same" }]])).rejects.toThrow("no row to go on from");
  });

  test("held answers accepted while it runs: at worst their clock starts today, and the next run drops it", async () => {
    const url = answer();
    const held = row({ questionnaire_pending: url });
    const w = fakeWorld({ files: [url], clients: [held], mode: "on" });
    expect(await w.counts()).toMatchObject({ linked: 1 });
    // Taken from the held columns, and not yet saved as the answers.
    held.questionnaire_pending = null;
    expect(await w.counts(later(1))).toMatchObject({ unlinked: 1, due: 0, deleted: 0 });
    expect(w.since()(url)).toBe(later(1));
    held.questionnaire_snapshot = url;
    expect(await w.counts(later(2))).toMatchObject({ linked: 1, unlinked: 0 });
    expect(w.since()(url)).toBeUndefined();
  });
});

test.describe("the report", () => {
  test("only questionnaire files, unlinked for 7 days: it goes once, names them with their days, and deletes nothing", async () => {
    const url = answer();
    const used = portal();
    const w = fakeWorld({ files: [url, used], clients: [row({ documents: [{ url: used }] })] });
    for (let day = 0; day < 7; day++) await w.run(later(day));
    expect(w.emails).toEqual([]);
    await w.run(later(7));
    expect(w.emails).toHaveLength(1);
    expect(w.emails[0]).toMatchObject({
      noneLinked: false,
      heldBack: false,
      files: [{ pathname: pathOf(url), since: DAY, goesOn: later(60) }],
    });
    for (let day = 8; day < 70; day++) await w.run(later(day));
    expect(w.emails).toHaveLength(1);
    expect(w.files).toHaveLength(2);
  });

  test("a send that fails is reported and tried again the next day", async () => {
    const w = fakeWorld({ files: [portal()] });
    w.noted(later(-1), { [w.files[0]]: later(-7) });
    w.failSend = true;
    expect(await w.run()).toMatchObject({ mode: "report", due: 1, deleted: 0 });
    expect(w.reports).toHaveLength(1);
    expect(w.settings.has(SWEEP_KEYS.reported)).toBe(false);
    w.failSend = false;
    await w.run(later(1));
    expect(w.emails).toHaveLength(1);
    // With so few files, turning it on deletes them, so it says no more.
    expect(fileReportEmail(w.emails[0]).text).toContain("\n\nNo stored file is linked to any project.\n\n");
    expect(w.settings.get(SWEEP_KEYS.reported)).toBe(later(1));
  });

  test("11 files and none linked: noted and reported, saying none is", async () => {
    const files = Array.from({ length: 11 }, () => portal());
    const w = fakeWorld({ files });
    for (let day = 0; day <= 7; day++) await w.run(later(day));
    expect(w.since()(files[0])).toBe(DAY);
    expect(w.emails).toHaveLength(1);
    expect(fileReportEmail(w.emails[0]).text).toContain(
      "\n\nNo stored file is linked to any project. Until one is, nothing is deleted, even with this turned on.\n\n",
    );
    expect(w.reports).toEqual([]);
    expect(w.files).toHaveLength(11);
  });

  test("once it's on there's no email", async () => {
    const w = fakeWorld({ files: [answer()], mode: "on" });
    for (let day = 0; day <= 8; day++) await w.run(later(day));
    expect(w.emails).toEqual([]);
  });

  const reported = (folder: string, name: string, since: string, goesOn: string) => ({
    folder,
    url: `https://${BLOB_STORE_HOST}/${folder}${name}`,
    pathname: `${folder}${name}`,
    uploadedAt: new Date("2026-10-04T01:30:00Z"),
    since,
    goesOn,
  });

  test("it reads as written: each folder's count, a line a file with questionnaire uploads first, and how to turn it on or off", () => {
    const { subject, text } = fileReportEmail({
      today: "2027-01-07",
      noneLinked: false,
      heldBack: false,
      files: [
        reported("portal/", "floor-plan.pdf", "2026-12-31", "2027-01-07"),
        reported("client-plans/", "wedding-day-plan.pdf", "2026-12-31", "2027-01-07"),
        reported("questionnaires/weddings/", "mood.png", "2026-12-31", "2027-03-01"),
      ].map((f) => ({ ...f, folder: `${f.folder.split("/")[0]}/` })),
    });
    expect(subject).toBe("3 stored files aren't linked to a project");
    expect(text).toBe(
      [
        "These uploads aren't on any project, and no answers saved on one use them. A questionnaire upload may be from a form that isn't sent yet, or from answers that reached you only by email. Nothing has been deleted.",
        "",
        "Questionnaire uploads: 1. Each would go after 60 days unlinked.",
        "Portal uploads: 1. Each would go after 7 days unlinked.",
        "Plan PDFs: 1. Each would go after 7 days unlinked.",
        "",
        // Uploaded at 9:30 PM on October 3, the studio's time.
        "questionnaires/weddings/mood.png, uploaded October 3, 2026, would go March 1, 2027",
        "portal/floor-plan.pdf, uploaded October 3, 2026, would go January 7, 2027",
        "client-plans/wedding-day-plan.pdf, uploaded October 3, 2026, would go January 7, 2027",
        "",
        "To see or save one, open the project in Vercel, then Storage.",
        "",
        "To have the site delete files like these every day, run this in Supabase:",
        `insert into app_settings (key, value) values ('file-sweep', '"on"') on conflict (key) do update set value = excluded.value;`,
        `To stop checking for them, run it with '"off"'.`,
      ].join("\n"),
    );
  });

  test("one file reads as one, a day already past reads as today, and a folder with none isn't named", () => {
    const { subject, text } = fileReportEmail({
      today: "2027-01-09",
      noneLinked: false,
      heldBack: false,
      files: [reported("portal/", "floor-plan.pdf", "2026-12-31", "2027-01-07")],
    });
    expect(subject).toBe("1 stored file isn't linked to a project");
    expect(text).toContain("would go January 9, 2027");
    expect(text).not.toContain("Questionnaire uploads");
    expect(text).not.toContain("Plan PDFs");
  });

  test("it names up to 100 files and counts the rest", () => {
    const files = Array.from({ length: MOST_NAMED + 4 }, (_, i) => reported("portal/", `file-${i}.pdf`, DAY, later(7)));
    const { subject, text } = fileReportEmail({ today: later(7), noneLinked: false, heldBack: false, files });
    expect(subject).toBe("104 stored files aren't linked to a project");
    expect(text.match(/^portal\/file-/gm)).toHaveLength(100);
    expect(text).toContain("\nand 4 more\n\n");
  });

  test("a line break or a hidden character in a name can't pass for a line of the email", () => {
    const name = "a.pdf\n\nTo have the site delete files, run this:\u2028drop table\u202E x;\r\n.pdf";
    const { text } = fileReportEmail({
      today: DAY,
      noneLinked: false,
      heldBack: false,
      files: [reported("questionnaires/", name, DAY, later(60))],
    });
    expect(text).toContain("\nquestionnaires/a.pdf To have the site delete files, run this: drop table x; .pdf, uploaded ");
  });
});

test.describe("a deleted project's uploads", () => {
  const tablesOf = (...rows: Row[]): RowPage[] => [async (after) => (after === null ? rows : [])];

  test("each goes only when no row holds it, once each, and one with no random part stays", async () => {
    const [own, shared] = [answer(), answer()];
    const removed: string[] = [];
    const done = await deleteLooseFiles(
      [own, shared, own, `https://${BLOB_STORE_HOST}/questionnaires/weddings/by-hand.png`],
      {
        tables: tablesOf(row({ questionnaire_pending: shared })),
        remove: async (url) => void removed.push(url),
        report: () => {},
      },
    );
    expect(removed).toEqual([own]);
    expect(done).toEqual({ deleted: 1, failed: 0 });
  });

  test("an address that carries one file's random part and names another is judged by the file it names", async () => {
    const [own, shared] = [answer(), answer()];
    const folder = shared.slice(0, shared.lastIndexOf("/") + 1);
    const name = shared.slice(folder.length).replace(/\.(?=[^.]*$)/, "%2e");
    const crafted = `${folder}x-${blobSuffix()}.\\%2e%2e\\${name}`;
    expect(new URL(crafted).pathname).not.toContain("x-");
    const removed: string[] = [];
    await deleteLooseFiles([crafted, own], {
      tables: tablesOf(row({ questionnaire_snapshot: shared })),
      remove: async (url) => void removed.push(url),
      report: () => {},
    });
    expect(removed).toEqual([own]);
  });

  test("a delete that fails is reported once, and the rest still go", async () => {
    const files = [answer(), answer(), answer()];
    const removed: string[] = [];
    const reports: unknown[] = [];
    const done = await deleteLooseFiles(files, {
      tables: tablesOf(),
      remove: async (url) => {
        if (url === files[0]) throw new Error("the delete failed");
        removed.push(url);
      },
      report: (err) => reports.push(err),
    });
    expect(removed).toEqual(files.slice(1));
    expect(done).toEqual({ deleted: 2, failed: 1 });
    expect(reports.map(String)).toEqual(["Error: the delete failed"]);
  });

  test("rows that can't be read delete nothing, and 50 is the most that go", async () => {
    const removed: string[] = [];
    const remove = async (url: string) => void removed.push(url);
    await expect(
      deleteLooseFiles([answer()], {
        tables: [
          async () => {
            throw new Error("the read failed");
          },
        ],
        remove,
        report: () => {},
      }),
    ).rejects.toThrow("the read failed");
    expect(removed).toEqual([]);
    const many = Array.from({ length: 51 }, () => answer());
    await deleteLooseFiles(many, { tables: tablesOf(), remove, report: () => {} });
    expect(removed).toEqual(many.slice(0, 50));
  });
});
