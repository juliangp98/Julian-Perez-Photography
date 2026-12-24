import { test, expect } from "@playwright/test";
import { addressParser } from "postal-mime";
import {
  addressOf,
  ALERT_FRAGMENTS,
  ALERT_SUBJECTS,
  answersAlert,
  bracketIds,
  cleanMessageId,
  countFromFields,
  header,
  htmlText,
  isEmbeddedImage,
  isMessageId,
  mailKey,
  messageIds,
  PARTNER_INVITE_SUBJECT,
  quotesAlert,
  senderVerdict,
  singleSender,
  storedFrom,
  stripQuoted,
  stripSubjectPrefixes,
  SUBJECT_PREFIX,
} from "../../src/lib/email/inbound";
import { thisDateLine, type DateClash } from "../../src/lib/date-check";
import { alertsAddress, ownerAddresses, siteFrom, studioAddresses } from "../../src/lib/email/email-helpers";
import {
  alertFromName,
  alertSenderName,
  clientFirst,
  partnerFirst,
  peopleNames,
  threadHeaders,
  threadIds,
  threadReferences,
  threadSubject,
  type ThreadPeople,
  type ThreadRow,
} from "../../src/lib/email/thread-mail";
import {
  canConfirm,
  canRelease,
  CONFIRMABLE_KINDS,
  FILED_OUT_KINDS,
  heldFromClient,
  heldNewest,
  isConversation,
  isFoundingRow,
  KEYLESS_INQUIRY_DETAIL,
  peopleBySession,
  peopleNotices,
  reachedCouple,
  releaseTarget,
  STRANGER_DETAIL,
  summaryRow,
  visibleToClient,
  wentOut,
  wentOutWritten,
} from "../../src/lib/message-visibility";
import { firstName, threadLabel } from "../../src/lib/project-name";
import { projectPeople } from "../../src/lib/project-people";

// The pure rules behind one conversation per project, in the couple's
// mailboxes and the owner's Gmail (src/lib/email/thread-mail.ts and the
// helpers it reads): who a From line names, which ids each mailbox holds, the
// headers and subject a thread email carries, what the couple sees and what
// counts as the conversation, how an alert names its sender, and which held
// messages can be released or confirmed. No browser, no server.

const ALERTS = "noreply@studio.example.com";
const CLIENT = "avery@example.com";
const PARTNER = "jordan@example.com";
const PLANNER = "planner@plans.example.test";
const JULIAN = "julian@studio.example.com";
const REPLY = "reply+abc123@in.example.test";
const PEOPLE: ThreadPeople = {
  client: { email: CLIENT, name: "Avery Example" },
  partner: { email: PARTNER, name: "Jordan Lane" },
  cc: [PLANNER],
  photographers: [{ email: "sam@shooters.example.com", name: "Sam Lee" }, { email: "riley@shooters.example.com" }],
};

