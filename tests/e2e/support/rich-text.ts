import { expect, type Keyboard, type Locator, type Page, type Route } from "@playwright/test";
import {
  parseRich,
  serializeRich,
  textOf,
  textToHtml,
  wordsOf,
  type RichNode,
} from "../../../src/lib/rich-text";

// The writing field (RichTextField) as a spec drives it: finding its editor
// by role, writing in it, appending to it and replacing words in it the way a
// person types, reading back the text, HTML and links the server keeps,
// pasting HTML, reading what a Copy wrote, and holding back or failing the
// editor's code to see the field before it mounts or after its code fails.
// Each helper also works on the plain text box the field falls back to when
// the editor's code fails, which keeps its text and posts it as HTML.
//
// Typing. Text is typed key by key, so the editor's own rules apply as they
// would for a person: "**x**", "*x*" and "_x_" turn bold or italic, a line
// that starts "> " becomes a quote, and an address typed with https://
// becomes a link whose words are the address (its text form is the address
// alone). Test text avoids the first three. A quote and a nested list can't
// be typed here.
//
// Editing a filled body. A test that changes a body the page filled (a
// template, an AI draft, a journal draft) edits it in place with appendRich
// or replaceInRich. Reading it with richText and writing it back with
// writeRich would drop every link, since the text form holds addresses, not
// named links.
//
// Reading. richText is the text the server stores for what the box holds:
// links read "words: url" alone on a line or "words (url)" beside other
// words, lists keep their "- " and "1. " markers, and an empty box reads "".
// Assertions poll it (expect.poll(() => richText(box))). toHaveText never
// reads the editor: it reads textContent, which loses paragraph breaks.
// support/thread.ts has a textOf of its own (an email's text part), so this
// module never imports it.

// The editor's code loads on its own, and a first compile on the dev server
// can take a while.
const MOUNT_WAIT = { timeout: 60_000 };

// ProseMirror names its classes after itself, so the editor's code holds the
// word, and nothing else the site serves does.
const EDITOR_CODE = "ProseMirror";
const CHUNKS = "**/_next/static/chunks/**";

// The editor and the fallback box take their time to see a selection set from
// a script (a selectionchange arrives as its own task).
const SETTLE_MS = 50;

type Scope = Page | Locator;

// ── Finding the field ──

// The field's text box, found by its role and name, once it has mounted: the
// editor (contenteditable), or with `plain` the text box that stands in when
// the editor's code fails. A string name matches exactly. Before either
// mounts the field has no textbox at all (its box is drawn without one), so
// this waits for the mount itself.
export async function editor(scope: Scope, name: string | RegExp, opts: { plain?: boolean } = {}): Promise<Locator> {
  const box = scope.getByRole("textbox", { name, exact: typeof name === "string" });
  await expect(box, `the ${String(name)} box`).toBeVisible(MOUNT_WAIT);
  if (opts.plain) await expect(box).toHaveJSProperty("tagName", "TEXTAREA");
  else await expect(box).toHaveAttribute("contenteditable", "true");
  return box;
}

// The Formatting toolbar: the live one once the editor mounts, and the one
// with every button off in the box drawn before it.
export const formattingToolbar = (scope: Scope) => scope.getByRole("toolbar", { name: "Formatting", exact: true });

// The box the field draws before its editor mounts (on the server, while the
// page hydrates, and while the editor's code is on its way): aria-busy,
// around the toolbar with every button off and the value's words.
export const preMountBox = (scope: Scope) =>
  scope.locator('div[aria-busy="true"]:has(> [role="toolbar"][aria-label="Formatting"])');

// No writing field here, hidden or shown, checked by the parts drawn on the
// server (the Formatting toolbar and the box before the editor mounts), so
// the check can't pass just because the editor hasn't mounted yet.
export async function noRichBox(scope: Scope): Promise<void> {
  await expect(scope.getByRole("toolbar", { name: "Formatting", exact: true, includeHidden: true })).toHaveCount(0);
  await expect(preMountBox(scope)).toHaveCount(0);
}

// ── Writing ──

