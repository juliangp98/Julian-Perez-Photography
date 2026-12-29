// A file from a project, opened so a plan can hold it (the shoot plan's maps
// and pictures). What it is comes from its first bytes, never from its name. A
// picture is redrawn: the right way up, on light grey where it's see-through,
// with nothing of what a phone hides in it. From another PDF only what's on a
// page comes over, its drawing and the marks made on it: no link, script,
// attached file or form button. Server-only.

import "server-only";
import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFStream,
  concatTransformationMatrix,
  drawObject,
  popGraphicsState,
  pushGraphicsState,
  type PDFEmbeddedPage,
  type PDFPage,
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
const MOST_PIXELS = 60_000_000;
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

// Opens a PDF and tries its first `most` pages, the ones a plan will draw, on a
// blank one. Throws on a locked one, or when one of those pages can't be taken,
// so a page that's no good is known before the plan makes room for it.
export async function openPdf(bytes: Uint8Array, most: number): Promise<OpenedPdf> {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  if (!document.getPageCount()) throw new Error("The PDF has no pages.");
  markHiddenLayers(document);
  const trial = await PDFDocument.create();
  const pages = document.getPages();
  for (const page of pages.slice(0, most)) await take(page, trial);
  await trial.flush();
  return { document, sheets: pages.map(shownSize) };
}

// A page's drawing with the marks made on it, for `into` to draw. None for a
// blank page.
async function take(page: PDFPage, into: PDFDocument): Promise<PDFEmbeddedPage | undefined> {
  printMarks(page);
  return page.node.Contents() ? into.embedPage(page, shownBox(page), upright(page)) : undefined;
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

// An empty frame on a page of the plan, `fromEnd` pages from its last (1), since
// how many pages the words take is known only once they're drawn.
export type Frame = { fromEnd: number; x: number; y: number; width: number; height: number };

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
    const drawing = await take(source, document);
    if (!drawing) continue;
    const { left, bottom, right, top } = shownBox(source);
    const [width, height] = turnOf(source) % 180 ? [top - bottom, right - left] : [right - left, top - bottom];
    const scale = Math.min(into.width / width, into.height / height);
    document.getPage(document.getPageCount() - into.fromEnd).drawPage(drawing, {
      x: into.x + (into.width - width * scale) / 2,
      y: into.y + (into.height - height * scale) / 2,
      xScale: scale,
      yScale: scale,
    });
  }
  await document.flush();
  hideLayers(document);
  return document.save();
}

// ── Layers ──

// A map may come with layers switched off (another floor, the caterer's notes).
// Whether one shows is kept in a list beside the pages, which doesn't come over
// with them, so without it every layer would. Each one that's off is marked
// before its page is taken, and the plan is given a list of its own.
const LAYER_OFF = PDFName.of("ShootPlanLayerOff");
const isLayer = (object: unknown): object is PDFDict =>
  object instanceof PDFDict && object.lookupMaybe(PDFName.of("Type"), PDFName)?.decodeText() === "OCG";

function markHiddenLayers(document: PDFDocument) {
  const list = document.catalog.lookupMaybe(PDFName.of("OCProperties"), PDFDict);
  const shown = list?.lookupMaybe(PDFName.of("D"), PDFDict);
  if (!list || !shown) return;
  const refs = (dict: PDFDict, key: string) => (dict.lookupMaybe(PDFName.of(key), PDFArray)?.asArray() ?? []).map(String);
  const on = new Set(refs(shown, "ON"));
  const allOff = shown.lookupMaybe(PDFName.of("BaseState"), PDFName)?.decodeText() === "OFF";
  const off = new Set([...(allOff ? refs(list, "OCGs").filter((ref) => !on.has(ref)) : []), ...refs(shown, "OFF")]);
  for (const [ref, object] of document.context.enumerateIndirectObjects()) {
    if (off.has(String(ref)) && isLayer(object)) object.set(LAYER_OFF, PDFBool.True);
  }
}

function hideLayers(document: PDFDocument) {
  const layers = document.context.enumerateIndirectObjects().filter(([, object]) => isLayer(object)) as [PDFRef, PDFDict][];
  if (!layers.length) return;
  const off = layers.filter(([, layer]) => layer.has(LAYER_OFF));
  for (const [, layer] of off) layer.delete(LAYER_OFF);
  document.catalog.set(
    PDFName.of("OCProperties"),
    document.context.obj({ OCGs: layers.map(([ref]) => ref), D: { OFF: off.map(([ref]) => ref) } }),
  );
}

// ── Marks ──

// Marks on a page that aren't something to read: a link's box, a note's window,
// a paper clip, a button.
const UNDRAWN = new Set(["Link", "Popup", "FileAttachment", "Sound", "Movie", "Screen"]);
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
    const flags = mark.lookupMaybe(PDFName.of("F"), PDFNumber)?.asNumber() ?? 0;
    if (flags & (HIDDEN | NO_VIEW) || mark.lookupMaybe(PDFName.of("OC"), PDFDict)?.has(LAYER_OFF)) continue;
    // What a box is may be said by the field it's one of.
    const kind = mark.lookupMaybe(PDFName.of("Parent"), PDFDict);
    const said = <T>(read: (from: PDFDict) => T | undefined) => read(mark) ?? (kind && read(kind));
    const isButton = said((d) => d.lookupMaybe(PDFName.of("FT"), PDFName)?.decodeText()) === "Btn";
    if (isButton && (said((d) => d.lookupMaybe(PDFName.of("Ff"), PDFNumber)?.asNumber()) ?? 0) & PUSH_BUTTON) continue;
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
