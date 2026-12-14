import type { Page } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { addMessage, newProject, patchProject, readMessage, stampedAddress, testStore } from "./support/test-store";
import { INBOUND_DOMAIN, JULIAN, seedEmailInquiry } from "./support/inbound";
import { opened, openRow, threadStatus } from "./support/thread";
import { linkParts } from "../../src/lib/linkify";
import {
  addressesIn,
  fromClient,
  isConversation,
  senderLabel,
  visibleToClient,
} from "../../src/lib/message-visibility";
import { answersAlert, clientSubject, isSiteMail, SITE_MAIL_HEADER } from "../../src/lib/email/inbound";
import { threadSubject, type ThreadPeople, type ThreadRow } from "../../src/lib/email/thread-mail";

// How a project's thread reads: web addresses become links, the couple (the
// client and the partner) see only what passed between them and Julian, a
// Cc person's mail only when one of them was on it, other senders are named
// for the owner (a second photographer by the name their mail gave, anyone
// with no role on the project by bare address), Julian's answer from Gmail
// goes under the conversation's subject, and mail the site sent itself is
// recognised. The rules are checked directly; the store-backed specs read
// the owner's view of a thread, View as client and the partner's portal:
// each row's To and Cc line, who wrote each row as the project stands now,
// the "Not shown to the client" marker, the confirm button naming the
// sender, Release naming the people a held reply still reaches, with
// anyone it won't under it, and Julian's mail from Gmail as julian@, read as
// one "Sent to" list and shown to him alone. Every partner and Cc address is
// stamped per run.

const CLIENT = "Avery <Avery@Example.com>";

test("addresses in a message become links, without the sentence's punctuation", () => {
  expect(linkParts("See https://x.com/a. Then reply.")).toEqual([
    { text: "See " },
    { text: "https://x.com/a", href: "https://x.com/a" },
    { text: ". Then reply." },
  ]);
  // A bracket the address didn't open stays outside; one it opened stays in.
  expect(linkParts("(the gallery: https://x.com/g)")).toEqual([
    { text: "(the gallery: " },
    { text: "https://x.com/g", href: "https://x.com/g" },
    { text: ")" },
  ]);
  expect(linkParts("https://en.wikipedia.org/wiki/Foo_(bar)")[0].href).toBe("https://en.wikipedia.org/wiki/Foo_(bar)");
  expect(linkParts("Two: http://a.com, https://b.com/x?y=1!").filter((p) => p.href).map((p) => p.href)).toEqual([
    "http://a.com",
    "https://b.com/x?y=1",
  ]);
  // Only http(s).
  expect(linkParts("javascript:alert(1) and mailto:a@b.com")).toEqual([{ text: "javascript:alert(1) and mailto:a@b.com" }]);
  expect(linkParts("")).toEqual([]);
});

test("the client sees their own writing and what Julian sent them, and nothing filed from others", () => {
  const msg = (m: Partial<Parameters<typeof visibleToClient>[0]>) =>
    visibleToClient({ direction: "in", channel: "email", kind: "reply", status: "received", ...m }, { client: { email: CLIENT } });
  // Theirs: mail from their address (any case), a portal post, a repeat inquiry.
  expect(msg({ fromAddr: "avery@example.com" })).toBe(true);
  expect(msg({ channel: "portal", fromAddr: "avery@example.com" })).toBe(true);
  expect(msg({ kind: "inquiry", fromAddr: "avery@example.com" })).toBe(true);
  // A second photographer's reply, or a venue's mail Julian filed.
  expect(msg({ fromAddr: "Second <second@shooters.com>" })).toBe(false);
  expect(msg({ kind: "imported", fromAddr: "events@venue.com" })).toBe(false);
  // Held or dropped mail stays the owner's, theirs or not.
  expect(msg({ fromAddr: "avery@example.com", status: "unverified" })).toBe(false);
  expect(msg({ fromAddr: "avery@example.com", status: "dropped" })).toBe(false);

  const out = (m: Partial<Parameters<typeof visibleToClient>[0]>) =>
    visibleToClient({ direction: "out", channel: "email", kind: "compose", status: "sent", ...m }, { client: { email: CLIENT } });
  expect(out({})).toBe(true);
  expect(out({ kind: "relay", status: "delivered" })).toBe(true);
  expect(out({ kind: "confirmation" })).toBe(true);
  expect(out({ status: "bounced" })).toBe(false);
  // Julian's mail filed from Gmail: shown only when it was to them.
  expect(out({ kind: "imported", toAddr: "Avery <avery@example.com>, partner@example.com" })).toBe(true);
  expect(out({ kind: "imported", toAddr: "events@venue.com" })).toBe(false);
  expect(out({ kind: "imported" })).toBe(false);
  // Or copied to them.
  expect(out({ kind: "imported", toAddr: "events@venue.com", ccAddr: "Planner <p@x.com>, Avery <AVERY@example.com>" })).toBe(true);
  expect(out({ kind: "imported", toAddr: "events@venue.com", ccAddr: "Planner <p@x.com>" })).toBe(false);

  expect(fromClient({ direction: "in", channel: "email", kind: "reply", fromAddr: "avery@example.com" }, { client: { email: "" } })).toBe(false);
  // Mail to julian@ filed by the Email Worker follows the same address rule.
  expect(msg({ kind: "direct", fromAddr: "Avery <avery@example.com>" })).toBe(true);
  expect(msg({ kind: "direct", fromAddr: "Planner <planner@events.test>" })).toBe(false);
  expect(msg({ kind: "direct", fromAddr: "avery@example.com", status: "unverified" })).toBe(false);
  expect(addressesIn('"Smith, Avery" <A@x.com>; b@y.com')).toEqual(["a@x.com", "b@y.com"]);
});

