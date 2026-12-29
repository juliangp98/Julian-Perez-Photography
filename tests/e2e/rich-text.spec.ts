import { test, expect } from "@playwright/test";
import {
  isEmptyRich,
  isSafeHref,
  linkBeside,
  normaliseText,
  parseRich,
  planHtmlOf,
  refusalMessage,
  RICH_LIMITS,
  sameRich,
  serializeRich,
  shownBeside,
  textNodes,
  textOf,
  textToHtml,
} from "../../src/lib/rich-text";
import { cleanWrittenHtml } from "../../src/lib/email/mail-html";
import {
  cutMarked,
  linkRegistry,
  linkTokens,
  markLinks,
  registerOwnLinks,
  resolveDraft,
  richFromText,
  subjectFromText,
  swapQuestionnaire,
  withoutMarkers,
  type OwnLinks,
} from "../../src/lib/email/link-markers";
import { fillTemplate } from "../../src/lib/email/email-pipeline";
import { LINK_WORDS } from "../../src/lib/labels";
import { bookingLinks, siteLinkWords, studioLinks } from "../../src/lib/project-links";
import { SITE_URL } from "../../src/lib/site-settings-data";
import { fileHref } from "../../src/lib/uploads";
import type { Columns } from "./support/missing-columns";
import { runScript } from "./support/run-script";

// The pure rules behind written text (src/lib/rich-text.ts, the written
// cleaner in src/lib/email/mail-html.ts and src/lib/email/link-markers.ts):
// what the cleaner keeps and refuses, the tree the parser reads, the text
// form of a link, a list and a quote, plain text through HTML and back,
// what shows beside a link, older text rows as named links, the plan's HTML
// only while its text matches, link markers with their words and capitals,
// Julian's own addresses as numbered markers, a model's answer resolved
// against the keys it was offered, and the questionnaire following the Cc
// chips. No browser, no server.

const COMPOSE = RICH_LIMITS.compose;
const text = (html: string) => textOf(parseRich(html));
const clean = (html: string) => cleanWrittenHtml(html, COMPOSE);

test.describe("the written cleaner", () => {
  test("scripts, styles, event handlers, images and iframes go; the words stay", () => {
    expect(
      clean(
        '<p onclick="steal()">Hi<script>alert(1)</script><style>p{color:red}</style><img src="https://x.example/i.png" onerror="y()"><iframe src="https://evil.example"></iframe> there</p>',
      ),
    ).toEqual({ html: "<p>Hi there</p>", text: "Hi there" });
  });

  test("paragraphs, line breaks, bold, italics, underline, lists, quotes and links are kept, a link with its href alone", () => {
    const html =
      '<p>One <strong>bold</strong>, <em>it</em>, <u>under</u><br>next</p><ul><li>a</li></ul><ol><li>b</li></ol><blockquote><p>q</p></blockquote><p><a href="https://x.example/a" target="_blank" rel="noopener noreferrer" class="link">x</a></p>';
    const kept = clean(html);
    expect(kept.refused).toBeUndefined();
    expect(kept).toMatchObject({
      html: '<p>One <strong>bold</strong>, <em>it</em>, <u>under</u><br>next</p><ul><li>a</li></ul><ol><li>b</li></ol><blockquote><p>q</p></blockquote><p><a href="https://x.example/a">x</a></p>',
    });
  });

  test("strike-through in written HTML keeps its words and loses the tag", () => {
    expect(clean("<p>a <s>one</s> <strike>two</strike> <del>three</del> b</p>")).toEqual({
      html: "<p>a one two three b</p>",
      text: "a one two three b",
    });
  });

  test("Gmail's nested divs flatten, a link inside a link splits, and a link with no address is words", () => {
    expect(clean("<div><div>Hi</div><div>there</div></div>")).toMatchObject({ html: "<p>Hi</p><p>there</p>" });
    // An HTML parser (and a browser) closes the outer link where the inner
    // one opens: each keeps its own address.
    expect(clean('<p><a href="https://a.example">x <a href="https://b.example">y</a></a></p>')).toMatchObject({
      html: '<p><a href="https://a.example">x </a><a href="https://b.example">y</a></p>',
    });
    expect(clean('<p><a>words</a> and <a href="">more</a></p>')).toMatchObject({ html: "<p>words and more</p>" });
  });

  test("empty, spaces only and empty list items are refused as empty", () => {
    for (const html of ["", "<p> </p>", "<p>&nbsp;</p>", "<ul><li></li></ul>", "<p><br></p>"]) {
      expect(clean(html), html).toEqual({ refused: "empty" });
      expect(isEmptyRich(html), html).toBe(true);
      expect(text(html), html).toBe("");
    }
    expect(isEmptyRich("<p>a</p>")).toBe(false);
  });

  test("a javascript:, data: or relative link is refused, named by its words", () => {
    expect(clean('<p>See <a href="javascript:alert(1)">this <b>one</b></a></p>')).toEqual({ refused: "bad-link", words: "this one" });
    expect(clean('<p><a href="data:text/html,x">the file</a></p>')).toEqual({ refused: "bad-link", words: "the file" });
    expect(clean('<p><a href="/admin">admin</a></p>')).toEqual({ refused: "bad-link", words: "admin" });
    // Web, email and phone links are links.
    for (const href of ["https://x.example", "http://x.example/a", "mailto:j@s.example", "tel:+15551234567"]) {
      expect(isSafeHref(href), href).toBe(true);
      expect(clean(`<p><a href="${href}">go</a></p>`).refused, href).toBeUndefined();
    }
    for (const href of ["javascript:x", "data:x", "/admin", "//x.example", "x.example", "https://"]) expect(isSafeHref(href), href).toBe(false);
  });

  test("past a limit: the raw input before parsing, then the text, then the cleaned HTML", () => {
    const limits = { text: 100, html: 200, raw: 1000 };
    expect(cleanWrittenHtml("x".repeat(1001), limits)).toEqual({ refused: "too-long", over: "raw" });
    expect(cleanWrittenHtml(`<p>${"a".repeat(101)}</p>`, limits)).toEqual({ refused: "too-long", over: "text" });
    expect(cleanWrittenHtml(`<p>${"<strong>a</strong> ".repeat(30)}</p>`, limits)).toEqual({ refused: "too-long", over: "html" });
  });

  test("a refused link whose words are only punctuation is named by them as written", () => {
    expect(refusalMessage({ refused: "bad-link", words: "..." }, "portal")).toBe(
      "This link can't go out: .... Use a web address, an email address or a phone number.",
    );
  });

  test("each refusal reads as its place says it", () => {
    expect(refusalMessage({ refused: "empty" }, "compose")).toBe("Write a message first.");
    expect(refusalMessage({ refused: "empty" }, "plan")).toBeUndefined();
    expect(refusalMessage({ refused: "too-long", over: "text" }, "compose")).toBe(
      "That's too long to send: keep it under 20,000 characters, links included.",
    );
    expect(refusalMessage({ refused: "too-long", over: "text" }, "portal")).toBe(
      "That's too long to send: keep it under 5,000 characters, links included.",
    );
    expect(refusalMessage({ refused: "too-long", over: "text" }, "plan")).toBe(
      "The plan is too long: keep it under 10,000 characters, links included.",
    );
    expect(refusalMessage({ refused: "too-long", over: "raw" }, "portal")).toBe(
      "That has too much formatting to send. Shorten it or take some formatting out.",
    );
    expect(refusalMessage({ refused: "too-long", over: "html" }, "plan")).toBe(
      "The plan has too much formatting to save. Shorten it or take some formatting out.",
    );
    expect(refusalMessage({ refused: "bad-link", words: "click here" }, "compose")).toBe(
      "This link can't go out: click here. Use a web address, an email address or a phone number.",
    );
    expect(refusalMessage({ refused: "bad-link", words: "the map" }, "plan")).toBe(
      "This link can't be saved: the map. Use a web address, an email address or a phone number.",
    );
  });
});

