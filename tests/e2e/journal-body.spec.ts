import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";

// A journal post's body as it's drawn (components/marketing/PortableText),
// run without a browser or server: the suite has no Sanity posts to open.

const item = (text: string, level: number, listItem: "bullet" | "number" = "bullet") => ({
  _type: "block",
  _key: text,
  style: "normal",
  listItem,
  level,
  markDefs: [],
  children: [{ _type: "span", _key: "span", text, marks: [] }],
});

async function drawn(body: unknown[]): Promise<string> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "tests/e2e/support/render-portable-text.tsx", JSON.stringify(body)],
    { timeout: 30_000 },
  );
  return stdout;
}

test("a list that starts indented has no bullet or number beside an empty line", async () => {
  for (const kind of ["bullet", "number"] as const) {
    const html = await drawn([item("Indented", 2, kind), item("Plain", 1, kind)]);
    expect(html, kind).toMatch(/^<(ul|ol)[^>]*><li class="list-none"><(ul|ol)/);
    expect(html.match(/list-none/g), kind).toHaveLength(1);
    for (const text of ["Indented", "Plain"]) expect(html, kind).toContain(`<li class="leading-relaxed">${text}`);
  }
});

test("an item with a list under it keeps its own marker", async () => {
  const html = await drawn([item("Outer", 1), item("Inner", 2)]);
  expect(html).not.toContain("list-none");
  expect(html).toMatch(/<li class="leading-relaxed">Outer<ul/);
});
