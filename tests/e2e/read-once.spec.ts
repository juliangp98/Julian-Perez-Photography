import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { askedBy, refusing, tally } from "./support/asked";
import { bookingMoney, newBooking, seedBundle } from "./support/bookings";
import {
  addMessage,
  newProject,
  patchMessage,
  patchProject,
  seedPeople,
  stampedAddress,
  testStore,
} from "./support/test-store";
import type { CoupleRowsInput } from "./support/couple-rows";
import { runScript } from "./support/run-script";
import { openComposeBar } from "./support/thread";
import { CLIENT_STATUS_CLIENT_LABEL } from "../../src/lib/client-status";
import { QUESTIONNAIRE_LEAD } from "../../src/lib/email/email-pipeline";
import { shiftDay, studioToday } from "../../src/lib/field-format";
import type { ClientMessage } from "../../src/lib/messages";
import { PARTNER_LEFT_OUT } from "../../src/lib/people-limits";

// The pages about a booking read each of its rows once, and pass them along: a
// project's page in the hub, the booking's page in the portal (and through View
// as client), a project's own page there, and the portal's list. These hold who
// sees what while they do, and how many times each page reads. A message is
// known by a word of its own, looked for in the whole of a page's source, what
// it hands the browser to work with included.
//
// Kept elsewhere: a surprise's partner is refused every page and file
// (surprise-access.spec.ts); a second photographer reads no booking, thread or
// amount (booking-portal.spec.ts, portal-path.spec.ts); an answer to a people
// notice sent on another session, whichever role its writer has
// (booking-thread.spec.ts); whoever owns some of the sessions sees none of the
// booking's money (booking-portal.spec.ts); a send, an alert and a release each
// read a booking on their own (booking-thread.spec.ts).

test.describe.configure({ timeout: 120_000 });

test("what the couple may read of a project's rows: never a held or failed one, and never the site's own key", async () => {
  const people = { client: { email: "avery@example.com" }, partner: { email: "sam@example.com" }, cc: [] };
  const row = (id: string, given: Partial<ClientMessage>): ClientMessage => ({
    ...{ id, projectId: "p", direction: "in", channel: "email", kind: "reply", status: "received", fromAddr: "avery@example.com" },
    ...{ attachments: [], sentAt: "2027-01-05T15:00:00.000Z", bodyText: id, idempotencyKey: `key-${id}` },
    ...given,
  });
  const statuses = ["sent", "delivered", "delayed", "bounced", "complained", "failed", "received", "unverified", "dropped"] as const;
  const rows = [
    ...statuses.map((status) => row(`in ${status}`, { status })),
    ...statuses.map((status) => row(`out ${status}`, { status, direction: "out", kind: "compose" })),
    // A note to the client about who is on the project, held back: an answer
    // that names it is a message like any other.
    row("held note", { status: "failed", direction: "out", kind: "update", messageId: "<held@mail.example.com>" }),
    row("its answer", { inReplyTo: "<held@mail.example.com>" }),
    row("note", { direction: "out", kind: "update", status: "sent", messageId: "<note@mail.example.com>" }),
    row("note's answer", { inReplyTo: "<note@mail.example.com>" }),
  ];
  const seen = ["sent", "delivered", "delayed", "received"];
  const both = [...seen.map((s) => `in ${s}`), ...seen.map((s) => `out ${s}`), "its answer", "note"];
  for (const [viewer, expected] of [["client", [...both, "note's answer"]], ["partner", both]] as const) {
    const input: CoupleRowsInput = { rows, view: { people, viewer } };
    const { shown, untouched } = await runScript<{ shown: ClientMessage[]; untouched: boolean }>("couple-rows", input);
    expect(shown.map((r) => r.id).sort(), viewer).toEqual([...expected].sort());
    expect(shown.filter((r) => "idempotencyKey" in r), viewer).toEqual([]);
    expect(untouched).toBe(true);
  }
});

