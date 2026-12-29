// The most another PDF may unpack to. A file of a few kilobytes can be made to
// fill the server's memory: a page's drawing is packed, the same drawing may be
// named many times over, and so are the lists a PDF keeps its objects in, which
// the library unpacks as it opens the file. One ceiling covers all of it, and
// each thing is measured as it's unpacked, never after. Over it, the file isn't
// opened. Server-only.

import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { constants, inflateRawSync } from "node:zlib";
import {
  PDFArray,
  PDFName,
  PDFNumber,
  PDFObjectStreamParser,
  PDFRawStream,
  PDFXRefStreamParser,
  decodePDFRawStream,
  type PDFRef,
} from "@cantoo/pdf-lib";

const MOST_UNPACKED = 100_000_000;
// What anything named takes at the least, so a million nothings add up too.
const LEAST = 200;
// How much more memory a list of objects fills than its own words do.
const AS_OBJECTS = 10;

export class Ceiling {
  private left = MOST_UNPACKED;

  get over() {
    return this.left < 0;
  }

  spend(bytes = 0) {
    this.left -= Math.max(bytes, LEAST);
    if (this.over) throw new Error("The PDF unpacks to more than there's room for.");
  }

  // A stream's bytes, unpacked, up to what's left of the ceiling (`weight` of it
  // for each byte).
  unpack(stream: PDFRawStream, weight = 1): Uint8Array {
    this.spend();
    try {
      const bytes = unpacked(stream, Math.max(1, Math.floor(this.left / weight)));
      this.spend(bytes.length);
      return bytes;
    } catch (err) {
      if (err instanceof RangeError) this.left = -1;
      throw err;
    }
  }
}

const FILTER = PDFName.of("Filter");
const PARMS = PDFName.of("DecodeParms");

// Throws a RangeError past `most` bytes, and an error of another kind for a
// stream that can't be unpacked.
function unpacked({ dict, contents }: PDFRawStream, most: number): Uint8Array {
  const filter = dict.lookup(FILTER);
  const parms = dict.lookup(PARMS);
  if (!filter) return contents;
  const filters = filter instanceof PDFArray ? filter.asArray().map((_, i) => filter.lookup(i, PDFName)) : [filter];
  return filters.reduce((bytes: Uint8Array, name, i) => {
    if (name === PDFName.of("FlateDecode")) return inflated(bytes, most);
    // Packed another way: this step alone, by the library's own reader.
    const step = dict.clone();
    step.set(FILTER, name);
    const its = parms instanceof PDFArray ? parms.lookup(i) : parms;
    if (its) step.set(PARMS, its);
    else step.delete(PARMS);
    return inPieces(PDFRawStream.of(step, bytes), most);
  }, contents);
}

// The usual packing. Read as the library reads it: by its header, with the sum
// at its end left unchecked, and a cut-short one as far as it goes.
function inflated(bytes: Uint8Array, most: number): Uint8Array {
  const [method = 0, flags = 0] = bytes;
  if ((method & 15) !== 8 || ((method << 8) + flags) % 31 || flags & 32) throw new Error("The stream isn't packed as it says.");
  return inflateRawSync(bytes.subarray(2), { maxOutputLength: most, finishFlush: constants.Z_SYNC_FLUSH });
}

const PIECE = 65_536;
function inPieces(stream: PDFRawStream, most: number): Uint8Array {
  const reader = decodePDFRawStream(stream);
  for (let size = 0, read = -1; read; size += read) {
    if (size > most) throw new RangeError("The stream unpacks to more than there's room for.");
    read = reader.getBytes(PIECE).length;
  }
  return reader.decode();
}

// ── The lists a PDF keeps its objects in ──
//
// The library unpacks these while it opens a file, in one of two places, and
// goes on past one that fails. So both ask the ceiling of the file being opened,
// if there's one, and whoever opened the file asks it afterwards whether it was
// passed (`over`).

const opening = new AsyncLocalStorage<Ceiling>();

// Opens a file (`load`) under this ceiling.
export const underCeiling = <T>(ceiling: Ceiling, load: () => Promise<T>): Promise<T> => opening.run(ceiling, load);

// The same list, unpacked: what was measured is what's read.
function plain(list: PDFRawStream, ceiling: Ceiling, weight?: number): PDFRawStream {
  const bytes = ceiling.unpack(list, weight);
  const dict = list.dict.clone();
  dict.delete(FILTER);
  dict.delete(PARMS);
  return PDFRawStream.of(dict, bytes);
}

// Two objects of a list may be given the same place in it, and each is read, so
// they're measured as they're read too.
class MeasuredList extends PDFObjectStreamParser {
  private depth = 0;
  constructor(
    list: PDFRawStream,
    waits: (() => boolean) | undefined,
    private readonly ceiling: Ceiling,
  ) {
    super(list, waits);
  }
  parseObject(ref?: PDFRef) {
    const from = this.bytes.offset();
    this.depth++;
    const object = super.parseObject(ref);
    this.depth--;
    if (!this.depth) this.ceiling.spend((this.bytes.offset() - from) * AS_OBJECTS);
    return object;
  }
}

const listOf = PDFObjectStreamParser.forStream;
PDFObjectStreamParser.forStream = (list, waits) => {
  const ceiling = opening.getStore();
  return ceiling ? new MeasuredList(plain(list, ceiling, AS_OBJECTS), waits, ceiling) : listOf(list, waits);
};

// The list of where each object is says how many it has, which may be a billion
// in a few bytes.
const placesOf = PDFXRefStreamParser.forStream;
PDFXRefStreamParser.forStream = (list) => {
  const ceiling = opening.getStore();
  if (!ceiling) return placesOf(list);
  const parts = list.dict.lookupMaybe(PDFName.of("Index"), PDFArray);
  const counts = parts ? parts.asArray().flatMap((_, i) => (i % 2 ? [parts.lookup(i, PDFNumber)] : [])) : [list.dict.lookup(PDFName.of("Size"), PDFNumber)];
  for (const count of counts) ceiling.spend(count.asNumber() * LEAST);
  return placesOf(plain(list, ceiling));
};
