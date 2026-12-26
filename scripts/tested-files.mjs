// Says whether the tests have already passed on exactly the files here, so CI
// can leave out running them again on main after a merge
// (.github/workflows/ci.yml, the `tested` job).
//
// A pull request's run that passes in full leaves an artifact named after its
// files: `tested-` and the hash git gives the whole tree. One changed byte is
// another hash, so a match means the same files, whatever the merge looked
// like. With no match, or no answer from GitHub, everything runs.

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const run = (command, args) => execFileSync(command, args, { encoding: "utf8" }).trim();
const { GITHUB_REPOSITORY, GITHUB_REPOSITORY_ID, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;

const name = `tested-${run("git", ["rev-parse", "HEAD^{tree}"])}`;

function passedIn() {
  const { artifacts } = JSON.parse(
    run("gh", ["api", `repos/${GITHUB_REPOSITORY}/actions/artifacts?name=${name}&per_page=100`]),
  );
  // Left by a branch of this repository. A fork's run is its own code, and
  // could leave the name of files nobody tested.
  const own = (id) => String(id) === GITHUB_REPOSITORY_ID;
  return artifacts.find(
    ({ expired, workflow_run: from }) => !expired && own(from?.repository_id) && own(from?.head_repository_id),
  )?.workflow_run.id;
}

let found;
try {
  found = passedIn();
} catch (err) {
  console.log(`Couldn't ask GitHub, so the tests run: ${err instanceof Error ? err.message : err}`);
}
const words = found
  ? `The tests passed on exactly these files in https://github.com/${GITHUB_REPOSITORY}/actions/runs/${found}, so they aren't run again.`
  : "No run has passed on exactly these files, so the tests run.";
console.log(words);
if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `${words}\n`);
if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `passed=${found ? 1 : ""}\n`);
