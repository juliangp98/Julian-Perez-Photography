// Files a client might send, made up, for the shoot plan's maps and pictures:
// each kind, and the ways each can go wrong. Five were made with Apple's own
// tools, which nothing here can stand in for (support/files/): a photo as an
// iPhone keeps one, on its side, one in its wider colors, one in tiles, a file
// that holds two pictures, and a page circled in Preview.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { constants, deflateRawSync, deflateSync } from "node:zlib";
import { PDFBool, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString, StandardFonts, degrees, type PDFPage } from "@cantoo/pdf-lib";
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

// The main picture of a HEIC named by another number: the second of two, or one
// that isn't there.
async function withMain(name: string, number: number) {
  const file = Buffer.from(await kept(name)());
  file.writeUInt16BE(number, file.indexOf("pitm") + 8);
  return file;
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

// A megabyte of spaces packed over and over: `times` megabytes once it's
// unpacked, from about a kilobyte for each.
function packed(times: number, start = "") {
  const piece = deflateRawSync(Buffer.alloc(1_000_000, 32), { finishFlush: constants.Z_FULL_FLUSH });
  const first = deflateRawSync(Buffer.from(start), { finishFlush: constants.Z_FULL_FLUSH });
  return Buffer.concat([Buffer.from([0x78, 0x9c]), first, ...Array.from({ length: times }, () => piece), Buffer.from([3, 0])]);
}

// One page written by hand, with what else is given.
function byHand(contents: string, others: (string | Buffer)[]) {
  const parts = [
    "%PDF-1.7\n1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n",
    "2 0 obj\n<</Type/Pages/Kids[3 0 R]/Count 1>>\nendobj\n",
    `3 0 obj\n<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents ${contents}>>\nendobj\n`,
    ...others,
    "trailer\n<</Root 1 0 R/Size 20>>\nstartxref\n0\n%%EOF\n",
  ];
  return Promise.resolve(Buffer.concat(parts.map((part) => Buffer.from(part))));
}
const stream = (number: number, about: string, bytes: Buffer) =>
  Buffer.concat([Buffer.from(`${number} 0 obj\n<<${about}/Filter/FlateDecode/Length ${bytes.length}>>\nstream\n`), bytes, Buffer.from("\nendstream\nendobj\n")]);

// A box filled in with its drawing left to whoever opens the file.
const filledIn = (answer: string) =>
  pdf(({ document, page }) => {
    const only = page(612, 792, "THE TIMES");
    const form = document.getForm();
    const box = form.createTextField("when");
    box.addToPage(only, { x: 60, y: 600, width: 300, height: 30 });
    form.updateFieldAppearances();
    const { dict } = box.acroField;
    dict.set(PDFName.of("V"), PDFHexString.fromText(answer));
    for (const { dict: widget } of box.acroField.getWidgets()) widget.delete(PDFName.of("AP"));
    form.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);
  }, { updateFieldAppearances: false });

// Marks that leave their look to whoever opens the file. Only a circle is one
// that would be seen.
const loose = (seen: boolean) =>
  pdf(({ document, page }) => {
    const only = page(612, 792, "THE MAP");
    const { context } = document;
    const mark = (about: Record<string, string | number | number[]>) =>
      only.node.addAnnot(context.register(context.obj({ Type: "Annot", Rect: [100, 100, 200, 200], C: [0, 0, 1], ...about })));
    if (seen) mark({ Subtype: "Circle" });
    mark({ Subtype: "Circle", F: 2 });
    mark({ Subtype: "Square", F: 32 });
    mark({ Subtype: "Square", Rect: [100, 100, 100, 100] });
    mark({ Subtype: "Link" });
    mark({ Subtype: "Popup" });
    // A box nobody filled in, and one nobody signed.
    mark({ Subtype: "Widget", FT: "Tx" });
    mark({ Subtype: "Widget", FT: "Sig" });
  });

// A page that carries more than its drawing, each in a place of its own as
// drawing programs keep it: a script, a private copy, and a link to a page the
// plan has no room for.
const carriesMore = () =>
  pdf(({ document, page }) => {
    const first = page(612, 792, "THE MAP");
    for (let i = 2; i <= 4; i++) page(612, 792, `PAGE ${i}`);
    const last = page(612, 792, "HIDDEN-PAGE");
    const { context } = document;
    const keep = (words: string, about = {}) => context.register(context.stream(words, about));
    const script = context.register(context.obj({ S: "JavaScript", JS: PDFString.of("app.alert('HIDDEN-SCRIPT')") }));
    first.node.set(PDFName.of("AA"), context.obj({ O: script }));
    first.node.set(PDFName.of("PieceInfo"), context.obj({ Illustrator: { Private: keep("HIDDEN-COPY") } }));
    first.node.set(PDFName.of("Metadata"), keep("HIDDEN-ABOUT", { Type: "Metadata", Subtype: "XML" }));
    first.node.set(PDFName.of("B"), context.obj([context.register(context.obj({ P: last.ref }))]));
  });