const saved: Record<string, string | undefined> = {};
test.beforeAll(() => {
  for (const key of ["RESEND_FROM", "ADMIN_EMAIL", "INQUIRY_TO", "RESEND_INBOUND_DOMAIN"]) saved[key] = process.env[key];
  process.env.RESEND_FROM = `Julian Perez <${JULIAN}>`;
  process.env.ADMIN_EMAIL = "Admin@Example.com, julian@personal.example.com";
  process.env.INQUIRY_TO = "owner@example.com";
  process.env.RESEND_INBOUND_DOMAIN = "in.example.test";
});
test.afterAll(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

// A thread row, oldest first by the minute given. A send records who it went
// to, so an outgoing row is To the client unless the case says otherwise.
let seq = 0;
function row(minute: number, m: Partial<ThreadRow>): ThreadRow {
  const at = new Date(Date.UTC(2026, 10, 1, 12, minute)).toISOString();
  const r: ThreadRow = {
    id: `row-${++seq}`,
    direction: "out",
    channel: "email",
    kind: "compose",
    status: "sent",
    sentAt: at,
    createdAt: at,
    ...m,
  };
  if (r.direction === "out" && !("toAddr" in m)) r.toAddr = CLIENT;
  return r;
}
const fromAvery = { direction: "in" as const, kind: "reply" as const, fromAddr: `Avery Example <${CLIENT}>` };

test.describe("who a From line names", () => {
  test("one sender, or not, and the From the row keeps", () => {
    const from = "a@x.test";
    const cases: { line: string; single: boolean; stored: string }[] = [
      { line: "Avery <a@x.test>", single: true, stored: "Avery <a@x.test>" },
      { line: '"A" <e@x.test>, Avery <a@x.test>', single: false, stored: "a@x.test" },
      { line: '["Avery <a@x.test>"]', single: false, stored: "a@x.test" },
      { line: "=?UTF-8?Q?Jos=C3=A9?= <a@x.test>", single: true, stored: "José <a@x.test>" },
      { line: '"a@x.test" <a@x.test>', single: true, stored: "a@x.test" },
      // A comment before the address may repeat it, in any case, but not name another.
      { line: "Avery (A@X.test) <a@x.test>", single: true, stored: "Avery <a@x.test>" },
      { line: "Avery (a@old.x.test) <a@x.test>", single: false, stored: "a@x.test" },
      // A comment after the address: the line doesn't end with it.
      { line: "Avery <a@x.test> (a@old.x.test)", single: false, stored: "a@x.test" },
      // A group: "Avery" names the group, and no sender.
      { line: "Avery: Wedding <a@x.test>", single: false, stored: "a@x.test" },
      // An address in the name, written plainly or as an encoded word.
      { line: '"b@y.test" <a@x.test>', single: false, stored: "a@x.test" },
      { line: "=?utf-8?q?b=40y.test?= <a@x.test>", single: false, stored: "a@x.test" },
      { line: '"=?utf-8?q?b=40y.test?=" <a@x.test>', single: false, stored: "a@x.test" },
      // The envelope names someone else.
      { line: "Avery <a@other.test>", single: false, stored: "a@x.test" },
    ];
    for (const c of cases) {
      expect(singleSender(c.line, from), c.line).toBe(c.single);
      expect(storedFrom(c.line, from, c.single), c.line).toBe(c.stored);
    }
    // Missing headers.from: the event's own from is the line.
    expect(singleSender(header({}, "from") || from, from)).toBe(true);
  });

  test("a quoted local part or a domain literal can't hide a second mailbox", () => {
    // Each has one "@" outside its quotes and comments by the count, and ends
    // with the envelope's address; a mail parser reading the line finds two.
    const cases: [string, string][] = [
      ['"x y"@evil.test, =?utf-8?q?=22?= <client@example.com>', "client@example.com"],
      ['"x y"@evil.test, \\" <a@x.test>', "a@x.test"],
      ["x@[1.2.3.4], =?utf-8?q?=22?= <a@x>", "a@x"],
      ['"x y"@evil.test, " <client@example.com>', "client@example.com"],
    ];
    for (const [line, envelope] of cases) {
      expect(addressOf(line), line).toBe(envelope);
      expect(addressParser(line).length, line).toBeGreaterThan(1);
      expect(singleSender(line, envelope), line).toBe(false);
      expect(storedFrom(line, envelope, false), line).toBe(envelope);
    }
  });

  test("an encoded quote or parenthesis can't hide a leading address", () => {
    // Decoded, the encoded '"' or "(" opens a quote or comment that swallows
    // the address the line ends with, so only the leading one is counted;
    // as it arrived, both are.
    const envelope = "client@example.com";
    const lines = [
      '"x"@evil.test =?utf-8?q?=22?= <client@example.com>',
      "x @evil.test =?utf-8?q?=28?= <client@example.com>",
      '"x y"@evil.test (=?utf-8?q?=28?= ) <client@example.com>',
      "x@[1.2.3.4] =?utf-8?q?=28?= <client@example.com>",
    ];
    for (const line of lines) {
      expect(addressOf(line), line).toBe(envelope);
      expect(singleSender(line, envelope), line).toBe(false);
      expect(storedFrom(line, envelope, false), line).toBe(envelope);
    }
    // Decoded, an address can stand before the comment or quote an encoded "("
    // or '"' opens, which swallows the one the line ends with: only the decoded
    // reading finds it, and a mail parser may read none there.
    for (const swallowed of [
      "=?utf-8?q?x_=40evil.test_=28?= <client@example.com>",
      "=?utf-8?q?x_=40evil.test_=22?= <client@example.com>",
      "=?utf-8?q?=40evil.test=28?= <client@example.com>",
    ]) {
      expect(addressOf(swallowed), swallowed).toBe(envelope);
      expect(singleSender(swallowed, envelope), swallowed).toBe(false);
    }
    // An encoded comma, colon or angle brackets in a name are only part of
    // it: still one sender, though the decoded line reads as a list or group.
    const names: [string, string][] = [
      ["=?utf-8?q?P=C3=A9rez=2C_Avery?= <client@example.com>", "Pérez, Avery <client@example.com>"],
      ["=?utf-8?q?Mar=C3=ADa=3A_Fotograf=C3=ADa?= <client@example.com>", "María: Fotografía <client@example.com>"],
      ["=?utf-8?q?Re=3A_Jos=C3=A9?= <client@example.com>", "Re: José <client@example.com>"],
      ["=?utf-8?q?Zo=C3=AB_=3CBride=3E?= <client@example.com>", "Zoë Bride <client@example.com>"],
    ];
    for (const [line, stored] of names) {
      expect(singleSender(line, envelope), line).toBe(true);
      expect(storedFrom(line, envelope, true), line).toBe(stored);
    }
  });

  test("a padded line is read whole, and a long name is capped but kept as the client's", () => {
    const first = `${"x".repeat(320 - " <a@x.test>".length)} <a@x.test>`;
    expect(first).toHaveLength(320);
    const padded = `${first}, evil@y.test`;
    expect(singleSender(padded, "a@x.test")).toBe(false);
    expect(storedFrom(padded, "a@x.test", false)).toBe("a@x.test");
    const long = `${"N".repeat(250)} <A@X.test>`;
    expect(singleSender(long, "a@x.test")).toBe(true);
    expect(storedFrom(long, "a@x.test", true)).toBe(`${"N".repeat(200)} <a@x.test>`);
  });

  test("From fields are counted in the header block, folded lines and stray spaces included", () => {
    expect(countFromFields("From: Avery <a@x.test>\r\nTo: b@y.test\r\n\r\nFrom: in the body")).toBe(1);
    expect(countFromFields("From: Avery\n <a@x.test>\nTo: b@y.test\n")).toBe(1);
    expect(countFromFields("From: a@x.test\nFrom : b@y.test\nSubject: Hi")).toBe(2);
    expect(countFromFields("FROM:a@x.test\nfrom\t: b@y.test")).toBe(2);
    expect(countFromFields("To: b@y.test\nSubject: Hi\n X-Note: From: c@z.test")).toBe(0);
    expect(countFromFields("")).toBe(0);
    expect(singleSender("Avery <a@x.test>", "a@x.test", countFromFields("From: Avery <a@x.test>\nFrom: a@x.test\n"))).toBe(false);
  });

  test("Resend's verdict passes on DKIM or DMARC, else holds with both values", () => {
    expect(senderVerdict({ authentication: { dkim: "pass", dmarc: "fail" } })).toEqual({ kind: "pass" });
    expect(senderVerdict({ authentication: { dkim: "gray", dmarc: "pass" } })).toEqual({ kind: "pass" });
    expect(senderVerdict({ authentication: { dkim: "gray", dmarc: "gray" } })).toEqual({ kind: "held", dkim: "gray", dmarc: "gray" });
    expect(senderVerdict({ authentication: { dkim: "fail" } })).toEqual({ kind: "held", dkim: "fail", dmarc: "none" });
    expect(senderVerdict(null)).toEqual({ kind: "held", dkim: "none", dmarc: "none" });
  });

  test("the owner's addresses, and the studio's", () => {
    const owner = ownerAddresses({ contactEmail: "Hello@Studio.example.com" });
    expect(owner).toEqual(
      expect.arrayContaining([
        "admin@example.com",
        "julian@personal.example.com",
        "hello@studio.example.com",
        "julian@julianperezphotography.com",
        "owner@example.com",
      ]),
    );
    // The site's sender counts only when it is one of them; the alerts address never.
    expect(owner).not.toContain("julian@studio.example.com");
    expect(owner).not.toContain(ALERTS);
    expect(studioAddresses({ contactEmail: "hello@studio.example.com" })).toEqual(
      expect.arrayContaining([...owner, "julian@studio.example.com", ALERTS]),
    );
    expect(alertsAddress()).toBe(ALERTS);
  });
});

test.describe("Message-IDs", () => {
  test("ids from JSON text are read, checked and re-bracketed", () => {
    expect(messageIds('["<a@b.test>","<c@d.test>"]')).toEqual(["a@b.test", "c@d.test"]);
    expect(messageIds('["a@b.test", "c@d.test"]')).toEqual(["a@b.test", "c@d.test"]);
    expect(messageIds("<ok@x.test> <café@x.test> <bad(@x.test> <a\u0001@x.test>")).toEqual(["ok@x.test"]);
    expect(cleanMessageId('["<a@b.test>"]')).toBe("a@b.test");
    expect(bracketIds(["a@b.test", "c d@x.test", "e@f.test"])).toBe("<a@b.test> <e@f.test>");
  });

  test("the id check", () => {
    expect(isMessageId("CAJx=+1@mail.gmail.com")).toBe(true);
    for (const id of ["café@x.test", "a\u0001@x.test", "a(b@x.test", "a>b@x.test", "a,b@x.test", "a;b@x.test", "a:b@x.test", "a\\b@x.test", "a b@x.test", "a@", "@x.test", "nothing", `${"a".repeat(245)}@x.test`]) {
      expect(isMessageId(id), id).toBe(false);
    }
  });

  test("a stored id that fails the check reaches no header", () => {
    const rows = [row(1, { messageId: "café@site.test" }), row(2, { messageId: "(x@site.test" }), row(3, { messageId: "<ok@site.test>" })];
    const refs = threadReferences(rows, { to: "client" }, PEOPLE);
    expect(refs).toEqual({ inReplyTo: "ok@site.test", references: ["ok@site.test"] });
    expect(threadHeaders(refs)).toEqual({ "In-Reply-To": "<ok@site.test>", References: "<ok@site.test>" });
    // References that arrived as JSON text keep no "[" in any header.
    const json = row(4, { ...fromAvery, status: "received", messageId: '["<r@client.test>"]', ownerMessageId: "a@site.test" });
    const headers = threadHeaders(threadReferences([...rows, json], { to: "client" }, PEOPLE));
    expect(Object.values(headers).join(" ")).not.toMatch(/[[\]"]/);
    expect(headers["In-Reply-To"]).toBe("<r@client.test>");
  });
});

test.describe("the ids each mailbox holds", () => {
  const avery = `Avery Example <${CLIENT}>`;
  const rows: ThreadRow[] = [
    row(1, { kind: "confirmation", messageId: "conf@site.test" }),
    row(2, { kind: "compose", messageId: "c1@site.test" }),
    row(3, { ...fromAvery, status: "received", messageId: "r1@client.test", ownerMessageId: "a1@site.test" }),
    row(4, { kind: "relay", messageId: "rel1@site.test", ownerMessageId: "orig1@gmail.test" }),
    row(5, { kind: "imported", toAddr: avery, messageId: "imp1@gmail.test" }),
    row(6, { direction: "in", kind: "direct", status: "received", fromAddr: avery, messageId: "dir1@client.test" }),
    row(7, { direction: "in", kind: "inquiry", status: "received", fromAddr: CLIENT }),
    row(8, { direction: "in", channel: "portal", kind: "portal", status: "received", fromAddr: CLIENT, ownerMessageId: "pa1@site.test" }),
    // A held client reply: its alert is Julian's, its own id nobody's.
    row(9, { ...fromAvery, status: "unverified", messageId: "held@client.test", ownerMessageId: "a2@site.test" }),
    // Held, dropped and failed mail, and mail from anyone else.
    row(10, { kind: "relay", status: "unverified", messageId: "heldrelay@gmail.test" }),
    row(11, { kind: "imported", status: "unverified", toAddr: avery, messageId: "heldfile@gmail.test" }),
    row(12, { direction: "in", kind: "direct", status: "unverified", fromAddr: avery, messageId: "helddirect@client.test" }),
    row(13, { ...fromAvery, status: "dropped", messageId: "auto@client.test" }),
    row(14, { kind: "compose", status: "failed", messageId: "failed@site.test" }),
    row(15, { direction: "in", kind: "reply", status: "unverified", fromAddr: "stranger@evil.test", messageId: "stranger@evil.test" }),
    row(16, { direction: "in", kind: "reply", status: "received", fromAddr: "Sam Lee <sam@shooters.example.com>", messageId: "ph@shooters.test", ownerMessageId: "pa@site.test" }),
    row(17, { direction: "in", kind: "direct", status: "received", fromAddr: "events@venue.test", messageId: "venue@venue.test" }),
    // A log+ filing stores no id of its own.
    row(18, { direction: "in", kind: "imported", status: "received", fromAddr: avery }),
  ];

  test("the client's and Julian's lists, per row", () => {
    expect(threadIds(rows, { to: "client" }, PEOPLE)).toEqual([
      "conf@site.test",
      "c1@site.test",
      "r1@client.test",
      "rel1@site.test",
      "imp1@gmail.test",
      "dir1@client.test",
    ]);
    expect(threadIds(rows, { to: "owner" }, PEOPLE)).toEqual([
      "c1@site.test",
      "a1@site.test",
      "orig1@gmail.test",
      "imp1@gmail.test",
      "dir1@client.test",
      "pa1@site.test",
      "a2@site.test",
    ]);
    expect(threadIds(rows, { to: "photographer", email: "SAM@shooters.example.com" }, PEOPLE)).toEqual(["pa@site.test"]);
  });

  test("a stranger's, an auto-reply's, a venue's or a photographer's id reaches no client header and no alert", () => {
    const outside = ["stranger@evil.test", "auto@client.test", "venue@venue.test", "ph@shooters.test", "pa@site.test", "held@client.test", "heldrelay@gmail.test", "helddirect@client.test"];
    const toClient = threadReferences(rows, { to: "client" }, PEOPLE);
    const alert = threadReferences(rows, { to: "owner", senderId: "new@client.test" }, PEOPLE);
    for (const refs of [toClient, alert]) {
      for (const id of outside) {
        expect(refs.references, id).not.toContain(id);
        expect(refs.inReplyTo, id).not.toBe(id);
      }
    }
    // The newest client-visible row is the client's mail to julian@.
    expect(toClient.inReplyTo).toBe("dir1@client.test");
  });
});

test.describe("References", () => {
  test("mail to the client: the client's first, Julian's first, the newest others, then In-Reply-To", () => {
    const rows = [
      row(0, { kind: "confirmation", messageId: "conf@site.test" }),
      row(1, { ...fromAvery, status: "received", messageId: "r1@client.test", ownerMessageId: "a1@site.test" }),
      ...[1, 2, 3, 4, 5, 6].map((i) => row(1 + i, { kind: "relay", messageId: `m${i}@site.test`, ownerMessageId: `o${i}@gmail.test` })),
    ];
    // 15 ids on the thread.
    expect(new Set([...threadIds(rows, { to: "client" }, PEOPLE), ...threadIds(rows, { to: "owner" }, PEOPLE)]).size).toBe(15);
    const refs = threadReferences(rows, { to: "client" }, PEOPLE);
    expect(refs.inReplyTo).toBe("m6@site.test");
    expect(refs.references).toEqual([
      "conf@site.test",
      "a1@site.test",
      "m3@site.test",
      "o3@gmail.test",
      "m4@site.test",
      "o4@gmail.test",
      "m5@site.test",
      "o5@gmail.test",
      "o6@gmail.test",
      "m6@site.test",
    ]);
  });

  test("Julian-only ids newer than the client's newest leave In-Reply-To last", () => {
    const rows = [
      row(0, { ...fromAvery, status: "received", messageId: "x@client.test", ownerMessageId: "ax@site.test" }),
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => row(i, { kind: "imported", toAddr: "events@venue.test", messageId: `v${i}@gmail.test` })),
    ];
    const refs = threadReferences(rows, { to: "client" }, PEOPLE);
    expect(refs.inReplyTo).toBe("x@client.test");
    expect(refs.references).toHaveLength(10);
    expect(refs.references[0]).toBe("ax@site.test");
    expect(refs.references.at(-1)).toBe("x@client.test");
    expect(refs.references).not.toContain("v1@gmail.test");
  });

  test("Julian's relay and alert ids ride in References, never In-Reply-To", () => {
    const rows = [
      row(1, { kind: "compose", messageId: "c1@site.test" }),
      row(2, { ...fromAvery, status: "received", messageId: "r1@client.test", ownerMessageId: "a1@site.test" }),
      row(3, { kind: "relay", messageId: "rel@site.test", ownerMessageId: "orig@gmail.test" }),
    ];
    const refs = threadReferences(rows, { to: "client" }, PEOPLE);
    expect(refs.inReplyTo).toBe("rel@site.test");
    expect(refs.references).toEqual(["c1@site.test", "r1@client.test", "a1@site.test", "orig@gmail.test", "rel@site.test"]);
  });

  test("an alert answers the newest id Julian's Gmail always holds", () => {
    const rows = [
      row(1, { kind: "compose", messageId: "c1@site.test" }),
      row(2, { ...fromAvery, status: "received", messageId: "r1@client.test", ownerMessageId: "a1@site.test" }),
      row(3, { kind: "relay", messageId: "rel@site.test", ownerMessageId: "orig@gmail.test" }),
      row(4, { kind: "imported", toAddr: CLIENT, messageId: "filed@gmail.test" }),
      row(5, { ...fromAvery, status: "received", messageId: "r2@client.test" }),
    ];
    const refs = threadReferences(rows, { to: "owner", senderId: "<r2@client.test>" }, PEOPLE);
    expect(refs.inReplyTo).toBe("a1@site.test");
    expect(refs.references).toEqual(["c1@site.test", "orig@gmail.test", "filed@gmail.test", "r2@client.test", "a1@site.test"]);
    // A thread with none of Julian's ids: the carried message itself.
    expect(threadReferences([rows[4]], { to: "owner", senderId: "r2@client.test" }, PEOPLE)).toEqual({
      inReplyTo: "r2@client.test",
      references: ["r2@client.test"],
    });
    // A portal post has no id of its own.
    expect(threadReferences([], { to: "owner" }, PEOPLE)).toEqual({ inReplyTo: undefined, references: [] });
    expect(threadHeaders({ inReplyTo: undefined, references: [] })).toEqual({});
  });

  test("a New-subject send's Bcc copy is in the client's next alert", () => {
    const rows = [
      row(1, { kind: "compose", subject: "Your proposal", messageId: "c1@site.test" }),
      row(2, { kind: "compose", subject: "Your gallery is ready", messageId: "c2@site.test" }),
      row(3, { ...fromAvery, status: "received", subject: "Re: Your gallery is ready", messageId: "r@client.test" }),
    ];
    expect(threadSubject(rows, PEOPLE)).toBe("Your gallery is ready");
    const refs = threadReferences(rows, { to: "owner", senderId: "r@client.test" }, PEOPLE);
    expect(refs.inReplyTo).toBe("c2@site.test");
    expect(refs.references).toEqual(["c1@site.test", "r@client.test", "c2@site.test"]);
  });

  test("a second photographer's alerts are their own conversation", () => {
    const sam = "Sam Lee <sam@shooters.example.com>";
    const rows = [
      row(1, { kind: "compose", messageId: "c1@site.test" }),
      row(2, { ...fromAvery, status: "received", messageId: "r1@client.test", ownerMessageId: "a1@site.test" }),
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) =>
        row(2 + i, { direction: "in", kind: "reply", status: i % 2 ? "received" : "unverified", fromAddr: sam, messageId: `s${i}@shooters.test`, ownerMessageId: `pa${i}@site.test` }),
      ),
    ];
    const refs = threadReferences(rows, { to: "photographer", email: "sam@shooters.example.com", senderId: "s11@shooters.test" }, PEOPLE);
    expect(refs.inReplyTo).toBe("pa10@site.test");
    expect(refs.references).toEqual([...[2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => `pa${i}@site.test`), "s11@shooters.test"]);
    expect(refs.references.join(" ")).not.toMatch(/c1@|a1@|r1@/);
    // Their first message: its own id.
    expect(threadReferences([], { to: "photographer", email: "riley@shooters.example.com", senderId: "x@riley.test" }, PEOPLE)).toEqual({
      inReplyTo: "x@riley.test",
      references: ["x@riley.test"],
    });
    // And a client alert never answers a photographer's.
    expect(threadReferences(rows, { to: "owner", senderId: "r2@client.test" }, PEOPLE).inReplyTo).toBe("a1@site.test");
  });
});

