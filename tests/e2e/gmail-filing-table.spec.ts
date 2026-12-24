import { test, expect } from "@playwright/test";
import {
  closedForFiling,
  GMAIL_AUTOMATIC_DETAIL,
  gmailCopy,
  gmailIdOf,
  gmailKey,
  groupCopies,
  hasSendTag,
  pickBySubject,
  rankForFiling,
  replyIds,
  sentBodyText,
  sentHeaders,
  type GmailContext,
} from "../../src/lib/email/gmail-match";
import { cleanMailHtml, MAIL_HTML_MAX } from "../../src/lib/email/mail-html";
import { parseRich, serializeRich } from "../../src/lib/rich-text";
import {
  canMove,
  canStartProject,
  FILED_OUT_KINDS,
  isConversation,
  moveNoun,
  movesTo,
  OWNER_ONLY_KINDS,
  recipientLabels,
  recipientTitle,
  visibleToClient,
  wentOut,
  wentOutWritten,
} from "../../src/lib/message-visibility";
import { findThreadAddress, isAutomated, mailHash, mailKey, mailKeyHash, SITE_SEND_TAG } from "../../src/lib/email/inbound";
import type { MessageKind } from "../../src/lib/messages";

// The pure rules behind filing Julian's mail from Gmail
// (src/lib/email/gmail-match.ts, src/lib/email/mail-html.ts and the gmail
// rows' visibility in src/lib/message-visibility.ts): which sent email is a
// copy of his Gmail mail and who it went to, how the daily list's rows group
// into emails, which of a recipient's projects a copy files on, what the
// couple sees of a gmail row and whether it counts as him writing, which
// rows can move, and the HTML a row keeps. No browser, no server.

const JULIAN = "julian@studio.example.com";
const ALERTS = "noreply@studio.example.com";
const INBOUND = "in.example.test";
const CLIENT = "avery@example.com";
const PARTNER = "jordan@example.com";
const PLANNER = "planner@plans.example.test";
const VENUE = "events@venue.example.test";
const GMAIL_ID = "CAGmail123+abc=def@mail.gmail.com";

const CTX: GmailContext = {
  owners: [JULIAN, "owner@example.com"],
  studio: { addresses: [JULIAN, "owner@example.com", ALERTS], domains: ["studio.example.com", INBOUND] },
  inboundDomain: INBOUND,
};

// A copy as the webhook's email.sent gives it: headers as a list, tags as a
// record (absent on an untagged send).
const eventCopy = (to: string, over: Record<string, unknown> = {}) => ({
  from: `Julian Perez <${JULIAN}>`,
  to: [to],
  headers: [
    { name: "Received", value: "from mail.gmail.com" },
    { name: "X-Gmail-Original-Message-ID", value: `<${GMAIL_ID}>` },
  ],
  ...over,
});

