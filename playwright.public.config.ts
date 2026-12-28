// First, since it settles what playwright.config.ts reads as it loads.
import "./tests/e2e/public/support/env";
import { defineConfig, devices } from "@playwright/test";
import base from "./playwright.config";
import { STUDIO_DATASET, STUDIO_FILE, STUDIO_SECRET } from "./tests/e2e/public/support/studio";
import { PHONE } from "./tests/e2e/support/phone";

// The public pages with Studio on (npm run test:public): their layout,
// accessibility, links and menu, what they draw from Studio, and the cards,
// packages, films and viewers it fills, at a desktop's size and a phone's, with
// the one page of the hub whose words depend on Studio, the frame around the
// portal's and the hub's pages, and what every page's scripts weigh, theirs
// too. Studio is on or off for a
// whole build, so these run apart from the suite, against a stand-in holding
// made-up content (tests/e2e/public/support/studio.ts). They need no database
// and never reach the suite's.
//
// What happens to those pages when something is published, or while Studio is
// down, is public/publishing.spec.ts. It changes every page of the site, so it
// runs last and alone, and on a production build only (CI=1). To run it without
// the rest: --project publishing --no-deps.
//
// Everything else is the suite's own (playwright.config.ts): the fakes, the
// app's settings, and a browser that reaches nothing but this computer. The
// servers have their own ports, but Next runs one dev server to a folder, so
// this and the suite can't run in one checkout at once.

const APP_PORT = 3101;
const onOwnPort = (text: string) => text.replaceAll("3100", String(APP_PORT));

// This run has no store (public/support/env.ts), so these are the two.
const [fakes, app] = [base.webServer!].flat();
const { launchOptions } = base.projects![0].use!;

const PUBLISHING = "**/publishing.spec.ts";
const DESKTOP = { ...devices["Desktop Chrome"], launchOptions };

// Next keeps Studio's answers here from one build to the next, under the
// dataset's name. A publishing test edits what Studio holds and the name stays,
// so a build within the hour would be made from those edits.
const KEPT_ANSWERS = ".next/cache/fetch-cache";

export default defineConfig({
  ...base,
  testDir: "./tests/e2e/public",
  testIgnore: [],
  // The suite's second try is for its long groups. These are short.
  retries: 0,
  // The suite's fills its store.
  globalSetup: undefined,
  // The suite's JSON report is for timing its shards.
  reporter: [["list"]],
  use: { ...base.use, baseURL: `http://localhost:${APP_PORT}` },
  projects: [
    { name: "desktop", testIgnore: PUBLISHING, use: DESKTOP },
    // A phone's size, touch and mobile rules, in the one browser CI installs.
    {
      name: "phone",
      testIgnore: PUBLISHING,
      use: { ...devices["Pixel 7"], viewport: PHONE, screen: PHONE, launchOptions },
    },
    // Changes what Studio holds for the whole site, so it runs once the rest
    // are done.
    { name: "publishing", testMatch: PUBLISHING, dependencies: ["desktop", "phone"], use: DESKTOP },
  ],
  // In order, each once the one before it answers: the build reads Studio.
  webServer: [
    {
      ...fakes,
      command: `npx tsx tests/e2e/public/support/write-studio.ts && ${fakes.command}`,
      timeout: 60_000,
      env: { ...fakes.env, FAKE_STUDIO_DOCS: STUDIO_FILE },
    },
    {
      ...app,
      command: `rm -rf ${KEPT_ANSWERS} && ${onOwnPort(app.command)}`,
      url: onOwnPort(app.url!),
      env: {
        ...app.env,
        NEXT_PUBLIC_SANITY_PROJECT_ID: "e2eproject",
        NEXT_PUBLIC_SANITY_DATASET: STUDIO_DATASET,
        SANITY_API_HOST: new URL(fakes.url!).origin,
        SANITY_WEBHOOK_SECRET: STUDIO_SECRET,
      },
    },
  ],
});
