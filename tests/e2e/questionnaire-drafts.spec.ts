import type { Page } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { formKeyFor } from "./support/auth-secret";
import { newProject } from "./support/test-store";

// Questionnaire drafts in the browser (QuestionnaireForm): a form opened for
// a project keeps its draft under questionnaire-draft-<service>:<project>, a
// form with none under questionnaire-draft-<service>. A project's form with no
// draft of its own takes the service's draft from before, once, when its
// email answer is the address the form opened with, and removes it; with
// another email it's left alone, and the form with no project still opens
// with it.

const SERVICE_DRAFT = "questionnaire-draft-portraiture";
const projectDraft = (id: string) => `${SERVICE_DRAFT}:${id}`;

// A draft as the form saves it: the answers by field id.
const draft = (email: string) => JSON.stringify({ email, instagram: "@e2e-draft" });

// Puts a draft in the site's local storage before any form opens: from the
// site's robots.txt, the lightest page of its origin.
async function seedDraft(page: Page, key: string, value: string) {
  await page.goto("/robots.txt");
  await page.evaluate(([k, v]) => window.localStorage.setItem(k, v), [key, value]);
}

const stored = (page: Page, key: string) => page.evaluate((k) => window.localStorage.getItem(k), key);

// Opens the portraiture form and waits for it to read its draft.
async function openForm(page: Page, query: string) {
  await page.goto(`/questionnaire/portraiture${query}`);
  await expect(page.getByText("Your answers autosave in this browser.")).toBeVisible();
}

test.describe("drafts per project", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  test("questionnaire: a project's form takes the service's old draft once when its email is the project's, and removes it", async ({
    page,
    adminRequest,
  }) => {
    const p = await newProject(adminRequest, "Drafts adopted", { serviceType: "portraiture" });
    // The same address, as typed in another case.
    await seedDraft(page, SERVICE_DRAFT, draft(p.email.toUpperCase()));

    await openForm(page, `?project=${p.id}&key=${formKeyFor(p.id)}`);
    await expect(page.getByLabel("Email address")).toHaveValue(p.email);
    await expect(page.getByLabel(/Instagram handle/)).toHaveValue("@e2e-draft");
    // Saved under the project's own key, the old one gone.
    await expect.poll(() => stored(page, projectDraft(p.id))).toContain("@e2e-draft");
    expect(await stored(page, SERVICE_DRAFT)).toBeNull();

    // Opened again, it's the project's own draft that comes back.
    await openForm(page, `?project=${p.id}&key=${formKeyFor(p.id)}`);
    await expect(page.getByLabel(/Instagram handle/)).toHaveValue("@e2e-draft");
  });

  test("questionnaire: with another email in the old draft, a project's form leaves it, and the form with no project still opens with it", async ({
    page,
    adminRequest,
  }) => {
    const p = await newProject(adminRequest, "Drafts left", { serviceType: "portraiture" });
    const old = draft(`e2e-someone-else-${Date.now()}@example.com`);
    await seedDraft(page, SERVICE_DRAFT, old);

    await openForm(page, `?project=${p.id}&key=${formKeyFor(p.id)}`);
    await expect(page.getByLabel("Email address")).toHaveValue(p.email);
    await expect(page.getByLabel(/Instagram handle/)).toHaveValue("");
    // Its own draft is saved, without the old one's answers, and the old one
    // stays.
    await expect.poll(() => stored(page, projectDraft(p.id))).toContain(p.email);
    expect(await stored(page, projectDraft(p.id))).not.toContain("@e2e-draft");
    expect(await stored(page, SERVICE_DRAFT)).toBe(old);

    await openForm(page, "");
    await expect(page.getByLabel(/Instagram handle/)).toHaveValue("@e2e-draft");
  });
});
