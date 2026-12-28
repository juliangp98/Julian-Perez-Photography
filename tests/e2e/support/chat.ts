import { expect, type Page } from "@playwright/test";
import { phoneMenu } from "./menu";

// The assistant's chat as a visitor finds it, in the corner or on /faq.
export const chatOn = (page: Page) => {
  const log = page.getByRole("log", { name: "Your conversation" });
  return {
    // The corner's button, with or without a new reply, and the panel it opens.
    // Only one of the two is ever there.
    corner: page.getByRole("button", { name: /^Ask a question(, new reply|, no answer yet)?$/ }),
    quiet: page.getByRole("button", { name: "Ask a question", exact: true }),
    newReply: page.getByRole("button", { name: "Ask a question, new reply", exact: true }),
    noAnswer: page.getByRole("button", { name: "Ask a question, no answer yet", exact: true }),
    panel: page.getByRole("dialog", { name: "Ask a question", exact: true }),
    title: page.getByRole("heading", { name: "Ask a question", exact: true }),
    minimize: page.getByRole("button", { name: "Minimize", exact: true }),
    log,
    box: page.getByRole("textbox", { name: "Your question", exact: true }),
    tryAgain: log.getByRole("button", { name: "Try again" }),
    startOver: page.getByRole("button", { name: "start over", exact: true }),
    // What a screen reader is told, beside the conversation and in its corner.
    told: log.locator("xpath=following-sibling::p[@role='status']"),
    toldInCorner: page.locator("[data-chat-corner] > [role=status]"),
  };
};

export const askInMenu = (page: Page) => phoneMenu(page).menu.getByRole("button", { name: "Ask a quick question", exact: true });

// Opens the chat as a visitor would, from the corner or, on a phone that hasn't
// had it open, from the menu. It's faded all the way in: a scan that caught it
// half way would read its words as too faint. A press before the page runs
// scripts does nothing.
export async function openChat(page: Page) {
  const { corner, panel } = chatOn(page);
  const { toggle, menu } = phoneMenu(page);
  await expect(async () => {
    if (!(await panel.isVisible())) {
      if (await corner.isVisible()) await corner.click({ timeout: 1_000 });
      else {
        if (!(await menu.isVisible())) await toggle.click({ timeout: 1_000 });
        await askInMenu(page).click({ timeout: 1_000 });
      }
    }
    await expect(panel).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await expect(panel).toHaveCSS("opacity", "1");
}
