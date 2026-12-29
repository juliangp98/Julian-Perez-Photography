// Checks the text people read, on the site and in Studio's own titles and help
// lines, against src/lib/copy-rules.json: no banned phrase and no em dash, by
// the check Studio warns with too (src/lib/copy-check.ts). Runs in npm run lint. Comments and AI prompts are
// skipped; they're read by the model.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { copyCheck } from "../src/lib/copy-check.ts";

const ROOT = new URL("..", import.meta.url).pathname;
const FOLDERS = ["src", "sanity/schemas"];
const problemsIn = copyCheck(JSON.parse(readFileSync(join(ROOT, "src/lib/copy-rules.json"), "utf8")));

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : /\.tsx?$/.test(name) ? [path] : [];
  });

// String literals and JSX text, without comments or prompt blocks
// (const SYSTEM_PROMPT = [ ... ].join, const prompt = [ ... ].join).
function texts(source) {
  let inPrompt = false;
  const code = source
    .split("\n")
    .map((line) => {
      if (/(system|prompt)\w*\s*=\s*\[/i.test(line)) inPrompt = true;
      const drop = inPrompt;
      if (inPrompt && /^\s*\]\.join\(/.test(line)) inPrompt = false;
      return drop ? "" : line;
    })
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\s\/\/ .*$/gm, "");
  return [
    ...code.matchAll(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g),
    ...code.matchAll(/>([^<>{}]+)(?=[<{])/g),
  ].map((m) => (m[1] ?? m[0]).replace(/^["'`]|["'`]$/g, ""));
}

const problems = [];
for (const file of FOLDERS.flatMap((folder) => walk(join(ROOT, folder))).filter((f) => !f.includes("/src/lib/ai/"))) {
  const rel = relative(ROOT, file);
  for (const text of texts(readFileSync(file, "utf8"))) {
    for (const problem of problemsIn(text)) problems.push(`${rel}: "${text.trim().slice(0, 70)}" ${problem}`);
  }
}

if (problems.length) {
  console.error(`Copy check: ${problems.length} problem(s)\n${problems.map((p) => `  ${p}`).join("\n")}`);
  process.exit(1);
}
console.log(`Copy check: clean, in ${FOLDERS.join(" and ")}.`);
