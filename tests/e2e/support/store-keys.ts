// Whether the test store's two keys are set, and what a run does without them.
// GitHub hands a job an empty string for a secret that was deleted, renamed or
// not shared, so without this a run would skip every spec that needs the store
// and still pass. playwright.config.ts asks before anything is built, and
// hasTestStore (fixtures.ts) and testStore (test-store.ts) read the same
// answer. Pure: it reads only what it's given, and never says what a key holds.

export const STORE_KEYS = ["TEST_SUPABASE_URL", "TEST_SUPABASE_SERVICE_ROLE_KEY"] as const;

type Env = Record<string, string | undefined>;

const missing = (env: Env) => STORE_KEYS.filter((name) => !env[name]?.trim());

export function storeKeys(env: Env): "ready" | "none" | "partial" {
  const gone = missing(env).length;
  if (gone === 0) return "ready";
  return gone === STORE_KEYS.length ? "none" : "partial";
}

// Why a run may not start, or null when it may. One key without the other is
// a mistake anywhere. Neither is fine on a computer, where those specs skip,
// but not in CI, unless the run says with E2E_WITHOUT_STORE=1 that it means to
// go without (.github/workflows/ci.yml says it for forks and Dependabot).
export function storeKeysRefusal(env: Env): string | null {
  const keys = storeKeys(env);
  if (keys === "ready") return null;
  if (keys === "partial") {
    const [gone] = missing(env);
    const [set] = STORE_KEYS.filter((name) => name !== gone);
    return `The test store has only one of its two keys: ${set} is set and ${gone} is not. Set both, or neither.`;
  }
  if (!env.CI || env.E2E_WITHOUT_STORE === "1") return null;
  return (
    `The test store's keys are missing (${STORE_KEYS.join(", ")}), so about half the suite would skip. ` +
    "Set them as repository secrets, or copy .env.test into this folder. " +
    "To run without them on purpose, set E2E_WITHOUT_STORE=1."
  );
}
