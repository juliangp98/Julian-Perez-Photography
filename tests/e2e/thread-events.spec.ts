import { test, expect } from "@playwright/test";
import type { ThreadPeople } from "../../src/lib/email/thread-mail";
import {
  canRelease,
  heldNewest,
  inShow,
  messageBody,
  needsAttention,
  peopleBySession,
  RECEIVED_FILES_DAYS,
  RELEASED_DETAIL,
  replyTarget,
  SNIPPET_CHARS,
  snippetOf,
  STRANGER_DETAIL,
  summaryRow,
  type VisibilityPeople,
} from "../../src/lib/message-visibility";
import { SHOW_KEYS, SHOW_LABELS, type ShowKey } from "../../src/lib/admin-tabs";
import type { ClientMessage } from "../../src/lib/messages";
import {
  asCoupleOf,
  bookingEvents,
  mergedThreadItems,
  threadEvents,
  threadItems,
  type ThreadEvent,
  type ThreadEventsRecord,
  type ThreadItem,
} from "../../src/lib/thread-events";

// The pure rules behind the Messages tab (src/lib/thread-events.ts and
// src/lib/message-visibility.ts): the events among the messages and how
// each reader reads them, the order of the thread, which rows need the
// owner, what each filter shows, the rows the thread summary reads, a row's
// one-line snippet, and which message a reply answers. No browser, no
// server.

const PROJECT = "0f0e3c1a-1111-4222-8333-444455556666";
const CLIENT = "avery@example.com";
const PARTNER = "sam@example.com";
const PLANNER = "planner@plans.example.test";
const STRANGER = "someone@elsewhere.example.test";
const PEOPLE: ThreadPeople = {
  client: { email: CLIENT, name: "Avery Example" },
  partner: { email: PARTNER, name: "Sam Lane" },
  cc: [PLANNER],
  photographers: [],
};
const FOUNDING_KEY = "mail-founding-key";
const WITH_FOUNDING: VisibilityPeople = { ...PEOPLE, foundingKey: FOUNDING_KEY };

// A message on the project, sent at the ISO time given: by default Julian's
// email to the client, sent.
let seq = 0;
function msg(at: string, m: Partial<ClientMessage> = {}): ClientMessage {
  return {
    id: `m-${++seq}`,
    projectId: PROJECT,
    direction: "out",
    channel: "email",
    kind: "compose",
    status: "sent",
    toAddr: CLIENT,
    bodyText: "Julian's words.",
    attachments: [],
    sentAt: at,
    ...m,
  };
}
const fromAvery = (at: string, m: Partial<ClientMessage> = {}) =>
  msg(at, { direction: "in", kind: "reply", status: "received", fromAddr: `Avery <${CLIENT}>`, bodyText: "Avery's words.", ...m });
const fromSam = (at: string, m: Partial<ClientMessage> = {}) =>
  msg(at, { direction: "in", kind: "reply", status: "received", fromAddr: `Sam <${PARTNER}>`, bodyText: "Sam's words.", ...m });

// Each item as a line: a message by its id, an event by its text.
const lines = (items: ThreadItem[]) => items.map((i) => (i.type === "message" ? `message ${i.message.id}` : i.event.text));
const texts = (events: ThreadEvent[]) => events.map((e) => e.text);

const COUPLE = { email: CLIENT, clientName: "Avery Example", partnerEmail: PARTNER, partnerName: "Sam Lane" };

