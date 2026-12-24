// The HTML of mail written in a mail client, cleaned to keep: Julian's mail
// from Gmail, replies on a project's reply address and mail to julian@. Only
// the formatting a person writes survives (paragraphs, line breaks, bold,
// italics, underline, strike-through, lists, quotes and links); every other
// tag goes and keeps its text, and a few go with their text (scripts,
// styles, the head, templates). A link keeps its address alone, and only one
// isSafeHref takes (an absolute web, mail or phone one). The quoted history
// Gmail and Apple Mail wrap goes with its content, as stripQuoted cuts it
// from the text, and any sign-in link loses its token. Also the cleaner for
// what a browser sends written in the site's editor (cleanWrittenHtml): the
// same rules, its limits checked, and its text derived here. The tag lists
// and the link rule live in src/lib/rich-text.ts, which reads the result
// again. The result is stored, never shown as raw HTML. Pure.

import sanitizeHtml from "sanitize-html";
import { htmlText, withoutSignInTokens } from "./inbound";
import {
  DROPPED_WITH_TEXT,
  isSafeHref,
  parseRich,
  refusedLinks,
  RENAMED_TAGS,
  RICH_TAGS,
  serializeRich,
  textOf,
  type RichLimits,
  type WrittenRefusal,
} from "@/lib/rich-text";

// The longest cleaned HTML kept; a longer one is left out and the row keeps
// its text alone.
export const MAIL_HTML_MAX = 100_000;

// The longest HTML cleaned at all, a bound on the work one email can make.
// Far more than any written email; past it the row keeps its text alone.
const MAIL_HTML_INPUT_MAX = 1_000_000;

// A quote block is kept as a blockquote carrying this marker, and the
// exclusive filter then cuts it, with everything inside, where it closes.
// Cutting at the close keeps every other tag's closing tag as it was opened,
// so the result stays balanced whatever follows the quote. A sender's own
// attribute of this name is taken off every other tag first, so it never
// drops anything. Allowed on blockquote so the filter still sees it at the
// close; no marked tag is ever written out.
const QUOTE_MARKER = "data-mail-quote";

// Gmail's quoted history (class gmail_quote, or gmail_quote_container around
// it and its "On … wrote:" line) and Apple Mail's (<blockquote type="cite">).
// Outlook's has no wrapper, so it stays.
function isQuoteBlock(tag: string, attribs: Record<string, string>): boolean {
  const classes = (attribs.class ?? "").toLowerCase().split(/\s+/);
  if (classes.includes("gmail_quote") || classes.includes("gmail_quote_container")) return true;
  return tag === "blockquote" && (attribs.type ?? "").trim().toLowerCase() === "cite";
}

const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: RICH_TAGS,
  allowedAttributes: { a: ["href"], blockquote: [QUOTE_MARKER] },
  allowedSchemes: ["http", "https", "mailto", "tel"],
  allowedSchemesByTag: {},
  allowProtocolRelative: false,
  disallowedTagsMode: "discard",
  // A tag nested deeper than this keeps its words and loses the tag, so a
  // stored body is never deeper than its readers go (parseRich caps again).
  nestingLimit: 200,
  nonTextTags: DROPPED_WITH_TEXT,
  transformTags: {
    "*": (tagName, attribs) => {
      if (isQuoteBlock(tagName, attribs)) return { tagName: "blockquote", attribs: { [QUOTE_MARKER]: "1" } };
      const rest = { ...attribs };
      delete rest[QUOTE_MARKER];
      if (tagName === "a") {
        const href = rest.href?.trim();
        return { tagName, attribs: href && isSafeHref(href) ? { href } : {} };
      }
      return { tagName: RENAMED_TAGS[tagName] ?? tagName, attribs: rest };
    },
  },
  exclusiveFilter: (frame) => frame.attribs[QUOTE_MARKER] === "1",
};

// sanitize-html stops at 1,000 open tags and drops everything after them,
// with no word that it did.
const PARSER_DEPTH = 1000;

// The HTML cleaned, or undefined when its tags nest as deep as the library
// goes: what came back may have been cut short.
function cleaned(html: string, options: sanitizeHtml.IOptions): string | undefined {
  let open = 0;
  let deepest = 0;
  const clean = sanitizeHtml(html, {
    ...options,
    onOpenTag: () => {
      deepest = Math.max(deepest, ++open);
    },
    onCloseTag: () => {
      open--;
    },
  });
  return deepest < PARSER_DEPTH ? clean : undefined;
}

// The HTML of a received or sent email as it is kept, or undefined when
// there's none to keep: no HTML, nothing left to read once cleaned, more than
// MAIL_HTML_MAX characters, or tags nested too deep to read to the end. The
// row's text is kept either way.
export function cleanMailHtml(html: string | null | undefined): string | undefined {
  if (!html || html.length > MAIL_HTML_INPUT_MAX) return undefined;
  const clean = withoutSignInTokens(cleaned(html, OPTIONS) ?? "").trim();
  if (!clean || clean.length > MAIL_HTML_MAX || !htmlText(clean).trim()) return undefined;
  return clean;
}

// Written in the site's editor, which can't strike through: an s keeps its
// words and loses the tag.
const WRITTEN_OPTIONS: sanitizeHtml.IOptions = {
  ...OPTIONS,
  allowedTags: RICH_TAGS.filter((tag) => tag !== "s"),
};

// What a browser sent from the site's editor (Compose, the portal's message
// box, the plan summary, an AI draft), cleaned to keep: the HTML in
// canonical form (serializeRich) and its text (textOf), which is always
// derived here and never taken from the browser. Refused, with nothing to
// keep, when the HTML as sent is longer than `limits.raw` (checked before
// anything parses it), a link's address isn't one isSafeHref takes (named
// by its words), its tags nest too deep to read to the end, it holds no
// words, or its text or cleaned HTML is past its limit. Attributes the editor adds (target, rel, class) go without a word.
export function cleanWrittenHtml(
  html: string,
  limits: RichLimits,
): { html: string; text: string; refused?: undefined } | WrittenRefusal {
  if (html.length > limits.raw) return { refused: "too-long", over: "raw" };
  const bad = refusedLinks(html)[0];
  if (bad !== undefined) return { refused: "bad-link", words: bad };
  const readable = cleaned(html, WRITTEN_OPTIONS);
  if (readable === undefined) return { refused: "too-long", over: "html" };
  const nodes = parseRich(readable);
  const text = textOf(nodes);
  if (!text.trim()) return { refused: "empty" };
  if (text.length > limits.text) return { refused: "too-long", over: "text" };
  const clean = serializeRich(nodes);
  if (clean.length > limits.html) return { refused: "too-long", over: "html" };
  return { html: clean, text };
}
