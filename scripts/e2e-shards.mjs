// Splits the e2e suite across CI's shards by measured time, whole spec files
// to a shard.
//
//   npm run e2e:shards                 the split: each shard's files and minutes
//   npm run e2e:shards -- 6            the same split six ways
//   npm run e2e:shards -- 2/5          shard 2 of 5's files, one per line
//   npm run e2e:shards -- --update <report or folder>...
//                                      refresh tests/e2e/timings.json from the
//                                      JSON reports CI keeps for each shard
//
// tests/e2e/timings.json holds each file's measured seconds and test count.
// A file's estimate is its seconds per test times the tests it has now, so a
// file that grows grows its estimate; a file with no timing yet is estimated
// at the suite's average seconds per test. The longest file goes first, each
// to the shard with the least time so far, which keeps the shards within a
// minute or so of each other. The same files and timings give the same split
// on every runner, so each CI shard works out its own files and every file
// runs in exactly one shard.
//
// When CI shows the shards drifting apart, refresh the timings from a green
// run; each refresh is averaged with the timings already here:
//
//   gh run download <run-id> -p 'e2e-timings-*' -D /tmp/e2e-timings
//   npm run e2e:shards -- --update /tmp/e2e-timings

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const TEST_DIR = "tests/e2e";
const TIMINGS = join(TEST_DIR, "timings.json");

const readTimings = () => (existsSync(TIMINGS) ? JSON.parse(readFileSync(TIMINGS, "utf8")) : {});

// Every test in a Playwright JSON report's suite tree, with the file it's in.
function* testsOf(suite, file = suite.file) {
  for (const spec of suite.specs ?? []) for (const test of spec.tests) yield { file: spec.file ?? file, test };
  for (const child of suite.suites ?? []) yield* testsOf(child, child.file ?? file);
}