test.describe("events on the thread", () => {
  test("the owner reads each kind of event, oldest first, and among the messages newest first", () => {
    const record: ThreadEventsRecord = {
      ...COUPLE,
      documents: [
        { id: "proposal", label: "Proposal", type: "proposal", uploadedBy: "julian", uploadedAt: "2026-11-19T15:00:00.000Z" },
        {
          id: "venue-map",
          label: "Venue map",
          type: "other",
          uploadedBy: "client",
          uploadedAs: "client",
          uploadedAt: "2026-11-21T15:00:00.000Z",
        },
        {
          id: "invoice",
          label: "Retainer invoice",
          type: "invoice",
          uploadedBy: "julian",
          uploadedAt: "2026-11-18T13:00:00.000Z",
          paidAt: "2026-11-22",
        },
      ],
      questionnaireAt: "2026-11-28T15:00:00.000Z",
      statusHistory: [
        { status: "new-inquiry", changedAt: "2026-11-17T12:00:00.000Z" },
        { status: "new-inquiry", note: "Called them.", kind: "note", changedAt: "2026-11-20T12:00:00.000Z" },
        { status: "booked", changedAt: "2026-11-23T15:00:00.000Z" },
      ],
    };
    const events = threadEvents(record, "owner");
    expect(texts(events)).toEqual([
      "Shared: Retainer invoice",
      "Shared: Proposal",
      "Avery uploaded Venue map",
      "Invoice paid: Retainer invoice",
      "Moved to Booked",
      "Questionnaire answers came in",
    ]);
    // Ids are stable and unique.
    expect(events.map((e) => e.id)).toEqual(["doc-invoice", "doc-proposal", "doc-venue-map", "paid-invoice", "move-0", "answers"]);

    const first = fromAvery("2026-11-17T12:00:00.000Z");
    const answer = msg("2026-11-25T15:00:00.000Z");
    const latest = fromAvery("2026-12-03T15:00:00.000Z");
    expect(lines(threadItems([first, answer, latest], events))).toEqual([
      `message ${latest.id}`,
      "Questionnaire answers came in",
      `message ${answer.id}`,
      "Moved to Booked",
      "Invoice paid: Retainer invoice",
      "Avery uploaded Venue map",
      "Shared: Proposal",
      "Shared: Retainer invoice",
      `message ${first.id}`,
    ]);
  });

  test("the client reads the same project in their own words, with no stage move and no notes", () => {
    const record: ThreadEventsRecord = {
      ...COUPLE,
      documents: [
        { id: "proposal", label: "Proposal", type: "proposal", uploadedBy: "julian", uploadedAt: "2026-11-19T15:00:00.000Z" },
        { id: "map", label: "Venue map", type: "other", uploadedBy: "client", uploadedAs: "client", uploadedAt: "2026-11-21T15:00:00.000Z" },
        { id: "invoice", label: "Invoice", type: "invoice", uploadedBy: "julian", paidAt: "2026-11-22" },
      ],
      questionnaireAt: "2026-11-28T15:00:00.000Z",
      statusHistory: [
        { status: "new-inquiry", changedAt: "2026-11-17T12:00:00.000Z" },
        { status: "booked", changedAt: "2026-11-23T15:00:00.000Z" },
        { status: "booked", note: "Owner's note.", kind: "note", changedAt: "2026-11-24T12:00:00.000Z" },
      ],
    };
    expect(texts(threadEvents(record, "client"))).toEqual([
      "I shared Proposal",
      "You uploaded Venue map",
      "Invoice paid: Invoice",
      "Your questionnaire answers came in",
    ]);
  });

  test("a partner's upload reads as theirs to the owner, as 'You' to the partner, and by name to the client", () => {
    const record: ThreadEventsRecord = {
      ...COUPLE,
      documents: [
        { id: "board", label: "Moodboard", type: "moodboard", uploadedBy: "client", uploadedAs: "partner", uploadedAt: "2026-11-21T15:00:00.000Z" },
      ],
    };
    expect(texts(threadEvents(record, "owner"))).toEqual(["Sam (partner) uploaded Moodboard"]);
    expect(texts(threadEvents(record, "partner"))).toEqual(["You uploaded Moodboard"]);
    expect(texts(threadEvents(record, "client"))).toEqual(["Sam uploaded Moodboard"]);

    // And the client's own upload, the other way round.
    const own: ThreadEventsRecord = {
      ...COUPLE,
      documents: [{ id: "list", label: "Shot list", type: "other", uploadedBy: "client", uploadedAs: "client", uploadedAt: "2026-11-21T15:00:00.000Z" }],
    };
    expect(texts(threadEvents(own, "owner"))).toEqual(["Avery uploaded Shot list"]);
    expect(texts(threadEvents(own, "client"))).toEqual(["You uploaded Shot list"]);
    expect(texts(threadEvents(own, "partner"))).toEqual(["Avery uploaded Shot list"]);
  });

  test("an upload from before the uploader was kept reads 'Uploaded' for every reader", () => {
    const record: ThreadEventsRecord = {
      ...COUPLE,
      documents: [{ id: "old", label: "Timeline", type: "timeline", uploadedBy: "client", uploadedAt: "2026-10-02T15:00:00.000Z" }],
    };
    for (const reader of ["owner", "client", "partner"] as const) {
      expect(texts(threadEvents(record, reader)), reader).toEqual(["Uploaded Timeline"]);
    }
  });

  test("answers applied with their plan PDF, then a resubmit, make one answers event at the newest time and no row for either PDF", () => {
    const record: ThreadEventsRecord = {
      ...COUPLE,
      documents: [
        { id: "pdf-1", label: "Questionnaire PDF", type: "questionnaire-pdf", uploadedBy: "julian", uploadedAt: "2026-11-10T15:00:00.000Z" },
        { id: "pdf-2", label: "Questionnaire PDF", type: "questionnaire-pdf", uploadedBy: "julian", uploadedAt: "2026-11-12T15:00:00.000Z" },
      ],
      questionnaireAt: "2026-11-12T15:00:00.000Z",
    };
    for (const reader of ["owner", "client", "partner"] as const) {
      const events = threadEvents(record, reader);
      expect(events, reader).toHaveLength(1);
      expect(events[0].id).toBe("answers");
      expect(events[0].at).toBe("2026-11-12T15:00:00.000Z");
    }
  });

  test("a new project's creation entry is no move; a move to Booked after it is one", () => {
    const created: ThreadEventsRecord = { statusHistory: [{ status: "new-inquiry", changedAt: "2026-11-01T12:00:00.000Z" }] };
    expect(threadEvents(created, "owner")).toEqual([]);
    const moved: ThreadEventsRecord = {
      statusHistory: [...(created.statusHistory ?? []), { status: "booked", changedAt: "2026-11-05T12:00:00.000Z" }],
    };
    expect(threadEvents(moved, "owner")).toEqual([{ id: "move-0", at: "2026-11-05T12:00:00.000Z", text: "Moved to Booked" }]);
    expect(threadEvents(moved, "client")).toEqual([]);
  });

  test("a set held Dec 1 and accepted Dec 5 shows its answers at Dec 1 and the move to Planning at Dec 5", () => {
    const record: ThreadEventsRecord = {
      ...COUPLE,
      questionnaireAt: "2026-12-01T15:00:00.000Z",
      statusHistory: [
        { status: "booked", changedAt: "2026-11-20T12:00:00.000Z" },
        { status: "planning", changedAt: "2026-12-05T15:00:00.000Z" },
      ],
    };
    const before = msg("2026-11-30T15:00:00.000Z");
    const between = fromAvery("2026-12-02T15:00:00.000Z");
    const after = msg("2026-12-06T15:00:00.000Z");
    expect(lines(threadItems([before, between, after], threadEvents(record, "owner")))).toEqual([
      `message ${after.id}`,
      "Moved to Planning",
      `message ${between.id}`,
      "Questionnaire answers came in",
      `message ${before.id}`,
    ]);
  });

  test("an invoice paid Nov 20 shows that day with no time, after that day's mail and before the next day's", () => {
    const record: ThreadEventsRecord = {
      documents: [{ id: "inv", label: "Final invoice", type: "invoice", uploadedBy: "julian", paidAt: "2026-11-20" }],
    };
    const [paid] = threadEvents(record, "owner");
    // The end of Nov 20 in the studio's zone (Eastern, UTC-5 in November).
    expect(paid).toEqual({ id: "paid-inv", at: "2026-11-21T04:59:59.999Z", text: "Invoice paid: Final invoice", dayOnly: true });

    const morning = msg("2026-11-20T14:00:00.000Z");
    // 11:30 PM Eastern on Nov 20.
    const lateThatNight = fromAvery("2026-11-21T04:30:00.000Z");
    // 12:30 AM Eastern on Nov 21.
    const nextDay = fromAvery("2026-11-21T05:30:00.000Z");
    expect(lines(threadItems([morning, lateThatNight, nextDay], [paid]))).toEqual([
      `message ${nextDay.id}`,
      "Invoice paid: Final invoice",
      `message ${lateThatNight.id}`,
      `message ${morning.id}`,
    ]);

    // A paid day in summer ends at midnight Eastern daylight time (UTC-4).
    const july: ThreadEventsRecord = { documents: [{ id: "j", label: "Invoice", type: "invoice", paidAt: "2026-07-04" }] };
    expect(threadEvents(july, "client")[0].at).toBe("2026-07-05T03:59:59.999Z");
  });

  test("an undated document, a held answer set and answers from before their time was kept make no event", () => {
    const record: ThreadEventsRecord = {
      ...COUPLE,
      documents: [
        { id: "undated", label: "Contract", type: "contract", uploadedBy: "julian" },
        { id: "upload", label: "Notes", type: "other", uploadedBy: "client", uploadedAs: "client" },
        // Not paid: no paid event either.
        { id: "unpaid", label: "Invoice", type: "invoice", uploadedBy: "julian" },
      ],
      // Answers held for review, or applied before questionnaireAt was kept,
      // leave it unset.
      questionnaireAt: undefined,
    };
    for (const reader of ["owner", "client", "partner"] as const) expect(threadEvents(record, reader), reader).toEqual([]);
  });

  test("a booking's own contract and paid payments read as a session's do, on no session; an unpaid one, and a booking with neither, make no event", () => {
    const payment = { kind: "payment" as const, label: "Second payment", addedAt: "2026-11-10T15:00:00.000Z" };
    const money = {
      contractUrl: "https://square.example.com/contract",
      contractAddedAt: "2026-11-10T15:00:00.000Z",
      payments: [
        { ...payment, id: "r", kind: "retainer" as const, label: "Retainer", paidAt: "2026-11-20" },
        { ...payment, id: "p" },
      ],
    };
    for (const reader of ["owner", "client", "partner"] as const) {
      expect(bookingEvents(money, reader), reader).toEqual([
        {
          id: "doc-booking-contract",
          at: "2026-11-10T15:00:00.000Z",
          text: reader === "owner" ? "Shared: Contract" : "I shared Contract",
        },
        { id: "paid-r", at: "2026-11-21T04:59:59.999Z", text: "Invoice paid: Retainer", dayOnly: true },
      ]);
      expect(bookingEvents(undefined, reader), reader).toEqual([]);
      expect(bookingEvents({ payments: [] }, reader), reader).toEqual([]);
    }
    const mail = msg("2026-11-15T15:00:00.000Z");
    const items = mergedThreadItems([
      { messages: [mail], events: [], projectId: PROJECT, session: "Wedding on 10/9/2027" },
      { messages: [], events: bookingEvents(money, "owner") },
    ]);
    expect(lines(items)).toEqual(["Invoice paid: Retainer", `message ${mail.id}`, "Shared: Contract"]);
    expect(items.map((i) => i.session)).toEqual([undefined, "Wedding on 10/9/2027", undefined]);
  });
});

