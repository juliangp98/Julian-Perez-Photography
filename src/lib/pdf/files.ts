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
  PDFButton,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFSignature,
  PDFStream,
  PDFString,
  concatTransformationMatrix,
  drawObject,
  popGraphicsState,
  pushGraphicsState,
  type PDFEmbeddedPage,
  type PDFPage,
  type TransformationMatrix,
} from "@cantoo/pdf-lib";
import sharp, { type Sharp } from "sharp";
import { Ceiling, underCeiling } from "./ceiling";
import { heicFacts, toEveryday } from "./heic";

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

// How large a picture is redrawn, in pixels: no longer than `edge` on its longer
// side, except that its shorter one keeps `least` where it has them, so a tall
// screenshot can still be read. Never over MOST_REDRAWN in all.
export type Redrawn = { edge: number; least?: number };
const MOST_REDRAWN = 20_000_000;
function redrawnAt(width: number, height: number, { edge, least = 0 }: Redrawn) {
  const wanted = Math.max(edge / Math.max(width, height), least / Math.min(width, height));
  const scale = Math.min(1, wanted, Math.sqrt(MOST_REDRAWN / (width * height)));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

// Nothing of a picture stays in the server's memory once it's drawn.
sharp.cache(false);

export type Picture = { jpeg: Buffer; width: number; height: number };

// A picture as a JPEG. Throws when it can't be read, or says it's larger than
// MOST_PIXELS.
export async function redrawPicture(bytes: Uint8Array, kind: Exclude<FileKind, "pdf">, size: Redrawn): Promise<Picture> {
  const { image, width, height, wideColor } = kind === "heic" ? await openHeic(bytes) : await openCommon(bytes);
  const smaller = image.resize({ ...redrawnAt(width, height, size), fit: "fill" }).flatten({ background: GROUND });
  let ready = smaller;
  if (wideColor) {
    const { data, info } = await smaller.raw().toBuffer({ resolveWithObject: true });
    toEveryday(data);
    ready = sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } });
  }
  const { data, info } = await ready.jpeg({ quality: 82 }).toBuffer({ resolveWithObject: true });
  return { jpeg: data, width: info.width, height: info.height };
}

type OpenedPicture = { image: Sharp; width: number; height: number; wideColor?: boolean };

async function openCommon(bytes: Uint8Array): Promise<OpenedPicture> {
  const image = sharp(bytes, { limitInputPixels: MOST_PIXELS, pages: 1 }).autoOrient();
  // Its size the right way up, from its header.
  const { autoOrient } = await image.metadata();
  return { image, width: autoOrient.width, height: autoOrient.height };
}

// The reader turns a HEIC the right way up itself. It draws one that was cut
// short with blocks of green, and gives a file's pictures without saying which
// is the main one or what colors they're in, so the file is asked (./heic.ts).
async function openHeic(bytes: Uint8Array): Promise<OpenedPicture> {
  const facts = heicFacts(bytes);
  if (facts.cutShort) throw new Error("The picture was cut short.");
  const { all } = await import("heic-decode");
  const images = await all({ buffer: bytes });
  try {
    const main = images[facts.mainOf(images.length) ?? -1];
    if (!main) throw new Error("The file holds several pictures and doesn't say which is the main one.");
    if (main.width * main.height > MOST_PIXELS) throw new Error("The picture is too large to open.");
    const { data, width, height } = await main.decode();
    const image = sharp(data, { raw: { width, height, channels: 4 }, limitInputPixels: MOST_PIXELS });
    return { image, width, height, wideColor: facts.wideColor };
  } finally {
    images.dispose();
  }
}

// ── Another PDF's pages ──

// A page's size as it's read, in points: turned and cropped as it asks.
export type SheetSize = { width: number; height: number };
// `unshown`: some of what was written over the page can't be drawn here.
export type OpenedPdf = { sheets: (SheetSize & { unshown?: boolean })[]; document: PDFDocument };