test.describe("which sent email is a copy of Julian's Gmail mail", () => {
  test("each reason one isn't", () => {
    expect(gmailCopy(eventCopy(CLIENT, { from: `Studio <${ALERTS}>` }), CTX)).toBe("not-owner");
    expect(gmailCopy(eventCopy(CLIENT, { from: "Someone <someone@else.example.test>" }), CTX)).toBe("not-owner");
    expect(gmailCopy(eventCopy(CLIENT, { from: undefined }), CTX)).toBe("not-owner");
    expect(gmailCopy(eventCopy(CLIENT, { tags: { sent_by: "site" } }), CTX)).toBe("site-tag");
    expect(gmailCopy(eventCopy(CLIENT, { tags: [{ name: "sent_by", value: "check" }] }), CTX)).toBe("site-tag");
    expect(gmailCopy(eventCopy(CLIENT, { headers: [{ name: "Received", value: "x" }] }), CTX)).toBe("no-gmail-id");
    expect(gmailCopy(eventCopy(CLIENT, { headers: undefined }), CTX)).toBe("no-gmail-id");
  });

  test("a display name or a bare address in To, and the get's headers as an object", () => {
    const named = gmailCopy(eventCopy(`Avery Example <${CLIENT.toUpperCase()}>`), CTX);
    expect(named).toEqual({ gmailId: GMAIL_ID, address: CLIENT, thread: null });
    const bare = gmailCopy({ ...eventCopy(CLIENT), headers: { "x-gmail-original-message-id": GMAIL_ID } }, CTX);
    expect(bare).toEqual({ gmailId: GMAIL_ID, address: CLIENT, thread: null });
    // A To given as one string reads the same.
    expect(gmailCopy({ ...eventCopy(CLIENT), to: CLIENT }, CTX)).toEqual({ gmailId: GMAIL_ID, address: CLIENT, thread: null });
    // Another tag doesn't make it the site's.
    expect(gmailCopy(eventCopy(CLIENT, { tags: { campaign: "x" } }), CTX)).toEqual({ gmailId: GMAIL_ID, address: CLIENT, thread: null });
  });

  test("Julian's own address, the studio's and a thread address give no recipient", () => {
    expect(gmailCopy(eventCopy(JULIAN), CTX)).toEqual({ gmailId: GMAIL_ID, address: null, thread: null });
    expect(gmailCopy(eventCopy("Owner <OWNER@example.com>"), CTX)).toEqual({ gmailId: GMAIL_ID, address: null, thread: null });
    expect(gmailCopy(eventCopy("hello@studio.example.com"), CTX)).toEqual({ gmailId: GMAIL_ID, address: null, thread: null });
    expect(gmailCopy(eventCopy(`reply+abc123@${INBOUND}`), CTX)).toEqual({
      gmailId: GMAIL_ID,
      address: null,
      thread: { mode: "reply", token: "abc123" },
    });
    expect(gmailCopy(eventCopy(`log+xyz789@${INBOUND}`), CTX)).toEqual({
      gmailId: GMAIL_ID,
      address: null,
      thread: { mode: "log", token: "xyz789" },
    });
    // A thread address on another domain is nobody's thread.
    expect(findThreadAddress([`reply+abc123@elsewhere.example.test`], INBOUND)).toBeNull();
  });

  test("the sent_by tag, as the webhook's record and the get's array", () => {
    expect(SITE_SEND_TAG).toEqual({ name: "sent_by", value: "site" });
    expect(hasSendTag({ sent_by: "site" })).toBe(true);
    expect(hasSendTag({ sent_by: "check" })).toBe(true);
    expect(hasSendTag([{ name: "sent_by", value: "site" }])).toBe(true);
    expect(hasSendTag([{ name: "other", value: "site" }])).toBe(false);
    expect(hasSendTag({ other: "site" })).toBe(false);
    expect(hasSendTag(undefined)).toBe(false);
    expect(hasSendTag(null)).toBe(false);
    expect(hasSendTag([])).toBe(false);
    expect(hasSendTag("sent_by")).toBe(false);
  });

  test("headers read alike from a list or an object, names in lower case, the first winning", () => {
    const list = sentHeaders([
      { name: "In-Reply-To", value: "<a@site.test>" },
      { name: "in-reply-to", value: "<b@site.test>" },
      { name: 3, value: "x" },
      { name: "X-Bad", value: 4 },
      null,
      "junk",
    ]);
    expect(list).toEqual({ "in-reply-to": "<a@site.test>" });
    expect(sentHeaders({ "Auto-Submitted": "auto-replied", Bad: ["x"] })).toEqual({ "auto-submitted": "auto-replied" });
    expect(sentHeaders(undefined)).toEqual({});
    expect(sentHeaders("x")).toEqual({});
    // The automatic check reads the record as it is.
    expect(isAutomated(sentHeaders([{ name: "Auto-Submitted", value: "auto-replied" }]))).toBe(true);
    expect(isAutomated(sentHeaders([{ name: "Auto-Submitted", value: "no" }]))).toBe(false);
    expect(GMAIL_AUTOMATIC_DETAIL).not.toMatch(/—/);
  });

  test("a reply's ids: In-Reply-To, then References newest first, each once", () => {
    const headers = sentHeaders({
      "In-Reply-To": "<c@site.test>",
      References: "<a@site.test> <b@site.test> <c@site.test>",
    });
    expect(replyIds(headers)).toEqual(["c@site.test", "b@site.test", "a@site.test"]);
    expect(replyIds({})).toEqual([]);
  });

  test("one key per Gmail email, bracketed or not", () => {
    expect(gmailIdOf(sentHeaders({ "X-Gmail-Original-Message-ID": `<${GMAIL_ID}>` }))).toBe(GMAIL_ID);
    const key = gmailKey(GMAIL_ID);
    expect(key).toMatch(/^gmail-[0-9a-f]{32}$/);
    expect(gmailKey(`<${GMAIL_ID}>`)).toBe(key);
    expect(gmailKey("CAother@mail.gmail.com")).not.toBe(key);
    expect(gmailKey("not an id")).toBeUndefined();
  });
});

