// Written text as HTML and as plain text, for the browser and the server
// alike. The one rule for a link's address (isSafeHref); the parser that
// reads stored or edited HTML into a tree of the tags writing may hold
// (parseRich); that tree as text (textOf) and as canonical HTML
// (serializeRich); plain text as HTML (textToHtml) and, for rows written
// before HTML was kept, as named links (textNodes); what shows beside a
// link (linkBeside); and how long writing may be in each place
// (RICH_LIMITS); and the blanks still left to fill (unfilledParts). The
// server cleans what a browser sends (cleanWrittenHtml in
// src/lib/email/mail-html.ts) and keeps the text this file derives from it,
// so the browser and the server read the same words. Pure: it imports
// nothing server-only, so a client component may use it.

import { Parser } from "htmlparser2";
import { linkParts } from "./linkify";

// ── Links ──

// An absolute http or https address, or a mailto or tel link. Anything else
// (a relative or scheme-less address, a protocol-relative one, javascript:,
// data:) is no link: the cleaners take its href off, the editor won't make
// it, and the renderers draw its words alone.
export const SAFE_HREF = /^(?:https?:\/\/[^\s/]|mailto:|tel:)/i;

export function isSafeHref(href: string | null | undefined): boolean {
  return typeof href === "string" && SAFE_HREF.test(href.trim());
}

const WEB = /^https?:\/\//i;

// A web address's host, without "www.", or the address itself when it
// doesn't parse. "" for a mailto or tel link, which has no host.
export function hostOf(href: string): string {
  try {
    return new URL(href).hostname.replace(/^www\./, "");
  } catch {
    return href;
  }
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

// What shows beside a link, and in its text form when the link is an email
// or phone one: a web link's host without "www." (punycode for an
// international name, and the real host past any "name@" in front of it);
// an email link's recipients, its address and any to, cc and bcc, decoded
// and comma-joined; a phone link's number. "" for anything else.
export function linkBeside(href: string): string {
  const h = href.trim();
  if (WEB.test(h)) return hostOf(h);
  if (/^mailto:/i.test(h)) {
    const rest = h.slice("mailto:".length);
    const query = rest.indexOf("?");
    const found: string[] = [];
    const add = (value: string) => {
      for (const part of decoded(value).split(",")) {
        const address = part.trim();
        if (address && !found.includes(address)) found.push(address);
      }
    };
    add(query === -1 ? rest : rest.slice(0, query));
    if (query !== -1) {
      for (const pair of rest.slice(query + 1).split("&")) {
        const eq = pair.indexOf("=");
        const name = decoded(eq === -1 ? pair : pair.slice(0, eq)).trim().toLowerCase();
        if (eq !== -1 && (name === "to" || name === "cc" || name === "bcc")) add(pair.slice(eq + 1));
      }
    }
    return found.join(", ");
  }
  if (/^tel:/i.test(h)) return decoded(h.slice("tel:".length)).trim();
  return "";
}

// Words and addresses compared as a reader would: without case, scheme or a
// closing "/".
const plain = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/^(?:https?:\/\/|mailto:|tel:)/, "")
    .replace(/\/+$/, "");

// What shows beside a link drawn with these words: its linkBeside, or
// nothing when the words already are that host, address or number, or the
// link's whole address. A web link with a name in front of its host always
// shows the real host, and one with an international host is compared as
// the browser reads it (punycode), so words that copy a lookalike address
// never hide where it goes.
export function shownBeside(href: string, words: string): string | undefined {
  const beside = linkBeside(href);
  if (!beside) return undefined;
  let address = href;
  if (WEB.test(href.trim())) {
    try {
      const url = new URL(href.trim());
      if (url.username || url.password) return beside;
      if (url.hostname.split(".").some((label) => label.startsWith("xn--"))) address = url.href;
    } catch {
      // Compared as written.
    }
  }
  const w = plain(words).replace(/^www\./, "");
  return w === plain(beside).replace(/^www\./, "") || w === plain(address).replace(/^www\./, "") ? undefined : beside;
}

// A link's address as its text form gives it: a web link's whole address,
// an email or phone link's address or number without its scheme.
function addressOfLink(href: string): string {
  const h = href.trim();
  return WEB.test(h) ? h : linkBeside(h) || h;
}

// Whether a link's words are its address, with or without the scheme (or it
// has none), so its text form gives the address once.
function wordsAreAddress(words: string, href: string): boolean {
  const w = plain(words);
  return !w || w === plain(href) || w === plain(addressOfLink(href));
}

// A site link's words for one project: a callback, or a map from address to
// words (which a server component can hand to a client one). A link it
// names is the site's own.
export type SiteWords = ((href: string) => string | undefined) | Readonly<Record<string, string>>;

