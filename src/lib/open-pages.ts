// Opens the site's own pages after a publish, in Studio or of a photo's
// description in the hub, so the new copies are made and stored right away, not
// when the next visitor comes. Asking for a page marked for a refresh is what
// refreshes it: the old copy answers, and the new one is made behind it.
//
// One that came straight from its copy, unmarked, was asked for before the
// mark reached it, and one that failed may have been unlucky, so each of those
// is opened once more at the end. A page that still can't be opened is
// refreshed at its next visit as it would have been, so that's only reported.

import { reportHourly } from "./report-rarely";

// How many are opened at once: each is a page rendered by this same site.
const AT_ONCE = 4;
const PAGE_WAIT_MS = 30_000;
// How long a publish has to reach every copy of the site before the first.
const SETTLE_MS = 1_000;

type Opened = { path: string; failed?: unknown };

// Opens each, and answers with the ones to open again.
async function openEach(origin: string, paths: string[]): Promise<Opened[]> {
  const left = [...paths];
  const again: Opened[] = [];
  const openNext = async () => {
    for (let path = left.shift(); path; path = left.shift()) {
      try {
        const res = await fetch(new URL(path, origin), {
          cache: "no-store",
          redirect: "manual",
          signal: AbortSignal.timeout(PAGE_WAIT_MS),
        });
        await res.arrayBuffer();
        if (res.status >= 500) throw new Error(`Answered ${res.status}`);
        // Vercel's word for it, or a server of Next's own.
        const copy = res.headers.get("x-vercel-cache") ?? res.headers.get("x-nextjs-cache");
        if (copy === "HIT" || copy === "PRERENDER") again.push({ path });
      } catch (failed) {
        again.push({ path, failed });
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, openNext));
  return again;
}

// `route` is the one they're opened for, which a failure is reported under.
export async function openPages(origin: string, paths: readonly string[], route: string): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  const again = await openEach(origin, [...new Set(paths)]);
  if (!again.length) return;
  for (const { path, failed } of await openEach(origin, again.map((page) => page.path))) {
    if (!failed) continue;
    await reportHourly("A page couldn't be opened after a publish", {
      tags: { route, stage: "open" },
      extra: { path },
      cause: failed,
    });
  }
}
