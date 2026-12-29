// What the plans' fonts can draw. A character neither has prints as a jumble
// over the ones beside it, and what couples write is full of emoji, so every
// word on a PDF passes through here (./text.tsx). Which characters the fonts have
// is read from the reading font's own table: the title font has it to fall back
// on. Server-only.

import { readFileSync } from "node:fs";
import path from "node:path";

export const fontFile = (name: string) => path.join(process.cwd(), "public", "fonts", name);
export const READING_FONT = "Inter-Variable.ttf";

let table: Set<number> | undefined;
const has = (letter: string) => (table ??= lettersOf(readFileSync(fontFile(READING_FONT)))).has(letter.codePointAt(0) ?? 0);

// The characters a font file says it has.
export function lettersOf(font: Buffer): Set<number> {
  const found = new Set<number>();
  const tables = Array.from({ length: font.readUInt16BE(4) }, (_, i) => 12 + i * 16);
  const cmap = font.readUInt32BE((tables.find((at) => font.toString("latin1", at, at + 4) === "cmap") ?? 0) + 8);
  for (let i = 0; i < font.readUInt16BE(cmap + 2); i++) {
    const at = cmap + font.readUInt32BE(cmap + 4 + i * 8 + 4);
    const format = font.readUInt16BE(at);
    if (format === 12) {
      for (let g = 0; g < font.readUInt32BE(at + 12); g++) {
        const group = at + 16 + g * 12;
        for (let c = font.readUInt32BE(group); c <= font.readUInt32BE(group + 4); c++) found.add(c);
      }
    }
    if (format === 4) {
      const twice = font.readUInt16BE(at + 6);
      for (let s = 0; s < twice; s += 2) {
        const last = font.readUInt16BE(at + 14 + s);
        const first = font.readUInt16BE(at + 16 + twice + s);
        const shift = font.readUInt16BE(at + 16 + twice * 2 + s);
        const places = at + 16 + twice * 3 + s;
        const offset = font.readUInt16BE(places);
        for (let c = first; c <= last && c !== 0xffff; c++) {
          const glyph = offset ? font.readUInt16BE(places + offset + (c - first) * 2) : (c + shift) & 0xffff;
          if (glyph) found.add(c);
        }
      }
    }
  }
  return found;
}

// Stands for letters that can't be drawn, so nothing looks unanswered and no
// name is left empty.
const MISSING = "…";
const isLetter = /\p{L}/u;
const isSpace = /\s/;
const isMark = /^\p{P}/u;
// What the page's own layout goes by, and a soft hyphen, which it takes out.
const LAYOUT = new Set(["\n", "\u00ad"]);
const draws = (letter: string) => LAYOUT.has(letter) || has(letter);

// The same words with only what can be drawn: a letter written another way (an
// ornate or a joined one) in its plain form, letters of another script as "…",
// and an emoji or another sign left out, with the space it stood in.
export function drawable(text: string): string {
  let words = "";
  let dropped = "";
  // Whether the space that comes next stood beside something left out.
  let closing = false;
  const close = () => {
    if (!dropped) return;
    if (isLetter.test(dropped)) {
      const last = words.trimEnd();
      words = last.endsWith(MISSING) ? last : words + MISSING;
    } else closing = !words || isSpace.test(words.slice(-1));
    dropped = "";
  };
  for (const letter of text.normalize("NFC").replace(/\r\n?|\u2028|\u2029/g, "\n").replaceAll("\t", " ")) {
    const plain = draws(letter) ? letter : letter.normalize("NFKC");
    if (![...plain].every(draws)) {
      dropped += letter;
      continue;
    }
    close();
    if (closing && isMark.test(plain)) words = words.trimEnd();
    if (!(closing && isSpace.test(plain))) words += plain;
    closing = false;
  }
  const last = dropped;
  close();
  if (last && closing) words = words.trimEnd();
  return words.trim() || !text.trim() ? words : MISSING;
}
