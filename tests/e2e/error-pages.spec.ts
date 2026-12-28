import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import { CONTACT_EMAIL } from "../../src/lib/site-settings-data";

// What a visitor sees when a page breaks (src/app/error.tsx, and the portal's and
// the hub's own), and when the whole site does (src/app/global-error.tsx), drawn in a process of their own. A
// missing page is in menu-cross-links.spec.ts, and a page that broke and is
// tried again in public/problem-page.spec.ts.

test("a page that broke says what to do, and so does the last resort, in the same words, and the portal's and the hub's in theirs", async () => {
  const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", "tests/e2e/support/render-error-pages.tsx"], {
    timeout: 30_000,
  });
  const [page, site, portal, hub] = JSON.parse(stdout) as string[];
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

  // The portal's and the hub's say it for the person there, and lead back.
  expect(words(portal)).toBe(
    `Something went wrong on my side. Try again. If it keeps happening, reply to any of my emails. Try again Your projects Questions? Reply to any of my emails, or write to ${CONTACT_EMAIL} .`,
  );
  expect(portal).toMatch(/<a\b[^>]*href="\/portal\/dashboard"[^>]*>Your projects<\/a>/);
  expect(words(hub)).toBe("Something went wrong. Try again Projects");
  expect(hub).toMatch(/<a\b[^>]*href="\/admin\/projects"[^>]*>Projects<\/a>/);
  for (const html of [portal, hub]) expect(html).toMatch(/<button\b[^>]*>Try again<\/button>/);
});
