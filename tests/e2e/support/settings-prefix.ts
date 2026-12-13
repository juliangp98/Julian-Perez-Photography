// The app_settings prefix (APP_SETTINGS_PREFIX) for this run of the suite:
// what the site keeps for itself there (the AI model choice, the morning
// email's day, the Gmail check's marker, the owner notices) is this run's
// alone, so another run against the shared test store at the same time
// (another branch's CI, or CI and a local run) never moves it. The CI shards
// of one run share theirs; only the cron spec moves that state, in one shard.
// Local runs share one prefix, so a dev server reused from an earlier local
// run reads the same keys. Every key starts "e2e-", which the suite's reset
// clears once it's half an hour old.
export const SETTINGS_PREFIX = process.env.GITHUB_RUN_ID
  ? `e2e-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT ?? "1"}:`
  : "e2e-local:";