export function siteWordsOf(words: SiteWords | undefined): (href: string) => string | undefined {
  if (!words) return () => undefined;
  if (typeof words === "function") return words;
  return (href) => (Object.hasOwn(words, href) ? words[href] : undefined);
}

// ── The tree ──

// What writing may hold, and nothing else: paragraphs, line breaks, bold,
// italics, underline, strike-through (kept from received mail; the editor
// can't make it), lists, quotes and links. A link keeps its address alone.
export type RichMark = "strong" | "em" | "u" | "s";
export type RichInline =
  | { type: "text"; text: string }
  | { type: "br" }
  | { type: RichMark; children: RichInline[] }
  | { type: "a"; href: string; children: RichInline[] };
export type RichBlock =
  | { type: "p"; children: RichInline[] }
  | { type: "ul" | "ol"; children: RichItem[] }
  | { type: "blockquote"; children: RichBlock[] };
// A list item: its words first, then any list or quote inside it.
export type RichItem = { type: "li"; children: (RichInline | RichBlock)[] };
export type RichNode = RichBlock | RichItem | RichInline;

const MARKS: readonly RichMark[] = ["strong", "em", "u", "s"];
const isMark = (tag: string): tag is RichMark => (MARKS as readonly string[]).includes(tag);

export function isInline(node: RichNode): node is RichInline {
  return node.type === "text" || node.type === "br" || node.type === "a" || isMark(node.type);
}

// The tags the cleaners keep, the ones kept under another name, and the
// ones that go with everything inside them. src/lib/email/mail-html.ts
// cleans with these, and parseRich reads with them again.
export const RICH_TAGS = ["p", "br", "strong", "em", "u", "s", "ul", "ol", "li", "blockquote", "a"];
export const RENAMED_TAGS: Readonly<Record<string, string>> = {
  div: "p",
  b: "strong",
  i: "em",
  strike: "s",
  del: "s",
};
export const DROPPED_WITH_TEXT = [
  "script",
  "style",
  "textarea",
  "option",
  "xmp",
  "noscript",
  "head",
  "title",
  "template",
];
const DROPPED = new Set(DROPPED_WITH_TEXT);
const HANDLED = new Set(RICH_TAGS);

// Nodes as blocks: words loose beside blocks become a paragraph of their own.
export function asBlocks(nodes: readonly RichNode[]): RichNode[] {
  const out: RichNode[] = [];
  let loose: RichInline[] = [];
  for (const node of nodes) {
    if (isInline(node)) {
      loose.push(node);
      continue;
    }
    if (loose.length) out.push({ type: "p", children: loose });
    loose = [];
    out.push(node);
  }
  if (loose.length) out.push({ type: "p", children: loose });
  return out;
}

// The words of inline nodes on one line: a line break reads as a space.
export function wordsOf(nodes: readonly RichNode[]): string {
  const words = (list: readonly RichNode[]): string =>
    list
      .map((n) => (n.type === "text" ? n.text : n.type === "br" ? " " : "children" in n ? words(n.children) : ""))
      .join("");
  return words(nodes).replace(/\s+/g, " ").trim();
}

// ── Reading HTML ──

// While reading: a stretch of words with the marks and link around it, or a
// line break. `link` numbers the link the words sit in, so two links to one
// address on either side of a line break stay two.
type Run = { br: boolean; text: string; marks: RichMark[]; href?: string; link?: number };
type Para = { kind: "p"; runs: Run[] };
type List = { kind: "list"; type: "ul" | "ol"; items: Item[] };
type Quote = { kind: "quote"; blocks: Block[] };
type Block = Para | List | Quote;
// An item's words, and the lists and quotes inside it, in order. A paragraph
// inside an item is unwrapped: the next one starts on a new line.
type Item = { content: (Run[] | Block)[]; pendingBreak: boolean };

type BlocksFrame = { tag: "root" | "blockquote"; blocks: Block[]; para?: Para };
// "implicit": opened by the reader, around an item that stood outside any
// list or words that stood loose in one.
type ListFrame = { tag: "ul" | "ol"; list: List; implicit?: boolean };
type ItemFrame = { tag: "li"; item: Item; implicit?: boolean };
type ContainerFrame = BlocksFrame | ListFrame | ItemFrame;
type Frame = ContainerFrame | { tag: "p"; owner: ContainerFrame } | { tag: RichMark } | { tag: "a" };

// How many tags may be open at once while reading. Lists, quotes and marks
// nest a few deep in real writing and some dozens in a long quoted thread.
const MAX_NESTING = 100;
const DIRECTION_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/g;

const isContainer = (f: Frame): f is ContainerFrame =>
  f.tag === "root" || f.tag === "blockquote" || f.tag === "ul" || f.tag === "ol" || f.tag === "li";
const holdsBlocks = (f: ContainerFrame): f is BlocksFrame => f.tag === "root" || f.tag === "blockquote";
const isList = (f: ContainerFrame): f is ListFrame => f.tag === "ul" || f.tag === "ol";