test.describe("the text form", () => {
  test("a link whose words are its address, with or without the scheme, gives the address once", () => {
    expect(text('<p><a href="https://x.example/a">https://x.example/a</a></p>')).toBe("https://x.example/a");
    expect(text('<p>See <a href="https://x.example/a">x.example/a</a>.</p>')).toBe("See https://x.example/a.");
  });

  test("a link alone on its line reads 'words: url', and with anything else on its line 'words (url)'", () => {
    const P = "https://docs.example/p";
    expect(text(`<p>Here it is:<br><a href="${P}">Your proposal</a></p>`)).toBe(`Here it is:\nYour proposal: ${P}`);
    expect(text(`<p>Sign here: <a href="${P}">the agreement</a></p>`)).toBe(`Sign here: the agreement (${P})`);
    expect(text(`<p>I think <a href="${P}">your proposal</a> has it all.</p>`)).toBe(`I think your proposal (${P}) has it all.`);
    expect(text(`<p>Here's <a href="${P}">your proposal</a>.</p>`)).toBe(`Here's your proposal (${P}).`);
    expect(text(`<p>Would you mind leaving <a href="${P}">a short review</a>? Most of my clients</p>`)).toBe(
      `Would you mind leaving a short review (${P})? Most of my clients`,
    );
  });

  test("email and phone links give the address or number without the scheme", () => {
    expect(text('<p>Write to <a href="mailto:j@studio.example">me</a> or call <a href="tel:+15551234567">my phone</a></p>')).toBe(
      "Write to me (j@studio.example) or call my phone (+15551234567)",
    );
    expect(text('<p><a href="mailto:j@studio.example">j@studio.example</a></p>')).toBe("j@studio.example");
    expect(text('<p><a href="mailto:j@studio.example">Email me</a></p>')).toBe("Email me: j@studio.example");
  });

  test("lists, nested lists, a paragraph inside an item and a quote", () => {
    expect(
      text(
        "<p>lead:</p><ul><li>x</li><li><p>y</p><ul><li>z</li></ul></li></ul><ol><li>one</li><li>two</li></ol><blockquote><p>q1</p><p>q2</p></blockquote><p>after</p>",
      ),
    ).toBe("lead:\n- x\n- y\n  - z\n\n1. one\n2. two\n\n    q1\n\n    q2\n\nafter");
    // A paragraph inside an item is unwrapped, the next one on a new line.
    expect(serializeRich(parseRich("<ul><li><p>a</p><p>b</p></li></ul>"))).toBe("<ul><li>a<br>b</li></ul>");
  });

  test("entities are decoded", () => {
    expect(text("<p>a &amp; b &lt;c&gt;&nbsp;d</p>")).toBe("a & b <c> d");
  });

  test("words only, for a snippet", () => {
    expect(textOf(parseRich('<p>Here\'s <a href="https://docs.example/p">your proposal</a>.</p>'), "words")).toBe("Here's your proposal.");
  });
});

