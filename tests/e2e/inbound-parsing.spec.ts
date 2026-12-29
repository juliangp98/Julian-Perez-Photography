import { test, expect } from "@playwright/test";
import {
  findThreadAddress,
  isAutomated,
  parseForwarded,
  senderVerdict,
  addressOf,
  singleSender,
  authSegments,
  cloudflareResults,
  senderVerified,
  messageIds,
  mailHash,
  mailKey,
  isListMail,
  isMachineSender,
  headerRecord,
  displayName,
  mailFilingEnabled,
  plainFromLine,
  stripQuoted,
  answeredInQuote,
  withoutImagePlaceholders,
  htmlText,
  quotesAlert,
  type ForwardedMessage,
} from "../../src/lib/email/inbound";
import { forwardedAlready, forwardShows, type ForwardedRow } from "../../src/lib/email/forwarded";
import { answerReachesLine, SITE_SENDS } from "../../src/lib/email/thread-mail";

// The pure pieces of inbound mail handling, run without a browser or server.

test.beforeAll(() => {
  process.env.RESEND_INBOUND_DOMAIN = "in.example.test";
});

test("finds the project token in a reply or filing address", () => {
  expect(findThreadAddress(["Julian <reply+abc123@in.example.test>"])).toEqual({
    mode: "reply",
    token: "abc123",
  });
  expect(findThreadAddress(["someone@else.test", "log+xyz9@IN.example.test"])).toEqual({
    mode: "log",
    token: "xyz9",
  });
  // Same local part on another domain is not ours.
  expect(findThreadAddress(["reply+abc123@evil.test"])).toBeNull();
});

test("strips the quoted history from a reply", () => {
  const gmail = [
    "Sounds great, see you Saturday!",
    "",
    "On Mon, Nov 17, 2026 at 3:04 PM Julian Perez Photography <",
    "noreply@julianperezphotography.com> wrote:",
    "> Hi Avery, confirming 2pm.",
  ].join("\n");
  expect(stripQuoted(gmail)).toBe("Sounds great, see you Saturday!");

  const outlook = "Yes please.\r\n\r\n-----Original Message-----\r\nFrom: Julian";
  expect(stripQuoted(outlook)).toBe("Yes please.");

  expect(stripQuoted("No quote here.")).toBe("No quote here.");
});

test("strips Spanish, Portuguese and Outlook's Spanish quote headers, and everything below them", () => {
  const sig = "\n\n--\nJulian Perez\nJulian Perez Photography";
  // Spanish Gmail, on one line, then wrapped over two.
  const gmailEs = [
    "Perfecto, nos vemos el sábado.",
    "",
    "El lun, 17 nov 2026 a las 15:04, Julian Perez Photography (<noreply@julianperezphotography.com>) escribió:",
    "> Hola Avery, confirmo las 2pm.",
  ].join("\n");
  expect(stripQuoted(gmailEs)).toBe("Perfecto, nos vemos el sábado.");
  const wrappedEs = [
    "Perfecto, nos vemos el sábado.",
    "",
    "El lun, 17 nov 2026 a las 15:04, Julian Perez Photography (<",
    "noreply@julianperezphotography.com>) escribió:",
    "> Hola Avery, confirmo las 2pm.",
  ].join("\n");
  expect(stripQuoted(wrappedEs)).toBe("Perfecto, nos vemos el sábado.");
  // Spanish iPhone, with nothing below it, and with a signature below the quote.
  expect(stripQuoted("Sí, gracias.\n\nEl 17 nov 2026, a las 15:04, Julian Perez <julian@example.com> escribió:")).toBe(
    "Sí, gracias.",
  );
  expect(stripQuoted(`Sí, gracias.\n\nEl 17 nov 2026, a las 15:04, Julian <julian@example.com> escribió:\n\n> Hola${sig}`)).toBe(
    "Sí, gracias.",
  );
  // Portuguese Gmail, on one line and wrapped.
  expect(
    stripQuoted("Combinado.\n\nEm seg., 17 de nov. de 2026 às 15:04, Julian Perez <julian@example.com> escreveu:\n> Oi"),
  ).toBe("Combinado.");
  expect(stripQuoted("Combinado.\n\nEm seg., 17 de nov. de 2026 às 15:04, Julian Perez <\njulian@example.com> escreveu:\n> Oi")).toBe(
    "Combinado.",
  );
  // Outlook in Spanish: "De:" with "Enviado:", desktop Outlook's "Enviado el:" or "Fecha:" below it.
  expect(stripQuoted("Gracias.\r\n\r\nDe: Julian Perez <julian@example.com>\r\nEnviado: lunes, 17 de noviembre\r\nPara: Avery")).toBe(
    "Gracias.",
  );
  expect(
    stripQuoted(
      "Gracias.\r\n\r\nDe: Julian Perez <julian@example.com>\r\nEnviado el: lunes, 17 de noviembre de 2026 15:04\r\nPara: Avery\r\nAsunto: Hola",
    ),
  ).toBe("Gracias.");
  expect(stripQuoted("Gracias.\n\nDe: Julian Perez <julian@example.com>\nFecha: lunes, 17 de noviembre\nAsunto: Hola")).toBe("Gracias.");
  // A sentence starting "El" or "De:" on its own isn't a header.
  expect(stripQuoted("El sábado está bien.\nDe: nada.")).toBe("El sábado está bien.\nDe: nada.");
});