test("the partner writes as the client does; a Cc person's mail shows to the couple only when one of them was on it, and is never theirs", () => {
  const people = {
    client: { email: CLIENT },
    partner: { email: "Sam@Example.com", name: "Sam Lane" },
    cc: ["planner@plans.example.test"],
  };
  type Row = Parameters<typeof visibleToClient>[0];
  const inRow = (m: Partial<Row>): Row => ({ direction: "in", channel: "email", kind: "reply", status: "received", ...m });
  const filed = (m: Partial<Row>): Row => ({ direction: "out", channel: "email", kind: "imported", status: "sent", ...m });

  // The partner's mail, portal post and repeat inquiry are the couple's own.
  expect(visibleToClient(inRow({ fromAddr: "Sam Lane <sam@example.com>" }), people)).toBe(true);
  expect(visibleToClient(inRow({ channel: "portal", kind: "portal", fromAddr: "sam@example.com" }), people)).toBe(true);
  expect(isConversation(inRow({ kind: "inquiry", fromAddr: "SAM@example.com" }), people)).toBe(true);

  // A Cc person's: shown when the client or the partner was on it, held mail
  // never, and never the couple writing.
  const planner = (m: Partial<Row>) =>
    inRow({ fromAddr: "Planner <planner@plans.example.test>", toAddr: `reply+abc@${INBOUND_DOMAIN}`, ...m });
  expect(visibleToClient(planner({ ccAddr: "Avery <avery@example.com>" }), people)).toBe(true);
  expect(visibleToClient(planner({ ccAddr: "sam@example.com" }), people)).toBe(true);
  expect(visibleToClient(planner({}), people)).toBe(false);
  expect(visibleToClient(planner({ ccAddr: "avery@example.com", status: "unverified" }), people)).toBe(false);
  expect(fromClient(planner({ ccAddr: "avery@example.com" }), people)).toBe(false);
  expect(isConversation(planner({ ccAddr: "avery@example.com" }), people)).toBe(false);
  // Someone not on the list stays hidden, even with the couple copied.
  expect(visibleToClient(inRow({ fromAddr: "events@venue.example.test", ccAddr: "avery@example.com" }), people)).toBe(false);

  // Julian's mail filed from Gmail: shown, and him writing, when it named the
  // partner; with no recipient recorded, neither.
  const toPartner = filed({ toAddr: "events@venue.example.test", ccAddr: "Sam <sam@example.com>" });
  expect(visibleToClient(toPartner, people)).toBe(true);
  expect(isConversation(toPartner, people)).toBe(true);
  expect(visibleToClient(filed({}), people)).toBe(false);
  expect(isConversation(filed({}), people)).toBe(false);

  // Taken off the project, the partner's own writing is nobody's.
  const removed = { client: people.client, cc: people.cc };
  expect(visibleToClient(inRow({ channel: "portal", kind: "portal", fromAddr: "sam@example.com" }), removed)).toBe(false);
  expect(isConversation(inRow({ kind: "inquiry", fromAddr: "sam@example.com" }), removed)).toBe(false);
});

test("a second photographer is named by the display name their mail gave, else their address", () => {
  expect(senderLabel("Second Shooter <second@shooters.example.test>")).toBe("Second Shooter");
  expect(senderLabel('"Second Shooter" <second@shooters.example.test>')).toBe("Second Shooter");
  expect(senderLabel("second@shooters.example.test")).toBe("second@shooters.example.test");
  expect(senderLabel(undefined)).toBe("Someone else");
});