test.describe("plain text through HTML and back", () => {
  const cases = [
    "a\n\n\nb",
    "\n\na\n\n",
    "a\r\nb",
    "a  \tb",
    "a  \n  b",
    "lead:\n- x\n- y\nmore",
    "a\n\n- x",
    "- a\n\n- b",
    "Text with <, & and a bare URL https://x.example/a.",
    "Hi,\nJulian",
  ];

  test("textOf(parseRich(textToHtml(t))) is normaliseText(t), and that text comes back unchanged", () => {
    for (const t of cases) {
      const back = textOf(parseRich(textToHtml(t)));
      expect(back, JSON.stringify(t)).toBe(normaliseText(t));
      expect(normaliseText(back), JSON.stringify(t)).toBe(back);
      expect(textOf(parseRich(textToHtml(back))), JSON.stringify(t)).toBe(back);
    }
    expect(normaliseText("a\n\n\nb")).toBe("a\n\nb");
    expect(normaliseText("lead:\n- x\n- y\nmore")).toBe("lead:\n- x\n- y\n\nmore");
    expect(textToHtml("lead:\n- x\n- y\nmore")).toBe("<p>lead:</p><ul><li>x</li><li>y</li></ul><p>more</p>");
  });

  test("an address is linked as itself, with the sentence's punctuation outside it, and a bad one stays words", () => {
    const t = "See https://x.example/a. Then http://, ok";
    expect(textToHtml(t)).toBe('<p>See <a href="https://x.example/a">https://x.example/a</a>. Then http://, ok</p>');
    expect(textOf(parseRich(textToHtml(t)))).toBe(t);
    // "[[…]]" is words here.
    expect(textToHtml("[[proposal]]")).toBe("<p>[[proposal]]</p>");
  });
});

test.describe("what shows beside a link", () => {
  test("an email link's recipients, a phone link's number, a web link's host", () => {
    expect(linkBeside("mailto:x@evil.example")).toBe("x@evil.example");
    expect(linkBeside("tel:+19005551234")).toBe("+19005551234");
    expect(linkBeside("mailto:?to=a@b.example")).toBe("a@b.example");
    expect(linkBeside("mailto:j@s.example?cc=e@x.example&subject=Hi")).toBe("j@s.example, e@x.example");
    expect(linkBeside("https://www.venue.example/weddings")).toBe("venue.example");
  });

  test("an international host as punycode, and the real host past a name in front of it", () => {
    expect(linkBeside("https://bücher.example/x")).toBe("xn--bcher-kva.example");
    expect(linkBeside("https://site.example@evil.example/p")).toBe("evil.example");
  });

  test("nothing when the words already say it", () => {
    expect(shownBeside("https://venue.example/w", "venue.example")).toBeUndefined();
    expect(shownBeside("https://venue.example/w", "https://venue.example/w")).toBeUndefined();
    expect(shownBeside("mailto:j@s.example", "j@s.example")).toBeUndefined();
    expect(shownBeside("https://venue.example/w", "the venue")).toBe("venue.example");
    expect(shownBeside("mailto:x@evil.example", "julian@studio.example")).toBe("x@evil.example");
    expect(shownBeside("tel:+19005551234", "call me")).toBe("+19005551234");
  });

  test("words that copy a lookalike address still show its real host: punycode, or the host past a name", () => {
    const lookalike = "https://julianperezphotogr\u0430phy.com/admin";
    expect(shownBeside(lookalike, "julianperezphotogr\u0430phy.com/admin")).toBe("xn--julianperezphotogrphy-57q.com");
    expect(shownBeside(lookalike, lookalike)).toBe("xn--julianperezphotogrphy-57q.com");
    const named = "https://julianperezphotography.com@evil.example/";
    expect(shownBeside(named, named)).toBe("evil.example");
  });

  test("direction overrides in a link's words are taken out, so they can't turn the host round", () => {
    const nodes = parseRich('<p><a href="https://evil.example/">\u202Epay \u2066here\u2069</a> now</p>');
    expect(serializeRich(nodes)).toBe('<p><a href="https://evil.example/">pay here</a> now</p>');
  });
});