test.describe("the daily list's rows as emails", () => {
  const at = (seconds: number) => new Date(Date.UTC(2026, 11, 7, 15, 0, seconds)).toISOString();
  const listed = (id: string, seconds: number, over: Record<string, string> = {}) => ({
    id,
    from: `Julian Perez <${JULIAN}>`,
    subject: "Your timeline",
    created_at: at(seconds),
    ...over,
  });

  test("copies within two minutes of the group's first are one email; a second later is another", () => {
    // Newest first, as the list gives them: the group's first is the newest.
    const rows = [listed("c", 120), listed("b", 60), listed("a", 0)];
    expect(groupCopies(rows).map((g) => g.map((r) => r.id))).toEqual([["c", "b", "a"]]);
    const apart = [listed("b", 121), listed("a", 0)];
    expect(groupCopies(apart).map((g) => g.map((r) => r.id))).toEqual([["b"], ["a"]]);
    // Measured from the group's first, not from its newest member.
    const chain = [listed("d", 200), listed("c", 100), listed("a", 0)];
    expect(groupCopies(chain).map((g) => g.map((r) => r.id))).toEqual([["d", "c"], ["a"]]);
  });

  test("two emails sent together under different subjects, or from different addresses, stay apart", () => {
    const rows = [
      listed("a1", 5),
      listed("b1", 4, { subject: "Your gallery" }),
      listed("a2", 3),
      listed("b2", 2, { subject: "Your gallery" }),
      listed("o1", 1, { from: "owner@example.com" }),
      listed("a3", 0, { subject: "Re: Your timeline" }),
    ];
    expect(groupCopies(rows).map((g) => g.map((r) => r.id))).toEqual([["a1", "a2"], ["b1", "b2"], ["o1"], ["a3"]]);
    // The From is compared by its address.
    expect(groupCopies([listed("x", 1), listed("y", 0, { from: JULIAN.toUpperCase() })]).length).toBe(1);
  });
});

