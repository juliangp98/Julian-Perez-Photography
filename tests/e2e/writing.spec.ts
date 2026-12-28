import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { test, expect, hasTestStore, type FakeCall, type Fakes } from "./support/fixtures";
import { newProject, readMessages, readProject, seedPlan, stampedAddress } from "./support/test-store";
import { openComposeBar } from "./support/thread";
import {
  appendRich,
  editor,
  failEditor,
  formattingToolbar,
  holdEditor,
  noRichBox,
  pasteHtml,
  preMountBox,
  readClipboard,
  replaceInRich,
  richHtml,
  richLinks,
  richText,
  watchEditor,
  writeRich,
} from "./support/rich-text";
import { parseRich, serializeRich } from "../../src/lib/rich-text";

// The writing field (RichTextField) on the four screens that write: Compose
// on a project's Messages tab, the portal's message box, the plan summary on
// the Details tab, and the Content page's journal draft. Covered here: the
// field before its editor's code arrives and after that code fails, the
// Formatting toolbar and its pressed states, the link dialog, the keyboard,
// paste, the placeholder, text the page fills in itself, typing in the
// controlled editor, Copy, and the public pages, which load none of the
// editor's code. The helpers in support/rich-text.ts are checked first, since
// every spec that writes in the field relies on them.
//
// Each test makes its own project and reads only its own rows, its own
// requests and its own shard's fake AI calls.

// The toolbar's buttons in order: the six format toggles, then Link and
// Clear formatting.
const TOGGLES = ["Bold", "Italic", "Underline", "Bulleted list", "Numbered list", "Quote"];
const TOOLS = [...TOGGLES, "Link", "Clear formatting"];

// What the link dialog says under Address for anything that isn't a web,
// email or phone address.
const ADDRESS_HELP = "Use a web address like example.com, an email address, or tel: and a phone number.";

const detailsOf = (id: string) => `/admin/projects/${id}?tab=details`;
const messagesOf = (id: string) => `/admin/projects/${id}?tab=messages`;
const portalOf = (id: string) => `/portal/projects/${id}`;

const tool = (scope: Page | Locator, name: string) =>
  formattingToolbar(scope).getByRole("button", { name, exact: true });
const linkDialog = (page: Page, name: "Add a link" | "Edit link") => page.getByRole("dialog", { name, exact: true });
// Selects the words just before the cursor, as Shift and the arrow key do. The
// editor sees a changed selection a moment later, and a paste sent from a
// script doesn't wait for it as a person's would.
const selectBack = async (page: Page, words: string) => {
  for (let i = 0; i < words.length; i++) await page.keyboard.press("Shift+ArrowLeft");
  await page.waitForTimeout(50);
};
const composeToggle = (page: Page) => page.getByRole("button", { name: "Write email", exact: true });

// The chat requests the fake AI took since `since` calls.
const chatsSince = async (fakes: Fakes, since: number): Promise<FakeCall[]> =>
  (await fakes.calls("ai")).slice(since).filter((c) => c.path === "/chat/completions");

// Every POST the page sends to `path` from now on.
function postsTo(page: Page, path: string): string[] {
  const seen: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === path) seen.push(r.url());
  });
  return seen;
}

// The editor's own HTML, without the nodes ProseMirror adds for the caret
// (a trailing line break, a separator image), for checks on what a paste
// left in it before any cleaning.
const rawHtml = (box: Locator) =>
  box.evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement;
    for (const hack of copy.querySelectorAll(".ProseMirror-trailingBreak, .ProseMirror-separator")) hack.remove();
    return copy.innerHTML;
  });

// Puts the caret right after the first `text` inside one piece of the
// editor's text, through a DOM selection, as a click would.
async function caretAfter(box: Locator, text: string): Promise<void> {
  const found = await box.evaluate(async (el, text) => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
    (el as HTMLElement).focus();
    await settle();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = (node.nodeValue ?? "").indexOf(text);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at + text.length);
      range.collapse(true);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      await settle();
      return true;
    }
    return false;
  }, text);
  expect(found, `"${text}" in one piece of the editor's text`).toBe(true);
}

// A fresh project's portal page as its client, with the message box's
// editor mounted.
async function portalBox(
  adminRequest: APIRequestContext,
  portalPage: (email: string) => Promise<Page>,
  tag: string,
) {
  const p = await newProject(adminRequest, `Writing ${tag}`);
  const page = await portalPage(p.email);
  await page.goto(portalOf(p.id));
  const messages = page.getByRole("region", { name: "Messages", exact: true });
  const box = await editor(messages, "Write to Julian");
  return { p, page, messages, box, send: messages.getByRole("button", { name: "Send", exact: true }) };
}

// The Compose panel on a project, open, with its Email body mounted: on a
// template by its hand-off (?compose=), or with none behind Write email.
async function openCompose(page: Page, id: string, template?: string) {
  const panel = page.locator("#compose");
  if (template) {
    await page.goto(`/admin/projects/${id}?compose=${template}`);
  } else {
    await page.goto(messagesOf(id));
    await openComposeBar(page);
  }
  const body = await editor(panel, "Email body");
  return {
    panel,
    body,
    subject: panel.getByRole("textbox", { name: "Subject", exact: true }),
    send: panel.getByRole("button", { name: "Send to client" }),
  };
}

// The plan summary on a project's Details tab, with its editor mounted.
async function openPlan(page: Page, id: string) {
  await page.goto(detailsOf(id));
  return editor(page, "Plan summary");
}

// A plan with a link and bold words, seeded as saving the form writes it.
const LINKED_PLAN = '<p>Getting ready at <a href="https://inn.example.com/">the inn</a>, then <strong>the garden</strong>.</p>';
const LINKED_PLAN_WORDS = "Getting ready at the inn, then the garden.";

