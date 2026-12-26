// Saves photo descriptions through the site's own route
// (src/app/api/admin/save-alt/route.ts), signed in as the owner, over an
// in-memory table, and prints what each save did, in order: what it stored,
// what it marked for a refresh, what it answered and the pages it opened
// afterwards. Then reads the descriptions back the way a gallery's page does.
// Next's cache, its `after` and the site's own pages are stand-ins, since the
// route runs outside a server, and the second it leaves a mark to settle is cut
// short. Run with node --import tsx.

import "./offline";
import "next/dist/server/node-environment-baseline";
import { createRequire } from "node:module";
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
export type SaveAltResult = {
  saves: SaveResult[];
  // What a page reads afterwards, and what the request for it told Next.
  texts: Record<string, string>;
  asked: { cache?: string; next?: unknown };
};

const ORIGIN = "https://site.example";
const OWNER = "admin@example.com";

async function main() {
  const saves: Save[] = JSON.parse(process.argv[2]);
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
    timer(work, ms === 1_000 ? 0 : ms, ...rest)) as typeof setTimeout;

  const table: Row[] = [];
  let asked: SaveAltResult["asked"] = {};
  globalThis.fetch = async (input, init) => {
    const { origin, pathname } = new URL(String(input));
    if (origin === ORIGIN) {
      did.push(`open ${pathname}`);
      return new Response("a page", { status: save.broken === "page" ? 500 : 200, headers: { "x-nextjs-cache": "STALE" } });
    }
    if (origin !== process.env.SUPABASE_URL) throw new Error(`Nothing here answers ${String(input)}`);
    if (init?.method === "GET") {
      asked = { cache: init.cache, next: (init as { next?: unknown }).next };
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
  process.stdout.write(`\n${JSON.stringify({ saves: results, texts, asked } satisfies SaveAltResult)}`, () => process.exit(0));
}

void main();
