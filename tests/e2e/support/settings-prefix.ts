import { createHash } from "node:crypto";

// The app_settings prefix (APP_SETTINGS_PREFIX) for this run of the suite:
// what the site keeps for itself there (the AI model choice, the morning
// email's day, the Gmail check's marker, the owner notices, whether drafts
// learn from his emails) is this run's alone, so another run against the
// shared test store at the same time (another branch's CI, or CI and a local
// run) never moves it. Nor does another CI shard of the same run, which has
// its own server: the spec files it was given (E2E_FILES) name it.
// Local runs share one prefix, so a dev server reused from an earlier local
// run reads the same keys. Every key starts "e2e-", which the suite's reset
// clears once it's half an hour old.
export const SETTINGS_PREFIX = process.env.GITHUB_RUN_ID
  ? `e2e-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT ?? "1"}-${shard()}:`
  : "e2e-local:";

function shard(): string {
  return createHash("sha256").update(process.env.E2E_FILES ?? "").digest("hex").slice(0, 8);
}
