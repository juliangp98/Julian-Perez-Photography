import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import { REPLY_WITHIN } from "../../src/lib/site-settings-data";

// The block that closes a public page (components/marketing/ClosingBlock): the
// invitation to write, and the places to go next. Drawn in a process of its
// own, without a page around it, and read from its HTML.

const CALL = "https://calls.example.com/discovery";
const PLACES = [
  { title: "Services and pricing", line: "Packages and prices for every kind of session", href: "/services" },
  { title: "Plan your session", line: "Booked or seriously considering? Fill in your questionnaire", href: "/questionnaire" },
  { title: "Common questions", line: "Booking, delivery, travel and prints", href: "/faq" },
];

async function drawn(...each: object[]): Promise<string[]> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "tests/e2e/support/render-closing-block.tsx", JSON.stringify(each)],
    { timeout: 30_000 },
  );
  return JSON.parse(stdout) as string[];
}

const words = (html: string) =>
  html.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const links = (html: string) =>
  [...html.matchAll(/<a\b([^>]*)>(.*?)<\/a>/g)].map(([, tag, inside]) => ({
    href: /\bhref="([^"]*)"/.exec(tag)?.[1].replace(/&amp;/g, "&"),
    newTab: /\btarget="_blank"/.test(tag),
    // As it's read out, without the arrows.
    says: words(inside.replace(/<span aria-hidden="true"[^>]*>.*?<\/span>/g, "")),
  }));

test("it asks for an inquiry, offers a call, and lists each place as one link", async () => {
  const [block] = await drawn({ call: CALL, places: PLACES });
  expect(words(block)).toContain(`Send a date and a few details. I reply ${REPLY_WITHIN}.`);
  expect(links(block)).toEqual([
    { href: "/inquire", newTab: false, says: "Start an inquiry" },
    { href: CALL, newTab: true, says: "Schedule a discovery call" },
    ...PLACES.map(({ title, line, href }) => ({ href, newTab: false, says: `${title} ${line}` })),
  ]);
  expect(block.match(/<h2\b/g)).toHaveLength(1);
  expect(block).toMatch(/<nav\b[^>]*aria-label="Where to next"/);
});

test("with nowhere to go next, the invitation stands alone", async () => {
  const [left, empty] = await drawn({ call: CALL }, { call: CALL, places: [] });
  expect(empty).toBe(left);
  expect(left).not.toContain("<nav");
  expect(links(left).map((link) => link.says)).toEqual(["Start an inquiry", "Schedule a discovery call"]);
});

test("a page may give it a line of its own and a service for the form", async () => {
  const line = "Some sessions need more of a custom fit.";
  const [block] = await drawn({ call: CALL, line, inquireHref: "/inquire?service=weddings" });
  expect(words(block)).toContain(line);
  expect(words(block)).not.toContain(REPLY_WITHIN);
  expect(links(block)[0].href).toBe("/inquire?service=weddings");
});