// Twelve pages with the one picture behind them all, as a planner's own have.
const shared = () =>
  pdf(async ({ document, page }) => {
    const noise = await sharp({ create: { width: 700, height: 700, channels: 3, background: "#888", noise: { type: "gaussian", mean: 128, sigma: 40 } } }).jpeg({ quality: 90 }).toBuffer();
    const picture = await document.embedJpg(noise);
    for (let i = 1; i <= 12; i++) page(612, 792, `TIMES ${i}`).drawImage(picture, { x: 0, y: 0, width: 612, height: 300 });
  });

// Pages that hang from one another, twice each, thirty deep: a billion.
const branching = () =>
  byHand(
    "[]",
    Array.from({ length: 31 }, (_, i) => `${100 + i} 0 obj\n<</Type/Pages/Count 1/Kids[${i === 30 ? "3 0 R 3 0 R" : `${101 + i} 0 R ${101 + i} 0 R`}]>>\nendobj\n`),
  ).then((file) => Buffer.from(file.toString("latin1").replace("/Kids[3 0 R]", "/Kids[100 0 R]"), "latin1"));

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
  "too-big.jpg": async () => Buffer.concat([await twoColors(100, 80).jpeg().toBuffer(), Buffer.alloc(17 * 1024 * 1024)]),
  // A whole page of messages, as a phone keeps one.
  "tall.png": () => sharp({ create: { width: 1179, height: 9000, channels: 3, background: "#357" } }).png().toBuffer(),
  "wide-color.heic": kept("wide-color.heic"),
  // A large one, which a phone keeps in tiles, and the same without its end.
  "tiles.heic": kept("tiles.heic"),
  "cut-short.heic": async () => (await kept("tiles.heic")()).subarray(0, 7_800),
  // Gray, then four colors, with each of them its main one in turn.
  "two-pictures.heic": kept("two-pictures.heic"),
  "second-is-main.heic": () => withMain("two-pictures.heic", 2),
  "main-is-missing.heic": () => withMain("two-pictures.heic", 9),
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
  // Locked against changes alone: it opens anywhere, with no password.
  "no-changes.pdf": () =>
    pdf(({ document, page }) => {
      page(612, 792, "NO CHANGES");
      document.encrypt({ userPassword: "", ownerPassword: "another" });
    }),
  "filled-in.pdf": () => filledIn("CEREMONY AT 4"),
  // In letters the library can't draw.
  "filled-in-other-letters.pdf": () => filledIn("花"),
  "loose-mark.pdf": () => loose(true),
  "nothing-loose.pdf": () => loose(false),
  "carries-more.pdf": carriesMore,
  "shared.pdf": shared,
  // A gigabyte each, once unpacked, from a megabyte or a few kilobytes: one
  // drawing, one named a thousand times, and the list the file keeps its
  // objects in. Then a million small things in that list, a list that says it
  // has a billion, and a billion pages.
  "swells.pdf": () => byHand("9 0 R", [stream(9, "", packed(1_000))]),
  // The same three ways, within reason.
  "swells-a-little.pdf": () =>
    byHand(`[${"9 0 R ".repeat(20)}]`, [
      stream(8, "/Type/ObjStm/N 1/First 5", packed(1, "10 0 []")),
      stream(9, "", packed(1)),
      stream(11, "/Type/XRef/Size 12/W[1 0 0]/Root 1 0 R", deflateSync("000000000000")),
    ]),
  "swells-by-name.pdf": () => byHand(`[${"9 0 R ".repeat(1_000)}]`, [stream(9, "", packed(1))]),
  "swells-in-lists.pdf": () => byHand("9 0 R", [stream(8, "/Type/ObjStm/N 1/First 5", packed(1_000, "10 0 []"))]),
  "swells-as-objects.pdf": () => byHand("9 0 R", [stream(8, "/Type/ObjStm/N 1/First 5", deflateSync(`10 0 [${"<<>>".repeat(5_000_000)}]`))]),
  "says-a-billion.pdf": () => byHand("9 0 R", [stream(8, "/Type/XRef/Size 1000000000/W[1 0 0]/Root 1 0 R", deflateSync("0"))]),
  "a-billion-pages.pdf": branching,
  "map.pdf": () => pagesOf(1, "MAP PAGE"),
  "timeline.pdf": () => pagesOf(30, "TIMELINE PAGE"),
  "handbook.pdf": () => pagesOf(30, "HANDBOOK PAGE"),
} satisfies Record<string, () => Promise<Buffer>>;

export type FileName = keyof typeof FILES;