test.describe("nesting and line breaks", () => {
  const deep = (n: number, open: string, close: string) => `${open.repeat(n)}x${close.repeat(n)}`;

  test("lists, quotes and marks nested thousands deep are read, kept and written without running out of stack", () => {
    for (const [open, close] of [
      ["<ul><li>", "</li></ul>"],
      ["<blockquote>", "</blockquote>"],
      ["<strong>", "</strong>"],
      ["<div>", "</div>"],
    ]) {
      const nodes = parseRich(deep(5_000, open, close) + "<p>after</p>");
      expect(text(serializeRich(nodes))).toMatch(/x[\s\S]*after$/);
      expect(sameRich(serializeRich(nodes), serializeRich(parseRich(serializeRich(nodes))))).toBe(true);
    }
    // Past the cap a list's words go on in the list it sits in.
    expect(serializeRich(parseRich(deep(3, "<ul><li>", "</li></ul>")))).toBe("<ul><li><ul><li><ul><li>x</li></ul></li></ul></li></ul>");
    expect(serializeRich(parseRich(`${"<ul>".repeat(150)}<li>a</li><li>b</li>${"</ul>".repeat(150)}<p>tail</p>`))).toMatch(
      /<li>a<br>b<\/li>(?:<\/ul>|<\/li>)+<p>tail<\/p>$/,
    );
  });

  test("written HTML nested deeper than the cap is cleaned, not refused or thrown on", () => {
    const result = cleanWrittenHtml(deep(450, "<ul><li>", "</li></ul>"), RICH_LIMITS.portal);
    expect("html" in result && text(result.html)).toMatch(/x$/);
  });

  test("written HTML nested too deep to read to the end is refused, never cut short", () => {
    const result = cleanWrittenHtml(`<p>Hi</p>${deep(2_000, "<ul><li>", "</li></ul>")}<p>tail</p>`, RICH_LIMITS.portal);
    expect(result).toEqual({ refused: "too-long", over: "html" });
  });

  test("two links to one address on either side of a line break stay two, and the break stays", () => {
    const two = textToHtml("https://x.example/a\nhttps://x.example/a");
    expect(serializeRich(parseRich(two))).toBe(
      '<p><a href="https://x.example/a">https://x.example/a</a><br><a href="https://x.example/a">https://x.example/a</a></p>',
    );
    expect(text(two)).toBe("https://x.example/a\nhttps://x.example/a");
    expect(serializeRich(parseRich('<p><a href="https://x.example/">one<br>two</a></p>'))).toBe(
      '<p><a href="https://x.example/">one<br>two</a></p>',
    );
  });
});

