// Files a client might send, made up, for the shoot plan's maps and pictures:
// each kind, and the ways each can go wrong. Two were made with Apple's own
// tools, which nothing here can stand in for: a photo as an iPhone keeps one, on
// its side, and a page circled in Preview (support/files/).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument, PDFName, PDFNumber, PDFString, StandardFonts, degrees, type PDFPage } from "@cantoo/pdf-lib";
import sharp from "sharp";

const kept = (name: string) => () => Promise.resolve(readFileSync(join(process.cwd(), "tests/e2e/support/files", name)));

// ── Pictures ──

const RED = [220, 20, 20];
const BLUE = [20, 20, 220];

// Red at its left half and blue at its right, as it's stored.
function twoColors(width: number, height: number) {
  const data = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i++) data.set(i % width < width / 2 ? RED : BLUE, i * 3);
  return sharp(data, { raw: { width, height, channels: 3 } });
}

// What a phone hides in a photo: where it was taken, and with what.
const HIDDEN = { IFD0: { Make: "Apple", Model: "HIDDEN-MODEL" }, IFD3: { GPSLatitude: "38/1 53/1 0/1", GPSLatitudeRef: "N" } };

// A PNG whose header says it's 30,000 by 30,000, in a file of a few hundred bytes.
async function saysItsHuge() {
  const png = await twoColors(8, 8).png().toBuffer();
  png.writeUInt32BE(30_000, 16);
  png.writeUInt32BE(30_000, 20);
  let crc = ~0;
  for (const byte of png.subarray(12, 29)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  png.writeUInt32BE(~crc >>> 0, 29);
  return png;
}

async function movingGif() {
  const frames = Buffer.concat([RED, BLUE].map((color) => Buffer.alloc(60 * 40 * 3, Buffer.from(color))));
  return sharp(frames, { raw: { width: 60, height: 80, channels: 3, pageHeight: 40 } }).gif({ delay: [100, 100] }).toBuffer();
}

// ── PDFs ──

type Made = { document: PDFDocument; page: (width: number, height: number, name: string) => PDFPage };

async function pdf(make: (made: Made) => void | Promise<void>, save: Parameters<PDFDocument["save"]>[0] = {}): Promise<Buffer> {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  await make({
    document,
    page: (width, height, name) => {
      const page = document.addPage([width, height]);
      page.drawText(name, { x: 20, y: height / 2, size: 18, font });
      return page;
    },
  });
  return Buffer.from(await document.save(save));
}

// A page turned, one cropped, one for a big sheet and one that counts in larger
// steps than a point, after a plain one.
const everyWay = () =>
  pdf(({ page }) => {
    page(612, 792, "PLAIN");
    page(612, 792, "TURNED").setRotation(degrees(90));
    page(800, 800, "CROPPED").setCropBox(100, 400, 300, 200);
    page(1728, 2592, "BIG SHEET");
    page(612, 792, "IN STEPS").node.set(PDFName.of("UserUnit"), PDFNumber.of(2));
  });

// What a PDF can carry beside what's drawn on it.
const withExtras = () =>
  pdf(async ({ document, page }) => {
    const only = page(612, 792, "THE MAP");
    document.addJavaScript("open", "app.alert('HIDDEN-SCRIPT')");
    await document.attach(Buffer.from("HIDDEN-ATTACHMENT"), "HIDDEN-FILE.txt", { mimeType: "text/plain" });
    document.setAuthor("HIDDEN-AUTHOR");
    const { context } = document;
    const link = context.register(
      context.obj({
        Type: "Annot",
        Subtype: "Link",
        Rect: [0, 0, 612, 792],
        A: { Type: "Action", S: "URI", URI: PDFString.of("https://hidden-link.test/") },
      }),
    );
    only.node.addAnnot(link);
    const form = document.getForm();
    const box = form.createTextField("who");
    box.setText("FILLED IN");
    box.addToPage(only, { x: 60, y: 600, width: 200, height: 30 });
    form.createButton("send").addToPage("HIDDEN-BUTTON", only, { x: 60, y: 500, width: 200, height: 30 });
    const ticked = form.createCheckBox("rain");
    ticked.addToPage(only, { x: 60, y: 450, width: 20, height: 20 });
    ticked.check();
  });

// Two layers, one of them switched off.
const layered = () =>
  pdf(({ document, page }) => {
    const only = page(612, 792, "GROUND FLOOR");
    const { context, catalog } = document;
    const [on, off] = ["Tables", "Caterer"].map((name) => context.register(context.obj({ Type: "OCG", Name: PDFString.of(name) })));
    catalog.set(PDFName.of("OCProperties"), context.obj({ OCGs: [on, off], D: { ON: [on], OFF: [off] } }));
    only.node.Resources()!.set(PDFName.of("Properties"), context.obj({ L0: on, L1: off }));
    const drawn = context.register(
      context.flateStream("/OC /L0 BDC 100 100 50 50 re f EMC /OC /L1 BDC 300 300 50 50 re f EMC"),
    );
    only.node.addContentStream(drawn);
  });

// A page with nothing on it, between two that have something: its page holds no
// drawing at all.
const blankPage = () =>
  pdf(({ document, page }) => {
    page(612, 792, "BEFORE");
    document.addPage([612, 792]);
    page(612, 792, "AFTER");
  });

// Two sound pages, then one packed in a way nothing here can open.
const badPage = () =>
  pdf(({ document, page }) => {
    page(612, 792, "SOUND");
    page(612, 792, "SOUND TOO");
    const { context } = document;
    const drawing = context.register(context.stream("not a drawing", { Filter: "HiddenDecode" }));
    page(612, 792, "BAD").node.set(PDFName.of("Contents"), drawing);
  });

const pagesOf = (count: number, name: string) =>
  pdf(({ page }) => {
    for (let i = 1; i <= count; i++) page(612, 792, `${name} ${i}`);
  });

export const FILES = {
  "photo.jpg": () => twoColors(1200, 800).withExif(HIDDEN).jpeg().toBuffer(),
  // Its left half is its top, once it's turned as the phone was held.
  "sideways.jpg": () => twoColors(1200, 800).withExif(HIDDEN).withMetadata({ orientation: 6 }).jpeg().toBuffer(),
  "sideways.heic": kept("sideways.heic"),
  "photo.webp": () => twoColors(300, 200).webp().toBuffer(),
  "moving.gif": movingGif,
  "white-logo.png": () =>
    sharp({ create: { width: 60, height: 40, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } } })
      .composite([{ input: Buffer.from('<svg width="60" height="40"><circle cx="30" cy="20" r="10" fill="#fff"/></svg>') }])
      .png()
      .toBuffer(),
  "huge.png": saysItsHuge,
  // Sound, and 64 million dots.
  "over.png": () => sharp({ create: { width: 8000, height: 8000, channels: 3, background: "#357" } }).png().toBuffer(),
  "drawing.svg.png": () => Promise.resolve(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>1</script></svg>')),
  "damaged.jpg": async () => (await twoColors(1200, 800).jpeg().toBuffer()).subarray(0, 400),
  "words.pdf": () => Promise.resolve(Buffer.from("Not a PDF at all, whatever its name says.")),
  "too-big.jpg": async () => Buffer.concat([await twoColors(100, 80).jpeg().toBuffer(), Buffer.alloc(15 * 1024 * 1024)]),
  "marked.pdf": kept("marked-in-preview.pdf"),
  "every-way.pdf": everyWay,
  "extras.pdf": withExtras,
  "layers.pdf": layered,
  "blank-page.pdf": blankPage,
  "bad-page.pdf": badPage,
  "damaged.pdf": async () => (await pagesOf(2, "DAMAGED")).subarray(0, 300),
  "locked.pdf": () =>
    pdf(({ document, page }) => {
      page(612, 792, "LOCKED");
      document.encrypt({ userPassword: "a-password", ownerPassword: "another" });
    }),
  "map.pdf": () => pagesOf(1, "MAP PAGE"),
  "timeline.pdf": () => pagesOf(30, "TIMELINE PAGE"),
  "handbook.pdf": () => pagesOf(30, "HANDBOOK PAGE"),
} satisfies Record<string, () => Promise<Buffer>>;

export type FileName = keyof typeof FILES;
