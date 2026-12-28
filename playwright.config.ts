import { defineConfig, devices } from "@playwright/test";
import { WEBHOOK_SECRET } from "./tests/e2e/support/webhook-sign";
import { AUTH_SECRET } from "./tests/e2e/support/auth-secret";
import { MAIL_FILING_SECRET } from "./tests/e2e/support/mail-filing-secret";
import { BLOB_TOKEN } from "./tests/e2e/support/blob";
import { SETTINGS_PREFIX } from "./tests/e2e/support/settings-prefix";
import { STORE_KEY, STORE_PORT, STORE_SECRET, STORE_URL, storeBin, storeRefusal } from "./tests/e2e/support/own-store";

// The suite only ever talks to stand-ins. Provider calls (Resend, the AI
// provider, Twilio, the Vercel Blob API and the site's file reads) go to
// tests/e2e/support/fake-providers.mjs, and the client store is a database made
// for the run on this computer and thrown away after
// (tests/e2e/support/store-server.mjs), so no run uses Supabase. Shell values
// for the real keys are overridden below, so a key in .env.local can't reach
// the real stores, and the app runs on its own port so an ordinary
// `npm run dev` on :3000 (with real keys) is never reused by mistake. The
// browser's own uploads go to Vercel's address, which a spec answers with
// page.route, putting the file in the stand-in so it opens afterwards. Nothing reaches the live monitoring and analytics either:
// Sentry is off in the app (NEXT_PUBLIC_SENTRY_OFF), and Chromium resolves no
// host but this computer, whatever a spec imports. A server reused from an
// earlier run keeps that run's env, so restart it after changing the env here.

const APP_PORT = 3100;
const FAKE_PORT = Number(process.env.FAKE_PROVIDERS_PORT ?? 4010);
const FAKE_URL = `http://localhost:${FAKE_PORT}`;
const CI = !!process.env.CI;

// How this computer runs the store, if it can. Without one, about half the
// suite skips and the run still passes, so CI doesn't start. The public pages'
// run says it wants none. The specs and their helpers read E2E_STORE.
const bin = process.env.E2E_WITHOUT_STORE === "1" ? null : storeBin(process.env);
const refusal = storeRefusal(process.env, bin);
if (refusal) throw new Error(refusal);
process.env.E2E_STORE = bin === null ? "" : "1";

// One CI shard's spec files, by name; set but empty is a mistake, never the
// whole suite.
const E2E_FILES = process.env.E2E_FILES?.split(/\s+/).filter(Boolean);
if (process.env.E2E_FILES !== undefined && !E2E_FILES?.length) throw new Error("E2E_FILES is set but names no spec files.");

// No host but this computer resolves in the suite's Chromium, so a page never
// reaches a live service: a film's player, Google's tag. A request to one fails with
// net::ERR_NAME_NOT_RESOLVED, unless the spec answers it itself (page.route),
// and window.dataLayer still records what Google would have been sent.
const ONLY_THIS_COMPUTER = "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1";