test.describe("the partner and the Cc list", () => {
  const jordan = `Jordan Lane <${PARTNER}>`;
  const rows: ThreadRow[] = [
    row(1, { kind: "compose", toAddr: `${CLIENT}, ${PARTNER}`, ccAddr: PLANNER, messageId: "c1@site.test" }),
    // The partner's reply to reply+ alone.
    row(2, { direction: "in", kind: "reply", status: "received", fromAddr: jordan, toAddr: REPLY, messageId: "p1@partner.test", ownerMessageId: "pa1@site.test" }),
    // A Cc person's reply with the client in Cc, and one to reply+ alone.
    row(3, { direction: "in", kind: "reply", status: "received", fromAddr: PLANNER, toAddr: REPLY, ccAddr: CLIENT, messageId: "cc1@plans.test", ownerMessageId: "ca1@site.test" }),
    row(4, { direction: "in", kind: "reply", status: "received", fromAddr: PLANNER, toAddr: REPLY, messageId: "cc2@plans.test", ownerMessageId: "ca2@site.test" }),
    // A Cc person's mail to julian@ with the partner on it, and without the couple.
    row(5, { direction: "in", kind: "direct", status: "received", fromAddr: PLANNER, toAddr: JULIAN, ccAddr: PARTNER, messageId: "cd1@plans.test" }),
    row(6, { direction: "in", kind: "direct", status: "received", fromAddr: PLANNER, toAddr: JULIAN, messageId: "cd2@plans.test" }),
    // A Cc person's held reply: its alert is Julian's.
    row(7, { direction: "in", kind: "reply", status: "unverified", fromAddr: PLANNER, toAddr: REPLY, messageId: "cc3@plans.test", ownerMessageId: "ca3@site.test" }),
    // The partner's mail to julian@.
    row(8, { direction: "in", kind: "direct", status: "received", fromAddr: PARTNER, toAddr: JULIAN, messageId: "pd1@partner.test" }),
    // Mail from someone not on the list, with the client copied: never the couple's.
    row(9, { direction: "in", kind: "direct", status: "received", fromAddr: "vendor@vendors.test", toAddr: JULIAN, ccAddr: CLIENT, messageId: "v1@vendors.test" }),
  ];

  test("the couple's ids hold the partner's mail and a Cc person's mail the couple was on", () => {
    expect(threadIds(rows, { to: "client" }, PEOPLE)).toEqual([
      "c1@site.test",
      "p1@partner.test",
      "cc1@plans.test",
      "cd1@plans.test",
      "pd1@partner.test",
    ]);
  });

  test("Julian's ids hold every alert of the people's, and a Cc person's mail to julian@ only when the couple was on it", () => {
    expect(threadIds(rows, { to: "owner" }, PEOPLE)).toEqual([
      "c1@site.test",
      "pa1@site.test",
      "ca1@site.test",
      "ca2@site.test",
      "cd1@plans.test",
      "ca3@site.test",
      "pd1@partner.test",
    ]);
    const toCouple = threadReferences(rows, { to: "client" }, PEOPLE);
    for (const id of ["cc2@plans.test", "cd2@plans.test", "cc3@plans.test", "v1@vendors.test"]) {
      expect(toCouple.references, id).not.toContain(id);
      expect(toCouple.inReplyTo, id).not.toBe(id);
    }
  });

  test("the partner's reply to reply+ alone joins References; In-Reply-To is the newest id the client holds", () => {
    const thread = [rows[0], rows[1]];
    const refs = threadReferences(thread, { to: "client" }, PEOPLE);
    expect(refs.inReplyTo).toBe("c1@site.test");
    expect(refs.references).toContain("p1@partner.test");
    expect(refs.references.at(-1)).toBe("c1@site.test");
  });

  test("a relay that reached only the partner and the Cc list isn't In-Reply-To", () => {
    const thread = [
      row(1, { kind: "compose", toAddr: `${CLIENT}, ${PARTNER}`, messageId: "c1@site.test" }),
      row(2, { ...fromAvery, status: "received", toAddr: REPLY, messageId: "r1@client.test", ownerMessageId: "a1@site.test" }),
      row(3, { kind: "relay", toAddr: PARTNER, ccAddr: PLANNER, messageId: "rel@site.test", ownerMessageId: "orig@gmail.test" }),
    ];
    const refs = threadReferences(thread, { to: "client" }, PEOPLE);
    expect(refs.inReplyTo).toBe("r1@client.test");
    expect(refs.references).toContain("rel@site.test");
  });

  test("a confirmation to the partner as the only send: its id, with no held id", () => {
    const thread = [row(1, { kind: "confirmation", toAddr: PARTNER, messageId: "conf@site.test" })];
    const refs = threadReferences(thread, { to: "client" }, PEOPLE);
    expect(refs.inReplyTo).toBe("conf@site.test");
    expect(refs.references[0]).toBe("conf@site.test");
  });

  test("with a Cc, only the ids the site or Julian made travel", () => {
    const thread = [
      row(1, { direction: "in", kind: "direct", status: "received", fromAddr: CLIENT, toAddr: JULIAN, messageId: "d1@client.test" }),
      row(2, { kind: "compose", messageId: "c1@site.test" }),
      row(3, { ...fromAvery, status: "received", messageId: "r1@client.test", ownerMessageId: "a1@site.test" }),
    ];
    const withCc = threadReferences(thread, { to: "client", cc: true }, PEOPLE);
    expect(withCc.inReplyTo).toBe("c1@site.test");
    expect(withCc.references).not.toContain("r1@client.test");
    expect(withCc.references).not.toContain("d1@client.test");
    expect(withCc.references).toEqual(["a1@site.test", "c1@site.test"]);
    // Without a Cc, as before.
    expect(threadReferences(thread, { to: "client" }, PEOPLE)).toEqual({
      inReplyTo: "r1@client.test",
      references: ["d1@client.test", "c1@site.test", "a1@site.test", "r1@client.test"],
    });
    expect(threadReferences(thread, { to: "client", cc: false }, PEOPLE)).toEqual(threadReferences(thread, { to: "client" }, PEOPLE));
    // A project that began as mail to julian@, with no send yet: its id, so
    // the first answer still threads.
    expect(threadReferences([thread[0]], { to: "client", cc: true }, PEOPLE)).toEqual({
      inReplyTo: "d1@client.test",
      references: ["d1@client.test"],
    });
    // A Cc person's own reply never travels on a send with a Cc.
    const ccd = [thread[1], rows[2]];
    const refs = threadReferences(ccd, { to: "client", cc: true }, PEOPLE);
    expect(refs.references).not.toContain("cc1@plans.test");
    expect(refs.references).toContain("ca1@site.test");
  });
});

