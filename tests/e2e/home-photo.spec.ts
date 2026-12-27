import { test, expect } from "@playwright/test";
import { homePhotoHeight, homePhotoPosition, homePhotoSizes } from "../../src/lib/home-photo";

// The photo at the top of Home, worked out without a page: which file a screen
// asks for, against how wide the photo is really drawn there, and where its
// focus circle comes to. public/home.spec.ts looks at the page.

const SHAPES = {
  "3 to 2": { width: 2400, height: 1600 },
  "2 to 3": { width: 1600, height: 2400 },
  square: { width: 2000, height: 2000 },
  "3 to 1": { width: 3000, height: 1000 },
};

// A window, and the visitor's text size, which 40rem goes by.
const SCREENS = [
  [320, 640, 16],
  [375, 553, 16],
  [390, 844, 16],
  [568, 320, 16],
  [844, 390, 16],
  [768, 1024, 16],
  [1000, 800, 32],
  [1280, 720, 16],
  [1440, 789, 16],
  [2560, 1300, 16],
];

// How tall the photo stands, read from the classes that set it.
function tallOn(screen: number, window: number, rem: number): number {
  const heights = /^h-\[clamp\((\d+)px,calc\(100svh-(\d+)px\),(\d+)px\)\] sm:h-\[clamp\((\d+)px,calc\(100svh-(\d+)px\),(\d+)px\)\]$/;
  const [phone, wide] = [[1, 2, 3], [4, 5, 6]].map((of) => of.map((i) => Number(heights.exec(homePhotoHeight)![i])));
  const [least, room, most] = screen < 40 * rem ? phone : wide;
  return Math.max(least, Math.min(window - room, most));
}

// The width a `sizes` asks for: its first line that fits.
function asked(sizes: string, screen: number, rem: number): number {
  const pixels = (length: string) => parseFloat(length) * (length.endsWith("vw") ? screen / 100 : length.endsWith("rem") ? rem : 1);
  const line = sizes.split(", ").find((each) => screen >= pixels(/min-width: ([^)]+)/.exec(each)?.[1] ?? "0px"))!;
  return pixels(line.split(" ").at(-1)!);
}

test("it's asked for at the width it's drawn or a little more, whatever its shape and the screen's", () => {
  for (const [shape, photo] of Object.entries(SHAPES)) {
    for (const [screen, window, rem] of SCREENS) {
      const drawn = Math.max(screen, (tallOn(screen, window, rem) * photo.width) / photo.height);
      const what = `${shape} at ${screen} by ${window}, ${rem}px text`;
      const width = asked(homePhotoSizes(photo), screen, rem);
      expect(width, what).toBeGreaterThanOrEqual(drawn);
      // The sizes go by the tallest it stands, so a low window is asked for more
      // than it draws: the most with a very wide photo on a phone held sideways.
      expect(width, what).toBeLessThanOrEqual(drawn * (shape === "3 to 1" && window < 400 ? 2.7 : 1.6));
    }
  }
  // A phone's own width would be a third of what a wide photo needs there.
  expect(asked(homePhotoSizes(SHAPES["3 to 2"]), 390, 16)).toBe(900);
});

test("its focus stands clear of the menu, and the photo's edges stay out of sight", () => {
  expect(homePhotoPosition("60% 40%")).toBe("60% clamp(100%, calc(40% + var(--menu) * 0.6), 0%)");
  expect(homePhotoPosition(undefined)).toBeUndefined();

  // Where a point of a photo 853px tall comes to in a box of 550, under a menu
  // of 72.
  const [tall, box, menu] = [853, 550, 72];
  for (const down of [5, 10, 50, 95]) {
    const [, least, at, above, most] = /^30% clamp\(([\d.]+)%, calc\(([\d.]+)% \+ var\(--menu\) \* ([\d.]+)\), ([\d.]+)%\)$/.exec(homePhotoPosition(`30% ${down}%`)!)!.map(Number);
    // A photo taller than its box has less than nothing to spare.
    const share = (percent: number) => (percent / 100) * (box - tall);
    const top = Math.max(share(least), Math.min(share(at) + menu * above, share(most)));
    expect(top, `${down}% down`).toBeLessThanOrEqual(0);
    expect(top + tall, `${down}% down`).toBeGreaterThanOrEqual(box);
    // One this near the top can only come as far down as the photo's edge lets it.
    const point = top + (tall * down) / 100;
    expect(point, `${down}% down`).toBeCloseTo(Math.min(menu + ((box - menu) * down) / 100, (tall * down) / 100), 5);
    if (down >= 10) expect(point, `${down}% down`).toBeGreaterThan(menu);
  }
});