test.describe("with the test store", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  // ── The helpers ──

  test("the helpers: writeRich then richText gives back paragraphs, a line break and lists after a lead-in, and appendRich and replaceInRich edit in place", async ({
    adminRequest,
    portalPage,
  }) => {
    const { box } = await portalBox(adminRequest, portalPage, "helpers");
    for (const text of [
      "Hi there,\n\nA quick note about the day.",
      "Thanks so much,\nJulian",
      "Here's the plan:\n- The ceremony\n- The portraits\n\nSee you then.",
      "In order:\n1. The ceremony\n2. The portraits",
    ]) {
      await writeRich(box, text);
      await expect.poll(() => richText(box), text).toBe(text);
    }

    await writeRich(box, "Hi there,\n\nA quick note.");
    await appendRich(box, " More soon.");
    await appendRich(box, "\nJulian");
    await appendRich(box, "\n\nP.S. Bring a jacket.");
    await replaceInRich(box, "quick", "short");
    await expect.poll(() => richText(box)).toBe("Hi there,\n\nA short note. More soon.\nJulian\n\nP.S. Bring a jacket.");

    // After a list, appended text starts in the paragraph the editor keeps
    // below it.
    await writeRich(box, "Bring:\n- A jacket");
    await appendRich(box, "\n\nThat's all.");
    await expect.poll(() => richText(box)).toBe("Bring:\n- A jacket\n\nThat's all.");
  });

  // ── The editor ──

  test.describe("The editor", () => {
    test("before the editor's code arrives: the Formatting toolbar with every button off and no aria-controls, above a box the same size showing the value's words read only (no links, no hosts), aria-busy, with no id and nothing to type in", async ({
      adminRequest,
      adminPage: page,
    }) => {
      const p = await newProject(adminRequest, "Writing before mount");
      await seedPlan(p.id, { html: LINKED_PLAN });
      const hold = await holdEditor(page);
      // The held code delays the page's load event, so the page is taken as
      // soon as its document is in.
      await page.goto(detailsOf(p.id), { waitUntil: "domcontentloaded" });

      const box = preMountBox(page);
      await expect(box).toBeVisible();
      await expect(box).toContainText(LINKED_PLAN_WORDS);
      await expect(box.getByRole("link")).toHaveCount(0);
      await expect(box).not.toContainText("inn.example.com");
      const toolbar = formattingToolbar(page);
      await expect(toolbar.getByRole("button")).toHaveCount(TOOLS.length);
      for (const name of TOOLS) await expect(tool(page, name), name).toBeDisabled();
      await expect(toolbar.locator('[aria-pressed="true"]')).toHaveCount(0);
      await expect(toolbar).not.toHaveAttribute("aria-controls");
      // Nothing in it takes focus or text, and the field's id waits for the
      // editor.
      await expect(box).not.toHaveAttribute("id");
      await expect(box).not.toHaveAttribute("tabindex");
      await expect(box.locator("[id], [tabindex], [contenteditable], textarea, input")).toHaveCount(0);
      await expect(page.locator("#a-plan")).toHaveCount(0);
      await expect(page.getByRole("textbox", { name: "Plan summary" })).toHaveCount(0);
      // The hold held the editor's code, so the box isn't just a quick frame.
      await expect.poll(() => hold.seen()).toBeGreaterThan(0);
      // Measured once the page's styles apply (an icon button is 2rem high).
      await expect(tool(page, "Bold")).toHaveCSS("height", "32px");
      const before = (await box.locator("xpath=..").boundingBox())!.height;

      hold();
      const editable = await editor(page, "Plan summary");
      await expect(preMountBox(page)).toHaveCount(0);
      await expect(toolbar).toHaveAttribute("aria-controls", "a-plan");
      expect(await richLinks(editable)).toEqual([{ words: "the inn", href: "https://inn.example.com/" }]);
      // The same size: nothing moves when the editor takes the box's place.
      const after = (await toolbar.locator("xpath=..").boundingBox())!.height;
      expect(Math.abs(after - before)).toBeLessThanOrEqual(2);
    });

    test("the server render has no editable element, and the page hydrates without a warning", async ({
      adminRequest,
      adminPage: page,
    }) => {
      const p = await newProject(adminRequest, "Writing server render");
      await seedPlan(p.id, { html: LINKED_PLAN });
      const html = await (await page.request.get(detailsOf(p.id))).text();
      expect(html).toContain('aria-label="Formatting"');
      expect(html).toContain('aria-busy="true"');
      expect(html).toContain("Getting ready at");
      expect(html).not.toContain("contenteditable");
      expect(html).not.toContain('id="a-plan"');

      const problems: string[] = [];
      page.on("console", (m) => {
        if (m.type() === "error" || m.type() === "warning") problems.push(m.text());
      });
      page.on("pageerror", (err) => problems.push(err.message));
      await page.goto(detailsOf(p.id));
      await editor(page, "Plan summary");
      // React names a mismatch "hydration" in development and by its error
      // number (418 to 425) in a production build.
      expect(problems.filter((t) => /hydrat|react\.dev\/errors\/4(1[89]|2[0-5])\b/i.test(t))).toEqual([]);
    });

    test("the editor's code fails to load: a plain text box with no toolbar keeps 'Hello', Enter, Enter, 'there' whole, and Send posts both paragraphs", async ({
      adminRequest,
      portalPage,
    }) => {
      const p = await newProject(adminRequest, "Writing chunk fails");
      const page = await portalPage(p.email);
      const failed = await failEditor(page);
      await page.goto(portalOf(p.id));
      const messages = page.getByRole("region", { name: "Messages", exact: true });
      const box = await editor(messages, "Write to Julian", { plain: true });
      expect(failed()).toBeGreaterThan(0);
      await noRichBox(page);

      await box.click();
      await page.keyboard.type("Hello");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await page.keyboard.type("there");
      // The plain box's own value, as typed: the second Enter is kept.
      await expect(box).toHaveValue("Hello\n\nthere");

      const posted = page.waitForRequest(
        (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/portal/messages",
      );
      await messages.getByRole("button", { name: "Send", exact: true }).click();
      const request = await posted;
      expect(request.postDataJSON()).toEqual({ projectId: p.id, bodyHtml: "<p>Hello</p><p>there</p>" });
      expect((await request.response())?.status()).toBe(200);
      await expect(messages.getByText("Sent. I'll see it in my email too.")).toBeVisible();
      await expect(box).toHaveValue("");
      const rows = (await readMessages(p.id, "kind, body_text, body_html")).filter((r) => r.kind === "portal");
      expect(rows).toEqual([{ kind: "portal", body_text: "Hello\n\nthere", body_html: "<p>Hello</p><p>there</p>" }]);
    });

    test("the fallback text box with an address: the posted bodyHtml has the link, and the post isn't refused", async ({
      adminRequest,
      portalPage,
    }) => {
      const p = await newProject(adminRequest, "Writing fallback link");
      const page = await portalPage(p.email);
      await failEditor(page);
      await page.goto(portalOf(p.id));
      const messages = page.getByRole("region", { name: "Messages", exact: true });
      const box = await editor(messages, "Write to Julian", { plain: true });
      await writeRich(box, "Our menu: https://example.com/menu");

      const link = '<a href="https://example.com/menu">https://example.com/menu</a>';
      const posted = page.waitForRequest(
        (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/portal/messages",
      );
      await messages.getByRole("button", { name: "Send", exact: true }).click();
      const request = await posted;
      expect(request.postDataJSON().bodyHtml).toBe(`<p>Our menu: ${link}</p>`);
      expect((await request.response())?.status()).toBe(200);
      await expect(messages.getByText("Sent. I'll see it in my email too.")).toBeVisible();
      const row = (await readMessages(p.id, "kind, body_html")).find((r) => r.kind === "portal");
      expect(String(row?.body_html)).toContain(link);
    });

    test("empty, spaces only, or an empty list item: the text is empty and Send stays off, in the portal box and in Compose", async ({
      adminRequest,
      adminPage,
      portalPage,
    }) => {
      const { box, send } = await portalBox(adminRequest, portalPage, "empty portal");
      await expect(send).toBeDisabled();
      for (const typed of ["   ", "- "]) {
        await writeRich(box, typed);
        await expect.poll(() => richText(box), JSON.stringify(typed)).toBe("");
        await expect(send, JSON.stringify(typed)).toBeDisabled();
      }
      await writeRich(box, "Hi");
      await expect(send).toBeEnabled();

      // The same browser page, signed in as the owner as well.
      const p = await newProject(adminRequest, "Writing empty compose");
      const c = await openCompose(adminPage, p.id);
      await c.subject.fill("A note");
      await expect(c.send).toBeDisabled();
      for (const typed of ["   ", "- "]) {
        await writeRich(c.body, typed);
        await expect.poll(() => richText(c.body), JSON.stringify(typed)).toBe("");
        await expect(c.send, JSON.stringify(typed)).toBeDisabled();
      }
      await writeRich(c.body, "Hi");
      await expect(c.send).toBeEnabled();
    });

    test("a paste from Word, Docs or Gmail keeps the allowed tags only: headings become paragraphs, and images, tables, colors and fonts drop", async ({
      adminRequest,
      portalPage,
    }) => {
      const { box } = await portalBox(adminRequest, portalPage, "paste");
      const paste = async (html: string, text: string) => {
        await writeRich(box, "");
        await pasteHtml(box, html, text);
      };

      // Word: a heading, styled and classed runs, an image, a table and a font.
      await paste(
        '<html><body><!--StartFragment--><h1 style="color:#c00;font-family:Georgia">Our day</h1>' +
          '<p class="MsoNormal" style="font-family:Calibri;color:#333"><b><span style="font-size:12pt">Getting ready</span></b> at noon, ' +
          '<i>portraits</i> at <u>five</u>, <span style="color:red;font-family:Comic Sans MS">dinner</span> after.<o:p></o:p></p>' +
          '<img src="https://example.com/photo.jpg" alt="A photo">' +
          "<table><tbody><tr><td>Cell one</td><td>Cell two</td></tr></tbody></table>" +
          '<ul><li>Ceremony</li><li>Portraits</li></ul><font color="red" face="Arial">The end.</font><!--EndFragment--></body></html>',
        "Our day\nGetting ready at noon, portraits at five, dinner after.\nCeremony\nPortraits\nThe end.",
      );
      await expect.poll(() => richText(box)).toContain("The end.");
      const word = await rawHtml(box);
      for (const dropped of [/<h\d/i, /<img/i, /<(table|tbody|tr|td)\b/i, /<font/i, /<span/i, /style=/i, /color/i, /font-family/i, /MsoNormal/, /<o:p/i]) {
        expect(word, String(dropped)).not.toMatch(dropped);
      }
      const wordHtml = await richHtml(box);
      for (const kept of ["<p>Our day</p>", "<strong>Getting ready</strong>", "<em>portraits</em>", "<u>five</u>", "<ul><li>Ceremony</li><li>Portraits</li></ul>"]) {
        expect(wordHtml, kept).toContain(kept);
      }
      expect(await richText(box)).toContain("dinner after.");

      // Docs: the whole paste wrapped in a <b> that isn't bold, and weights on spans.
      await paste(
        '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr" style="line-height:1.38">' +
          '<span style="font-size:11pt;font-family:Arial;color:#000000;font-weight:700">Docs bold</span>' +
          '<span style="font-size:11pt;font-family:Arial;color:#000000;font-weight:400"> and plain</span></p></b>',
        "Docs bold and plain",
      );
      await expect.poll(() => richHtml(box)).toBe("<p><strong>Docs bold</strong> and plain</p>");
      expect(await rawHtml(box)).not.toMatch(/style=|color|font-family|docs-internal/);

      // Gmail: nested divs, and a link with Gmail's own attributes.
      await paste(
        '<div dir="ltr"><div>Line one from Gmail</div><div><br></div>' +
          '<div>Line two with <a href="https://example.com/x" target="_blank" rel="noopener" class="gmail-link" title="Example">a link</a></div></div>',
        "Line one from Gmail\n\nLine two with a link",
      );
      await expect.poll(() => richLinks(box)).toEqual([{ words: "a link", href: "https://example.com/x" }]);
      const gmail = await rawHtml(box);
      expect(gmail).toContain('<a href="https://example.com/x">a link</a>');
      expect(gmail).not.toMatch(/target=|rel=|gmail-link|title=|<div/);
      expect(await richText(box)).toBe("Line one from Gmail\n\nLine two with a link (https://example.com/x)");
    });

    test("a javascript:, data: or relative link pasted or typed is refused by the editor", async ({
      adminRequest,
      portalPage,
    }) => {
      const { page, box } = await portalBox(adminRequest, portalPage, "bad links");
      await box.click();
      await pasteHtml(
        box,
        '<p>Pick <a href="javascript:alert(1)">this one</a>, <a href="data:text/html,hi">that one</a> or <a href="/admin">the admin</a>.</p>',
        "Pick this one, that one or the admin.",
      );
      await expect.poll(() => richText(box)).toBe("Pick this one, that one or the admin.");
      expect(await rawHtml(box)).not.toMatch(/<a\b|javascript:|data:text/);

      // Typed in the dialog, each is refused under Address, and nothing is linked.
      await appendRich(box, " ");
      await page.keyboard.press("ControlOrMeta+k");
      const dialog = linkDialog(page, "Add a link");
      const address = dialog.getByLabel("Address", { exact: true });
      for (const typed of ["javascript:alert(1)", "data:text/html,hi", "/admin"]) {
        await address.fill(typed);
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
        await expect(dialog.getByText(ADDRESS_HELP, { exact: true }), typed).toBeVisible();
        await expect(address, typed).toHaveAttribute("aria-invalid", "true");
        await expect(dialog).toBeVisible();
      }
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(dialog).toBeHidden();

      // Typed in the text, followed by a space: never linked.
      await appendRich(box, "Or javascript:alert(1) then ");
      await expect.poll(() => richText(box)).toBe("Pick this one, that one or the admin. Or javascript:alert(1) then");
      expect(await richLinks(box)).toEqual([]);
      expect(await rawHtml(box)).not.toMatch(/<a\b/);
    });

    test("an address pasted over one whole [blank] takes its place as a link, and over any other words makes them the link", async ({
      adminRequest,
      portalPage,
    }) => {
      const { page, box } = await portalBox(adminRequest, portalPage, "paste over blank");
      const address = "https://files.example.com/t-abc123";
      const shown = `<a href="${address}">${address}</a>`;
      const blank = "[WeTransfer link]";

      await writeRich(box, `Download it here: ${blank}`);
      await selectBack(page, blank);
      await pasteHtml(box, "", address);
      await expect.poll(() => richHtml(box)).toBe(`<p>Download it here: ${shown}</p>`);
      // The cursor is after the link, and typing stays out of it.
      await page.keyboard.type(" today");
      await expect.poll(() => richHtml(box)).toBe(`<p>Download it here: ${shown} today</p>`);

      // A space selected with the blank stays where it was, and an address
      // copied as a link from another page counts the same.
      await writeRich(box, `Here: ${blank} today`);
      for (let i = 0; i < "today".length; i++) await page.keyboard.press("ArrowLeft");
      await selectBack(page, `${blank} `);
      await pasteHtml(box, `<a href="${address}" target="_blank">${address}</a>`, address);
      await expect.poll(() => richHtml(box)).toBe(`<p>Here: ${shown} today</p>`);

      // One whose words were shortened by the page it came from shows and goes
      // to the address behind them.
      await writeRich(box, `Here: ${blank}`);
      await selectBack(page, blank);
      await pasteHtml(box, `<a href="${address}">https://files.example.com/t-ab…</a>`, "https://files.example.com/t-ab…");
      await expect.poll(() => richHtml(box)).toBe(`<p>Here: ${shown}</p>`);

      // Any other words become the link, and so does a blank with words beside it.
      for (const words of ["our gallery", `here ${blank}`]) {
        await writeRich(box, `See ${words}`);
        await selectBack(page, words);
        await pasteHtml(box, "", address);
        await expect.poll(() => richHtml(box), words).toBe(`<p>See <a href="${address}">${words}</a></p>`);
      }

      // Words pasted over a blank are pasted as usual.
      await writeRich(box, "Until [last day]");
      await selectBack(page, "[last day]");
      await pasteHtml(box, "", "December 1");
      await expect.poll(() => richHtml(box)).toBe("<p>Until December 1</p>");
    });

    test("the link dialog opens with Words empty on one whole [blank], so the address takes its place", async ({
      adminRequest,
      portalPage,
    }) => {
      const { page, box } = await portalBox(adminRequest, portalPage, "link over blank");
      const address = "https://files.example.com/t-abc123";
      const shown = `<a href="${address}">${address}</a>`;
      const blank = "[WeTransfer link]";
      const added = linkDialog(page, "Add a link");

      await writeRich(box, `Download it here: ${blank}`);
      await selectBack(page, blank);
      await page.keyboard.press("ControlOrMeta+k");
      await expect(added.getByLabel("Words", { exact: true })).toHaveValue("");
      // Cancel leaves the blank as it was, still selected for the button.
      await added.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(added).toBeHidden();
      expect(await richText(box)).toBe(`Download it here: ${blank}`);
      await tool(page, "Link").click();
      await expect(added.getByLabel("Words", { exact: true })).toHaveValue("");
      await added.getByLabel("Address", { exact: true }).fill(address);
      await added.getByRole("button", { name: "Save", exact: true }).click();
      await expect(added).toBeHidden();
      await expect.poll(() => richHtml(box)).toBe(`<p>Download it here: ${shown}</p>`);

      // A blank that is already a link's words is put right the same way.
      await writeRich(box, "Watch ");
      await page.keyboard.press("ControlOrMeta+k");
      await added.getByLabel("Address", { exact: true }).fill(address);
      await added.getByLabel("Words", { exact: true }).fill(blank);
      await added.getByRole("button", { name: "Save", exact: true }).click();
      await expect.poll(() => richLinks(box)).toEqual([{ words: blank, href: address }]);
      await box.locator("a").click();
      await page.keyboard.press("ControlOrMeta+k");
      const editing = linkDialog(page, "Edit link");
      await expect(editing.getByLabel("Address", { exact: true })).toHaveValue(address);
      await expect(editing.getByLabel("Words", { exact: true })).toHaveValue("");
      await editing.getByRole("button", { name: "Save", exact: true }).click();
      await expect(editing).toBeHidden();
      await expect.poll(() => richHtml(box)).toBe(`<p>Watch ${shown}</p>`);
    });

    test('"example.com" and "name@example.com" in the link dialog become https://example.com and mailto:name@example.com, with the words as typed', async ({
      adminRequest,
      portalPage,
    }) => {
      const { page, box } = await portalBox(adminRequest, portalPage, "dialog words");
      const dialog = linkDialog(page, "Add a link");
      const addLink = async (address: string, words = "") => {
        await page.keyboard.press("ControlOrMeta+k");
        await dialog.getByLabel("Address", { exact: true }).fill(address);
        await dialog.getByLabel("Words", { exact: true }).fill(words);
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
        await expect(dialog).toBeHidden();
      };
      await writeRich(box, "Our site ");
      await addLink("example.com");
      await page.keyboard.type(" or write to ");
      await addLink("name@example.com");
      await page.keyboard.type(" or see ");
      await addLink("example.com/menu", "Our Menu");
      await expect.poll(() => richLinks(box)).toEqual([
        { words: "example.com", href: "https://example.com" },
        { words: "name@example.com", href: "mailto:name@example.com" },
        { words: "Our Menu", href: "https://example.com/menu" },
      ]);
      // Typing after a link stays out of it.
      await expect.poll(() => richText(box)).toBe(
        "Our site https://example.com or write to name@example.com or see Our Menu (https://example.com/menu)",
      );
    });

    test("a link with no words reads its address, opens in the dialog filled in when edited, and Remove unlinks it", async ({
      adminRequest,
      portalPage,
    }) => {
      const { page, box } = await portalBox(adminRequest, portalPage, "link edit");
      await writeRich(box, "See ");
      await page.keyboard.press("ControlOrMeta+k");
      const added = linkDialog(page, "Add a link");
      await added.getByLabel("Address", { exact: true }).fill("https://example.com/menu");
      await expect(added.getByLabel("Words", { exact: true })).toHaveValue("");
      await added.getByRole("button", { name: "Save", exact: true }).click();
      await expect(added).toBeHidden();
      await expect.poll(() => richLinks(box)).toEqual([{ words: "https://example.com/menu", href: "https://example.com/menu" }]);

      // The cursor in the link: the dialog edits it.
      await box.locator("a").click();
      await page.keyboard.press("ControlOrMeta+k");
      const editing = linkDialog(page, "Edit link");
      await expect(editing).toBeVisible();
      await expect(editing.getByLabel("Address", { exact: true })).toHaveValue("https://example.com/menu");
      await expect(editing.getByLabel("Words", { exact: true })).toHaveValue("https://example.com/menu");
      await editing.getByRole("button", { name: "Remove", exact: true }).click();
      await expect(editing).toBeHidden();
      await expect.poll(() => richLinks(box)).toEqual([]);
      expect(await richText(box)).toBe("See https://example.com/menu");
      expect(await rawHtml(box)).not.toMatch(/<a\b/);
    });

    test("Save, Remove or Cancel in the link dialog puts the focus back in the text", async ({ adminRequest, portalPage }) => {
      const { page, box } = await portalBox(adminRequest, portalPage, "dialog focus");
      await writeRich(box, "Our menu: ");
      await tool(page, "Link").click();
      const added = linkDialog(page, "Add a link");
      await added.getByLabel("Address", { exact: true }).fill("example.com/menu");
      await added.getByRole("button", { name: "Save", exact: true }).click();
      await expect(added).toBeHidden();
      await expect(box).toBeFocused();
      // Typing goes on in the text, after the link (whose words are its
      // address, so its text form is the address).
      await page.keyboard.type(" today");
      await expect.poll(() => richText(box)).toBe("Our menu: https://example.com/menu today");
      expect(await richLinks(box)).toEqual([{ words: "example.com/menu", href: "https://example.com/menu" }]);

      await box.locator("a").click();
      await tool(page, "Link").click();
      const editing = linkDialog(page, "Edit link");
      await editing.getByRole("button", { name: "Remove", exact: true }).click();
      await expect(editing).toBeHidden();
      await expect(box).toBeFocused();

      await tool(page, "Link").click();
      await added.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(added).toBeHidden();
      await expect(box).toBeFocused();
    });

    test("a link made over words with a space or a paragraph's end at their edge leaves the space and the paragraphs as they were", async ({
      adminRequest,
      portalPage,
    }) => {
      const { page, box } = await portalBox(adminRequest, portalPage, "link edges");
      const added = linkDialog(page, "Add a link");
      const press = async (key: string, times: number) => {
        for (let i = 0; i < times; i++) await page.keyboard.press(key);
      };
      // "gallery " with the space after it, as a double-click on Windows takes it.
      await writeRich(box, "see our gallery today");
      await press("ArrowLeft", "today".length);
      await press("Shift+ArrowLeft", "gallery ".length);
      await page.keyboard.press("ControlOrMeta+k");
      await expect(added.getByLabel("Words", { exact: true })).toHaveValue("gallery");
      await added.getByLabel("Address", { exact: true }).fill("example.com/gallery");
      await added.getByRole("button", { name: "Save", exact: true }).click();
      await expect(added).toBeHidden();
      await expect.poll(() => richHtml(box)).toBe('<p>see our <a href="https://example.com/gallery">gallery</a> today</p>');

      // Words that run to the start of the next paragraph.
      await writeRich(box, "see our gallery\n\ntoday");
      await press("ArrowLeft", "today".length);
      await press("Shift+ArrowLeft", "gallery".length + 1);
      await page.keyboard.press("ControlOrMeta+k");
      await expect(added.getByLabel("Words", { exact: true })).toHaveValue("gallery");
      await added.getByLabel("Address", { exact: true }).fill("example.com/gallery");
      await added.getByRole("button", { name: "Save", exact: true }).click();
      await expect(added).toBeHidden();
      await expect.poll(() => richHtml(box)).toBe('<p>see our <a href="https://example.com/gallery">gallery</a></p><p>today</p>');
    });

    test("the cursor right after a link adds a new one beside it, and a phone number written with spaces links", async ({
      adminRequest,
      portalPage,
    }) => {
      const { page, box } = await portalBox(adminRequest, portalPage, "link beside");
      const added = linkDialog(page, "Add a link");
      await writeRich(box, "Call ");
      await page.keyboard.press("ControlOrMeta+k");
      await added.getByLabel("Address", { exact: true }).fill("tel:+1 (555) 123-4567");
      await added.getByLabel("Words", { exact: true }).fill("the studio");
      await added.getByRole("button", { name: "Save", exact: true }).click();
      await expect(added).toBeHidden();
      // The cursor sits at the link's end, where Save left it.
      await page.keyboard.press("ControlOrMeta+k");
      await expect(added).toBeVisible();
      await expect(added.getByLabel("Address", { exact: true })).toHaveValue("");
      await added.getByLabel("Address", { exact: true }).fill("example.com");
      await added.getByLabel("Words", { exact: true }).fill("the site");
      await added.getByRole("button", { name: "Save", exact: true }).click();
      await expect(added).toBeHidden();
      await expect.poll(() => richLinks(box)).toEqual([
        { words: "the studio", href: "tel:+15551234567" },
        { words: "the site", href: "https://example.com" },
      ]);
    });

    // The browser reports a closed dialog a moment after it closes, so both
    // happen in one step here: the report always comes with the next one open.
    test("Mod-K pressed the moment the link dialog closes opens it again, and it stays open", async ({
      adminRequest,
      portalPage,
    }) => {
      const { page, box } = await portalBox(adminRequest, portalPage, "link reopened");
      const added = linkDialog(page, "Add a link");
      await writeRich(box, "Call ");
      await page.keyboard.press("ControlOrMeta+k");
      await added.getByLabel("Address", { exact: true }).fill("example.com");
      await added.getByLabel("Words", { exact: true }).fill("the site");
      const closed = await added.getByRole("button", { name: "Save", exact: true }).evaluate(async (save: HTMLElement) => {
        const dialog = save.closest("dialog")!;
        const reported = new Promise<void>((done) => dialog.addEventListener("close", () => done(), { once: true }));
        save.click();
        const wasClosed = !dialog.open;
        const mac = /Mac/.test(navigator.platform);
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", { key: "k", code: "KeyK", metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }),
        );
        await reported;
        return wasClosed;
      });
      expect(closed).toBe(true);
      await expect(added).toBeVisible();
      await expect(added.getByLabel("Address", { exact: true })).toHaveValue("");
      await added.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(added).toBeHidden();
      await expect.poll(() => richLinks(box)).toEqual([{ words: "the site", href: "https://example.com" }]);
    });

    test("a click on the plan summary's label puts the cursor in its editor", async ({ adminRequest, adminPage: page }) => {
      const p = await newProject(adminRequest, "Writing label click");
      const box = await openPlan(page, p.id);
      await page.locator("label", { hasText: "Plan summary" }).click();
      await expect(box).toBeFocused();
    });

    test("Enter in the link dialog inside the plan form or the portal box saves the link and closes the dialog, and posts neither form", async ({
      adminRequest,
      adminPage: page,
      portalPage,
    }) => {
      const p = await newProject(adminRequest, "Writing dialog enter");
      const updates = postsTo(page, "/api/admin/update");
      const posts = postsTo(page, "/api/portal/messages");
      const dialog = linkDialog(page, "Add a link");

      // Words written first, so a form sent by mistake would have something to send.
      const plan = await openPlan(page, p.id);
      await writeRich(plan, "The plan is at ");
      await page.keyboard.press("ControlOrMeta+k");
      await dialog.getByLabel("Address", { exact: true }).fill("example.com/plan");
      await dialog.getByLabel("Address", { exact: true }).press("Enter");
      await expect(dialog).toBeHidden();
      await appendRich(plan, " and the venue at ");
      await page.keyboard.press("ControlOrMeta+k");
      await dialog.getByLabel("Address", { exact: true }).fill("venue.example.com");
      await dialog.getByLabel("Words", { exact: true }).fill("its page");
      await dialog.getByLabel("Words", { exact: true }).press("Enter");
      await expect(dialog).toBeHidden();
      await expect.poll(() => richLinks(plan)).toEqual([
        { words: "example.com/plan", href: "https://example.com/plan" },
        { words: "its page", href: "https://venue.example.com" },
      ]);

      await portalPage(p.email);
      await page.goto(portalOf(p.id));
      const messages = page.getByRole("region", { name: "Messages", exact: true });
      const box = await editor(messages, "Write to Julian");
      await writeRich(box, "Our menu is at ");
      await page.keyboard.press("ControlOrMeta+k");
      await dialog.getByLabel("Address", { exact: true }).fill("example.com/menu");
      await dialog.getByLabel("Address", { exact: true }).press("Enter");
      await expect(dialog).toBeHidden();
      await expect.poll(() => richLinks(box)).toEqual([{ words: "example.com/menu", href: "https://example.com/menu" }]);

      // Give a submit time to have gone, had there been one.
      await page.waitForTimeout(500);
      expect(updates).toEqual([]);
      expect(posts).toEqual([]);
      await expect(messages.getByText("Sent. I'll see it in my email too.")).toHaveCount(0);
    });

    test("a typed https:// address is linked, and a typed bare domain stays plain text", async ({ adminRequest, portalPage }) => {
      const { box } = await portalBox(adminRequest, portalPage, "autolink");
      const typed = "See https://example.com/plan today, not example.com or www.example.com again.";
      await writeRich(box, typed);
      await expect.poll(() => richText(box)).toBe(typed);
      expect(await richLinks(box)).toEqual([{ words: "https://example.com/plan", href: "https://example.com/plan" }]);
    });

    test("Clear formatting turns marks off and lists and quotes into paragraphs, and keeps links", async ({
      adminRequest,
      adminPage: page,
    }) => {
      const p = await newProject(adminRequest, "Writing clear");
      const formatted =
        '<p><strong>Bold</strong> <em>italic</em> <u>under</u> and <a href="https://example.com/a">a link</a></p>' +
        "<ul><li>One</li><li>Two</li></ul><blockquote><p>Quoted</p></blockquote>";
      await seedPlan(p.id, { html: formatted });
      const plan = await openPlan(page, p.id);
      await expect.poll(() => richHtml(plan)).toBe(serializeRich(parseRich(formatted)));

      await plan.click();
      await page.keyboard.press("ControlOrMeta+a");
      await tool(page, "Clear formatting").click();
      await expect
        .poll(() => richHtml(plan))
        .toBe('<p>Bold italic under and <a href="https://example.com/a">a link</a></p><p>One</p><p>Two</p><p>Quoted</p>');
      for (const name of TOGGLES) await expect(tool(page, name), name).toHaveAttribute("aria-pressed", "false");
    });

    test("a toolbar button inside the plan form or the portal box never submits it", async ({
      adminRequest,
      adminPage: page,
      portalPage,
    }) => {
      const p = await newProject(adminRequest, "Writing no submit");
      const updates = postsTo(page, "/api/admin/update");
      const posts = postsTo(page, "/api/portal/messages");
      const pressEach = async () => {
        for (const name of TOOLS) {
          await expect(tool(page, name), name).toHaveAttribute("type", "button");
          await tool(page, name).click();
          if (name === "Link") {
            const dialog = linkDialog(page, "Add a link");
            await expect(dialog).toBeVisible();
            await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
            await expect(dialog).toBeHidden();
          }
        }
      };

      const plan = await openPlan(page, p.id);
      await writeRich(plan, "A plan for the day");
      await pressEach();

      await portalPage(p.email);
      await page.goto(portalOf(p.id));
      const messages = page.getByRole("region", { name: "Messages", exact: true });
      const box = await editor(messages, "Write to Julian");
      await writeRich(box, "Hello there");
      await expect(messages.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
      await pressEach();

      await page.waitForTimeout(500);
      expect(updates).toEqual([]);
      expect(posts).toEqual([]);
      await expect(messages.getByText("Sent. I'll see it in my email too.")).toHaveCount(0);
    });

    test("keyboard only: Tab reaches the toolbar as one stop with the arrows moving through it, then the text, then out (from a list too), the shortcuts and Mod-K work, and Escape puts the focus back", async ({
      adminRequest,
      portalPage,
    }) => {
      const { page, messages, box } = await portalBox(adminRequest, portalPage, "keyboard");
      const toolbarFocus = formattingToolbar(page).locator(":focus");
      const assist = messages.getByRole("button", { name: "Help me write this" });

      await box.click();
      await page.keyboard.press("Shift+Tab");
      await expect(tool(page, "Bold")).toBeFocused();
      await page.keyboard.press("ArrowRight");
      await expect(tool(page, "Italic")).toBeFocused();
      await page.keyboard.press("End");
      await expect(tool(page, "Clear formatting")).toBeFocused();
      await page.keyboard.press("ArrowRight");
      await expect(tool(page, "Bold")).toBeFocused();
      await page.keyboard.press("ArrowLeft");
      await expect(tool(page, "Clear formatting")).toBeFocused();
      await page.keyboard.press("Home");
      await expect(tool(page, "Bold")).toBeFocused();
      await page.keyboard.press("ArrowRight");
      await expect(tool(page, "Italic")).toBeFocused();

      // One stop: Tab goes from the toolbar to the text, and back the
      // toolbar's stop is the button last used.
      await page.keyboard.press("Tab");
      await expect(box).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(tool(page, "Italic")).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(toolbarFocus).toHaveCount(0);
      await expect(box).not.toBeFocused();
      await page.keyboard.press("Tab");
      await expect(tool(page, "Italic")).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(box).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(assist).toBeFocused();

      // From a list, Tab still leaves, and the item isn't indented.
      await writeRich(box, "- First\n- Second");
      await page.keyboard.press("Tab");
      await expect(assist).toBeFocused();
      expect(await richText(box)).toBe("- First\n- Second");

      // The shortcuts.
      await writeRich(box, "plain ");
      for (const [key, words] of [
        ["b", "bold"],
        ["i", "it"],
        ["u", "un"],
      ]) {
        await page.keyboard.press(`ControlOrMeta+${key}`);
        await page.keyboard.type(words);
        await page.keyboard.press(`ControlOrMeta+${key}`);
        if (key !== "u") await page.keyboard.type(" ");
      }
      await expect.poll(() => richHtml(box)).toBe("<p>plain <strong>bold</strong> <em>it</em> <u>un</u></p>");

      // Mod-K opens the link dialog, and Escape closes it and puts the focus back.
      await page.keyboard.press("ControlOrMeta+k");
      const dialog = linkDialog(page, "Add a link");
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(box).toBeFocused();
      await page.keyboard.type(" end");
      await expect.poll(() => richText(box)).toBe("plain bold it un end");
    });

    test("aria-pressed on Bold, Italic, Underline, Bulleted list, Numbered list and Quote follows the selection, Link has aria-haspopup and no aria-pressed, and Clear formatting has neither", async ({
      adminRequest,
      portalPage,
    }) => {
      const { page, box } = await portalBox(adminRequest, portalPage, "pressed");
      for (const name of TOGGLES) await expect(tool(page, name), name).toHaveAttribute("aria-pressed", "false");
      await expect(tool(page, "Link")).toHaveAttribute("aria-haspopup", "dialog");
      await expect(tool(page, "Link")).not.toHaveAttribute("aria-pressed");
      await expect(tool(page, "Clear formatting")).not.toHaveAttribute("aria-pressed");
      await expect(tool(page, "Clear formatting")).not.toHaveAttribute("aria-haspopup");

      // A mark: on over the marked word, off with the caret before it, on
      // again with the caret at its end. (The arrows move the caret the same
      // way on every platform, where Home and End don't.)
      for (const name of ["Bold", "Italic", "Underline"]) {
        await writeRich(box, "plain word");
        for (let i = 0; i < "word".length; i++) await page.keyboard.press("Shift+ArrowLeft");
        await tool(page, name).click();
        await expect(tool(page, name), name).toHaveAttribute("aria-pressed", "true");
        await page.keyboard.press("ArrowLeft");
        await expect(tool(page, name), name).toHaveAttribute("aria-pressed", "false");
        for (let i = 0; i < "word".length; i++) await page.keyboard.press("ArrowRight");
        await expect(tool(page, name), name).toHaveAttribute("aria-pressed", "true");
      }

      // The blocks: one list at a time, and the quote.
      await writeRich(box, "A line");
      await tool(page, "Bulleted list").click();
      await expect(tool(page, "Bulleted list")).toHaveAttribute("aria-pressed", "true");
      await expect(tool(page, "Numbered list")).toHaveAttribute("aria-pressed", "false");
      await tool(page, "Numbered list").click();
      await expect(tool(page, "Numbered list")).toHaveAttribute("aria-pressed", "true");
      await expect(tool(page, "Bulleted list")).toHaveAttribute("aria-pressed", "false");
      await tool(page, "Numbered list").click();
      await expect(tool(page, "Numbered list")).toHaveAttribute("aria-pressed", "false");
      await tool(page, "Quote").click();
      await expect(tool(page, "Quote")).toHaveAttribute("aria-pressed", "true");
      await tool(page, "Quote").click();
      await expect(tool(page, "Quote")).toHaveAttribute("aria-pressed", "false");
      await expect.poll(() => richHtml(box)).toBe("<p>A line</p>");
      // Link and Clear formatting never take aria-pressed.
      await expect(tool(page, "Link")).not.toHaveAttribute("aria-pressed");
      await expect(tool(page, "Clear formatting")).not.toHaveAttribute("aria-pressed");
    });

    test("text the page fills in fires no change of its own: a fresh template leaves Compose untouched, while the AI fill and a chip change mark it touched", async ({
      adminRequest,
      adminPage: page,
      fakes,
    }) => {
      const p = await newProject(adminRequest, "Writing filled");
      const { panel, body } = await openCompose(page, p.id);
      const template = panel.getByRole("combobox", { name: "Email template" });
      // Leaves the Messages tab and comes back through the project's tabs, so
      // the panel mounts again from what was kept for it.
      const remount = async () => {
        const tabs = page.getByRole("navigation", { name: "Project" });
        await tabs.getByRole("link", { name: "Overview", exact: true }).click();
        await expect(composeToggle(page)).toHaveCount(0, { timeout: 60_000 });
        await tabs.getByRole("link", { name: "Messages", exact: true }).click();
        await expect(composeToggle(page)).toBeVisible({ timeout: 60_000 });
      };

      // A fresh template: nothing is kept, so the bar comes back closed.
      await template.selectOption("inquiry-reply");
      await expect.poll(() => richText(body)).toContain("for all the details about your");
      await remount();
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "false");

      // The AI fill is kept, so the bar comes back open on it.
      await openComposeBar(page);
      await template.selectOption("inquiry-reply");
      await expect.poll(() => richText(body)).toContain("for all the details about your");
      await fakes.script({ replies: ["Subject: Your wedding\n\nHi,\n\nFILLED-DRAFT See you soon.\n\nJulian"] });
      await panel.getByRole("button", { name: "Draft with AI" }).click();
      await expect.poll(() => richText(body), { timeout: 60_000 }).toContain("FILLED-DRAFT See you soon.");
      await remount();
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");
      await expect.poll(async () => richText(await editor(panel, "Email body"))).toContain("FILLED-DRAFT See you soon.");

      // A chip change is kept too, from a fresh page with nothing kept.
      await page.goto(messagesOf(p.id));
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "false");
      await openComposeBar(page);
      await editor(panel, "Email body");
      const planner = stampedAddress("writing planner");
      const chip = panel.getByRole("button", { name: `Remove ${planner}` });
      await panel.getByRole("textbox", { name: "Cc", exact: true }).fill(planner);
      await panel.getByRole("button", { name: "Add", exact: true }).click();
      await expect(chip).toBeVisible();
      await remount();
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");
      await expect(chip).toBeVisible();
    });

    test("typing in the controlled editor: typed mid-paragraph with no delay, then Enter and more, the text is exact and the caret sits after the last typed character, and after a fill, typing at a placed caret keeps the fill and the new text", async ({
      adminRequest,
      adminPage: page,
    }) => {
      const p = await newProject(adminRequest, "Writing typing");
      const plain = await openCompose(page, p.id);
      await writeRich(plain.body, "Hello world");
      await caretAfter(plain.body, "Hello");
      await page.keyboard.type(" there", { delay: 0 });
      await page.keyboard.press("Enter");
      await page.keyboard.type("More.", { delay: 0 });
      await expect.poll(() => richText(plain.body)).toBe("Hello there\n\nMore. world");
      // The next key lands right after the last one typed.
      await page.keyboard.type("!");
      await expect.poll(() => richText(plain.body)).toBe("Hello there\n\nMore.! world");

      const filled = await openCompose(page, p.id, "inquiry-reply");
      await expect.poll(() => richText(filled.body)).toContain("for all the details about your");
      const links = await richLinks(filled.body);
      expect(links.length).toBeGreaterThan(0);
      await caretAfter(filled.body, "Talk soon,");
      await page.keyboard.type(" and thanks again");
      await expect.poll(() => richText(filled.body)).toContain("Talk soon, and thanks again\nJulian");
      expect(await richText(filled.body)).toContain("for all the details about your");
      expect(await richLinks(filled.body)).toEqual(links);
    });

    test("an empty editor shows the placeholder, which goes once there's text", async ({ adminRequest, portalPage }) => {
      const { box } = await portalBox(adminRequest, portalPage, "placeholder");
      const empty = box.locator("p.is-editor-empty");
      await expect(empty).toHaveAttribute("data-placeholder", "Write to Julian…");
      // The site's rule draws it (the browser reports the words, or the
      // attribute they come from).
      expect(await empty.evaluate((p) => getComputedStyle(p, "::before").content)).toMatch(
        /Write to Julian…|attr\(data-placeholder\)/,
      );
      await writeRich(box, "Hi");
      await expect(box.locator("[data-placeholder]")).toHaveCount(0);
      await expect(box.locator(".is-editor-empty")).toHaveCount(0);
      // Emptied again, it shows again.
      await writeRich(box, "");
      await expect(empty).toHaveAttribute("data-placeholder", "Write to Julian…");
    });
  });

  // ── Compose's Copy ──

  test.describe("Copy", () => {
    test("Compose's Copy puts HTML and text on the clipboard, each leading with the subject", async ({
      adminRequest,
      adminPage: page,
    }) => {
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      const p = await newProject(adminRequest, "Writing copy");
      const c = await openCompose(page, p.id, "inquiry-reply");
      await expect.poll(() => richText(c.body)).toContain("for all the details about your");
      const subject = await c.subject.inputValue();
      expect(subject).toBeTruthy();
      const text = await richText(c.body);
      const [first] = await richLinks(c.body);
      expect(first, "the template's first named link").toBeDefined();

      await c.panel.getByRole("button", { name: "Copy", exact: true }).click();
      await expect(c.panel.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
      const copied = await readClipboard(page);
      expect(copied.text).toBe(`Subject: ${subject}\n\n${text}`);
      const html = copied.html ?? "";
      const href = first.href.replace(/&/g, "&amp;");
      expect(html).toContain(`Subject: ${subject}`);
      expect(html).toContain(href);
      expect(html).toContain(first.words);
      expect(html.indexOf(`Subject: ${subject}`)).toBeLessThan(html.indexOf(href));
    });

    test("Compose's Copy with both clipboard writes failing says Couldn't copy", async ({ adminRequest, adminPage: page }) => {
      await page.addInitScript(() => {
        const refuse = () => Promise.reject(new DOMException("Refused in the test", "NotAllowedError"));
        Object.defineProperty(Clipboard.prototype, "write", { value: refuse, configurable: true, writable: true });
        Object.defineProperty(Clipboard.prototype, "writeText", { value: refuse, configurable: true, writable: true });
      });
      const p = await newProject(adminRequest, "Writing copy fails");
      const c = await openCompose(page, p.id, "inquiry-reply");
      await c.panel.getByRole("button", { name: "Copy", exact: true }).click();
      await expect(c.panel.getByRole("button", { name: "Couldn't copy", exact: true })).toBeVisible();
      await expect(c.panel.getByRole("button", { name: "Copied", exact: true })).toHaveCount(0);
    });
  });

  // ── AI drafts ──

  test("an AI draft that arrives before the editor mounts shows once it does", async ({
    adminRequest,
    adminPage: page,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "Writing early draft");
    const hold = await holdEditor(page);
    await page.goto(`/admin/projects/${p.id}?compose=inquiry-reply`, { waitUntil: "domcontentloaded" });
    const panel = page.locator("#compose");
    const box = preMountBox(panel);
    await expect(box).toContainText("for all the details about your");

    await fakes.script({ replies: ["Subject: Your wedding\n\nHi,\n\nEARLY-DRAFT Everything is set for the day.\n\nJulian"] });
    const since = (await fakes.calls("ai")).length;
    const draftWithAi = panel.getByRole("button", { name: "Draft with AI" });
    // A press before the page runs its scripts is lost, so it's pressed again
    // while the AI hasn't been asked.
    await expect(async () => {
      if ((await chatsSince(fakes, since)).length === 0) await draftWithAi.click({ timeout: 2_000 });
      await expect(box).toContainText("EARLY-DRAFT Everything is set for the day.", { timeout: 2_000 });
    }).toPass({ timeout: 90_000 });
    expect(await chatsSince(fakes, since)).toHaveLength(1);
    // Still before the editor: the draft shows in the box, with nothing to type in.
    await expect(panel.getByRole("textbox", { name: "Email body" })).toHaveCount(0);
    await expect.poll(() => hold.seen()).toBeGreaterThan(0);

    hold();
    const body = await editor(panel, "Email body");
    await expect(preMountBox(panel)).toHaveCount(0);
    await expect.poll(() => richText(body)).toContain("EARLY-DRAFT Everything is set for the day.");
    expect(await richText(body)).not.toContain("for all the details about your");
  });

  // ── The portal box ──

  test("a failed send in the portal box keeps the text", async ({ adminRequest, portalPage }) => {
    const { p, page, messages, box, send } = await portalBox(adminRequest, portalPage, "failed send");
    await page.route("**/api/portal/messages", (route) => route.abort("failed"));
    await writeRich(box, "Can we start at four?\n\nThanks.");
    await send.click();
    // It may have gone all the same, so the line says to look first.
    await expect(messages.getByRole("alert")).toHaveText(
      "I couldn't tell whether that went through. Open this page in another tab to check before trying again. What you typed is still here.",
    );
    await expect.poll(() => richText(box)).toBe("Can we start at four?\n\nThanks.");
    await expect(send).toBeEnabled();
    expect((await readMessages(p.id, "kind")).filter((r) => r.kind === "portal")).toEqual([]);
  });

  test("text the page fills in fires no change of its own: the portal box cleared after a send keeps its Sent line", async ({
    adminRequest,
    portalPage,
  }) => {
    const { p, page, messages, box, send } = await portalBox(adminRequest, portalPage, "cleared");
    await writeRich(box, "See you on the day.");
    await send.click();
    const sent = messages.getByText("Sent. I'll see it in my email too.");
    await expect(sent).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => richText(box)).toBe("");
    // A change from the editor would set the box back to idle and take the
    // line away. Cleared by the page, it stays.
    await page.waitForTimeout(500);
    await expect(sent).toBeVisible();
    const rows = (await readMessages(p.id, "kind, body_text")).filter((r) => r.kind === "portal");
    expect(rows).toEqual([{ kind: "portal", body_text: "See you on the day." }]);
  });

  // ── The plan summary ──

  test("an old text-only plan with the portal's address and an outside one: the editor starts from the named links the portal shows, and one word edited and saved keeps those links in plan_summary_html", async ({
    adminRequest,
    adminPage: page,
    baseURL,
  }) => {
    const p = await newProject(adminRequest, "Writing old plan");
    const portal = `${new URL(baseURL!).origin}${portalOf(p.id)}`;
    await seedPlan(p.id, {
      html: null,
      text: `Getting ready at the inn.\nYour portal: ${portal}\nThe venue map: https://maps.example.com/venue`,
    });
    const plan = await openPlan(page, p.id);
    const named = [
      { words: "your client portal", href: portal },
      { words: "maps.example.com", href: "https://maps.example.com/venue" },
    ];
    await expect.poll(() => richLinks(plan)).toEqual(named);

    await replaceInRich(plan, "the inn", "the lodge");
    const saved = page.waitForResponse(
      (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/admin/update",
    );
    await page.getByRole("button", { name: "Save changes" }).click();
    expect((await saved).status()).toBe(200);

    const row = await readProject(p.id, "plan_summary, plan_summary_html");
    const html = serializeRich(parseRich(String(row.plan_summary_html ?? "")));
    for (const link of named) expect(html, link.words).toContain(`<a href="${link.href}">${link.words}</a>`);
    expect(html).toContain("Getting ready at the lodge.");
    expect(String(row.plan_summary)).toContain("Getting ready at the lodge.");
  });

  test("the plan's AI draft goes in as paragraphs, and the replace confirm reads the plan's text", async ({
    adminRequest,
    adminPage: page,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "Writing plan draft");
    const plan = await openPlan(page, p.id);
    // Every confirm the page asks, answered No.
    const asked: string[] = [];
    page.on("dialog", async (d) => {
      asked.push(d.message());
      await d.dismiss();
    });
    const planHead = page.locator("div", { has: page.locator("#a-plan-label") }).last();
    const draftWithAi = planHead.getByRole("button", { name: "Draft with AI" });

    // An empty plan: no confirm, and the draft goes in as paragraphs.
    await fakes.script({ replies: ["A relaxed day at the inn.\n\nPortraits at golden hour."] });
    let since = (await fakes.calls("ai")).length;
    await draftWithAi.click();
    await expect
      .poll(() => richHtml(plan), { timeout: 60_000 })
      .toBe("<p>A relaxed day at the inn.</p><p>Portraits at golden hour.</p>");
    await expect(page.getByText("AI draft. Review and edit before saving.")).toBeVisible();
    expect(asked).toEqual([]);
    expect(await chatsSince(fakes, since)).toHaveLength(1);

    // A plan with words: the confirm asks first, and a No keeps the plan.
    since = (await fakes.calls("ai")).length;
    await draftWithAi.click();
    await expect.poll(() => asked).toEqual(["Replace the current plan summary with an AI draft?"]);
    await page.waitForTimeout(300);
    expect(await chatsSince(fakes, since)).toEqual([]);
    expect(await richText(plan)).toBe("A relaxed day at the inn.\n\nPortraits at golden hour.");

    // Formatting with no words (an empty list item) is no plan to replace:
    // no confirm.
    await writeRich(plan, "- ");
    await expect.poll(() => richText(plan)).toBe("");
    await fakes.script({ replies: ["Second draft.\n\nWith two paragraphs."] });
    since = (await fakes.calls("ai")).length;
    await draftWithAi.click();
    await expect.poll(() => richHtml(plan)).toBe("<p>Second draft.</p><p>With two paragraphs.</p>");
    expect(asked).toHaveLength(1);
    expect(await chatsSince(fakes, since)).toHaveLength(1);
  });
});

