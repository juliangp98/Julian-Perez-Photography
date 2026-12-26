import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";

// The line on the Content page's Website copy tab that names the pages with no
// photos (components/admin/PagesWithoutPhotos). Drawn in a process of its own,
// without a page around it, and read from its HTML. Which pages it's given is
// in studio-read.spec.ts, and how it looks and opens on the hub in
// public/hub-photos.spec.ts.

type Page = { slug: string; title: string; films: boolean };
const MATERNITY: Page = { slug: "maternity", title: "Maternity", films: false };
const NEWBORN: Page = { slug: "newborn", title: "Newborn & Baby", films: false };
const FILMS: Page = { slug: "wedding-films", title: "Wedding Films", films: true };

async function drawn(...each: Page[][]): Promise<string[]> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "tests/e2e/support/render-pages-without-photos.tsx", JSON.stringify(each)],
    { timeout: 30_000 },
  );
  return JSON.parse(stdout) as string[];
}

// As it's read out: only a space that's really there keeps two words apart.
const words = (html: string) => html.replace(/<[^>]*>/g, "").replace(/&amp;/g, "&");
const ADVICE = "Add some in Studio, or hide the page until you have them.";

test("with every page filled it draws nothing, not even an empty box", async () => {
  expect(await drawn([])).toEqual([""]);
});

test("one page is named in the line, with nothing to unfold", async () => {
  const [photos, films] = await drawn([MATERNITY], [FILMS]);
  expect(words(photos)).toBe(`1 page has no photos yet: Maternity. ${ADVICE}`);
  expect(words(films)).toBe(`1 page has no photos yet: Wedding Films (needs a film). ${ADVICE}`);
  for (const html of [photos, films]) expect(html).not.toContain("<details");
});

test("more are counted, with their names folded below in the order given, and a films page marked", async () => {
  const [two, three] = await drawn([NEWBORN, MATERNITY], [NEWBORN, FILMS, MATERNITY]);
  const summary = (html: string) => words(/<summary\b[^>]*>(.*?)<\/summary>/.exec(html)![1]);
  const names = (html: string) => [...html.matchAll(/<li\b[^>]*>(.*?)<\/li>/g)].map(([, name]) => words(name));
  expect(summary(two)).toBe(`2 pages have no photos yet. ${ADVICE}`);
  expect(names(two)).toEqual(["Newborn & Baby", "Maternity"]);
  expect(summary(three)).toBe(`3 pages have no photos yet. ${ADVICE}`);
  expect(names(three)).toEqual(["Newborn & Baby", "Wedding Films (needs a film)", "Maternity"]);
  for (const html of [two, three]) {
    // Closed, and with no link in it.
    expect(html.match(/<details\b[^>]*>/g)).toEqual(["<details>"]);
    expect(html).not.toMatch(/<a\b/);
  }
});
