import { test, expect, hasTestStore } from "./support/fixtures";
import { addMessage, newProject } from "./support/test-store";
import { linkParts } from "../../src/lib/linkify";
import { addressesIn, fromClient, senderLabel, visibleToClient } from "../../src/lib/message-visibility";
import { answersAlert, clientSubject, isSiteMail, SITE_MAIL_HEADER } from "../../src/lib/email/inbound";
import { threadSubject, type ThreadPeople, type ThreadRow } from "../../src/lib/email/thread-mail";

// How a project's thread reads: web addresses become links, the client sees
// only what passed between them and Julian, other senders are named for the
// owner, Julian's answer from Gmail goes under the conversation's subject,
// and mail the site sent itself is recognised. The rules are checked
// directly; the last spec reads the owner's view of a thread, where his own
// filed mail that never reached the client is marked as not shown to them,
// and a held reply of his is released to the client by name.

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
    visibleToClient({ direction: "in", channel: "email", kind: "reply", status: "received", ...m }, CLIENT);
  // Theirs: mail from their address (any case), a portal post, a repeat inquiry.
  expect(msg({ fromAddr: "avery@example.com" })).toBe(true);
  expect(msg({ channel: "portal" })).toBe(true);
  expect(msg({ kind: "inquiry" })).toBe(true);
  // A second photographer's reply, or a venue's mail Julian filed.
  expect(msg({ fromAddr: "Second <second@shooters.com>" })).toBe(false);
  expect(msg({ kind: "imported", fromAddr: "events@venue.com" })).toBe(false);
  // Held or dropped mail stays the owner's, theirs or not.
  expect(msg({ fromAddr: "avery@example.com", status: "unverified" })).toBe(false);
  expect(msg({ fromAddr: "avery@example.com", status: "dropped" })).toBe(false);

  const out = (m: Partial<Parameters<typeof visibleToClient>[0]>) =>
    visibleToClient({ direction: "out", channel: "email", kind: "compose", status: "sent", ...m }, CLIENT);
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

  expect(fromClient({ direction: "in", channel: "email", kind: "reply", fromAddr: "avery@example.com" }, undefined)).toBe(false);
  // Mail to julian@ filed by the Email Worker follows the same address rule.
  expect(msg({ kind: "direct", fromAddr: "Avery <avery@example.com>" })).toBe(true);
  expect(msg({ kind: "direct", fromAddr: "Planner <planner@events.test>" })).toBe(false);
  expect(msg({ kind: "direct", fromAddr: "avery@example.com", status: "unverified" })).toBe(false);
  expect(addressesIn('"Smith, Avery" <A@x.com>; b@y.com')).toEqual(["a@x.com", "b@y.com"]);
});

test("someone else on the thread is named by their display name, else their address", () => {
  expect(senderLabel("Riverside Venue <events@venue.com>")).toBe("Riverside Venue");
  expect(senderLabel('"Sam Lee" <sam@x.com>')).toBe("Sam Lee");
  expect(senderLabel("sam@x.com")).toBe("sam@x.com");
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
  await expect(rowOf("VENUE-ONLY")).not.toContainText("Cc:");
  await expect(rowOf("COPIED-IN")).not.toContainText("Not shown to the client");
  await expect(rowOf("COPIED-IN")).toContainText(`Cc: E2E Filed view <${p.email}>`);
  await expect(rowOf("OPENING-NOTE")).not.toContainText("Not shown to the client");
  await expect(rowOf("FAILED-RELAY")).toContainText("Not sent");
  await expect(rowOf("FAILED-RELAY")).not.toContainText("Not shown to the client");
  await expect(rowOf("FAILED-RELAY").getByRole("button", { name: /^Release to / })).toHaveCount(0);
  await expect(rowOf("HELD-RELAY").getByRole("button", { name: "Release to E2E" })).toBeVisible();
});
