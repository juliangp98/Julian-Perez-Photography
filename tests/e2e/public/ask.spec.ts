import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./support/test";
import { chatPlace } from "../../../src/components/marketing/chat-place";
import { askInMenu, chatOn, openChat } from "../support/chat";
import { expectOnTop } from "../support/looks";
import { belowMenu, openPhoneMenu, phoneMenu } from "../support/menu";

// The chat over the page (ConciergeWidget.tsx): where its button is, how a phone
// gets to it, and that it stays out of the way of the page, of what the page
// opens, and of a phone's keyboard. The conversation itself is in
// concierge.spec.ts.

const Q = "How do I book?";
const A = "Send an inquiry and I'll take it from there.";
const answers = (page: Page) => page.route("**/api/concierge", (route) => route.fulfill({ json: { ok: true, reply: A } }));

const edges = async (el: Locator) => {
  const { x, y, width, height } = (await el.boundingBox())!;
  return { left: x, top: y, right: x + width, bottom: y + height };
};

test("the chat is in the corner of every page but Common questions, which has its own, and the portal, the hub and Studio, which have none, nor has any with the assistant off", () => {
  for (const path of ["/", "/about", "/services/weddings", "/client", "/questionnaire/weddings", "/studios", "/faq/old", "/portals", null])
    expect(chatPlace(path, true), String(path)).toBe("corner");
  expect(chatPlace("/faq", true)).toBe("page");
  for (const path of ["/portal", "/portal/schedule", "/admin", "/admin/projects", "/studio", "/studio/structure"])
    expect(chatPlace(path, true), path).toBeNull();
  for (const path of ["/", "/about", "/faq", "/portal"]) expect(chatPlace(path, false), path).toBeNull();
});

