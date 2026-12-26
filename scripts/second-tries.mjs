// Lists the tests that failed once and passed on their second try, on the CI
// run's page (.github/workflows/ci.yml). A second try is there for the test
// database, which stalls for a few minutes when every group is at its busiest.
// It could also hide a fault that only shows now and then, so each one is
// named with what went wrong the first time.
//
//   node scripts/second-tries.mjs playwright-report/report.json

import { appendFileSync, existsSync, readFileSync } from "node:fs";

const { GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
const [path] = process.argv.slice(2);

// Every test with the file and the groups it's in. The outermost suite is the
// file itself, already named.
function* testsIn(suite, groups = []) {
  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests) yield { name: `${spec.file}:${spec.line}`, title: [...groups, spec.title].join(" › "), test };
  }
  for (const child of suite.suites ?? []) yield* testsIn(child, [...groups, child.title]);
}

// The first line of an error, without the terminal's colors.
const firstLine = (message = "") =>
  message
    .replace(/\u001b\[[0-9;]*m/g, "")
    .split("\n")
    .find((line) => line.trim())
    ?.trim() ?? "No error was kept.";

// A run stopped before its report was written has none to read.
const report = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { suites: [] };
const again = report.suites
  .flatMap((suite) => [...testsIn(suite)])
  .filter(({ test }) => test.status === "flaky")
  .map(({ name, title, test }) => `${name} ${title}: ${firstLine(test.results.find((r) => r.status !== "passed")?.error?.message)}`);

if (again.length) {
  const heading = again.length === 1 ? "1 test needed a second try" : `${again.length} tests needed a second try`;
  // An annotation is one line, with these three written as codes.
  const oneLine = again.join("\n").replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  console.log(`::warning title=${heading}::${oneLine}`);
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `### ${heading}\n\n${again.map((line) => `- ${line}\n`).join("")}\n`);
}
if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `any=${again.length ? 1 : ""}\n`);