function newItem(list: List): Item {
  const item: Item = { content: [], pendingBreak: false };
  list.items.push(item);
  return item;
}

// HTML (stored, cleaned, or straight from the editor) as a tree of what
// writing may hold, in one canonical shape whatever wrote it. Tags are
// checked again: one outside the list keeps its words (or loses them, for a
// script, a style and the like), a div, b, i, strike or del is read as its
// kept name, and a link keeps its address only when isSafeHref takes it,
// else its words are plain. A paragraph inside a paragraph splits it, a
// paragraph inside a list item is unwrapped, a link inside a link is words
// of the outer one, and words loose beside blocks become a paragraph (in a
// list, an item). Spaces are read as a browser shows them, entities are
// decoded, and empty paragraphs, items, lists, quotes and links, and line
// breaks at either end of a paragraph, are dropped. Nesting stops at
// MAX_NESTING open tags: a tag deeper than that is read as its words, so a
// tree is never deeper than the code that draws it can go. The direction
// overrides and isolates (U+202A to U+202E, U+2066 to U+2069) are taken out
// of the words, so no text can turn round the host shown beside a link.
export function parseRich(html: string | null | undefined): RichBlock[] {
  if (!html) return [];
  const root: BlocksFrame = { tag: "root", blocks: [] };
  const stack: Frame[] = [root];
  const marks: Record<RichMark, number> = { strong: 0, em: 0, u: 0, s: 0 };
  let linkDepth = 0;
  let href: string | undefined;
  let link = 0;
  let skip = 0;
  // Tags read as their words past the nesting cap, by name, so each one's
  // closing tag is matched to it rather than to an open tag outside.
  const flattened: Record<string, number> = {};

  const container = (): ContainerFrame => {
    for (let i = stack.length - 1; i >= 0; i--) {
      const frame = stack[i];
      if (isContainer(frame)) return frame;
    }
    return root;
  };
  const unwind = (frame: Frame) => {
    if (frame.tag === "a") {
      linkDepth--;
      if (!linkDepth) href = undefined;
    } else if (isMark(frame.tag)) {
      marks[frame.tag]--;
    } else if (frame.tag === "p") {
      const owner = frame.owner;
      if (owner.tag === "li") owner.item.pendingBreak = true;
      else if (holdsBlocks(owner)) owner.para = undefined;
    }
  };
  const popFrom = (frame: Frame) => {
    const at = stack.lastIndexOf(frame);
    if (at < 1) return;
    while (stack.length > at) unwind(stack.pop()!);
  };
  // Where a block goes: an implicit list ends at a block of its own.
  const blockContainer = (): ContainerFrame => {
    const c = container();
    if (isList(c) && c.implicit) {
      popFrom(c);
      return container();
    }
    return c;
  };
  const attach = (c: ContainerFrame, block: Block) => {
    if (holdsBlocks(c)) {
      c.para = undefined;
      c.blocks.push(block);
    } else if (c.tag === "li") {
      c.item.content.push(block);
      c.item.pendingBreak = false;
    } else {
      (c.list.items[c.list.items.length - 1] ?? newItem(c.list)).content.push(block);
    }
  };
  const addRun = (run: Run) => {
    const blank = !run.br && !run.text.trim();
    let c = container();
    if (isList(c) && c.implicit) {
      if (blank) return;
      popFrom(c);
      c = container();
    }
    if (holdsBlocks(c)) {
      if (!c.para) {
        if (blank) return;
        c.para = { kind: "p", runs: [] };
        c.blocks.push(c.para);
      }
      c.para.runs.push(run);
      return;
    }
    let itemFrame: ItemFrame;
    if (isList(c)) {
      if (blank) return;
      itemFrame = { tag: "li", item: newItem(c.list), implicit: true };
      stack.push(itemFrame);
    } else {
      itemFrame = c as ItemFrame;
    }
    const item = itemFrame.item;
    let last = item.content[item.content.length - 1];
    if (!blank && item.pendingBreak) {
      if (Array.isArray(last) && last.some((r) => !r.br && r.text.trim())) last.push({ br: true, text: "", marks: [] });
      item.pendingBreak = false;
    }
    if (!Array.isArray(last)) {
      last = [];
      item.content.push(last);
    }
    last.push(run);
  };

  const parser = new Parser(
    {
      onopentag(raw, attribs) {
        if (DROPPED.has(raw)) {
          skip++;
          return;
        }
        if (skip) return;
        const name = RENAMED_TAGS[raw] ?? raw;
        if (name !== "br" && HANDLED.has(name) && stack.length >= MAX_NESTING) {
          flattened[name] = (flattened[name] ?? 0) + 1;
          // A block read as its words still starts a line.
          if (!isMark(name) && name !== "a") addRun({ br: true, text: "", marks: [] });
          return;
        }
        if (name === "p") {
          const c = blockContainer();
          if (holdsBlocks(c)) {
            c.para = { kind: "p", runs: [] };
            c.blocks.push(c.para);
            stack.push({ tag: "p", owner: c });
          } else if (c.tag === "li") {
            c.item.pendingBreak = true;
            stack.push({ tag: "p", owner: c });
          } else {
            const itemFrame: ItemFrame = { tag: "li", item: newItem((c as ListFrame).list), implicit: true };
            stack.push(itemFrame, { tag: "p", owner: itemFrame });
          }
        } else if (name === "br") {
          addRun({ br: true, text: "", marks: [] });
        } else if (name === "ul" || name === "ol") {
          const list: List = { kind: "list", type: name, items: [] };
          attach(blockContainer(), list);
          stack.push({ tag: name, list });
        } else if (name === "li") {
          let c = container();
          if (c.tag === "li" && c.implicit) {
            popFrom(c);
            c = container();
          }
          if (isList(c)) {
            stack.push({ tag: "li", item: newItem(c.list) });
            return;
          }
          const list: List = { kind: "list", type: "ul", items: [] };
          attach(c, list);
          stack.push({ tag: "ul", list, implicit: true }, { tag: "li", item: newItem(list) });
        } else if (name === "blockquote") {
          const quote: Quote = { kind: "quote", blocks: [] };
          attach(blockContainer(), quote);
          stack.push({ tag: "blockquote", blocks: quote.blocks });
        } else if (isMark(name)) {
          marks[name]++;
          stack.push({ tag: name });
        } else if (name === "a") {
          linkDepth++;
          if (linkDepth === 1) {
            const h = attribs.href?.trim();
            href = h && isSafeHref(h) ? h : undefined;
            link++;
          }
          stack.push({ tag: "a" });
        }
      },
      ontext(text) {
        if (skip) return;
        const words = text.replace(DIRECTION_CONTROLS, "");
        addRun({ br: false, text: words, marks: MARKS.filter((m) => marks[m] > 0), href, link: href ? link : undefined });
      },
      onclosetag(raw) {
        if (DROPPED.has(raw)) {
          skip = Math.max(0, skip - 1);
          return;
        }
        if (skip) return;
        const name = RENAMED_TAGS[raw] ?? raw;
        if (!HANDLED.has(name) || name === "br") return;
        if (flattened[name]) {
          flattened[name]--;
          return;
        }
        for (let i = stack.length - 1; i > 0; i--) {
          if (stack[i].tag === name) {
            popFrom(stack[i]);
            return;
          }
        }
      },
    },
    { decodeEntities: true },
  );
  parser.write(html);
  parser.end();
  return finishBlocks(root.blocks);
}

