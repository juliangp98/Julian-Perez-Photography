import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { test, expect } from "@playwright/test";
import { productionBuild } from "../support/fixtures";
import { appRoutes } from "../support/pictures";

// What each page's scripts may weigh. `next build` leaves a list of the scripts
// every page asks for as it loads, the hub's and the portal's too, so no page is
// opened and nobody signs in. What's fetched later isn't in it (a viewer, the
// calendar, the editor), nor what other sites send (Google's script, Vercel's),
// nor styles, fonts and pictures: it's what a page costs before anyone touches
// it. A kilobyte here is 1,024 bytes, as gzip leaves them.
//
// A page over its limit is either an accident, fixed by loading the heavy piece
// on demand, or meant. Then its line is raised here, in the same pull request as
// the weight, with the reason in the commit. A page that gets clearly lighter
// has its line lowered. About 10% of room lets small changes by, so one piece
// under about 25 KB can slip onto a light page: what may reach the browser at
// all is style-system.spec.ts's to say, by following imports.

// KB of compressed scripts each page may bring, about 10% over what it weighed
// when its line was written.
const LIMITS: Record<string, number> = {
  "/": 271,
  "/_not-found": 263,
  "/about": 270,
  "/admin": 265,
  "/admin/[...missing]": 266,
  "/admin/content": 317,
  "/admin/links": 264,
  "/admin/projects": 282,
  "/admin/projects/[id]": 382,
  "/admin/projects/[id]/client": 308,
  "/book": 264,
  "/client": 265,
  "/faq": 266,
  "/inquire": 277,
  "/journal": 270,
  "/journal/[slug]": 270,
  "/portal": 266,
  "/portal/[...missing]": 266,
  "/portal/bookings/[id]": 308,
  "/portal/dashboard": 273,
  "/portal/projects/[id]": 308,
  "/portfolio": 270,
  "/portfolio/[category]": 275,
  "/questionnaire": 270,
  "/questionnaire/[service]": 286,
  "/services": 270,
  "/services/[category]": 274,
};
const ROOM = 1.1;
// Sanity's own editor.
const NOT_WEIGHED = "/studio/[[...tool]]";
// A page with nothing of its own, so what it brings is what every page does.
const BARE_PAGE = "/_not-found";
const THIS_FILE = "tests/e2e/public/page-weight.spec.ts";

const ROOT = join(__dirname, "../../..");
const LIST = ".next/diagnostics/route-bundle-stats.json";
const IN_DEV = "the list is a production build's (CI=1), and one on this disk may be an old build's";

// The scripts each page asks for, by its route. Whatever stops it being read
// fails the test, since a list nobody could read would pass every page.
function readList(): Map<string, string[]> {
  if (!existsSync(join(ROOT, LIST))) {
    throw new Error(
      `This build left no list of each page's scripts (${LIST}), so nothing was weighed. Next doesn't document that file, so an update may have moved it. Find the new place, or use \`next build --analyze\` and \`npx next analyze export\`. Don't skip this test.`,
    );
  }
  const pages = pagesIn(readFileSync(join(ROOT, LIST), "utf8"));
  if (!pages) {
    throw new Error(
      `This build's list of each page's scripts (${LIST}) isn't in the shape this test reads, a \`route\` and its \`firstLoadChunkPaths\` for each page, so nothing was weighed. Next doesn't document that file, so an update may have changed it. Read the new shape here, or use \`next build --analyze\` and \`npx next analyze export\`. Don't skip this test.`,
    );
  }
  return pages;
}

function pagesIn(text: string): Map<string, string[]> | null {
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  const pages = new Map<string, string[]>();
  for (const entry of list as ({ route?: unknown; firstLoadChunkPaths?: unknown } | null)[]) {
    const paths = entry?.firstLoadChunkPaths;
    if (typeof entry?.route !== "string" || !Array.isArray(paths) || paths.some((path) => typeof path !== "string")) return null;
    pages.set(entry.route, paths);
  }
  return pages;
}

// A page's scripts, each with its compressed size in bytes, the largest first.
type Script = { path: string; size: number };
const sizes = new Map<string, number>();
function scriptsOf(list: Map<string, string[]>, route: string): Script[] {
  const paths = list.get(route) ?? [];
  // Every page loads React at the least.
  if (!paths.length) throw new Error(`${LIST} names no scripts for ${route}, so it wasn't weighed. Look at what the list holds now.`);
  return [...new Set(paths)]
    .map((path) => {
      let size = sizes.get(path);
      if (size === undefined) {
        const file = join(ROOT, path);
        // Files are named after what's in them, so this tells an old list where
        // its date wouldn't: Next leaves the file alone when nothing in it changed.
        if (!existsSync(file)) {
          throw new Error(`${LIST} names ${path} for ${route}, which isn't there, so it's an earlier build's list. Delete .next and build again.`);
        }
        size = gzipSync(readFileSync(file)).length;
        sizes.set(path, size);
      }
      return { path, size };
    })
    .sort((a, b) => b.size - a.size);
}