test.describe("a project's site links", () => {
  const ID = "p-site-links";
  const STORE = "https://abc.private.blob.vercel-storage.com";
  const invoice = `${STORE}/docs/invoice.pdf`;
  const gone = `${STORE}/docs/old-contract.pdf`;
  const words = siteLinkWords(
    { id: ID, documents: [{ label: "Invoice", type: "invoice", url: invoice, paidAt: "2026-12-01" }] },
    ["http://localhost:3100"],
  );

  test("an older key on the questionnaire, a paid invoice and a document no longer on the project", () => {
    expect(words(`${SITE_URL}/questionnaire/weddings?project=${ID}&key=older-key`)).toBe(LINK_WORDS.questionnaire);
    expect(words(`${SITE_URL}${fileHref(ID, invoice)}`)).toBe(LINK_WORDS.invoice);
    expect(words(`${SITE_URL}${fileHref(ID, gone)}`)).toBeUndefined();
  });

  test("the inquiry form reads by name, for this project or a new one, and the Book page in mail already sent", () => {
    expect(words(`${SITE_URL}/inquire`)).toBe(LINK_WORDS.inquire);
    expect(words(`${SITE_URL}/inquire?project=${ID}&key=older-key`)).toBe(LINK_WORDS.inquire);
    expect(words(`${SITE_URL}/inquire?project=another-project`)).toBeUndefined();
    expect(words(`${SITE_URL}/book`)).toBe(LINK_WORDS.booking);
  });

  test("a site path on another host, on a preview origin not given, or for another project reads its host", () => {
    expect(words(`http://localhost:3100/portal/projects/${ID}`)).toBe(LINK_WORDS.portal);
    expect(words(`https://copy.example/portal/projects/${ID}`)).toBeUndefined();
    expect(words(`https://preview-abc.vercel.app/portal/projects/${ID}`)).toBeUndefined();
    expect(words(`${SITE_URL}/portal/projects/another-project`)).toBeUndefined();
    expect(words(`${SITE_URL}/questionnaire/weddings?project=another-project`)).toBeUndefined();
    const nodes = textNodes(`Here: https://preview-abc.vercel.app/portal/projects/${ID}`, { words });
    expect(serializeRich(nodes)).toBe(
      `<p>Here: <a href="https://preview-abc.vercel.app/portal/projects/${ID}">preview-abc.vercel.app</a></p>`,
    );
  });

  test("on a booking's session, its booking's page reads as the portal; another booking's, or one on another host, reads its host", () => {
    const BOOKING = "b-site-links";
    const session = siteLinkWords({ id: ID }, ["http://localhost:3100"], [], { booking: BOOKING });
    expect(session(`${SITE_URL}/portal/bookings/${BOOKING}`)).toBe(LINK_WORDS.portal);
    expect(session(`http://localhost:3100/portal/bookings/${BOOKING}/`)).toBe(LINK_WORDS.portal);
    // The session's own project address still reads as the portal.
    expect(session(`${SITE_URL}/portal/projects/${ID}`)).toBe(LINK_WORDS.portal);
    expect(session(`${SITE_URL}/portal/bookings/another-booking`)).toBeUndefined();
    expect(session(`https://preview-abc.vercel.app/portal/bookings/${BOOKING}`)).toBeUndefined();
    // A one-off names no booking page.
    expect(words(`${SITE_URL}/portal/bookings/${BOOKING}`)).toBeUndefined();
    const nodes = textNodes(`Here: ${SITE_URL}/portal/bookings/another-booking`, { words: session });
    expect(serializeRich(nodes)).toBe(
      `<p>Here: <a href="${SITE_URL}/portal/bookings/another-booking">${new URL(SITE_URL).hostname.replace(/^www\./, "")}</a></p>`,
    );
  });

  test("a booking's own contract and payments read by their names, and by their hosts without them; a contract on another session reads through that session's file", () => {
    const CONTRACT = "https://square.example.com/contract";
    const PAY = "https://square.example.com/pay";
    const payment = { kind: "payment" as const, addedAt: "2026-11-10T15:00:00.000Z" };
    const payments = [
      { ...payment, id: "r", label: "Retainer", url: PAY, paidAt: "2026-12-01" },
      { ...payment, id: "p", label: "Second payment" },
    ];
    const holder = { id: "p-holder", documents: [{ type: "contract", uploadedBy: "julian", url: gone }] };
    const named = siteLinkWords({ id: ID }, [], [], { bookingLinks: bookingLinks({ contractUrl: CONTRACT, payments }, holder) });
    expect(named(CONTRACT)).toBe(LINK_WORDS.contract);
    expect(named(PAY)).toBe(LINK_WORDS.invoice);
    // The booking's own contract is the one it names, not the session's.
    expect(named(`${SITE_URL}${fileHref(holder.id, gone)}`)).toBeUndefined();
    const held = siteLinkWords({ id: ID }, [], [], { bookingLinks: bookingLinks({ payments }, holder) });
    expect(held(`${SITE_URL}${fileHref(holder.id, gone)}`)).toBe(LINK_WORDS.contract);
    expect(held(`https://copy.example${fileHref(holder.id, gone)}`)).toBeUndefined();
    expect(words(CONTRACT)).toBeUndefined();
    expect(words(PAY)).toBeUndefined();
    expect(bookingLinks(undefined)).toEqual([]);
    // A session's own link at the same address keeps its own words.
    const own = siteLinkWords({ id: ID, documents: [{ label: "Print shop", type: "other", uploadedBy: "julian", url: PAY }] }, [], [], {
      bookingLinks: bookingLinks({ payments }),
    });
    expect(own(PAY)).toBe("Print shop");
  });

  test("a Studio call whose address was cleared is left out", () => {
    const call = (url: string | null) => ({ label: "Book a call", url: url as string });
    const links = studioLinks(
      {
        calls: {
          discoveryCall: call(null),
          planningCall: call("https://cal.example/plan"),
          weddingTimelineCall: call(null),
          venueWalkthrough: call(null),
        },
      },
      "portraits",
    );
    expect(links.map((l) => l.href).every((href) => href === "https://cal.example/plan")).toBe(true);
    expect(links.map((l) => l.words)).not.toContain(LINK_WORDS["discovery-call"]);
  });
});

test.describe("rows kept as text", () => {
  const SITE = "https://studio.example/portal/projects/p1";
  const words = (href: string) => (href === SITE ? "your client portal" : undefined);
  const html = (t: string) => serializeRich(textNodes(t, { words }));

  test("'words <url>', '<url>' alone, '<mailto:…>' and 'words <mailto:x>'", () => {
    expect(html("Here's the proposal <https://docs.example/p>")).toBe(
      '<p>Here\'s the proposal (<a href="https://docs.example/p">docs.example</a>)</p>',
    );
    expect(html("<https://www.venue.example/w>")).toBe('<p><a href="https://www.venue.example/w">venue.example</a></p>');
    expect(html("<mailto:a@b.example>")).toBe('<p><a href="mailto:a@b.example">a@b.example</a></p>');
    expect(html("Write to me <mailto:x@y.example>")).toBe('<p>Write to me (<a href="mailto:x@y.example">x@y.example</a>)</p>');
  });

  test("a site link reads its words, any other bare address its host", () => {
    expect(html(`See ${SITE} and https://www.venue.example/x.`)).toBe(
      `<p>See <a href="${SITE}">your client portal</a> and <a href="https://www.venue.example/x">venue.example</a>.</p>`,
    );
  });

  test("without hosts, an address reads as itself", () => {
    expect(serializeRich(textNodes("See <https://docs.example/p>\n<https://docs.example/q>", { hosts: false }))).toBe(
      '<p>See <a href="https://docs.example/p">https://docs.example/p</a><br><a href="https://docs.example/q">https://docs.example/q</a></p>',
    );
  });
});

