// What a phone's photo (HEIC) says of itself that its reader doesn't pass on:
// whether it was cut short, which of its pictures is the main one, and whether
// its colors are the wider ones an iPhone takes (Display P3). Read from the
// file's boxes, each its length, its name and what it holds. Pure.

export type HeicFacts = {
  // The file ends inside its pictures.
  cutShort: boolean;
  // The main picture's place among the ones the reader gives, for a file with
  // more than one. Undefined when that can't be told.
  mainOf: (count: number) => number | undefined;
  wideColor: boolean;
};

type Box = { type: string; from: number; to: number };

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const name = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));

// The boxes from one place to another. The last may say it ends past `to`.
function* boxes(bytes: Uint8Array, from: number, to: number): Generator<Box> {
  const data = view(bytes);
  for (let at = from; at + 8 <= to; ) {
    const said = data.getUint32(at);
    const long = said === 1 && at + 16 <= to;
    const size = long ? Number(data.getBigUint64(at + 8)) : said || to - at;
    const head = long ? 16 : 8;
    if (size < head) return;
    yield { type: name(bytes, at + 4), from: at + head, to: at + size };
    at += size;
  }
}

// Items that are pictures. The rest of a file's items are notes on one.
const PICTURES = new Set(["hvc1", "grid", "iden", "iovl", "av01", "jpeg", "avc1"]);
// A picture kept for another: its small copy, its depth or its brightness map.
const KEPT_FOR = new Set(["thmb", "auxl"]);
// The red an iPhone's colors have, as a color profile writes it, and the number
// the file itself may name them by.
const WIDE_RED = 0.515;
const WIDE = 12;

export function heicFacts(bytes: Uint8Array): HeicFacts {
  const data = view(bytes);
  const top = [...boxes(bytes, 0, bytes.length)];
  const cutShort = top.some((box) => (box.type === "meta" || box.type === "mdat") && box.to > bytes.length);
  const facts = { cutShort, mainOf: (count: number) => (count === 1 ? 0 : undefined), wideColor: false };
  const meta = top.find((box) => box.type === "meta");
  if (!meta || cutShort) return facts;

  let main: number | undefined;
  const pictures = new Set<number>();
  const kept = new Set<number>();
  let traits: Box[] = [];
  const traitsOf = new Map<number, number[]>();
  for (const box of boxes(bytes, meta.from + 4, meta.to)) {
    const version = bytes[box.from];
    // An item's number, in two bytes or four.
    const number = (at: number, long: boolean) => (long ? data.getUint32(at) : data.getUint16(at));
    if (box.type === "pitm") main = number(box.from + 4, version > 0);
    if (box.type === "iinf") {
      for (const item of boxes(bytes, box.from + (version ? 8 : 6), box.to)) {
        const long = bytes[item.from] > 2;
        const id = number(item.from + 4, long);
        const hidden = bytes[item.from + 3] & 1;
        if (item.type === "infe" && !hidden && PICTURES.has(name(bytes, item.from + (long ? 10 : 8)))) pictures.add(id);
      }
    }
    if (box.type === "iref") {
      for (const link of boxes(bytes, box.from + 4, box.to)) if (KEPT_FOR.has(link.type)) kept.add(number(link.from, version > 0));
    }
    if (box.type === "iprp") {
      for (const part of boxes(bytes, box.from, box.to)) {
        if (part.type === "ipco") traits = [...boxes(bytes, part.from, part.to)];
        if (part.type !== "ipma") continue;
        const long = bytes[part.from] > 0;
        const two = bytes[part.from + 3] & 1;
        let at = part.from + 8;
        for (let left = data.getUint32(part.from + 4); left > 0 && at < part.to; left--) {
          const id = number(at, long);
          at += long ? 4 : 2;
          const count = bytes[at++];
          const its: number[] = [];
          for (let i = 0; i < count; i++, at += two ? 2 : 1) its.push(two ? data.getUint16(at) & 0x7fff : bytes[at] & 0x7f);
          traitsOf.set(id, its);
        }
      }
    }
  }
  // The reader gives the file's own pictures by their number.
  const given = [...pictures].filter((id) => !kept.has(id)).sort((a, b) => a - b);
  const colors = (traitsOf.get(main ?? given[0]) ?? []).flatMap((n) => (traits[n - 1]?.type === "colr" ? [traits[n - 1]] : []));
  return {
    cutShort,
    mainOf: (count) => {
      if (count === 1) return 0;
      const at = main === undefined ? -1 : given.indexOf(main);
      return at >= 0 && given.length === count ? at : undefined;
    },
    wideColor: colors.some((box) => isWide(bytes, box)),
  };
}

function isWide(bytes: Uint8Array, { from, to }: Box): boolean {
  const data = view(bytes);
  if (name(bytes, from) === "nclx") return data.getUint16(from + 4) === WIDE;
  // A color profile: a list of its parts after 128 bytes, each its name, where
  // it is and how long.
  const start = from + 4;
  const count = data.getUint32(start + 128);
  for (let i = 0, at = start + 132; i < count && at + 12 <= to; i++, at += 12) {
    if (name(bytes, at) !== "rXYZ") continue;
    return Math.abs(data.getInt32(start + data.getUint32(at + 4) + 8) / 65_536 - WIDE_RED) < 0.005;
  }
  return false;
}

// ── Color ──

const CURVE = Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});
const STEPS = 4_096;
const BACK = Uint8Array.from({ length: STEPS + 1 }, (_, i) => {
  const v = i / STEPS;
  return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
});
const curved = (v: number) => BACK[Math.round(Math.min(1, Math.max(0, v)) * STEPS)];

// Display P3 written as the colors every screen and printer expects (sRGB), in
// place, three bytes to a dot. Shown as they are they'd come out dull.
export function toEveryday(rgb: Uint8Array): void {
  for (let i = 0; i + 2 < rgb.length; i += 3) {
    const [r, g, b] = [CURVE[rgb[i]], CURVE[rgb[i + 1]], CURVE[rgb[i + 2]]];
    rgb[i] = curved(1.2249401 * r - 0.2249404 * g);
    rgb[i + 1] = curved(-0.0420569 * r + 1.0420571 * g);
    rgb[i + 2] = curved(-0.0196376 * r - 0.0786361 * g + 1.0982735 * b);
  }
}
