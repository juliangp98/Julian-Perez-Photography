// Saves photo descriptions through the site's own route
// (src/app/api/admin/save-alt/route.ts), signed in as the owner, over an
// in-memory table, and prints what each save did, in order: what it stored,
// what it marked for a refresh, what it answered and the pages it opened
// afterwards. Then reads the descriptions back, and makes the pages it's told
// to, one after another, the way Next makes a gallery's: with Next's own cache
// for what one page leaves for the next, and the store up, down or silent.
// Next's mark, its `after` and the site's own pages are stand-ins, since the
// route runs outside a server, and the second it leaves a mark to settle and
// the ten the store has to answer are cut short. Run with node --import tsx.

import "./offline";
import "next/dist/server/node-environment-baseline";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AUTH_SECRET } from "./auth-secret";
import { keptReports, type Report } from "./studio-stand-in";
import { reply, type Row } from "./store-rows";

export type Save = {
  body: Row;
  // What goes wrong: the store refuses the text, the mark can't be made, or the
  // page fails each time it's opened.
  broken?: "store" | "mark" | "page";
};
export type SaveResult = {
  status: number;
  answer: Row;
  // Everything the route did, in order.
  did: string[];
  reports: Report[];
};
// A page to make: one to be stored, by a deploy or after it, or one drawn for a
// visit. The store answers, fails, or never says a word. A description saved
// first is in the store, with the pages marked for it.
export type PageStep = { asker: "stored" | "deploy" | "visit"; store: "up" | "down" | "silent"; saved?: Row };
export type PageMade = {
  texts: Record<string, string>;
  // How long it may be kept, in seconds, where the rest of it gives an hour.
  life: number;
};
export type SaveAltInput = { saves?: Save[]; pages?: PageStep[] };
export type SaveAltResult = {
  saves: SaveResult[];
  // What a page reads afterwards, and what the request for it told Next.
  texts: Record<string, string>;
  asked: { cache?: string; next?: unknown };
  // The pages, and all that was reported while they were made.
  pages: { made: PageMade[]; reports: Report[] };
};

const ORIGIN = "https://site.example";
const OWNER = "admin@example.com";

async function main() {
  const { saves = [], pages = [] }: SaveAltInput = JSON.parse(process.argv[2]);
  Object.assign(process.env, {
    SUPABASE_URL: "http://store.test",
    SUPABASE_SERVICE_ROLE_KEY: "none",
    AUTH_SECRET,
    ADMIN_EMAIL: OWNER,
  });
  const { reports, flush } = keptReports();
  let save = saves[0];
  let did: string[] = [];
  const later: (() => unknown)[] = [];

  const { ADMIN_SESSION_COOKIE, signAdminSessionToken } = await import("../../../src/lib/auth");
  const token = await signAdminSessionToken(OWNER);
  const nextOwn = createRequire(__filename);
  Object.assign(nextOwn("next/headers"), {
    cookies: async () => ({ get: (name: string) => (name === ADMIN_SESSION_COOKIE ? { value: token } : undefined) }),
  });
  Object.assign(nextOwn("next/cache"), {
    revalidateTag: (tag: string, profile: unknown) => {
      if (save.broken === "mark") throw new Error("The cache is out of reach");
      did.push(`mark ${tag} ${JSON.stringify(profile)}`);
    },
    revalidatePath: () => {
      throw new Error("Nothing removes a page's old copy.");
    },
  });
  Object.assign(nextOwn("next/server"), { after: (work: () => unknown) => void later.push(work) });
  const timer = globalThis.setTimeout;
  globalThis.setTimeout = ((work: () => void, ms?: number, ...rest: unknown[]) =>
    timer(work, ms === 1_000 || ms === 10_000 ? 0 : ms, ...rest)) as typeof setTimeout;

  const table: Row[] = [];
  let asked: SaveAltResult["asked"] = {};
  let store: PageStep["store"] = "up";
  globalThis.fetch = async (input, init) => {
    const { origin, pathname } = new URL(String(input));
    if (origin === ORIGIN) {
      did.push(`open ${pathname}`);
      return new Response("a page", { status: save.broken === "page" ? 500 : 200, headers: { "x-nextjs-cache": "STALE" } });
    }
    if (origin !== process.env.SUPABASE_URL) throw new Error(`Nothing here answers ${String(input)}`);
    if (init?.method === "GET") {
      asked = { cache: init.cache, next: (init as { next?: unknown }).next };
      if (store === "silent") return new Promise<Response>(() => {});
      if (store === "down") return reply({ message: "The store is down" }, 500);
      return reply(table);
    }
    if (save.broken === "store") return reply({ message: "The store is down" }, 500);
    const { src, alt } = JSON.parse(String(init?.body)) as Row;
    did.push(`store ${src}: ${alt}`);
    table.push({ src, alt });
    return new Response(null, { status: 201 });
  };

  const { POST } = await import("../../../src/app/api/admin/save-alt/route");
  const results: SaveResult[] = [];
  for (save of saves) {
    did = [];
    reports.length = 0;
    later.length = 0;
    const res = await POST(new Request(`${ORIGIN}/api/admin/save-alt`, { method: "POST", body: JSON.stringify(save.body) }));
    did.push(`answer ${res.status}`);
    for (const work of later) await work();
    await flush();
    results.push({ status: res.status, answer: await res.json(), did, reports: [...reports] });
  }
  const { getPortfolioAltOverrides } = await import("../../../src/lib/portfolio-alt");
  const texts = await getPortfolioAltOverrides();

  const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external");
  const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external");
  const { IncrementalCache } = await import("next/dist/server/lib/incremental-cache");
  const { nodeFs } = await import("next/dist/server/lib/node-fs-methods");
  const cache = new IncrementalCache({
    fs: nodeFs,
    dev: false,
    flushToDisk: false,
    minimalMode: false,
    serverDistDir: join(tmpdir(), "no-such-site", "server"),
    requestHeaders: {},
    maxMemoryCacheSize: 1_000_000,
    previewProps: { previewModeId: "none" },
    prerenderManifest: { version: 4, routes: {}, dynamicRoutes: {}, notFoundRoutes: [] },
  } as unknown as ConstructorParameters<typeof IncrementalCache>[0]);
  reports.length = 0;
  const made: PageMade[] = [];
  for (const { asker, saved, ...step } of pages) {
    store = step.store;
    // Next tells a mark from an answer kept in the same millisecond by neither.
    await new Promise((resolve) => timer(resolve, 5));
    if (saved) {
      table.push(saved);
      await cache.revalidateTag("photoText", { expire: 31_536_000 });
      await new Promise((resolve) => timer(resolve, 5));
    }
    if (asker === "deploy") process.env.NEXT_PHASE = "phase-production-build";
    else delete process.env.NEXT_PHASE;
    const work = { route: "/portfolio/[category]", incrementalCache: cache } as { pendingRevalidates?: Record<string, Promise<unknown>> };
    const unit = { type: asker === "visit" ? "request" : "prerender-legacy", url: new URL(ORIGIN), revalidate: 3600, tags: null };
    const got = await workAsyncStorage.run(work as never, () => workUnitAsyncStorage.run(unit as never, getPortfolioAltOverrides));
    // Next holds a page until what it left to be kept is.
    await Promise.all(Object.values(work.pendingRevalidates ?? {}));
    made.push({ texts: got, life: unit.revalidate });
  }
  await flush();
  const result = { saves: results, texts, asked, pages: { made, reports: [...reports] } } satisfies SaveAltResult;
  process.stdout.write(`\n${JSON.stringify(result)}`, () => process.exit(0));
}

void main();
