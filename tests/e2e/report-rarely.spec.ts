import { test, expect } from "@playwright/test";
import type { Failure, FailuresInput, Reported } from "./support/report-from-servers";
import { runScript } from "./support/run-script";

// A failure that comes back with every page is reported once a day, or an hour,
// however many servers make the pages (src/lib/report-rarely.ts). Run without a
// browser or server, in a process of its own (support/report-from-servers.ts).

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const report = (input: FailuresInput) => runScript<Reported>("report-from-servers", input);
const counts = (reported: Reported) => reported.map((step) => step.length);

test("one message is one report a day from a server, as a warning with its tags, and a different one is its own", async () => {
  const first = { server: 1, every: "day", message: "The first read failed" } as const;
  const failures: Failure[] = [
    { ...first, at: 0, extra: { status: 403 }, cause: "underneath" },
    // Whatever else differs, it's the message that's counted.
    { ...first, at: 0, extra: { status: 500 } },
    { ...first, at: DAY - 1 },
    { ...first, at: DAY - 1, message: "The second read failed" },
    { ...first, at: DAY },
    { ...first, at: DAY },
  ];
  // The same with Next's cache, without it, and when it fails.
  for (const cache of ["shared", "none", "broken"] as const) {
    const reported = await report({ cache, failures });
    expect(counts(reported), cache).toEqual([1, 0, 0, 1, 1, 0]);
    expect(reported[0], cache).toEqual([
      {
        message: "The first read failed",
        cause: "underneath",
        context: {
          tags: { route: "example", stage: "read" },
          extra: { status: 403 },
          level: "warning",
          fingerprint: ["The first read failed"],
        },
      },
    ]);
    expect(reported[3][0].message, cache).toBe("The second read failed");
  }
});

test("however many servers fail, it's one report between them until its time is up", async () => {
  // Each page is made by a server of its own, as on Vercel.
  const failures = [0, 1000, HOUR - 1, HOUR, HOUR + 1000, 2 * HOUR].map(
    (at, server): Failure => ({ server, at, every: "hour", message: "Every server failed" }),
  );
  expect(counts(await report({ cache: "shared", failures }))).toEqual([1, 0, 0, 1, 0, 1]);
  // With nothing shared, each can only go by its own memory.
  expect(counts(await report({ cache: "broken", failures }))).toEqual([1, 1, 1, 1, 1, 1]);
});

test("it never throws, even when Sentry does", async () => {
  const failures: Failure[] = [{ server: 1, at: 0, every: "day", message: "The third read failed" }];
  for (const cache of ["shared", "none"] as const) {
    expect(await report({ cache, sentryBroken: true, failures }), cache).toEqual([[]]);
  }
});