test("Julian's answer from Gmail reaches the client under the conversation's subject", () => {
  expect(answersAlert("Re: New message on Avery's Wedding")).toBe(true);
  expect(answersAlert("RE: [Held for review] Question")).toBe(true);
  expect(answersAlert("Re: Your proposal")).toBe(false);
  expect(clientSubject("Re: New message on Avery's Wedding", "Your proposal for Avery's Wedding")).toBe(
    "Re: Your proposal for Avery's Wedding",
  );
  expect(clientSubject("Re: [Held for review] Hi", "Re: Re: Timeline")).toBe("Re: Timeline");
  expect(clientSubject("Re: New message on X", undefined, "Avery's Wedding")).toBe("Re: Avery's Wedding");
  expect(clientSubject("", undefined, undefined)).toBe("Re: Your project");

  // Once the conversation has a subject, his answer goes under it, whatever
  // subject his own mail had: the relay before it doesn't move it.
  const people: ThreadPeople = { client: { email: "avery@example.com", name: "Avery Lane" }, photographers: [] };
  let n = 0;
  const row = (r: Partial<ThreadRow>): ThreadRow => {
    n += 1;
    const at = new Date(Date.UTC(2027, 0, 1, 0, n)).toISOString();
    return { id: `row-${n}`, direction: "out", kind: "compose", channel: "email", status: "sent", sentAt: at, createdAt: at, ...r };
  };
  expect(
    threadSubject(
      [row({ subject: "Your proposal" }), row({ kind: "relay", subject: "Re: Timeline questions" })],
      people,
    ),
  ).toBe("Your proposal");
  // With none yet, his own subject stands, unless it answers an alert.
  expect(threadSubject([], people)).toBeUndefined();
  expect(clientSubject("Re: Timeline questions", undefined, "Avery's Wedding")).toBe("Re: Timeline questions");
  // The relay that went then starts the conversation's subject.
  expect(threadSubject([row({ kind: "relay", subject: "Re: Timeline questions" })], people)).toBe("Timeline questions");
});

test("mail the site sent itself is recognised by its marker header", () => {
  expect(isSiteMail({ [SITE_MAIL_HEADER]: "site" })).toBe(true);
  expect(isSiteMail({ "x-jpp-sent-by": "Site" })).toBe(true);
  expect(isSiteMail({ "X-Other": "site" })).toBe(false);
  expect(isSiteMail(undefined)).toBe(false);
});

test("the owner's view marks his filed mail that missed the client, names who it was copied to, and offers Release to the client by name", async ({
  adminRequest: request,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const p = await newProject(request, "Filed view");
  const at = (n: number) => new Date(Date.now() - (10 - n) * 60_000).toISOString();
  await addMessage(p.id, { direction: "out", subject: "Your wedding inquiry", body: "OPENING-NOTE from the site.", sentAt: at(1) });
  // Filed from Gmail: to the venue alone, and to the venue with the client copied.
  await addMessage(p.id, {
    direction: "out",
    kind: "imported",
    toAddr: "Riverside Venue <events@venue.example.com>",
    subject: "Load-in",
    body: "VENUE-ONLY load-in is at two.",
    sentAt: at(2),
  });
  await addMessage(p.id, {
    direction: "out",
    kind: "imported",
    toAddr: "Riverside Venue <events@venue.example.com>",
    ccAddr: `E2E Filed view <${p.email}>`,
    subject: "Load-in",
    body: "COPIED-IN the client is copied.",
    sentAt: at(3),
  });
  // A relay that never went is his, but nothing reached anyone.
  await addMessage(p.id, {
    direction: "out",
    kind: "relay",
    status: "failed",
    subject: "Re: Your wedding inquiry",
    body: "FAILED-RELAY never sent.",
    sentAt: at(4),
  });
  // His reply from Gmail held for review: its button names the client.
  await addMessage(p.id, {
    direction: "out",
    kind: "relay",
    status: "unverified",
    subject: "Re: Your wedding inquiry",
    body: "HELD-RELAY waiting for a click.",
    sentAt: at(5),
  });

  await page.goto(`/admin/projects/${p.id}?tab=messages`);
  const rowOf = (text: string) =>
    page.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ hasText: text });
  await expect(rowOf("VENUE-ONLY")).toContainText("Filed from Gmail · Not shown to the client");
  await expect((await openRow(rowOf("VENUE-ONLY"))).getByText("To: events@venue.example.com", { exact: true })).toBeVisible();
  await expect(rowOf("VENUE-ONLY")).not.toContainText("Cc:");
  await expect(rowOf("COPIED-IN")).not.toContainText("Not shown to the client");
  // Each address bare, the client by the first name the project has for them.
  await expect(
    (await openRow(rowOf("COPIED-IN"))).getByText("To: events@venue.example.com · Cc: E2E", { exact: true }),
  ).toBeVisible();
  await expect(rowOf("OPENING-NOTE")).not.toContainText("Not shown to the client");
  await expect(rowOf("FAILED-RELAY")).toContainText("Not sent");
  await expect(rowOf("FAILED-RELAY")).not.toContainText("Not shown to the client");
  await expect((await openRow(rowOf("FAILED-RELAY"))).getByRole("button", { name: /^Release to / })).toHaveCount(0);
  await expect(opened(rowOf("HELD-RELAY")).getByRole("button", { name: "Release to E2E" })).toBeVisible();
});

// ── The thread as the project's people stand now ──