test.describe("which rows need the owner", () => {
  const NOW = Date.parse("2026-12-10T12:00:00.000Z");
  const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
  const attention = (m: ClientMessage) => needsAttention(m, PEOPLE, NOW, PROJECT);

  test("a held row with a Confirm or a Release waiting needs the owner", () => {
    expect(attention(fromAvery(daysAgo(1), { status: "unverified", singleSender: true }))).toBe(true);
    expect(attention(msg(daysAgo(1), { kind: "relay", status: "unverified" }))).toBe(true);
  });

  test("a held reply of Julian's that can no longer be released still needs him: he writes it again", () => {
    const files = [{ filename: "plan.pdf" }];
    const pastTheDays = msg(daysAgo(RECEIVED_FILES_DAYS + 5), { kind: "relay", status: "unverified", attachments: files });
    const nobodyLeft = msg(daysAgo(1), { kind: "relay", status: "unverified", toAddr: "former@example.com" });
    expect(attention(pastTheDays)).toBe(true);
    expect(attention(nobodyLeft)).toBe(true);
  });

  test("bounced, marked as spam, not sent and delayed rows need the owner; mail that went or came doesn't", () => {
    for (const status of ["bounced", "complained", "failed", "delayed"] as const) {
      expect(attention(msg(daysAgo(1), { status })), status).toBe(true);
    }
    for (const status of ["sent", "delivered"] as const) expect(attention(msg(daysAgo(1), { status })), status).toBe(false);
    expect(attention(fromAvery(daysAgo(1)))).toBe(false);
    expect(attention(fromAvery(daysAgo(1), { status: "dropped" }))).toBe(false);
  });

  test("a stranger's held mail, and mail filed from Gmail and held, wait for nothing", () => {
    const stranger = msg(daysAgo(1), {
      direction: "in",
      kind: "direct",
      status: "unverified",
      fromAddr: STRANGER,
      statusDetail: STRANGER_DETAIL,
    });
    const filed = msg(daysAgo(1), { direction: "in", kind: "imported", status: "unverified", fromAddr: CLIENT });
    expect(attention(stranger)).toBe(false);
    expect(attention(filed)).toBe(false);
    // A reply whose From line named more than one sender can't be confirmed.
    expect(attention(fromAvery(daysAgo(1), { status: "unverified", singleSender: false }))).toBe(false);
  });
});