// Test counts per file as the suite stands, from Playwright's own listing, so
// a test made in a loop or skipped at run time counts the way it runs.
function listTests() {
  const env = { ...process.env };
  delete env.E2E_FILES;
  const out = execFileSync("npx", ["playwright", "test", "--list", "--reporter=json"], {
    env,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const counts = {};
  for (const suite of JSON.parse(out).suites) for (const { file } of testsOf(suite)) counts[file] = (counts[file] ?? 0) + 1;
  return counts;
}

function plan(total) {
  const counts = listTests();
  const timings = readTimings();
  const measured = Object.entries(timings).filter(([file]) => counts[file]);
  const perTest =
    measured.reduce((s, [, t]) => s + t.seconds, 0) / Math.max(1, measured.reduce((s, [, t]) => s + t.tests, 0));
  const files = Object.entries(counts)
    .map(([file, tests]) => {
      const t = timings[file];
      const rate = t && t.tests > 0 ? t.seconds / t.tests : perTest;
      return { file, tests, seconds: rate * tests, measured: !!t };
    })
    .sort((a, b) => b.seconds - a.seconds || (a.file < b.file ? -1 : 1));
  const shards = Array.from({ length: total }, () => ({ files: [], seconds: 0, tests: 0 }));
  for (const f of files) {
    const lightest = shards.reduce((min, s) => (s.seconds < min.seconds ? s : min));
    lightest.files.push(f);
    lightest.seconds += f.seconds;
    lightest.tests += f.tests;
  }
  const stale = Object.keys(timings).filter((file) => !counts[file]);
  return { shards, stale };
}

const minutes = (seconds) => (seconds / 60).toFixed(1);

function table({ shards, stale }, current) {
  const lines = [];
  shards.forEach((s, i) => {
    const mark = current === i + 1 ? "  <- this shard" : "";
    lines.push(`Shard ${i + 1}/${shards.length}: ${minutes(s.seconds)} min, ${s.files.length} files, ${s.tests} tests${mark}`);
    for (const f of s.files)
      lines.push(`  ${minutes(f.seconds).padStart(5)} min  ${f.file} (${f.tests})${f.measured ? "" : ", not measured yet"}`);
  });
  if (stale.length) lines.push(`Timings for files that are gone: ${stale.join(", ")}`);
  return lines.join("\n");
}

function markdown({ shards }, current) {
  const rows = shards.map((s, i) => {
    const name = current === i + 1 ? `**${i + 1}/${shards.length} (this shard)**` : `${i + 1}/${shards.length}`;
    const files = s.files.map((f) => `${f.file}${f.measured ? "" : " (not measured yet)"}`).join(", ");
    return `| ${name} | ${minutes(s.seconds)} | ${s.tests} | ${files} |`;
  });
  return ["### e2e shards (estimated)", "", "| Shard | Min | Tests | Files |", "|---|---|---|---|", ...rows, ""].join("\n");
}

function reportsIn(path) {
  if (statSync(path).isDirectory()) return readdirSync(path).flatMap((name) => reportsIn(join(path, name)));
  if (!path.endsWith(".json")) return [];
  const report = JSON.parse(readFileSync(path, "utf8"));
  return Array.isArray(report.suites) ? [report] : [];
}

function update(paths) {
  const reports = paths.flatMap(reportsIn);
  if (!reports.length) throw new Error("No Playwright JSON reports found.");
  // One sample per file per report: its tests' summed run time and its test
  // count. A test that needed a second try counts by that one, since the first
  // ran into a stalled store. A file whose tests all skipped says nothing about
  // its time and is left as it was.
  const samples = {};
  for (const report of reports) {
    const perFile = {};
    for (const suite of report.suites)
      for (const { file, test } of testsOf(suite)) {
        const f = (perFile[file] ??= { ms: 0, tests: 0, ran: 0 });
        f.tests += 1;
        const last = test.results?.at(-1);
        if (last) {
          f.ms += last.duration;
          if (last.status !== "skipped") f.ran += 1;
        }
      }
    for (const [file, f] of Object.entries(perFile)) if (f.ran) (samples[file] ??= []).push(f);
  }
  // A runner's distance from the store speeds or slows every file on it
  // alike, by as much as half, so a file's seconds per test are averaged over
  // the reports with what timings.json already holds, which counts as one
  // more sample: a refresh moves a file part way, never to one runner's pace.
  const timings = readTimings();
  for (const [file, list] of Object.entries(samples)) {
    const rates = list.map((f) => f.ms / 1000 / f.tests);
    const old = timings[file];
    if (old?.tests > 0) rates.push(old.seconds / old.tests);
    const tests = list[list.length - 1].tests;
    timings[file] = { seconds: Math.round((rates.reduce((s, r) => s + r, 0) / rates.length) * tests), tests };
  }
  for (const file of Object.keys(timings)) if (!existsSync(join(TEST_DIR, file))) delete timings[file];
  const sorted = Object.fromEntries(Object.entries(timings).sort(([a], [b]) => (a < b ? -1 : 1)));
  writeFileSync(TIMINGS, `${JSON.stringify(sorted, null, 2)}\n`);
  console.log(`Updated ${Object.keys(samples).length} files from ${reports.length} reports in ${TIMINGS}.`);
}

const args = process.argv.slice(2);
if (args[0] === "--update") {
  update(args.slice(1));
} else if (args[0]?.includes("/")) {
  const match = args[0].match(/^(\d+)\/(\d+)$/);
  if (!match || +match[1] < 1 || +match[1] > +match[2]) throw new Error(`Expected a shard like 2/5, got ${args[0]}.`);
  const [current, total] = [+match[1], +match[2]];
  const split = plan(total);
  // The files go to stdout for the caller; the whole split goes to the log,
  // and on GitHub Actions to the job's summary page.
  console.error(table(split, current));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown(split, current));
  console.log(split.shards[current - 1].files.map((f) => f.file).join("\n"));
} else {
  // Five, as CI runs it (.github/workflows/ci.yml); a number shows another split.
  const total = args[0] ? Number(args[0]) : 5;
  console.log(table(plan(total)));
}
