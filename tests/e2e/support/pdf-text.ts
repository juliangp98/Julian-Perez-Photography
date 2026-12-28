// The words in a PDF one of the site's routes answered with. A PDF keeps its
// words as the numbers of a font's shapes, with a table beside each font of the
// letters they stand for, so this reads those tables and then every page's
// shapes, in the order they were drawn. It knows only the PDFs the site's own
// library makes. A plan's layout is read before it's a file (render-plan.tsx).

import { inflateSync } from "node:zlib";

export function pdfText(pdf: Buffer): string {
  const file = pdf.toString("latin1");
  const objects = new Map([...file.matchAll(/(\d+) 0 obj\n([\s\S]*?)\nendobj/g)].map((m) => [m[1], m[2]]));
  const stream = (ref: string | undefined): string => {
    const data = objects.get(ref ?? "")?.match(/^[\s\S]*?stream\r?\n([\s\S]*?)\r?\nendstream/)?.[1];
    if (data === undefined) return "";
    return inflateSync(Buffer.from(data, "latin1")).toString("latin1");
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
      for (const m of stream(page.match(/\/Contents (\d+) 0 R/)?.[1]).matchAll(/\/(F\d+) [\d.]+ Tf|\[([^\]]*)\] TJ|\bET\b/g)) {
        if (m[1]) letters = fonts.get(m[1]) ?? letters;
        else if (m[2] === undefined) words += "\n";
        else for (const [, hex] of m[2].matchAll(/<([\da-f]+)>/gi)) for (const unit of hex.match(/.{4}/g) ?? []) words += letters.get(parseInt(unit, 16)) ?? "";
      }
      return words;
    })
    .join("\n")
    .replaceAll("\u00a0", " ");
}