test.describe("on a phone", () => {
  test.skip(({ isMobile }) => !isMobile, "a computer has no such menu, and no keyboard over the page");

  test("the menu opens the chat too, and comes back to it while it's open", async ({ page }) => {
    const { corner, panel, title, minimize, box } = chatOn(page);
    await page.goto("/about");
    await openPhoneMenu(page);
    await askInMenu(page).click();
    await expect(phoneMenu(page).menu).toHaveCount(0);
    await expect(panel).toBeVisible();
    // In the box the focus would bring the keyboard up over the page.
    await expect(title).toBeFocused();
    await expect(corner).toHaveCount(0);
    await box.fill("And do you tra");

    // With it open already, the same press comes back to it.
    await openPhoneMenu(page);
    await askInMenu(page).click();
    await expect(title).toBeFocused();
    await expect(box).toHaveValue("And do you tra");

    await minimize.click();
    await expect(corner).toBeFocused();
  });

  test("on Common questions the menu's button goes to the chat on the page, which has no button of its own", async ({ page }) => {
    await answers(page);
    const { corner, panel, log, box } = chatOn(page);
    await page.goto("/faq");
    await openPhoneMenu(page);
    await askInMenu(page).click();
    const heading = page.getByRole("heading", { name: "Still wondering?", exact: true });
    await expect(heading).toBeFocused();
    expect(await belowMenu(page, heading)).toBeGreaterThan(0);
    expect(await belowMenu(page, heading)).toBeLessThan(60);
    await expect(panel).toHaveCount(0);
    await expect(corner).toHaveCount(0);

    await box.fill(Q);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(log).toContainText(A);
    await openPhoneMenu(page);
    await phoneMenu(page).menu.getByRole("link", { name: "About", exact: true }).click();
    await expect(page).toHaveURL("/about");
    await expect(corner).toBeVisible();
  });

  test("the portal's menu doesn't offer it", async ({ page }) => {
    await page.goto("/portal");
    await openPhoneMenu(page);
    await expect(phoneMenu(page).menu.getByRole("link", { name: "Inquire", exact: true })).toBeVisible();
    await expect(askInMenu(page)).toHaveCount(0);
  });

  // The browser says how much of the page is still seen, which is all the chat
  // goes by. No browser here has a keyboard to bring up, so it's told.
  const see = (page: Page, seen: { top: number; tall: number; zoom?: number }) =>
    page.evaluate(({ top, tall, zoom = 1 }) => {
      const given = { offsetTop: top, height: tall, scale: zoom };
      for (const [name, value] of Object.entries(given)) Object.defineProperty(VisualViewport.prototype, name, { configurable: true, get: () => value });
      visualViewport!.dispatchEvent(new Event("resize"));
    }, seen);

  test("the keyboard lifts the open chat, whole, into what's left of the screen, and it comes down after", async ({ page }) => {
    const { panel, minimize, box } = chatOn(page);
    await page.goto("/about");
    await openChat(page);
    const before = await edges(panel);
    // With something to send, since a press goes through a Send that's off.
    await box.fill(Q);
    for (const seen of [
      { top: 0, tall: 420 },
      { top: 180, tall: 360 },
    ]) {
      await see(page, seen);
      const { top, bottom } = await edges(panel);
      expect(top, "its top").toBeGreaterThanOrEqual(seen.top);
      expect(bottom, "its foot").toBeCloseTo(seen.top + seen.tall - 10, 0);
      await expectOnTop(minimize);
      await expectOnTop(box);
      await expectOnTop(page.getByRole("button", { name: "Send", exact: true }));
    }

    // Zoomed in with two fingers, less is seen too, and it stays where it is.
    await see(page, { top: 200, tall: 420, zoom: 2 });
    expect(await edges(panel)).toEqual(before);
    await see(page, { top: 0, tall: page.viewportSize()!.height });
    expect(await edges(panel)).toEqual(before);
  });

  test("the keyboard for a box on the page leaves the chat behind it", async ({ page }) => {
    const { panel, box } = chatOn(page);
    await page.goto("/inquire");
    await openChat(page);
    const before = await edges(panel);
    await box.click();
    await see(page, { top: 0, tall: 420 });
    expect(await edges(panel)).not.toEqual(before);
    await page.locator("#inq-name").focus();
    expect(await edges(panel)).toEqual(before);
    // On a phone the focus gets there first, and then the keyboard comes up.
    await see(page, { top: 0, tall: 420 });
    expect(await edges(panel)).toEqual(before);
  });

  test("a press in the chat with the keyboard up leaves it where it is, though Safari gives the button no focus", async ({ page }) => {
    const { panel, minimize, box } = chatOn(page);
    await page.goto("/about");
    await openChat(page);
    await box.fill(Q);
    await see(page, { top: 0, tall: 360 });
    const lifted = await edges(panel);
    // Safari passes a pressed button by, and focuses the nearest thing around it
    // that can be.
    for (const button of [minimize, page.getByRole("button", { name: "Send", exact: true })]) {
      await box.focus();
      await button.evaluate((el) => (el.parentElement!.closest<HTMLElement>("[tabindex]") ?? document.body).focus());
      await expect(box).not.toBeFocused();
      expect(await edges(panel)).toEqual(lifted);
    }
    // The keyboard's own Done leaves the focus nowhere.
    await box.focus();
    await box.evaluate((el) => el.blur());
    expect(await edges(panel)).not.toEqual(lifted);
  });

  test("with no keyboard up the panel stands on the bottom edge, whatever the browser's bars do", async ({ page }) => {
    const { panel, title } = chatOn(page);
    await page.goto("/about");
    await openChat(page);
    await expect(title).toBeFocused();
    const before = await edges(panel);
    await see(page, { top: 0, tall: page.viewportSize()!.height - 56 });
    expect(await edges(panel)).toEqual(before);
    await expect(panel).toHaveCSS("translate", "none");
  });

  test("held sideways, the chat fills the space under the menu, and with the keyboard up it still shows its box, Send and Minimize", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    const { panel, minimize, box, log } = chatOn(page);
    await page.goto("/about");
    await openChat(page);
    expect(await belowMenu(page, panel)).toBe(10);
    expect((await edges(panel)).bottom).toBe(380);
    await expectOnTop(minimize);

    // As tall as Safari's own bar leaves it, an answer can still be read.
    await answers(page);
    await box.fill(Q);
    await box.press("Enter");
    await expect(log).toContainText(A);
    await page.setViewportSize({ width: 750, height: 340 });
    expect((await log.boundingBox())!.height).toBeGreaterThan(85);
    await expect(panel.getByText("An AI assistant, so it can be wrong.")).toBeVisible();
    await page.setViewportSize({ width: 844, height: 390 });

    await box.fill(Q);
    await see(page, { top: 40, tall: 150 });
    const { top, bottom } = await edges(panel);
    expect([top, bottom]).toEqual([50, 180]);
    for (const part of [minimize, box, page.getByRole("button", { name: "Send", exact: true })]) {
      await expectOnTop(part);
      expect((await edges(part)).bottom).toBeLessThan(bottom);
    }
    // With less than that, the heading's row goes to the box.
    await see(page, { top: 60, tall: 90 });
    const foot = (await edges(panel)).bottom;
    for (const part of [box, page.getByRole("button", { name: "Send", exact: true })]) {
      await expectOnTop(part);
      expect((await edges(part)).bottom).toBeLessThan(foot);
    }
  });

  test("a tablet, as wide as a computer and with no mouse, opens it without its keyboard", async ({ page }) => {
    await page.setViewportSize({ width: 1180, height: 820 });
    await page.goto("/about");
    await openChat(page);
    await expect(chatOn(page).title).toBeFocused();
  });
});

