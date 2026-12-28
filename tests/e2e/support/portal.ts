import { expect, type Locator, type Page } from "@playwright/test";

// The parts of a portal page that open or act, as the specs reach them. On a
// booking's page each is named for its session as well (`session`).

const named = (title: string, session?: string) => (session ? `${title} for ${session}` : title);

// Opens a part that's folded to a button (OpensUnder), once the page answers a
// press, and gives it back.
export async function openPart(page: Page, title: string, session?: string): Promise<Locator> {
  const name = named(title, session);
  const part = page.getByRole("region", { name, exact: true });
  await expect(async () => {
    if (!(await part.isVisible())) await page.getByRole("button", { name, exact: true }).click({ timeout: 1_000 });
    await expect(part).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  return part;
}

export const YOUR_DETAILS = "Update your details";
export const PROJECT_DETAILS = "Update the project’s details";
export const GROUPING = "Group your projects";

// Where a client adds a file of theirs, the last row of a project's files.
export const shareRow = (page: Page, session?: string) =>
  page.getByRole("group", { name: named("Share a file with me", session), exact: true });

// The boxes on a page with a gold edge, by the start of their words. A button is
// rounded all the way, however wide it is.
export const goldEdged = (page: Page): Promise<string[]> =>
  page.locator("main").evaluate((main) => {
    const swatch = document.body.appendChild(document.createElement("p"));
    swatch.className = "border-accent";
    const gold = getComputedStyle(swatch).borderTopColor;
    swatch.remove();
    return [...main.querySelectorAll<HTMLElement>("*")]
      .filter((el) => {
        const { borderTopColor, borderTopWidth, borderTopLeftRadius } = getComputedStyle(el);
        return borderTopColor === gold && parseFloat(borderTopWidth) > 0 && parseFloat(borderTopLeftRadius) < 20 && el.offsetWidth > 100 && el.checkVisibility();
      })
      .map((el) => el.innerText.replace(/\s+/g, " ").slice(0, 60));
  });
