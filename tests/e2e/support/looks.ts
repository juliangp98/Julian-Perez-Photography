import { expect, type Locator } from "@playwright/test";

// How a button is drawn, read from the page as it's shown:
//
//   filled     on the ground of a button that sends or pays, or of a choice
//              that's on
//   outlined   edged in bronze, with no fill of its own: the main action
//   faint      a thin edge, with no fill of its own: a choice that's off
//   words      neither a ground nor an edge
//
// Held against the site's own color names, so a color that's changed in
// globals.css needs no change here.
export type Look = "filled" | "outlined" | "faint" | "words" | "something else";

export const lookOf = (button: Locator): Promise<Look> =>
  button.evaluate((el) => {
    const swatch = document.body.appendChild(document.createElement("p"));
    const color = (name: string, part: "backgroundColor" | "borderTopColor") => {
      swatch.className = name;
      return getComputedStyle(swatch)[part];
    };
    const send = color("bg-send", "backgroundColor");
    const page = color("bg-background", "backgroundColor");
    const halfPage = color("not-hover:bg-background/50", "backgroundColor");
    const accent = color("border-accent", "borderTopColor");
    const rule = color("border-rule", "borderTopColor");
    swatch.remove();
    const { backgroundColor, borderTopColor, borderTopWidth } = getComputedStyle(el);
    if (backgroundColor === send) return "filled";
    const bare = backgroundColor === "rgba(0, 0, 0, 0)";
    if (parseFloat(borderTopWidth) === 0) return bare ? "words" : "something else";
    // Floating over the page, an outline has the page's color behind it, and in
    // the menu half of it.
    if (!bare && backgroundColor !== page && backgroundColor !== halfPage) return "something else";
    return borderTopColor === accent ? "outlined" : borderTopColor === rule ? "faint" : "something else";
  });

// A color takes a moment to change after a press, so it's read until it has.
export const expectLook = (button: Locator, look: Look, message?: string) =>
  expect.poll(() => lookOf(button), { message }).toBe(look);

// Every link and button that shows in a box, in order, with its look.
export async function looksIn(box: Locator): Promise<[name: string, look: Look][]> {
  const found: [string, Look][] = [];
  for (const button of await box.locator("a:visible, button:visible").all()) {
    found.push([(await button.innerText()).trim(), await lookOf(button)]);
  }
  return found;
}

// Room for a finger: 44px, the least a button stands.
export async function expectTall(button: Locator, message?: string) {
  expect(Math.round((await button.boundingBox())!.height), message).toBeGreaterThanOrEqual(44);
}

// Nothing lies over it, from one end to the other, so a press lands on it.
export async function expectOnTop(button: Locator, message?: string) {
  const covered = await button.evaluate((el) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    return [0.04, 0.5, 0.96].filter((x) => !el.contains(document.elementFromPoint(left + width * x, top + height / 2)));
  });
  expect(covered, message).toEqual([]);
}
