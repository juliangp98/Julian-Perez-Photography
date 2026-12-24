// Links in text the site fills or a model writes, as markers ("[[proposal]]")
// that become named links. A registry says what each marker stands for: an
// address, and the words it reads as (LINK_WORDS in src/lib/labels.ts for a
// project's links). Compose fills a template with its link tokens as
// markers (linkTokens) and every other value kept from ever forming one
// (withoutMarkers), so a client's name or venue can't become a link. The AI
// drafter carries markers in its prompt in place of addresses, Julian's own
// addresses swapped for numbered ones (markLinks, registerOwnLinks), and
// only the keys it offered resolve in the answer (resolveDraft). The one
// marker-to-link helper (richFromText) builds the HTML for templates and
// drafts alike, a link's words taking a capital where a line, the subject or
// a sentence starts. Also how the questionnaire's link and wording, and the
// outfit tips, follow the Cc chips in an HTML body (swapQuestionnaire,
// swapOutfitTips). Pure, for the browser and the server.

import { LINK_WORDS, planningCallWords, type LinkWordsKey } from "@/lib/labels";
import { linkParts, neutraliseLinks } from "@/lib/linkify";
import { SURPRISE_TIP } from "@/lib/what-to-wear";
import {
  isInline,
  isSafeHref,
  linkBeside,
  linkNode,
  MARKER_PATTERN,
  parseRich,
  serializeRich,
  splitText,
  textBlocks,
  type RichBlock,
  type RichInline,
  type RichNode,
} from "@/lib/rich-text";

// What a marker stands for: the address it links to and the words it reads
// as. `keepCase` marks words that stay as written at a sentence's start (a
// host, a Studio label, a portfolio's title); words from LINK_WORDS take a
// capital there.
export type LinkEntry = { href: string; words: string; keepCase?: boolean };
// Markers by their lower-case key ("proposal", "discovery-call", "link-1").
export type LinkRegistry = Map<string, LinkEntry>;

// Template tokens by name. A value read from a record can be null where its
// column is empty, so null reads as no value, as it does in fillTemplate.
type TokenSet = Readonly<Record<string, string | null | undefined>>;

// The template tokens that hold a link, and the key each reads as a marker.
// A film's address (`highlightFilmUrl`, `filmUrl`) isn't one: an email shows
// it written out, several full films each after its name.
export const LINK_TOKENS = {
  portalUrl: "portal",
  questionnaireUrl: "questionnaire",
  proposalUrl: "proposal",
  contractUrl: "contract",
  invoiceUrl: "invoice",
  highlightsUrl: "highlights",
  galleryUrl: "gallery",
  timelineUrl: "timeline",
  reviewUrl: "review",
  galleryReviewUrl: "review",
  filmReviewUrl: "review",
  discoveryCallUrl: "discovery-call",
  planningCallUrl: "planning-call",
  sampleGalleryUrl: "sample-gallery",
  packagesUrl: "packages",
  inquireUrl: "inquire",
} as const satisfies Record<string, LinkWordsKey>;

// The tokens a site sentence fills that hold the questionnaire's marker (or
// its address), rather than words a client could have written.
const SITE_LINE_TOKENS = new Set(["questionnaireNudge", "questionnaireAsk"]);

// Each link token with an address isSafeHref takes, in the order above,
// under the key of the first token that holds its address: two tokens on
// one address are one link, with the first one's words.
function tokenLinks(tokens: TokenSet): { token: string; key: LinkWordsKey; href: string }[] {
  const out: { token: string; key: LinkWordsKey; href: string }[] = [];
  const byHref = new Map<string, LinkWordsKey>();
  for (const [token, key] of Object.entries(LINK_TOKENS) as [string, LinkWordsKey][]) {
    const href = tokens[token]?.trim();
    if (!href || !isSafeHref(href)) continue;
    const first = byHref.get(href);
    out.push({ token, key: first ?? key, href });
    if (!first) byHref.set(href, key);
  }
  return out;
}

// The registry a set of template tokens makes: each link token's address
// under its key, with its words from LINK_WORDS. Pass the keyed tokens for
// an email to the couple alone and the unkeyed ones with anyone in Cc, so
// the questionnaire's marker holds the address that email may carry.
// `planningCall` is the kind planningCallFor (src/lib/project-links.ts)
// gives the project's service.
export function linkRegistry(
  tokens: TokenSet,
  { planningCall = "planning" }: { planningCall?: "timeline" | "planning" } = {},
): LinkRegistry {
  const registry: LinkRegistry = new Map();
  for (const { key, href } of tokenLinks(tokens)) {
    if (registry.has(key)) continue;
    registry.set(key, { href, words: key === "planning-call" ? planningCallWords(planningCall) : LINK_WORDS[key] });
  }
  return registry;
}