test.describe("the thread subject", () => {
  test("the first written subject sets it; only a Compose send under another subject moves it", () => {
    expect(threadSubject([], PEOPLE)).toBeUndefined();
    const first = [row(1, { subject: "Your wedding inquiry" }), row(2, { subject: "Re: Your wedding inquiry" })];
    expect(threadSubject(first, PEOPLE)).toBe("Your wedding inquiry");
    expect(threadSubject([...first, row(3, { subject: "Your gallery is ready" })], PEOPLE)).toBe("Your gallery is ready");
    // An existing project: the newest conversation Julian started.
    const existing = [
      row(1, { subject: "Your proposal" }),
      row(2, { subject: "Your contract is ready" }),
      row(3, { ...fromAvery, status: "received", subject: "Re: Your contract is ready" }),
    ];
    expect(threadSubject(existing, PEOPLE)).toBe("Your contract is ready");
  });

  test("the client, relays and filings never move it", () => {
    const rows = [
      row(1, { subject: "Your proposal" }),
      row(2, { subject: "Your contract is ready" }),
      // The client in an older conversation, under an edited subject, or to julian@.
      row(3, { ...fromAvery, status: "received", subject: "Re: Your proposal" }),
      row(4, { ...fromAvery, status: "received", subject: "Re: Your contract (signed)" }),
      row(5, { direction: "in", kind: "direct", status: "received", fromAddr: CLIENT, subject: "Engagement photos?" }),
      row(6, { kind: "relay", subject: "Re: Engagement photos?" }),
      row(7, { kind: "imported", toAddr: CLIENT, subject: "Old thread" }),
    ];
    expect(threadSubject(rows, PEOPLE)).toBe("Your contract is ready");
    // An older Gmail exchange filed later can't change it, whatever its date.
    const filedLate = row(8, { direction: "in", kind: "direct", status: "received", fromAddr: CLIENT, subject: "From last year" });
    filedLate.sentAt = "2025-01-01T00:00:00.000Z";
    expect(threadSubject([...rows, filedLate], PEOPLE)).toBe("Your contract is ready");
    // Nor on a thread with no Compose send: the first subject is the first
    // row made, not the first sent.
    const hello = row(1, { ...fromAvery, status: "received", subject: "Hello" });
    const filedAfter = row(2, { direction: "in", kind: "direct", status: "received", fromAddr: CLIENT, subject: "From last year" });
    filedAfter.sentAt = "2025-01-01T00:00:00.000Z";
    expect(threadSubject([hello, filedAfter], PEOPLE)).toBe("Hello");
  });

  test("what is never the thread subject", () => {
    const venue = "Riverside Venue <events@venue.test>";
    const rows = [
      row(1, { kind: "confirmation", subject: "Thanks for your inquiry | Julian Perez Photography" }),
      row(2, { ...fromAvery, status: "received", subject: "Re: Thanks for your inquiry | Julian Perez Photography" }),
      row(3, { kind: "relay", subject: "Re: Thanks for your inquiry | Julian Perez Photography" }),
      row(4, { direction: "in", kind: "inquiry", status: "received", fromAddr: CLIENT, subject: `${ALERT_SUBJECTS.inquiry}Weddings` }),
      row(5, { kind: "relay", subject: "Re: New message on Avery's Wedding" }),
      row(6, { direction: "in", kind: "direct", status: "received", fromAddr: CLIENT, subject: "Re: New inquiry: Weddings, Avery Example" }),
      row(7, { ...fromAvery, status: "received", subject: "RE: New questionnaire: Weddings, Avery Example" }),
      row(8, { kind: "imported", toAddr: venue, subject: "Load-in time" }),
      row(9, { ...fromAvery, status: "unverified", subject: "Held, maybe not theirs" }),
      row(10, { direction: "in", kind: "imported", status: "received", fromAddr: CLIENT, subject: "Filed from Gmail" }),
      row(11, { direction: "in", kind: "reply", status: "received", fromAddr: venue, subject: "From the venue" }),
      row(12, { ...fromAvery, status: "received", subject: "  " }),
      row(13, { kind: "compose", status: "failed", subject: "Never went" }),
    ];
    expect(threadSubject(rows, PEOPLE)).toBeUndefined();
  });

  // An emailed inquiry's own email is the client's like any other email of
  // theirs: the conversation goes on under its subject, and replies under
  // its Message-ID, unless its subject reads as an answer to an alert.
  test("an emailed inquiry's own email sets it and is In-Reply-To, unless its subject reads as an alert's", () => {
    const key = mailKey("11111111-2222-4333-8444-555555555555", "0123456789abcdef0123456789abcdef");
    const people = { ...PEOPLE, foundingKey: key };
    const founding = (subject: string) =>
      row(1, { ...fromAvery, kind: "direct", status: "received", subject, messageId: "<inquiry@mail.example.com>", idempotencyKey: key });
    expect(threadSubject([founding("Wedding photography")], people)).toBe("Wedding photography");
    expect(threadSubject([founding("New inquiry: wedding")], people)).toBeUndefined();
    const refs = threadReferences([founding("Wedding photography")], { to: "client" }, people);
    expect(refs).toEqual({ inReplyTo: "inquiry@mail.example.com", references: ["inquiry@mail.example.com"] });
  });

  test("a portal post's answer from Gmail starts it under the project's label", () => {
    const label = threadLabel({ projectName: "Avery's Wedding" });
    const rows = [
      row(1, { direction: "in", channel: "portal", kind: "portal", status: "received", fromAddr: CLIENT }),
      row(2, { kind: "relay", subject: `Re: ${label}` }),
      row(3, { direction: "in", channel: "portal", kind: "portal", status: "received", fromAddr: CLIENT }),
    ];
    expect(threadSubject(rows, PEOPLE)).toBe("Avery's Wedding");
  });

  test("a later confirmation under the thread subject doesn't unset it", () => {
    const rows = [
      row(1, { subject: "Your wedding inquiry" }),
      row(2, { kind: "confirmation", subject: "Re: Your wedding inquiry" }),
      row(3, { ...fromAvery, status: "received", subject: "Re: Your wedding inquiry" }),
    ];
    expect(threadSubject(rows, PEOPLE)).toBe("Your wedding inquiry");
  });

  test("an answer to a people notice or to the partner's invite never sets it", () => {
    const notice = row(1, { kind: "update", subject: `I added ${PARTNER} to your wedding` });
    const answer = row(2, { ...fromAvery, status: "received", subject: `Re: I added ${PARTNER} to your wedding` });
    const relayed = row(3, { kind: "relay", subject: `Re: I added ${PARTNER} to your wedding` });
    expect(threadSubject([notice, answer, relayed], PEOPLE)).toBeUndefined();
    // The invite records no row: its subject is matched by its start.
    const invite = row(1, {
      direction: "in",
      kind: "reply",
      status: "received",
      fromAddr: `Jordan Lane <${PARTNER}>`,
      subject: `Re: ${PARTNER_INVITE_SUBJECT}your wedding`,
    });
    const underIt = row(2, { kind: "relay", subject: `RE: ${PARTNER_INVITE_SUBJECT}your wedding` });
    expect(threadSubject([invite, underIt], PEOPLE)).toBeUndefined();
    // A later Compose under its own subject sets it.
    expect(threadSubject([invite, underIt, row(3, { subject: "Your timeline" })], PEOPLE)).toBe("Your timeline");
  });

  test("the partner's own writing sets it as the client's does; a Cc person's doesn't", () => {
    const partner = row(1, { direction: "in", kind: "reply", status: "received", fromAddr: PARTNER, subject: "Our date" });
    expect(threadSubject([partner], PEOPLE)).toBe("Our date");
    const planner = row(1, { direction: "in", kind: "reply", status: "received", fromAddr: PLANNER, ccAddr: CLIENT, subject: "Load-in" });
    expect(threadSubject([planner], PEOPLE)).toBeUndefined();
  });
});

test.describe("Julian's mail from Gmail", () => {
  const X = "CAgmailX+1@mail.gmail.com";
  const VENUE = "events@venue.test";
  const gmail = (minute: number, m: Partial<ThreadRow>) => row(minute, { kind: "gmail", status: "delivered", ...m });

  test("a gmail row that went holds Gmail's own id in Julian's mailbox, sure; the couple's hold nothing of it", () => {
    const rows = [
      row(1, { kind: "compose", messageId: "c1@site.test" }),
      gmail(2, { toAddr: `${CLIENT}, ${VENUE}`, messageId: "ses1@ses.test", ownerMessageId: X }),
      // Automatic, bounced or with no Gmail id: none.
      gmail(3, { status: "dropped", ownerMessageId: "auto@mail.gmail.com" }),
      gmail(4, { status: "bounced", ownerMessageId: "bounced@mail.gmail.com" }),
      gmail(5, { messageId: "ses5@ses.test" }),
    ];
    expect(threadIds(rows, { to: "owner" }, PEOPLE)).toEqual(["c1@site.test", X]);
    expect(threadIds(rows, { to: "client" }, PEOPLE)).toEqual(["c1@site.test"]);
    // An alert answers it, as an id Julian's Gmail always holds.
    expect(threadReferences(rows, { to: "owner", senderId: "new@client.test" }, PEOPLE).inReplyTo).toBe(X);
  });

  test("a later Compose's References name it, with or without a Cc", () => {
    const rows = [
      gmail(1, { toAddr: CLIENT, messageId: "ses1@ses.test", ownerMessageId: X }),
      row(2, { ...fromAvery, status: "received", messageId: "r1@client.test", ownerMessageId: "a1@site.test" }),
    ];
    const toClient = threadReferences(rows, { to: "client" }, PEOPLE);
    expect(toClient.references).toContain(X);
    expect(toClient.inReplyTo).toBe("r1@client.test");
    // The SES id of a copy is never named: no mailbox of the couple's is known to hold it.
    expect(toClient.references).not.toContain("ses1@ses.test");
    const withCc = threadReferences(rows, { to: "client", cc: true }, PEOPLE);
    expect(withCc.references).toContain(X);
    expect(withCc.references).not.toContain("r1@client.test");
  });

  test("a reply filed from a thread address that holds Gmail's id gives that id, sure", () => {
    const rows = [
      row(1, { kind: "imported", toAddr: CLIENT, messageId: "recv@ses.test", ownerMessageId: X }),
      row(2, { kind: "imported", toAddr: CLIENT, messageId: "imp2@gmail.test" }),
    ];
    expect(threadIds(rows, { to: "owner" }, PEOPLE)).toEqual([X, "imp2@gmail.test"]);
    // The newer filing's own id isn't sure, so the alert answers Gmail's.
    expect(threadReferences(rows, { to: "owner", senderId: "new@client.test" }, PEOPLE).inReplyTo).toBe(X);
    // The couple still hold the filed row's own id.
    expect(threadIds(rows, { to: "client" }, PEOPLE)).toEqual(["recv@ses.test", "imp2@gmail.test"]);
  });

  test("the thread's first message, a Gmail send to the couple, sets the subject; nothing but Compose moves it", () => {
    const first = gmail(1, { toAddr: CLIENT, subject: "Your engagement session" });
    const reply = row(2, { ...fromAvery, status: "received", subject: "Another thing" });
    expect(threadSubject([first, reply], PEOPLE)).toBe("Your engagement session");
    // A later Gmail send under its own subject, even to the partner, doesn't move it.
    const later = gmail(3, { toAddr: PARTNER, subject: "Something new" });
    expect(threadSubject([first, reply, later], PEOPLE)).toBe("Your engagement session");
    // A Compose send under another subject does.
    expect(threadSubject([first, reply, later, row(4, { subject: "Your gallery" })], PEOPLE)).toBe("Your gallery");
    // The partner alone counts; a Cc person, a venue, a dropped or failed send don't.
    expect(threadSubject([gmail(1, { toAddr: PARTNER, subject: "Our date" })], PEOPLE)).toBe("Our date");
    for (const m of [
      gmail(1, { toAddr: PLANNER, subject: "Load-in" }),
      gmail(1, { toAddr: VENUE, subject: "Load-in" }),
      gmail(1, { toAddr: CLIENT, status: "dropped", subject: "Out of office" }),
      gmail(1, { toAddr: CLIENT, status: "bounced", subject: "Never arrived" }),
      gmail(1, { toAddr: CLIENT, subject: "Re: New message on Avery's Wedding" }),
    ]) {
      expect(threadSubject([m], PEOPLE), m.subject).toBeUndefined();
    }
  });
});