test("in any language, a header naming the alerts address with a quote below it is cut", () => {
  const alerts = "noreply@julianperezphotography.com";
  // French Gmail, on one line and wrapped after the "<".
  const french = "Parfait, merci.\n\nLe lun. 17 nov. 2026 à 15:04, Avery via the site <noreply@julianperezphotography.com> a écrit :\n\n> Bonjour";
  expect(stripQuoted(french, alerts)).toBe("Parfait, merci.");
  const frenchWrapped = "Parfait, merci.\n\nLe lun. 17 nov. 2026 à 15:04, Avery via the site <\nnoreply@julianperezphotography.com> a écrit :\n> Bonjour";
  expect(stripQuoted(frenchWrapped, alerts)).toBe("Parfait, merci.");
  // Wrapped at the space before the "<", that space left on the first line or not.
  for (const end of ["", " "]) {
    const atSpace = `Parfait, merci.\n\nLe lun. 17 nov. 2026 à 15:04, Avery via the site${end}\n<noreply@julianperezphotography.com> a écrit :\n> Bonjour`;
    expect(stripQuoted(atSpace, alerts), JSON.stringify(end)).toBe("Parfait, merci.");
  }
  // German, wrapped the same way, under a blank line or straight under the reply.
  expect(
    stripQuoted("Danke.\n\nAm Mo., 17. Nov. 2026 um 15:04 Uhr schrieb Avery via the site\n<noreply@julianperezphotography.com>:\n> Hallo", alerts),
  ).toBe("Danke.");
  expect(
    stripQuoted("Danke.\nAm Mo., 17. Nov. 2026 um 15:04 Uhr schrieb Avery via the site\n<noreply@julianperezphotography.com>:\n> Hallo", alerts),
  ).toBe("Danke.");
  // The address split between two lines.
  const split = "Danke.\n\nAm 17.11.2026 um 15:04 schrieb Avery <noreply@julianperez\nphotography.com>:\n> Hallo";
  expect(stripQuoted(split, alerts)).toBe("Danke.");
  // A signature below the quote goes too.
  expect(stripQuoted(`${french}\n\n--\nJulian`, alerts)).toBe("Parfait, merci.");
  // Without a quote below, or without the address given, the line stays.
  expect(stripQuoted("Write to noreply@julianperezphotography.com, it bounces.", alerts)).toBe(
    "Write to noreply@julianperezphotography.com, it bounces.",
  );
  expect(stripQuoted("Merci.\n\nVon noreply@julianperezphotography.com:\n> Hallo")).toBe(
    "Merci.\n\nVon noreply@julianperezphotography.com:",
  );
  // The line above a one-line header is the reply's own.
  expect(stripQuoted("Merci.\nVon Avery <noreply@julianperezphotography.com>:\n> Hallo", alerts)).toBe("Merci.");
  // Also when the header starts with the address: a line without the date,
  // or one that ends a sentence, isn't the start of a wrapped header.
  expect(stripQuoted("Merci.\n<noreply@julianperezphotography.com> a écrit :\n> Hallo", alerts)).toBe("Merci.");
  expect(stripQuoted("Thanks\n<noreply@julianperezphotography.com> wrote:\n> Hallo", alerts)).toBe("Thanks");
  expect(stripQuoted("See you at 3.\n<noreply@julianperezphotography.com> wrote:\n> Hallo", alerts)).toBe("See you at 3.");
});

test("HTML-only mail reads as plain text: no line starts or ends with a space, and every quoted line starts with >", () => {
  const text = htmlText(
    '<div>  Hello there  </div>\n\t<p>\t Second line&nbsp;</p>  <span> </span><br>   <b>Third</b> <i>line</i> \n<blockquote type="cite"><div> Quoted </div><div>And more</div></blockquote>\n<p>After</p>',
  );
  for (const line of text.split("\n")) expect(line, JSON.stringify(line)).not.toMatch(/^[ \t]|[ \t]$/);
  expect(text).toBe("Hello there\n\nSecond line\n\nThird line\n\n> Quoted\n> And more\n\nAfter");
  // Nested quotes are marked once; the text after a quote is the sender's.
  expect(htmlText("<p>A</p><blockquote>Q1<blockquote>Q2</blockquote>Q3</blockquote>B")).toBe("A\n\n> Q1\n> Q2\n> Q3\nB");
  // The characters that mark a quote while reading are taken out of the input.
  expect(htmlText("a\u0001b<blockquote>q\u0002</blockquote>c")).toBe("a b\n> q\nc");
  // CRLF line breaks: a blank line inside a quote stays blank.
  expect(
    htmlText('<div>Hi</div>\r\n<blockquote type="cite">\r\n<div>How many guests?</div>\r\n\r\n<div>Shot list?</div>\r\n</blockquote>\r\n<div>About 120.</div>'),
  ).toBe("Hi\n\n> How many guests?\n\n> Shot list?\n\nAbout 120.");
});

