import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "@playwright/test";

// A test that fails in CI gets one second try, since its runners are small and
// now and then slow. Each one that needed it is named on the run's page
// (scripts/second-tries.mjs), so a fault that only shows now and then isn't
// passed over in silence.

const ROOT = join(__dirname, "../..");

const result = (status: string, message?: string) => ({ status, duration: 5, ...(message && { error: { message } }) });
const spec = (title: string, line: number, status: string, results: object[]) => ({
  title,
  line,
  file: "today.spec.ts",
  tests: [{ status, results }],
});

function say(report: object | null) {
  const dir = mkdtempSync(join(tmpdir(), "second-tries-"));
  const [path, output, summary] = ["report.json", "output", "summary"].map((file) => join(dir, file));
  if (report) writeFileSync(path, JSON.stringify(report));
  for (const file of [output, summary]) writeFileSync(file, "");
  const run = spawnSync(process.execPath, ["scripts/second-tries.mjs", path], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary },
  });
  const read = (file: string) => readFileSync(file, "utf8").trim();
  return { status: run.status, printed: run.stdout.trim(), output: read(output), summary: read(summary) };
}

test("each test that passed on its second try is named with what went wrong the first time, and no other is", () => {
  const { status, printed, output, summary } = say({
    suites: [
      {
        title: "today.spec.ts",
        specs: [
          spec("passed at once", 10, "expected", [result("passed")]),
          spec("failed twice", 20, "unexpected", [result("failed", "Error: no"), result("failed", "Error: no")]),
          spec("skipped", 30, "skipped", [result("skipped")]),
        ],
        suites: [
          {
            title: "the board",
            specs: [
              spec("shows 100% of it", 40, "flaky", [
                result("timedOut", "\n\u001b[31mTimeoutError: 30000ms exceeded.\u001b[39m\nCall log:"),
                result("passed"),
              ]),
              spec("says why", 50, "flaky", [result("failed"), result("passed")]),
            ],
          },
        ],
      },
    ],
  });
  const lines = [
    "today.spec.ts:40 the board › shows 100% of it: TimeoutError: 30000ms exceeded.",
    "today.spec.ts:50 the board › says why: No error was kept.",
  ];
  expect(status).toBe(0);
  expect(summary).toBe(`### 2 tests needed a second try\n\n- ${lines[0]}\n- ${lines[1]}`);
  // One line, as an annotation has to be.
  expect(printed).toBe(`::warning title=2 tests needed a second try::${lines.join("%0A").replace("100%", "100%25")}`);
  expect(output).toBe("any=1");
});

test("nothing is said when none did, or the run was stopped before its report", () => {
  for (const report of [{ suites: [{ title: "a.spec.ts", specs: [spec("fine", 1, "expected", [result("passed")])] }] }, null]) {
    expect(say(report)).toEqual({ status: 0, printed: "", output: "any=", summary: "" });
  }
});

test("only CI gives a second try, once, and only in the suite's long groups", () => {
  const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
  expect(read("playwright.config.ts")).toMatch(/\n {2}retries: CI \? 1 : 0,\n/);
  expect(read("playwright.public.config.ts")).toMatch(/\n {2}retries: 0,\n/);
  const ci = read(".github/workflows/ci.yml");
  expect(ci).toContain("run: node scripts/second-tries.mjs playwright-report/report.json\n");
  // Its traces are kept too, though the run passed.
  expect(ci).toContain("- if: failure() || steps.tries.outputs.any == '1'\n");
});