// Text with "[[" and "]]" (and any longer run of brackets) made single, so
// what a client wrote can never form a marker: "[[contract]]" reads
// "[contract]".
export function withoutMarkers(text: string): string {
  return text.replace(/\[{2,}/g, "[").replace(/\]{2,}/g, "]");
}

// `from` replaced with `to` wherever it stands whole, never where it runs on
// into a longer address (the bare questionnaire address starts the keyed one).
function swapWhole(text: string, from: string, to: string): string {
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`${escaped}(?![\\w&=%-])`, "g"), () => to);
}

// The values fillTemplate fills with: each link token as its marker
// ("[[contract]]", or undefined with no usable address, so the template
// shows "[contractUrl]" or leaves an optional paragraph out), the
// questionnaire line with its marker (in place of the address, if it holds
// that), and every other value through withoutMarkers.
export function linkTokens(tokens: TokenSet): Record<string, string | undefined> {
  const links = tokenLinks(tokens);
  const questionnaire = links.find((l) => l.token === "questionnaireUrl");
  const out: Record<string, string | undefined> = {};
  for (const [token, value] of Object.entries(tokens)) {
    if (Object.hasOwn(LINK_TOKENS, token)) {
      const link = links.find((l) => l.token === token);
      out[token] = link ? `[[${link.key}]]` : undefined;
    } else if (SITE_LINE_TOKENS.has(token)) {
      out[token] = value && questionnaire ? swapWhole(value, questionnaire.href, `[[${questionnaire.key}]]`) : (value ?? undefined);
    } else {
      out[token] = value == null ? undefined : withoutMarkers(value);
    }
  }
  return out;
}

// ── Markers to links ──

const markerRe = () => new RegExp(MARKER_PATTERN, "g");

// The keys of the markers in text, in order, each once.
export function markersIn(text: string): string[] {
  return [...new Set([...text.matchAll(markerRe())].map((m) => m[1].toLowerCase()))];
}

// Whether a link's words stand where a line, the subject or a sentence
// starts: nothing before them on the line, or ". ", "? " or "! ".
const sentenceStart = (before: string) => !before.trim() || /[.?!]\s+$/.test(before);
const withCapital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

function wordsAt(entry: LinkEntry, before: string): string {
  return entry.keepCase || !sentenceStart(before) ? entry.words : withCapital(entry.words);
}

// The registry's entry for a key, when the key is offered and its address is
// one isSafeHref takes.
function entryFor(registry: LinkRegistry, key: string, offered?: ReadonlySet<string>): LinkEntry | undefined {
  if (offered && !offered.has(key)) return undefined;
  const entry = registry.get(key);
  return entry && isSafeHref(entry.href) ? entry : undefined;
}

// Text with markers as blocks: paragraphs, line breaks and "- " runs as
// lists (textBlocks), each marker a link with its words, each whole web
// address a link whose words are the address, and a marker the registry
// doesn't hold (or that wasn't offered) the words "[link]", counted.
function markedBlocks(
  text: string,
  registry: LinkRegistry,
  offered?: ReadonlySet<string>,
): { blocks: RichBlock[]; unresolved: number } {
  let unresolved = 0;
  const blocks = textBlocks(text, (line) => {
    const out: RichInline[] = [];
    let before = "";
    const addText = (t: string) => {
      const prev = out[out.length - 1];
      if (prev?.type === "text") prev.text += t;
      else out.push({ type: "text", text: t });
      before += t;
    };
    for (const part of splitText(line, { markers: true })) {
      if (part.marker !== undefined) {
        const entry = entryFor(registry, part.marker, offered);
        if (!entry) {
          unresolved++;
          addText("[link]");
          continue;
        }
        const words = wordsAt(entry, before);
        out.push(linkNode(entry.href, words));
        before += words;
      } else if (part.href) {
        out.push(linkNode(part.href, part.text));
        before += part.text;
      } else {
        addText(part.text);
      }
    }
    return out;
  });
  return { blocks, unresolved };
}

