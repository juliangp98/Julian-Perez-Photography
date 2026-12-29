// The shape of a full page after the shoot plan's words: upright or wide, with
// the frame its map stands in, under up to four lines of words, measured from
// the page's lower left corner, in points. The document leaves the frame empty
// for another PDF's page, and drawSheets (./files.ts) fills it, so both go by
// these. After those come the small pictures, six to a page. Pure.

export type SheetShape = "upright" | "wide";

export const FRAMES: Record<SheetShape, { page: [number, number]; frame: { x: number; y: number; width: number; height: number } }> = {
  upright: { page: [612, 792], frame: { x: 36, y: 50, width: 540, height: 632 } },
  wide: { page: [792, 612], frame: { x: 36, y: 50, width: 720, height: 452 } },
};

export const sheetShape = ({ width, height }: { width: number; height: number }): SheetShape => (width > height ? "wide" : "upright");

const TO_A_PAGE = 6;

// Groups of pictures as pages of at most six, each group from a page of its
// own, numbered on through its pages.
export function picturePages<P>(groups: readonly { name: string; pictures: readonly P[] }[]): { name: string; first: number; pictures: P[] }[] {
  return groups.flatMap(({ name, pictures }) =>
    Array.from({ length: Math.ceil(pictures.length / TO_A_PAGE) }, (_, i) => ({
      name,
      first: i * TO_A_PAGE + 1,
      pictures: pictures.slice(i * TO_A_PAGE, (i + 1) * TO_A_PAGE),
    })),
  );
}