test("a reply answered inside or below its quote is told apart from one with no text at all", () => {
  const alerts = "noreply@julianperezphotography.com";
  const header = `On Mon, Nov 17, 2026 at 3:04 PM Avery via the site <${alerts}> wrote:`;
  const inline = `${header}\n\n> Can we do Saturday?\n\nYes, at 2.\n\n> Reply to this email and it goes to Avery.`;
  const below = `On 11/17/26 Avery wrote:\n> Can we do Saturday?\n\nYes, Saturday works.`;
  for (const text of [inline, below]) {
    expect(stripQuoted(text, alerts), text).toBe("");
    expect(answeredInQuote(text, alerts), text).toBe(true);
  }
  // Nothing but the quote, a placeholder in it, or a signature below it.
  for (const text of [
    `${header}\n\n> Can we do Saturday?`,
    `${header}\n\n> Can we do Saturday?\n> [image: logo.png]\n[image: shot.png]`,
    `${header}\n\n> Can we do Saturday?\n\n-- \nJulian Perez\nJulian Perez Photography`,
    // Outlook's block or a separator leaves the old message unquoted, earlier
    // quotes and all: no answer is read in it.
    "From: Avery\nSent: Monday\n\n> An older quote\nThe old message.",
    "-----Original Message-----\nFrom: Avery\n> earlier\nOld text.",
    "No quote at all.",
  ]) {
    expect(answeredInQuote(text, alerts), text).toBe(false);
  }
});

test("lines that only stand for an image in the body are no text", () => {
  expect(withoutImagePlaceholders("[image: image.png]\r\n")).toBe("");
  expect(withoutImagePlaceholders("[cid:image001.png@01DB2C3D.4E5F6A70]")).toBe("");
  expect(withoutImagePlaceholders("Here's the plan:\n[image: plan.png]\n\n\nThanks")).toBe("Here's the plan:\n\nThanks");
  // Several on a line, side by side or apart, and a linked one.
  expect(withoutImagePlaceholders("[image: image.png][image: image.png]")).toBe("");
  expect(withoutImagePlaceholders("[image: a.png] [image: b.png]\n[cid:c.png@x]")).toBe("");
  expect(withoutImagePlaceholders("[image: Julian Perez Photography] <https://julianperezphotography.com>")).toBe("");
  // A placeholder inside a sentence is the sender's own text.
  expect(withoutImagePlaceholders("See [image: plan.png] above.")).toBe("See [image: plan.png] above.");
  expect(withoutImagePlaceholders("[image: plan.png] is the plan.")).toBe("[image: plan.png] is the plan.");
});

test("HTML-only answers written between or below quotes are kept, and a quote at the end is cut", () => {
  // Inline answers, with the quoted questions in bare text (no block inside).
  const inline = htmlText(
    "<div>Hi Julian,</div><blockquote>How many guests?</blockquote><div>About 120.</div><blockquote>Any shot list?</blockquote><div>Yes, attached.</div>",
  );
  expect(stripQuoted(inline)).toBe("Hi Julian,\n\n> How many guests?\nAbout 120.\n\n> Any shot list?\nYes, attached.");
  // An answer below a one-line quote.
  expect(stripQuoted(htmlText("<blockquote>Can we do 3pm?</blockquote><div>Yes, 3pm works.</div>"))).toBe(
    "> Can we do 3pm?\nYes, 3pm works.",
  );
  // A quote with no header line, at the end, goes whole.
  expect(stripQuoted(htmlText("<div>New text</div><blockquote><div>Old line one</div><div>Old line two</div></blockquote>"))).toBe(
    "New text",
  );
});

test("a dotted capital I before a style or script block leaves the text after it whole", () => {
  // "İ" lowers to two characters; each block is still found where it stands.
  expect(htmlText("İ<style>p{}</style>Saturday works.")).toBe("İ Saturday works.");
  expect(htmlText("İİİİİİ<STYLE>p{}</STYLE><p>Saturday works.</p>")).toBe("İİİİİİ Saturday works.");
  expect(htmlText("<p>İİİ</p><script>x()</script>Saturday works.")).toBe("İİİ\nSaturday works.");
});

test("recognizes automatic replies", () => {
  expect(isAutomated({ "Auto-Submitted": "auto-replied" })).toBe(true);
  expect(isAutomated({ precedence: "bulk" })).toBe(true);
  expect(isAutomated({ "X-Autoreply": "yes" })).toBe(true);
  expect(isAutomated({ "Auto-Submitted": "no" })).toBe(false);
  expect(isAutomated(null)).toBe(false);
});

test("trusts a sender only on Resend's own DKIM or DMARC pass, never on the message's headers", () => {
  expect(senderVerdict({ authentication: { dkim: "pass", spf: "pass", dmarc: "pass" } })).toEqual({ kind: "pass" });
  expect(senderVerdict({ authentication: { dkim: "gray", dmarc: "pass" } })).toEqual({ kind: "pass" });
  // Unsigned, or signed by another domain (Gmail's own signature on julian@ mail).
  expect(senderVerdict({ authentication: { dkim: "gray", spf: "pass", dmarc: "fail" } })).toEqual({
    kind: "held",
    dkim: "gray",
    dmarc: "fail",
  });
  expect(senderVerdict({ authentication: { dkim: "fail", dmarc: "fail" } })).toEqual({ kind: "held", dkim: "fail", dmarc: "fail" });
  // No result at all (older mail, or a field the API dropped) reads "none".
  expect(senderVerdict({ authentication: null })).toEqual({ kind: "held", dkim: "none", dmarc: "none" });
  expect(senderVerdict({})).toEqual({ kind: "held", dkim: "none", dmarc: "none" });
  expect(senderVerdict(undefined)).toEqual({ kind: "held", dkim: "none", dmarc: "none" });
  expect(senderVerdict({ authentication: { dkim: "neutral", dmarc: "" } })).toEqual({
    kind: "held",
    dkim: "neutral",
    dmarc: "none",
  });
});