test.describe("the plan's HTML", () => {
  test("used only while its text is the plan's text", () => {
    const html = "<p>Ceremony at <strong>4</strong></p><ul><li>Portraits</li></ul>";
    expect(planHtmlOf(html, "Ceremony at 4\n- Portraits")).toBe(html);
    expect(planHtmlOf(html, "  Ceremony at 4\n- Portraits\n")).toBe(html);
    expect(planHtmlOf(html, "Ceremony at 5")).toBeUndefined();
    expect(planHtmlOf(null, "Ceremony at 4")).toBeUndefined();
    expect(planHtmlOf("", "")).toBeUndefined();
  });

  test("the editor's own HTML and the canonical form are the same writing", () => {
    expect(sameRich("<ul><li><p>a</p></li></ul>", "<ul><li>a</li></ul>")).toBe(true);
    expect(sameRich("<p>a</p><p></p>", "<p>a</p>")).toBe(true);
    expect(sameRich("<p><strong>a</strong><br><strong>b</strong></p>", "<p><strong>a<br>b</strong></p>")).toBe(true);
    expect(sameRich('<p><a href="https://x.example" target="_blank" rel="noopener">x</a></p>', '<p><a href="https://x.example">x</a></p>')).toBe(true);
    expect(sameRich("<p>a</p>", "<p>b</p>")).toBe(false);
  });
});