// A row of the thread a page shows, by a text it holds.
const rowIn = (page: Page, text: string) =>
  page.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ hasText: text });
const nextStepOf = (page: Page) => page.getByRole("region", { name: "Next step" });
const ownerView = (id: string) => `/admin/projects/${id}?tab=messages`;
const clientView = (id: string) => `/admin/projects/${id}/client`;
// Minutes ago, in the order given: minute(1) is older than minute(2).
const minute = (n: number) => new Date(Date.now() - (30 - n) * 60_000).toISOString();
// A thread address, as the To of mail that came in on it holds it.
const threadAddress = () => `reply+e2e${Date.now().toString(36)}@${INBOUND_DOMAIN}`;
// A text as a regular expression matches it, character for character.
const esc = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// When each side last wrote on one project, as the client_last_contact view
// (what the board's Today list reads) has it.
const contactOf = async (id: string) => {
  const { data, error } = await testStore()!
    .from("client_last_contact")
    .select("last_in_at, last_out_at")
    .eq("project_id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data ?? {}) as { last_in_at?: string | null; last_out_at?: string | null };
};

test("each row's To and Cc line: the studio reads You to the owner and Julian to the client, a thread address never shows, every other address shows bare, and past five the rest are counted", async ({
  adminRequest: request,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const partner = stampedAddress("partner");
  const p = await newProject(request, "Recipient line", { partner: { email: partner, name: "Sam Lane" } });
  const impostor = stampedAddress("impostor", "evil.test");
  const guests = Array.from({ length: 7 }, (_, i) => stampedAddress(`guest ${i + 1}`));
  await addMessage(p.id, {
    direction: "in",
    toAddr: threadAddress(),
    ccAddr: `Julian Perez <${JULIAN}>`,
    body: "LINE-STUDIO Is the date still open?",
    sentAt: minute(1),
  });
  await addMessage(p.id, {
    direction: "out",
    kind: "imported",
    toAddr: `Another Name <${p.email}>, ${partner}`,
    body: "LINE-COUPLE To the two of them.",
    sentAt: minute(2),
  });
  await addMessage(p.id, {
    direction: "in",
    toAddr: guests.join(", "),
    body: "LINE-SEVEN Everyone on one email.",
    sentAt: minute(3),
  });
  await addMessage(p.id, {
    direction: "out",
    kind: "imported",
    toAddr: `Julian Perez <${impostor}>`,
    ccAddr: p.email,
    body: "LINE-NAMED A display name that isn't his.",
    sentAt: minute(4),
  });
  const seven = `To: ${guests.slice(0, 5).join(", ")} and 2 more`;
  // The line in the row's opened part, the row opened first.
  const line = async (pageNow: Page, row: string, text: string) =>
    (await openRow(rowIn(pageNow, row))).getByText(text, { exact: true });

  await page.goto(ownerView(p.id));
  await expect(await line(page, "LINE-STUDIO", "Cc: You")).toBeVisible();
  await expect(rowIn(page, "LINE-STUDIO")).not.toContainText("To:");
  await expect(rowIn(page, "LINE-STUDIO")).not.toContainText("reply+");
  // The couple by the names the project has for them, never the header's.
  await expect(await line(page, "LINE-COUPLE", "To: E2E, Sam")).toBeVisible();
  await expect(await line(page, "LINE-SEVEN", seven)).toBeVisible();
  await expect(await line(page, "LINE-NAMED", `To: ${impostor} · Cc: E2E`)).toBeVisible();
  await expect(rowIn(page, "LINE-NAMED")).not.toContainText("Julian Perez");

  await page.goto(clientView(p.id));
  await expect(await line(page, "LINE-STUDIO", "Cc: Julian")).toBeVisible();
  await expect(rowIn(page, "LINE-STUDIO")).not.toContainText("reply+");
  await expect(await line(page, "LINE-COUPLE", "To: You, Sam")).toBeVisible();
  await expect(await line(page, "LINE-SEVEN", seven)).toBeVisible();
  await expect(await line(page, "LINE-NAMED", `To: ${impostor} · Cc: You`)).toBeVisible();
});

test("the couple's own rows read You for whoever of them is reading, and the other by first name", async ({
  adminRequest: request,
  adminPage,
  portalPage,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const partner = stampedAddress("partner");
  const p = await newProject(request, "Couple names", { partner: { email: partner, name: "Sam Lane" } });
  await addMessage(p.id, { direction: "in", body: "FROM-CLIENT Can we start at four?", sentAt: minute(1) });
  await addMessage(p.id, { direction: "in", fromAddr: partner, body: "FROM-PARTNER Four works for me too.", sentAt: minute(2) });
  await addMessage(p.id, {
    direction: "in",
    channel: "portal",
    kind: "portal",
    fromAddr: partner,
    body: "PARTNER-POST Adding the shot list here.",
    sentAt: minute(3),
  });
  const who = (page: Page, row: string, name: string) => rowIn(page, row).getByText(name, { exact: true });

  // The owner names the partner as such.
  await adminPage.goto(ownerView(p.id));
  await expect(rowIn(adminPage, "FROM-PARTNER")).toContainText("Sam (partner) · Reply");
  await expect(rowIn(adminPage, "PARTNER-POST")).toContainText("Sam (partner) · Portal");
  for (const row of ["FROM-CLIENT", "FROM-PARTNER", "PARTNER-POST"]) {
    await expect(rowIn(adminPage, row)).not.toContainText("Not shown to the client");
  }

  // View as client reads as the client.
  await adminPage.goto(clientView(p.id));
  await expect(who(adminPage, "FROM-CLIENT", "You")).toBeVisible();
  for (const row of ["FROM-PARTNER", "PARTNER-POST"]) {
    await expect(who(adminPage, row, "Sam")).toBeVisible();
    await expect(who(adminPage, row, "You")).toHaveCount(0);
  }

  // The partner's own portal reads as the partner.
  const portal = await portalPage(partner);
  await portal.goto(`/portal/projects/${p.id}`);
  await expect(who(portal, "FROM-CLIENT", "E2E")).toBeVisible();
  await expect(who(portal, "FROM-CLIENT", "You")).toHaveCount(0);
  for (const row of ["FROM-PARTNER", "PARTNER-POST"]) {
    await expect(who(portal, row, "You")).toBeVisible();
  }
});

test("a Cc person's mail shows to the couple only when one of them was on it, is marked for the owner otherwise, and never counts as the client writing", async ({
  adminRequest: request,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const planner = stampedAddress("planner");
  const p = await newProject(request, "Cc mail", { cc: [planner] });
  await addMessage(p.id, {
    direction: "in",
    fromAddr: planner,
    toAddr: threadAddress(),
    ccAddr: p.email,
    body: "CC-WITH-CLIENT Sharing the venue map.",
    sentAt: minute(1),
  });
  await addMessage(p.id, {
    direction: "in",
    fromAddr: planner,
    toAddr: threadAddress(),
    body: "CC-ALONE Just for you, Julian.",
    sentAt: minute(2),
  });

  await page.goto(ownerView(p.id));
  await expect(rowIn(page, "CC-WITH-CLIENT")).toContainText(`${planner} (Cc) · Reply`);
  await expect(rowIn(page, "CC-WITH-CLIENT")).not.toContainText("Not shown to the client");
  await expect(rowIn(page, "CC-ALONE")).toContainText(`${planner} (Cc) · Reply · Not shown to the client`);
  // Neither is the client writing: the inquiry is still the step.
  await expect(nextStepOf(page)).toContainText("Reply to the inquiry");
  await expect(nextStepOf(page)).not.toContainText("Answer E2E");

  await page.goto(clientView(p.id));
  await expect(rowIn(page, "CC-WITH-CLIENT")).toContainText(planner);
  await expect(rowIn(page, "CC-ALONE")).toHaveCount(0);
});

// The email that started an emailed inquiry is on its thread as the
// client's own, everywhere they and the owner read it, but it's the inquiry,
// not the client writing: the step is the inquiry reply.
test("an emailed inquiry's own email reads as the client's on the thread, in View as client and in their portal, and the next step is the inquiry reply", async ({
  adminRequest: request,
  adminPage,
  portalPage,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const x = await seedEmailInquiry(request, "Founding view", {
    text: "FOUNDING-ROW Are you free June 6, 2027 for our wedding? We'd love to see pricing.",
  });

  await adminPage.goto(ownerView(x.id));
  await expect(rowIn(adminPage, "FOUNDING-ROW")).toContainText("Email to julian@");
  await expect(rowIn(adminPage, "FOUNDING-ROW")).not.toContainText("Not shown to the client");
  await expect(nextStepOf(adminPage)).toContainText("Reply to the inquiry");
  await expect(nextStepOf(adminPage)).not.toContainText("Answer E2E");
  expect((await contactOf(x.id)).last_in_at ?? null).toBeNull();

  // The couple's reads carry none of the site's keys: not the row's mail key,
  // and not the email the project was made from.
  const keysOut = async (page: typeof adminPage) => {
    const html = await page.content();
    expect(html).not.toContain(`mail-${x.id}-`);
    expect(html).not.toMatch(/idempotencyKey|foundingKey|sourceMailId/);
  };

  await adminPage.goto(clientView(x.id));
  await expect(rowIn(adminPage, "FOUNDING-ROW").getByText("You", { exact: true })).toBeVisible();
  await keysOut(adminPage);

  const portal = await portalPage(x.email);
  await portal.goto(`/portal/projects/${x.id}`);
  await expect(rowIn(portal, "FOUNDING-ROW")).toBeVisible();
  await expect(rowIn(portal, "FOUNDING-ROW").getByText("You", { exact: true })).toBeVisible();
  await keysOut(portal);
});

test("a held message's confirm button names who sent it, and of the held mail only a Cc person's is marked as not shown", async ({
  adminRequest: request,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const partner = stampedAddress("partner");
  const planner = stampedAddress("planner");
  const p = await newProject(request, "Held names", { partner: { email: partner, name: "Sam Lane" }, cc: [planner] });
  const held = { direction: "in", status: "unverified", singleSender: true, toAddr: threadAddress() } as const;
  await addMessage(p.id, { ...held, body: "HELD-CLIENT From the client.", sentAt: minute(1) });
  await addMessage(p.id, { ...held, fromAddr: partner, body: "HELD-PARTNER From the partner.", sentAt: minute(2) });
  const plannerRow = await addMessage(p.id, {
    ...held,
    fromAddr: planner,
    ccAddr: p.email,
    body: "HELD-PLANNER From the planner, the client copied.",
    sentAt: minute(3),
  });
  const confirm = (row: string) => opened(rowIn(page, row)).getByRole("button", { name: /^It's from / });

  await page.goto(ownerView(p.id));
  await expect(confirm("HELD-CLIENT")).toHaveText("It's from E2E");
  await expect(confirm("HELD-PARTNER")).toHaveText("It's from Sam");
  await expect(confirm("HELD-PLANNER")).toHaveText(`It's from ${planner}`);
  // The couple's own held mail is only held, and the step names the client.
  for (const row of ["HELD-CLIENT", "HELD-PARTNER"]) {
    await expect(rowIn(page, row)).toContainText("Held for review");
    await expect(rowIn(page, row)).not.toContainText("Not shown to the client");
  }
  await expect(rowIn(page, "HELD-PARTNER")).toContainText("Sam (partner) · Reply");
  await expect(rowIn(page, "HELD-PLANNER")).toContainText(`${planner} (Cc) · Reply · Not shown to the client`);
  await expect(nextStepOf(page)).toContainText("Check E2E's held reply");

  // Confirmed as the planner's: with the client copied, the couple see it now.
  await expect(async () => {
    if (await confirm("HELD-PLANNER").count()) await confirm("HELD-PLANNER").click({ timeout: 2_000 });
    await expect(threadStatus(page)).toHaveText("Confirmed.", { timeout: 5_000 });
  }).toPass();
  await expect(rowIn(page, "HELD-PLANNER")).not.toContainText("Not shown to the client");
  expect(await readMessage(plannerRow, "status, status_detail")).toEqual({
    status: "received",
    status_detail: "Confirmed by you.",
  });
});

test("Release names the people it reaches, and under it anyone it was held for who isn't on the project now", async ({
  adminRequest: request,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const partner = stampedAddress("partner");
  const planner = stampedAddress("planner");
  const p = await newProject(request, "Release names", {
    partner: { email: partner, name: "Sam Lane" },
    cc: [planner],
  });
  const held = { direction: "out", kind: "relay", status: "unverified", subject: "Re: Your wedding inquiry" } as const;
  await addMessage(p.id, { ...held, toAddr: `${p.email}, ${partner}`, body: "HELD-COUPLE For the two of you.", sentAt: minute(1) });
  await addMessage(p.id, {
    ...held,
    toAddr: `${p.email}, ${partner}`,
    ccAddr: planner,
    body: "HELD-ALL For everyone.",
    sentAt: minute(2),
  });
  await addMessage(p.id, { ...held, toAddr: partner, ccAddr: planner, body: "HELD-PARTNER For Sam and the planner.", sentAt: minute(3) });
  const release = (row: string) => opened(rowIn(page, row)).getByRole("button", { name: /^Release to / });
  const notTo = new RegExp(`^Not to ${esc(partner)}: it isn.t on the project now\\. Write to them in Compose\\.$`);

  await page.goto(ownerView(p.id));
  await expect(release("HELD-COUPLE")).toHaveText("Release to E2E and Sam");
  await expect(release("HELD-ALL")).toHaveText("Release to E2E, Sam and the Cc list");
  await expect(release("HELD-PARTNER")).toHaveText("Release to Sam and the Cc list");
  await expect(page.getByText(/^Not to /)).toHaveCount(0);

  // The partner taken off: each names only who's left, and who it won't reach.
  await patchProject(p.id, { partner_email: null });
  await page.reload();
  await expect(release("HELD-COUPLE")).toHaveText("Release to E2E");
  await expect(opened(rowIn(page, "HELD-COUPLE")).getByText(notTo)).toBeVisible();
  await expect(release("HELD-ALL")).toHaveText("Release to E2E and the Cc list");
  await expect(opened(rowIn(page, "HELD-ALL")).getByText(notTo)).toBeVisible();
  // With none of its To left there's nothing to release, though the planner
  // is still on the list: nobody gets a copy addressed only to them.
  await expect(release("HELD-PARTNER")).toHaveCount(0);
  await expect(opened(rowIn(page, "HELD-PARTNER")).getByText(/^Not to /)).toHaveCount(0);
});

test("the partner's mail, portal posts and inquiries count as the couple's until the partner is taken off, then read by bare address, as a stranger's mail does, and stay the owner's", async ({
  adminRequest: request,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const partner = stampedAddress("partner");
  const venue = stampedAddress("venue");
  const p = await newProject(request, "Partner posts", { partner: { email: partner, name: "Sam Lane" } });
  await addMessage(p.id, {
    direction: "in",
    channel: "portal",
    kind: "portal",
    fromAddr: partner,
    body: "PARTNER-POST The playlist is in.",
    sentAt: minute(1),
  });
  await addMessage(p.id, {
    direction: "in",
    kind: "inquiry",
    fromAddr: partner,
    body: "PARTNER-INQUIRY We'd love an engagement session too.",
    sentAt: minute(2),
  });
  // Mail rows keep the From line whole, the sender's own display name in it.
  await addMessage(p.id, {
    direction: "in",
    kind: "reply",
    fromAddr: `Sam Lane <${partner}>`,
    toAddr: threadAddress(),
    body: "PARTNER-MAIL Can we add a first look?",
    sentAt: minute(3),
  });
  // Someone with no role on the project, the client copied.
  await addMessage(p.id, {
    direction: "in",
    kind: "direct",
    fromAddr: `Riverside Venue <${venue}>`,
    toAddr: JULIAN,
    ccAddr: p.email,
    body: "VENUE-MAIL Load-in is at noon.",
    sentAt: minute(4),
  });
  const partnerRows = ["PARTNER-POST", "PARTNER-INQUIRY", "PARTNER-MAIL"];

  await page.goto(ownerView(p.id));
  await expect(rowIn(page, "PARTNER-POST")).toContainText("Sam (partner) · Portal");
  await expect(rowIn(page, "PARTNER-INQUIRY")).toContainText("Sam (partner) · Inquiry form");
  await expect(rowIn(page, "PARTNER-MAIL")).toContainText("Sam (partner) · Reply");
  for (const row of partnerRows) {
    await expect(rowIn(page, row)).not.toContainText("Not shown to the client");
  }
  // A stranger reads by bare address, never the name their mail gave.
  await expect(rowIn(page, "VENUE-MAIL")).toContainText(`${venue} · Email to julian@ · Not shown to the client`);
  await expect(rowIn(page, "VENUE-MAIL")).not.toContainText("Riverside Venue");
  await expect(nextStepOf(page)).toContainText("Answer E2E");
  await page.goto(clientView(p.id));
  for (const row of partnerRows) await expect(rowIn(page, row)).toBeVisible();
  await expect(rowIn(page, "VENUE-MAIL")).toHaveCount(0);

  // Taken off: still on Julian's thread, by bare address, and nobody's writing.
  await patchProject(p.id, { partner_email: null });
  await page.goto(ownerView(p.id));
  await expect(rowIn(page, "PARTNER-POST")).toContainText(`${partner} · Portal · Not shown to the client`);
  await expect(rowIn(page, "PARTNER-INQUIRY")).toContainText(`${partner} · Inquiry form · Not shown to the client`);
  await expect(rowIn(page, "PARTNER-MAIL")).toContainText(`${partner} · Reply · Not shown to the client`);
  for (const row of partnerRows) await expect(rowIn(page, row)).not.toContainText("Sam");
  await expect(nextStepOf(page)).not.toContainText("Answer E2E");
  await page.goto(clientView(p.id));
  await expect(page.getByText("Viewing as the client")).toBeVisible();
  for (const row of partnerRows) await expect(rowIn(page, row)).toHaveCount(0);
});

test("a client's portal posts from an address they've since changed are read by that address and stop counting, as their mail from it does", async ({
  adminRequest: request,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const p = await newProject(request, "Moved address");
  await addMessage(p.id, {
    direction: "in",
    channel: "portal",
    kind: "portal",
    body: "OLD-POST From my old address.",
    sentAt: minute(1),
  });
  await addMessage(p.id, { direction: "in", body: "OLD-MAIL Also by email.", sentAt: minute(2) });

  await page.goto(ownerView(p.id));
  await expect(nextStepOf(page)).toContainText("Answer E2E");
  for (const row of ["OLD-POST", "OLD-MAIL"]) {
    await expect(rowIn(page, row)).not.toContainText("Not shown to the client");
  }

  await patchProject(p.id, { email: stampedAddress("client") });
  await page.goto(ownerView(p.id));
  await expect(rowIn(page, "OLD-POST")).toContainText(`${p.email} · Portal · Not shown to the client`);
  await expect(rowIn(page, "OLD-MAIL")).toContainText(`${p.email} · Reply · Not shown to the client`);
  await expect(nextStepOf(page)).not.toContainText("Answer E2E");
  await page.goto(clientView(p.id));
  await expect(page.getByText("Viewing as the client")).toBeVisible();
  for (const row of ["OLD-POST", "OLD-MAIL"]) await expect(rowIn(page, row)).toHaveCount(0);
});

test("Julian's mail filed from Gmail counts as him writing, and shows to the client, when it named the partner; with no recipient recorded it does neither", async ({
  adminRequest: request,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const partner = stampedAddress("partner");
  const venue = stampedAddress("venue");
  const p = await newProject(request, "Filed to partner", { partner: { email: partner, name: "Sam Lane" } });
  const asked = minute(1);
  await addMessage(p.id, { direction: "in", body: "CLIENT-ASKS Who's bringing the arch?", sentAt: asked });
  await addMessage(p.id, {
    direction: "out",
    kind: "imported",
    subject: "Load-in",
    body: "FILED-NOWHERE No recipient was recorded.",
    sentAt: minute(2),
  });
  // The board reads it the same way: the client's question is their newest
  // writing, and with nothing else of Julian's on the project, nothing counts
  // as him writing.
  const before = await contactOf(p.id);
  expect(Date.parse(String(before.last_in_at))).toBe(Date.parse(asked));
  expect(before.last_out_at ?? null).toBeNull();

  await page.goto(ownerView(p.id));
  await expect(rowIn(page, "FILED-NOWHERE")).toContainText("Filed from Gmail · Not shown to the client");
  await expect(nextStepOf(page)).toContainText("Answer E2E");
  await page.goto(clientView(p.id));
  await expect(rowIn(page, "CLIENT-ASKS")).toBeVisible();
  await expect(rowIn(page, "FILED-NOWHERE")).toHaveCount(0);

  const filedAt = minute(3);
  await addMessage(p.id, {
    direction: "out",
    kind: "imported",
    toAddr: venue,
    ccAddr: partner,
    subject: "Load-in",
    body: "FILED-TO-PARTNER The venue, with Sam copied.",
    sentAt: filedAt,
  });
  expect(Date.parse(String((await contactOf(p.id)).last_out_at))).toBe(Date.parse(filedAt));
  await page.goto(ownerView(p.id));
  await expect(rowIn(page, "FILED-TO-PARTNER")).not.toContainText("Not shown to the client");
  await expect(
    (await openRow(rowIn(page, "FILED-TO-PARTNER"))).getByText(`To: ${venue} · Cc: Sam`, { exact: true }),
  ).toBeVisible();
  await expect(nextStepOf(page)).not.toContainText("Answer E2E");
  await page.goto(clientView(p.id));
  await expect(rowIn(page, "FILED-TO-PARTNER")).toBeVisible();
});

test("Julian's mail from Gmail as julian@ reads as Sent from Gmail with one Sent to line, and only he sees it: never in View as client or the portal, and the couple get no Move", async ({
  adminRequest: request,
  adminPage,
  portalPage,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const venue = stampedAddress("venue");
  const p = await newProject(request, "Gmail send");
  await addMessage(p.id, { direction: "in", body: "CLIENT-ASKS When is load-in?", sentAt: minute(1) });
  await addMessage(p.id, {
    direction: "out",
    kind: "gmail",
    status: "delivered",
    fromAddr: `Julian Perez <${JULIAN}>`,
    toAddr: `${p.email}, ${venue}`,
    subject: "Load-in",
    body: "GMAIL-SEND To you and the venue both.",
    sentAt: minute(2),
  });

  await adminPage.goto(ownerView(p.id));
  await expect(rowIn(adminPage, "GMAIL-SEND")).toContainText("You · Sent from Gmail · Not shown to the client");
  // To, Cc and Bcc can't be told apart: one list, the client by first name.
  await expect(
    (await openRow(rowIn(adminPage, "GMAIL-SEND"))).getByText(`Sent to: E2E, ${venue}`, { exact: true }),
  ).toBeVisible();
  await expect(rowIn(adminPage, "GMAIL-SEND")).not.toContainText("To:");
  await expect(rowIn(adminPage, "GMAIL-SEND")).not.toContainText("Cc:");

  await adminPage.goto(clientView(p.id));
  await expect(rowIn(adminPage, "CLIENT-ASKS")).toBeVisible();
  await expect(rowIn(adminPage, "GMAIL-SEND")).toHaveCount(0);
  await expect(adminPage.getByRole("button", { name: "Move", exact: true })).toHaveCount(0);

  const portal = await portalPage(p.email);
  await portal.goto(`/portal/projects/${p.id}`);
  await expect(rowIn(portal, "CLIENT-ASKS")).toBeVisible();
  await expect(rowIn(portal, "GMAIL-SEND")).toHaveCount(0);
  await expect(portal.getByRole("button", { name: "Move", exact: true })).toHaveCount(0);
  await expect(portal.getByRole("button", { name: "New project from this message" })).toHaveCount(0);
});