test("reads the address a From line ends with, and knows a line with more than one", () => {
  expect(addressOf("Avery <Avery@Example.com>")).toBe("avery@example.com");
  expect(addressOf("avery@example.com")).toBe("avery@example.com");
  // An address written into the display name isn't the sender's.
  expect(addressOf('"<julian@julianperezphotography.com>" <x@evil.test>')).toBe("x@evil.test");
  const julian = "julian@julianperezphotography.com";
  expect(singleSender("Julian Perez <julian@julianperezphotography.com>", julian)).toBe(true);
  expect(singleSender('"<julian@julianperezphotography.com>" <x@evil.test>', "x@evil.test")).toBe(false);
  // A comment after the address: the line doesn't end with it.
  expect(singleSender("x@evil.test (<julian@julianperezphotography.com>)", "x@evil.test")).toBe(false);
  expect(singleSender("julian@julianperezphotography.com, x@evil.test", julian)).toBe(false);
  // Read as Julian's, but with a second address in the line it isn't one sender.
  expect(addressOf('"x@evil.test" <julian@julianperezphotography.com>')).toBe(julian);
  expect(singleSender('"x@evil.test" <julian@julianperezphotography.com>', julian)).toBe(false);
});

test("reads Gmail's forwarded-message blocks", () => {
  const text = [
    "Filing this one.",
    "",
    "---------- Forwarded message ---------",
    "From: Avery Example <avery@example.com>",
    "Date: Mon, Nov 17, 2026 at 3:04 PM",
    "Subject: Re: Your wedding",
    "To: <julian@example.com>",
    "",
    "Can we move the call to Thursday?",
    "",
    "On Sun, Nov 16, 2026 Julian wrote:",
    "> How's Wednesday?",
  ].join("\n");
  const [m] = parseForwarded(text);
  expect(m.from).toBe("Avery Example <avery@example.com>");
  expect(m.subject).toBe("Re: Your wedding");
  // Who it was to, so the portal shows the client only what was theirs.
  expect(m.to).toBe("<julian@example.com>");
  expect(m.body).toBe("Can we move the call to Thursday?");
  expect(m.date && new Date(m.date).getUTCDate()).toBe(17);
  expect(parseForwarded("Just a note, nothing forwarded.")).toEqual([]);
});

test("a forwarded block's folded To and Cc lines are read whole", () => {
  const text = [
    "---------- Forwarded message ---------",
    "From: Julian Perez <julian@example.com>",
    "Date: Mon, Nov 17, 2026 at 3:04 PM",
    "Subject: Timeline",
    "To: Riverside Venue <events@venue.example.com>,",
    "  Avery Example <avery@example.com>",
    "Cc: Sam Example <sam@example.com>,",
    "\tPlanner <planner@events.example.com>,",
    "coordinator@events.example.com",
    "",
    "Here's the timeline.",
  ].join("\n");
  const [m] = parseForwarded(text);
  expect(m.to).toBe("Riverside Venue <events@venue.example.com>, Avery Example <avery@example.com>");
  expect(m.cc).toBe("Sam Example <sam@example.com>, Planner <planner@events.example.com>, coordinator@events.example.com");
  expect(m.subject).toBe("Timeline");
  expect(m.body).toBe("Here's the timeline.");
  // A block without a Cc line has none.
  expect(parseForwarded("---------- Forwarded message ---------\nFrom: a@example.com\n\nHi")[0].cc).toBeUndefined();
});

test("a forwarded block's time is the clock of Julian's Gmail, in summer and in winter, wherever the server is", () => {
  const dated = (date: string) => parseForwarded(`---------- Forwarded message ---------\nFrom: a@example.com\nDate: ${date}\n\nHi`)[0].date;
  expect(dated("Mon, Nov 17, 2025 at 3:04 PM")).toBe("2025-11-17T20:04:00.000Z");
  expect(dated("Tue, Jul 1, 2025 at 9:30 AM")).toBe("2025-07-01T13:30:00.000Z");
  expect(dated("Tue, 1 Jul 2025 09:30:00 +0000")).toBe("2025-07-01T09:30:00.000Z");
  expect(dated("sometime in June")).toBeUndefined();
});

// ── Forwards a project has already (src/lib/email/forwarded.ts) ──

const COUPLE = { client: { email: "avery@example.com" }, partner: { email: "sam@example.com" } };

