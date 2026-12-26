// First, since it settles what playwright.config.ts reads as it loads.
import "./tests/e2e/public/support/env";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import base from "./playwright.config";
import { STUDIO_DATASET } from "./tests/e2e/public/support/studio";
import { PHONE } from "./tests/e2e/support/phone";

// The public pages with Studio on (npm run test:public): their layout,
// accessibility, links and menu, and the cards, packages, films and viewers
// Studio fills, at a desktop's size and a phone's. Studio is on or off for a
// whole build, so these run apart from the suite, against a stand-in holding
// made-up content (tests/e2e/public/support/studio.ts). They need no database
// and never reach the suite's.
//
// Everything else is the suite's own (playwright.config.ts): the fakes, the
// app's settings, and a browser that reaches nothing but this computer. The
// servers have their own ports, but Next runs one dev server to a folder, so
// this and the suite can't run in one checkout at once.

const APP_PORT = 3101;
const onOwnPort = (text: string) => text.replaceAll("3100", String(APP_PORT));

const [fakes, app] = [base.webServer!].flat();
const { launchOptions } = base.projects![0].use!;

// Named after what's in it, so two versions of the documents never share one.
const STUDIO_DOCS = join(tmpdir(), `${STUDIO_DATASET}.json`);

export default defineConfig({
  ...base,
  testDir: "./tests/e2e/public",
  testIgnore: [],
  // The suite's second try is for its test store, and these use none.
  retries: 0,
  // The suite's clears old records out of the test store.
  globalSetup: undefined,
  // The suite's JSON report is for timing its shards.
  reporter: [["list"]],
  use: { ...base.use, baseURL: `http://localhost:${APP_PORT}` },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], launchOptions } },
    // A phone's size, touch and mobile rules, in the one browser CI installs.
    { name: "phone", use: { ...devices["Pixel 7"], viewport: PHONE, screen: PHONE, launchOptions } },
  ],
  // In order, each once the one before it answers: the build reads Studio.
  webServer: [
    {
      ...fakes,
      command: `npx tsx tests/e2e/public/support/write-studio.ts "${STUDIO_DOCS}" && ${fakes.command}`,
      timeout: 60_000,
      env: { ...fakes.env, FAKE_STUDIO_DOCS: STUDIO_DOCS },
    },
    {
      ...app,
      command: onOwnPort(app.command),
      url: onOwnPort(app.url!),
      env: {
        ...app.env,
        NEXT_PUBLIC_SANITY_PROJECT_ID: "e2eproject",
        NEXT_PUBLIC_SANITY_DATASET: STUDIO_DATASET,
        SANITY_API_HOST: new URL(fakes.url!).origin,
      },
    },
  ],
});
