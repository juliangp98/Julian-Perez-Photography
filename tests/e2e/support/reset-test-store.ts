import { testStore } from "./test-store";

// Runs once before the suite (globalSetup), so once in each CI shard. With the
// test store configured, it clears what earlier runs left behind:
// - projects on reserved test domains (example.com, *.test), which covers every
//   address the specs use; their messages go with them (on delete cascade).
//   Reserved domains never belong to a real client, so a TEST_SUPABASE_URL
//   pointed at the wrong project can't lose real projects. Only rows over 30
//   minutes old go, so a run going on at the same time against the same store
//   (another CI shard, or CI and a local run) keeps its own: a row is needed
//   only while the spec file that made it runs, and the longest file runs
//   about 10 minutes. Keeping the store to its last half hour keeps the board,
//   which reads every project, quick to load in a busy hour of runs;
// - alt-text overrides saved for the e2e-only image path (/portfolio/e2e/),
//   whatever their age: no spec reads one back, so clearing one that another
//   shard just saved changes nothing it checks.
// Specs don't depend on an empty store: each creates the records it asserts on,
// and the cron spec settles the stored AI model choice and clears the day's
// morning-email claim itself.
export default async function resetTestStore() {
  const db = testStore();
  if (!db) return;
  const cutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const steps = [
    db.from("client_records").delete().ilike("email", "%@example.com").lt("created_at", cutoff),
    db.from("client_records").delete().ilike("email", "%.test").lt("created_at", cutoff),
    db.from("portfolio_image_alt").delete().like("src", "/portfolio/e2e/%"),
  ];
  for (const step of steps) {
    const { error } = await step;
    if (error) throw new Error(`Resetting the test store failed: ${error.message}`);
  }
}