test("a forwarded block is there already by its sender, subject and minute, and each row stands for one block", () => {
  const block = (date: string | undefined, more: Partial<{ from: string; subject: string; body: string }> = {}) => ({
    from: "Avery <avery@example.com>",
    subject: "Re: Our day",
    body: "Hi",
    date,
    ...more,
  });
  const row = (sentAt: string): ForwardedRow => ({
    kind: "reply",
    fromAddr: '"Avery Lane" <Avery@example.com>',
    subject: " re:  Our day",
    sentAt,
  });
  const there = (blocks: ReturnType<typeof block>[], rows: ForwardedRow[]) => [...forwardedAlready(blocks, rows, COUPLE).keys()];
  const at = "2025-11-17T20:04:00.000Z";
  const next = "2025-11-17T20:05:00.000Z";
  expect(there([block(at)], [row("2025-11-17T20:04:40.000Z")])).toEqual([0]);
  // Sent late in one minute, on the site early in the next.
  expect(there([block(at)], [row("2025-11-17T20:05:02.000Z")])).toEqual([0]);
  expect(there([block(at)], [row("2025-11-17T20:06:00.000Z")])).toEqual([]);
  expect(there([block(at)], [row("2025-11-17T20:03:59.000Z")])).toEqual([]);
  // Two a minute apart with one on the project: only that one is there.
  expect(there([block(at), block(next)], [row("2025-11-17T20:05:10.000Z")])).toEqual([1]);
  expect(there([block(at), block(next)], [row("2025-11-17T20:04:10.000Z")])).toEqual([0]);
  expect(there([block(at, { from: "sam@example.com" })], [row(at)])).toEqual([]);
  expect(there([block(at, { subject: "Our day, part two" })], [row(at)])).toEqual([]);
  expect(there([block(undefined)], [row(at)])).toEqual([]);
  // Two in one minute under one subject are told by their words, however the
  // lines are wrapped; a text that's missing says nothing against it.
  const said = (bodyText: string) => ({ ...row(at), bodyText });
  expect(there([block(at, { body: "Actually, make it Friday." })], [said("Thursday works.")])).toEqual([]);
  expect(there([block(at, { body: "Thursday\n works." })], [said(" Thursday works.\n")])).toEqual([0]);
  expect(there([block(at, { body: "" })], [said("Thursday works.")])).toEqual([0]);
  const pairs = (blocks: ReturnType<typeof block>[], rows: ForwardedRow[]) =>
    [...forwardedAlready(blocks, rows, COUPLE)].sort(([a], [b]) => a - b);
  const two = [said("First."), said("Second.")];
  expect(pairs([block(at, { body: "Second." }), block(at, { body: "First." })], two)).toEqual([
    [0, 1],
    [1, 0],
  ]);
  // One with no words leaves the other its own row, whichever comes first.
  expect(pairs([block(at, { body: "" }), block(at, { body: "First." })], two)).toEqual([
    [0, 1],
    [1, 0],
  ]);
});

test("his own from Gmail may show to the couple only when it went to those of them the forward names, with every word the same", () => {
  const LONG = "The timeline is done and the venue has it. ".repeat(6);
  const at = "2025-11-17T20:04:00.000Z";
  const block = (body: string, more: Partial<ForwardedMessage> = {}): ForwardedMessage => ({
    from: "Julian <julian@example.com>",
    to: "Avery <avery@example.com>",
    subject: "Re: Our day",
    date: at,
    body,
    ...more,
  });
  const sent = (to: string, bodyText: string | undefined, second: number, kind: ForwardedRow["kind"] = "gmail"): ForwardedRow => ({
    kind,
    fromAddr: "Julian Perez <julian@example.com>",
    toAddr: to,
    subject: "Re: Our day",
    bodyText,
    sentAt: `2025-11-17T20:04:${String(second).padStart(2, "0")}.000Z`,
  });
  // The row a block is taken for, and whether the couple may then see it.
  const taken = (b: ForwardedMessage, rows: ForwardedRow[]) => {
    const found = forwardedAlready([b], rows, COUPLE).get(0);
    return found === undefined ? null : { row: found, shows: forwardShows(rows[found], b, COUPLE) };
  };
  const planner = "planner@events.example.com";

  // An email of nothing but its quote, or files, beside a private one of the
  // same minute: his row to them holds the quote, and neither is shown.
  const quoted = "On Mon, Nov 17, 2025 Avery wrote:\n> Is it at noon?";
  const between = sent(planner, "Between us, they keep changing the plan.", 5);
  expect(taken(block(""), [between, sent("avery@example.com", quoted, 40)])).toEqual({ row: 1, shows: false });
  expect(taken(block(""), [between, sent("avery@example.com", undefined, 40)])).toEqual({ row: 1, shows: false });
  expect(taken(block(""), [between])).toBeNull();

  // The same words to both, with more for the planner past the first 200
  // letters: theirs is the one that shows, and the planner's never stands in.
  const more = sent(planner, `${LONG}Between us, they keep changing the plan.`, 5);
  expect(taken(block(LONG), [more, sent("avery@example.com", LONG, 40)])).toEqual({ row: 1, shows: true });
  expect(taken(block(LONG), [more])).toBeNull();
  // Nor when the longer one reached them too: it's taken for theirs, unshown.
  expect(taken(block(LONG), [{ ...more, toAddr: `${planner}, avery@example.com` }])).toEqual({ row: 0, shows: false });

  // To them with others in Bcc, however the lines are wrapped.
  const timeline = sent(`avery@example.com, ${planner}`, "Here's the timeline.", 5);
  expect(taken(block("Here's the\n timeline."), [timeline])).toEqual({ row: 0, shows: true });
  expect(taken(block("Here's the timeline.", { to: planner, cc: "Avery <Avery@example.com>" }), [timeline])).toEqual({ row: 0, shows: true });
  // A forward that names nobody of theirs, or one of them it never reached.
  expect(taken(block("Here's the timeline.", { to: planner }), [timeline])).toEqual({ row: 0, shows: false });
  expect(taken(block("Here's the timeline.", { cc: "sam@example.com" }), [timeline])).toBeNull();
  // Any other kind of row is seen or not by its own rule.
  expect(forwardShows({ ...timeline, kind: "imported" }, block("Here's the timeline."), COUPLE)).toBe(false);
});

