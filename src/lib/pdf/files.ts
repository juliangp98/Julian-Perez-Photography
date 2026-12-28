// A file from a project, opened so a plan can hold it (the shoot plan's maps
// and pictures). What it is comes from its first bytes, never from its name. A
// picture is redrawn: the right way up, on light grey where it's see-through,
// with nothing of what a phone hides in it. From another PDF only what's on a
// page comes over, its drawing and the marks made on it: no link, script,
// attached file or form button. Server-only.

import "server-only";
import { PDFDocument, PDFArray, PDFDict, PDFName, PDFNumber, PDFRef, PDFStream, type PDFPage } from "@cantoo/pdf-lib";
import {
  concatTransformationMatrix,
  drawObject,
  popGraphicsState,
  pushGraphicsState,
  type TransformationMatrix,
} from "@cantoo/pdf-lib";
import sharp from "sharp";

export type FileKind = "jpeg" | "png" | "webp" | "gif" | "heic" | "pdf";

// iPhone photos and what else the HEIC reader opens, by the brand in the file.
const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "mif1", "msf1"]);

const ascii = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));

export function fileKind(bytes: Uint8Array): FileKind | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (ascii(bytes, 0, 8) === "\x89PNG\r\n\x1a\n") return "png";
  if (/^GIF8[79]a$/.test(ascii(bytes, 0, 6))) return "gif";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "webp";
  if (ascii(bytes, 4, 8) === "ftyp" && HEIC_BRANDS.has(ascii(bytes, 8, 12))) return "heic";
  // A PDF may start with a few bytes of something else.
  if (ascii(bytes, 0, 1024).includes("%PDF-")) return "pdf";
  return null;
}

// ── Pictures ──

// The most a picture may hold: a phone's largest is 48 million.
export const MOST_PIXELS = 60_000_000;
// See-through parts, so a white logo still shows.
const GROUND = "#e4e4e4";

// Nothing of a picture stays in the server's memory once it's drawn.
sharp.cache(false);

export type Picture = { jpeg: Buffer; width: number; height: number };

// A picture as a JPEG no longer than `edge` on its longer side. Throws when it
// can't be read, or says it's larger than MOST_PIXELS.
export async function redrawPicture(bytes: Uint8Array, kind: Exclude<FileKind, "pdf">, edge: number): Promise<Picture> {
  const image = kind === "heic" ? await openHeic(bytes) : sharp(bytes, { limitInputPixels: MOST_PIXELS, pages: 1 }).autoOrient();
  const { data, info } = await image
    .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
    .flatten({ background: GROUND })
    .jpeg({ quality: 82 })
    .toBuffer({ resolveWithObject: true });
  return { jpeg: data, width: info.width, height: info.height };
}

// The reader turns a HEIC the right way up itself.
async function openHeic(bytes: Uint8Array) {
  const { all } = await import("heic-decode");
  const images = await all({ buffer: bytes });
  try {
    const [first] = images;
    if (first.width * first.height > MOST_PIXELS) throw new Error("The picture is too large to open.");
    const { data, width, height } = await first.decode();
    return sharp(data, { raw: { width, height, channels: 4 }, limitInputPixels: MOST_PIXELS });
  } finally {
    images.dispose();
  }
}

// ── Another PDF's pages ──

// A page's size as it's read, in points: turned and cropped as it asks.
export type SheetSize = { width: number; height: number };
export type OpenedPdf = { sheets: SheetSize[]; document: PDFDocument };

export async function openPdf(bytes: Uint8Array): Promise<OpenedPdf> {
  // Throws on a locked one.
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  return { document, sheets: document.getPages().map((page) => shownSize(page)) };
}

const turnOf = (page: PDFPage) => ((page.getRotation().angle % 360) + 360) % 360;

// The part of a page that's shown: its crop, inside the page itself.
function shownBox(page: PDFPage) {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const left = Math.max(media.x, crop.x);
  const bottom = Math.max(media.y, crop.y);
  const right = Math.min(media.x + media.width, crop.x + crop.width);
  const top = Math.min(media.y + media.height, crop.y + crop.height);
  return right > left && top > bottom
    ? { left, bottom, right, top }
    : { left: media.x, bottom: media.y, right: media.x + media.width, top: media.y + media.height };
}

// A page may count in larger steps than a point, as a wall-sized drawing does.
const unitOf = (page: PDFPage) => page.node.lookupMaybe(PDFName.of("UserUnit"), PDFNumber)?.asNumber() ?? 1;

function shownSize(page: PDFPage): SheetSize {
  const { left, bottom, right, top } = shownBox(page);
  const [width, height] = [(right - left) * unitOf(page), (top - bottom) * unitOf(page)];
  return turnOf(page) % 180 ? { width: height, height: width } : { width, height };
}