// ── Without the test store ──

test("a public page (/ and /inquire) loads no code holding ProseMirror", async ({ page }) => {
  const editorChunks = await watchEditor(page);
  let scripts = 0;
  page.on("response", (r) => {
    if (/^\/_next\/static\/chunks\/.+\.js$/.test(new URL(r.url()).pathname)) scripts++;
  });
  for (const path of ["/", "/inquire"]) {
    await page.goto(path);
    await expect(page.locator("main").first()).toBeVisible();
    // Time for any code loaded after the page's own.
    await page.waitForTimeout(500);
  }
  // The pages did load code, so none of it holding the editor's means something.
  expect(scripts).toBeGreaterThan(0);
  expect(editorChunks()).toBe(0);
});

test("the journal draft's Copy without ClipboardItem copies the text and says Copied", async ({ adminPage: page, fakes }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, "ClipboardItem");
  });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/admin/content?tab=copy");
  await page.getByLabel("What to draft").selectOption("journal");
  await page.getByLabel("Topic or brief").fill("Why I shoot weddings documentary-style");
  await fakes.script({
    replies: [JSON.stringify({ title: "Documentary weddings", excerpt: "", body: "One.\n\nTwo.", tags: [] })],
  });
  await page.getByRole("button", { name: "Draft post" }).click();
  const body = await editor(page, "Body");
  await expect.poll(() => richText(body)).toBe("One.\n\nTwo.");
  expect(await page.evaluate(() => typeof (window as { ClipboardItem?: unknown }).ClipboardItem)).toBe("undefined");

  await page.getByRole("button", { name: "Copy Body", exact: true }).click();
  await expect(page.getByRole("button", { name: "Copied Body", exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("One.\n\nTwo.");
});
