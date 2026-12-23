import type { SupabaseClient } from "@supabase/supabase-js";
import { putSetting, testStore } from "./test-store";

// How many bookings one reset reads, and how many ids go in one filter. A
// run clears at most this many; the next run takes the rest.
const BOOKINGS_PER_RESET = 1000;
const IDS_PER_FILTER = 100;

// Deletes the bookings made before `cutoff` that no project names. A store
// without the bookings table (its SQL not run yet) has nothing to clear.
async function clearOrphanBookings(db: SupabaseClient, cutoff: string) {
  const { data, error } = await db
    .from("bookings")
    .select("id")
    .lt("created_at", cutoff)
    .order("created_at")
    .limit(BOOKINGS_PER_RESET);
  if (error?.code === "PGRST205" || error?.code === "42P01") return;
  if (error) throw new Error(`Resetting the test store failed: ${error.message}`);
  const ids = ((data ?? []) as { id: string }[]).map((r) => r.id);
  for (let i = 0; i < ids.length; i += IDS_PER_FILTER) {
    const chunk = ids.slice(i, i + IDS_PER_FILTER);
    const named = await db.from("client_records").select("bundle_id").in("bundle_id", chunk);
    if (named.error) throw new Error(`Resetting the test store failed: ${named.error.message}`);
    const held = new Set(((named.data ?? []) as { bundle_id: string }[]).map((r) => r.bundle_id));
    const orphans = chunk.filter((id) => !held.has(id));
    if (!orphans.length) continue;
    const gone = await db.from("bookings").delete().in("id", orphans);
    if (gone.error) throw new Error(`Resetting the test store failed: ${gone.error.message}`);
  }
}

// Runs once before the suite (globalSetup), so once in each CI shard. With the
// test store configured, it clears what earlier runs left behind:
// - projects on reserved test domains (example.com, *.test), which covers every
//   address the specs use; their messages go with them (on delete cascade).
//   Reserved domains never belong to a real client, so a TEST_SUPABASE_URL
//   pointed at the wrong project can't lose real projects. Only rows both made
//   and last changed over 30 minutes ago go, so a run going on at the same
//   time against the same store (another CI shard, or CI and a local run) keeps
//   its own: a row is needed only while the spec file that made it runs, and
//   the longest file runs about 10 minutes. Both dates count because a spec may
//   backdate either one of a new project (created_at for the prices it began
//   under, updated_at for which project is newer), never both. Keeping the
//   store to its last half hour keeps the board, which reads every project,
//   quick to load in a busy hour of runs;
// - the site's own values that runs keep under their own prefix in
//   app_settings (keys starting "e2e-": tests/e2e/support/settings-prefix.ts),
//   once they're as old as the projects above;
// - alt-text overrides saved for the e2e-only image path (/portfolio/e2e/),
//   whatever their age: no spec reads one back, so clearing one that another
//   shard just saved changes nothing it checks;
// - bookings no project names any more, once they're as old as the projects
//   above, after those go (a booking has no address of its own to match, and
//   no foreign key takes it with its sessions). One a project still names is
//   never touched, whatever its age.
// Specs don't depend on an empty store: each creates the records it asserts on,
// and the cron spec settles the stored AI model choice and clears the day's
// morning-email claim itself.
export default async function resetTestStore() {
  const db = testStore();
  if (!db) return;
  const cutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const steps = [
    db.from("client_records").delete().ilike("email", "%@example.com").lt("created_at", cutoff).lt("updated_at", cutoff),
    db.from("client_records").delete().ilike("email", "%.test").lt("created_at", cutoff).lt("updated_at", cutoff),
    db.from("app_settings").delete().like("key", "e2e-%").lt("updated_at", cutoff),
    db.from("portfolio_image_alt").delete().like("src", "/portfolio/e2e/%"),
  ];
  for (const step of steps) {
    const { error } = await step;
    if (error) throw new Error(`Resetting the test store failed: ${error.message}`);
  }
  await clearOrphanBookings(db, cutoff);
  // The run's model choice starts as the daily job picks it from the fake
  // catalogue, so every shard's app has a fallback model from its first AI
  // request, as it had when every run shared one choice. The cron spec moves
  // it from there.
  await putSetting("ai_models", { primary: "openai/gpt-oss-120b", fallback: "qwen/qwen3-32b", vision: "qwen/qwen3.6-27b" });
}