test.describe("subjects", () => {
  test("prefixes in any case and language, repeated", () => {
    expect(stripSubjectPrefixes("RE: Fwd: aw: SV: Rv: FW:  Your timeline ")).toBe("Your timeline");
    expect(stripSubjectPrefixes("Review: the timeline")).toBe("Review: the timeline");
    expect(SUBJECT_PREFIX.test("Sv: Bilder")).toBe(true);
    expect(SUBJECT_PREFIX.test("Svensson: hi")).toBe(false);
  });

  test("answers to the site's alerts, the form alerts' included", () => {
    for (const s of [
      "Re: New inquiry: Weddings, Avery Example (Jun 6, 2027)",
      "RE: New questionnaire: Weddings, Avery Example",
      "Fwd: re: New message on Avery's Wedding",
      "AW: [Held for review] Hello",
      `Re: ${ALERT_SUBJECTS.held} Hi`,
    ]) {
      expect(answersAlert(s), s).toBe(true);
    }
    for (const s of ["Re: New inquiries for 2027", "Re: [Unverified] Hi", "Re: Your proposal", "", undefined]) {
      expect(answersAlert(s), String(s)).toBe(false);
    }
  });
});

test.describe("quoted alerts", () => {
  const booked: DateClash = { id: "p1", name: "The Lane wedding", blocks: true, kind: "booked" };
  const heldFor: DateClash = { id: "p2", name: "Sam's Wedding", blocks: true, kind: "held", first: "Sam", until: "2027-06-01" };
  // The alert and notice lines as the owner's mail carries them.
  const lines = [
    "[Unverified] Avery's address sent this, but Resend couldn't verify it. Replying still goes to Avery at their saved address.",
    "Sam Lee (second photographer) wrote on Avery's Wedding. Replying goes to them, not the client.",
    "Reply to this email and it goes to Avery from the studio address, on the thread.",
    "Reply to this email and it goes to Sam Lee only.",
    "Attached to the email: a.pdf, b.jpg. Press \"It's from Avery\" on the thread and they'll be sent to you. Resend keeps them for 30 days.",
    "Attached to Avery's email: a.pdf, b.jpg. Resend keeps them for 30 days.",
    "stranger@evil.test wrote on Avery's Wedding's thread. That address isn't on the project, so the client can't see it and nothing was relayed. Check it before you answer.",
    "Open the thread: https://studio.example.com/admin/projects/123",
    "It's waiting for you: Resend couldn't verify it came from you (DKIM gray, DMARC fail).",
    "It wasn't sent to Avery, because it also went to events@venue.test. Release it on the thread to send it to Avery, or write to Avery in Compose.",
    "It went straight to avery@example.com with the site's alert text in it.",
    "It wasn't sent: it still had the alert's text. Write the reply in Compose.",
    "It wasn't sent: a.mov can't go by email (too large). Write it in Compose and share the file as a link.",
    "It's waiting for you: Resend refused it (bad address). Release it once that's fixed.",
    "Sent from your address, but its From line names more than one address, so it's waiting for you to send it.",
    "It also went to events@venue.test, so it wasn't sent to Avery. Release sends it to Avery only.",
    "Its From line names more than one address, so it's only shown to you.",
    "An image in the body wasn't sent; attach it instead.",
    "It was filed, not sent: it also went to events@venue.test, who aren't on the project, so Avery didn't get it. Write it in Compose to send it to Avery and Jordan. To copy events@venue.test from now on, add them to the Cc list.",
    "It wasn't sent: it also went to events@venue.test, who aren't on the project, so Avery and Jordan didn't get it. Write it in Compose to send it to Avery and Jordan. To copy events@venue.test from now on, add them to the Cc list.",
    `${PLANNER} (on the Cc list) wrote on Avery's Wedding:`,
    `Avery answered the note about ${PARTNER}:`,
    `Take ${PARTNER} off first if they shouldn't get your answer.`,
    "Reply to this email and it goes to Avery, Jordan and the Cc list from the studio address, on the thread.",
    // Who else is on the date, whichever of the two comes first.
    thisDateLine({ state: "taken", blocks: true, theirs: [], on: [booked, heldFor] })!,
    thisDateLine({ state: "taken", blocks: true, theirs: [], on: [heldFor, booked] })!,
  ];

  test("each alert and notice line is recognised, quoted or re-wrapped", () => {
    for (const line of lines) {
      expect(quotesAlert(`Sounds good.\n\n> ${line}`, ALERTS), line).toBe(true);
    }
    expect(quotesAlert("Thanks!\n> > Reply to this email and it goes\n> > to Avery from the studio address, on the thread.", ALERTS)).toBe(true);
    expect(quotesAlert("See https://studio.example.com/admin/projects/0b9d6a51-6c1f-4d2e-9a3b-1c2d3e4f5a6b?tab=messages", ALERTS)).toBe(true);
    expect(quotesAlert("> From: Avery via the site <NOREPLY@studio.example.com>", ALERTS)).toBe(true);
    for (const fragment of Object.values(ALERT_FRAGMENTS)) expect(quotesAlert(`x ${fragment} y`, ALERTS), fragment).toBe(true);
  });

  test("the owner's own words aren't", () => {
    for (const text of [
      "Avery replied on Monday about the venue, so we're set.",
      "Thanks for what you wrote in the portal on Friday.",
      "Sam (second photographer) arrives at 2.",
      "I'll share the gallery as a link this week.",
      "Reply to this one whenever you can.",
      "To copy the venue, I'll add them on Friday.",
      "Jordan answered the questions about the venue.",
      "The planner wrote on Monday; I'll take them through it.",
      "This date works for me, and it's held for you until Friday.",
    ]) {
      expect(quotesAlert(text, ALERTS), text).toBe(false);
    }
  });

  test("a quote header naming the alerts address is cut before the check", () => {
    const reply = [
      "Saturday at 2 works.",
      "",
      "Le lun. 17 nov. 2026 à 15:04, Avery via the site <",
      `${ALERTS}> a écrit :`,
      "> Avery replied on Avery's Wedding:",
      "> Can we do Saturday?",
      "> Reply to this email and it goes to Avery from the studio address, on the thread.",
    ].join("\n");
    expect(quotesAlert(reply, ALERTS)).toBe(true);
    const body = stripQuoted(reply, ALERTS);
    expect(body).toBe("Saturday at 2 works.");
    expect(quotesAlert(body, ALERTS)).toBe(false);
  });

  test("an HTML-only reply keeps only its new text, as a plain one does", () => {
    const sender = `Avery via the site &lt;<a href="mailto:${ALERTS}">${ALERTS}</a>&gt;`;
    const quote = [
      '<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">',
      "<div>Avery replied on Avery's Wedding:</div>",
      "<div>Can we do Saturday?</div>",
      "<div>Reply to this email and it goes to Avery from the studio address, on the thread.</div>",
      "</blockquote>",
    ].join("");
    const gmail = [
      '<div dir="ltr">Saturday at 2 works.<br></div><br>',
      '<div class="gmail_quote"><div dir="ltr" class="gmail_attr">',
      `On Mon, Nov 17, 2026 at 3:04 PM ${sender} wrote:<br></div>`,
      `${quote}</div>`,
    ].join("");
    const outlook = [
      '<html><head><style>p.MsoNormal{margin:0in}</style></head><body lang="EN-US"><div class="WordSection1">',
      '<p class="MsoNormal">Saturday at 2 works.<o:p></o:p></p><p class="MsoNormal"><o:p>&nbsp;</o:p></p>',
      '<div style="border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0in 0in 0in"><p class="MsoNormal">',
      `<b>From:</b> Avery via the site &lt;${ALERTS}&gt; <br>`,
      "<b>Sent:</b> Monday, November 17, 2026 3:04 PM<br>",
      "<b>To:</b> Julian Perez &lt;julian@studio.example.com&gt;<br>",
      "<b>Subject:</b> New message on Avery's Wedding<o:p></o:p></p></div>",
      `<p class="MsoNormal">Avery replied on Avery's Wedding:<o:p></o:p></p>`,
      '<p class="MsoNormal">Reply to this email and it goes to Avery from the studio address, on the thread.<o:p></o:p></p>',
      "</div></body></html>",
    ].join("");
    // French Gmail: no attribution rule of its own, so the header is cut for
    // naming the alerts address above the quote.
    const french = [
      '<div dir="ltr">Parfait, samedi à 14 h.</div><br>',
      '<div class="gmail_quote"><div dir="ltr" class="gmail_attr">',
      `Le lun. 17 nov. 2026 à 15:04, ${sender} a écrit&nbsp;:<br></div>`,
      `${quote}</div>`,
    ].join("");
    for (const [html, reply] of [
      [gmail, "Saturday at 2 works."],
      [outlook, "Saturday at 2 works."],
      [french, "Parfait, samedi à 14 h."],
    ]) {
      const text = htmlText(html);
      expect(quotesAlert(text, ALERTS), reply).toBe(true);
      const body = stripQuoted(text, ALERTS);
      expect(body).toBe(reply);
      expect(quotesAlert(body, ALERTS), reply).toBe(false);
    }
  });
});

test.describe("embedded images", () => {
  const html = '<p>Hi</p><img src="cid:logo@e2e"><img src="cid:ii%5Fsig%40mail"><div style="background:url(cid:bg@e2e)"></div>';
  test("an image the HTML shows by its Content-ID is embedded; everything else is a file", () => {
    const cases: [{ contentType?: string | null; contentId?: string | null }, string | null, boolean][] = [
      [{ contentType: "image/png", contentId: "<logo@e2e>" }, html, true],
      [{ contentType: "image/png", contentId: "logo@e2e" }, html, true],
      [{ contentType: "image/png", contentId: "<LOGO@E2E>" }, '<img src="CID:logo@e2e">', true],
      [{ contentType: "image/gif", contentId: "<ii_sig@mail>" }, html, true],
      [{ contentType: "image/jpeg", contentId: "<bg@e2e>" }, html, true],
      // An iPhone photo marked inline, with no Content-ID.
      [{ contentType: "image/jpeg", contentId: null }, html, false],
      // A Content-ID no HTML names, a file that isn't an image, no HTML at all.
      [{ contentType: "image/png", contentId: "<other@e2e>" }, html, false],
      [{ contentType: "application/pdf", contentId: "<logo@e2e>" }, html, false],
      [{ contentType: "image/png", contentId: "<logo@e2e>" }, null, false],
    ];
    for (const [part, body, embedded] of cases) {
      expect(isEmbeddedImage(part, body), JSON.stringify(part)).toBe(embedded);
    }
  });
});