test.describe("the thread's filters", () => {
  const NOW = Date.parse("2026-12-10T12:00:00.000Z");
  const at = "2026-12-09T12:00:00.000Z";
  const under = (m: ClientMessage): ShowKey[] => SHOW_KEYS.filter((key) => inShow(m, key, PEOPLE, NOW, PROJECT));

  test("the filters, in order, with their labels", () => {
    expect(SHOW_KEYS.map((key) => SHOW_LABELS[key])).toEqual([
      "From the client",
      "From Julian",
      "Others",
      "Automatic",
      "Needs attention",
    ]);
  });

  test("each row shows under its own filters, and a row can count under two", () => {
    const cases: [string, ClientMessage, ShowKey[]][] = [
      ["the client's reply", fromAvery(at), ["client"]],
      ["the partner's portal post", fromSam(at, { channel: "portal", kind: "portal", toAddr: undefined }), ["client"]],
      ["the client's held reply", fromAvery(at, { status: "unverified", singleSender: true }), ["client", "attention"]],
      ["the couple's auto-reply", fromAvery(at, { status: "dropped", statusDetail: "An automatic reply, so it wasn't forwarded." }), ["automatic"]],
      ["Julian's email", msg(at), ["julian"]],
      ["Julian's bounced email", msg(at, { status: "bounced" }), ["julian", "attention"]],
      ["his email from Gmail", msg(at, { kind: "gmail", status: "delivered" }), ["julian"]],
      ["his held reply", msg(at, { kind: "relay", status: "unverified" }), ["julian", "attention"]],
      ["his reply Release sent", msg(at, { kind: "relay", status: "dropped", statusDetail: RELEASED_DETAIL }), ["julian"]],
      ["his own auto-reply from Gmail", msg(at, { kind: "gmail", status: "dropped" }), ["automatic"]],
      ["the planner on the Cc list", msg(at, { direction: "in", kind: "reply", status: "received", fromAddr: PLANNER }), ["others"]],
      [
        "a stranger's held mail",
        msg(at, { direction: "in", kind: "direct", status: "unverified", fromAddr: STRANGER, statusDetail: STRANGER_DETAIL }),
        ["others"],
      ],
      ["a booking confirmation", msg(at, { kind: "confirmation" }), ["automatic"]],
      ["a people notice", msg(at, { kind: "update" }), ["automatic"]],
      ["a people notice marked as spam", msg(at, { kind: "update", status: "complained" }), ["automatic", "attention"]],
    ];
    for (const [why, m, keys] of cases) expect(under(m), why).toEqual(keys);
  });
});

