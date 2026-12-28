import { writeFileSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import { ALERT_FRAGMENTS, quotesAlert } from "../../src/lib/email/inbound";
import kept from "./support/email-words.json";
import { keptWords, mailWords, type KeptWords } from "./support/mail-words";
import { runScript } from "./support/run-script";
import type { AfterReply, OwnerReply, SendInput, SentEmail } from "./support/send-every-email";

// Every email the site sends (support/send-every-email.ts sends them, with
// made-up people, through the site's own routes): what each one says, how it's
// drawn, and that Julian's answer to an alert never carries the alert to a
// client, however his mail app quotes it. Resend and the store are stand-ins
// in a process of its own, so nothing is sent and no server is needed.
//
// The site reads some of these words back: quotesAlert (src/lib/email/inbound.ts)
// finds an alert's lines in his Gmail reply by exact match. So an email's words
// are held to the ones in support/email-words.json, and a change to one is made
// on purpose: read ALERT_FRAGMENTS first, then commit the new words and run
// `npm run emails -- words HEAD`.

let sent: SentEmail[] = [];
let own: SentEmail[] = [];
// All but the daily job's two notices to Julian that are text alone.
let drawn: (SentEmail & { html: string })[] = [];
test.beforeAll(async () => {
  sent = await runScript<SentEmail[]>("send-every-email");
  // Those started from Compose's templates say what email-pipeline.ts does.
  own = sent.filter((email) => !email.template);
  drawn = sent.filter((email): email is (typeof drawn)[number] => email.html !== null);
});

const named = (name: string, to: SentEmail["to"] = "julian") => own.find((email) => email.name === name && email.to === to)!;

test("every email says what it said, in its HTML and letter for letter in its text", () => {
  const words = kept as KeptWords[];
  expect(own.map(({ name, to }) => `${name}, to ${to}`)).toEqual(words.map(({ name, to }) => `${name}, to ${to}`));
  own.forEach((email, i) => expect(keptWords(email), `${email.name}, to ${email.to}`).toEqual(words[i]));
  expect(own.filter((email) => !email.html).map(({ name }) => name)).toEqual(["The AI's models changed", "The files no project uses"]);
});

test("an email from one of Compose's templates says the same in its HTML as in its text", () => {
  const templates = sent.filter((email) => email.template);
  expect(templates.length).toBeGreaterThan(20);
  for (const { name, html, text } of templates) {
    const lines = mailWords(html!, { addresses: false });
    const body = lines.slice(lines.indexOf("Julian Perez Photography") + 1, lines.indexOf("Based in NOVA · Serving the DMV"));
    // A list's own marks are the browser's to draw.
    const words = text.replace(/^(?:-|\d+\.) /gm, "").split(/\s+/).filter(Boolean);
    expect(body.join(" ").split(" "), name).toEqual(words);
  }
});

// ── How they're drawn ──

const sizes = (html: string) => [...new Set([...html.matchAll(/font-size:([^;"]+)/g)].map((m) => m[1]))].sort();

test("every email is drawn for a light ground, at 16px and 14px, with nothing in capitals by style", () => {
  for (const { name, html } of drawn) {
    expect(html, name).toContain('<meta name="color-scheme" content="light only"/>');
    expect(html, name).toContain('<meta name="supported-color-schemes" content="light only"/>');
    expect(html, name).not.toMatch(/text-transform|letter-spacing|font-variant/);
    for (const size of sizes(html)) expect(["14px", "16px", "18px", "22px"], `${name}: ${size}`).toContain(size);
  }
});

test("an email asks for one thing, with one outlined button", () => {
  const buttons = (html: string) => [...html.matchAll(/<a\b[^>]*border-radius:9999px[^>]*>/g)].map(([tag]) => tag);
  const looks = new Set<string>();
  for (const { name, html } of drawn) {
    const found = buttons(html);
    expect(found.length, name).toBeLessThan(2);
    for (const tag of found) looks.add(/style="([^"]*)"/.exec(tag)![1]);
  }
  expect([...looks]).toHaveLength(1);
  const [look] = looks;
  expect(look).toContain("border:1px solid #8a6e4b");
  expect(look).not.toContain("background");
  // A box's words set a color of their own, so an app that changes the ground
  // under them changes them too.
  for (const name of ["Inquiry", "Questionnaire, changed answers"]) {
    const [box] = /<table[^>]*background-color:#ffffff[\s\S]*?<\/table>/.exec(named(name).html!)!;
    expect(box, name).toContain("border:1px solid #e7e4dd");
    for (const [tag] of box.matchAll(/<p\b[^>]*>/g)) expect(tag, name).toMatch(/[;"]color:#/);
  }
});

test("an email Julian wrote is his words at 16px, with nothing drawn around them", () => {
  for (const name of ["Written email, formatted", "Written email, as plain text", "His answer from Gmail, passed on"]) {
    const { html } = named(name, "client");
    const body = html!.slice(html!.indexOf("Julian Perez Photography</p>"), html!.indexOf("Based in NOVA"));
    // The rule under the studio's name and the one over the foot are the frame's.
    const written = body.slice(body.indexOf("<p"), body.lastIndexOf("<hr"));
    expect(sizes(written), name).toEqual(["16px"]);
    expect(written, name).not.toMatch(/<table|<img|background|font-family|border-radius/);
  }
});

// ── Alerts, read back ──

// The site's own lines in an email to Julian: every paragraph of its body but
// the message it carries.
const CARRIED = /Could we start|The barn opens|Here is |That isn't the right|Hair at nine|Photos at eleven/;
const paragraphs = (html: string) =>
  [...html.slice(html.indexOf("Julian Perez Photography</p>")).matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)]
    .map((m) => m[1])
    .filter((line) => !/Based in NOVA|instagram\.com/.test(line) && !CARRIED.test(line));

test("each line of an email to Julian is one piece of text, and Open the thread is a link like any other", () => {
  const toJulian = drawn.filter((email) => email.to === "julian");
  expect(toJulian.length).toBeGreaterThan(35);
  for (const { name, html } of toJulian) {
    for (const line of paragraphs(html)) {
      // Words with no tag among them, or one link that is the whole line.
      expect(line, name).toMatch(/^(?:[^<]+|<a\b[^>]*>[^<]+<\/a>)$/);
    }
  }
  const alerts = toJulian.filter(({ text }) => text.includes(ALERT_FRAGMENTS.openThread));
  const linked = alerts.filter(({ html }) => /<p\b[^>]*><a\b[^>]*text-decoration:underline[^>]*>Open the thread<\/a><\/p>/.test(html));
  // The rest are notices about his own reply, whose button it is.
  expect(alerts.filter((email) => !linked.includes(email)).every(({ subject }) => subject.startsWith("About your reply on"))).toBe(true);
  expect(linked.length).toBeGreaterThan(20);
});

const ALERTS = "noreply@studio.example.com";
const HIS = "Saturday at two works.";
const WHEN = { gmail: "On Mon, Nov 30, 2026 at 10:04 AM", apple: "On Nov 30, 2026, at 10:04 AM" };

// An alert as text, as a mail app makes it from what it shows: line by line,
// capitals set by a style and all, a link's address after its words. Gmail
// writes bold and italics as marks.
async function shownAs(page: Page, app: "gmail" | "apple", html: string): Promise<string> {
  await page.setContent(html);
  return page.evaluate((marks) => {
    const read = (node: Node): string => {
      if (node.nodeType === Node.TEXT_NODE) {
        const style = getComputedStyle(node.parentElement!);
        const text = (node.textContent ?? "").replace(style.whiteSpace.startsWith("pre") ? /[^\S\n]+/g : /\s+/g, " ");
        return style.textTransform === "uppercase" ? text.toUpperCase() : text;
      }
      if (!(node instanceof HTMLElement)) return "";
      const style = getComputedStyle(node);
      if (style.display === "none") return "";
      if (node.tagName === "BR") return "\n";
      let words = [...node.childNodes].map(read).join("");
      const outer = getComputedStyle(node.parentElement!);
      const bold = Number(style.fontWeight) >= 600 && Number(outer.fontWeight) < 600;
      const italic = style.fontStyle === "italic" && outer.fontStyle !== "italic";
      if (marks && words.trim()) words = bold ? `*${words}*` : italic ? `_${words}_` : words;
      if (node instanceof HTMLAnchorElement && words.trim()) words += ` <${node.href}>`;
      return style.display.startsWith("inline") ? words : `\n${words}\n`;
    };
    return read(document.body).replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }, app === "gmail");
}

// Lines no longer than Gmail lets them be.
const wrapped = (text: string) => text.split("\n").flatMap((line) => line.match(/\S.{0,73}(?=\s|$)|\S+/g) ?? [""]);

const bodyOf = (html: string) => /<body[^>]*>([\s\S]*)<\/body>/.exec(html)![1];

// Julian's answer above an alert, as each app sends it: with the line that says
// whose words are below, or without it, as when he took it out or his app
// writes it in a way nobody planned for.
function answers(app: "gmail" | "apple", alert: SentEmail, text: string): Record<"quoted" | "unmarked", OwnerReply> {
  const from = "Avery via the site";
  const said = { gmail: `<div dir="ltr">${HIS}</div><br>`, apple: `<div>${HIS}</div><div><br></div>` }[app];
  const body = bodyOf(alert.html!);
  const quote = app === "gmail" ? wrapped(text).map((line) => (line ? `> ${line}` : ">")) : text.split("\n").map((line) => `> ${line}`);
  const attribution =
    app === "gmail"
      ? `<div class="gmail_attr" dir="ltr">${WHEN.gmail} ${from} &lt;<a href="mailto:${ALERTS}">${ALERTS}</a>&gt; wrote:<br></div>`
      : `<div>${WHEN.apple}, ${from} &lt;${ALERTS}&gt; wrote:</div><br class="Apple-interchange-newline">`;
  const block =
    app === "gmail"
      ? `<blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px #ccc solid;padding-left:1ex"><u></u>${body}</blockquote>`
      : `<blockquote type="cite"><div><meta http-equiv="content-type" content="text/html; charset=utf-8">${body}</div></blockquote>`;
  return {
    quoted: {
      text: `${HIS}\n\n${WHEN[app]}${app === "apple" ? "," : ""} ${from} <${ALERTS}> wrote:\n\n${quote.join("\n")}\n`,
      html: `<html><body>${said}<div class="${app === "gmail" ? "gmail_quote" : ""}">${attribution}${block}</div></body></html>`,
    },
    unmarked: { text: `${HIS}\n\n${text}\n`, html: `<html><body>${said}${body}</body></html>` },
  };
}

// Which of an alert's fixed wordings a text holds, read as quotesAlert reads.
const flat = (text: string) => text.replace(/^[\s>]+/gm, "").replace(/\s+/g, " ");
const fragmentsIn = (text: string) =>
  Object.entries(ALERT_FRAGMENTS).flatMap(([name, words]) => (flat(text).includes(words.replace(/\s+/g, " ")) ? [name] : []));

test("an alert quoted back by Gmail or Apple Mail is still an alert, by its words alone", async ({ page }) => {
  const toJulian = drawn.filter((email) => email.to === "julian" && email.html.includes("/admin/projects/"));
  const holding = new Set<string>();
  for (const alert of toJulian) {
    for (const app of ["gmail", "apple"] as const) {
      const text = await shownAs(page, app, alert.html!);
      for (const [how, { text: reply }] of Object.entries(answers(app, alert, text))) {
        const label = `${alert.name}, ${app}, ${how}`;
        expect(quotesAlert(reply!, ALERTS), label).toBe(true);
        // Without the links and the sender's address, which an app may leave
        // out, every fixed wording it was sent with is there still. "Open the
        // thread" has its colon in the text part alone.
        const wordsAlone = reply!.replace(/<[^<>]*>/g, "");
        const said = `${mailWords(alert.html!, { addresses: false }).join("\n")}\n${alert.text}`;
        const fragments = fragmentsIn(said).filter((name) => name !== "openThread");
        expect(fragmentsIn(wordsAlone), label).toEqual(expect.arrayContaining(fragments));
        if (fragments.length) expect(quotesAlert(wordsAlone, "nobody"), label).toBe(true);
        fragments.forEach((name) => holding.add(name));
      }
    }
  }
  // Every wording is in one of them but the last three here, which only a
  // message's own line on the thread says, and the link's, left out above.
  const missing = Object.keys(ALERT_FRAGMENTS).filter((name) => !holding.has(name));
  expect(missing).toEqual(["openThread", "releaseOnThread", "releaseSends", "imageSkipped"]);
});

test("his answer under any alert reaches the couple without it, or isn't passed on", async ({ page }, info) => {
  test.slow();
  const alerts = drawn.filter((email) => email.to === "julian" && email.html.includes("/admin/projects/"));
  // The two that name no project: a sign-in link, and an inquiry the store
  // couldn't take, whose answer goes straight to whoever sent it.
  expect(drawn.filter((email) => email.to === "julian" && !alerts.includes(email)).map((email) => email.name)).toEqual([
    "Sign-in link: the hub",
    "Inquiry while the store is down",
  ]);
  const cases: { label: string; marked: boolean; reply: OwnerReply }[] = [];
  for (const alert of alerts) {
    for (const app of ["gmail", "apple"] as const) {
      const { quoted, unmarked } = answers(app, alert, await shownAs(page, app, alert.html!));
      for (const [marked, reply] of [[true, quoted], [false, unmarked]] as const) {
        const label = `${alert.name}, ${app}, ${marked ? "quoted" : "unmarked"}`;
        cases.push({ label, marked, reply }, { label: `${label}, as HTML alone`, marked, reply: { ...reply, text: null } });
      }
    }
  }
  const file = info.outputPath("replies.json");
  writeFileSync(file, JSON.stringify(cases.map(({ reply }) => reply)));
  const after = await runScript<AfterReply[]>("send-every-email", { replies: file } satisfies SendInput);
  expect(after).toHaveLength(cases.length);
  cases.forEach(({ label, marked }, i) => {
    const { toPeople, notices } = after[i];
    if (marked) {
      // Above a quote the site can tell, his own words go, and only those.
      expect(toPeople.map(({ text }) => text), label).toEqual([HIS]);
      const lines = mailWords(toPeople[0].html);
      expect(lines.slice(lines.indexOf("Julian Perez Photography") + 1, -3), label).toEqual([HIS]);
    } else {
      expect(toPeople, label).toEqual([]);
      expect(notices.map(({ text }) => text).join(), label).toContain(ALERT_FRAGMENTS.alertTextKept);
    }
  });
});