test.describe("which of a recipient's projects a copy files on", () => {
  type Owned = { id: string; matchedBy: "client" | "partner"; status?: string };
  const p = (id: string, matchedBy: Owned["matchedBy"], status = "in-conversation"): Owned => ({ id, matchedBy, status });

  test("the couple's pass: own open, partner's open, own lost, partner's lost; closed left out", () => {
    const rows = [
      p("own-lost", "client", "lost"),
      p("own-done", "client", "complete"),
      p("own-open", "client"),
      p("own-archived", "client", "archived"),
      p("partner-lost", "partner", "lost"),
      p("partner-open", "partner", "booked"),
      p("partner-declined", "partner", "declined"),
    ];
    expect(rankForFiling(rows).map((r) => r.id)).toEqual(["own-open", "partner-open", "own-lost", "partner-lost"]);
    // A past client: only the closed, their own before the partner's.
    expect(closedForFiling(rows).map((r) => r.id)).toEqual(["own-done", "own-archived", "partner-declined"]);
    expect(closedForFiling([p("open", "client")])).toEqual([]);
  });

  test("Avery is the client on P1 and the partner on P2, both open, no subject match: P1", () => {
    const ranked = rankForFiling([p("P2", "partner"), p("P1", "client")]);
    const subjects = { P1: "Your wedding", P2: "Their engagement" };
    const picked = pickBySubject(ranked, subjects, "A quick question") ?? ranked[0];
    expect(picked.id).toBe("P1");
  });

  test("by subject: the first in rank whose thread subject is the send's, prefixes ignored", () => {
    const ranked = [{ id: "newer" }, { id: "older" }];
    const subjects = { newer: "Your proposal", older: "Your wedding inquiry" };
    expect(pickBySubject(ranked, subjects, "Re: Fwd: your  wedding inquiry")?.id).toBe("older");
    expect(pickBySubject(ranked, subjects, "Something else")).toBeUndefined();
    // A tie goes to the first in rank.
    expect(pickBySubject(ranked, { newer: "Same", older: "Same" }, "RE: same")?.id).toBe("newer");
    // A blank subject, or one answering the site's alerts, never matches.
    expect(pickBySubject(ranked, { newer: "", older: "" }, "")).toBeUndefined();
    expect(pickBySubject(ranked, { newer: "New message on Avery's Wedding" }, "Re: New message on Avery's Wedding")).toBeUndefined();
    // A project with no thread subject yet matches nothing.
    expect(pickBySubject(ranked, {}, "Your proposal")).toBeUndefined();
  });
});

test.describe("a gmail row on the thread", () => {
  const PEOPLE = { client: { email: CLIENT, name: "Avery Example" }, partner: { email: PARTNER, name: "Jordan Lane" }, cc: [PLANNER] };
  const gmail = { direction: "out" as const, channel: "email" as const, kind: "gmail" as const, status: "delivered" as const };

  test("only Julian sees it, whoever it reached", () => {
    expect(OWNER_ONLY_KINDS).toEqual(["gmail"]);
    expect(FILED_OUT_KINDS).toEqual(["imported", "gmail"]);
    expect(visibleToClient({ ...gmail, toAddr: `${CLIENT}, ${PARTNER}` }, PEOPLE)).toBe(false);
    expect(visibleToClient({ ...gmail, toAddr: CLIENT }, PEOPLE, { as: "partner", notices: { ids: [], subjects: [] } })).toBe(false);
    expect(visibleToClient({ ...gmail, status: "sent", toAddr: CLIENT }, PEOPLE)).toBe(false);
  });

  test("it counts as Julian writing when it reached the client or the partner", () => {
    expect(wentOutWritten({ ...gmail, toAddr: `${VENUE}, ${CLIENT}` }, PEOPLE)).toBe(true);
    expect(isConversation({ ...gmail, toAddr: PARTNER }, PEOPLE)).toBe(true);
    // A Cc person or a venue alone: it went, but not to the couple.
    expect(wentOutWritten({ ...gmail, toAddr: PLANNER }, PEOPLE)).toBe(false);
    expect(isConversation({ ...gmail, toAddr: VENUE }, PEOPLE)).toBe(false);
    expect(wentOut(gmail)).toBe(true);
    // Dropped (automatic) or bounced never counts.
    expect(wentOutWritten({ ...gmail, status: "dropped", toAddr: CLIENT }, PEOPLE)).toBe(false);
    expect(wentOutWritten({ ...gmail, status: "bounced", toAddr: CLIENT }, PEOPLE)).toBe(false);
    // No recipient recorded: it doesn't count.
    expect(wentOutWritten(gmail, PEOPLE)).toBe(false);
  });

  test("its recipients read as one Sent to line", () => {
    expect(recipientTitle("gmail")).toBe("Sent to");
    expect(recipientTitle("compose")).toBe("To");
    const line = recipientLabels(`${CLIENT}, ${VENUE}`, undefined, PEOPLE, "owner", [JULIAN], recipientTitle("gmail"));
    expect(line).toBe(`Sent to: Avery, ${VENUE}`);
    expect(recipientLabels(CLIENT, PLANNER, PEOPLE, "owner", [JULIAN])).toBe(`To: Avery · Cc: ${PLANNER}`);
  });
});