test.describe("the rows the thread summary reads", () => {
  const at = "2026-12-09T12:00:00.000Z";
  const reads = (m: ClientMessage) => summaryRow(m, WITH_FOUNDING);

  test("mail received from anyone, and Julian's written mail that went out", () => {
    expect(reads(fromAvery(at))).toBe(true);
    expect(reads(fromSam(at, { channel: "portal", kind: "portal" }))).toBe(true);
    expect(reads(msg(at, { direction: "in", kind: "reply", status: "received", fromAddr: PLANNER }))).toBe(true);
    expect(reads(msg(at, { direction: "in", kind: "direct", status: "received", fromAddr: "vendor@flowers.example.test" }))).toBe(true);
    for (const kind of ["compose", "relay", "portal", "imported", "gmail"] as const) {
      expect(reads(msg(at, { kind, status: "delivered" })), kind).toBe(true);
    }
  });

  test("never the founding row, held, dropped or failed mail, or the site's confirmations and notices", () => {
    expect(reads(fromAvery(at, { kind: "direct", idempotencyKey: FOUNDING_KEY }))).toBe(false);
    expect(reads(fromAvery(at, { status: "unverified", singleSender: true }))).toBe(false);
    expect(reads(fromAvery(at, { status: "dropped" }))).toBe(false);
    expect(reads(msg(at, { kind: "relay", status: "unverified" }))).toBe(false);
    for (const status of ["bounced", "complained", "failed"] as const) expect(reads(msg(at, { status })), status).toBe(false);
    expect(reads(msg(at, { kind: "confirmation" }))).toBe(false);
    expect(reads(msg(at, { kind: "update" }))).toBe(false);
  });
});