test.describe("link markers", () => {
  const P = "https://docs.example/proposal.pdf";
  const tokens = {
    firstName: "Avery",
    venue: "The [[contract]] Barn",
    proposalUrl: P,
    contractUrl: undefined,
    reviewUrl: "javascript:alert(1)",
    planningCallUrl: "https://calendar.example/plan",
    packageInclusions: "- Six hours\n- An online gallery",
  };
  const registry = linkRegistry(tokens, { planningCall: "timeline" });

  test("the registry holds each usable link token with its words, and the planning call by its kind", () => {
    expect(registry.get("proposal")).toEqual({ href: P, words: LINK_WORDS.proposal });
    expect(registry.get("planning-call")?.words).toBe("the timeline call");
    expect(linkRegistry(tokens).get("planning-call")?.words).toBe("the planning call");
    expect(registry.has("contract")).toBe(false);
    expect(registry.has("review")).toBe(false);
  });

  test("two tokens on one address are one entry, with the first one's words", () => {
    const two = { portalUrl: "https://studio.example/x", galleryUrl: "https://studio.example/x" };
    expect([...linkRegistry(two)]).toEqual([["portal", { href: "https://studio.example/x", words: LINK_WORDS.portal }]]);
    expect(linkTokens(two)).toEqual({ portalUrl: "[[portal]]", galleryUrl: "[[portal]]" });
  });

  test("a client's value can never form a marker, and a token with no address stays to fill in", () => {
    expect(withoutMarkers("[[contract]] and [[[portal]]] and [[ proposal ]]")).toBe("[contract] and [portal] and [ proposal ]");
    const filled = fillTemplate("At {{venue}}: {{contractUrl}}", linkTokens(tokens));
    expect(filled).toBe("At The [contract] Barn: [contractUrl]");
    expect(richFromText(filled, registry)).toBe("<p>At The [contract] Barn: [contractUrl]</p>");
  });

  test("a column read as null is no value: it stays to fill in, and no link is made of it", () => {
    const empty = { clientName: null, venue: null, questionnaireNudge: null, galleryUrl: null, proposalUrl: P };
    expect(linkTokens(empty)).toEqual({
      clientName: undefined,
      venue: undefined,
      questionnaireNudge: undefined,
      galleryUrl: undefined,
      proposalUrl: "[[proposal]]",
    });
    expect([...linkRegistry(empty).keys()]).toEqual(["proposal"]);
    expect(fillTemplate("Hi {{clientName}} at {{venue}}", linkTokens(empty))).toBe("Hi [clientName] at [venue]");
  });

  test("a marker is a link with its words, a capital where a line or a sentence starts", () => {
    const html = richFromText("Here it is again:\n[[proposal]]\n\nThanks. [[ Proposal ]] has the details, and [[proposal]] too.", registry);
    expect(html).toBe(
      `<p>Here it is again:<br><a href="${P}">Your proposal</a></p><p>Thanks. <a href="${P}">Your proposal</a> has the details, and <a href="${P}">your proposal</a> too.</p>`,
    );
    expect(textOf(parseRich(html))).toBe(
      `Here it is again:\nYour proposal: ${P}\n\nThanks. Your proposal (${P}) has the details, and your proposal (${P}) too.`,
    );
  });

  test("a film's address is a link that reads as itself, several each after its name, and only the review is a marker", () => {
    const films = { highlightFilmUrl: "https://films.example.com/look", filmUrl: "https://films.example.com/day", filmReviewUrl: "https://reviews.example.com/julian" };
    const registry = linkRegistry(films);
    expect([...registry.keys()]).toEqual(["review"]);
    const fill = (body: string, tokens: Record<string, string>) => richFromText(fillTemplate(body, linkTokens(tokens)), registry);
    expect(fill("Watch it here:\n{{highlightFilmUrl}}\n\nThanks,", films)).toBe(
      '<p>Watch it here:<br><a href="https://films.example.com/look">https://films.example.com/look</a></p><p>Thanks,</p>',
    );
    // Several, a line each: the name stays words beside its link, and the
    // text says each address once.
    const several = "Ceremony (4K): https://films.example.com/ceremony?v=1&t=2\nWhole day: https://films.example.com/day";
    const html = fill("Watch it here:\n{{filmUrl}}", { ...films, filmUrl: several });
    expect(html).toBe(
      '<p>Watch it here:<br>Ceremony (4K): <a href="https://films.example.com/ceremony?v=1&amp;t=2">https://films.example.com/ceremony?v=1&amp;t=2</a><br>' +
        'Whole day: <a href="https://films.example.com/day">https://films.example.com/day</a></p>',
    );
    expect(text(html)).toBe(`Watch it here:\n${several}`);
    // A name that reads as a marker stays words.
    expect(text(fill("{{filmUrl}}", { ...films, filmUrl: "[[review]]: https://films.example.com/day" }))).not.toContain("reviews.example.com");
    expect(text(fill("A few words from you:\n{{filmReviewUrl}}", films))).toBe(
      "A few words from you:\nA short review: https://reviews.example.com/julian",
    );
  });

  test("a subject's markers are their words, unlinked", () => {
    expect(subjectFromText("[[proposal]] for the 12th", registry)).toBe("Your proposal for the 12th");
    expect(subjectFromText("About [[proposal]] and [[unknown]]", registry)).toBe("About your proposal and [link]");
  });

  test("the package's inclusions are a list", () => {
    expect(richFromText(fillTemplate("It includes:\n{{packageInclusions}}", linkTokens(tokens)), registry)).toBe(
      "<p>It includes:</p><ul><li>Six hours</li><li>An online gallery</li></ul>",
    );
  });

  test("what the model wrote is words: markup, unknown and unoffered markers, single brackets", () => {
    const own: OwnLinks = new Map();
    const reg = linkRegistry(tokens);
    registerOwnLinks([markLinks("see https://venue.example/w", reg, own)], reg, own, { cap: 8 });
    const { html, unresolved } = resolveDraft(
      "[[link-1]] first. <script>x()</script> <a href=\"https://evil.example\">x</a> [[contract]] [[review]] [proposal] {{proposalUrl}} [[proposal]]",
      reg,
      ["proposal", "link-1"],
    );
    expect(html).toBe(
      '<p><a href="https://venue.example/w">venue.example</a> first. &lt;script&gt;x()&lt;/script&gt; &lt;a href="[link]"&gt;x&lt;/a&gt; [link] [link] [proposal] {{proposalUrl}} <a href="https://docs.example/proposal.pdf">your proposal</a></p>',
    );
    expect(unresolved).toBe(2);
  });

  test("a raw offered address is a link showing itself, an unknown one is [link]", () => {
    const { html } = resolveDraft(`Here: ${P} and https://made-up.example/x`, registry, ["proposal"]);
    expect(html).toBe(`<p>Here: <a href="${P}">${P}</a> and [link]</p>`);
  });

  test("Julian's addresses become numbered markers, the same one once, at most the cap, only what the cut keeps", () => {
    const reg = linkRegistry(tokens);
    const own: OwnLinks = new Map();
    const addresses = Array.from({ length: 9 }, (_, i) => `https://a${i + 1}.example/page`);
    const steer = markLinks(`${addresses.join(" ")} ${addresses[0]} and ${P}`, reg, own);
    const plan = cutMarked(markLinks(`${"x".repeat(30)} https://cut-out.example/long/path then more`, reg, own), 40);
    expect(plan).toBe(`${"x".repeat(30)}…`);
    const [s] = registerOwnLinks([steer, plan], reg, own, { cap: 8 });
    expect(s).toBe(
      `${Array.from({ length: 8 }, (_, i) => `[[link-${i + 1}]]`).join(" ")} [link] [[link-1]] and [[proposal]]`,
    );
    expect(reg.get("link-1")).toEqual({ href: addresses[0], words: "a1.example", keepCase: true });
    expect(reg.has("link-9")).toBe(false);
    expect([...reg.values()].some((e) => e.href.includes("cut-out"))).toBe(false);
  });

  test("a cut never lands inside a marker, so every address stays whole", () => {
    const marked = `${"x".repeat(35)} [[link-1]] more`;
    for (let max = 36; max < 47; max++) {
      const cut = cutMarked(marked, max);
      expect(cut, String(max)).not.toMatch(/\[\[(?![a-z0-9-]+\]\])/);
      expect(cut.replace(/\[\[[a-z0-9-]+\]\]/g, "")).not.toContain("[");
    }
    expect(cutMarked(marked, 100)).toBe(marked);
  });

  test("an own link at the start of a line keeps its host's case", () => {
    const reg = linkRegistry({});
    reg.set("link-1", { href: "https://Venue.example/w", words: "venue.example", keepCase: true });
    expect(richFromText("[[link-1]] has the map", reg)).toBe('<p><a href="https://Venue.example/w">venue.example</a> has the map</p>');
  });
});

