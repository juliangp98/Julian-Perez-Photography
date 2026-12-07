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
  messageIds,
  quotesAlert,
  senderVerdict,
  singleSender,
  storedFrom,
  stripQuoted,
  stripSubjectPrefixes,
  SUBJECT_PREFIX,
} from "../../src/lib/email/inbound";
import { alertsAddress, ownerAddresses, siteFrom, studioAddresses } from "../../src/lib/email/email-helpers";
import {
  alertFromName,
  alertSenderName,
  clientFirst,
  lateIdRow,
  threadHeaders,
  threadIds,
  threadReferences,
  threadSubject,
  type ThreadPeople,
  type ThreadRow,
} from "../../src/lib/email/thread-mail";
import { canConfirm, canRelease, visibleToClient } from "../../src/lib/message-visibility";
import { firstName, threadLabel } from "../../src/lib/project-name";

// The pure rules behind one conversation per project, in the client's mailbox
// and the owner's Gmail (src/lib/email/thread-mail.ts and the helpers it
// reads): who a From line names, which ids each mailbox holds, the headers and
// subject a thread email carries, how an alert names its sender, and which
// held messages can be released or confirmed. No browser, no server.

const ALERTS = "noreply@studio.example.com";
const CLIENT = "avery@example.com";
const PEOPLE: ThreadPeople = {
  client: { email: CLIENT, name: "Avery Example" },
  photographers: [{ email: "sam@shooters.example.com", name: "Sam Lee" }, { email: "riley@shooters.example.com" }],
};

const saved: Record<string, string | undefined> = {};
test.beforeAll(() => {
  for (const key of ["RESEND_FROM", "ADMIN_EMAIL", "INQUIRY_TO"]) saved[key] = process.env[key];
  process.env.RESEND_FROM = "Julian Perez <julian@studio.example.com>";
  process.env.ADMIN_EMAIL = "Admin@Example.com, julian@personal.example.com";
  process.env.INQUIRY_TO = "owner@example.com";
});
test.afterAll(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

// A thread row, oldest first by the minute given.
let seq = 0;
function row(minute: number, m: Partial<ThreadRow>): ThreadRow {
  const at = new Date(Date.UTC(2026, 10, 1, 12, minute)).toISOString();
  return {
    id: `row-${++seq}`,
    direction: "out",
    channel: "email",
    kind: "compose",
    status: "sent",
    sentAt: at,
    createdAt: at,
    ...m,
  };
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
    // Decoded, an address can stand before the comment an encoded "(" opens,
    // which swallows the one the line ends with: only the decoded reading
    // finds it.
    const swallowed = "=?utf-8?q?x_=40evil.test_=28?= <client@example.com>";
    expect(addressOf(swallowed)).toBe(envelope);
    expect(singleSender(swallowed, envelope)).toBe(false);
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

test.describe("the late id", () => {
  test("only the newest client-visible row, when it's a site send that went out without its id", () => {
    const late = row(3, { kind: "relay", resendId: "re_1" });
    expect(lateIdRow([row(1, { messageId: "c1@site.test" }), late], PEOPLE)).toBe(late);
    expect(lateIdRow([late, row(4, { ...fromAvery, status: "received", messageId: "r@client.test" })], PEOPLE)).toBeUndefined();
    expect(lateIdRow([row(1, { kind: "compose", resendId: "re_2", messageId: "c@site.test" })], PEOPLE)).toBeUndefined();
    expect(lateIdRow([row(1, { kind: "compose" })], PEOPLE)).toBeUndefined();
    // A held relay isn't the client's: the row before it is the newest they see.
    const confirmation = row(1, { kind: "confirmation", resendId: "re_3" });
    expect(lateIdRow([confirmation, row(2, { kind: "relay", status: "unverified", resendId: "in_1" })], PEOPLE)).toBe(confirmation);
    expect(lateIdRow([row(1, { kind: "compose", status: "bounced", resendId: "re_4" })], PEOPLE)).toBeUndefined();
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
    expect(canRelease(held, now)).toBe(true);
    expect(canRelease(held, now, "p1")).toBe(true);
    expect(canRelease(held, now, "p2")).toBe(false);
    const files = { ...held, attachments: [{ filename: "a.pdf" }] };
    expect(canRelease({ ...files, sentAt: "2026-11-07T12:00:00Z" }, now)).toBe(true);
    expect(canRelease({ ...files, sentAt: "2026-11-05T12:00:00Z" }, now)).toBe(false);
    // Old held relays with no files stay releasable.
    expect(canRelease({ ...held, sentAt: "2026-01-01T12:00:00Z" }, now)).toBe(true);
    expect(canRelease({ ...held, status: "failed" }, now)).toBe(false);
    expect(canRelease({ ...held, kind: "imported" }, now)).toBe(false);
    expect(canRelease({ ...held, direction: "in" }, now)).toBe(false);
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

  test("filed mail the client was copied on is theirs to see", () => {
    const filed = { direction: "out" as const, channel: "email" as const, kind: "imported" as const, status: "sent" as const };
    expect(visibleToClient({ ...filed, toAddr: "events@venue.test", ccAddr: `Avery <${CLIENT}>` }, CLIENT)).toBe(true);
    expect(visibleToClient({ ...filed, toAddr: "events@venue.test", ccAddr: "planner@events.test" }, CLIENT)).toBe(false);
    expect(visibleToClient({ ...filed, toAddr: "events@venue.test" }, CLIENT)).toBe(false);
  });
});