const weightOf = (scripts: Script[]) => scripts.reduce((sum, { size }) => sum + size, 0);
const kb = (bytes: number) => (bytes / 1024).toFixed(1);

test.skip(({ isMobile }) => isMobile, "a phone is sent the same scripts");

test("every page has a limit", () => {
  const pages = [...appRoutes().filter((route) => route !== NOT_WEIGHED), "/_not-found"];
  const without = pages.filter((route) => !(route in LIMITS));
  const gone = Object.keys(LIMITS).filter((route) => !pages.includes(route));
  const lines = without.map((route) => {
    // In dev the list on this disk may be an old build's.
    if (!productionBuild) return `${route} has no limit. A production build (CI=1) says what to write.`;
    const weight = weightOf(scriptsOf(readList(), route));
    return `${route} has no limit. It brings ${kb(weight)} KB of compressed scripts, so write "${route}": ${Math.ceil((weight / 1024) * ROOM)}.`;
  });
  lines.push(...gone.map((route) => `${route} has a limit and is no longer a page. Take its line out.`));
  if (lines.length) throw new Error([...lines, `The lines are LIMITS, in ${THIS_FILE}.`].join("\n"));
});

test("no page's scripts weigh more than its limit", () => {
  test.skip(!productionBuild, IN_DEV);
  const list = readList();
  expect([...list.keys()].sort(), `the pages in ${LIST} are the ones with a limit, and Studio`).toEqual(
    [...Object.keys(LIMITS), NOT_WEIGHED].sort(),
  );

  // Through the limits and not the list, where a page without one would be
  // compared with nothing and pass.
  const pages = Object.entries(LIMITS).map(([route, limit]) => {
    const scripts = scriptsOf(list, route);
    return { route, limit, scripts, weight: weightOf(scripts) };
  });
  const over = pages.filter(({ weight, limit }) => weight / 1024 > limit);
  if (!over.length) return;

  const pagesWith = (path: string) => pages.filter(({ scripts }) => scripts.some((script) => script.path === path));
  const largest = (scripts: Script[], also: (path: string) => string = () => "") =>
    scripts.slice(0, 5).map(({ path, size }) => `    ${kb(size)} KB  ${path}${also(path)}`);
  const shared = pages[0].scripts.filter(({ path }) => pagesWith(path).length === pages.length);
  const sharedWeight = weightOf(shared);

  const lines: string[] = [];
  const bare = over.find(({ route }) => route === BARE_PAGE);
  if (bare) {
    // Said once, or the same files would be named under every page.
    lines.push(
      `The part on every page is what grew. It's ${kb(sharedWeight)} KB of compressed scripts, and ${BARE_PAGE}, which has nothing else, has a limit of ${bare.limit}.`,
      "Look at the layout, the menu or a package update. Its largest files:",
      ...largest(shared),
    );
    const others = over.filter((page) => page !== bare);
    if (others.length) lines.push("Over their limits with it:");
    for (const { route, limit, weight } of others) {
      lines.push(`  ${route} brings ${kb(weight)} KB, ${kb(weight - sharedWeight)} of it its own. Its limit is ${limit}.`);
    }
  } else {
    for (const { route, limit, scripts, weight } of over) {
      const own = scripts.filter((script) => !shared.some(({ path }) => path === script.path));
      lines.push(
        `${route} brings ${kb(weight)} KB of compressed scripts. Its limit is ${limit}.`,
        `  ${kb(sharedWeight)} KB is on every page. ${kb(weight - sharedWeight)} KB is its own:`,
        ...largest(own, (path) => {
          const others = pagesWith(path).flatMap((page) => (page.route === route ? [] : [page.route]));
          const named = others.length > 4 ? [...others.slice(0, 3), `${others.length - 3} more`] : others;
          return named.length ? `  (also on ${named.join(", ")})` : "";
        }),
      );
    }
  }
  throw new Error(
    [
      ...lines,
      "",
      "If something heavy came along by accident, load it on demand (docs/contributing.md).",
      `\`npx next analyze\` shows what's inside each file. If it's meant, raise the limit in`,
      `${THIS_FILE} in the same pull request and say why.`,
    ].join("\n"),
  );
});

// If an update changes what the list means, a page can't look lighter by it.
test("the list is what a page really asks for", async ({ request }) => {
  test.skip(!productionBuild, IN_DEV);
  const list = readList();
  for (const [path, route] of [
    ["/", "/"],
    ["/services/weddings", "/services/[category]"],
  ]) {
    const res = await request.get(path);
    expect(res.status(), path).toBe(200);
    const asked = [...(await res.text()).matchAll(/<script\b[^>]*>/gi)].flatMap(([tag]) => {
      const [, file] = /\ssrc="\/_next\/(static\/chunks\/[^"?]+)/i.exec(tag) ?? [];
      // The one only very old browsers run isn't in the list. Its attribute is
      // written `noModule`.
      return file && !/\snomodule\b/i.test(tag) ? [`.next/${file}`] : [];
    });
    expect([...new Set(asked)].sort(), path).toEqual([...(list.get(route) ?? [])].sort());
  }
});