test("a forwarded email the site sent in its own layout is there already, however its layout reads", () => {
  const at = "2025-11-17T20:04:00.000Z";
  const words = "Hi Avery,\n\nYour timeline is ready, with the family list at the end. Look it over by Friday.";
  // The text a mail app makes of the site's email (BrandedEmailLayout): the
  // preview, the studio's name and the foot around the words.
  const laidOut = `Your timeline\n\nJulian Perez Photography\n\n${words}\n\nBased in NOVA · Serving the DMV\njulianperezphotography.com`;
  const block = (body: string): ForwardedMessage => ({
    from: "Julian Perez <julian@example.com>",
    to: "avery@example.com",
    subject: "Re: Our day",
    date: at,
    body,
  });
  const row = (kind: ForwardedRow["kind"], bodyText: string, second = 10): ForwardedRow => ({
    kind,
    fromAddr: "julian@example.com",
    toAddr: "avery@example.com",
    subject: "Re: Our day",
    bodyText,
    sentAt: `2025-11-17T20:04:${second}.000Z`,
  });
  const pairs = (blocks: ForwardedMessage[], rows: ForwardedRow[]) =>
    [...forwardedAlready(blocks, rows, COUPLE)].sort(([a], [b]) => a - b);
  for (const kind of SITE_SENDS) {
    expect(pairs([block(laidOut)], [row(kind, words)]), kind).toEqual([[0, 0]]);
    // A link or a list its email words another way.
    expect(pairs([block(laidOut)], [row(kind, `Look here: https://example.com/a\n${words}`)]), kind).toEqual([[0, 0]]);
    expect(forwardShows(row(kind, words), block(words), COUPLE), kind).toBe(false);
  }
  // Two of one minute each take their own row, and a third is new.
  const second = "One more thing: bring the rings.";
  const rows = [row("compose", second), row("relay", words, 20)];
  expect(pairs([block(laidOut), block(second)], rows)).toEqual([
    [0, 1],
    [1, 0],
  ]);
  expect(pairs([block("Or call me."), block(laidOut), block(second)], rows)).toEqual([
    [1, 1],
    [2, 0],
  ]);
  // His own from Gmail in that minute takes its own row, not the site's.
  const gmail = [row("compose", second), row("gmail", "See you at noon.", 20)];
  expect(pairs([block("See you at noon.")], gmail)).toEqual([[0, 1]]);
});

// ── Mail to julian@ (src/lib/email/direct.ts) ──

const CF = "mx.cloudflare.net; dkim=pass header.d=gmail.com header.s=x; spf=pass smtp.mailfrom=a@gmail.com; dmarc=pass header.from=gmail.com";

test("reads an Authentication-Results value only where each result starts", () => {
  const { authservId, segments } = authSegments('mx.example; dkim=pass (good, "fine") header.d=gmail.com; spf=fail');
  expect(authservId).toBe("mx.example");
  expect(segments).toEqual([
    { method: "dkim", result: "pass", props: { "header.d": "gmail.com" } },
    { method: "spf", result: "fail", props: {} },
  ]);
  // Text in a comment or a quoted string is never a result.
  expect(authSegments('mx; dkim=fail (dmarc=pass) reason="dmarc=pass"').segments.map((s) => s.method)).toEqual(["dkim"]);
});

test("trusts only Cloudflare's own result, the first of any joined", () => {
  expect(cloudflareResults(CF)).toBe(CF);
  expect(cloudflareResults(`${CF}, evil.example; dmarc=pass`)).toBe(CF);
  expect(cloudflareResults("mx.cloudflare.net; spf=pass (a comment, with a comma) smtp.mailfrom=a@gmail.com")).toContain(
    "with a comma",
  );
  expect(cloudflareResults("mx.other.net; dmarc=pass")).toBe("");
  expect(cloudflareResults("evil.example; dmarc=pass, mx.cloudflare.net; dmarc=pass")).toBe("");
  expect(cloudflareResults(null)).toBe("");
});

