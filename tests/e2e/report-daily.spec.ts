import { test, expect } from "@playwright/test";
import * as Sentry from "@sentry/nextjs";
import { reportDaily } from "../../src/lib/report-daily";

// A failure that comes back with every page is reported once a day by each
// server (src/lib/report-daily.ts). Run without a browser or server: Sentry's
// client is a stand-in, and the clock is moved by hand.

const DAY = 24 * 60 * 60 * 1000;
const tags = { route: "example", stage: "read" };

type Seen = { message: string; cause: unknown; context: unknown };

// Runs `work` with every report kept in the list it's given, then puts the
// clock back.
function watched(work: (seen: Seen[], at: (ms: number) => void) => void) {
  const seen: Seen[] = [];
  Sentry.getCurrentScope().setClient({
    captureException: (err: Error, hint: { captureContext?: unknown }) => {
      seen.push({ message: err.message, cause: err.cause, context: hint.captureContext });
      return "id";
    },
  } as unknown as Sentry.NodeClient);
  const clock = Date.now;
  const start = clock();
  try {
    work(seen, (ms) => {
      Date.now = () => start + ms;
    });
  } finally {
    Date.now = clock;
    Sentry.getCurrentScope().setClient(undefined);
  }
}

test("one message is one report a day, as a warning with its tags, and a different one is its own", () => {
  watched((seen, at) => {
    const cause = new Error("underneath");
    at(0);
    reportDaily("The first read failed", { tags, extra: { status: 403 }, cause });
    expect(seen).toEqual([
      { message: "The first read failed", cause, context: { tags, extra: { status: 403 }, level: "warning" } },
    ]);
    // Whatever else differs, it's the message that's counted.
    reportDaily("The first read failed", { tags, extra: { status: 500 } });
    at(DAY - 1);
    reportDaily("The first read failed", { tags });
    expect(seen).toHaveLength(1);
    reportDaily("The second read failed", { tags });
    expect(seen.map((s) => s.message)).toEqual(["The first read failed", "The second read failed"]);
    at(DAY);
    reportDaily("The first read failed", { tags });
    reportDaily("The first read failed", { tags });
    expect(seen).toHaveLength(3);
  });
});

test("it never throws, even when Sentry does", () => {
  watched(() => {
    Sentry.getCurrentScope().setClient({
      captureException: () => {
        throw new Error("Sentry broke");
      },
    } as unknown as Sentry.NodeClient);
    expect(() => reportDaily("The third read failed", { tags })).not.toThrow();
  });
});
