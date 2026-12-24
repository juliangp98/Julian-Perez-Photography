// Sends failures through the site's own once-a-day and once-an-hour reports
// (src/lib/report-rarely.ts) from as many servers as it's told, at the times
// it's told, and prints what Sentry was handed at each step. Next's cache is a
// stand-in that every server shares, and the clock is moved by hand. In a
// process of its own, since Next's cache works only where its server's
// environment was set up before anything else of Next's was loaded. Run with
// node --import tsx.

import "./offline";
import "next/dist/server/node-environment-baseline";
import { createRequire } from "node:module";
import * as Sentry from "@sentry/nextjs";

export type Failure = {
  // Which server it's on: each remembers only what it did itself.
  server: number;
  // When, in milliseconds from the start.
  at: number;
  every: "day" | "hour";
  message: string;
  extra?: Record<string, unknown>;
  cause?: string;
};
export type FailuresInput = {
  // "shared" keeps what it's given for as long as it's told, "broken" fails,
  // and "none" isn't there.
  cache: "shared" | "broken" | "none";
  // Sentry throws when it's handed a report.
  sentryBroken?: boolean;
  failures: Failure[];
};
// The reports each failure led to.
export type Reported = { message: string; cause: string | null; context: unknown }[][];

type Module = typeof import("../../../src/lib/report-rarely");
type Kept = { revalidate: number };

function cacheOf(kind: FailuresInput["cache"]) {
  if (kind === "none") return undefined;
  const kept = new Map<string, { value: Kept; at: number }>();
  const get = async (key: string) => {
    if (kind === "broken") throw new Error("The cache broke");
    const entry = kept.get(key);
    return entry && { value: entry.value, isStale: Date.now() - entry.at >= entry.value.revalidate * 1000 };
  };
  return {
    generateSimpleCacheKey: async (key: string) => key,
    get,
    set: async (key: string, value: Kept) => void kept.set(key, { value, at: Date.now() }),
  };
}

async function main() {
  const { cache, sentryBroken, failures }: FailuresInput = JSON.parse(process.argv[2]);
  (globalThis as { __incrementalCache?: unknown }).__incrementalCache = cacheOf(cache);
  const reported: Reported = [];
  Sentry.getCurrentScope().setClient({
    captureException: (err: Error, hint: { captureContext?: unknown }) => {
      if (sentryBroken) throw new Error("Sentry broke");
      reported.at(-1)!.push({ message: err.message, cause: (err.cause as Error)?.message ?? null, context: hint.captureContext });
      return "id";
    },
  } as unknown as Sentry.NodeClient);

  // The module as each server has it, loaded anew for one not seen before.
  const load = createRequire(__filename);
  const path = load.resolve("../../../src/lib/report-rarely");
  const servers = new Map<number, Module>();
  const serverOf = (n: number) => {
    if (!servers.has(n)) {
      delete load.cache[path];
      servers.set(n, load(path) as Module);
    }
    return servers.get(n)!;
  };

  const start = Date.now();
  for (const { server, at, every, message, extra, cause } of failures) {
    Date.now = () => start + at;
    reported.push([]);
    const { reportDaily, reportHourly } = serverOf(server);
    await (every === "day" ? reportDaily : reportHourly)(message, {
      tags: { route: "example", stage: "read" },
      ...(extra ? { extra } : {}),
      ...(cause ? { cause: new Error(cause) } : {}),
    });
  }
  process.stdout.write(`\n${JSON.stringify(reported)}`, () => process.exit(0));
}

void main();
