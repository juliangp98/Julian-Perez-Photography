// Run by `npm run build`, before Next. Takes out the answers from Studio that
// Next keeps from one build to the next (.next/cache, which Vercel brings back
// for each deploy), so a deploy is always built from what Studio holds now. An
// answer younger than an hour would be used again without asking: a gallery
// whose first photos came since the last deploy would be built empty, and
// search engines asked to skip it, until the hour was up. A publish refreshes
// the live site's pages, and never a build's kept answers. What anyone else
// answered (Google, with the reviews) stays.
//
//   node scripts/forget-studio-answers.mjs [folder]

import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const folder = process.argv[2] ?? ".next/cache/fetch-cache";
// The path of a read of Studio, whichever project's.
const STUDIO_READ = /\/v[\d-]+\/data\/query\//;

let names = [];
try {
  names = readdirSync(folder);
} catch {
  // The first build here has kept nothing.
}
for (const name of names) {
  const file = join(folder, name);
  let from;
  try {
    from = JSON.parse(readFileSync(file, "utf8")).data?.url;
  } catch {
    // Not an answer Next can use either.
    continue;
  }
  if (STUDIO_READ.test(from ?? "")) rmSync(file, { force: true });
}
