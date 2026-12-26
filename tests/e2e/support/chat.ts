import { expect, type Page } from "@playwright/test";

// The booking assistant's chat as a visitor finds it, in the corner or on /faq.
export const chatOn = (page: Page) => {
  const log = page.getByRole("log", { name: "Conversation with the booking assistant" });
  return {
    // The corner button, with or without a new reply, and the panel it opens.
    corner: page.getByRole("button", { name: /^Open chat(, new reply|, no answer yet)?$/ }),
    quiet: page.getByRole("button", { name: "Open chat", exact: true }),
    newReply: page.getByRole("button", { name: "Open chat, new reply", exact: true }),
    noAnswer: page.getByRole("button", { name: "Open chat, no answer yet", exact: true }),
    panel: page.getByRole("dialog", { name: "Booking assistant" }),
    minimize: page.getByRole("button", { name: "Minimize chat", exact: true }),
    log,
    box: page.getByRole("textbox", { name: "Ask a question" }),
    tryAgain: log.getByRole("button", { name: "Try again" }),
    startOver: page.getByRole("button", { name: "Start over" }),
    // What a screen reader is told, beside the conversation.
    told: log.locator("xpath=following-sibling::p[@role='status']"),
  };
};

// Opens the chat, faded all the way in: a scan that caught it half way would
// read its words as too faint. A press before the page runs scripts does
// nothing.
export async function openChat(page: Page) {
  const { corner, panel } = chatOn(page);
  await expect(async () => {
    if (!(await panel.isVisible())) await corner.click();
    await expect(panel).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await expect(panel).toHaveCSS("opacity", "1");
}