test.describe("how alerts name people", () => {
  test("the From is a quoted name that stays whole", () => {
    expect(siteFrom(alertFromName("Avery Example", false))).toBe(`"Avery Example via the site" <${ALERTS}>`);
    expect(siteFrom(alertFromName("Avery Example", true))).toBe(`"Avery Example (unverified) via the site" <${ALERTS}>`);
    for (const name of ["Avery (and Sam)", "Avery: Wedding", "avery@example.com", 'Avery "AJ" Lee', "Avery, Sam; & co.", "Avery\r\nBcc: x@evil.test"]) {
      const from = siteFrom(alertFromName(name, false));
      const parsed = addressParser(from);
      expect(parsed, from).toHaveLength(1);
      expect(parsed[0], from).toMatchObject({ address: ALERTS });
      expect(from).not.toMatch(/[\r\n\\]/);
      expect(parsed[0].name.endsWith(" via the site"), from).toBe(true);
    }
    expect(alertFromName("Avery (and Sam)", false)).toBe("Avery (and Sam) via the site");
    expect(alertFromName('Avery "AJ" Lee', false)).toBe("Avery AJ Lee via the site");
    expect(alertFromName("Avery\r\nBcc: x@evil.test", false)).toBe("Avery Bcc: x@evil.test via the site");
    // A long name is cut before the marker, never the marker.
    const long = "A".repeat(60);
    expect(alertFromName(long, true)).toBe(`${"A".repeat(48)} (unverified) via the site`);
  });

  test("names come from the record: the client's name or address, a photographer's name or address", () => {
    expect(alertSenderName({ email: CLIENT, name: " Avery Example " }, "client")).toBe("Avery Example");
    expect(alertSenderName({ email: "Avery.J@Example.com" }, "client")).toBe("avery.j");
    expect(alertSenderName({ email: "sam@shooters.example.com", name: "Sam Lee" }, "photographer")).toBe("Sam Lee");
    expect(alertSenderName({ email: "Riley@Shooters.example.com" }, "photographer")).toBe("riley@shooters.example.com");
    expect(clientFirst({ email: CLIENT, name: "Avery Example" })).toBe("Avery");
    expect(clientFirst({ email: "avery.j@example.com" })).toBe("avery.j");
    expect(clientFirst({ email: "avery.j@example.com", name: "   " })).toBe("avery.j");
  });

  test("the partner and a Cc person are named from the record", () => {
    expect(alertSenderName({ email: PARTNER, name: " Jordan Lane " }, "partner")).toBe("Jordan Lane");
    expect(alertSenderName({ email: "Jordan.L@Example.com" }, "partner")).toBe("jordan.l");
    // The Cc list holds addresses only: the address before "@".
    expect(alertSenderName({ email: PLANNER }, "cc")).toBe("planner");
    expect(alertSenderName({ email: PLANNER, name: "Pat Planner" }, "cc")).toBe("planner");
    expect(partnerFirst({ email: PARTNER, name: "Jordan Lane" })).toBe("Jordan");
    expect(partnerFirst({ email: "jordan.l@example.com" })).toBe("jordan.l");
  });

  test("who an email reaches, by name", () => {
    expect(peopleNames(PEOPLE, [CLIENT])).toBe("Avery");
    expect(peopleNames(PEOPLE, [PARTNER])).toBe("Jordan");
    expect(peopleNames(PEOPLE, [CLIENT, PARTNER])).toBe("Avery and Jordan");
    expect(peopleNames(PEOPLE, ["AVERY@example.com", PARTNER], [PLANNER])).toBe("Avery, Jordan and the Cc list");
    // Anyone not the couple in To isn't named; a partner saved as the client's own address is one name.
    expect(peopleNames(PEOPLE, [CLIENT, "events@venue.test"])).toBe("Avery");
    expect(peopleNames({ client: PEOPLE.client, partner: { email: CLIENT } }, [CLIENT])).toBe("Avery");
  });

  test("first names and thread labels", () => {
    expect(firstName("  Avery   Example ")).toBe("Avery");
    expect(firstName("Avery")).toBe("Avery");
    expect(firstName("")).toBeUndefined();
    expect(firstName("   ")).toBeUndefined();
    expect(firstName(undefined)).toBeUndefined();
    expect(threadLabel({ projectName: " Avery's Wedding ", clientName: "Avery" })).toBe("Avery's Wedding");
    expect(threadLabel({ clientName: "Avery Example" })).toBe("Avery Example");
    expect(threadLabel({})).toBe("your project");
  });
});

test.describe("held messages the owner can act on", () => {
  const now = new Date("2026-12-06T12:00:00Z");
  const held = {
    projectId: "p1",
    direction: "out" as const,
    kind: "relay" as const,
    status: "unverified" as const,
    attachments: [],
    sentAt: "2026-12-01T12:00:00Z",
  };

  test("Release: a held relay of his, files only within Resend's 30 days", () => {
    expect(canRelease(held, now, PEOPLE)).toBe(true);
    expect(canRelease(held, now, PEOPLE, "p1")).toBe(true);
    expect(canRelease(held, now, PEOPLE, "p2")).toBe(false);
    const files = { ...held, attachments: [{ filename: "a.pdf" }] };
    expect(canRelease({ ...files, sentAt: "2026-11-07T12:00:00Z" }, now, PEOPLE)).toBe(true);
    expect(canRelease({ ...files, sentAt: "2026-11-05T12:00:00Z" }, now, PEOPLE)).toBe(false);
    // Old held relays with no files stay releasable.
    expect(canRelease({ ...held, sentAt: "2026-01-01T12:00:00Z" }, now, PEOPLE)).toBe(true);
    expect(canRelease({ ...held, status: "failed" }, now, PEOPLE)).toBe(false);
    expect(canRelease({ ...held, kind: "imported" }, now, PEOPLE)).toBe(false);
    expect(canRelease({ ...held, direction: "in" }, now, PEOPLE)).toBe(false);
  });

  test("Release goes only to the people it was held for who are still on the project at that address", () => {
    const venue = "events@venue.test";
    // Held To the client and the partner, Cc the list: all still there.
    const both = { ...held, toAddr: `${CLIENT}, ${PARTNER}`, ccAddr: PLANNER };
    expect(releaseTarget(both, PEOPLE)).toEqual({ to: [CLIENT, PARTNER], cc: [PLANNER], notTo: [] });
    // The partner taken off since: the client alone, and the old address named.
    const noPartner = { client: PEOPLE.client, cc: [PLANNER] };
    expect(releaseTarget(both, noPartner)).toEqual({ to: [CLIENT], cc: [PLANNER], notTo: [PARTNER] });
    // Held To the partner, Cc the list, after the partner was taken off: nothing goes, the list included.
    const toPartner = { ...held, toAddr: PARTNER, ccAddr: PLANNER };
    expect(releaseTarget(toPartner, noPartner)).toEqual({ to: [], cc: [], notTo: [PARTNER] });
    expect(canRelease(toPartner, now, noPartner)).toBe(false);
    // A client email changed since: the old one is nobody's.
    const moved = { client: { email: "avery.new@example.com", name: "Avery Example" }, partner: PEOPLE.partner, cc: [PLANNER] };
    expect(releaseTarget(both, moved)).toEqual({ to: [PARTNER], cc: [PLANNER], notTo: [CLIENT] });
    const clientOnly = { ...held, toAddr: CLIENT };
    expect(releaseTarget(clientOnly, moved).to).toEqual([]);
    expect(canRelease(clientOnly, now, moved)).toBe(false);
    // No To recorded (the client had no address when it was held): the client.
    const noTo = { ...held, toAddr: undefined };
    expect(releaseTarget(noTo, PEOPLE)).toEqual({ to: [CLIENT], cc: [], notTo: [] });
    expect(releaseTarget(noTo, { client: { email: "" } }).to).toEqual([]);
    // A hold for others from before: the client's current address only, as its detail promised.
    const legacy = {
      ...held,
      toAddr: CLIENT,
      ccAddr: venue,
      statusDetail: `It also went to ${venue}, so it wasn't sent to Avery. ${ALERT_FRAGMENTS.releaseSends}Avery only.`,
    };
    expect(releaseTarget(legacy, PEOPLE)).toEqual({ to: [CLIENT], cc: [], notTo: [] });
    expect(releaseTarget(legacy, moved)).toEqual({ to: ["avery.new@example.com"], cc: [], notTo: [] });
    expect(canRelease(legacy, now, { client: { email: "" } })).toBe(false);
    // Thread addresses and the studio's own are never named.
    const copied = { ...held, toAddr: CLIENT, ccAddr: `${REPLY}, ${JULIAN}, ${venue}` };
    expect(releaseTarget(copied, PEOPLE, [JULIAN]).notTo).toEqual([venue]);
  });

  test("Confirm: a held reply or julian@ mail from the client or a photographer that named one sender", () => {
    const reply = { direction: "in" as const, kind: "reply" as const, status: "unverified" as const, fromAddr: `Avery <${CLIENT}>`, singleSender: true };
    expect(canConfirm(reply, PEOPLE)).toBe(true);
    expect(canConfirm({ ...reply, fromAddr: "Sam Lee <SAM@shooters.example.com>" }, PEOPLE)).toBe(true);
    expect(canConfirm({ ...reply, fromAddr: "riley@shooters.example.com" }, PEOPLE)).toBe(true);
    // A two-mailbox From, or a reply filed before the column existed.
    expect(canConfirm({ ...reply, singleSender: false }, PEOPLE)).toBe(false);
    expect(canConfirm({ ...reply, singleSender: undefined }, PEOPLE)).toBe(false);
    // Mail to julian@ filed by the Worker is always one sender.
    expect(canConfirm({ ...reply, kind: "direct", singleSender: undefined }, PEOPLE)).toBe(true);
    // A stranger, an out row, a received or dropped one, another kind.
    expect(canConfirm({ ...reply, fromAddr: "stranger@evil.test" }, PEOPLE)).toBe(false);
    expect(canConfirm({ ...reply, direction: "out" }, PEOPLE)).toBe(false);
    expect(canConfirm({ ...reply, status: "received" }, PEOPLE)).toBe(false);
    expect(canConfirm({ ...reply, status: "dropped" }, PEOPLE)).toBe(false);
    expect(canConfirm({ ...reply, kind: "imported" }, PEOPLE)).toBe(false);
    expect(canConfirm({ ...reply, fromAddr: undefined }, PEOPLE)).toBe(false);
    expect(canConfirm({ ...reply, fromAddr: " " }, { client: { email: "" }, photographers: [] })).toBe(false);
  });

  test("Confirm: the partner and a Cc person too, never a row held as a stranger's", () => {
    const reply = { direction: "in" as const, kind: "reply" as const, status: "unverified" as const, singleSender: true };
    expect(canConfirm({ ...reply, fromAddr: `Jordan <${PARTNER}>` }, PEOPLE)).toBe(true);
    expect(canConfirm({ ...reply, fromAddr: PLANNER.toUpperCase() }, PEOPLE)).toBe(true);
    // A stranger's row whose address later joined the project: its From
    // fields were never counted, whatever single_sender says.
    expect(canConfirm({ ...reply, fromAddr: PARTNER, statusDetail: STRANGER_DETAIL }, PEOPLE)).toBe(false);
    expect(canConfirm({ ...reply, kind: "direct", fromAddr: PLANNER, statusDetail: STRANGER_DETAIL }, PEOPLE)).toBe(false);
    // Taken off since: nobody's.
    expect(canConfirm({ ...reply, fromAddr: PARTNER }, { ...PEOPLE, partner: undefined })).toBe(false);
  });

  test("Confirm: a repeat inquiry held for coming without the project's link, from the couple", () => {
    const inquiry = {
      direction: "in" as const,
      kind: "inquiry" as const,
      status: "unverified" as const,
      fromAddr: CLIENT,
      statusDetail: KEYLESS_INQUIRY_DETAIL,
    };
    expect(CONFIRMABLE_KINDS).toEqual(["reply", "direct", "inquiry"]);
    // The form's one email: the single-sender rule is the reply's alone.
    expect(canConfirm(inquiry, PEOPLE)).toBe(true);
    expect(canConfirm({ ...inquiry, singleSender: false }, PEOPLE)).toBe(true);
    expect(canConfirm({ ...inquiry, fromAddr: PARTNER.toUpperCase() }, PEOPLE)).toBe(true);
    expect(canConfirm({ ...inquiry, kind: "reply" }, PEOPLE)).toBe(false);
    // Received already (sent with the link, or confirmed), going out, a portal
    // post, or from nobody on the project now.
    expect(canConfirm({ ...inquiry, status: "received" }, PEOPLE)).toBe(false);
    expect(canConfirm({ ...inquiry, direction: "out" }, PEOPLE)).toBe(false);
    expect(canConfirm({ ...inquiry, kind: "portal" }, PEOPLE)).toBe(false);
    expect(canConfirm({ ...inquiry, fromAddr: "stranger@evil.test" }, PEOPLE)).toBe(false);
    expect(canConfirm({ ...inquiry, fromAddr: PARTNER }, { ...PEOPLE, partner: undefined })).toBe(false);
  });

  test("filed mail the client was copied on is theirs to see", () => {
    const filed = { direction: "out" as const, channel: "email" as const, kind: "imported" as const, status: "sent" as const };
    expect(visibleToClient({ ...filed, toAddr: "events@venue.test", ccAddr: `Avery <${CLIENT}>` }, PEOPLE)).toBe(true);
    expect(visibleToClient({ ...filed, toAddr: "events@venue.test", ccAddr: "planner@events.test" }, PEOPLE)).toBe(false);
    expect(visibleToClient({ ...filed, toAddr: "events@venue.test" }, PEOPLE)).toBe(false);
  });
});