export default defineConfig({
  testDir: "./tests/e2e",
  // The public pages' specs run against a stand-in Studio, on a build of their
  // own (playwright.public.config.ts).
  testIgnore: "public/**",
  // One test.only left in would run that test alone and pass.
  forbidOnly: CI,
  globalSetup: "./tests/e2e/support/settle-store.ts",
  // Headroom for the dev server's cold compile of a page (30-60s with the
  // Sentry client bundle); warm requests are sub-second.
  timeout: 120_000,
  // The same headroom for what a page shows after an action, which can wait on
  // a compile in dev. The production build in CI is quick but for the projects
  // board, which draws every project the run has made so far.
  // A press retried with toPass() has no limit of its own, so a broken page
  // would take the whole test's time to say so. It gets longer on a computer,
  // where a page may still be compiling.
  expect: { timeout: CI ? 10_000 : 15_000, toPass: { timeout: CI ? 30_000 : 60_000 } },
  // One worker: the fake providers keep one shared record of calls, and specs
  // assert on it. CI splits the suite across runners instead, each with its
  // own app and fakes, and hands each the spec files it runs in E2E_FILES
  // (scripts/e2e-shards.mjs splits them by measured time). A spec file always
  // runs whole, in order, in one shard. Each shard has a store of its own.
  workers: 1,
  // One second try in CI, whose runners are small and now and then slow. A
  // fault fails both times, and a test that needed the second is named on the
  // run's page (scripts/second-tries.mjs).
  retries: CI ? 1 : 0,
  ...(E2E_FILES && { testMatch: E2E_FILES }),
  // In CI each shard also keeps a JSON report, which the shard split's
  // timings are refreshed from.
  reporter: CI ? [["list"], ["json", { outputFile: "playwright-report/report.json" }]] : [["list"]],
  use: {
    baseURL: `http://localhost:${APP_PORT}`,
    trace: "retain-on-failure",
    actionTimeout: 30_000,
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], launchOptions: { args: [ONLY_THIS_COMPUTER] } },
    },
  ],
  // In order, each once the one before it answers.
  webServer: [
    // The store: new and empty for every run, never one left from another. It
    // stops by SIGTERM, to take its database with it. The first run with
    // Docker fetches two images.
    ...(bin === null
      ? []
      : [
          {
            command: "node tests/e2e/support/store-server.mjs",
            url: `${STORE_URL}/__health`,
            reuseExistingServer: false,
            timeout: 180_000,
            gracefulShutdown: { signal: "SIGTERM" as const, timeout: 5_000 },
            env: { STORE_PORT: String(STORE_PORT), STORE_KEY, STORE_SECRET, STORE_BIN: bin },
          },
        ]),
    {
      command: "node tests/e2e/support/fake-providers.mjs",
      url: `${FAKE_URL}/__health`,
      reuseExistingServer: !CI,
      timeout: 10_000,
      // The stand-in answers a file read only with the suite's Blob token.
      env: { FAKE_PROVIDERS_PORT: String(FAKE_PORT), FAKE_BLOB_TOKEN: BLOB_TOKEN },
    },
    {
      // The dev server runs without server Fast Refresh: nothing edits the
      // code during a run, and with it on the server's heap grows by tens of
      // megabytes a request until Next restarts it near its memory limit,
      // dropping whatever request is in flight (a few minutes into a long
      // run). Without it the heap stays under 1 GB.
      command: CI
        ? `npm run build && npx next start -p ${APP_PORT}`
        : `npx next dev --no-server-fast-refresh -p ${APP_PORT}`,
      url: `http://localhost:${APP_PORT}`,
      reuseExistingServer: !CI,
      timeout: CI ? 300_000 : 120_000,
      env: {
        AUTH_SECRET,
        ADMIN_EMAIL: "admin@example.com",
        INQUIRY_TO: "owner@example.com",
        CRON_SECRET: "e2e-cron-secret",
        RESEND_API_KEY: "re_fake_e2e",
        RESEND_BASE_URL: FAKE_URL,
        RESEND_WEBHOOK_SECRET: WEBHOOK_SECRET,
        RESEND_INBOUND_DOMAIN: "in.example.test",
        MAIL_FILING_SECRET,
        GROQ_API_KEY: "gsk_fake_e2e",
        AI_BASE_URL: FAKE_URL,
        AI_MODEL: "",
        AI_FALLBACK_MODEL: "",
        AI_VISION_MODEL: "",
        TWILIO_ACCOUNT_SID: "ACfake_e2e",
        TWILIO_AUTH_TOKEN: "fake_e2e",
        TWILIO_PHONE_FROM: "+15555550100",
        TWILIO_BASE_URL: FAKE_URL,
        INQUIRY_SMS_TO: "+15555550199",
        // The call sheet's number for a second photographer, made up.
        DAY_OF_PHONE: "703-555-0123",
        // The store id "store" pins the site's Blob host to the private
        // store.private.blob.vercel-storage.com; file reads go to the
        // stand-in's /blob/object/ too. No retries, so a refused call answers
        // at once.
        BLOB_READ_WRITE_TOKEN: BLOB_TOKEN,
        VERCEL_BLOB_API_URL: `${FAKE_URL}/blob`,
        VERCEL_BLOB_RETRIES: "0",
        SUPABASE_URL: bin === null ? "" : STORE_URL,
        SUPABASE_SERVICE_ROLE_KEY: bin === null ? "" : STORE_KEY,
        // Empty so the autocomplete route returns its deterministic empty list.
        GOOGLE_PLACES_API_KEY: "",
        // Empty so content (site settings, services) comes from the built-in
        // fallback in every run, whatever a local .env.local holds.
        NEXT_PUBLIC_SANITY_PROJECT_ID: "",
        // Empty so the owner's portal alerts stay on (the default), whatever a
        // local .env.local holds.
        NOTIFY_CLIENT_EDITS: "",
        // Empty so client mail comes from the default sender (julian@) and
        // alerts from noreply@, whatever a local .env.local holds.
        RESEND_FROM: "",
        // Sentry off on the server, the edge and in the browser, so no error,
        // trace or CSP report from a run reaches the live project. In CI it
        // reaches `npm run build` too, which inlines it in the browser bundle.
        NEXT_PUBLIC_SENTRY_OFF: "1",
        // The run's own names for what the site keeps in app_settings
        // (tests/e2e/support/settings-prefix.ts).
        APP_SETTINGS_PREFIX: SETTINGS_PREFIX,
      },
    },
  ],
});
