import { expect, type Locator, type Page } from "@playwright/test";

// The calendar a date box opens (components/ui/fields/DateField.tsx), found by
// what its button is called and what the button says it opened. A label finds
// the button as well as the date box, so the date box is found by its role.

export const dateBox = (scope: Page | Locator, label: string) => scope.getByRole("textbox", { name: label, exact: true });
export const calendarButton = (scope: Page | Locator, label: string) =>
  scope.getByRole("button", { name: `calendar ${label}` });

// Presses the button until its box is open, and gives the box, which the
// calendar comes into once it's loaded. A press before the page runs its
// scripts does nothing, and one more once it's open would shut it.
export async function openCalendar(button: Locator, press = () => button.click()): Promise<Locator> {
  await expect(async () => {
    if ((await button.getAttribute("aria-expanded")) !== "true") await press();
    await expect(button).toHaveAttribute("aria-expanded", "true", { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  return button.page().locator(`[id="${await button.getAttribute("aria-controls")}"]`);
}

// A day of the month the calendar shows. The 15th is never a neighbor's.
export const dayIn = (box: Locator, day: string) => box.getByRole("button", { name: ` ${day}, ` });