// Text with markers as HTML (canonical, as serializeRich writes it): words
// escaped, paragraphs, line breaks, "- " runs as lists, each marker a link
// with the registry's words (a capital where a line or a sentence starts,
// unless the entry keeps its case) and address, and each whole web address
// a link whose words are the address. A marker it doesn't hold reads
// "[link]", which Compose won't send. With `offered`, only those keys
// resolve. Compose's template fill and the AI drafter both build their HTML
// here.
export function richFromText(
  text: string,
  registry: LinkRegistry,
  { offered }: { offered?: Iterable<string> } = {},
): string {
  const keys = offered ? new Set([...offered].map((k) => k.toLowerCase())) : undefined;
  return serializeRich(markedBlocks(text, registry, keys).blocks);
}

// A subject (or any one line) with each marker as its words, unlinked, by
// the same capital rule ("Your proposal" when it starts the subject), and
// "[link]" for a marker the registry doesn't hold or that wasn't offered.
export function subjectFromText(
  text: string,
  registry: LinkRegistry,
  { offered }: { offered?: Iterable<string> } = {},
): string {
  const keys = offered ? new Set([...offered].map((k) => k.toLowerCase())) : undefined;
  let before = "";
  for (const part of splitText(text, { markers: true })) {
    const entry = part.marker !== undefined ? entryFor(registry, part.marker, keys) : undefined;
    before += part.marker === undefined ? part.text : entry ? wordsAt(entry, before) : "[link]";
  }
  return before;
}

// A model's answer resolved against the keys this request offered: every
// web address that isn't one of theirs becomes "[link]" (neutraliseLinks),
// then the text becomes HTML with named links (richFromText), an unknown or
// unoffered marker reading "[link]". Nothing the model wrote is ever read as
// HTML. `unresolved` counts the markers that didn't resolve, for the
// drafter's report. The route then cleans the HTML (cleanWrittenHtml),
// which also derives its text.
export function resolveDraft(
  text: string,
  registry: LinkRegistry,
  offered: Iterable<string>,
): { html: string; unresolved: number } {
  const keys = new Set([...offered].map((k) => k.toLowerCase()));
  const addresses = [...keys].flatMap((key) => {
    const entry = registry.get(key);
    return entry ? [entry.href] : [];
  });
  const { blocks, unresolved } = markedBlocks(neutraliseLinks(text, addresses), registry, keys);
  return { html: serializeRich(blocks), unresolved };
}

// A link in the prompt's list of links: its marker and the words it reads as.
export function listedLink(key: string, entry: LinkEntry): string {
  return `- [[${key}]] reads "${entry.words}"`;
}

// ── Addresses Julian wrote ──

// Addresses Julian wrote (the steer, the plan, the payment line) waiting to
// be numbered: a placeholder key ("own-1") for each distinct address.
export type OwnLinks = Map<string, string>;

// An address Julian typed reads as its host (or email address), cut to 60
// characters, as written.
export function ownLinkWords(href: string): string {
  return (linkBeside(href) || href).slice(0, 60);
}

// Text with each whole web address (as linkParts finds it) swapped for its
// marker: a registered address for its key's marker, and with `own` any
// other for a placeholder marker, the same one for the same address, which
// registerOwnLinks numbers once the text is cut. Without `own`, an address
// the registry doesn't hold reads "[link]", so no address reaches a prompt.
export function markLinks(text: string, registry: LinkRegistry, own?: OwnLinks): string {
  return linkParts(text)
    .map((part) => {
      if (!part.href || !isSafeHref(part.href)) return part.text;
      const key = [...registry].find(([, entry]) => entry.href === part.href)?.[0];
      if (key) return `[[${key}]]`;
      if (!own) return "[link]";
      let placeholder = [...own].find(([, address]) => address === part.href)?.[0];
      if (!placeholder) {
        placeholder = `own-${own.size + 1}`;
        own.set(placeholder, part.href);
      }
      return `[[${placeholder}]]`;
    })
    .join("");
}

// Marked text cut to `max` characters for a prompt, marked "…" when cut,
// and never inside a marker: a cut that would land in one cuts just before
// it, so every marker left is whole.
export function cutMarked(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  let end = max;
  for (const match of t.matchAll(markerRe())) {
    const at = match.index ?? 0;
    if (at >= end) break;
    if (at + match[0].length > end) end = at;
  }
  return `${t.slice(0, end).trimEnd()}…`;
}

