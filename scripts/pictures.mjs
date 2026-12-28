#!/usr/bin/env node
// Before and after pictures of the site's pages, to look at side by side.
//
//   npm run pictures -- before    takes every page into .pictures/before
//   npm run pictures -- after     takes every page into .pictures/after
//   npm run pictures -- compare   only writes .pictures/index.html again
//
// The public pages come from the public tests' config (made-up Studio
// content), the portal's and hub's from the suite's, which needs its own store
// (tests/e2e/support/own-store.ts).
// Run one test run at a time: these use the same servers and ports.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const out = join(root, ".pictures");
const SETS = ["before", "after"];

const RUNS = [
  ["playwright.public.config.ts", "public/pictures\\.spec"],
  ["playwright.config.ts", "e2e/pictures\\.spec"],
];

function take(set) {
  // A page that fails this time must read as missing, not as last time's.
  rmSync(join(out, set), { recursive: true, force: true });
  let failed = false;
  for (const [config, specs] of RUNS) {
    const run = spawnSync("npx", ["playwright", "test", "-c", config, specs], {
      cwd: root,
      env: { ...process.env, PICTURES: set },
      stdio: "inherit",
      shell: process.platform === "win32",
    });
    failed ||= run.status !== 0;
  }
  return failed;
}

// Every picture of a set, as "<area>/<page>-<size>.png".
function pictures(set) {
  const dir = join(out, set);
  if (!existsSync(dir)) return new Set();
  return new Set(
    readdirSync(dir, { recursive: true, encoding: "utf8" })
      .map((file) => file.replaceAll("\\", "/"))
      .filter((file) => file.endsWith(".png")),
  );
}

const escape = (text) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const title = (set) => set[0].toUpperCase() + set.slice(1);

function writeIndex() {
  const sets = Object.fromEntries(SETS.map((set) => [set, pictures(set)]));
  const all = [...new Set(SETS.flatMap((set) => [...sets[set]]))].sort();
  const areas = new Map();
  for (const file of all) {
    const area = file.slice(0, file.indexOf("/"));
    areas.set(area, [...(areas.get(area) ?? []), file]);
  }

  const figure = (set, file) => {
    if (!sets[set].has(file)) return `<figure><figcaption>${title(set)}</figcaption><p>No ${set} picture.</p></figure>`;
    const src = [set, ...file.split("/")].map(encodeURIComponent).join("/");
    return `<figure><figcaption>${title(set)}</figcaption><a href="${src}"><img src="${src}" alt="${escape(`${set}: ${file}`)}" loading="lazy"></a></figure>`;
  };
  const pair = (file) => {
    const name = file.slice(file.indexOf("/") + 1, -".png".length);
    return `<h3>${escape(name)}</h3>\n<div class="pair">${SETS.map((set) => figure(set, file)).join("")}</div>`;
  };
  const body = [...areas]
    .map(([area, files]) => `<h2 id="${escape(area)}">${escape(title(area))}</h2>\n${files.map(pair).join("\n")}`)
    .join("\n");
  const nav = [...areas.keys()].map((area) => `<a href="#${escape(area)}">${escape(title(area))}</a>`).join(" ");

  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(out, "index.html"),
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Before and after</title>
<style>
body { font: 16px/1.5 system-ui, sans-serif; margin: 24px; background: #f2f2f2; color: #111; }
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; align-items: start; }
figure { margin: 0; min-width: 0; }
img { max-width: 100%; border: 1px solid #ccc; background: #fff; }
nav a { margin-right: 16px; }
</style>
</head>
<body>
<h1>Before and after</h1>
<nav>${nav}</nav>
${body || "<p>No pictures yet.</p>"}
</body>
</html>
`,
  );
  console.log(`Side by side: ${join(out, "index.html")} (${sets.before.size} before, ${sets.after.size} after)`);
}

const what = process.argv[2];
if (![...SETS, "compare"].includes(what)) {
  console.error("Usage: npm run pictures -- before | after | compare");
  process.exit(2);
}
const failed = what === "compare" ? false : take(what);
writeIndex();
if (failed) {
  console.error("Some pictures weren't taken. The run above says which.");
  process.exit(1);
}
