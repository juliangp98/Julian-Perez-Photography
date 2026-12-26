// A gallery's photos: which ones its page shows, and where each of them
// stands. Both are worked out on the server and handed to the page as they are,
// so nothing is measured in the browser and nothing moves as photos arrive.
// Pure, and it imports by relative path only, so a spec reads it without the
// site.

import { shownFilms } from "./film-view";
import type { PortfolioCategory, PortfolioImage } from "./types";

// ── Which photos ──

// The file a photo comes from. How it's cropped and sized follows the "?", so
// one photo cropped two ways has two addresses and one file.
const fileOf = ({ src }: PortfolioImage) => src.split("?")[0];

// The photos a gallery's page shows: its own, in Studio's order, with the cover
// first when it isn't one of them. A page that shows films and has no photos
// keeps its cover for its card, where it wouldn't stand over the films as one
// big photo.
export function galleryPhotos({
  images,
  coverPhoto,
  videos,
}: Pick<PortfolioCategory, "images" | "coverPhoto" | "videos">): PortfolioImage[] {
  if (!coverPhoto || images.some((photo) => fileOf(photo) === fileOf(coverPhoto))) return images;
  return !images.length && shownFilms(videos).length ? images : [coverPhoto, ...images];
}

// ── Where each one stands ──

// From 640px up, `photos` in the gallery's own order. On a phone they stand in
// one column, each at its `shape`, its width over its height.
//
// Up to three share a row of one height, each as wide as its `grow` among the
// others', in a row no wider than `maxWidth` in pixels. Four or more stand in
// `two` columns, and in `three` from 1024px.
export type PhotoLayout =
  | { kind: "row"; maxWidth: number; photos: { shape: number; grow: number; sizes: string }[] }
  | { kind: "columns"; two: Columns; three: Columns; photos: { shape: number; sizes: string; two: Place; three: Place }[] };

// The block the columns stand in: its height, as so many times its width, and
// the width of every photo in it, in percent of its own.
type Columns = { height: number; photoWidth: number };

// A photo's corner in that block, in percent of the block's width and height.
type Place = { left: number; top: number };

export function photoLayout(photos: Pick<PortfolioImage, "width" | "height">[]): PhotoLayout {
  const shapes = photos.map(shapeOf);
  if (shapes.length < 4) return inRow(shapes);
  // The space between photos is a share of the width, not so many pixels, so
  // which column is shortest is the same on every screen. It comes to 15 to
  // 24px between two columns, and 16 to 20 between three.
  const two = inColumns(shapes, 2, 1 / 40);
  const three = inColumns(shapes, 3, 1 / 60);
  return {
    kind: "columns",
    two: two.block,
    three: three.block,
    photos: shapes.map((shape, i) => ({ shape, sizes: COLUMN_SIZES, two: two.places[i], three: three.places[i] })),
  };
}

const fourPlaces = (n: number) => Math.round(n * 10_000) / 10_000;
const percent = (share: number) => fourPlaces(share * 100);

// A photo that doesn't say its size is taken as 3:2.
const shapeOf = ({ width, height }: Pick<PortfolioImage, "width" | "height">) =>
  width > 0 && height > 0 ? fourPlaces(width / height) : 1.5;

// The most a page's column holds, on a screen of 1280px and up, and what a
// narrower screen keeps at its sides at the most (pageBox in page-spacing.ts).
const PAGE_WIDTH = 1200;
const PAGE_SIDES = 80;

// In a `sizes`, the layout's switches are in rem, as Tailwind's sm, lg and xl
// are, so both grow with the browser's font size. A width the page's column sets
// grows with it too, and one a row's height sets is in pixels.

// How tall a row may be, and the space between its photos, in pixels.
const ROW_HEIGHT = 640;
const ROW_GAP = 20;

function inRow(shapes: number[]): PhotoLayout {
  const total = shapes.reduce((sum, shape) => sum + shape, 0);
  const gaps = ROW_GAP * Math.max(shapes.length - 1, 0);
  const maxWidth = fourPlaces(ROW_HEIGHT * total + gaps);
  const widest = Math.min(maxWidth, PAGE_WIDTH);
  // The screen from which the row is as wide as it gets.
  const from = Math.ceil(widest) + PAGE_SIDES;
  return {
    kind: "row",
    maxWidth,
    photos: shapes.map((shape) => {
      const share = shape / total;
      const most = Math.ceil((widest - gaps) * share);
      const full = maxWidth > PAGE_WIDTH ? `(min-width: 80rem) ${most / 16}rem` : `(min-width: 40rem) and (min-width: ${from}px) ${most}px`;
      return {
        shape,
        // Whole numbers: shares that add up to less than 1 wouldn't fill the row.
        grow: Math.round(shape * 10_000),
        // Whole `vw` and no calc(), the only kind next/image reads.
        sizes: `${full}, (min-width: 40rem) ${Math.ceil(100 * share)}vw, 100vw`,
      };
    }),
  };
}

const COLUMN_SIZES = "(min-width: 80rem) 24.2rem, (min-width: 64rem) 33vw, (min-width: 40rem) 50vw, 100vw";

// Columns that end this close to each other are level, half a pixel at the
// widest: exports of one shape differ by that much, and the photo after them
// belongs on the left.
const LEVEL = 0.0005;

// Each photo under the shortest column so far, the leftmost of them when some
// are level. So none starts above the one before it, and the columns end within
// one photo of each other. Worked out with the block's width as 1.
function inColumns(shapes: number[], count: number, gap: number): { block: Columns; places: Place[] } {
  const width = (1 - gap * (count - 1)) / count;
  // Where the next photo in each column would start.
  const next = Array<number>(count).fill(0);
  const corners = shapes.map((shape) => {
    const shortest = Math.min(...next);
    const column = next.findIndex((top) => top <= shortest + LEVEL);
    const top = next[column];
    next[column] += width / shape + gap;
    return { left: column * (width + gap), top };
  });
  const height = Math.max(...next) - gap;
  return {
    block: { height: fourPlaces(height), photoWidth: percent(width) },
    places: corners.map(({ left, top }) => ({ left: percent(left), top: percent(top / height) })),
  };
}