test.describe("on the pages", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const day = (days: number) => shiftDay(studioToday(), { days });
  const at = (minute: number) => new Date(Date.now() - (600 - minute) * 60_000).toISOString();

  const JULIAN = "Julian Perez <julian@julianperezphotography.com>";

  type Row = Parameters<typeof addMessage>[1] & { template?: string; inReplyTo?: string };

  // Puts messages on a project, each with a word of its own as its text, a minute
  // apart in the order given.
  let minute = 0;
  async function say(projectId: string, rows: Record<string, Row>) {
    for (const [word, { template, inReplyTo, ...row }] of Object.entries(rows)) {
      const id = await addMessage(projectId, { sentAt: at((minute = (minute + 1) % 590)), body: word, ...row });
      if (template || inReplyTo) {
        await patchMessage(id, { ...(template ? { template } : {}), ...(inReplyTo ? { in_reply_to: inReplyTo } : {}) });
      }
    }
  }

  // Which of these words a page's source holds, as this person is served it.
  async function held(client: APIRequestContext, address: string, words: readonly string[]): Promise<string[]> {
    const res = await client.get(address);
    expect(res.status(), address).toBe(200);
    const source = await res.text();
    return words.filter((word) => source.includes(word));
  }

  // A session for these people, named by its kind.
  const SERVICE = { wedding: "weddings", engagement: "engagements-couples", family: "family-portraits" } as const;
  type Person = { email: string; name: string };

  async function session(
    request: APIRequestContext,
    kind: keyof typeof SERVICE,
    client: Person,
    partner: Person | undefined,
    { days, cc, ...columns }: { days: number; cc?: string[] } & Record<string, unknown>,
  ) {
    const p = await newProject(request, `Once ${kind}`, {
      email: client.email,
      serviceType: SERVICE[kind],
      eventDate: day(days),
      partner,
      cc,
    });
    await patchProject(p.id, { client_name: client.name, ...columns });
    return p.id;
  }

  const person = (first: string): Person => ({ email: stampedAddress(`once ${first}`), name: `${first} Lane` });

  // The page of a project in the hub, the booking's in the portal, and the client's
  // page as Julian opens it.
  const hub = (id: string, tab?: string) => `/admin/projects/${id}${tab ? `?tab=${tab}` : ""}`;
  const portal = (bookingId: string) => `/portal/bookings/${bookingId}`;
  const asClient = (id: string) => `/admin/projects/${id}/client`;

  // What Compose says on a project: the subject an email goes under, who it goes
  // to, and whether the partner is left out.
  async function composeSays(page: Page, id: string) {
    await page.goto(hub(id, "messages"));
    await openComposeBar(page);
    const compose = page.locator("#compose");
    return {
      subject: await compose.getByRole("textbox", { name: "Subject", exact: true }).inputValue(),
      to: await compose.getByText(/^To: /).innerText(),
      leftOut: (await compose.getByText(PARTNER_LEFT_OUT, { exact: true }).count()) > 0,
    };
  }

  test("each of the couple reads a booking's messages as what they are on each session, and nothing that's Julian's alone", async ({
    adminRequest,
    portalRequest,
  }) => {
    const [avery, sam, planner, shooter] = ["Avery", "Sam", "Planner", "Riley"].map(person);
    // The two of them, the other way round on the engagement, and a planner copied
    // on the wedding alone.
    const wedding = await session(adminRequest, "wedding", avery, sam, {
      days: 200,
      cc: [planner.email],
      collaborators: [{ email: shooter.email, name: shooter.name, addedAt: at(0) }],
      collaborator_emails: [shooter.email],
      follow_up_at: day(3),
      follow_up_note: "NOTE-FOLLOW-UP",
      calls: { discovery: { notes: "NOTE-CALL", summary: { background: "NOTE-SUMMARY" } } },
      budget: "NOTE-BUDGET",
    });
    const engagement = await session(adminRequest, "engagement", sam, avery, { days: 100 });
    const booking = await newBooking(adminRequest, [wedding, engagement], "Once both ways");
    await patchProject(wedding, {
      status_history: [{ kind: "note", status: "new-inquiry", note: "NOTE-LOG", changedAt: at(0) }],
    });
    await testStore()!.from("bookings").update({ notes: "NOTE-BOOKING" }).eq("id", booking);
    await bookingMoney(booking, { total_cents: 500_000, credit_cents: 10_000, credit_note: "NOTE-CREDIT" });

    const notice = `<once-notice-${Date.now()}@mail.example.com>`;
    const toCouple = `${avery.email}, ${sam.email}`;
    await say(wedding, {
      "WED-AVERY": { direction: "in", fromAddr: avery.email, idempotencyKey: `NOTE-KEY-${Date.now()}` },
      "WED-SAM": { direction: "in", fromAddr: sam.email },
      "WED-PLANNER-COPIED": { direction: "in", fromAddr: planner.email, toAddr: JULIAN, ccAddr: avery.email },
      "WED-PLANNER-ALONE": { direction: "in", fromAddr: planner.email, toAddr: JULIAN },
      "WED-SHOOTER": { direction: "in", fromAddr: shooter.email, toAddr: JULIAN, ccAddr: avery.email },
      "WED-JULIAN": { direction: "out", toAddr: toCouple },
      "WED-CLIENT-ONLY": { direction: "out", toAddr: avery.email, template: "surprise-plan" },
      "WED-FILED-TO-AVERY": { direction: "out", kind: "imported", toAddr: avery.email },
      "WED-FILED-TO-VENUE": { direction: "out", kind: "imported", toAddr: "events@venue.test" },
      "WED-FROM-GMAIL": { direction: "out", kind: "gmail", toAddr: avery.email },
      "WED-HELD": { direction: "in", status: "unverified", fromAddr: avery.email, statusDetail: "NOTE-HELD" },
      "WED-DROPPED": { direction: "in", status: "dropped", fromAddr: avery.email },
      "WED-BOUNCED": { direction: "out", status: "bounced", toAddr: toCouple, statusDetail: "NOTE-BOUNCE" },
      "WED-FAILED": { direction: "out", status: "failed", toAddr: toCouple },
      "WED-SPAM": { direction: "out", status: "complained", toAddr: toCouple },
      "WED-NOTICE": { direction: "out", kind: "update", toAddr: avery.email, subject: "A note about your wedding", messageId: notice },
      "WED-ANSWER": { direction: "in", fromAddr: avery.email, subject: "A question", inReplyTo: notice },
    });
    await say(engagement, {
      "ENG-AVERY": { direction: "in", fromAddr: avery.email },
      "ENG-SAM": { direction: "in", fromAddr: sam.email },
      // Copied on the wedding, and nobody on this one.
      "ENG-PLANNER-COPIED": { direction: "in", fromAddr: planner.email, toAddr: JULIAN, ccAddr: sam.email },
      "ENG-JULIAN": { direction: "out", toAddr: toCouple },
      "ENG-CLIENT-ONLY": { direction: "out", toAddr: sam.email, template: "surprise-plan" },
      "ENG-HELD": { direction: "in", status: "unverified", fromAddr: sam.email },
      // Avery's answer on this session to the note about the other.
      "ENG-ANSWER": { direction: "in", fromAddr: avery.email, subject: "Another question", inReplyTo: notice },
    });
    const both = [
      ...["WED-AVERY", "WED-SAM", "WED-PLANNER-COPIED", "WED-JULIAN", "WED-FILED-TO-AVERY", "WED-NOTICE"],
      ...["ENG-AVERY", "ENG-SAM", "ENG-JULIAN"],
    ];
    const averys = [...both, "WED-CLIENT-ONLY", "WED-ANSWER", "ENG-ANSWER"].sort();
    const sams = [...both, "ENG-CLIENT-ONLY"].sort();
    const never = [
      ...["WED-PLANNER-ALONE", "WED-SHOOTER", "WED-FILED-TO-VENUE", "WED-FROM-GMAIL", "ENG-PLANNER-COPIED"],
      ...["WED-HELD", "WED-DROPPED", "WED-BOUNCED", "WED-FAILED", "WED-SPAM", "ENG-HELD"],
      ...["FOLLOW-UP", "CALL", "SUMMARY", "BUDGET", "LOG", "BOOKING", "CREDIT", "HELD", "BOUNCE", "KEY"].map((n) => `NOTE-${n}`),
    ];
    const all = [...new Set([...averys, ...sams, ...never])];

    expect((await held(await portalRequest(avery.email), portal(booking), all)).sort(), "Avery").toEqual(averys);
    expect((await held(adminRequest, asClient(wedding), all)).sort(), "View as client, on the wedding").toEqual(averys);
    // Its client is Sam.
    expect((await held(adminRequest, asClient(engagement), all)).sort(), "View as client, on the engagement").toEqual(sams);
    expect((await held(await portalRequest(sam.email), portal(booking), all)).sort(), "Sam").toEqual(sams);
    // The second photographer has the wedding's own page, and none of it is there.
    expect(await held(await portalRequest(shooter.email), `/portal/projects/${wedding}`, all), "the photographer").toEqual([]);
  });

  test("one couple's messages never reach another's across a booking whose pair was changed by hand, in the portal or on Julian's own pages", async ({
    adminRequest,
    adminPage,
    portalRequest,
  }) => {
    test.slow();
    const [avery, sam, kim] = ["Avery", "Sam", "Kim"].map(person);
    // Kim is copied on the wedding, and then made the family session's partner.
    const wedding = await session(adminRequest, "wedding", avery, sam, { days: 200, cc: [kim.email], status: "planning" });
    const engagement = await session(adminRequest, "engagement", avery, sam, { days: 100, status: "planning" });
    const family = await session(adminRequest, "family", avery, sam, { days: 300, status: "planning" });
    const booking = await newBooking(adminRequest, [wedding, engagement, family], "Once changed by hand");
    await patchProject(family, { partner_email: kim.email, partner_name: kim.name });

    await say(wedding, {
      "WED-AVERY": { direction: "in", fromAddr: avery.email, subject: "Our wedding" },
      // Under the subject of a note sent on the family session, to other people.
      "WED-KIM": { direction: "in", fromAddr: kim.email, toAddr: JULIAN, ccAddr: avery.email, subject: "Re: A note about your family session" },
    });
    await say(engagement, { "ENG-JULIAN": { direction: "out", toAddr: avery.email, subject: "The meadow" } });
    await say(family, {
      "FAM-NOTICE": { direction: "out", kind: "update", toAddr: kim.email, subject: "A note about your family session" },
      "FAM-AVERY": { direction: "in", fromAddr: avery.email, subject: "Our family" },
      // The newest subject of the three.
      "FAM-JULIAN": { direction: "out", toAddr: `${avery.email}, ${kim.email}`, subject: "The park" },
    });
    const theirs = ["WED-AVERY", "WED-KIM", "ENG-JULIAN"];
    const others = ["FAM-NOTICE", "FAM-AVERY", "FAM-JULIAN"];
    const all = [...theirs, ...others];

    // Avery is on all three. Sam and Kim each read their own.
    expect(await held(await portalRequest(avery.email), portal(booking), all), "Avery").toEqual(all);
    expect(await held(await portalRequest(sam.email), portal(booking), all), "Sam").toEqual(theirs);
    expect(await held(await portalRequest(kim.email), portal(booking), all), "Kim").toEqual(others);

    // Julian's own pages: each couple's conversation on its own sessions.
    for (const tab of ["messages", "", "call"]) {
      const shown = tab === "messages";
      for (const id of [wedding, engagement]) {
        expect(await held(adminRequest, hub(id, tab), others), `${tab || "overview"} of ${id}`).toEqual([]);
        if (shown) expect(await held(adminRequest, hub(id, tab), theirs)).toEqual(theirs);
      }
      expect(await held(adminRequest, hub(family, tab), theirs), `${tab || "overview"} of the family's`).toEqual([]);
      if (shown) expect(await held(adminRequest, hub(family, tab), others)).toEqual(others);
    }
    // And each goes on under its own subject, to its own people.
    expect(await composeSays(adminPage, wedding)).toEqual({ subject: "Re: The meadow", to: "To: Avery, Sam", leftOut: false });
    expect(await composeSays(adminPage, engagement)).toEqual({ subject: "Re: The meadow", to: "To: Avery, Sam", leftOut: false });
    expect(await composeSays(adminPage, family)).toEqual({ subject: "Re: The park", to: "To: Avery, Kim", leftOut: false });
  });

  test("another session's founding email and photographer are read as that session's on Julian's page", async ({ adminRequest }) => {
    const [avery, sam, shooter] = ["Avery", "Sam", "Riley"].map(person);
    const wedding = await session(adminRequest, "wedding", avery, sam, { days: 200 });
    const hash = "0123456789abcdef".repeat(4);
    const engagement = await session(adminRequest, "engagement", avery, sam, {
      days: 100,
      source_mail_id: hash,
      // On the address list alone, as an older project can hold one.
      collaborators: [],
      collaborator_emails: [shooter.email],
    });
    await newBooking(adminRequest, [wedding, engagement], "Once founded");
    await say(engagement, {
      // The email the project was started from is its inquiry, never the client
      // writing, so it's no latest message of the booking's.
      FOUNDING: { direction: "in", kind: "direct", fromAddr: avery.email, idempotencyKey: `mail-${engagement}-${hash}` },
      "ENG-SHOOTER": { direction: "in", kind: "direct", status: "unverified", fromAddr: shooter.email },
    });
    expect(await held(adminRequest, hub(wedding), ["FOUNDING"])).toEqual([]);
    expect(await held(adminRequest, hub(wedding, "messages"), ["FOUNDING", "ENG-SHOOTER"])).toEqual(["FOUNDING", "ENG-SHOOTER"]);
    // Someone on that session, so he can say it's really theirs.
    const thread = await (await adminRequest.get(hub(wedding, "messages"))).text();
    expect(thread).toContain(`It&#x27;s from ${shooter.email}`);
  });

  test("what each session was sent still counts for its booking on Julian's page, whichever people are on it, and an email that never went doesn't", async ({
    adminRequest,
  }) => {
    const [avery, sam, kim] = ["Avery", "Sam", "Kim"].map(person);
    const wedding = await session(adminRequest, "wedding", avery, sam, { days: 200, status: "contract-signed" });
    const engagement = await session(adminRequest, "engagement", avery, sam, { days: -30, status: "delivered" });
    const family = await session(adminRequest, "family", avery, sam, { days: 300, status: "booked" });
    const booking = await newBooking(adminRequest, [wedding, engagement, family], "Once sent");
    await bookingMoney(booking, { contract_url: "https://sign.example.com/once", contract_added_at: at(0) });
    await patchProject(family, { partner_email: kim.email });
    // Both back to leads, so only an email can confirm the booking.
    await patchProject(wedding, { status: "discovery-call" });
    await patchProject(engagement, { status: "delivered" });

    const source = async (id: string, tab?: string) => (await adminRequest.get(hub(id, tab))).text();
    // The booking panel's own word for whether the welcome is still to come.
    const welcomeNext = async () => (await source(wedding, "details")).match(/welcomeNext\\*":(true|false)/)?.[1];
    // Whether the checklist has the review asked for.
    const review = async (id: string) =>
      /Review asked for(?:<!-- -->)?: (?:<!-- -->)?(done|not yet)/.exec((await source(id)).replace(/<\/?span[^>]*>/g, ""))?.[1];

    // Sent as it's said: an email counts from the booking's own day, and one from
    // hours back is on the day before in a run after midnight.
    const now = () => ({ sentAt: new Date().toISOString() });
    expect(await welcomeNext()).toBe("true");
    // It bounced on the family's session, then went.
    await say(family, { "FAM-BOUNCED": { ...now(), direction: "out", status: "bounced", toAddr: avery.email, template: "booking-welcome" } });
    expect(await welcomeNext()).toBe("true");
    await say(family, { "FAM-WELCOME": { ...now(), direction: "out", toAddr: avery.email, template: "booking-welcome" } });
    expect(await welcomeNext()).toBe("false");

    // The review is asked once for the couple's own sessions: one sent to other
    // people isn't theirs, one marked as spam arrived.
    expect(await review(engagement)).toBe("not yet");
    await say(family, { "FAM-REVIEW": { ...now(), direction: "out", toAddr: avery.email, template: "review-request" } });
    expect(await review(engagement)).toBe("not yet");
    await say(wedding, { "WED-REVIEW-FAILED": { ...now(), direction: "out", status: "failed", toAddr: avery.email, template: "review-request" } });
    expect(await review(engagement)).toBe("not yet");
    await say(wedding, { "WED-REVIEW": { ...now(), direction: "out", status: "complained", toAddr: avery.email, template: "review-request" } });
    expect(await review(engagement)).toBe("done");
  });

  test("who an email would reach on a surprise, and under which subject: a booking, a session with other people on it, a group older code made, and a one-off", async ({
    adminRequest,
    adminPage,
  }) => {
    test.slow();
    const [avery, sam, kim] = ["Avery", "Sam", "Kim"].map(person);
    const SURPRISE = "Surprise Proposal";
    const wrote = (id: string, subject: string, times: Pick<Row, "sentAt" | "createdAt"> = {}) =>
      say(id, { [`JULIAN-${subject}`]: { direction: "out", toAddr: avery.email, subject, ...times } });
    // Whether the emails' links open the form filled in, which a surprise's never do
    // while its partner may hold one.
    const keyed = async (id: string) => (await (await adminRequest.get(hub(id, "messages"))).text()).includes(QUESTIONNAIRE_LEAD.keyed);
    const left = (subject: string) => ({ subject, to: "To: Avery", leftOut: true });

    // A booking: the proposal covers every session, and the one whose partner was
    // changed by hand.
    const proposal = await session(adminRequest, "engagement", avery, sam, { days: 60, package: SURPRISE });
    const engagement = await session(adminRequest, "engagement", avery, sam, { days: 200, package: "Essentials" });
    const family = await session(adminRequest, "family", avery, sam, { days: 300 });
    await newBooking(adminRequest, [proposal, engagement, family], "Once surprise");
    await patchProject(family, { partner_email: kim.email, partner_name: kim.name });
    await wrote(proposal, "The rooftop");
    await wrote(family, "The park");
    // Filed later than the last, under a time before it: the subject goes by when
    // each was filed, across the sessions.
    await wrote(engagement, "The balcony", { sentAt: at(-9000), createdAt: new Date(Date.now() + 60_000).toISOString() });
    await wrote(engagement, "The garden", { createdAt: at(-9000) });
    expect(await composeSays(adminPage, proposal)).toEqual(left("Re: The balcony"));
    expect(await composeSays(adminPage, engagement)).toEqual(left("Re: The balcony"));
    expect(await composeSays(adminPage, family)).toEqual(left("Re: The park"));
    for (const id of [proposal, engagement, family]) expect(await keyed(id), id).toBe(false);
    await patchProject(proposal, { event_date: day(-1), status: "shot" });
    expect(await composeSays(adminPage, engagement)).toEqual({ subject: "Re: The balcony", to: "To: Avery, Sam", leftOut: false });
    expect(await composeSays(adminPage, family)).toEqual({ subject: "Re: The park", to: "To: Avery, Kim", leftOut: false });
    expect(await keyed(engagement)).toBe(true);

    // A group older code made is no booking: each is read alone.
    const first = await session(adminRequest, "engagement", avery, sam, { days: 60, package: SURPRISE });
    const second = await session(adminRequest, "engagement", avery, kim, { days: 200, package: "Essentials" });
    await seedBundle([first, second], undefined, "Once group");
    await wrote(first, "The question");
    expect(await composeSays(adminPage, first)).toEqual(left("Re: The question"));
    expect(await composeSays(adminPage, second)).toEqual({ subject: "", to: "To: Avery, Kim", leftOut: false });
    expect(await held(adminRequest, hub(second, "messages"), ["JULIAN-The question"])).toEqual([]);
    expect([await keyed(first), await keyed(second)]).toEqual([false, true]);

    // A one-off, as a surprise, with its partner taken off, and as none.
    const alone = await session(adminRequest, "engagement", avery, sam, { days: 60, package: SURPRISE });
    expect(await composeSays(adminPage, alone)).toEqual(left(""));
    await wrote(alone, "The lake");
    expect(await composeSays(adminPage, alone)).toEqual(left("Re: The lake"));
    expect(await keyed(alone)).toBe(false);
    await patchProject(alone, {
      partner_email: null,
      status_history: [{ kind: "note", note: `Partner email removed (${sam.email}).`, changedAt: at(0) }],
    });
    expect(await composeSays(adminPage, alone)).toEqual({ subject: "Re: The lake", to: "To: Avery", leftOut: false });
    // They may still hold its link.
    expect(await keyed(alone)).toBe(false);
    await seedPeople(alone, { partner: sam });
    await patchProject(alone, { package: "Essentials" });
    expect(await composeSays(adminPage, alone)).toEqual({ subject: "Re: The lake", to: "To: Avery, Sam", leftOut: false });
    expect(await keyed(alone)).toBe(true);
  });

  test("the list reads each booking by its own sessions: one partly theirs by its own paperwork, and a surprise not at all", async ({
    adminRequest,
    portalRequest,
  }) => {
    const [avery, sam, kim] = ["Avery", "Sam", "Kim"].map(person);
    const retainer = { id: "retainer", kind: "retainer" as const, label: "Retainer", amountCents: 100_000, addedAt: at(0) };
    const two = async (label: string, columns: Record<string, unknown> = {}) => {
      const wedding = await session(adminRequest, "wedding", avery, sam, { days: 200, status: "planning" });
      const engagement = await session(adminRequest, "engagement", avery, sam, { days: 100, status: "planning", ...columns });
      const id = await newBooking(adminRequest, [wedding, engagement], label);
      await bookingMoney(id, { contract_url: "https://sign.example.com/once", payments: [retainer] });
      return { id, wedding, engagement };
    };
    const whole = await two("Once whole");
    const partly = await two("Once partly");
    const secret = await two("Once secret", { days: 60, package: "Surprise Proposal" });
    // Someone else's now, by hand, on the second alone.
    await patchProject(partly.engagement, { email: kim.email });

    // A session's stage on the list, from its line.
    const stages = async (client: APIRequestContext) => {
      const source = await (await client.get("/portal/dashboard")).text();
      const line = (booking: string, id: string) => {
        const from = source.indexOf(`href="/portal/bookings/${booking}#session-${id}"`);
        return from < 0 ? "none" : source.slice(from, source.indexOf("</a>", from));
      };
      const reserving = CLIENT_STATUS_CLIENT_LABEL.booked;
      const planning = CLIENT_STATUS_CLIENT_LABEL.planning;
      return [whole, partly, secret].flatMap((b) =>
        [b.wedding, b.engagement].map((id) => {
          const text = line(b.id, id);
          return text === "none" ? "none" : text.includes(reserving) ? "reserving" : text.includes(planning) ? "planning" : text;
        }),
      );
    };
    // The booking's own contract and retainer hold a session at its reservation, for
    // whoever is on every session of it.
    const averys = await stages(await portalRequest(avery.email));
    expect(averys.slice(0, 4)).toEqual(["reserving", "reserving", "planning", "none"]);
    expect(averys.slice(4)).toEqual(["reserving", "reserving"]);
    // Sam is still on both of the second's, whoever its other client is.
    expect(await stages(await portalRequest(sam.email))).toEqual(["reserving", "reserving", "reserving", "reserving", "none", "none"]);
    expect(await stages(await portalRequest(kim.email))).toEqual(["none", "none", "none", "planning", "none", "none"]);
  });

  test("a booking's contract and payments are read only once its reader is on every session", async ({ adminRequest, portalRequest }) => {
    const [avery, sam, kim] = ["Avery", "Sam", "Kim"].map(person);
    const wedding = await session(adminRequest, "wedding", avery, sam, { days: 200 });
    const engagement = await session(adminRequest, "engagement", avery, sam, { days: 100 });
    const booking = await newBooking(adminRequest, [wedding, engagement], "Once money");
    const client = await portalRequest(avery.email);
    // Whether each read of the booking asks for its money, in order.
    const money = async (address: string) =>
      (await askedBy(() => client.get(address)))
        .filter((ask) => ask.startsWith("GET bookings?"))
        .map((ask) => /contract_url|payments|total_cents/.test(ask));
    for (const address of [portal(booking), "/portal/dashboard"]) expect(await money(address), address).toEqual([false, true]);
    await patchProject(engagement, { email: kim.email });
    for (const address of [portal(booking), "/portal/dashboard"]) expect(await money(address), address).toEqual([false]);
  });

  test("a read that fails fails the page, and never shows part of a thread", async ({ adminRequest, portalRequest }) => {
    test.setTimeout(300_000);
    const [avery, sam] = ["Avery", "Sam"].map(person);
    const wedding = await session(adminRequest, "wedding", avery, sam, { days: 200 });
    const engagement = await session(adminRequest, "engagement", avery, sam, { days: 100 });
    const booking = await newBooking(adminRequest, [wedding, engagement], "Once failing");
    const alone = await session(adminRequest, "family", avery, sam, { days: 300 });
    const words = ["ONE-WED", "ONE-ENG", "ONE-ALONE"];
    for (const [i, id] of [wedding, engagement, alone].entries()) {
      await say(id, { [words[i]]: { direction: "out", toAddr: avery.email, subject: "Hello" } });
    }
    const onBooking = words.slice(0, 2);
    const pages: { who: APIRequestContext | string; address: string; shows: string[] }[] = [
      { who: adminRequest, address: hub(wedding, "messages"), shows: onBooking },
      { who: adminRequest, address: hub(alone, "messages"), shows: [words[2]] },
      { who: adminRequest, address: asClient(wedding), shows: onBooking },
      { who: avery.email, address: portal(booking), shows: onBooking },
      { who: avery.email, address: `/portal/projects/${alone}`, shows: [words[2]] },
      { who: sam.email, address: portal(booking), shows: onBooking },
    ];
    for (const { who, address, shows } of pages) {
      const client = typeof who === "string" ? await portalRequest(who) : who;
      const label = `${address}${typeof who === "string" ? ` as ${who}` : ""}`;
      expect(await held(client, address, words), label).toEqual(shows);
      const reads = tally(await askedBy(() => client.get(address)));
      for (const table of ["bookings", "client_records", "client_messages"]) {
        for (let nth = 1; nth <= (reads[table] ?? 0); nth++) {
          let status = 0;
          let source = "";
          const refused = await refusing(table, nth, async () => {
            const res = await client.get(address);
            status = res.status();
            source = await res.text();
          });
          const what = `${label}, ${table} read ${nth}`;
          expect(refused, what).toBe(true);
          // All of it or none: a page that stands without the read (who else is on
          // the date) shows every message, and any other shows none.
          const shown = words.filter((word) => source.includes(word));
          expect(shown, what).toEqual(status === 200 ? shows : []);
          if (table === "client_messages") expect(status, what).toBe(500);
        }
      }
    }
  });

  test("a partner keeps their pages when the surprise check fails once: the second try is asked of the store again", async ({
    adminRequest,
    portalRequest,
  }) => {
    const [avery, sam] = ["Avery", "Sam"].map(person);
    const alone = await session(adminRequest, "family", avery, sam, { days: 300 });
    const wedding = await session(adminRequest, "wedding", avery, sam, { days: 200 });
    const booking = await newBooking(adminRequest, [wedding], "Once asked again");
    await say(alone, { "TRY-ALONE": { direction: "out", toAddr: avery.email } });
    await say(wedding, { "TRY-WED": { direction: "out", toAddr: avery.email } });
    const client = await portalRequest(sam.email);
    for (const [address, word] of [[`/portal/projects/${alone}`, "TRY-ALONE"], [portal(booking), "TRY-WED"]]) {
      expect(await held(client, address, [word]), address).toEqual([word]);
      const reads = (await askedBy(() => client.get(address))).filter((ask) => ask.startsWith("GET client_records?"));
      const nth = reads.findIndex((ask) => /select=id, ?status, ?statusHistory:status_history/.test(ask)) + 1;
      expect(nth, reads.join("\n")).toBeGreaterThan(0);
      let shown: string[] = [];
      expect(await refusing("client_records", nth, async () => void (shown = await held(client, address, [word]))), address).toBe(true);
      expect(shown, address).toEqual([word]);
    }
  });

  test("two messages sent at the same moment read in the order they were made", async ({ adminRequest, portalRequest }) => {
    const [avery, sam] = ["Avery", "Sam"].map(person);
    const alone = await session(adminRequest, "family", avery, sam, { days: 300 });
    // One pair kept in the order they were made, and one the other way round, so
    // neither order the store may hold them in passes for it.
    const out = (moment: number, made: number): Row => ({ direction: "out", toAddr: avery.email, sentAt: at(moment), createdAt: at(made) });
    await say(alone, { "TIE-A-FIRST": out(1, 3), "TIE-A-SECOND": out(1, 4), "TIE-B-SECOND": out(2, 6), "TIE-B-FIRST": out(2, 5) });
    for (const [client, address] of [
      [adminRequest, hub(alone, "messages")],
      [await portalRequest(avery.email), `/portal/projects/${alone}`],
    ] as const) {
      const source = await (await client.get(address)).text();
      const order = ["TIE-B-SECOND", "TIE-B-FIRST", "TIE-A-SECOND", "TIE-A-FIRST"];
      // Newest first on both.
      expect([...order].sort((x, y) => source.indexOf(x) - source.indexOf(y)), address).toEqual(order);
    }
  });

  test("a thread longer than one answer of the store's is whole on the couple's page", async ({ adminRequest, portalRequest }) => {
    const [avery, sam] = ["Avery", "Sam"].map(person);
    const wedding = await session(adminRequest, "wedding", avery, sam, { days: 200 });
    const engagement = await session(adminRequest, "engagement", avery, sam, { days: 100 });
    const booking = await newBooking(adminRequest, [wedding, engagement], "Once long");
    // The store answers a thousand rows at most, and says nothing of the rest.
    const rows = (id: string, word: string, count: number, from: number) =>
      Array.from({ length: count }, (_, i) => ({
        ...{ project_id: id, direction: "out", kind: "compose", status: "sent", to_addr: avery.email },
        ...{ body_text: `${word}-${i}.`, sent_at: new Date(Date.now() - (from - i) * 60_000).toISOString() },
      }));
    const db = testStore()!;
    expect((await db.from("client_messages").insert(rows(wedding, "LONG-WED", 600, 2000))).error).toBeNull();
    expect((await db.from("client_messages").insert(rows(engagement, "LONG-ENG", 600, 1000))).error).toBeNull();
    const ends = ["LONG-WED-0.", "LONG-WED-599.", "LONG-ENG-0.", "LONG-ENG-599."];
    expect(await held(await portalRequest(avery.email), portal(booking), ends)).toEqual(ends);

    // One project alone, whose oldest rows are ones the couple don't see.
    const alone = await session(adminRequest, "family", avery, sam, { days: 300 });
    const failed = rows(alone, "LONG-NOT", 200, 3000).map((r) => ({ ...r, status: "failed" }));
    expect((await db.from("client_messages").insert(failed)).error).toBeNull();
    for (const [from, word] of [[2000, "LONG-ONE"], [1000, "LONG-TWO"]] as const) {
      expect((await db.from("client_messages").insert(rows(alone, word, 450, from))).error).toBeNull();
    }
    const all = ["LONG-NOT-0.", "LONG-ONE-0.", "LONG-ONE-449.", "LONG-TWO-0.", "LONG-TWO-449."];
    expect(await held(await portalRequest(avery.email), `/portal/projects/${alone}`, all)).toEqual(all.slice(1));
  });

  test("each page reads a booking's rows this many times", async ({ adminRequest, portalRequest }) => {
    test.setTimeout(300_000);
    const [avery, sam, kim] = ["Avery", "Sam", "Kim"].map(person);
    // On days nothing else in the store is on: who else is on a project's date is
    // read too.
    let last = 4000;
    const planned = () => ({ days: ++last, status: "planning" });
    const wedding = await session(adminRequest, "wedding", avery, sam, planned());
    const engagement = await session(adminRequest, "engagement", avery, sam, planned());
    const booking = await newBooking(adminRequest, [wedding, engagement], "Once counted");
    const alone = await session(adminRequest, "family", avery, sam, planned());
    const apart = await session(adminRequest, "wedding", avery, sam, planned());
    const other = await session(adminRequest, "engagement", avery, sam, planned());
    const second = await newBooking(adminRequest, [apart, other], "Once counted apart");
    await patchProject(other, { partner_email: kim.email });
    // Nothing is read once more for a third session, or for a third booking.
    const three = [await session(adminRequest, "wedding", avery, sam, planned())];
    for (const kind of ["engagement", "family"] as const) three.push(await session(adminRequest, kind, avery, sam, planned()));
    const third = await newBooking(adminRequest, three, "Once counted three");
    const grouped = await session(adminRequest, "wedding", avery, sam, planned());
    await seedBundle([grouped, await session(adminRequest, "engagement", avery, kim, planned())], undefined, "Once group");
    // None that can move to another project, whose list is read from the whole store.
    for (const id of [wedding, engagement, alone, apart, other, grouped, ...three]) {
      await say(id, { COUNTED: { direction: "out", toAddr: avery.email } });
    }

    // Each page's reads of the bookings, the projects and the messages.
    const counts: Record<string, [number, number, number]> = {};
    const count = async (name: string, client: APIRequestContext, address: string) => {
      // The first visit makes what a project hasn't got yet (its reply address).
      expect((await client.get(address)).status(), address).toBe(200);
      const { bookings = 0, client_records = 0, client_messages = 0, ...rest } = tally(await askedBy(() => client.get(address)));
      counts[name] = [bookings, client_records, client_messages];
      // Nothing is written by looking.
      expect(Object.keys(rest).filter((ask) => ask.includes(" ")), name).toEqual([]);
    };
    for (const tab of ["", "call", "messages", "links", "details"]) {
      await count(`hub, a session, ${tab || "overview"}`, adminRequest, hub(wedding, tab));
    }
    await count("hub, a session of three", adminRequest, hub(three[0]));
    await count("hub, a session with other people", adminRequest, hub(apart));
    await count("hub, in a group older code made", adminRequest, hub(grouped));
    await count("hub, a one-off", adminRequest, hub(alone));
    await count("View as client", adminRequest, asClient(wedding));
    let client = await portalRequest(avery.email);
    await count("a booking, its client", client, portal(booking));
    await count("a booking of three, its client", client, portal(third));
    await count("a booking partly theirs", client, portal(second));
    await count("a project, its client", client, `/portal/projects/${alone}`);
    await count("the list, its client", client, "/portal/dashboard");
    client = await portalRequest(sam.email);
    await count("a booking, its partner", client, portal(booking));
    await count("the list, its partner", client, "/portal/dashboard");

    expect(counts).toEqual({
"hub, a session, overview": [1, 5, 1],
      "hub, a session, call": [1, 5, 1],
      "hub, a session, messages": [1, 5, 1],
      "hub, a session, links": [1, 5, 1],
      "hub, a session, details": [2, 14, 1],
      "hub, a session of three": [1, 5, 1],
      // Its other session's emails are read too: they still count for the booking.
      "hub, a session with other people": [1, 5, 2],
      // Whether it's a surprise is asked of the store, as anywhere else.
      "hub, in a group older code made": [2, 6, 1],
      "hub, a one-off": [0, 4, 1],
      "View as client": [2, 6, 1],
      "a booking, its client": [2, 5, 1],
      "a booking of three, its client": [2, 5, 1],
      "a booking, its partner": [3, 7, 1],
      "a booking partly theirs": [2, 5, 1],
      "a project, its client": [0, 4, 1],
      "the list, its client": [2, 7, 1],
      "the list, its partner": [3, 9, 1],
    });
  });
});