test("the button is there from the start at every size, its speech bubble beside one word on a phone, and is gone while the chat is open", async ({ page, isMobile }) => {
  const { corner, panel, title, box } = chatOn(page);
  const start = page.viewportSize()!;
  for (const width of isMobile ? [320, 390, 768] : [700, 1000, 1024, 1920]) {
    await page.setViewportSize({ width, height: start.height });
    await page.goto("/about");
    await expect(corner, `${width} wide`).toBeInViewport({ ratio: 1 });
    await expectOnTop(corner, `${width} wide`);
    const { width: wide, height } = (await corner.boundingBox())!;
    expect(height, `${width} wide`).toBeGreaterThanOrEqual(44);
    if (width < 1024) expect(wide, "only the bubble and the word Ask").toBeLessThan(100);
    const bubble = (await corner.locator("svg").boundingBox())!;
    expect([bubble.width, bubble.height], `${width} wide`).toEqual([20, 20]);
  }
  await page.setViewportSize(start);
  await openChat(page);
  await expect(corner).toHaveCount(0);
  // In the box a phone's focus would bring the keyboard up over the page.
  await expect(isMobile ? title : box).toBeFocused();
  if (isMobile) return;
  const { width, height } = page.viewportSize()!;
  expect(await panel.boundingBox()).toEqual({ x: width - 32 - 392, y: height - 32 - 560, width: 392, height: 560 });
});

test("on Common questions the chat fits a short window whole, and Tab goes from its box to Send", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone has the chat under the questions");
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto("/faq");
  const { box } = chatOn(page);
  const send = page.getByRole("button", { name: "Send", exact: true });
  await expect(async () => {
    await box.fill(Q);
    await expect(send).toBeEnabled({ timeout: 1_000 });
  }).toPass();
  await page.evaluate(() => scrollTo(0, 600));
  await expect(send).toBeInViewport({ ratio: 1 });
  await expectOnTop(send);
  await box.press("Tab");
  await expect(send).toBeFocused();
});

test("what a form's box opens stands over the open chat: the calendar, and the places that match", async ({ page }) => {
  await page.route("**/api/places/autocomplete", (route) =>
    route.fulfill({
      json: {
        predictions: ["River Barn", "River House", "River Hall"].map((name) => ({
          placeId: name,
          mainText: name,
          secondaryText: "Mill Lane",
          fullText: `${name}, Mill Lane`,
        })),
      },
    }),
  );
  // Narrow, so on a computer too the form lies under the chat.
  await page.setViewportSize({ width: 700, height: 720 });
  await page.goto("/inquire");
  await openChat(page);
  const over = await edges(chatOn(page).panel);
  // Puts the middle of a box just above the chat's, so what it opens lies on it.
  const above = async (el: Locator) => {
    await el.evaluate((node, y) => window.scrollBy(0, node.getBoundingClientRect().top - y), over.top - 60);
    await expect.poll(async () => Math.round((await edges(el)).top)).toBeLessThan(over.top);
  };
  const expectOver = async (parts: Locator) => {
    let across = 0;
    for (const part of await parts.all()) {
      const { right, top, bottom } = await edges(part);
      if (right < over.left + 10 || top < over.top || bottom > over.bottom) continue;
      across++;
      await expectOnTop(part);
    }
    expect(across, "how many of them lie over the chat").toBeGreaterThan(1);
  };

  const opens = page.getByRole("button", { name: /calendar/i }).first();
  await above(opens);
  await opens.click();
  const days = page.getByRole("grid").getByRole("button");
  await expect(days.first()).toBeVisible();
  await expectOver(days);
  await page.keyboard.press("Escape");

  const venue = page.getByLabel("Location / venue");
  await above(venue);
  await venue.pressSequentially("river");
  const matches = page.getByRole("listbox").getByRole("option");
  await expect(matches).toHaveCount(3);
  await expectOver(matches);
});

test("at the foot of the page the button stands clear of the footer's words", async ({ page, isMobile }) => {
  const { corner } = chatOn(page);
  await page.goto("/about");
  await expect(corner).toBeVisible();
  for (const width of isMobile ? [320, 390, 768] : [1024, 1280, 1536, 1600, 1663, 1664, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    const button = await edges(corner);
    const under = await page.getByRole("contentinfo").evaluate((footer, b) => {
      const words: string[] = [];
      const texts = document.createTreeWalker(footer, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(texts.currentNode);
        for (const r of range.getClientRects())
          if (r.right > b.left && r.left < b.right && r.bottom > b.top && r.top < b.bottom) words.push(texts.currentNode.textContent!);
      }
      return words;
    }, button);
    expect(under, `${width} wide`).toEqual([]);
  }
});

test("a printed page has neither the button nor the chat", async ({ page }) => {
  const { panel, minimize, corner } = chatOn(page);
  await page.goto("/about");
  await openChat(page);
  await page.emulateMedia({ media: "print" });
  await expect(panel).toBeHidden();
  await page.emulateMedia({ media: "screen" });
  await minimize.click();
  await expect(corner).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(corner).toBeHidden();
  await page.goto("/faq");
  await expect(page.getByRole("heading", { name: "Common questions", level: 1 })).toBeVisible();
  await expect(chatOn(page).log).toBeHidden();
});

test.describe("with no JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("there's no button that would do nothing", async ({ page }) => {
    await page.goto("/about");
    await expect(page.locator("[data-chat-corner]")).toBeAttached();
    await expect(page.locator("[data-chat-corner] button")).toBeHidden();
  });
});
