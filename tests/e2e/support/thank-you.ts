import { expect, type Page } from "@playwright/test";

// A phone's screen, where a sent form's thank-you is furthest from the button
// that sent it.
export const PHONE = { width: 390, height: 844 };

// A sent form's thank-you: its heading has the focus and is all on screen,
// below the sticky header.
export async function expectThankYouInView(page: Page) {
  const heading = page.getByRole("heading", { name: "Thank you." });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport({ ratio: 1 });
  const below = await heading.evaluate(
    (h) => h.getBoundingClientRect().top - document.querySelector("header")!.getBoundingClientRect().bottom,
  );
  expect(below).toBeGreaterThanOrEqual(0);
}