function finishBlocks(blocks: readonly Block[]): RichBlock[] {
  const out: RichBlock[] = [];
  for (const block of blocks) {
    if (block.kind === "p") {
      const children = finishRuns(block.runs);
      if (children.length) out.push({ type: "p", children });
    } else if (block.kind === "list") {
      const items = block.items.map(finishItem).filter((item) => item.children.length);
      if (items.length) out.push({ type: block.type, children: items });
    } else {
      const children = finishBlocks(block.blocks);
      if (children.length) out.push({ type: "blockquote", children });
    }
  }
  return out;
}

function finishItem(item: Item): RichItem {
  const children: (RichInline | RichBlock)[] = [];
  for (const part of item.content) {
    if (!Array.isArray(part)) {
      children.push(...finishBlocks([part]));
      continue;
    }
    const inline = finishRuns(part);
    if (!inline.length) continue;
    // Words on both sides of a block that came to nothing.
    const prev = children[children.length - 1];
    if (prev && isInline(prev)) children.push({ type: "br" });
    children.push(...inline);
  }
  return { type: "li", children };
}

// A block's words as a browser shows them: each run of spaces one space,
// none at the start or end of a line, no line break at either end, and a
// line break carrying the marks and link the words on both sides share.
function finishRuns(input: readonly Run[]): RichInline[] {
  const runs: Run[] = [];
  let space = true;
  let last: Run | undefined;
  const endLine = () => {
    if (last) last.text = last.text.replace(/ $/, "");
    last = undefined;
  };
  for (const run of input) {
    if (run.br) {
      endLine();
      space = true;
      runs.push({ ...run });
      continue;
    }
    let text = run.text.replace(/\s+/g, " ");
    if (space) text = text.replace(/^ /, "");
    if (!text) continue;
    const kept = { ...run, text };
    runs.push(kept);
    last = kept;
    space = text.endsWith(" ");
  }
  endLine();
  const kept = runs.filter((r) => r.br || r.text);
  let start = 0;
  let end = kept.length;
  while (start < end && kept[start].br) start++;
  while (end > start && kept[end - 1].br) end--;
  const line = kept.slice(start, end);
  if (!line.some((r) => !r.br)) return [];
  const before: (Run | undefined)[] = [];
  let prev: Run | undefined;
  for (const run of line) {
    before.push(prev);
    if (!run.br) prev = run;
  }
  let next: Run | undefined;
  for (let i = line.length - 1; i >= 0; i--) {
    const run = line[i];
    if (!run.br) {
      next = run;
      continue;
    }
    const a = before[i]!;
    const b = next!;
    run.marks = a.marks.filter((m) => b.marks.includes(m));
    run.href = a.href && a.link === b.link ? a.href : undefined;
  }
  return buildInline(line);
}