test.describe("a row's snippet", () => {
  test("a long body with links and a quoted reply reads as one cut line, links and quotes flattened", () => {
    const body = [
      "Hi Julian,",
      "",
      "Here's the venue's page https://www.venue.example.com/weddings/terrace?ref=mail and our planner's",
      "form <https://forms.example.test/q/abc123>. We'd love the terrace at golden hour, then the ballroom",
      "for the first dance, if the light allows it.",
      "",
      "On Mon, Nov 2, 2026 at 3:04 PM Julian <julian@example.com> wrote:",
      "> Could you send the venue details?",
      "> Thanks",
    ].join("\n");
    const snippet = snippetOf(body);
    expect(snippet).toBe(
      "Hi Julian, Here's the venue's page venue.example.com and our planner's form. We'd love the terrace at golden hour, then the ballroom for th…",
    );
    expect(snippet).toHaveLength(SNIPPET_CHARS);
    expect(snippet).not.toMatch(/https?:|<|>|wrote:|\n/);
  });

  test("a short body stays whole on one line, with any quoted line left out", () => {
    expect(snippetOf("Sounds good.\n> Shall we meet Tuesday?\n\nSee you then.")).toBe("Sounds good. See you then.");
    expect(snippetOf("  ")).toBe("");
    expect(snippetOf(undefined)).toBe("");
    expect(snippetOf("One two three four", 10)).toBe("One two t…");
  });

  test("a row written as HTML reads each link by its words, never its address or host, and a reply whose HTML still holds its quote reads its text", () => {
    const html =
      '<p>Here\'s <a href="https://julianperezphotography.com/files/p1/proposal.pdf">your proposal</a> and <a href="https://maps.example.test/barn">the map</a>.</p><ul><li>Saturday at <strong>four</strong></li></ul>';
    for (const kind of ["compose", "portal"] as const) {
      // The text kept beside it names each address, which the line never shows.
      const row = messageBody({
        kind,
        bodyText: "Here's your proposal (https://julianperezphotography.com/files/p1/proposal.pdf) and the map (https://maps.example.test/barn).\n- Saturday at four",
        bodyHtml: html,
      });
      expect(row.snippet, kind).toBe("Here's your proposal and the map. - Saturday at four");
    }
    // Apple Mail's "On … wrote:" line kept in the HTML: the text cut above it.
    const reply = messageBody({
      kind: "reply",
      bodyText: "Sounds good.",
      bodyHtml: "<p>Sounds good.</p><p>On Mon, Dec 7, 2026 at 10:00 AM Julian wrote:</p><blockquote><p>Shall we meet Tuesday?</p></blockquote>",
    });
    expect(reply.snippet).toBe("Sounds good.");
    // A row with no HTML reads as snippetOf reads its text.
    expect(messageBody({ kind: "reply", bodyText: "See the map <https://maps.example.test/barn> today." }).snippet).toBe(
      "See the map today.",
    );
  });
});

