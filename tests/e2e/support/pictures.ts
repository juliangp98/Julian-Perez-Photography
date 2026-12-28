import { readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { PHONE } from "./phone";

// The before and after pictures (npm run pictures): the pages they cover, and
// how each is taken.

export const PICTURE_SIZES = { desktop: { width: 1280, height: 900 }, phone: PHONE } as const;
export type PictureSize = keyof typeof PICTURE_SIZES;

// The set a run is taking ("before" or "after"), or none in any other run.
export const pictureSet = () => process.env.PICTURES || undefined;

const ROOT = join(__dirname, "../../..");

// Every page.tsx in src/app is in one of these three lists. A public page is
// pictured by public/pictures.spec.ts, a signed-in one by pictures.spec.ts.
export const PUBLIC_ROUTES = [
  "/",
  "/about",
  "/admin",
  "/book",
  "/client",
  "/faq",
  "/inquire",
  "/journal",
  "/journal/[slug]",
  "/portal",
  "/portfolio",
  "/portfolio/[category]",
  "/questionnaire",
  "/questionnaire/[service]",
  "/services",
  "/services/[category]",
];
export const SIGNED_IN_ROUTES = [
  "/admin/content",
  "/admin/links",
  "/admin/projects",
  "/admin/projects/[id]",
  "/admin/projects/[id]/client",
  "/portal/bookings/[id]",
  "/portal/dashboard",
  "/portal/projects/[id]",
];
export const NOT_PICTURED: Record<string, string> = {
  "/admin/[...missing]": "The hub's missing page, the same at every address (public/area-frame.spec.ts).",
  "/portal/[...missing]": "The portal's, likewise.",
  "/studio/[[...tool]]": "Sanity's own editor, which needs a Sanity sign-in.",
};

// The route of each page.tsx under src/app, route groups left out.
export function appRoutes(): string[] {
  const app = join(ROOT, "src/app");
  return readdirSync(app, { recursive: true, encoding: "utf8" })
    .map((file) => join(app, file))
    .filter((file) => file.endsWith(`${sep}page.tsx`))
    .map((file) => {
      const parts = relative(app, file).split(sep).slice(0, -1);
      return `/${parts.filter((part) => !part.startsWith("(")).join("/")}`;
    });
}

// Whether an address is one of a route's, a [part] standing for any one segment.
export const onRoute = (route: string, path: string) =>
  new RegExp(`^${route.replace(/\[[^\]]+\]/g, "[^/]+")}$`).test(path.split(/[?#]/)[0]);

// Covers what reads differently on another day or another run: dates, times,
// "3 days ago" and the stamped addresses of test people. The words stay where
// they are, painted over, so nothing moves.
async function coverWhatChanges(page: Page) {
  await page.evaluate(() => {
    const month =
      "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
    const weekday = "(?:(?:Mon|Tue|Tues|Wed|Thu|Thur|Fri|Sat|Sun)(?:[a-z]*day)?,? )";
    const changing = new RegExp(
      [
        `\\b${weekday}?${month}\\.? \\d{1,2}(?:, \\d{4})?(?:,? (?:at )?\\d{1,2}:\\d{2}\\s?[AP]M)?\\b`,
        `\\b${month} \\d{4}\\b`,
        "\\b\\d{4}-\\d{2}-\\d{2}\\b",
        "\\b\\d{1,2}/\\d{1,2}/\\d{2,4}\\b",
        "\\b\\d{1,2}:\\d{2}\\s?[AP]M\\b",
        "\\b(?:today|yesterday|tomorrow)\\b",
        "\\b\\d+ (?:day|week|month|year)s? (?:ago|away|left)\\b",
        "\\bin \\d+ (?:day|week|month|year)s?\\b",
        "e2e-[\\w-]*\\d{10,}[\\w-]*@[\\w.-]+",
      ].join("|"),
      "g",
    );
    const paint = "background:#c4c4c4;color:transparent";

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const found: Text[] = [];
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const parent = node.parentElement;
      if (!(parent instanceof HTMLElement) || parent.closest("script, style, select, textarea")) continue;
      if (node.data.match(changing)) found.push(node);
    }
    for (const node of found) {
      const pieces = document.createDocumentFragment();
      let done = 0;
      for (const hit of node.data.matchAll(changing)) {
        const cover = document.createElement("span");
        cover.style.cssText = paint;
        cover.textContent = hit[0];
        pieces.append(node.data.slice(done, hit.index), cover);
        done = hit.index + hit[0].length;
      }
      pieces.append(node.data.slice(done));
      node.replaceWith(pieces);
    }

    // A box's value isn't text on the page, so the box itself is painted.
    for (const box of document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
      "input, select, textarea",
    )) {
      const shown = box instanceof HTMLSelectElement ? (box.selectedOptions[0]?.text ?? "") : box.value;
      if (shown.match(changing) || box.type === "date") box.style.cssText += `;${paint}`;
    }
  });
}

// Scrolls the whole page so what loads on sight does, and waits for it.
async function loadEverything(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.evaluate(async () => {
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    for (let y = 0; y < document.documentElement.scrollHeight; y += window.innerHeight) {
      window.scrollTo(0, y);
      await pause(50);
    }
    window.scrollTo(0, 0);
    await document.fonts.ready;
    const pictures = [...document.images].map((img) => {
      img.loading = "eager";
      if (img.complete) return undefined;
      return new Promise((resolve) => {
        img.addEventListener("load", resolve, { once: true });
        img.addEventListener("error", resolve, { once: true });
      });
    });
    await Promise.race([Promise.all(pictures), pause(5_000)]);
  });
}

// Takes the page as it is, into .pictures/<set>/<area>/<name>-<size>.png: full
// length, or from `from` down and no taller than `tallest`.
export async function takePicture(
  page: Page,
  area: string,
  name: string,
  size: PictureSize,
  { from, tallest = Infinity }: { from?: Locator; tallest?: number } = {},
) {
  const set = pictureSet();
  if (!set) throw new Error("PICTURES names no set of pictures.");
  await loadEverything(page);
  await coverWhatChanges(page);
  // The page is at its top here, so what's on it is where the picture has it.
  const top = Math.floor((await from?.boundingBox())?.y ?? 0);
  const left = (await page.evaluate(() => document.documentElement.scrollHeight)) - top;
  await page.screenshot({
    path: join(ROOT, ".pictures", set, area, `${name}-${size}.png`),
    fullPage: true,
    ...((top > 0 || left > tallest) && {
      clip: { x: 0, y: top, width: PICTURE_SIZES[size].width, height: Math.min(left, tallest) },
    }),
    animations: "disabled",
    caret: "hide",
    scale: "css",
  });
}