test.describe("what the couple sees and what counts as the conversation", () => {
  const received = { direction: "in" as const, channel: "email" as const, kind: "reply" as const, status: "received" as const };
  const filed = { direction: "out" as const, channel: "email" as const, kind: "imported" as const, status: "sent" as const };

  test("the partner's writing is the couple's; a Cc person's shows only when the couple was on it", () => {
    expect(visibleToClient({ ...received, fromAddr: `Jordan Lane <${PARTNER}>`, toAddr: REPLY }, PEOPLE)).toBe(true);
    expect(visibleToClient({ ...received, fromAddr: PLANNER, toAddr: REPLY, ccAddr: CLIENT }, PEOPLE)).toBe(true);
    expect(visibleToClient({ ...received, fromAddr: PLANNER, toAddr: REPLY, ccAddr: PARTNER }, PEOPLE)).toBe(true);
    expect(visibleToClient({ ...received, fromAddr: PLANNER, toAddr: REPLY }, PEOPLE)).toBe(false);
    // Anyone not on the list stays hidden, even with the couple copied.
    expect(visibleToClient({ ...received, fromAddr: "vendor@vendors.test", ccAddr: CLIENT }, PEOPLE)).toBe(false);
    // A second photographer's mail stays the owner's.
    expect(visibleToClient({ ...received, fromAddr: "sam@shooters.example.com", ccAddr: CLIENT }, PEOPLE)).toBe(false);
    // A portal post is read by its poster: a partner taken off is nobody's.
    const post = { ...received, channel: "portal" as const, kind: "portal" as const, fromAddr: PARTNER };
    expect(visibleToClient(post, PEOPLE)).toBe(true);
    expect(visibleToClient(post, { client: PEOPLE.client, cc: [PLANNER] })).toBe(false);
    // The conversation: the partner's reply counts, a Cc person's never does.
    expect(isConversation({ ...received, fromAddr: PARTNER }, PEOPLE)).toBe(true);
    expect(isConversation({ ...received, fromAddr: PLANNER, ccAddr: CLIENT }, PEOPLE)).toBe(false);
  });

  // An emailed inquiry's founding row: the email that started the project,
  // under the project's own mail key for it. The couple sees it as theirs,
  // but it's the inquiry, not them writing.
  test("an emailed inquiry's founding row shows as the client's but isn't them writing; with no founding key no row is one", () => {
    const project = "11111111-2222-4333-8444-555555555555";
    const key = mailKey(project, "0123456789abcdef0123456789abcdef");
    const withKey = { ...PEOPLE, foundingKey: key };
    const founding = { ...received, kind: "direct" as const, fromAddr: `Avery Example <${CLIENT}>`, idempotencyKey: key };
    expect(isFoundingRow(founding, withKey)).toBe(true);
    expect(isConversation(founding, withKey)).toBe(false);
    expect(visibleToClient(founding, withKey)).toBe(true);
    // Their next email, under its own key or none, is them writing.
    const next = { ...founding, idempotencyKey: mailKey(project, "fedcba9876543210fedcba9876543210") };
    expect(isFoundingRow(next, withKey)).toBe(false);
    expect(isConversation(next, withKey)).toBe(true);
    expect(isConversation({ ...founding, idempotencyKey: undefined }, withKey)).toBe(true);
    // With no founding key (a form inquiry, an older project) no row is one,
    // and a portal post counts either way.
    expect(isFoundingRow(founding, PEOPLE)).toBe(false);
    expect(isFoundingRow({}, PEOPLE)).toBe(false);
    expect(isFoundingRow({ idempotencyKey: "" }, { ...PEOPLE, foundingKey: "" })).toBe(false);
    expect(isConversation(founding, PEOPLE)).toBe(true);
    const post = { ...received, channel: "portal" as const, kind: "portal" as const, fromAddr: CLIENT };
    expect(isConversation(post, PEOPLE)).toBe(true);
    expect(isConversation(post, withKey)).toBe(true);
    // The key comes from the record: its id and the email it was started from.
    expect(projectPeople({ id: project, email: CLIENT, sourceMailId: "0123456789abcdef0123456789abcdef" }).foundingKey).toBe(key);
    expect(projectPeople({ id: project, email: CLIENT })).not.toHaveProperty("foundingKey");
    expect(projectPeople({ id: project, email: CLIENT, sourceMailId: "" })).not.toHaveProperty("foundingKey");
    expect(projectPeople({ email: CLIENT, sourceMailId: "0123456789abcdef0123456789abcdef" })).not.toHaveProperty("foundingKey");
  });

  test("the client's answer to a people notice stays out of the partner's portal", () => {
    const notice = { direction: "out" as const, kind: "update" as const, messageId: "<notice@site.test>", subject: `I added ${PARTNER} to your wedding` };
    const other = { direction: "out" as const, kind: "compose" as const, messageId: "c@site.test", subject: "Your proposal" };
    const notices = peopleNotices([notice, other]);
    expect(notices).toEqual({ ids: ["notice@site.test"], subjects: [`i added ${PARTNER} to your wedding`] });
    const partner = { as: "partner" as const, notices };
    const answer = { ...received, fromAddr: CLIENT, inReplyTo: "<notice@site.test>", subject: `Re: I added ${PARTNER} to your wedding` };
    // The client's own portal, the thread and the conversation keep it.
    expect(visibleToClient(answer, PEOPLE)).toBe(true);
    expect(isConversation(answer, PEOPLE)).toBe(true);
    // The partner's portal doesn't, matched by In-Reply-To or by subject.
    expect(visibleToClient(answer, PEOPLE, partner)).toBe(false);
    expect(visibleToClient({ ...answer, inReplyTo: undefined }, PEOPLE, partner)).toBe(false);
    expect(visibleToClient({ ...answer, subject: "Quick question" }, PEOPLE, partner)).toBe(false);
    // The client's other mail, and the partner's own answer, stay.
    expect(visibleToClient({ ...answer, inReplyTo: "<c@site.test>", subject: "Re: Your proposal" }, PEOPLE, partner)).toBe(true);
    expect(visibleToClient({ ...answer, fromAddr: PARTNER }, PEOPLE, partner)).toBe(true);
  });

  test("Julian's mail filed from Gmail shows and counts only when it named the client or the partner", () => {
    expect(FILED_OUT_KINDS).toEqual(["imported", "gmail"]);
    const toVenue = { ...filed, toAddr: "events@venue.test" };
    expect(visibleToClient({ ...toVenue, ccAddr: `Jordan <${PARTNER}>` }, PEOPLE)).toBe(true);
    expect(wentOutWritten({ ...toVenue, ccAddr: PARTNER }, PEOPLE)).toBe(true);
    expect(isConversation({ ...toVenue, ccAddr: PARTNER }, PEOPLE)).toBe(true);
    expect(wentOutWritten(toVenue, PEOPLE)).toBe(false);
    expect(isConversation(toVenue, PEOPLE)).toBe(false);
    // With no recipient recorded it doesn't count.
    expect(wentOutWritten(filed, PEOPLE)).toBe(false);
    // Template detection only asks whether it went.
    expect(wentOut(toVenue)).toBe(true);
    expect(wentOut({ ...toVenue, status: "failed" })).toBe(false);
    // Every other written kind counts once it went.
    expect(wentOutWritten({ ...filed, kind: "compose" }, PEOPLE)).toBe(true);
    expect(wentOutWritten({ ...filed, kind: "relay", toAddr: PARTNER }, PEOPLE)).toBe(true);
  });

  test("Julian's mail sent from Gmail counts when it reached the client or the partner, and never shows to them", () => {
    const gmail = { ...filed, kind: "gmail" as const, status: "delivered" as const };
    // Its recipients are all in To, To, Cc and Bcc alike.
    const toCouple = { ...gmail, toAddr: `events@venue.test, ${PARTNER}` };
    expect(wentOutWritten(toCouple, PEOPLE)).toBe(true);
    expect(isConversation(toCouple, PEOPLE)).toBe(true);
    expect(visibleToClient(toCouple, PEOPLE)).toBe(false);
    // To a Cc person or a venue alone, it went but doesn't count.
    expect(wentOutWritten({ ...gmail, toAddr: PLANNER }, PEOPLE)).toBe(false);
    expect(isConversation({ ...gmail, toAddr: "events@venue.test" }, PEOPLE)).toBe(false);
    expect(wentOut(gmail)).toBe(true);
    // An automatic one, kept dropped, never counts.
    expect(wentOutWritten({ ...gmail, status: "dropped", toAddr: CLIENT }, PEOPLE)).toBe(false);
  });

  test("an address is matched whole, in any case, among the named", () => {
    const ann = { client: { email: "ann@x.com" } };
    expect(reachedCouple({ toAddr: '"Smith, Ann" <ANN@x.com>; b@y.com' }, ann)).toBe(true);
    expect(reachedCouple({ toAddr: "joann@x.com" }, ann)).toBe(false);
    expect(reachedCouple({ toAddr: "Riverside Venue <events@venue.test>" }, ann)).toBe(false);
  });
});

