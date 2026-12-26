import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test, expect } from "@playwright/test";

// CI leaves out testing main again after a merge only when a run has passed on
// exactly the same files (scripts/tested-files.mjs and ci.yml). Whatever else
// happens, the tests run.

const ROOT = join(__dirname, "../..");
const OURS = 111;
const tree = spawnSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: ROOT, encoding: "utf8" }).stdout.trim();

// Runs the script with a `gh` of its own, which writes down what it was asked
// and gives this answer, or fails.
function look(answer: object | "fails") {
  const dir = mkdtempSync(join(tmpdir(), "tested-files-"));
  const [asked, output, summary] = ["asked", "output", "summary"].map((file) => join(dir, file));
  for (const file of [asked, output, summary]) writeFileSync(file, "");
  writeFileSync(join(dir, "answer.json"), JSON.stringify(answer));
  writeFileSync(
    join(dir, "gh"),
    `#!/bin/sh\necho "$@" > "${asked}"\n${answer === "fails" ? "echo 'HTTP 503' >&2; exit 1" : `cat "${join(dir, "answer.json")}"`}\n`,
  );
  chmodSync(join(dir, "gh"), 0o755);
  const run = spawnSync(process.execPath, ["scripts/tested-files.mjs"], {
    cwd: ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${dir}${delimiter}${process.env.PATH}`,
      GITHUB_REPOSITORY: "owner/site",
      GITHUB_REPOSITORY_ID: String(OURS),
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
    },
  });
  const read = (file: string) => readFileSync(file, "utf8").trim();
  return { status: run.status, asked: read(asked), output: read(output), summary: read(summary) };
}

const left = (change: object = {}, from: object = {}) => ({
  artifacts: [{ expired: false, workflow_run: { id: 77, repository_id: OURS, head_repository_id: OURS, ...from }, ...change }],
});

test("files a run of this repository has passed aren't tested again, and it says which run", () => {
  const { status, asked, output, summary } = look(left());
  expect(status).toBe(0);
  expect(tree).toMatch(/^[0-9a-f]{40}$/);
  expect(asked).toBe(`api repos/owner/site/actions/artifacts?name=tested-${tree}&per_page=100`);
  expect(output).toBe("passed=1");
  expect(summary).toContain("https://github.com/owner/site/actions/runs/77");
});

test("everything runs when nothing passed on them, it's no longer kept, a fork says so, or GitHub gives no answer", () => {
  const cases: Record<string, object | "fails"> = {
    "none has": { artifacts: [] },
    "no longer kept": left({ expired: true }),
    "a fork's": left({}, { head_repository_id: 222 }),
    "from nowhere": left({ workflow_run: null }),
    "not an answer": { message: "Not Found" },
    "no answer": "fails",
  };
  for (const [why, answer] of Object.entries(cases)) {
    const { status, output, summary } = look(answer);
    expect(status, why).toBe(0);
    expect(output, why).toBe("passed=");
    expect(summary, why).toContain("so the tests run");
  }
});

test("in CI the question leaves out the two test jobs and nothing else, and only a whole suite that passed answers it", () => {
  const ci = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
  const job = (name: string) => new RegExp(`^  ${name}:\\n((?:(?: {4}.*)?\\n)+)`, "m").exec(ci)?.[1] ?? "";
  // Run even when the question itself failed.
  const unless = "    needs: tested\n    if: ${{ !cancelled() && needs.tested.outputs.passed != '1' }}\n";
  for (const name of ["e2e", "public"]) expect(job(name), name).toContain(unless);
  expect(job("check")).not.toContain("tested");
  expect(job("tested")).toContain("if: github.event_name == 'push'\n");

  const passed = job("passed");
  expect(passed).toContain("needs: [check, e2e, public]\n");
  for (const name of ["check", "e2e", "public"]) expect(passed).toContain(`needs.${name}.result == 'success'`);
  expect(passed).toContain("github.event_name == 'pull_request'");
  // The very condition a run goes without the test store under.
  const without = /E2E_WITHOUT_STORE: \$\{\{ \((.*)\) && '1' \|\| '' \}\}/.exec(ci)![1];
  expect(passed).toContain(`&& !(${without}) }}`);
  expect(passed).toContain("name: tested-${{ steps.files.outputs.tree }}\n");
});