test.describe("which rows can move", () => {
  const row = (kind: MessageKind, direction: "in" | "out", fromAddr?: string) => ({ kind, direction, fromAddr });
  const other = { email: "someone@example.com", partnerEmail: "another@example.com" };
  const avery = { email: CLIENT };
  const averyPartner = { email: "riley@example.com", partnerEmail: CLIENT };

  test("mail moves anywhere; the site's sends and Julian's portal posts stay", () => {
    for (const m of [row("reply", "in", VENUE), row("direct", "in", VENUE), row("imported", "out"), row("gmail", "out")]) {
      expect(canMove(m), m.kind).toBe(true);
      expect(movesTo(m, other), m.kind).toBe(true);
    }
    for (const m of [
      row("compose", "out"),
      row("relay", "out"),
      row("confirmation", "out"),
      row("update", "out"),
      row("portal", "out", JULIAN),
    ]) {
      expect(canMove(m), m.kind).toBe(false);
      expect(movesTo(m, other), m.kind).toBe(false);
    }
  });

  test("a portal post or an inquiry moves only to a project its writer is the client or the partner on", () => {
    const post = row("portal", "in", `Avery Example <${CLIENT}>`);
    const inquiry = row("inquiry", "in", CLIENT);
    for (const m of [post, inquiry]) {
      expect(canMove(m)).toBe(true);
      expect(movesTo(m, avery)).toBe(true);
      expect(movesTo(m, averyPartner)).toBe(true);
      expect(movesTo(m, other)).toBe(false);
      expect(movesTo(m, {})).toBe(false);
    }
    // The partner's post moves to the partner's own project, not to the
    // client's other one the partner isn't on.
    const partnerPost = row("portal", "in", PARTNER);
    expect(movesTo(partnerPost, { email: PARTNER })).toBe(true);
    expect(movesTo(partnerPost, avery)).toBe(false);
  });

  test("a new project starts only from mail someone sent here that wasn't dropped", () => {
    expect(canStartProject({ kind: "reply", direction: "in", status: "received" })).toBe(true);
    expect(canStartProject({ kind: "direct", direction: "in", status: "unverified" })).toBe(true);
    expect(canStartProject({ kind: "reply", direction: "in", status: "dropped" })).toBe(false);
    for (const kind of ["gmail", "imported", "portal", "inquiry", "compose"] as const) {
      expect(canStartProject({ kind, direction: kind === "gmail" || kind === "imported" || kind === "compose" ? "out" : "in", status: "received" }), kind).toBe(false);
    }
    expect(moveNoun("portal")).toBe("Portal message");
    expect(moveNoun("inquiry")).toBe("Inquiry");
    expect(moveNoun("direct")).toBe("Email");
    expect(moveNoun("gmail")).toBe("Email");
  });

  test("a new project is keyed by the hash its email's mail key ends with, and no other key gives one", () => {
    const project = "0b6f3c1e-8d2a-4f6b-9c1d-2e3f4a5b6c7d";
    const hash = mailHash("<a1@mail.example.com>")!;
    expect(mailKeyHash(mailKey(project, hash))).toBe(hash);
    for (const key of [
      `relay-${mailKey(project, hash)}`,
      `${mailKey(project, hash)}-0`,
      gmailKey("<a1@mail.example.com>"),
      `mail-not-a-project-${hash}`,
      undefined,
    ]) {
      expect(mailKeyHash(key), String(key)).toBeUndefined();
    }
  });
});

