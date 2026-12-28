// What a public run changes before playwright.config.ts is read, so
// playwright.public.config.ts imports this file first. The fakes get a port of
// their own, and the run has no store: these pages need none.

process.env.FAKE_PROVIDERS_PORT = "4011";
process.env.E2E_WITHOUT_STORE = "1";
// One CI shard's list of the suite's spec files, which has none of these.
delete process.env.E2E_FILES;