test.describe("which message a reply answers", () => {
  test("the client wrote last: their message", () => {
    const first = fromAvery("2026-12-01T12:00:00.000Z");
    const answer = msg("2026-12-02T12:00:00.000Z");
    const latest = fromAvery("2026-12-03T12:00:00.000Z");
    expect(replyTarget([first, answer, latest], WITH_FOUNDING)?.id).toBe(latest.id);
  });

  test("Julian wrote after the client: nothing", () => {
    const rows = [fromAvery("2026-12-01T12:00:00.000Z"), msg("2026-12-02T12:00:00.000Z")];
    expect(replyTarget(rows, WITH_FOUNDING)).toBeUndefined();
  });

  test("the couple's newest message is held: nothing, though a draft with a template or a steer still answers the last one received", () => {
    const received = fromAvery("2026-12-01T12:00:00.000Z");
    const held = fromAvery("2026-12-02T12:00:00.000Z", { status: "unverified", singleSender: true });
    expect(replyTarget([received, held], WITH_FOUNDING)).toBeUndefined();
    expect(replyTarget([received, held], WITH_FOUNDING, { whileHeld: true })?.id).toBe(received.id);
  });

  test("the partner wrote last: the partner's message", () => {
    const rows = [fromAvery("2026-12-01T12:00:00.000Z"), msg("2026-12-02T12:00:00.000Z"), fromSam("2026-12-03T12:00:00.000Z")];
    expect(replyTarget(rows, WITH_FOUNDING)?.id).toBe(rows[2].id);
  });

  test("no conversation yet, only the email that started the project: nothing", () => {
    const founding = fromAvery("2026-12-01T12:00:00.000Z", { kind: "direct", idempotencyKey: FOUNDING_KEY });
    expect(replyTarget([founding], WITH_FOUNDING)).toBeUndefined();
    // Mail from someone else after the couple's message doesn't take its place.
    const latest = fromAvery("2026-12-02T12:00:00.000Z");
    const planner = msg("2026-12-03T12:00:00.000Z", { direction: "in", kind: "reply", status: "received", fromAddr: PLANNER });
    expect(replyTarget([founding, latest, planner], WITH_FOUNDING)?.id).toBe(latest.id);
  });
});

