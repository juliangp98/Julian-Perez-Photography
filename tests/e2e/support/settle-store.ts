import { putSetting, testStore } from "./test-store";

// Runs once before the suite (globalSetup), so once in each CI shard, on the
// run's new and empty store. The model choice starts as the daily job picks it
// from the fake catalogue, so the app has a fallback model from its first AI
// request. The cron spec moves it from there.
//
// Specs don't depend on an empty store: each makes the records it asserts on,
// and the ones before it in the same run leave theirs.
export default async function settleStore() {
  if (!testStore()) return;
  await putSetting("ai_models", { primary: "openai/gpt-oss-120b", fallback: "qwen/qwen3-32b", vision: "qwen/qwen3.6-27b" });
}