test.describe("the HTML a row keeps", () => {
  test("cleanMailHtml on a table of inputs", () => {
    const cases: [string, string, string | undefined][] = [
      ["kept tags", "<p>Hi <strong>A</strong> <em>b</em> <u>c</u> <s>d</s></p><ul><li>x</li></ul><ol><li>y</li></ol><blockquote>q</blockquote>", "<p>Hi <strong>A</strong> <em>b</em> <u>c</u> <s>d</s></p><ul><li>x</li></ul><ol><li>y</li></ol><blockquote>q</blockquote>"],
      ["renamed tags", "<div>One</div><b>B</b><i>I</i><strike>S</strike><del>D</del>", "<p>One</p><strong>B</strong><em>I</em><s>S</s><s>D</s>"],
      ["a line break", "<p>One<br>Two</p>", "<p>One<br />Two</p>"],
      ["script, style and img gone", "<p>Hi</p><script>alert(1)</script><style>p{color:red}</style><img src=x onerror=alert(1)>", "<p>Hi</p>"],
      ["on* and style attributes gone", '<p onclick="x()" style="color:red" class="c" id="i">Hi</p>', "<p>Hi</p>"],
      ["head, title, template and noscript text gone", "<html><head><title>T</title></head><body><p>Hi</p><template>tpl</template><noscript>ns</noscript></body></html>", "<p>Hi</p>"],
      ["other tags keep their text", "<table><tr><td><span>cell</span></td></tr></table>", "cell"],
      ["javascript: link", '<a href="javascript:alert(1)">j</a>', "<a>j</a>"],
      ["entity-hidden javascript: link", '<a href="&#106;avascript:alert(1)">j</a>', "<a>j</a>"],
      ["data: link", '<a href="data:text/html,x">d</a>', "<a>d</a>"],
      ["relative link", '<a href="/portal">r</a>', "<a>r</a>"],
      ["protocol-relative link", '<a href="//evil.example.test/x">p</a>', "<a>p</a>"],
      ["scheme-less link", '<a href="www.example.com">w</a>', "<a>w</a>"],
      ["http, https, mailto and tel kept, the href alone", '<a href="http://a.example.test" target="_blank" title="t">h</a> <a href=" https://b.example.test/x ">s</a> <a href="mailto:a@example.com">m</a> <a href="tel:+15555550100">t</a>', '<a href="http://a.example.test">h</a> <a href="https://b.example.test/x">s</a> <a href="mailto:a@example.com">m</a> <a href="tel:+15555550100">t</a>'],
      ["Gmail's quote dropped", '<div dir="ltr">New</div><div class="gmail_quote"><div class="gmail_attr">On Monday Avery wrote:</div><blockquote class="gmail_quote">Old</blockquote></div>', "<p>New</p>"],
      ["Gmail's quote container dropped", '<div>New</div><div class="gmail_quote gmail_quote_container">On Monday wrote:<blockquote>Old</blockquote></div>', "<p>New</p>"],
      ["Apple Mail's cite quote dropped", '<div>New</div><blockquote type="cite"><div>Old</div></blockquote>', "<p>New</p>"],
      ["Outlook's quote kept", '<div>New</div><div id="divRplyFwdMsg">From: Avery<br>Sent: Monday</div><div>Old</div>', "<p>New</p><p>From: Avery<br />Sent: Monday</p><p>Old</p>"],
      ["a sign-in token removed", '<p>Go to <a href="https://site.example.test/portal/verify?token=abc123">this</a> https://site.example.test/admin/verify?token=xyz</p>', '<p>Go to <a href="https://site.example.test/portal/verify?token=removed">this</a> https://site.example.test/admin/verify?token=removed</p>'],
      ["blank", "<p><br></p><div>&nbsp;</div>", undefined],
      ["only a quote", '<div class="gmail_quote">Old</div>', undefined],
      ["none", "", undefined],
      // What follows a quote closes as it opened, so the result stays balanced.
      ["a link after a quote", '<div class="gmail_quote">q</div><a href="https://a.example.test">link</a> trailing', '<a href="https://a.example.test">link</a> trailing'],
      ["paragraphs between two quotes", '<p>one</p><div class="gmail_quote">q1</div><p>two</p><div class="gmail_quote">q2</div><p>three</p>', "<p>one</p><p>two</p><p>three</p>"],
      ["a blockquote after a quote", '<div class="gmail_quote">q</div><blockquote>b</blockquote><p>c</p>', "<blockquote>b</blockquote><p>c</p>"],
      ["nested quotes, a link inside, then a list", '<div class="gmail_quote"><div class="gmail_quote">in <a href="https://x.example.test">x</a></div>out</div><ul><li>i</li></ul>', "<ul><li>i</li></ul>"],
      ["Apple's quote, then bold", '<div>top</div><blockquote type="cite">old <a href="https://q.example.test">q</a></blockquote><b>end</b>', "<p>top</p><strong>end</strong>"],
      ["a quote on a tag that isn't kept", '<p>keep</p><span class="gmail_quote">gone</span><i>after</i>', "<p>keep</p><em>after</em>"],
      ["a quote never closed", '<p>New</p><div class="gmail_quote">Old <p>older', "<p>New</p>"],
      ["a sender's own marker drops nothing", '<p data-mail-quote="1">mine</p><blockquote data-mail-quote="1">also mine</blockquote>', "<p>mine</p><blockquote>also mine</blockquote>"],
    ];
    for (const [why, html, kept] of cases) expect(cleanMailHtml(html), why).toBe(kept);
    expect(cleanMailHtml(null)).toBeUndefined();
    expect(cleanMailHtml(`<p>${"a".repeat(MAIL_HTML_MAX)}</p>`)).toBeUndefined();
    expect(cleanMailHtml(`<p>${"a".repeat(MAIL_HTML_MAX - 7)}</p>`)).toHaveLength(MAIL_HTML_MAX);
  });

  test("HTML nested too deep to read to the end isn't kept in part", () => {
    const nested = (levels: number) => `<p>Hi</p>${"<blockquote>".repeat(levels)}x${"</blockquote>".repeat(levels)}<p>tail</p>`;
    const kept = cleanMailHtml(nested(900));
    expect(kept).toMatch(/^<p>Hi<\/p><blockquote>/);
    expect(kept).toMatch(/x(?:<\/blockquote>)+<p>tail<\/p>$/);
    expect(cleanMailHtml(nested(1_100))).toBeUndefined();
    // Tags left open count too, as a broken email leaves them.
    expect(cleanMailHtml(`<p>Hi</p>${"<font>a ".repeat(1_100)}`)).toBeUndefined();
  });

  test("strike-through in received mail is kept, s, strike and del alike, and the thread reads it back unchanged", () => {
    const kept = cleanMailHtml(
      "<div>We moved it from <s>Friday</s> to <strike>Sunday</strike>, not <del>Monday</del>, to Saturday.</div>",
    );
    expect(kept).toBe("<p>We moved it from <s>Friday</s> to <s>Sunday</s>, not <s>Monday</s>, to Saturday.</p>");
    expect(serializeRich(parseRich(kept))).toBe(kept);
  });

  test("Gmail's quote under the text, a sign-in link inside it", () => {
    const link = "https://site.example.test/portal/verify?token=secret123";
    const html = `<div dir="ltr">See you Saturday. ${link}</div><div class="gmail_quote"><div class="gmail_attr">On Mon, Avery Example &lt;${CLIENT}&gt; wrote:<br></div><blockquote class="gmail_quote">Sign in here: <a href="${link}">${link}</a></blockquote></div>`;
    const text = `See you Saturday. ${link}\n\nOn Mon, Avery Example <${CLIENT}> wrote:\n> Sign in here: ${link}`;
    const kept = cleanMailHtml(html);
    expect(kept).toBe("<p>See you Saturday. https://site.example.test/portal/verify?token=removed</p>");
    expect(kept).not.toContain("secret123");
    expect(sentBodyText(text, html)).toBe("See you Saturday. https://site.example.test/portal/verify?token=removed");
    // With no text, the HTML is read as text, quote and token cut the same way.
    expect(sentBodyText(null, html)).toBe("See you Saturday. https://site.example.test/portal/verify?token=removed");
    // A message that is all quote keeps its whole text, tokens removed.
    expect(sentBodyText(`On Mon, Avery wrote:\n> ${link}`, null)).toContain("token=removed");
    expect(sentBodyText("x".repeat(30_000), null)).toHaveLength(20_000);
  });
});