// Where a typed line goes: in a bulleted or numbered list, or a quote.
type Inside = "bullet" | "ordered" | "quote";

// A line to type and the break before it: "start" for the first line of a
// cleared box, "none" for words that go on where the caret is, "line" after a
// single line break, "block" after a blank line.
type Line = { text: string; gap: "start" | "none" | "line" | "block" };

const listOf = (line: string): Inside | undefined =>
  line.startsWith("- ") ? "bullet" : /^\d+\. /.test(line) ? "ordered" : undefined;

const withoutMarker = (line: string) => line.replace(/^(?:- |\d+\. )/, "");

function linesOf(text: string, first: "start" | "none"): Line[] {
  const lines: Line[] = [];
  text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .forEach((block, b) =>
      block.split("\n").forEach((line, i) => lines.push({ text: line, gap: i ? "line" : b ? "block" : first })),
    );
  return lines;
}

// Types lines into the editor, from the caret. Blocks (set apart by a blank
// line) are paragraphs, one Enter apart. A single line break is Shift+Enter
// (a line break in the paragraph), except before a run of lines starting
// "- " or "1. ", which is a list: Enter first, the marker typed on its first
// item only (the editor turns it into the list), Enter between items with no
// marker, and Enter twice after the last item when more follows, which
// leaves the list (the second Enter stands for the blank line after it).
// `inside` is where the caret starts, for an append.
async function typeLines(keyboard: Keyboard, lines: Line[], inside?: Inside): Promise<void> {
  let at = inside;
  for (const { text, gap } of lines) {
    const list = listOf(text);
    if (gap === "start" || gap === "none") {
      if (text) await keyboard.type(text);
      if (gap === "start") at = list;
      continue;
    }
    if ((at === "bullet" || at === "ordered") && gap === "line" && list === at) {
      await keyboard.press("Enter");
      await keyboard.type(withoutMarker(text));
      continue;
    }
    if (at === "quote" && gap === "line" && !list) {
      await keyboard.press("Shift+Enter");
      await keyboard.type(text);
      continue;
    }
    if (at) {
      await keyboard.press("Enter");
      await keyboard.press("Enter");
    } else {
      await keyboard.press(gap === "block" || list ? "Enter" : "Shift+Enter");
    }
    if (text) await keyboard.type(text);
    at = list;
  }
}

const isPlain = (box: Locator) => box.evaluate((el) => el instanceof HTMLTextAreaElement);

// Replaces everything in the box with `text`, typed: a click, select all and
// Backspace (the editor resets an emptied text to one paragraph, where typing
// over a selection could keep the first block's list or quote), then the
// lines by the rules above.
export async function writeRich(box: Locator, text: string): Promise<void> {
  if (await isPlain(box)) return box.fill(text);
  const { keyboard } = box.page();
  await box.click();
  await keyboard.press("ControlOrMeta+A");
  await keyboard.press("Backspace");
  await typeLines(keyboard, linesOf(text, "start"));
}

// Types `text` at the end of what the box holds, by the same rules: a
// leading blank line starts a new paragraph, a leading line break a new line
// in the last one, and words with neither go on the last line. The caret goes
// to the end through a DOM selection (ControlOrMeta+End isn't reliable in
// Chromium on macOS). The editor keeps an empty paragraph after a closing
// list or quote, so text appended there starts in it.
export async function appendRich(box: Locator, text: string): Promise<void> {
  const { keyboard } = box.page();
  const end = await box.evaluate(async (el, settleMs) => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, settleMs));
    if (document.activeElement !== el) {
      (el as HTMLElement).focus();
      await settle();
    }
    if (el instanceof HTMLTextAreaElement) {
      el.setSelectionRange(el.value.length, el.value.length);
      return "plain";
    }
    const selection = window.getSelection()!;
    selection.selectAllChildren(el);
    selection.collapseToEnd();
    await settle();
    const last = el.lastElementChild;
    if (!last || (last.tagName === "P" && !last.textContent)) return "empty";
    return last.tagName === "UL" ? "bullet" : last.tagName === "OL" ? "ordered" : last.tagName === "BLOCKQUOTE" ? "quote" : "words";
  }, SETTLE_MS);
  if (end === "plain") {
    if (text) await keyboard.type(text);
    return;
  }
  if (end === "empty") {
    // The caret is in an empty paragraph already: the first words start it.
    const lines = linesOf(text.replace(/^\n+/, ""), "start");
    return typeLines(keyboard, lines);
  }
  await typeLines(keyboard, linesOf(text, "none"), end === "words" ? undefined : end);
}