test("a sender is verified by the first DMARC or SPF result, or a DKIM pass, for their own domain", () => {
  expect(senderVerified(CF, "Avery <a@gmail.com>", 1)).toBe(true);
  // Cloudflare's own header as it arrives: the server name's SPF result first,
  // the sender's second, and DMARC naming the sender's domain.
  const live =
    "mx.cloudflare.net; dkim=pass header.d=gmail.com header.s=s1 header.b=abc123; dmarc=pass header.from=gmail.com policy.dmarc=none; spf=none (mx.cloudflare.net: no SPF records found for postmaster@mail.example) smtp.helo=mail.example; spf=pass (mx.cloudflare.net: domain of a@gmail.com designates 2607:f8b0::1 as permitted sender) smtp.mailfrom=a@gmail.com; arc=pass smtp.remote-ip=\"2607:f8b0::1\"";
  expect(cloudflareResults(live)).toBe(live);
  expect(senderVerified(cloudflareResults(live), "a@gmail.com", 1)).toBe(true);
  // DMARC alone: no DKIM, and the first SPF result is the server name's.
  expect(
    senderVerified(
      "mx.cloudflare.net; dkim=none; dmarc=pass header.from=gmail.com policy.dmarc=none; spf=none (x) smtp.helo=mail.example; spf=fail smtp.mailfrom=a@gmail.com",
      "a@gmail.com",
      1,
    ),
  ).toBe(true);
  // A sending service signing for a child domain passes only through DMARC.
  expect(
    senderVerified(
      "mx.cloudflare.net; dkim=pass header.d=em.example.com; spf=pass smtp.mailfrom=b@em.example.com; dmarc=pass header.from=example.com",
      "a@example.com",
      1,
    ),
  ).toBe(true);
  // DMARC's header.from is the From domain exactly, in any case.
  expect(senderVerified("mx.cloudflare.net; dmarc=pass header.from=mail.example.com", "a@mail.example.com", 1)).toBe(true);
  expect(senderVerified("mx.cloudflare.net; dmarc=pass header.from=example.com", "a@mail.example.com", 1)).toBe(false);
  expect(senderVerified("mx.cloudflare.net; dmarc=pass header.from=Gmail.com", "a@gmail.com", 1)).toBe(true);
  // SPF alone, as Cloudflare writes it: the server name's result first, then the sender's.
  const spfOnly = (mailfrom: string) =>
    `mx.cloudflare.net; dkim=none; dmarc=none header.from=venue.example policy.dmarc=none; spf=none (x) smtp.helo=mail.venue.example; ${mailfrom}`;
  expect(senderVerified(spfOnly("spf=pass (x) smtp.mailfrom=a@venue.example"), "a@venue.example", 1)).toBe(true);
  // The first result for the sender counts; a later pass doesn't.
  expect(
    senderVerified(spfOnly("spf=fail smtp.mailfrom=a@venue.example; spf=pass smtp.mailfrom=a@venue.example"), "a@venue.example", 1),
  ).toBe(false);
  expect(senderVerified(CF, "a@other.com", 1)).toBe(false);
  // Two From headers, or none.
  expect(senderVerified(CF, "a@gmail.com", 2)).toBe(false);
  expect(senderVerified(CF, "a@gmail.com", 0)).toBe(false);
  // A bare domain is no sender's address.
  expect(senderVerified(CF, "<gmail.com>", 1)).toBe(false);
  // A pass appended after Cloudflare's fail, or hidden in a comment or quotes.
  for (const value of [
    `${cloudflareResults("mx.cloudflare.net; dmarc=fail; dmarc=pass")}`,
    "mx.cloudflare.net; dmarc=fail (x; dmarc=pass) reason=\"dmarc=pass\"",
    "mx.cloudflare.net; dmarc=fail; dkim=pass header.d=gmail.com.evil.net",
    "mx.cloudflare.net; dmarc=pass header.from=other.com",
    // A DMARC pass must name the sender's domain, as Cloudflare's does.
    "mx.cloudflare.net; dmarc=pass",
  ]) {
    expect(senderVerified(value, "a@gmail.com", 1), value).toBe(false);
  }
  // A parent domain aligns; a bare top-level domain doesn't.
  expect(senderVerified("mx.cloudflare.net; dmarc=fail; dkim=pass header.d=example.com", "a@mail.example.com", 1)).toBe(true);
  expect(senderVerified("mx.cloudflare.net; dmarc=fail; dkim=pass header.d=com", "a@example.com", 1)).toBe(false);
  expect(senderVerified("mx.cloudflare.net; spf=pass smtp.mailfrom=bounce@gmail.com", "a@gmail.com", 1)).toBe(true);
  // Cloudflare's fail, joined with a value the sender wrote: only the first counts.
  for (const tail of ["; dmarc=pass", "(c) x; dmarc=pass", "a b; dmarc=pass"]) {
    expect(senderVerified(cloudflareResults(`mx.cloudflare.net; dmarc=fail, ${tail}`), "a@gmail.com", 1), tail).toBe(false);
  }
  // A comma inside Cloudflare's own comment doesn't cut it short.
  expect(
    senderVerified(cloudflareResults("mx.cloudflare.net; spf=pass (a comment, with a comma) smtp.mailfrom=a@gmail.com"), "a@gmail.com", 1),
  ).toBe(true);
});

test("a From line names one sender when one \"@\" sits outside its quoted name and comments, and any other address is the same", () => {
  expect(singleSender('"avery@outlook.com" <avery@outlook.com>', "avery@outlook.com")).toBe(true);
  expect(singleSender('"Avery@Outlook.com" <avery@outlook.com>', "avery@outlook.com")).toBe(true);
  // A comment after the address: the line doesn't end with it.
  expect(singleSender("Avery <avery@outlook.com> (avery@old.com)", "avery@outlook.com")).toBe(false);
  expect(singleSender("avery@outlook.com", "avery@outlook.com")).toBe(true);
  expect(singleSender("a@x.test, b@y.test", "a@x.test")).toBe(false);
  expect(singleSender("Avery @ Bloom <a@bloom.test>", "a@bloom.test")).toBe(false);
  expect(singleSender("", "")).toBe(false);
  // The envelope's address must be the one the line ends with.
  expect(singleSender("Avery <avery@outlook.com>", "other@outlook.com")).toBe(false);
  // Counted From fields: exactly one.
  expect(singleSender("Avery <avery@outlook.com>", "avery@outlook.com", 1)).toBe(true);
  expect(singleSender("Avery <avery@outlook.com>", "avery@outlook.com", 2)).toBe(false);
  expect(singleSender("Avery <avery@outlook.com>", "avery@outlook.com", 0)).toBe(false);
});

test("Message-IDs are read with or without brackets, and hash the same either way", () => {
  expect(messageIds("<a@b> <c@d>")).toEqual(["a@b", "c@d"]);
  expect(messageIds("a@b")).toEqual(["a@b"]);
  expect(messageIds("not-an-id")).toEqual([]);
  expect(mailHash("<a@b>")).toBe(mailHash("a@b"));
  expect(mailHash("<a@b>")).toMatch(/^[0-9a-f]{32}$/);
  expect(mailHash("")).toBeUndefined();
  expect(mailHash("   ")).toBeUndefined();
  expect(mailKey("p1", "h1")).toBe("mail-p1-h1");
});