test.describe("the questionnaire and the Cc chips", () => {
  const KEYED = "https://studio.example/questionnaire/weddings?project=p1&key=k9";
  const BARE = "https://studio.example/questionnaire/weddings?project=p1";
  const keyed = {
    questionnaireUrl: KEYED,
    questionnaireLead: "It's already filled in with what I have:",
    questionnaireNudge:
      "When you have a few minutes, there's one thing that helps me prepare, and it's already filled in with what I have: [[questionnaire]]",
  };
  const unkeyed = {
    questionnaireUrl: BARE,
    questionnaireLead: "Here it is:",
    questionnaireNudge: "When you have a few minutes, there's one thing that helps me prepare: [[questionnaire]]",
  };
  const fill = (t: string, set: typeof keyed) => richFromText(fillTemplate(t, linkTokens(set)), linkRegistry(set));
  const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replaceAll("&amp;", "&"));
  const TEMPLATE = "Hi,\n\nCould you fill out a form for me?\n{{questionnaireLead}} {{questionnaireUrl}}\n\n{{questionnaireNudge}}\n\nJulian";

  test("a Cc swaps the line and the lead with their links whole, and removing it swaps them back", () => {
    const body = fill(TEMPLATE, keyed);
    expect(body).toContain("&amp;key=k9");
    const copied = swapQuestionnaire(body, true, keyed, unkeyed);
    expect(copied).toBe(fill(TEMPLATE, unkeyed));
    expect(copied).not.toContain("key=");
    expect(hrefs(copied)).toEqual([BARE, BARE]);
    expect(swapQuestionnaire(copied, false, keyed, unkeyed)).toBe(body);
  });

  test("an edited line loses the keyed words with their comma, and they don't come back", () => {
    const body = fill(
      "When you have a few minutes, there's one thing that really helps me prepare, and it's already filled in with what I have: [[questionnaire]]",
      keyed,
    );
    const copied = swapQuestionnaire(body, true, keyed, unkeyed);
    expect(textOf(parseRich(copied))).toBe(
      `When you have a few minutes, there's one thing that really helps me prepare: the planning questionnaire (${BARE})`,
    );
    expect(copied).not.toMatch(/, \.|and it's \./);
    const back = swapQuestionnaire(copied, false, keyed, unkeyed);
    expect(textOf(parseRich(back))).toBe(
      `When you have a few minutes, there's one thing that really helps me prepare: the planning questionnaire (${KEYED})`,
    );
  });

  test("the keyed lead on a line of its own above its link becomes 'Here it is:', the link bare", () => {
    const body = fill("It's already filled in with what I have:\n{{questionnaireUrl}}", keyed);
    const copied = swapQuestionnaire(body, true, keyed, unkeyed);
    expect(textOf(parseRich(copied))).toBe(`Here it is:\nThe planning questionnaire: ${BARE}`);
    // Removing the Cc puts back only the link.
    expect(textOf(parseRich(swapQuestionnaire(copied, false, keyed, unkeyed)))).toBe(
      `Here it is:\nThe planning questionnaire: ${KEYED}`,
    );
  });

  test("a link whose address is written with &amp; still swaps, and Julian's own words are untouched", () => {
    const body = `<p>My words, <a href="${KEYED.replace("&", "&amp;")}">the form</a>, stay.</p>`;
    const copied = swapQuestionnaire(body, true, keyed, unkeyed);
    expect(copied).toBe(`<p>My words, <a href="${BARE}">the form</a>, stay.</p>`);
    expect(swapQuestionnaire("<p>Nothing to swap.</p>", true, keyed, unkeyed)).toBe("<p>Nothing to swap.</p>");
  });
});

test.describe("the plan's HTML in the store", () => {
  test("a save without its column keeps the plan's text and reports it once a save", async () => {
    const { plan } = await runScript<Columns>("missing-columns");
    // The first try names the HTML and is made again without it; the next
    // save leaves it out from the start.
    const named = plan.writes.map((columns) => columns.includes("plan_summary_html"));
    expect(named).toEqual([true, false, false]);
    for (const columns of plan.writes) expect(columns).toContain("plan_summary");
    expect(plan.reports.map((r) => [r.level, r.tags])).toEqual([
      ["warning", { route: "admin/update", stage: "plan-html" }],
      ["warning", { route: "admin/update", stage: "plan-html" }],
    ]);
  });

  test("the list reads and a second photographer's leave it out, and a project's own pages ask for it", async () => {
    const { reads } = await runScript<Columns>("missing-columns");
    for (const read of ["list", "portalList", "photographer"] as const) {
      expect(reads[read], read).toContain("plan_summary");
      expect(reads[read], read).not.toContain("plan_summary_html");
    }
    for (const read of ["ownerPage", "client"] as const) expect(reads[read], read).toContain("plan_summary_html");
  });
});
