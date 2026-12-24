import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";

// The tag structured data goes out in (components/JsonLd), drawn without a
// browser or server. That each page carries its own is in
// page-metadata.spec.ts, and that nothing else writes raw HTML in
// style-system.spec.ts.

test("structured data is one plain tag that no text can close, and reads back as it was given", async () => {
  const data = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: "</script><script>alert(1)</script>",
    description: "<!-- <script> & \"quotes\" 'and' \\ back  ",
    image: undefined,
    keywords: ["a < b", "</SCRIPT >"],
  };
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "tests/e2e/support/render-json-ld.tsx", JSON.stringify(data)],
    { timeout: 30_000 },
  );
  const [, body] = stdout.match(/^<script type="application\/ld\+json">([\s\S]*)<\/script>$/) ?? [];
  expect(body, "one plain tag").toBeDefined();
  expect(body).not.toContain("<");
  expect(JSON.parse(body)).toEqual(JSON.parse(JSON.stringify(data)));
});