// Opens a PDF and tries its first `most` pages, the ones a plan will draw, on a
// blank one. Throws on one that asks for a password, one that unpacks to more
// than there's room for (./ceiling.ts), or when one of those pages can't be
// taken, so a file that's no good is known before the plan makes room for it.
export async function openPdf(bytes: Uint8Array, most: number): Promise<OpenedPdf> {
  const ceiling = new Ceiling();
  // One locked only against changes opens with no password, as it does anywhere.
  const document = await underCeiling(ceiling, () => PDFDocument.load(bytes, { updateMetadata: false, password: "" }));
  if (ceiling.over) throw new Error("The PDF unpacks to more than there's room for.");
  measureTree([document.catalog.Pages()], ceiling);
  const pages = document.getPages();
  if (!pages.length) throw new Error("The PDF has no pages.");
  markHiddenLayers(document);
  drawFields(document, ceiling);
  // The font the fields were drawn in.
  await document.flush();
  const drawn = pages.slice(0, most);
  const unshown = new Set<PDFPage>();
  for (const page of drawn) {
    measureDrawing(page, ceiling);
    if (printMarks(page, ceiling)) unshown.add(page);
    for (const key of page.node.keys()) if (!OF_A_PAGE.has(key.decodeText())) page.node.delete(key);
  }
  const trial = await PDFDocument.create();
  await take(drawn, trial);
  await trial.flush();
  return { document, sheets: pages.map((page) => ({ ...shownSize(page), ...(unshown.has(page) ? { unshown: true } : {}) })) };
}

// What a page's drawing needs of it. The rest would come over too, and be kept
// in the plan's file where nobody sees it: a script, the drawing program's own
// copy, the pages it links to.
const OF_A_PAGE = new Set(["Type", "Parent", "Contents", "Resources", "MediaBox", "CropBox", "Rotate", "UserUnit"]);

// A page may name one drawing many times over, and each is unpacked and kept.
function measureDrawing(page: PDFPage, ceiling: Ceiling) {
  const contents = page.node.Contents();
  const parts = contents instanceof PDFArray ? contents.asArray().map((_, i) => contents.lookup(i, PDFStream)) : [contents];
  for (const part of parts) if (part instanceof PDFRawStream) ceiling.unpack(part);
}

// A PDF's pages, and a form's fields, hang from one another, and one made to
// can hang from a million places, or from itself.
function measureTree(from: PDFDict[], ceiling: Ceiling) {
  const waiting = [...from];
  for (let part = waiting.pop(); part; part = waiting.pop()) {
    ceiling.spend();
    const kids = part.lookupMaybe(PDFName.of("Kids"), PDFArray);
    for (let i = 0; i < (kids?.size() ?? 0); i++) {
      const kid = kids?.lookup(i);
      ceiling.spend();
      if (kid instanceof PDFDict) waiting.push(kid);
    }
  }
}

