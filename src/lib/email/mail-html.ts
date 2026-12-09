// The HTML of mail written in a mail client, cleaned to keep: Julian's mail
// from Gmail, replies on a project's reply address and mail to julian@. Only
// the formatting a person writes survives (paragraphs, line breaks, bold,
// italics, underline, strike-through, lists, quotes and links); every other
// tag goes and keeps its text, and a few go with their text (scripts,
// styles, the head, templates). A link keeps its address alone, and only an
// absolute web, mail or phone one. The quoted history Gmail and Apple Mail
// wrap goes with its content, as stripQuoted cuts it from the text, and any
// sign-in link loses its token. The result is stored, never shown as raw
// HTML. Pure.

import sanitizeHtml from "sanitize-html";
import { htmlText, withoutSignInTokens } from "./inbound";

// The longest cleaned HTML kept; a longer one is left out and the row keeps
// its text alone.
export const MAIL_HTML_MAX = 100_000;

// The longest HTML cleaned at all, a bound on the work one email can make.
// Far more than any written email; past it the row keeps its text alone.
const MAIL_HTML_INPUT_MAX = 1_000_000;

const KEPT_TAGS = ["p", "br", "strong", "em", "u", "s", "ul", "ol", "li", "blockquote", "a"];

// Tags kept under another name.
const RENAMED: Record<string, string> = { div: "p", b: "strong", i: "em", strike: "s", del: "s" };

// Tags that go with everything inside them.
const DROPPED_WITH_TEXT = [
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

// An absolute http or https address, or a mailto or tel link. Anything else
// (a relative or scheme-less address, a protocol-relative one, javascript:,
// data:) loses its href.
const SAFE_HREF = /^(?:https?:\/\/[^\s/]|mailto:|tel:)/i;

const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: KEPT_TAGS,
  allowedAttributes: { a: ["href"], blockquote: [QUOTE_MARKER] },
  allowedSchemes: ["http", "https", "mailto", "tel"],
  allowedSchemesByTag: {},
  allowProtocolRelative: false,
  disallowedTagsMode: "discard",
  nonTextTags: DROPPED_WITH_TEXT,
  transformTags: {
    "*": (tagName, attribs) => {
      if (isQuoteBlock(tagName, attribs)) return { tagName: "blockquote", attribs: { [QUOTE_MARKER]: "1" } };
      const rest = { ...attribs };
      delete rest[QUOTE_MARKER];
      if (tagName === "a") {
        const href = rest.href?.trim();
        return { tagName, attribs: href && SAFE_HREF.test(href) ? { href } : {} };
      }
      return { tagName: RENAMED[tagName] ?? tagName, attribs: rest };
    },
  },
  exclusiveFilter: (frame) => frame.attribs[QUOTE_MARKER] === "1",
};

// The HTML of a received or sent email as it is kept, or undefined when
// there's none to keep: no HTML, nothing left to read once cleaned, or more
// than MAIL_HTML_MAX characters.
export function cleanMailHtml(html: string | null | undefined): string | undefined {
  if (!html || html.length > MAIL_HTML_INPUT_MAX) return undefined;
  const clean = withoutSignInTokens(sanitizeHtml(html, OPTIONS)).trim();
  if (!clean || clean.length > MAIL_HTML_MAX || !htmlText(clean).trim()) return undefined;
  return clean;
}
