import type { JSHandle, Locator, Page } from "@playwright/test";

type Box = { x: number; y: number; width: number; height: number };

// A part of the window as the browser really paints it, one pixel to a CSS one,
// on a canvas in the page.
export async function painted(page: Page, clip: Box): Promise<JSHandle<OffscreenCanvasRenderingContext2D>> {
  const picture = await page.screenshot({ clip, scale: "css" });
  return page.evaluateHandle(async (png) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const on = new OffscreenCanvas(image.width, image.height).getContext("2d", { willReadFrequently: true })!;
    on.drawImage(image, 0, 0);
    return on;
  }, picture.toString("base64"));
}

export type Reading = { word: string; contrast: number };

// How clearly each of these stands out from what's behind it, at the one pixel
// of its words' box where it's least clear: 4.5 is what small words need. It's
// read from the paint, so a photo, a blur and a mask all count, where a scan
// reads styles and can't tell. The words themselves aren't in that paint, so it
// refuses any that something lies over, or that aren't wholly in the window.
// They stay clear afterwards.
export async function readContrast(words: Locator): Promise<Reading[]> {
  const page = words.page();
  const found = await words.evaluateAll(async (all) => {
    // What lets a press through can still be painted over the words, so for the
    // look below nothing does.
    const pressable = document.createElement("style");
    pressable.textContent = "* { pointer-events: auto !important; }";
    document.head.append(pressable);
    const read = (all as HTMLElement[]).map((el) => {
      // The words' own box, not the link's or the button's.
      const range = document.createRange();
      range.selectNodeContents(el);
      const { left, top, right, bottom } = range.getBoundingClientRect();
      const [x, y] = [Math.floor(left), Math.floor(top)];
      // Each line of them, just inside its corners and at its middle.
      const covered = [...range.getClientRects()]
        .filter((line) => line.width > 2)
        .flatMap((line) => [
          [line.left + 1, line.top + 1],
          [line.right - 1, line.top + 1],
          [line.left + 1, line.bottom - 1],
          [line.right - 1, line.bottom - 1],
          [line.left + line.width / 2, line.top + line.height / 2],
        ])
        .some(([x, y]) => {
          const on = document.elementFromPoint(x, y);
          return !on || !(el.contains(on) || on.contains(el));
        });
      return {
        word: el.textContent!.trim(),
        color: getComputedStyle(el).color,
        box: { x, y, width: Math.ceil(right) - x, height: Math.ceil(bottom) - y },
        covered,
      };
    });
    pressable.remove();
    for (const el of all as HTMLElement[]) {
      // Clear and not hidden, so nothing moves and what they stand on stays.
      el.style.transition = "none";
      el.style.webkitTextFillColor = "transparent";
    }
    // Any style just set is painted by the second frame, even one that moves
    // for a hundredth of a millisecond.
    await new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted)));
    return read;
  });
  if (!found.length) throw new Error("There are no words to read.");
  const { width, height } = page.viewportSize()!;
  for (const { word, box, covered } of found) {
    const inside = box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height;
    if (!inside) throw new Error(`"${word}" isn't wholly in the window.`);
    if (covered) throw new Error(`Something lies over "${word}".`);
  }

  const top = Math.min(...found.map(({ box }) => box.y));
  const foot = Math.max(...found.map(({ box }) => box.y + box.height));
  const strip = await painted(page, { x: 0, y: top, width, height: foot - top });
  const readings = await strip.evaluate(
    (on, { found, top }) => {
      const light = (pixels: Uint8ClampedArray, at: number) =>
        [0.2126, 0.7152, 0.0722].reduce((sum, share, i) => {
          const part = pixels[at + i] / 255;
          return sum + share * (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4);
        }, 0.05);
      return found.map(({ word, color, box }) => {
        const area = [box.x, box.y - top, box.width, box.height] as const;
        const ground = on.getImageData(...area).data;
        // The words' color laid over the same ground, since it may be see-through.
        on.fillStyle = color;
        on.fillRect(...area);
        const ink = on.getImageData(...area).data;
        let contrast = Infinity;
        for (let at = 0; at < ground.length; at += 4) {
          const [behind, word] = [light(ground, at), light(ink, at)];
          contrast = Math.min(contrast, Math.max(behind, word) / Math.min(behind, word));
        }
        return { word, contrast };
      });
    },
    { found, top },
  );
  await strip.dispose();
  return readings;
}

// Those too faint to read, each with where it was read and its contrast.
export const tooFaint = async (words: Locator, where: string) =>
  (await readContrast(words))
    .filter(({ contrast }) => contrast < 4.5)
    .map(({ word, contrast }) => `${word}, ${where}: ${contrast.toFixed(2)} to 1`);
