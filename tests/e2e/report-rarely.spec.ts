// First, as Next's server has it: its cache needs what this sets up.
import "next/dist/server/node-environment-baseline";
import { createRequire } from "node:module";
import { test, expect } from "@playwright/test";
import * as Sentry from "@sentry/nextjs";

// A failure that comes back with every page is reported once a day, or an hour,
// however many servers make the pages (src/lib/report-rarely.ts). Run without a
// browser or server: Sentry's client and Next's cache are stand-ins, and the
// clock is moved by hand.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const tags = { route: "example", stage: "read" };

type Module = typeof import("../../src/lib/report-rarely");
type Seen = { message: string; cause: unknown; context: unknown };

// The module as a server just started has it, remembering nothing.
function newServer(): Module {
  const load = createRequire(__filename);
  const path = load.resolve("../../src/lib/report-rarely");
  delete load.cache[path];
  return load(path) as Module;
}

// Next's cache, as every server of a deploy sees it: "shared" keeps what it's
// given for as long as it's told, "broken" fails, and "none" isn't there.
type Cache = "shared" | "broken" | "none";
const holder = globalThis as { __incrementalCache?: unknown };
function cacheOf(kind: Cache) {
  if (kind === "none") return undefined;
  const kept = new Map<string, { value: { revalidate: number }; at: number }>();
  const broken = async () => {
    throw new Error("The cache broke");
  };
  return {
    generateSimpleCacheKey: async (key: string) => key,
    get:
      kind === "broken"
        ? broken
        : async (key: string) => {
            const entry = kept.get(key);
            return entry && { value: entry.value, isStale: Date.now() - entry.at >= entry.value.revalidate * 1000 };
          },
    set: async (key: string, value: { revalidate: number }) => void kept.set(key, { value, at: Date.now() }),
  };
}

// Runs `work` with every report kept in the list it's given, then puts
// everything back.
async function watched(kind: Cache, work: (seen: Seen[], at: (ms: number) => void) => Promise<void>) {
  const seen: Seen[] = [];
  Sentry.getCurrentScope().setClient({
    captureException: (err: Error, hint: { captureContext?: unknown }) => {
      seen.push({ message: err.message, cause: err.cause, context: hint.captureContext });
      return "id";
    },
  } as unknown as Sentry.NodeClient);
  const clock = Date.now;
  const start = clock();
  holder.__incrementalCache = cacheOf(kind);
  try {
    await work(seen, (ms) => {
      Date.now = () => start + ms;
    });
  } finally {
    Date.now = clock;
    delete holder.__incrementalCache;
    Sentry.getCurrentScope().setClient(undefined);
  }
}

for (const kind of ["shared", "broken", "none"] as const) {
  test(`one message is one report a day from a server, as a warning with its tags, and a different one is its own (cache: ${kind})`, async () => {
    await watched(kind, async (seen, at) => {
      const { reportDaily } = newServer();
      const cause = new Error("underneath");
      at(0);
      await reportDaily("The first read failed", { tags, extra: { status: 403 }, cause });
      expect(seen).toEqual([
        {
          message: "The first read failed",
          cause,
          context: { tags, extra: { status: 403 }, level: "warning", fingerprint: ["The first read failed"] },
        },
      ]);
      // Whatever else differs, it's the message that's counted.
      await reportDaily("The first read failed", { tags, extra: { status: 500 } });
      at(DAY - 1);
      await reportDaily("The first read failed", { tags });
      expect(seen).toHaveLength(1);
      await reportDaily("The second read failed", { tags });
      expect(seen.map((s) => s.message)).toEqual(["The first read failed", "The second read failed"]);
      at(DAY);
      await reportDaily("The first read failed", { tags });
      await reportDaily("The first read failed", { tags });
      expect(seen).toHaveLength(3);
    });
  });
}

test("however many servers fail, it's one report between them until its time is up", async () => {
  await watched("shared", async (seen, at) => {
    const counts: number[] = [];
    // Each page is made by a server of its own, as on Vercel.
    for (const ms of [0, 1000, HOUR - 1, HOUR, HOUR + 1000, 2 * HOUR]) {
      at(ms);
      await newServer().reportHourly("Every server failed", { tags });
      counts.push(seen.length);
    }
    expect(counts).toEqual([1, 1, 1, 2, 2, 3]);
  });
});

test("it never throws, even when Sentry does", async () => {
  for (const kind of ["shared", "none"] as const) {
    await watched(kind, async () => {
      Sentry.getCurrentScope().setClient({
        captureException: () => {
          throw new Error("Sentry broke");
        },
      } as unknown as Sentry.NodeClient);
      await newServer().reportDaily("The third read failed", { tags });
    });
  }
});
