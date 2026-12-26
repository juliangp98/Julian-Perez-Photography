// What a public run changes before playwright.config.ts is read, so
// playwright.public.config.ts imports this file first. The fakes get a port of
// their own, and the test store's keys are blanked: a blank one is kept over
// the one in .env.test, so neither the app nor a spec can reach the store.

import { STORE_KEYS } from "../../support/store-keys";

process.env.FAKE_PROVIDERS_PORT = "4011";
for (const key of STORE_KEYS) process.env[key] = "";
process.env.E2E_WITHOUT_STORE = "1";
// One CI shard's list of the suite's spec files, which has none of these.
delete process.env.E2E_FILES;