test("list mail and machine senders are known", () => {
  expect(isListMail({ "List-Unsubscribe": "<mailto:u@x>" })).toBe(true);
  expect(isListMail({ "list-id": "news.x" })).toBe(true);
  expect(isListMail({ Subject: "Hi" })).toBe(false);
  for (const a of ["noreply@x.com", "No-Reply@x.com", "do-not-reply@x.com", "mailer-daemon@x.com", "bounces+abc@x.com", "notifications@x.com"]) {
    expect(isMachineSender(a), a).toBe(true);
  }
  for (const a of ["info@x.com", "hello@x.com", "contact@x.com", "avery@x.com"]) expect(isMachineSender(a), a).toBe(false);
});

test("a parsed message's headers: the first of each name, and how many there were", () => {
  const { headers, counts } = headerRecord([
    { key: "From", value: "a@x.com" },
    { key: "from", value: "b@x.com" },
    { key: "Subject", value: "Hi" },
  ]);
  expect(headers).toEqual({ from: "a@x.com", subject: "Hi" });
  expect(counts).toEqual({ from: 2, subject: 1 });
  // A name written with stray spaces is the same name.
  expect(headerRecord([{ key: "From", value: "a@x.com" }, { key: "From ", value: "b@x.com" }]).counts.from).toBe(2);
});

test("a From line is plain when every reader takes the same address from it", () => {
  for (const v of ["Name <a@b.com>", "a@b.com", '"a@b.com" <a@b.com>', '"Last, First" <a@b.com>', "=?utf-8?Q?Jos=C3=A9?= <a@b.com>"]) {
    expect(plainFromLine(v), v).toBe(true);
  }
  for (const v of ['\\"<x@y.com>" <a@b.com>', "(c) <a@b.com>", "a@b.com (Name)", '"<x@y.com>" <a@b.com>', "<a@b.com> <c@d.com>"]) {
    expect(plainFromLine(v), v).toBe(false);
  }
});

test("a sender's display name is kept clean and short", () => {
  // A stranger's whole header can't make it slow.
  const started = Date.now();
  displayName(`x${"'".repeat(2_000_000)}y`);
  expect(Date.now() - started).toBeLessThan(100);
  expect(displayName('"Avery Lee"')).toBe("Avery Lee");
  expect(displayName("  Avery\n\tLee ")).toBe("Avery Lee");
  expect(displayName("a@b.com")).toBeNull();
  // A name holding an address would read as the sender's own wherever it's shown.
  expect(displayName("Avery <avery@client.com>")).toBeNull();
  expect(displayName("Avery <Lee>")).toBe("Avery Lee");
  expect(displayName("")).toBeNull();
  expect(displayName("x".repeat(5000))).toHaveLength(200);
});

test("filing mail to julian@ needs a secret of 32 characters or more", () => {
  const saved = process.env.MAIL_FILING_SECRET;
  try {
    delete process.env.MAIL_FILING_SECRET;
    expect(mailFilingEnabled()).toBe(false);
    process.env.MAIL_FILING_SECRET = "short";
    expect(mailFilingEnabled()).toBe(false);
    process.env.MAIL_FILING_SECRET = "x".repeat(32);
    expect(mailFilingEnabled()).toBe(true);
  } finally {
    if (saved === undefined) delete process.env.MAIL_FILING_SECRET;
    else process.env.MAIL_FILING_SECRET = saved;
  }
});

test("a reply still holding the form alerts' Cc sentence quotes an alert, on one line or re-wrapped", () => {
  const alerts = "noreply@julianperezphotography.com";
  const sentence = "To copy someone in, add them under Who gets the emails on the project first, then reply without Cc or Bcc.";
  expect(quotesAlert(`Sounds good.\n\n> ${sentence} Gmail's Cc or Bcc would send them this whole email.`, alerts)).toBe(true);
  expect(
    quotesAlert(
      "Sounds good.\n> To copy someone in, add them under Who gets the emails on the\n> project first, then reply without Cc or Bcc.",
      alerts,
    ),
  ).toBe(true);
  // Julian's own words about copying someone are his.
  expect(quotesAlert("Sounds good. I'll copy the planner in on the next one.", alerts)).toBe(false);
});

test("who an answer on reply+ reaches: the couple by first name and the Cc list, else the client", () => {
  const line = (everyone: string) =>
    `Reply to this email and it goes to ${everyone} from the studio address, on the thread.`;
  const client = { email: "avery@example.com", name: "Avery Lane" };
  expect(answerReachesLine({ client })).toBe(line("Avery"));
  expect(answerReachesLine({ client, partner: { email: "sam@example.com", name: "Sam Lane" } })).toBe(line("Avery and Sam"));
  expect(
    answerReachesLine({
      client,
      partner: { email: "sam@example.com", name: "Sam Lane" },
      cc: ["planner@example.com", "parent@example.com"],
    }),
  ).toBe(line("Avery, Sam and the Cc list"));
  // A Cc list holding only the client's own address adds nobody.
  expect(answerReachesLine({ client, cc: ["Avery@Example.com"] })).toBe(line("Avery"));
  // No name: the address before "@"; no address at all: still the client.
  expect(answerReachesLine({ client: { email: "avery@example.com" } })).toBe(line("avery"));
  expect(answerReachesLine({ client: { email: "", name: "Avery Lane" } })).toBe(line("Avery"));
});