// Pages' drawings for `into` to draw, with the marks made on them. None for a
// blank page. All of one document's at once, so what they share comes over once.
async function take(pages: PDFPage[], into: PDFDocument): Promise<(PDFEmbeddedPage | undefined)[]> {
  const drawn = pages.filter((page) => page.node.Contents());
  const taken = await into.embedPages(drawn, drawn.map(shownBox), drawn.map(upright));
  return pages.map((page) => taken[drawn.indexOf(page)]);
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
  for (const from of new Set(sheets.map((s) => s.from))) {
    const its = sheets.filter((s) => s.from === from);
    const pages = its.map((s) => from.document.getPage(s.sheet));
    const drawings = await take(pages, document);
    for (const [i, { into }] of its.entries()) {
      const drawing = drawings[i];
      if (!drawing) continue;
      const { left, bottom, right, top } = shownBox(pages[i]);
      const [width, height] = turnOf(pages[i]) % 180 ? [top - bottom, right - left] : [right - left, top - bottom];
      const scale = Math.min(into.width / width, into.height / height);
      document.getPage(document.getPageCount() - into.fromEnd).drawPage(drawing, {
        x: into.x + (into.width - width * scale) / 2,
        y: into.y + (into.height - height * scale) / 2,
        xScale: scale,
        yScale: scale,
      });
    }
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

// A box may be filled in with its drawing left to whoever opens the file. The
// library draws those, before the pages are taken: all of them where the form
// asks for it, else the ones with no drawing. One with letters the library's own
// font lacks would read "?", so it's left as it was.
function drawFields(document: PDFDocument, ceiling: Ceiling) {
  const about = document.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
  const fields = about?.lookupMaybe(PDFName.of("Fields"), PDFArray);
  if (!about || !fields?.size()) return;
  measureTree(fields.asArray().flatMap((_, i) => fields.lookupMaybe(i, PDFDict) ?? []), ceiling);
  const all = about.lookupMaybe(PDFName.of("NeedAppearances"), PDFBool)?.asBoolean() ?? false;
  const form = document.getForm();
  const font = form.getDefaultFont();
  const letters = new Set(font.getCharacterSet());
  for (const field of form.getFields()) {
    if (field instanceof PDFButton || field instanceof PDFSignature || !(all || field.needsAppearancesUpdate())) continue;
    const value = document.context.lookup(field.acroField.getInheritableAttribute(VALUE));
    const words = value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : "";
    // They're laid out in each of its boxes.
    ceiling.spend(words.length * field.acroField.getWidgets().length * AS_LAID_OUT);
    // One left undrawn is said on its page, as a mark that isn't shown.
    if (Array.from(words).some((letter) => !/\s/.test(letter) && !letters.has(letter.codePointAt(0) ?? 0))) continue;
    try {
      field.defaultUpdateAppearances(font);
    } catch {
      continue;
    }
  }
}
const VALUE = PDFName.of("V");
const AS_LAID_OUT = 100;

// Makes what was written over a page part of the page itself (a circle drawn on
// a phone, a filled-in box), since only a page's own drawing comes over. Each
// mark carries how it looks, drawn to fit its place on the page. Answers whether
// one that would show has no drawing of its own.
function printMarks(page: PDFPage, ceiling: Ceiling): boolean {
  const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
  if (!annots) return false;
  let unshown = false;
  const context = page.doc.context;
  const start = context.register(context.contentStream([pushGraphicsState()]));
  const end = context.register(context.contentStream([popGraphicsState()]));
  page.node.wrapContentStreams(start, end);
  for (let i = 0; i < annots.size(); i++) {
    ceiling.spend();
    const mark = annots.lookupMaybe(i, PDFDict);
    if (!mark || UNDRAWN.has(mark.lookupMaybe(PDFName.of("Subtype"), PDFName)?.decodeText() ?? "")) continue;
    const flags = mark.lookupMaybe(PDFName.of("F"), PDFNumber)?.asNumber() ?? 0;
    if (flags & (HIDDEN | NO_VIEW) || mark.lookupMaybe(PDFName.of("OC"), PDFDict)?.has(LAYER_OFF)) continue;
    // What a box is may be said by the field it's one of.
    const kind = mark.lookupMaybe(PDFName.of("Parent"), PDFDict);
    const said = <T>(read: (from: PDFDict) => T | undefined) => read(mark) ?? (kind && read(kind));
    const field = said((d) => d.lookupMaybe(PDFName.of("FT"), PDFName)?.decodeText());
    if (field === "Btn" && (said((d) => d.lookupMaybe(PDFName.of("Ff"), PDFNumber)?.asNumber()) ?? 0) & PUSH_BUTTON) continue;
    const look = lookOf(mark);
    const rect = mark.lookupMaybe(PDFName.of("Rect"), PDFArray)?.asRectangle();
    if (!rect?.width || !rect.height) continue;
    if (!look) {
      // A box with nothing in it, or not signed yet, has nothing to show.
      const empty = field && (field === "Sig" || !said((d) => d.lookup(VALUE)?.sizeInBytes()) || mark.has(PDFName.of("AP")));
      if (!empty) unshown = true;
      continue;
    }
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
  return unshown;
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
