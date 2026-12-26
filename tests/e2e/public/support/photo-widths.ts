import { expect, type Locator } from "@playwright/test";

// Each photo is asked for at the width it's drawn at or more, and at no more
// than `most` times it. The width asked for is the one its `sizes` gives for the
// screen and the font size as they are. `where` names the page and the screen in
// a failure.
export async function expectAskedAsDrawn(photos: Locator, where: string, most: number) {
  const read = await photos.evaluateAll((all) => {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    return (all as HTMLImageElement[]).map((img) => {
      // The first size whose screen is this one, or the last, which names none.
      const sizes = img.sizes.split(", ");
      const size = sizes.find((each) => each.startsWith("(") && matchMedia(each.slice(0, each.lastIndexOf(")") + 1)).matches) ?? sizes.at(-1)!;
      const amount = parseFloat(size.split(" ").at(-1)!);
      return {
        name: img.closest("a, button")!.textContent,
        pixels: size.endsWith("vw") ? (amount / 100) * innerWidth : size.endsWith("rem") ? amount * rem : amount,
        drawn: img.parentElement!.clientWidth,
      };
    });
  });
  expect(read.length, where).toBeGreaterThan(0);
  for (const { name, pixels, drawn } of read) {
    const what = `${name} on ${where}: drawn at ${drawn}`;
    expect(pixels, what).toBeGreaterThanOrEqual(drawn);
    expect(pixels, what).toBeLessThanOrEqual(drawn * most);
  }
}
