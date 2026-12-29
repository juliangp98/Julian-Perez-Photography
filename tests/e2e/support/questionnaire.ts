import { expect, type Page } from "@playwright/test";
import { firstUnanswered } from "../../../src/lib/questionnaire-merge";
import { getQuestionnaire, type Field } from "../../../src/lib/questionnaires";

// Walking a questionnaire without coupling to the exact schema: the shared
// details are prefilled through the address, and a generic filler satisfies
// whatever gates each section has.

// Fill whatever text, date, dropdown, radio or required checkbox gates the
// on-screen section has so "Next →" advances (the questionnaire renders one
// section at a time). A required checkbox group with no box ticked gets its
// first box ticked; optional groups are left alone.
export async function satisfyVisible(page: Page) {
  for (const [sel, val] of [
    // DateField is a masked MM/DD/YYYY text input, so it's filled before the
    // generic text pass claims it.
    ['input[placeholder="MM/DD/YYYY"]', "08/08/2027"],
    ['input[type="number"]', "1"],
    ['input[type="time"]', "12:00"],
    ['input:not([type]), input[type="text"], textarea', "E2E test"],
  ] as const) {
    const loc = page.locator(sel);
    for (let i = 0; i < (await loc.count()); i++) {
      const el = loc.nth(i);
      if ((await el.isVisible().catch(() => false)) && !(await el.inputValue())) {
        await el.fill(val).catch(() => {});
      }
    }
  }
  const selects = page.locator("select");
  for (let i = 0; i < (await selects.count()); i++) {
    const el = selects.nth(i);
    if (!(await el.isVisible().catch(() => false)) || (await el.inputValue())) continue;
    const first = await el
      .locator("option:not([disabled])")
      .evaluateAll((opts) => opts.map((o) => (o as HTMLOptionElement).value).find((v) => v !== ""));
    if (first) await el.selectOption(first).catch(() => {});
  }
  const names: string[] = await page
    .locator('input[type="radio"]')
    .evaluateAll((els) => Array.from(new Set(els.map((e) => (e as HTMLInputElement).name))));
  for (const name of names) {
    if (!name) continue;
    const group = page.locator(`input[type="radio"][name="${name}"]`);
    const anyChecked = await group.evaluateAll((els) => els.some((e) => (e as HTMLInputElement).checked));
    if (!anyChecked) {
      const first = group.first();
      if (await first.isVisible().catch(() => false)) await first.check().catch(() => {});
    }
  }
  // A checkbox group sits under its question's own label, the one with no box
  // inside it, and a required question's label ends in "*". The first box of
  // each required group with none ticked is the one to tick.
  const boxes = page.locator('input[type="checkbox"]');
  const toTick: number[] = await boxes.evaluateAll((els) => {
    const groups = new Set<Element>();
    const firsts: number[] = [];
    els.forEach((el, i) => {
      let group: Element | null = el.parentElement;
      const questionLabel = (g: Element) =>
        Array.from(g.children).find((c) => c.tagName === "LABEL" && !c.querySelector("input"));
      while (group && !questionLabel(group)) group = group.parentElement;
      if (!group || groups.has(group)) return;
      groups.add(group);
      const required = questionLabel(group)?.textContent?.trim().endsWith("*");
      const ticked = Array.from(group.querySelectorAll('input[type="checkbox"]')).some(
        (b) => (b as HTMLInputElement).checked,
      );
      if (required && !ticked) firsts.push(i);
    });
    return firsts;
  });
  for (const i of toTick) {
    const box = boxes.nth(i);
    if (await box.isVisible().catch(() => false)) await box.check().catch(() => {});
  }
}

// Advance until the last section, where Submit replaces "Next →".
export async function advanceToLastSection(page: Page) {
  for (let i = 0; i < 20; i++) {
    const next = page.getByRole("button", { name: /Next →/ });
    if ((await next.count()) === 0) break;
    await satisfyVisible(page);
    await next.click();
  }
}

// A complete portraiture questionnaire (the shortest one), as the form posts
// it to /api/questionnaire, from `email`, its link naming `project` ("" for
// none).
export const portraitureForm = (email: string, project: string) => ({
  service: "portraiture",
  project,
  hp_company: "",
  answers: {
    fullName: "E2E Questionnaire",
    email,
    phone: "(703) 555-0177",
    bookingStatus: "I'm strongly considering and want an accurate quote",
    package: "Still deciding",
    eventDate: "2027-05-02",
    vibe: "Soft / outdoor / golden hour",
    wardrobeHelp: "No",
    locationPreference: "Outdoor only",
  } as Record<string, string>,
});

// Answers without these questions.
export const without = <A extends Record<string, unknown>>(answers: A, ...ids: string[]) =>
  Object.fromEntries(Object.entries(answers).filter(([id]) => !ids.includes(id))) as A;

// A questionnaire as the form posts it to /api/questionnaire, with every
// required question answered the way the form would, one at a time, so a
// question an earlier answer reveals is answered too. `who` is the details
// section as submitted, and any answer to set; `project` and `key` are the
// link's, when it names a project.
const answerFor = (f: Field): string | string[] => {
  if (f.type === "checkbox") return [f.options?.[0] ?? "E2E"];
  if (f.type === "date") return "2027-05-02";
  if (f.type === "time") return "12:00";
  if (f.type === "number") return "1";
  if (f.type === "package") return "Still deciding";
  return f.options?.[0] ?? "E2E test";
};
export function completeQuestionnaire(
  slug: string,
  project: string | undefined,
  who: Record<string, string>,
  key?: string,
) {
  const q = getQuestionnaire(slug)!;
  const answers: Record<string, string | string[]> = { phone: "(703) 555-0177", eventDate: "2027-05-02", ...who };
  for (let i = 0; i < 500; i++) {
    const missing = firstUnanswered(q, answers);
    if (!missing) break;
    answers[missing.field.id] = answerFor(missing.field);
  }
  expect(firstUnanswered(q, answers)).toBeNull();
  return { service: slug, hp_company: "", ...(project ? { project } : {}), ...(key ? { key } : {}), answers };
}