// Selects the first exact match of `find` inside one piece of text and types
// `replace` over it (an empty `replace` deletes it). Refuses a match inside a
// link, or one that runs across a link, a mark or a line break, and either
// string holding a line break. For filling a "[…]" prompt in a filled body
// without touching its links.
export async function replaceInRich(box: Locator, find: string, replace: string): Promise<void> {
  if (!find || find.includes("\n") || replace.includes("\n")) {
    throw new Error("replaceInRich finds and types words on one line.");
  }
  const problem = await box.evaluate(
    async (el, { find, settleMs }) => {
      const settle = () => new Promise((resolve) => setTimeout(resolve, settleMs));
      if (document.activeElement !== el) {
        (el as HTMLElement).focus();
        await settle();
      }
      if (el instanceof HTMLTextAreaElement) {
        const at = el.value.indexOf(find);
        if (at < 0) return `"${find}" isn't in the box.`;
        el.setSelectionRange(at, at + find.length);
        return "";
      }
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = (node.nodeValue ?? "").indexOf(find);
        if (at < 0) continue;
        const link = node.parentElement?.closest("a");
        if (link && el.contains(link)) return `"${find}" is inside a link.`;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + find.length);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        await settle();
        return "";
      }
      return (el.textContent ?? "").includes(find)
        ? `"${find}" runs across a link, a mark or a line break.`
        : `"${find}" isn't in the box.`;
    },
    { find, settleMs: SETTLE_MS },
  );
  if (problem) throw new Error(`replaceInRich: ${problem}`);
  const { keyboard } = box.page();
  if (replace) await keyboard.type(replace);
  else await keyboard.press("Backspace");
}

// Pastes HTML (with its plain-text twin) at the caret, as a cancelable,
// bubbling paste event whose clipboard data holds text/html and text/plain,
// so the editor's own paste handling decides what stays. Put the caret first
// (a click, or appendRich(box, "") for the end). The plain box takes the
// text alone, as a browser pastes into a text box.
export async function pasteHtml(box: Locator, html: string, text: string): Promise<void> {
  if (await isPlain(box)) {
    await box.focus();
    await box.page().keyboard.insertText(text);
    return;
  }
  await box.evaluate(
    (el, data) => {
      const clipboard = new DataTransfer();
      clipboard.setData("text/html", data.html);
      clipboard.setData("text/plain", data.text);
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
    },
    { html, text },
  );
}

// ── Reading ──

// What the box holds as HTML: the editor's own, without the line breaks it
// keeps at the end of a paragraph for the caret, or the plain box's text as
// the HTML it posts (textToHtml).
async function htmlOfBox(box: Locator): Promise<string> {
  const read = await box.evaluate((el) => {
    if (el instanceof HTMLTextAreaElement) return { plain: el.value };
    const copy = el.cloneNode(true) as HTMLElement;
    for (const br of copy.querySelectorAll("br.ProseMirror-trailingBreak")) br.remove();
    return { html: copy.innerHTML };
  });
  return read.plain !== undefined ? textToHtml(read.plain) : (read.html ?? "");
}

// The text the server stores for what the box holds (textOf(parseRich(…))).
export async function richText(box: Locator): Promise<string> {
  return textOf(parseRich(await htmlOfBox(box)));
}

// What the box holds in the canonical HTML form the server compares and
// keeps (serializeRich(parseRich(…))), for checks on bold, lists and quotes.
export async function richHtml(box: Locator): Promise<string> {
  return serializeRich(parseRich(await htmlOfBox(box)));
}

export type RichLink = { words: string; href: string };