// Runs as nested nodes, a link outside its marks and the marks in one order,
// with runs that share them merged.
function buildInline(runs: readonly Run[]): RichInline[] {
  const root: RichInline[] = [];
  const open: { key: string; children: RichInline[] }[] = [];
  for (const run of runs) {
    const keys = [...(run.href ? [`a ${run.href}`] : []), ...run.marks];
    let same = 0;
    while (same < open.length && same < keys.length && open[same].key === keys[same]) same++;
    open.length = same;
    for (const key of keys.slice(same)) {
      const children: RichInline[] = [];
      const node: RichInline = key.startsWith("a ")
        ? { type: "a", href: key.slice(2), children }
        : { type: key as RichMark, children };
      (open.length ? open[open.length - 1].children : root).push(node);
      open.push({ key, children });
    }
    const target = open.length ? open[open.length - 1].children : root;
    if (run.br) {
      target.push({ type: "br" });
    } else {
      const prev = target[target.length - 1];
      if (prev?.type === "text") prev.text += run.text;
      else target.push({ type: "text", text: run.text });
    }
  }
  return root;
}

// ── Writing HTML ──

const escapeText = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttribute = (text: string) => escapeText(text).replace(/"/g, "&quot;");

// The tree as HTML: the canonical form stored and compared.
export function serializeRich(nodes: readonly RichNode[]): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case "text":
          return escapeText(node.text);
        case "br":
          return "<br>";
        case "a":
          return `<a href="${escapeAttribute(node.href)}">${serializeRich(node.children)}</a>`;
        default:
          return `<${node.type}>${serializeRich(node.children)}</${node.type}>`;
      }
    })
    .join("");
}

// Whether two HTML values hold the same writing, compared in canonical form.
export function sameRich(a: string | null | undefined, b: string | null | undefined): boolean {
  return serializeRich(parseRich(a)) === serializeRich(parseRich(b));
}

// Whether HTML holds no words at all.
export function isEmptyRich(html: string | null | undefined): boolean {
  return !textOf(parseRich(html)).trim();
}

// ── As text ──

type Token = { kind: "text"; text: string } | { kind: "link"; href: string; words: string };

