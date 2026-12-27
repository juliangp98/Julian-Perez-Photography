import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import { CONTACT_EMAIL } from "../../src/lib/site-settings-data";

// What a visitor sees when a page breaks (src/app/error.tsx), and when the whole
// site does (src/app/global-error.tsx), drawn in a process of their own. A
// missing page is in menu-cross-links.spec.ts, and a page that broke and is
// tried again in public/problem-page.spec.ts.

test("a page that broke says what to do, and so does the last resort, in the same words", async () => {
  const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", "tests/e2e/support/render-error-pages.tsx"], {
    timeout: 30_000,
  });
  const [page, site] = JSON.parse(stdout) as string[];
  const words = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  for (const html of [page, site]) {
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(words(html)).toContain("Something went wrong here. Trying again usually fixes it. If it doesn’t, send me a note");
    expect(html).toMatch(/<button\b[^>]*>Try again<\/button>/);
  }
  expect(page).toMatch(/<a\b[^>]*href="\/inquire"[^>]*>Send me a note<\/a>/);
  // With the site broken, only an address that needs none of it will do.
  expect(site).toContain(`href="mailto:${CONTACT_EMAIL}"`);
  expect(site).not.toContain('href="/');
});