function linksIn(nodes: readonly RichNode[]): RichLink[] {
  return nodes.flatMap((node) =>
    node.type === "a"
      ? [{ words: wordsOf(node.children), href: node.href }]
      : "children" in node
        ? linksIn(node.children as readonly RichNode[])
        : [],
  );
}

// The box's links in order, as the server reads them: each one's words and
// its address. A link whose address the one link rule refuses reads as words,
// so it isn't here.
export async function richLinks(box: Locator): Promise<RichLink[]> {
  return linksIn(parseRich(await htmlOfBox(box)));
}

// What a Copy wrote, by type: its HTML and its text, or null for a type the
// clipboard doesn't hold. The test grants "clipboard-read" and
// "clipboard-write" first (page.context().grantPermissions). Chromium cleans
// copied HTML and may put a <meta charset> before it, so the HTML is checked
// with toContain.
export async function readClipboard(page: Page): Promise<{ html: string | null; text: string | null }> {
  return page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const read = async (type: string) => (item?.types.includes(type) ? (await item.getType(type)).text() : null);
    return { html: await read("text/html"), text: await read("text/plain") };
  });
}

// ── The editor's code ──

type Answer = { status: number; headers: Record<string, string>; body: Buffer };

// The headers a fetched chunk is answered with: its body is already decoded,
// so it goes without its encoding and length.
function servedHeaders(headers: Record<string, string>): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (!["content-encoding", "content-length", "transfer-encoding"].includes(name.toLowerCase())) kept[name] = value;
  }
  return kept;
}

// Routes the page's script chunks: each .js chunk is fetched, and one that
// holds the editor's code goes to `editorChunk`, every other answered at
// once. A stylesheet isn't read (one may style .ProseMirror). Tiptap may span
// several chunks, and each counts. Matching on the body works on the dev
// server and on the production build's hashed names alike.
async function routeEditorCode(page: Page, editorChunk: (route: Route, answer: Answer) => Promise<void>): Promise<void> {
  await page.route(CHUNKS, async (route) => {
    if (!new URL(route.request().url()).pathname.endsWith(".js")) {
      await route.fallback().catch(() => {});
      return;
    }
    let answer: Answer;
    try {
      const response = await route.fetch();
      answer = { status: response.status(), headers: servedHeaders(response.headers()), body: await response.body() };
    } catch {
      // The page closed or the server dropped it: the chunk fails as it would.
      await route.abort().catch(() => {});
      return;
    }
    if (!answer.body.includes(EDITOR_CODE)) {
      await route.fulfill(answer).catch(() => {});
      return;
    }
    await editorChunk(route, answer);
  });
}

// release() lets the held chunks through, and any asked for later at once.
// seen() counts the editor's chunks the page asked for, held or not, so a
// test can check a hold held something.
export type EditorHold = (() => void) & { seen: () => number };

// Holds back the editor's code until release(), so the field shows its box
// from before the editor mounts. Registered before page.goto. A page that
// asks for the editor as it loads can't fire its load event while the code
// is held, so go to it with { waitUntil: "domcontentloaded" }.
export async function holdEditor(page: Page): Promise<EditorHold> {
  let open: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  page.once("close", () => open());
  let seen = 0;
  await routeEditorCode(page, async (route, answer) => {
    seen++;
    await gate;
    await route.fulfill(answer).catch(() => {});
  });
  return Object.assign(() => open(), { seen: () => seen });
}

// Fails every chunk of the editor's code, so the field falls back to its
// plain text box. Registered before page.goto. Returns how many it failed.
export async function failEditor(page: Page): Promise<() => number> {
  let failed = 0;
  await routeEditorCode(page, async (route) => {
    failed++;
    await route.abort("failed").catch(() => {});
  });
  return () => failed;
}

// Counts the editor's chunks the page loads, without holding any: none on a
// page with no writing field (a public page), at least one where the field
// mounts. Registered before page.goto.
export async function watchEditor(page: Page): Promise<() => number> {
  let seen = 0;
  await routeEditorCode(page, async (route, answer) => {
    seen++;
    await route.fulfill(answer).catch(() => {});
  });
  return () => seen;
}