function lineTokens(nodes: readonly RichNode[]): Token[][] {
  const lines: Token[][] = [[]];
  const walk = (list: readonly RichNode[]) => {
    for (const node of list) {
      const line = lines[lines.length - 1];
      if (node.type === "text") {
        line.push({ kind: "text", text: node.text });
      } else if (node.type === "br") {
        lines.push([]);
      } else if (node.type === "a") {
        // A space at either end of a link's words stays beside its text form.
        const words = wordsOf(node.children);
        const raw = wordsOf([{ type: "text", text: "x" }, ...node.children, { type: "text", text: "x" }]);
        if (raw.startsWith("x ") && words) line.push({ kind: "text", text: " " });
        line.push({ kind: "link", href: node.href, words });
        if (raw.endsWith(" x") && words) line.push({ kind: "text", text: " " });
      } else if ("children" in node) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return lines;
}

// A link in the text form: "words: address" alone on its line, "words
// (address)" with anything else on it, and the address alone when the words
// are the address. An email or phone link's address has no scheme.
function linkText(href: string, words: string, alone: boolean): string {
  const address = addressOfLink(href);
  if (wordsAreAddress(words, href)) return address;
  return alone ? `${words}: ${address}` : `${words} (${address})`;
}

function inlineLines(nodes: readonly RichNode[], wordsOnly: boolean): string[] {
  return lineTokens(nodes).map((line) => {
    const links = line.filter((t) => t.kind === "link");
    const alone = links.length === 1 && line.every((t) => t.kind === "link" || !t.text.trim());
    return line
      .map((t) => (t.kind === "text" ? t.text : wordsOnly ? t.words : linkText(t.href, t.words, alone)))
      .join("")
      .replace(/\s+/g, " ")
      .trim();
  });
}

const indent = (text: string, pad: string) =>
  text
    .split("\n")
    .map((line) => (line ? pad + line : line))
    .join("\n");

function itemText(item: RichItem, marker: string, wordsOnly: boolean): string {
  const lines: string[] = [];
  const add = (line: string) => lines.push(lines.length ? (line ? `  ${line}` : "") : marker + line);
  let loose: RichNode[] = [];
  const flush = () => {
    if (loose.length) inlineLines(loose, wordsOnly).forEach(add);
    loose = [];
  };
  for (const child of item.children) {
    if (isInline(child)) {
      loose.push(child);
      continue;
    }
    flush();
    const text = blockText(child, wordsOnly);
    if (text) text.split("\n").forEach(add);
  }
  flush();
  return lines.join("\n").replace(/\s+$/, "");
}

function blockText(node: RichBlock | RichItem, wordsOnly: boolean): string {
  switch (node.type) {
    case "p":
      return inlineLines(node.children, wordsOnly).join("\n").replace(/^\n+|\n+$/g, "");
    case "ul":
    case "ol":
      return node.children
        .map((item, i) => itemText(item, node.type === "ol" ? `${i + 1}. ` : "- ", wordsOnly))
        .filter((text) => text.trim())
        .join("\n");
    case "li":
      return itemText(node, "- ", wordsOnly);
    case "blockquote":
      return indent(blocksText(node.children, wordsOnly), "    ");
  }
}

function blocksText(nodes: readonly RichNode[], wordsOnly: boolean): string {
  let out = "";
  let prev: string | undefined;
  const add = (type: string, text: string) => {
    if (!text.trim()) return;
    if (out) out += (type === "ul" || type === "ol") && prev === "p" ? "\n" : "\n\n";
    out += text;
    prev = type;
  };
  let loose: RichNode[] = [];
  const flush = () => {
    if (loose.length) add("p", inlineLines(loose, wordsOnly).join("\n").replace(/^\n+|\n+$/g, ""));
    loose = [];
  };
  for (const node of nodes) {
    if (isInline(node)) {
      loose.push(node);
      continue;
    }
    flush();
    add(node.type, blockText(node, wordsOnly));
  }
  flush();
  return out;
}

// The tree as plain text: the email's text part, body_text, what prompts and
// the quote checks read. A link reads "words: address" when it is alone on
// its line, "words (address)" when anything else is on it (closing
// punctuation included), and the address alone when its words are the
// address; an email or phone link's address has no "mailto:" or "tel:".
// Lists read as "- " and "1. " lines, nested ones indented two spaces, with
// no blank line between items, and a list right after a paragraph starts on
// the next line. A quote's lines are indented four spaces. Every other block
// is set apart by one blank line. `"words"` gives each link as its words
// alone (a snippet).
export function textOf(nodes: readonly RichNode[], mode?: "words"): string {
  return blocksText(nodes, mode === "words")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\n+/, "")
    .replace(/\s+$/, "");
}

// A line of plain text that is a list item: "- " and something after it.
const LIST_LINE = /^- (.+)$/;

// Plain text in one shape: line ends as "\n", each run of spaces and tabs
// one space, each line trimmed, a run of "- " lines straight after the line
// before it and one blank line before the next line that isn't one (as
// textOf writes a list after a paragraph), never more than one blank line,
// and the whole trimmed. For any text, textOf(parseRich(textToHtml(t)))
// gives normaliseText(t), and textOf's output for writing with no quote or
// nested list is unchanged by it.
export function normaliseText(text: string): string {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim());
  const out: string[] = [];
  for (const line of lines) {
    if (LIST_LINE.test(line)) {
      let end = out.length;
      while (end && !out[end - 1]) end--;
      if (end && !LIST_LINE.test(out[end - 1])) out.length = end;
      out.push(line);
    } else {
      if (line && out.length && LIST_LINE.test(out[out.length - 1])) out.push("");
      out.push(line);
    }
  }
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ── Plain text as HTML ──

// One piece of a line of text: words, a web address (a link whose words are
// the address), or a link marker ("[[proposal]]", any case, spaces inside
// the brackets allowed), keyed by its lower-case name.
export type TextPart = { text: string; href?: string; marker?: string };

// A link marker in text a template or a model wrote (src/lib/email/link-markers.ts).
export const MARKER_PATTERN = "\\[\\[\\s*([A-Za-z0-9][A-Za-z0-9-]{0,62})\\s*\\]\\]";

function pushWords<P extends { text: string; href?: string }>(parts: P[], text: string, make: (text: string) => P) {
  if (!text) return;
  const prev = parts[parts.length - 1];
  if (prev && !prev.href && !("marker" in prev && prev.marker)) prev.text += text;
  else parts.push(make(text));
}

// A line split into words, web addresses (whole, as linkParts finds them,
// and only ones isSafeHref takes) and, with `markers`, link markers, before
// anything is escaped. The one splitter for textToHtml and for richFromText
// in src/lib/email/link-markers.ts.
export function splitText(line: string, { markers = false }: { markers?: boolean } = {}): TextPart[] {
  const parts: TextPart[] = [];
  const words = (text: string) => {
    for (const part of linkParts(text)) {
      if (part.href && isSafeHref(part.href)) parts.push({ text: part.text, href: part.href });
      else pushWords(parts, part.text, (t) => ({ text: t }));
    }
  };
  if (!markers) {
    words(line);
    return parts;
  }
  let last = 0;
  for (const match of line.matchAll(new RegExp(MARKER_PATTERN, "g"))) {
    const at = match.index ?? 0;
    words(line.slice(last, at));
    parts.push({ text: match[0], marker: match[1].toLowerCase() });
    last = at + match[0].length;
  }
  words(line.slice(last));
  return parts;
}

// Plain text as blocks, the one block builder: normaliseText first, then a
// blank line between paragraphs, a line break between lines, and each run
// of "- " lines a list. `inline` makes each line's (or item's) nodes.
export function textBlocks(text: string, inline: (line: string) => RichInline[]): RichBlock[] {
  const blocks: RichBlock[] = [];
  for (const chunk of normaliseText(text).split("\n\n")) {
    let para: RichInline[] | undefined;
    let list: RichItem[] | undefined;
    for (const line of chunk.split("\n")) {
      if (!line) continue;
      const item = LIST_LINE.exec(line);
      if (item) {
        para = undefined;
        if (!list) {
          list = [];
          blocks.push({ type: "ul", children: list });
        }
        list.push({ type: "li", children: inline(item[1]) });
        continue;
      }
      list = undefined;
      if (para) {
        para.push({ type: "br" });
      } else {
        para = [];
        blocks.push({ type: "p", children: para });
      }
      para.push(...inline(line));
    }
  }
  return blocks;
}

export const linkNode = (href: string, words: string): RichInline => ({
  type: "a",
  href,
  children: [{ type: "text", text: words }],
});

// Plain text as HTML (the editor's text box when its script fails, an AI
// draft of plain text): paragraphs, line breaks, "- " runs as lists, and
// each whole http(s) address a link whose words are the address. "[[…]]"
// stays words here.
export function textToHtml(text: string): string {
  return serializeRich(
    textBlocks(text, (line) =>
      splitText(line).map((part): RichInline => (part.href ? linkNode(part.href, part.text) : { type: "text", text: part.text })),
    ),
  );
}

// ── Rows kept as text ──

// One piece of a line of received mail's text: words, or an address, either
// bare or in angle brackets ("<https://…>", "<mailto:…>"), as Gmail writes a
// link under its words. `named` marks an angled address with words before
// it on the line (since the line's start or the last angled address).
export type MailPart = { text: string; href?: string; angled?: boolean; named?: boolean };

const ANGLED_PATTERN = "<((?:https?:\\/\\/|mailto:)[^\\s<>]*)>";

// The "words <url>" reader, shared by the old-row rules (textNodes) and a
// row's snippet.
export function mailTextParts(line: string): MailPart[] {
  const parts: MailPart[] = [];
  const bare = (text: string) => {
    for (const part of linkParts(text)) {
      if (part.href && isSafeHref(part.href)) parts.push({ text: part.text, href: part.href });
      else pushWords(parts, part.text, (t) => ({ text: t }));
    }
  };
  let last = 0;
  for (const match of line.matchAll(new RegExp(ANGLED_PATTERN, "gi"))) {
    const at = match.index ?? 0;
    const before = line.slice(last, at);
    bare(before);
    if (isSafeHref(match[1])) parts.push({ text: match[0], href: match[1], angled: true, named: /\S/.test(before) });
    else pushWords(parts, match[0], (t) => ({ text: t }));
    last = at + match[0].length;
  }
  bare(line.slice(last));
  return parts;
}

// A row kept as text, drawn by the named-link rules: a site link reads its
// words from `words`; any other bare address, or one in angle brackets with
// nothing before it, reads its host (an email address for a mailto), or,
// with `hosts: false`, its whole address; and Gmail's "words <url>" keeps
// its words as words, followed by the host (or email address) in brackets
// as the link, or with `hosts: false` by the address, linked. Lines and
// paragraphs as textBlocks makes them.
export function textNodes(
  text: string | null | undefined,
  { words, hosts = true }: { words?: SiteWords; hosts?: boolean } = {},
): RichBlock[] {
  const site = siteWordsOf(words);
  return textBlocks(text ?? "", (line) => {
    const out: RichInline[] = [];
    const addText = (t: string) => {
      const prev = out[out.length - 1];
      if (prev?.type === "text") prev.text += t;
      else out.push({ type: "text", text: t });
    };
    for (const part of mailTextParts(line)) {
      if (!part.href) {
        addText(part.text);
        continue;
      }
      const beside = linkBeside(part.href) || part.href;
      const address = WEB.test(part.href) ? part.href : beside;
      if (part.named) {
        const prev = out[out.length - 1];
        if (prev?.type === "text" && !prev.text.endsWith(" ")) addText(" ");
        if (hosts) {
          addText("(");
          out.push(linkNode(part.href, beside));
          addText(")");
        } else {
          out.push(linkNode(part.href, address));
        }
        continue;
      }
      out.push(linkNode(part.href, site(part.href) ?? (hosts ? beside : address)));
    }
    return out;
  });
}

// The plan's HTML when its text is the plan's text, else nothing: HTML left
// beside a text written by an older page, or by code rolled back, isn't
// shown or edited, and the text is used instead.
export function planHtmlOf(html: string | null | undefined, text: string | null | undefined): string | undefined {
  if (!html) return undefined;
  return textOf(parseRich(html)).trim() === (text ?? "").trim() ? html : undefined;
}

// ── Limits and refusals ──

export type RichLimits = { text: number; html: number; raw: number };

// How long writing may be in each place: its text (links' addresses
// included), its cleaned HTML, and the HTML as sent, checked before it is
// parsed. The routes' schema caps and the cleaner read these. Compose's
// keep the email under Gmail's clip at about 102 KB once the layout is
// around it.
export const RICH_LIMITS = {
  compose: { text: 20_000, html: 50_000, raw: 100_000 },
  portal: { text: 5_000, html: 20_000, raw: 40_000 },
  plan: { text: 10_000, html: 40_000, raw: 80_000 },
} as const satisfies Record<string, RichLimits>;
export type WritingPlace = keyof typeof RICH_LIMITS;

// Why the cleaner wouldn't keep what was written: no words, too long (its
// text, its cleaned HTML, or the HTML as sent), or a link whose address
// isn't a web, email or phone one, named by its words.
export type WrittenRefusal =
  | { refused: "empty" }
  | { refused: "too-long"; over: "raw" | "text" | "html" }
  | { refused: "bad-link"; words: string };

const count = (n: number) => n.toLocaleString("en-US");

// What a route answers a refusal with, in the place it was written. An
// empty plan isn't refused (it clears the plan), so it has no message.
export function refusalMessage(refusal: WrittenRefusal, place: WritingPlace): string | undefined {
  const plan = place === "plan";
  switch (refusal.refused) {
    case "empty":
      return plan ? undefined : "Write a message first.";
    case "too-long":
      if (refusal.over === "text") {
        return plan
          ? `The plan is too long: keep it under ${count(RICH_LIMITS.plan.text)} characters, links included.`
          : `That's too long to send: keep it under ${count(RICH_LIMITS[place].text)} characters, links included.`;
      }
      return plan
        ? "The plan has too much formatting to save. Shorten it or take some formatting out."
        : "That has too much formatting to send. Shorten it or take some formatting out.";
    case "bad-link": {
      const words = refusal.words.replace(/[.,:!?]+$/, "") || refusal.words;
      const shown = words.length > 60 ? `${words.slice(0, 59).trimEnd()}…` : words;
      return `This link can't ${plan ? "be saved" : "go out"}: ${shown}. Use a web address, an email address or a phone number.`;
    }
  }
}

// The words of each link in raw HTML whose address isSafeHref refuses (a
// javascript:, data: or relative one), in order. A link with no address, or
// no words, isn't counted; words inside a script, a style and the like
// aren't read.
export function refusedLinks(html: string): string[] {
  const found: string[] = [];
  let depth = 0;
  let bad = false;
  let words = "";
  let skip = 0;
  const parser = new Parser(
    {
      onopentag(name, attribs) {
        if (DROPPED.has(name)) skip++;
        if (name !== "a") return;
        depth++;
        if (depth === 1) {
          const h = attribs.href?.trim();
          bad = !!h && !isSafeHref(h);
          words = "";
        }
      },
      ontext(text) {
        if (depth && bad && !skip) words += text;
      },
      onclosetag(name) {
        if (DROPPED.has(name)) skip = Math.max(0, skip - 1);
        if (name !== "a" || !depth) return;
        depth--;
        if (depth) return;
        const w = words.replace(/\s+/g, " ").trim();
        if (bad && w) found.push(w);
        bad = false;
      },
    },
    { decodeEntities: true },
  );
  parser.write(html);
  parser.end();
  return found;
}

// ── Blanks ──

// What's still in brackets in an email: an unfilled token, a template's prompt
// ("[2 or 3 of their priorities]"), a placeholder the AI left, a link
// written as "[text](url)" or one that didn't resolve ("[link]"), or a
// "{{token}}" a model or a paste left behind (a template fill never leaves
// one: fillTemplate turns each unfilled token into "[token]"). Compose
// won't send while any remain.
export function unfilledParts(text: string): string[] {
  return [...new Set(text.match(/\[[^\[\]\n]{1,200}\]|\{\{\s*\w+\s*\}\}/g) ?? [])];
}
