import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test as pure, type Page } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { formKeyFor } from "./support/auth-secret";
import { newBooking } from "./support/bookings";
import { newProject, stampedAddress } from "./support/test-store";
import { EMAIL_TEMPLATES } from "../../src/lib/email/email-pipeline";
import { listQuestionnaires } from "../../src/lib/questionnaires";

// What a client's browser is sent: none of the scripts on the questionnaire
// or the portal hold the owner's email templates, and a questionnaire's hold
// none of the forms, since its page hands over the one it shows. A booking's rules
// (src/lib/bookings.ts) import the templates, so a component that runs in the
// browser there takes a booking's limits from src/lib/booking-fields.ts,
// which imports nothing.

const SUBJECTS = EMAIL_TEMPLATES.flatMap((t) => [t.subject, ...(t.formerly?.subject ? [t.formerly.subject] : [])]);

// Every script the open page loaded from the site, `holds` in one of them at
// least, so the check is known to have read the component it's about. `nor` is
// what else none of them may hold.
async function expectNoTemplates(page: Page, holds: string, nor: string[] = []) {
  await page.waitForLoadState("load");
  const urls = await page.evaluate(() => [
    ...new Set(
      [
        ...performance.getEntriesByType("resource").map((e) => e.name),
        ...[...document.scripts].map((s) => s.src),
      ].filter((src) => src.startsWith(`${location.origin}/_next/`) && new URL(src).pathname.endsWith(".js")),
    ),
  ]);
  const scripts = await Promise.all(urls.map(async (url) => ({ url, body: await (await page.request.get(url)).text() })));
  expect(scripts.some((s) => s.body.includes(holds)), `no script on ${page.url()} holds "${holds}"`).toBe(true);
  for (const { url, body } of scripts) {
    expect([...SUBJECTS, ...nor].filter((words) => body.includes(words)), url).toEqual([]);
  }
}

pure("a booking's limits for the browser come from a file that imports nothing", () => {
  const read = (path: string) => readFileSync(join(__dirname, "../..", path), "utf8");
  expect(read("src/lib/booking-fields.ts")).not.toMatch(/^\s*(import|export .* from)\b/m);
  for (const path of ["src/components/forms/QuestionnaireForm.tsx", "src/components/portal/PortalGrouping.tsx"]) {
    expect(read(path), path).toContain('from "@/lib/booking-fields"');
    expect(read(path), path).not.toContain('from "@/lib/bookings"');
  }
});

pure("what the public forms post with, keep and check with imports nothing from the server", () => {
  const read = (path: string) => readFileSync(join(__dirname, "../..", path), "utf8");
  const importsOf = (path: string) => [...read(path).matchAll(/^\s*(?:import|export) [^;]*?from "([^"]+)"/gm)].map((m) => m[1]);
  for (const path of ["src/lib/post-json.ts", "src/lib/answer-limit.ts", "src/components/forms/kept.ts"]) {
    expect(importsOf(path), path).toEqual([]);
  }
  expect(importsOf("src/lib/questionnaire-input.ts").sort()).toEqual(["./answer-limit", "./questionnaire-rules"]);
  // What a questionnaire follows in the browser brings no form and no price.
  expect(importsOf("src/lib/questionnaire-rules.ts").sort()).toEqual(["./first-name", "./types"]);
  expect(importsOf("src/lib/first-name.ts")).toEqual([]);
});

test("the questionnaire's scripts hold no email template, and none of the forms", async ({ page }) => {
  await page.goto("/questionnaire/weddings");
  await expect(page.getByText("Your answers autosave in this browser.")).toBeVisible();
  // The page draws its own form's opening line on the server.
  const intros = listQuestionnaires().map((q) => q.intro);
  expect(intros).toHaveLength(14);
  await expectNoTemplates(page, "Submit questionnaire", intros);
});

test.describe("the portal", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("the scripts of the dashboard, a project, a booking and a project's questionnaire hold no email template", async ({
    adminRequest,
    portalPage,
  }) => {
    test.slow();
    const email = stampedAddress("browser scripts");
    const wedding = await newProject(adminRequest, "Scripts wedding", { email });
    const engagement = await newProject(adminRequest, "Scripts engagement", { email, serviceType: "engagements-couples" });
    // Two more open leads, so the dashboard offers to group them.
    const family = await newProject(adminRequest, "Scripts family", { email, serviceType: "family-portraits" });
    await newProject(adminRequest, "Scripts portrait", { email, serviceType: "portraiture" });
    const booking = await newBooking(adminRequest, [wedding, engagement], `E2E Scripts ${Date.now()}`);

    const page = await portalPage(email);
    await page.goto("/portal/dashboard");
    await expect(page.getByRole("heading", { level: 2, name: "Group your projects" })).toBeVisible();
    await expectNoTemplates(page, "Group your projects");

    // Both pages hold the message box.
    for (const path of [`/portal/projects/${family.id}`, `/portal/bookings/${booking}`]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expectNoTemplates(page, "/api/portal/messages");
    }

    await page.goto(`/questionnaire/weddings?project=${wedding.id}&key=${formKeyFor(wedding.id)}`);
    await expect(page.getByLabel("Email address")).toHaveValue(email);
    await expectNoTemplates(page, "Submit questionnaire");
  });
});