// What puts a page's shown part upright with its lower left corner at 0, 0.
function upright(page: PDFPage): TransformationMatrix {
  const { left, bottom, right, top } = shownBox(page);
  switch (turnOf(page)) {
    case 90:
      return [0, -1, 1, 0, -bottom, right];
    case 180:
      return [-1, 0, 0, -1, right, top];
    case 270:
      return [0, 1, -1, 0, top, -left];
    default:
      return [1, 0, 0, 1, -left, -bottom];
  }
}

export type Frame = { page: number; x: number; y: number; width: number; height: number };

// Draws pages of opened PDFs into a plan's empty frames, each as large as its
// frame lets it be and in the middle of it. A frame is measured from its page's
// lower left corner, in points.
export async function drawSheets(
  plan: Uint8Array,
  sheets: readonly { from: OpenedPdf; sheet: number; into: Frame }[],
): Promise<Uint8Array> {
  const document = await PDFDocument.load(plan, { updateMetadata: false });
  for (const { from, sheet, into } of sheets) {
    const source = from.document.getPage(sheet);
    printMarks(source);
    const drawing = await document.embedPage(source, shownBox(source), upright(source));
    const { left, bottom, right, top } = shownBox(source);
    const [width, height] = turnOf(source) % 180 ? [top - bottom, right - left] : [right - left, top - bottom];
    const scale = Math.min(into.width / width, into.height / height);
    document.getPage(into.page).drawPage(drawing, {
      x: into.x + (into.width - width * scale) / 2,
      y: into.y + (into.height - height * scale) / 2,
      xScale: scale,
      yScale: scale,
    });
  }
  return document.save();
}

// Marks on a page that aren't something to read: a link's box, a note's window,
// a button.
const UNDRAWN = new Set(["Link", "Popup"]);
const HIDDEN = 2;
const NO_VIEW = 32;
const PUSH_BUTTON = 1 << 16;

// Makes what was written over a page part of the page itself (a circle drawn on
// a phone, a filled-in box), since only a page's own drawing comes over. Each
// mark carries how it looks, drawn to fit its place on the page.
function printMarks(page: PDFPage) {
  const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
  if (!annots) return;
  const context = page.doc.context;
  const start = context.register(context.contentStream([pushGraphicsState()]));
  const end = context.register(context.contentStream([popGraphicsState()]));
  page.node.wrapContentStreams(start, end);
  for (let i = 0; i < annots.size(); i++) {
    const mark = annots.lookupMaybe(i, PDFDict);
    if (!mark || UNDRAWN.has(mark.lookupMaybe(PDFName.of("Subtype"), PDFName)?.decodeText() ?? "")) continue;
    const number = (key: string) => mark.lookupMaybe(PDFName.of(key), PDFNumber)?.asNumber() ?? 0;
    if (number("F") & (HIDDEN | NO_VIEW)) continue;
    if (mark.lookupMaybe(PDFName.of("FT"), PDFName)?.decodeText() === "Btn" && number("Ff") & PUSH_BUTTON) continue;
    const look = lookOf(mark);
    const rect = mark.lookupMaybe(PDFName.of("Rect"), PDFArray)?.asRectangle();
    if (!look || !rect) continue;
    const drawn = context.lookup(look, PDFStream).dict;
    const box = drawn.lookupMaybe(PDFName.of("BBox"), PDFArray)?.asRectangle();
    if (!box) continue;
    const numbers = drawn.lookupMaybe(PDFName.of("Matrix"), PDFArray)?.asArray() ?? [];
    const [a, b, c, d, e, f] = numbers.length === 6 ? numbers.map((n) => (n as PDFNumber).asNumber()) : [1, 0, 0, 1, 0, 0];
    const corners = [
      [box.x, box.y],
      [box.x + box.width, box.y],
      [box.x, box.y + box.height],
      [box.x + box.width, box.y + box.height],
    ].map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
    const xs = corners.map(([x]) => x);
    const ys = corners.map(([, y]) => y);
    const [x0, y0, wide, tall] = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
    if (!wide || !tall) continue;
    const [sx, sy] = [rect.width / wide, rect.height / tall];
    page.pushOperators(
      pushGraphicsState(),
      concatTransformationMatrix(sx, 0, 0, sy, rect.x - x0 * sx, rect.y - y0 * sy),
      drawObject(page.node.newXObject("Mark", look)),
      popGraphicsState(),
    );
  }
  page.node.delete(PDFName.of("Annots"));
}

// The drawing a mark carries for the page as it's read, in the state it's in: a
// ticked box has one for on and one for off.
function lookOf(mark: PDFDict): PDFRef | undefined {
  const looks = mark.lookupMaybe(PDFName.of("AP"), PDFDict);
  const normal = looks?.get(PDFName.of("N"));
  if (!looks || !normal) return undefined;
  const states = looks.lookup(PDFName.of("N"));
  if (states instanceof PDFStream) return normal instanceof PDFRef ? normal : undefined;
  if (!(states instanceof PDFDict)) return undefined;
  const state = states.get(mark.lookupMaybe(PDFName.of("AS"), PDFName) ?? PDFName.of("Off"));
  return state instanceof PDFRef ? state : undefined;
}
