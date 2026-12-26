// Follows a site's own links from its sitemap on, and says which of its links,
// pictures and page anchors don't work. It only reads, so it can be pointed at
// the live site (npm run check:links) as well as at the tests' own
// (tests/e2e/public/links.spec.ts). It runs no scripts: links a page adds in
// the browser, such as the menus', are handed to it.

import { Parser } from "htmlparser2";
import { SITE_URL } from "../../../src/lib/site-settings-data";

// An address with no page, for what a visitor with a wrong one is shown.
export const NOT_A_PAGE = "/not-a-page";

// The public pages a sitemap never has: the ones that always ask not to be
// indexed, one questionnaire standing for them all, and the page for a wrong
// address.
export const BESIDE_THE_SITEMAP = ["/client", "/portal", "/admin", "/questionnaire/weddings", NOT_A_PAGE];

export const sitemapPaths = (xml: string) =>
  [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, address]) => new URL(address).pathname);

// Every public page, from the sitemap and the Portfolio page's HTML. That page
// links every gallery, and the sitemap leaves out the ones with nothing on
// theirs.
export function everyPage(sitemap: string, portfolio: string): string[] {
  const galleries = [...portfolio.matchAll(/ href="(\/portfolio\/[^"?#]+)"/g)].map(([, path]) => path);
  return [...new Set([...sitemapPaths(sitemap), ...galleries, ...BESIDE_THE_SITEMAP])];
}

// Never asked for: routes that answer with data or with a client's file, and
// the ones that sign someone out.
const LEFT_ALONE = /^\/(?:api|files)\/|\/logout$/;

// How many addresses are asked for at once, and how long each may take: a dev
// server compiles a page the first time it's asked for.
const AT_ONCE = 4;
const ANSWER_WITHIN_MS = 90_000;

// What a page points at, and the names a link can go to on it.
function readPage(html: string) {
  const links: string[] = [];
  const pictures: string[] = [];
  const names = new Set<string>();
  const parser = new Parser({
    onopentag(tag, { id, name, href, rel, src, srcset, poster }) {
      if (id) names.add(id);
      if (tag === "a" || tag === "area") {
        if (name) names.add(name);
        if (href !== undefined) links.push(href);
      }
      if (tag === "iframe" && src) links.push(src);
      if (tag === "link" && href && /\b(?:canonical|icon|apple-touch-icon|manifest)\b/.test(rel ?? "")) pictures.push(href);
      if (tag === "img" || tag === "source" || tag === "video") {
        for (const address of [src, poster]) if (address) pictures.push(address);
        for (const each of srcset?.split(/,\s+/) ?? []) pictures.push(each.trim().split(/\s+/)[0]);
      }
    },
  });
  parser.end(html);
  return { links, pictures, names };
}

// A picture the site resizes has its original in its address, and the original
// is what's checked: asked for the resized one, the server would fetch it from
// Studio.
const original = (url: URL) =>
  url.pathname === "/_next/image" ? new URL(url.searchParams.get("url") ?? "", url) : url;

export type Crawl = {
  // How many of the site's own addresses were asked for.
  asked: number;
  // What doesn't work, a line each, with the first page it was found on.
  broken: string[];
  // Links that leave the site. Listed, never asked for.
  outside: string[];
  // How many pictures and films are kept on another site, Studio's photos
  // among them. Never asked for either.
  picturesElsewhere: number;
};

// `also` holds links no page's HTML has, by what has them ("the menu"). `ask`
// stands in for the network in the crawler's own test.
export async function crawl(
  site: string,
  { also = {}, ask = fetch }: { also?: Record<string, string[]>; ask?: typeof fetch } = {},
): Promise<Crawl> {
  const home = new URL(site).origin;
  // A page names itself by the live site's address wherever it's served.
  const ours = new Set([home, SITE_URL]);
  const foundOn = new Map<string, string>();
  const waiting: string[] = [];
  const named = new Map<string, Set<string>>();
  const anchors = new Map<string, { address: string; name: string; from: string }>();
  const outside = new Map<string, string>();
  const picturesElsewhere = new Set<string>();
  const broken: string[] = [];

  function add(link: string, from: string, { page = "/", picture = false } = {}) {
    let url: URL;
    let name: string;
    try {
      url = original(new URL(link, home + page));
      name = decodeURIComponent(url.hash.slice(1));
    } catch {
      broken.push(`"${link}" (on ${from}): not an address`);
      return;
    }
    // An email address, a phone number, or a picture written into the page.
    if (!/^https?:$/.test(url.protocol)) return;
    if (!ours.has(url.origin)) {
      if (picture) picturesElsewhere.add(url.href);
      else if (!outside.has(url.href)) outside.set(url.href, from);
      return;
    }
    if (LEFT_ALONE.test(url.pathname)) return;
    const address = url.pathname + url.search;
    // "#top" works on any page, and "#:~:text=" finds words rather than a name.
    if (name && name !== "top" && !name.startsWith(":~:")) anchors.set(address + url.hash, { address, name, from });
    if (foundOn.has(address)) return;
    foundOn.set(address, from);
    waiting.push(address);
  }

  async function visit(address: string) {
    const where = `${address} (on ${foundOn.get(address)})`;
    try {
      const res = await ask(home + address, { redirect: "manual", signal: AbortSignal.timeout(ANSWER_WITHIN_MS) });
      if (res.status !== (address === NOT_A_PAGE ? 404 : 200)) {
        const to = res.headers.get("location");
        broken.push(`${where}: ${res.status}${to ? `, to ${to}` : ""}`);
      } else if (res.headers.get("content-type")?.startsWith("text/html")) {
        const { links, pictures, names } = readPage(await res.text());
        named.set(address, names);
        for (const link of links) add(link, address, { page: address });
        for (const link of pictures) add(link, address, { page: address, picture: true });
        return;
      }
      await res.body?.cancel();
    } catch (err) {
      broken.push(`${where}: no answer (${err instanceof Error ? err.message : err})`);
    }
  }

  const sitemap = await ask(`${home}/sitemap.xml`);
  if (!sitemap.ok) throw new Error(`${home}/sitemap.xml answered ${sitemap.status}, so there is nothing to start from.`);
  for (const path of [...sitemapPaths(await sitemap.text()), ...BESIDE_THE_SITEMAP]) add(path, "the list of pages");
  for (const [from, links] of Object.entries(also)) for (const link of links) add(link, from);
  while (waiting.length > 0) await Promise.all(waiting.splice(0, AT_ONCE).map(visit));

  for (const [link, { address, name, from }] of anchors) {
    if (named.get(address)?.has(name) === false) broken.push(`${link} (on ${from}): the page has nothing by that name`);
  }
  return {
    asked: foundOn.size,
    broken: broken.sort(),
    outside: [...outside].map(([link, from]) => `${link} (on ${from})`).sort(),
    picturesElsewhere: picturesElsewhere.size,
  };
}