// A booking's sessions are one conversation: the thread holds every session's
// rows and a RowPeople judges each by its own session's people, while whose
// mailbox an id is in, and who is the client, read the asked session (the one
// a send goes from). The rows above, with one people object, read as before.
test.describe("across a booking", () => {
  const WEDDING = "wedding-session";
  const ENGAGEMENT = "engagement-session";
  const FOUNDING = "mail-founding-engagement";
  const PAIR = { client: PEOPLE.client, partner: PEOPLE.partner, photographers: [] };
  // The planner is on the wedding's Cc list alone, and the engagement began
  // as an emailed inquiry.
  const wedding: ThreadPeople = { ...PAIR, cc: [PLANNER] };
  const engagement: ThreadPeople & { foundingKey: string } = { ...PAIR, cc: [], foundingKey: FOUNDING };
  const onWedding = peopleBySession<ThreadPeople>(WEDDING, wedding, new Map([[ENGAGEMENT, engagement]]));
  const onEngagement = peopleBySession<ThreadPeople>(ENGAGEMENT, engagement, new Map([[WEDDING, wedding]]));
  const on = (projectId: string, minute: number, m: Partial<ThreadRow>) => row(minute, { projectId, ...m });
  const theirs = { ...fromAvery, status: "received" as const };

  // Edge row: "threadSubject over two sessions' rows".
  test("one subject for the booking: its first, moved for both by a New-subject Compose on either", () => {
    const rows = [
      on(ENGAGEMENT, 1, { subject: "Your engagement proposal" }),
      on(WEDDING, 2, { kind: "relay", subject: "Your wedding proposal" }),
      on(WEDDING, 3, { ...theirs, subject: "Re: Your wedding proposal" }),
    ];
    for (const people of [onWedding, onEngagement]) expect(threadSubject(rows, people)).toBe("Your engagement proposal");
    for (const session of [WEDDING, ENGAGEMENT]) {
      const moved = [...rows, on(session, 4, { subject: "Timeline for May" })];
      for (const people of [onWedding, onEngagement]) expect(threadSubject(moved, people), session).toBe("Timeline for May");
    }
  });

  // Edge row: "A Cc person on one session writing on another".
  test("a Cc person on one session is a stranger on another", () => {
    const planner = {
      direction: "in" as const,
      kind: "direct" as const,
      status: "received" as const,
      fromAddr: PLANNER,
      toAddr: JULIAN,
      ccAddr: CLIENT,
    };
    const here = on(WEDDING, 1, { ...planner, subject: "Flowers", messageId: "w@plans.test" });
    const there = on(ENGAGEMENT, 2, { ...planner, subject: "Park permit", messageId: "e@plans.test" });
    for (const people of [onWedding, onEngagement]) {
      expect(visibleToClient(here, people)).toBe(true);
      expect(visibleToClient(there, people)).toBe(false);
      expect(threadIds([here, there], { to: "client" }, people)).toEqual(["w@plans.test"]);
      expect(threadIds([here, there], { to: "owner" }, people)).toEqual(["w@plans.test"]);
    }
    const held = { ...there, kind: "reply" as const, status: "unverified" as const, singleSender: true };
    expect(canConfirm(held, onWedding)).toBe(false);
    expect(canConfirm({ ...held, projectId: WEDDING }, onWedding)).toBe(true);
    // One people object, the wedding's, would have taken it for hers.
    expect(visibleToClient(there, wedding)).toBe(true);
  });

  // Edge row: "The second session's emailed inquiry, read with the first".
  test("each session's founding row is its own: another session's inquiry isn't the client writing", () => {
    const founding = on(ENGAGEMENT, 2, {
      ...theirs,
      kind: "direct",
      subject: "Engagement photos?",
      idempotencyKey: FOUNDING,
    });
    for (const people of [onWedding, onEngagement]) {
      expect(isFoundingRow(founding, people)).toBe(true);
      expect(isConversation(founding, people)).toBe(false);
      expect(summaryRow(founding, people)).toBe(false);
    }
    expect(isConversation(founding, wedding)).toBe(true);
  });

  // Edge row: "threadReferences for a send on one session when the client
  // last wrote on another".
  test("a send answers what the client wrote on another session, with at most 10 ids across both", () => {
    const rows = [
      ...[1, 2, 3, 4, 5, 6].flatMap((i) => [
        on(WEDDING, i * 2, { messageId: `w${i}@site.test` }),
        on(ENGAGEMENT, i * 2 + 1, { messageId: `e${i}@site.test` }),
      ]),
      on(ENGAGEMENT, 30, { ...theirs, messageId: "latest@client.test", ownerMessageId: "alert@site.test" }),
    ];
    const refs = threadReferences(rows, { to: "client" }, onWedding);
    expect(refs.inReplyTo).toBe("latest@client.test");
    expect(refs.references).toHaveLength(10);
    expect(refs.references[0]).toBe("w1@site.test");
    expect(refs.references.at(-1)).toBe("latest@client.test");
    expect(refs.references).toEqual(expect.arrayContaining(["w6@site.test", "e6@site.test", "alert@site.test"]));
    // Julian's alert names his ids from both sessions too.
    const alert = threadReferences(rows, { to: "owner", senderId: "next@client.test" }, onWedding);
    expect(alert.inReplyTo).toBe("alert@site.test");
    expect(alert.references).toEqual(expect.arrayContaining(["w6@site.test", "e6@site.test"]));
    expect(alert.references).toHaveLength(10);
  });

  // Edge row: "With a Cc, a row from the client's own mailbox on either
  // session".
  test("with a Cc, the client's own ids from either session stay out", () => {
    const rows = [
      on(WEDDING, 1, { messageId: "w@site.test" }),
      on(ENGAGEMENT, 2, { ...theirs, messageId: "e-reply@client.test", ownerMessageId: "e-alert@site.test" }),
      on(ENGAGEMENT, 3, { messageId: "e@site.test" }),
      on(WEDDING, 4, { ...theirs, kind: "direct", messageId: "w-mail@client.test" }),
    ];
    const refs = threadReferences(rows, { to: "client", cc: true }, onWedding);
    const ids = [refs.inReplyTo, ...refs.references];
    expect(ids).not.toContain("e-reply@client.test");
    expect(ids).not.toContain("w-mail@client.test");
    expect(refs.references).toEqual(expect.arrayContaining(["w@site.test", "e-alert@site.test", "e@site.test"]));
    expect(threadReferences(rows, { to: "client" }, onWedding).inReplyTo).toBe("w-mail@client.test");
  });

  // Edge row: "Swapped roles (A's client is B's partner): a send on A after
  // the person wrote on B".
  test("swapped roles: In-Reply-To is judged by the sending session's client", () => {
    const AVERY: ThreadPeople = { client: { email: CLIENT }, partner: { email: PARTNER }, photographers: [] };
    const JORDAN: ThreadPeople = { client: { email: PARTNER }, partner: { email: CLIENT }, photographers: [] };
    const fromA = peopleBySession<ThreadPeople>("a", AVERY, new Map([["b", JORDAN]]));
    const fromB = peopleBySession<ThreadPeople>("b", JORDAN, new Map([["a", AVERY]]));
    const rows = [
      on("b", 1, { toAddr: PARTNER, messageId: "c@site.test" }),
      on("b", 2, { ...theirs, toAddr: REPLY, messageId: "avery@client.test" }),
      on("b", 3, {
        direction: "in",
        kind: "reply",
        status: "received",
        fromAddr: PARTNER,
        toAddr: REPLY,
        messageId: "jordan@partner.test",
      }),
    ];
    expect(threadReferences(rows, { to: "client" }, fromA).inReplyTo).toBe("avery@client.test");
    expect(threadReferences(rows, { to: "client" }, fromB).inReplyTo).toBe("jordan@partner.test");
  });

  // The partner's portal matches a notice's answer by who the notice went to,
  // whichever role the writer has on the session the answer landed on.
  test("swapped roles: an answer to a notice stays out of the other one's portal", () => {
    const AVERY: ThreadPeople = { client: { email: CLIENT }, partner: { email: PARTNER }, photographers: [] };
    const notices = peopleNotices([
      { direction: "out", kind: "update", messageId: "<n@site.test>", subject: "I added you", toAddr: PARTNER },
    ]);
    expect(notices.to).toEqual([PARTNER]);
    const answer = {
      direction: "in" as const,
      channel: "email" as const,
      kind: "reply" as const,
      status: "received" as const,
      fromAddr: PARTNER,
      inReplyTo: "<n@site.test>",
    };
    // Read where the writer is the partner: the client doesn't see it, the
    // writer does.
    expect(visibleToClient(answer, AVERY, { as: "client", notices })).toBe(false);
    expect(visibleToClient(answer, AVERY, { as: "partner", notices })).toBe(true);
  });

  // Edge row: "heldNewest with a held email on A, before and after Julian
  // writes on B".
  test("a held email stays its own session's: nothing on another ends the wait, and it's held nowhere else", () => {
    const held = on(WEDDING, 2, { ...fromAvery, status: "unverified", singleSender: true });
    const before = [on(WEDDING, 1, {}), held];
    const after = [...before, on(ENGAGEMENT, 3, {}), on(ENGAGEMENT, 4, theirs)];
    for (const rows of [before, after]) {
      expect(heldNewest(rows, onWedding)?.id).toBe(held.id);
      expect(heldNewest(rows, onEngagement)).toBeUndefined();
    }
    expect(heldFromClient(held, onEngagement)).toBe(true);
    // One people object over the same rows would have ended the wait.
    expect(heldNewest(after, wedding)).toBeUndefined();
  });
});