// The placeholders left in the cut texts, numbered link-1, link-2… in the
// order they first stand (the texts in the order given), registered with
// their host as their words, and swapped for their markers. Past `cap`, an
// address reads "[link]" and isn't registered; one cut out of every text
// never is. `rewrite` settles an address before it's registered (the form
// key: taken off with a Cc, the keyed address for the bare questionnaire
// one without). Returns the texts.
export function registerOwnLinks(
  texts: readonly string[],
  registry: LinkRegistry,
  own: OwnLinks,
  { cap, rewrite = (href) => href }: { cap: number; rewrite?: (href: string) => string },
): string[] {
  const assigned = new Map<string, string>();
  let n = 0;
  return texts.map((text) =>
    text.replace(markerRe(), (whole, raw: string) => {
      const key = raw.toLowerCase();
      const address = own.get(key);
      if (address === undefined) return whole;
      let final = assigned.get(key);
      if (final === undefined) {
        final = "";
        if (n < cap) {
          n++;
          final = `link-${n}`;
          const href = rewrite(address);
          registry.set(final, { href, words: ownLinkWords(href), keepCase: true });
        }
        assigned.set(key, final);
      }
      return final ? `[[${final}]]` : "[link]";
    }),
  );
}

// ── The questionnaire and the Cc chips ──

// The questionnaire line as the fill draws it, as inline nodes.
function nudgeNodes(nudge: string | null | undefined, href: string): { nodes: RichInline[]; html: string } | undefined {
  if (!nudge?.trim()) return undefined;
  const registry: LinkRegistry = new Map([["questionnaire", { href, words: LINK_WORDS.questionnaire }]]);
  const [first] = parseRich(richFromText(swapWhole(nudge, href, "[[questionnaire]]"), registry));
  if (first?.type !== "p") return undefined;
  return { nodes: first.children, html: serializeRich(first.children) };
}

