// The words in a PDF one of the site's routes answered with. A PDF keeps its
// words as the numbers of a font's shapes, with a table beside each font of the
// letters they stand for, so this reads those tables and then every page's
// shapes, in the order they were drawn. It knows only the PDFs the site's own
// library makes. A plan's layout is read before it's a file (render-plan.tsx).

import { PDFDocument } from "@cantoo/pdf-lib";
import { inflateSync } from "node:zlib";

// A shoot plan that another PDF's pages were drawn on is written by a second
// library, its objects packed together. This is the same file unpacked, for
// pdfText to read the plan's own words from. The other PDF's words aren't read.
export async function plainly(pdf: Uint8Array): Promise<Buffer> {
  const document = await PDFDocument.load(pdf, { updateMetadata: false });
  return Buffer.from(await document.save({ useObjectStreams: false }));
}

export function pdfText(pdf: Buffer): string {
  const file = pdf.toString("latin1");
  const objects = new Map([...file.matchAll(/(\d+) 0 obj\n([\s\S]*?)\nendobj/g)].map((m) => [m[1], m[2]]));
  const stream = (ref: string | undefined): string => {
    const [, about, after] = objects.get(ref ?? "")?.match(/^([\s\S]*?)stream\r?\n([\s\S]*)$/) ?? [];
    // Cut by its length: packed bytes may end in what looks like a line's end.
    const length = about?.match(/\/Length (\d+)/)?.[1];
    if (after === undefined || length === undefined) return "";
    return inflateSync(Buffer.from(after.slice(0, Number(length)), "latin1")).toString("latin1");
  };
  const text = (hex: string) =>
    String.fromCharCode(...(hex.replace(/\s/g, "").match(/.{4}/g) ?? []).map((unit) => parseInt(unit, 16)));

  // Each font's letters, by the name the pages call it.
  const fonts = new Map<string, Map<number, string>>();
  for (const object of objects.values()) {
    for (const [, name, ref] of object.matchAll(/\/(F\d+) (\d+) 0 R/g)) {
      if (fonts.has(name)) continue;
      const table = stream(objects.get(ref)?.match(/\/ToUnicode (\d+) 0 R/)?.[1]);
      const letters = new Map<number, string>();
      for (const [, from, , list] of table.matchAll(/<([\da-f]+)>\s*<([\da-f]+)>\s*\[([^\]]*)\]/gi)) {
        [...list.matchAll(/<([\da-f\s]*)>/gi)].forEach(([, hex], i) => letters.set(parseInt(from, 16) + i, text(hex)));
      }
      fonts.set(name, letters);
    }
  }

  const pages = [...objects.values()].filter((o) => /\/Type \/Page\b(?!s)/.test(o));
  return pages
    .map((page) => {
      let letters = new Map<number, string>();
      let words = "";
      const drawn = page.match(/\/Contents (?:\[([^\]]*)\]|(\d+) 0 R)/);
      const streams = drawn?.[2] ? [drawn[2]] : [...(drawn?.[1] ?? "").matchAll(/(\d+) 0 R/g)].map((m) => m[1]);
      for (const m of streams.map(stream).join("\n").matchAll(/\/(F\d+) [\d.]+ Tf|\[([^\]]*)\] TJ|\bET\b/g)) {
        if (m[1]) letters = fonts.get(m[1]) ?? letters;
        else if (m[2] === undefined) words += "\n";
        else for (const [, hex] of m[2].matchAll(/<([\da-f]+)>/gi)) for (const unit of hex.match(/.{4}/g) ?? []) words += letters.get(parseInt(unit, 16)) ?? "";
      }
      return words;
    })
    .join("\n")
    .replaceAll("\u00a0", " ");
}