// On a booking the tab holds every session's rows: each is judged by its own
// session's people, and a held email is its session's alone. The rows above,
// with one people object, read as before.
test.describe("a booking's thread", () => {
  const NOW = Date.parse("2026-12-10T12:00:00.000Z");
  const at = "2026-12-09T12:00:00.000Z";
  const OTHER = "0f0e3c1a-1111-4222-8333-444455557777";
  // The planner is on the page's session's Cc list alone; the other session
  // began as an emailed inquiry.
  const page: ThreadPeople = { ...PEOPLE };
  const other = { ...PEOPLE, cc: [], foundingKey: FOUNDING_KEY };
  const onPage = peopleBySession<ThreadPeople>(PROJECT, page, new Map([[OTHER, other]]));
  const onOther = peopleBySession<ThreadPeople>(OTHER, other, new Map([[PROJECT, page]]));
  const under = (m: ClientMessage) => SHOW_KEYS.filter((key) => inShow(m, key, onPage, NOW, PROJECT));

  // Edge row: "A Cc person on one session writing on another".
  test("what needs the owner, and each filter, are read on the row's own session", () => {
    const held = msg(at, { direction: "in", kind: "reply", status: "unverified", singleSender: true, fromAddr: PLANNER });
    expect(needsAttention(held, onPage, NOW, PROJECT)).toBe(true);
    expect(under(held)).toEqual(["others", "attention"]);
    const there = { ...held, projectId: OTHER };
    expect(needsAttention(there, onPage, NOW, PROJECT)).toBe(false);
    expect(under(there)).toEqual(["others"]);

    // A held reply of Julian's on another session can be released from here.
    const relay = msg(at, { kind: "relay", status: "unverified", projectId: OTHER });
    expect(canRelease(relay, NOW, onPage, PROJECT)).toBe(true);
    expect(needsAttention(relay, onPage, NOW, PROJECT)).toBe(true);
    expect(canRelease(relay, NOW, page, PROJECT)).toBe(false);
  });

  // Edge row: "The second session's emailed inquiry, read with the first".
  test("the summary leaves out each session's own founding row", () => {
    const founding = fromAvery(at, { kind: "direct", idempotencyKey: FOUNDING_KEY, projectId: OTHER });
    expect(summaryRow(founding, onPage)).toBe(false);
    expect(summaryRow({ ...founding, projectId: PROJECT }, onPage)).toBe(true);
    expect(summaryRow(fromAvery(at, { projectId: OTHER }), onPage)).toBe(true);
  });

  // Edge row: "heldNewest with a held email on A, before and after Julian
  // writes on B".
  test("Reply waits on the session with the held email, and answers the booking's newest message on another", () => {
    const held = fromAvery("2026-12-02T12:00:00.000Z", { status: "unverified", singleSender: true });
    const answer = msg("2026-12-03T12:00:00.000Z", { projectId: OTHER });
    for (const rows of [[held], [held, answer]]) {
      expect(heldNewest(rows, onPage)?.id).toBe(held.id);
      expect(heldNewest(rows, onOther)).toBeUndefined();
      expect(replyTarget(rows, onPage)).toBeUndefined();
    }
    const wrote = fromAvery("2026-12-04T12:00:00.000Z", { projectId: OTHER });
    expect(replyTarget([held, answer, wrote], onPage)).toBeUndefined();
    expect(replyTarget([held, answer, wrote], onOther)?.id).toBe(wrote.id);
  });

  test("another session's events name the couple as the thread's own session has them, roles swapped or not", () => {
    const at = "2026-12-01T12:00:00.000Z";
    const upload = (uploadedAs: "client" | "partner", label: string) =>
      ({ id: label, label, type: "moodboard", uploadedBy: "client", uploadedAs, uploadedAt: at }) as const;
    const asked = { email: "avery@example.com", clientName: "Avery Lane", partnerEmail: "sam@example.com", partnerName: "Sam Reed" };
    const documents = [upload("client", "One"), upload("partner", "Two")];
    const texts = (session: Parameters<typeof asCoupleOf>[0]) =>
      threadEvents(asCoupleOf(session, asked), "owner").map((e) => e.text).sort();

    // Sam is the client there, so the client's upload is Sam's.
    const swapped = { email: " Sam@Example.com", clientName: "S. Reed", partnerEmail: "avery@example.com", partnerName: "Avery" };
    expect(texts({ ...swapped, documents })).toEqual(["Avery uploaded Two", "Sam (partner) uploaded One"]);
    expect(texts({ ...asked, clientName: "A. Lane", documents })).toEqual(["Avery uploaded One", "Sam (partner) uploaded Two"]);
  });

  // Edge row: "A booking session's tab" (the merge; the tab itself is
  // messages-tab.spec.ts).
  test("every session's messages and events merge by time, each tagged with its session", () => {
    const first = fromAvery("2026-12-01T12:00:00.000Z", { projectId: OTHER });
    const second = msg("2026-12-03T12:00:00.000Z");
    const event = (when: string): ThreadEvent => ({ id: "move-0", at: when, text: "Moved to Booked" });
    const items = mergedThreadItems([
      { projectId: PROJECT, session: "Wedding", messages: [second], events: [event("2026-12-02T12:00:00.000Z")] },
      { projectId: OTHER, session: "Engagement", messages: [first], events: [event("2026-12-04T12:00:00.000Z")] },
    ]);
    expect(items.map((i) => [i.type === "message" ? i.message.id : i.event.text, i.projectId, i.session])).toEqual([
      ["Moved to Booked", OTHER, "Engagement"],
      [second.id, PROJECT, "Wedding"],
      ["Moved to Booked", PROJECT, "Wedding"],
      [first.id, OTHER, "Engagement"],
    ]);
  });
});