// What the keyed questionnaire line says that the unkeyed one doesn't (",
// and it's already filled in with what I have"), when the keyed line is the
// unkeyed one with those words put in.
function keyedPhrase(keyed: TokenSet, unkeyed: TokenSet): string | undefined {
  const marked = (set: TokenSet) => {
    let line = set.questionnaireNudge ?? "";
    for (const href of [keyed.questionnaireUrl, unkeyed.questionnaireUrl]) {
      if (href) line = swapWhole(line, href, "[[questionnaire]]");
    }
    return line;
  };
  const a = marked(keyed);
  const b = marked(unkeyed);
  if (!a || !b || a.length <= b.length) return undefined;
  let p = 0;
  while (p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  if (a.slice(0, p) + a.slice(a.length - s) !== b) return undefined;
  const phrase = a.slice(p, a.length - s);
  return phrase.trim() && !phrase.includes("[[") ? phrase : undefined;
}

// Inline nodes split at their line breaks.
function lines(nodes: readonly RichInline[]): RichInline[][] {
  const out: RichInline[][] = [[]];
  for (const node of nodes) {
    if (node.type === "br") out.push([]);
    else out[out.length - 1].push(node);
  }
  return out;
}

// Each run of inline nodes (a paragraph's, a list item's words) through `f`.
function mapInline(nodes: readonly RichNode[], f: (inline: RichInline[]) => RichInline[]): RichNode[] {
  const out: RichNode[] = [];
  let run: RichInline[] = [];
  const flush = () => {
    if (run.length) out.push(...f(run));
    run = [];
  };
  for (const node of nodes) {
    if (isInline(node)) {
      run.push(node);
      continue;
    }
    flush();
    out.push(
      node.type === "p"
        ? { type: "p", children: f(node.children) }
        : ({ ...node, children: mapInline(node.children, f) } as RichNode),
    );
  }
  flush();
  return out;
}

// Inline nodes with `text` applied to each run of words and `link` to each
// link, inside marks and links alike.
function mapNodes(
  nodes: readonly RichInline[],
  text: (t: string) => string,
  link: (href: string) => string = (href) => href,
): RichInline[] {
  return nodes.map((node): RichInline => {
    if (node.type === "text") return { type: "text", text: text(node.text) };
    if (node.type === "br") return node;
    if (node.type === "a") return { type: "a", href: link(node.href), children: mapNodes(node.children, text, link) };
    return { type: node.type, children: mapNodes(node.children, text, link) };
  });
}

// A body as the Cc chips have it, worked on its parsed nodes. With anyone
// in Cc (`copied`), the keyed tokens' questionnaire wording and link still
// in it become the unkeyed ones'; with nobody, the reverse. What matches
// whole swaps whole, both ways: the questionnaire line (its words and its
// link) on a line of its own, and the lead with its link ("It's already
// filled in with what I have: " and the keyed link, or "Here it is: " and
// the bare one). Every link whose address is the one questionnaire address
// gets the other, so "&amp;" never hides one. With a Cc, the keyed wording
// also goes wherever it stands: the questionnaire line's ", and it's
// already filled in with what I have" with its comma, and the keyed lead
// becomes the unkeyed one; words that hold the phrase otherwise keep all
// their words. Removing the Cc puts back only what swaps whole. Returns
// the HTML as given when nothing changed.
export function swapQuestionnaire(html: string, copied: boolean, keyed: TokenSet, unkeyed: TokenSet): string {
  const keyedHref = keyed.questionnaireUrl;
  const bareHref = unkeyed.questionnaireUrl;
  if (!keyedHref || !bareHref || keyedHref === bareHref) return html;
  const [from, to] = copied ? [keyed, unkeyed] : [unkeyed, keyed];
  const fromHref = copied ? keyedHref : bareHref;
  const toHref = copied ? bareHref : keyedHref;
  const nudgeFrom = nudgeNodes(from.questionnaireNudge, fromHref);
  const nudgeTo = nudgeNodes(to.questionnaireNudge, toHref);
  const fromLead = from.questionnaireLead?.trim();
  const toLead = to.questionnaireLead?.trim();
  const phrase = copied ? keyedPhrase(keyed, unkeyed) : undefined;
  const keyedLead = keyed.questionnaireLead?.trim();
  const unkeyedLead = unkeyed.questionnaireLead?.trim();

  const swap = (inline: RichInline[]): RichInline[] => {
    // The questionnaire line, whole.
    let out = lines(inline).flatMap((line, i): RichInline[] => {
      const swapped = nudgeFrom && nudgeTo && serializeRich(line) === nudgeFrom.html ? nudgeTo.nodes : line;
      return i ? [{ type: "br" }, ...swapped] : [...swapped];
    });
    // The lead with its link.
    if (fromLead && toLead) {
      out = out.map((node, i): RichInline => {
        const next = out[i + 1];
        if (node.type !== "text" || next?.type !== "a" || next.href !== fromHref) return node;
        return node.text.endsWith(`${fromLead} `)
          ? { type: "text", text: `${node.text.slice(0, -(fromLead.length + 1))}${toLead} ` }
          : node;
      });
    }
    // Every link to the questionnaire, and any address of it written out.
    out = mapNodes(
      out,
      (t) => swapWhole(t, fromHref, toHref),
      (href) => (href === fromHref ? toHref : href),
    );
    // With a Cc, the keyed wording wherever it stands.
    if (copied) {
      out = mapNodes(out, (t) => {
        let text = phrase ? t.split(phrase).join("") : t;
        if (keyedLead && unkeyedLead) text = text.split(keyedLead).join(unkeyedLead);
        return text;
      });
    }
    return out;
  };

  const before = parseRich(html);
  const after = mapInline(before, swap);
  const result = serializeRich(after);
  return result === serializeRich(before) ? html : serializeRich(parseRich(result));
}

// The outfit tips as the Cc chips have them. The two sets of tokens differ
// only for a surprise proposal, whose own tips are for the client alone
// (what-to-wear.ts): with anyone in Cc their line becomes the one any couple
// gets, and an edited line loses the tip that gives the surprise away. With
// nobody, a line left whole goes back. Returns the HTML as given when nothing
// changed.
export function swapOutfitTips(html: string, copied: boolean, keyed: TokenSet, unkeyed: TokenSet): string {
  const from = (copied ? keyed : unkeyed).whatToWear?.trim();
  const to = (copied ? unkeyed : keyed).whatToWear?.trim();
  if (!from || !to || from === to) return html;
  const swap = (text: string) => {
    const line = text.replaceAll(from, () => to);
    return copied ? line.replaceAll(`${SURPRISE_TIP} `, "").replaceAll(SURPRISE_TIP, "") : line;
  };
  const before = parseRich(html);
  const result = serializeRich(mapInline(before, (inline) => mapNodes(inline, swap)));
  return result === serializeRich(before) ? html : result;
}
