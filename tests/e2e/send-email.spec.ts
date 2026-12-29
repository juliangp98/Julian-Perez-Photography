import { randomUUID } from "node:crypto";
import type { APIRequestContext, Locator } from "@playwright/test";
import { test, expect, hasTestStore, type FakeCall } from "./support/fixtures";
import {
  addMessage,
  deleteMessageByKey,
  freeDay,
  newProject as createProject,
  patchMessage,
  patchProject,
  readMessage,
  readMessageByKey,
  readMessages,
  readProject,
  seedPeople,
  type PeopleSeed,
} from "./support/test-store";
import {
  ADMIN,
  ALERTS,
  bccOf,
  ccOf,
  ccTo,
  freshMessageId,
  headersOf,
  INBOUND_DOMAIN,
  JULIAN,
  noteSent,
  OWNER,
  receive,
  receivedKey,
  recipientsOf,
  responseId,
  seedEmailInquiry,
  sendsUnder,
  sentTo,
  stampedAddress,
  startThread,
  takeKey,
  toOf,
  VERIFIED,
} from "./support/inbound";
import { htmlOf, openComposeBar, SEND_WAIT } from "./support/thread";
import { editor, replaceInRich, richLinks, richText, writeRich } from "./support/rich-text";
import { uniqueFile } from "./support/blob";
import { refusing } from "./support/asked";
import { addSession, bookingMoney, engagementAndWedding } from "./support/bookings";
import { formKeyFor } from "./support/auth-secret";
import { formatHumanDate, shiftDay, studioToday } from "../../src/lib/field-format";
import { projectDisplayName } from "../../src/lib/project-name";
import { mailHash } from "../../src/lib/email/inbound";
import { unfilledParts } from "../../src/lib/rich-text";
import { CLIENT_ALONE_REFUSAL } from "../../src/lib/client-alone";
import { fileKey } from "../../src/lib/uploads";
import type { BookingPayment } from "../../src/lib/bookings";

// Owner-composed pipeline emails (/api/admin/send-email). The owner picks a
// stage template on a project, it prefills, they edit, then send. The recipient
// is resolved server-side from the project id (never trusted from the body).
// Once it has gone, the template moves the project on: its status, its next
// follow-up and the date hold (the rules themselves are in send-effects.spec.ts).
// A stored file's token is its file route link, never its Blob address.
//
// One conversation per project: once the thread has a subject, Compose goes
// as "Re: <thread subject>" unless New subject is on, threads under the
// newest message the client holds whose Message-ID has arrived (never asking
// Resend for one), names the owner's ids too in References, keeps a send
// repeated under its key to one, and copies the owner where his alerts go.
//
// The people on the email: To the client and the partner, Cc the project's
// saved list or the send's own, each Cc address checked before anything
// goes. With anyone in Cc, the form links lose the project's key and the
// thread headers carry only the ids the site and the owner made. Keep saves a
// Cc address on the project once the email has gone and sends the client one
// notice naming it.
//
// The recap, the quote and its follow-up are checked against the date right
// before they go: one whose words promise a date a booked or held wedding has
// is refused, naming the projects on it, and nothing is sent or moved.
//
// Every send the site makes carries the sent_by=site tag, which is how
// Resend's sent side tells it from Julian's own mail from Gmail.
//
// The body comes as the HTML Compose's editor writes (`bodyHtml`): the route
// cleans it, derives its text, and refuses with 422 what it can't send (no
// words, too long, a link that isn't a web, email or phone address). The
// email's HTML part is the cleaned body in the branded layout, its text part
// the derived text, and the row keeps both, the body without the layout. A
// page left open from before posts text (`body`), which goes as it always
// did; most of the API sends here post text for that reason. In the browser
// the body is read as the text the server stores (richText) and its links
// (richLinks), and a filled body is edited in place (replaceInRich).
//
// Real sends, retries and failures are in email-send.spec.ts.

test("send-email: rejects an unauthenticated request", async ({ request }) => {
  const res = await request.post("/api/admin/send-email", {
    headers: { "x-forwarded-for": "10.99.8.1" },
    data: { projectId: "p1", subject: "Hello", body: "Hi there." },
  });
  expect(res.status()).toBe(401);
});

test("send-email: rejects a malformed body when authenticated", async ({ adminRequest: request }) => {
  // Missing the body: a schema violation (400), proving the session was
  // accepted (otherwise this would be 401).
  const res = await request.post("/api/admin/send-email", {
    data: { projectId: "p1" },
  });
  expect(res.status()).toBe(400);
});

test("send-email: rejects a template it doesn't know", async ({ adminRequest: request }) => {
  const res = await request.post("/api/admin/send-email", {
    data: { projectId: "p1", templateId: "hold-the-date", subject: "Hello", body: "Hi there." },
  });
  expect(res.status()).toBe(400);
});

// A fresh wedding project for one test, on a day of its own, with the partner
// and the Cc list when given (written straight onto the project, so no notice
// goes).
const newProject = (request: APIRequestContext, tag: string, people: PeopleSeed = {}) =>
  createProject(request, `Send ${tag}`, { eventDate: freeDay(), ...people });

const send = (request: APIRequestContext, projectId: string, templateId: string) =>
  request.post("/api/admin/send-email", {
    data: { projectId, templateId, subject: "About your wedding", body: "Hi,\n\nA note.\n\nJulian" },
  });

test("send-email: an inquiry reply moves the project on and sets a follow-up", async ({
  adminRequest: request,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(request, "reply");
  const res = await send(request, p.id, "inquiry-reply");
  expect(res.status()).toBe(200);
  const json = await res.json();
  const followUp = shiftDay(studioToday(), { days: 3 });
  expect(json).toMatchObject({
    sent: true,
    moved: { status: "responded", followUpAt: followUp, followUpNote: "Follow up on the inquiry reply" },
  });

  // Sending it again changes nothing that already moved; a recap after the
  // call moves the project to Quote sent.
  expect((await (await send(request, p.id, "inquiry-reply")).json()).moved.status).toBeUndefined();
  const recap = await (await send(request, p.id, "discovery-recap")).json();
  expect(recap.moved.status).toBe("proposal-sent");
  // The built-in services carry no hold days, so no hold starts.
  expect(recap.moved.holdUntil).toBeUndefined();

  await page.goto(`/admin/projects/${p.id}`);
  await expect(page.locator("#project-status")).toHaveValue("proposal-sent");
  await expect(page.getByText(`${formatHumanDate(shiftDay(studioToday(), { days: 6 }))}: Follow up on the quote`)).toBeVisible();
});

test("compose: the recap names the place typed on the inquiry form, and one that isn't a place yet stays a bracket", async ({
  adminRequest: request,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  // The inquiry form files what was typed as the address of this label.
  const recap = async (address: string) => {
    const p = await newProject(request, "typed place");
    await patchProject(p.id, { status: "in-conversation", locations: [{ label: "Venue / location", address }] });
    await page.goto(`/admin/projects/${p.id}?compose=discovery-recap#compose`);
    const body = await editor(page, "Email body");
    await expect.poll(() => richText(body)).toContain("holding it for you");
    return richText(body);
  };

  const named = await recap("The Lake House");
  expect(named).toContain("at The Lake House");
  expect(named).not.toContain("Venue / location");
  const none = await recap("TBD");
  expect(none).toContain("[venue]");
  expect(none).not.toContain("at TBD");
});

test("compose: the recap sends with no proposal link, and the client reads that the quote is in their email", async ({
  adminRequest: request,
  adminPage: page,
  portalPage,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(request, "no proposal");
  await patchProject(p.id, { status: "in-conversation" });

  await page.goto(`/admin/projects/${p.id}?compose=discovery-recap#compose`);
  const body = await editor(page, "Email body");
  await expect.poll(() => richText(body)).toContain("holding it for you");
  const text = await richText(body);
  expect(text).not.toContain("proposalUrl");
  expect(text).not.toContain("Here's everything in full");
  await fillPrompts(body);
  const subject = page.getByRole("textbox", { name: "Subject" });
  await subject.fill((await subject.inputValue()).replace(/\[[^\[\]\n]{1,200}\]/g, "filled in"));
  await page.getByRole("button", { name: "Send to client" }).click();
  const confirmation = page.getByRole("status").filter({ hasText: "Sent to the client." });
  await expect(confirmation).toContainText("Now Quote sent.", SEND_WAIT);
  await expect(confirmation).toContainText(
    `Follow-up on ${formatHumanDate(shiftDay(studioToday(), { days: 6 }))}: Follow up on the quote.`,
  );
  expect(sentTo(await fakes.calls("resend"), p.email)).toHaveLength(1);

  const client = await portalPage(p.email);
  await client.goto(`/portal/projects/${p.id}`);
  await expect(client.getByRole("region", { name: "Your next step" })).toContainText("Your quote is in your email");
});

test("send-email: a 'not available' email archives the project and clears its follow-up and hold", async ({
  adminRequest: request,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(request, "close");
  await send(request, p.id, "inquiry-reply");
  await patchProject(p.id, { hold_until: shiftDay(studioToday(), { days: 5 }) });

  const json = await (await send(request, p.id, "not-available")).json();
  expect(json.moved).toEqual({ status: "archived" });

  await page.goto(`/admin/projects/${p.id}`);
  await expect(page.locator("#project-status")).toHaveValue("archived");
  await expect(page.getByText("None set.")).toBeVisible();
  await expect(page.getByText("No hold running")).toBeVisible();
  // Cleared in the store, not only hidden while closed.
  expect(await readProject(p.id, "hold_until, follow_up_at")).toEqual({ hold_until: null, follow_up_at: null });
});

test("send-email: the contract and retainer tell the client their date is being reserved", async ({
  adminRequest: request,
  portalPage,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(request, "reserve");
  await patchProject(p.id, { status: "proposal-sent", hold_until: shiftDay(studioToday(), { days: 4 }) });
  expect((await (await send(request, p.id, "contract-deposit")).json()).moved.status).toBe("booked");

  const client = await portalPage(p.email);
  await client.goto(`/portal/projects/${p.id}`);
  await expect(client.getByText(/^Step \d+ of \d+: Reserving your date$/)).toBeVisible();
  const next = client.getByRole("region", { name: "Your next step" });
  // Before the Square links are on the project, the client is told they're coming.
  await expect(next).toContainText("Your contract is on its way");
  await patchProject(p.id, {
    documents: [
      { id: "c", type: "contract", label: "Contract", url: "https://links.example.com/contract", uploadedBy: "julian" },
      { id: "i", type: "invoice", label: "Retainer", url: "https://links.example.com/retainer", uploadedBy: "julian" },
    ],
  });
  await client.reload();
  await expect(next).toContainText("Sign your contract and pay the retainer");
  await expect(next.getByRole("link", { name: "Pay the retainer" })).toHaveAttribute(
    "href",
    "https://links.example.com/retainer",
  );
  // The hold has done its job once the date is being reserved.
  await expect(client.getByText("Date held until")).toHaveCount(0);
});

test("compose: a stored contract's link is its file route link, and a Square invoice stays as it is", async ({
  adminRequest: request,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(request, "stored");
  const contract = uniqueFile("portal/", "contract.pdf");
  for (const addDocument of [
    { type: "contract", label: "Contract", url: contract },
    { type: "invoice", label: "Retainer", url: "https://square.link/u/abc123" },
  ]) {
    const res = await request.post("/api/admin/update", { data: { id: p.id, addDocument } });
    expect(res.status()).toBe(200);
  }

  await page.goto(`/admin/projects/${p.id}?compose=contract-deposit#compose`);
  const body = await editor(page, "Email body");
  const contractHref = `https?://[^\\s/]+/files/${p.id}/${fileKey(contract)}`;
  // The agreement and the retainer are links with words, each after its line's
  // own words.
  await expect
    .poll(() => richLinks(body))
    .toContainEqual({ words: "the agreement", href: expect.stringMatching(new RegExp(`^${contractHref}$`)) });
  expect(await richLinks(body)).toContainEqual({ words: "your invoice", href: "https://square.link/u/abc123" });
  const text = await richText(body);
  expect(text).toMatch(new RegExp(`Sign here: the agreement \\(${contractHref}\\)\\n`));
  expect(text).toMatch(/retainer: your invoice \(https:\/\/square\.link\/u\/abc123\)\n/);
  // The Blob address is nowhere: not in the text, not in any link.
  expect(text).not.toContain("blob.vercel-storage.com");
  for (const link of await richLinks(body)) expect(link.href).not.toContain("blob.vercel-storage.com");
});

test("status: closing a project by hand clears its follow-up and hold", async ({
  adminRequest: request,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(request, "lost");
  await send(request, p.id, "inquiry-reply");
  await patchProject(p.id, { hold_until: shiftDay(studioToday(), { days: 4 }) });
  const res = await request.post("/api/admin/update", {
    data: { id: p.id, fields: { status: "lost" } },
  });
  expect(res.status()).toBe(200);

  await page.goto(`/admin/projects/${p.id}`);
  await expect(page.locator("#project-status")).toHaveValue("lost");
  await expect(page.getByText("None set.")).toBeVisible();
  await expect(page.getByText("No hold running")).toBeVisible();
  // Cleared in the store, not only hidden while closed.
  expect(await readProject(p.id, "hold_until, follow_up_at")).toEqual({ hold_until: null, follow_up_at: null });
});

test("compose: a proposal shows what sending does, names the running hold, and confirms what moved", async ({
  adminRequest: request,
  adminPage: page,
  portalPage,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(request, "compose");
  const hold = shiftDay(studioToday(), { days: 9 });
  await patchProject(p.id, { status: "in-conversation", hold_until: hold, package: "Silver" });
  await request.post("/api/admin/update", {
    data: { id: p.id, addDocument: { type: "proposal", label: "Proposal", url: "https://links.example.com/proposal" } },
  });

  await page.goto(`/admin/projects/${p.id}?compose=discovery-recap#compose`);
  const body = await editor(page, "Email body");
  const proposal = { words: "Your proposal", href: "https://links.example.com/proposal" };
  await expect.poll(() => richLinks(body)).toContainEqual(proposal);
  const text = await richText(body);
  expect(text).toContain("\nHere's everything in full:\nYour proposal: https://links.example.com/proposal\n");
  expect(text).toContain(`holding it for you until ${formatHumanDate(hold)}`);
  // The package the project is on, with what it includes, from the service,
  // as a list.
  expect(text).toMatch(/I'd recommend Silver \(\$[\d,]+\):\n- /);
  // What sending does to this project: the hold is already running, so none starts.
  await expect(
    page.getByText(
      `Sending this moves the project to Quote sent and sets a follow-up for ${formatHumanDate(shiftDay(studioToday(), { days: 6 }))}.`,
    ),
  ).toBeVisible();

  // Nothing goes while anything is left in brackets: the template's prompts
  // (and any token the project has no value for) are named.
  await page.getByRole("button", { name: "Send to client" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Fill these in first: " })).toContainText(
    "[One line calling back to something they said on the call.]",
  );
  // Each one is filled in where it stands, so the links stay as they are.
  await fillPrompts(body);
  const subject = page.getByRole("textbox", { name: "Subject" });
  await subject.fill((await subject.inputValue()).replace(/\[[^\[\]\n]{1,200}\]/g, "filled in"));
  await page.getByRole("button", { name: "Send to client" }).click();
  const confirmation = page.getByRole("status").filter({ hasText: "Sent to the client." });
  await expect(confirmation).toContainText("Now Quote sent.", SEND_WAIT);
  await expect(confirmation).toContainText(
    `Follow-up on ${formatHumanDate(shiftDay(studioToday(), { days: 6 }))}: Follow up on the quote.`,
  );
  // The running hold is kept, and the client sees it.
  await expect(confirmation).not.toContainText("Date held until");
  const client = await portalPage(p.email);
  await client.goto(`/portal/projects/${p.id}`);
  await expect(client.getByText("Date held until")).toBeVisible();
  await expect(client.getByText(formatHumanDate(hold), { exact: true })).toBeVisible();
  // The email went with the proposal still a link with its words.
  const [sent] = sentTo(await fakes.calls("resend"), p.email);
  expect(htmlOf(sent)).toMatch(/<a href="https:\/\/links\.example\.com\/proposal"[^>]*>Your proposal<\/a>/);
  expect(String(sent?.body?.text)).toContain("Your proposal: https://links.example.com/proposal\n");
});

// Fills each "[…]" left in a filled body where it stands, one at a time,
// until none is left, so the links around them stay as they are.
async function fillPrompts(body: Locator) {
  for (let turn = 0; ; turn++) {
    const [left] = unfilledParts(await richText(body));
    if (!left) return;
    expect(turn, `still to fill: ${left}`).toBeLessThan(20);
    await replaceInRich(body, left, "filled in");
  }
}

// The site never mails its own reply addresses: a project whose email on file
// is one would send the email straight back in, and round again.
test("send-email: a project whose email is one of the site's own reply addresses isn't mailed", async ({
  adminRequest: request,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const own = `reply+e2e${Date.now()}@in.example.test`;
  const created = await request.post("/api/admin/create-project", {
    data: { email: own, clientName: "E2E Own Address", serviceType: "weddings", force: true },
  });
  const { id } = await created.json();
  const res = await request.post("/api/admin/send-email", {
    data: { projectId: id, subject: "Hello", body: "A note." },
  });
  expect(res.status()).toBe(502);
  expect((await res.json()).error).toBe("Not sent: it was addressed to one of the site's own reply addresses.");
  expect((await fakes.calls("resend")).filter((c) => c.path === "/emails" && [c.body?.to].flat().includes(own))).toEqual([]);
});

// ── The date an email promises ──

test.describe("a quote's date", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const HOLD = "December 20, 2099";
  const OPEN = `Your date is open, and I'm holding it for you until ${HOLD}, so no pressure while you decide.`;
  const HELD = `I know choosing a photographer takes time, so your date is held for you until ${HOLD}.`;
  const STILL = "The hold on your date has ended, but it's still open if you'd like it.";
  const TAKEN = "Your date is booked, but I'd love to find another one with you.";
  const refusal = (says: string) =>
    `This email says the date is ${says}, but it's taken. Say what you can offer. Nothing was sent.`;

  // A lead at In conversation, and another client's project on the same day,
  // as `columns` make it (a booked wedding unless given).
  async function sharing(
    request: APIRequestContext,
    tag: string,
    { serviceType = "weddings", columns = { status: "booked" } }: { serviceType?: string; columns?: Record<string, unknown> } = {},
  ) {
    const day = freeDay();
    const lead = await createProject(request, `Date ${tag}`, { eventDate: day });
    await patchProject(lead.id, { status: "in-conversation" });
    const other = await createProject(request, `Date ${tag} other`, { serviceType, eventDate: day });
    await patchProject(other.id, columns);
    const name = projectDisplayName({ clientName: other.name, serviceType, eventDate: day });
    return { day, lead, other: { ...other, title: name } };
  }
  const quote = (request: APIRequestContext, projectId: string, templateId: string, words: string, key = randomUUID()) =>
    request.post("/api/admin/send-email", {
      data: { projectId, templateId, subject: "Your quote", body: `Hi,\n\n${words}\n\nJulian`, idempotencyKey: key },
    });
  const state = (id: string) => readProject(id, "status, hold_until, follow_up_at, follow_up_note");

  test("the recap, the quote and its follow-up are refused while they promise a booked or held wedding's date, with who has it, and nothing goes or moves", async ({
    adminRequest: request,
    fakes,
  }) => {
    for (const columns of [
      { status: "booked" },
      { status: "proposal-sent", hold_until: shiftDay(studioToday(), { days: 5 }) },
    ]) {
      const { lead, other } = await sharing(request, `refused ${columns.status}`, { columns });
      const before = await state(lead.id);
      for (const [templateId, words, says] of [
        ["discovery-recap", OPEN, "open"],
        ["proposal", OPEN, "open"],
        ["proposal-follow-up", HELD, "held"],
        ["proposal-follow-up", STILL, "still open"],
      ]) {
        const res = await quote(request, lead.id, templateId, words);
        expect(res.status(), `${templateId}: ${says}`).toBe(422);
        expect(await res.json()).toEqual({ error: refusal(says), taken: [{ id: other.id, name: other.title }] });
      }
      expect(sentTo(await fakes.calls("resend"), lead.email)).toEqual([]);
      expect(await readMessages(lead.id, "id")).toEqual([]);
      expect(await state(lead.id)).toEqual(before);

      // The same words are his to send from anything but a quote.
      expect((await quote(request, lead.id, "discovery-invite", OPEN)).status()).toBe(200);
      // A quote that says what he can offer instead goes, and starts no hold.
      const offered = await quote(request, lead.id, "proposal", TAKEN);
      expect(offered.status(), await offered.text()).toBe(200);
      expect((await offered.json()).moved).toMatchObject({ status: "proposal-sent", followUpNote: "Follow up on the quote" });
      expect((await state(lead.id)).hold_until).toBeNull();
    }
  });

  test("a clash that only warns, a closed project or a lead with no hold on the day, and a date that can't be checked stop no quote", async ({
    adminRequest: request,
    fakes,
  }) => {
    // Two short sessions can share a day.
    const day = freeDay();
    const short = await createProject(request, "Date two sessions", { serviceType: "maternity", eventDate: day });
    const beside = await createProject(request, "Date two sessions other", { serviceType: "newborn", eventDate: day });
    await patchProject(beside.id, { status: "booked" });
    // Nobody has it: a lost wedding, and a lead that isn't holding it.
    const lost = await sharing(request, "lost", { columns: { status: "lost" } });
    const asking = await sharing(request, "asking", { columns: { status: "responded" } });
    const undated = await createProject(request, "Date in words", { eventDate: "Fall 2031" });
    for (const p of [short, lost.lead, asking.lead, undated]) {
      const res = await quote(request, p.id, "proposal", OPEN);
      expect(res.status(), `${p.name}: ${await res.text()}`).toBe(200);
      expect((await res.json()).noHold, p.name).toBeUndefined();
      expect(sentTo(await fakes.calls("resend"), p.email), p.name).toHaveLength(1);
    }
  });

  test("a quote that went, sent again under its key, is answered as sent though the date was taken since", async ({
    adminRequest: request,
    fakes,
  }) => {
    const { lead, other } = await sharing(request, "retry", { columns: { status: "responded" } });
    const key = randomUUID();
    const first = await quote(request, lead.id, "proposal", OPEN, key);
    expect(first.status(), await first.text()).toBe(200);
    const went = await first.json();
    await patchProject(other.id, { status: "booked" });

    const again = await quote(request, lead.id, "proposal", OPEN, key);
    expect(again.status(), await again.text()).toBe(200);
    expect(await again.json()).toMatchObject({ sent: true, id: went.id });
    expect(sendsUnder(await fakes.calls("resend"), key)).toHaveLength(1);
    // Under a key of its own it's another email, and is refused.
    const fresh = await quote(request, lead.id, "proposal", OPEN);
    expect(fresh.status()).toBe(422);
    expect((await fresh.json()).error).toBe(refusal("open"));
  });

  test("compose: a taken date shows in the quote and above Send with who has it, and one taken since the page was drawn is refused with the same link", async ({
    adminRequest: request,
    adminPage: page,
    fakes,
  }) => {
    const { lead, other } = await sharing(request, "compose", { columns: { status: "responded" } });
    const warnings = page.getByRole("list", { name: "Before you send" });
    await page.goto(`/admin/projects/${lead.id}?compose=proposal#compose`);
    let body = await editor(page, "Email body");
    // Free: nothing to warn of, and the line waits only for the hold's day,
    // since the service has no hold days.
    await expect.poll(() => richText(body)).toContain("Your date is open, and I'm holding it for you until [holdUntil]");
    await expect(warnings).toHaveCount(0);

    // Booked while the page is open: the send says so, and nothing goes.
    await patchProject(other.id, { status: "booked" });
    await writeRich(body, `Hi,\n\n${OPEN}\n\nJulian`);
    const subject = page.getByRole("textbox", { name: "Subject" });
    await subject.fill("Your quote");
    await page.getByRole("button", { name: "Send to client" }).click();
    await expect(page.getByRole("alert").filter({ hasText: refusal("open") })).toBeVisible(SEND_WAIT);
    const link = (name: string) => page.locator("#compose").getByRole("link", { name });
    await expect(link(other.title).first()).toHaveAttribute("href", `/admin/projects/${other.id}`);
    // The page's own warning catches up, against the words in the box.
    await expect(warnings).toContainText(`This email says the date is open, but this date is taken: Booked: ${other.title}.`);
    expect(sentTo(await fakes.calls("resend"), lead.email)).toEqual([]);

    // The template opens saying the date is taken, in brackets to fill in, and
    // the warning no longer says the email promises it.
    const fresh = await createProject(request, "Date compose fresh", { eventDate: lead.eventDate });
    await page.goto(`/admin/projects/${fresh.id}?compose=proposal#compose`);
    body = await editor(page, "Email body");
    await expect.poll(() => richText(body)).toContain("[This date is taken. Say what you can offer.]");
    await expect(warnings).toContainText(`This date is taken: Booked: ${other.title}.`);
    await expect(warnings.getByRole("link", { name: other.title })).toHaveAttribute("href", `/admin/projects/${other.id}`);
    // An email that says nothing of the date has nothing to warn of.
    await page.goto(`/admin/projects/${fresh.id}?compose=discovery-invite#compose`);
    body = await editor(page, "Email body");
    await expect.poll(() => richText(body)).toContain("Julian");
    await expect(warnings).toHaveCount(0);
  });

  test("a quote noted as sent on a taken date moves the project on with no hold, and the page says none started when one would have", async ({
    adminRequest: request,
    adminPage: page,
  }) => {
    const { lead } = await sharing(request, "noted");
    await patchProject(lead.id, {
      documents: [{ id: "pr", type: "proposal", label: "Proposal", url: "https://links.example.com/pr", uploadedBy: "julian" }],
    });
    // The built-in services carry no hold days, so the answer is given the
    // flag a service with them gets (the rule itself is in
    // send-effects.spec.ts).
    await page.route("**/api/admin/update", async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), noHold: true } });
    });
    await page.goto(`/admin/projects/${lead.id}`);
    const step = page.getByRole("region", { name: "Next step" });
    await expect(step).toContainText("Send the proposal");
    await step.getByRole("button", { name: "Already sent" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Noted as sent." })).toContainText(
      "Noted as sent. No date hold started, since the date is taken.",
    );
    expect(await state(lead.id)).toEqual({
      status: "proposal-sent",
      hold_until: null,
      follow_up_at: shiftDay(studioToday(), { days: 6 }),
      follow_up_note: "Follow up on the quote",
    });
  });

  test("the follow-up on a quote says what's true of the hold: held, ended, or nothing once there was none", async ({
    adminRequest: request,
    adminPage: page,
  }) => {
    const p = await newProject(request, "hold line");
    const hold = shiftDay(studioToday(), { days: 5 });
    const CALL = "If it would help to talk through collections, coverage or the timeline, I'd be happy to find a time:\n";
    const filled = async (columns: Record<string, unknown>) => {
      await patchProject(p.id, columns);
      // From another page: the same address again, with its hash, doesn't reload.
      await page.goto("/admin/projects");
      await page.goto(`/admin/projects/${p.id}?compose=proposal-follow-up#compose`);
      const body = await editor(page, "Email body");
      await expect.poll(() => richText(body)).toContain(CALL);
      return richText(body);
    };
    expect(await filled({ status: "proposal-sent", hold_until: hold })).toContain(
      `I know choosing a photographer takes time, so your date is held for you until ${formatHumanDate(hold)}.\n\n${CALL}`,
    );
    expect(await filled({ hold_until: shiftDay(studioToday(), { days: -3 }) })).toContain(`${STILL}\n\n${CALL}`);
    const none = await filled({ hold_until: null });
    expect(none).not.toMatch(/choosing a photographer|held for you|\[hold/);

    // Closing clears a hold and keeps its day, so a lead that comes back is told
    // it's over, though the day itself may be still ahead.
    const status = async (to: string) => {
      const res = await request.post("/api/admin/update", { data: { id: p.id, fields: { status: to } } });
      expect(res.status(), await res.text()).toBe(200);
    };
    const kept = () => readProject(p.id, "status, hold_until, today_dismissed");
    await patchProject(p.id, { hold_until: hold });
    await status("lost");
    expect(await kept()).toEqual({ status: "lost", hold_until: null, today_dismissed: { [`hold:${hold}`]: studioToday() } });
    await status("proposal-sent");
    expect(await filled({ status: "proposal-sent" })).toContain(`${STILL}\n\n${CALL}`);
    // One he had handled stays handled.
    await patchProject(p.id, { hold_until: hold, today_dismissed: { [`hold:${hold}`]: "handled" } });
    await status("archived");
    expect((await kept()).today_dismissed).toEqual({ [`hold:${hold}`]: "handled" });
  });
});

// ── The follow-ups a send sets and clears ──

test.describe("a send's follow-ups", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const ANNIVERSARY = "Anniversary email";
  const followUp = (id: string) => readProject(id, "follow_up_at, follow_up_note");
  const NONE = { follow_up_at: null, follow_up_note: null };
  const lastNote = async (id: string) =>
    ((await readProject(id, "status_history")).status_history as { note?: string }[] | null)?.at(-1)?.note;
  const CHECK = "Check the questionnaire came back";

  test("the kickoff asks for the questionnaire and waits for it only while there's one to come, and otherwise leaves a follow-up of his own alone", async ({
    adminRequest: request,
    adminPage: page,
  }) => {
    const own = { follow_up_at: shiftDay(studioToday(), { days: 40 }), follow_up_note: "Ask about the album" };
    const waiting = await newProject(request, "kickoff waiting");
    const answered = await newProject(request, "kickoff answered");
    await patchProject(answered.id, { questionnaire_snapshot: JSON.stringify({ gettingReady: "At the inn" }) });
    // A service with no questionnaire.
    const formless = await createProject(request, "Send kickoff no form", { serviceType: "pet", eventDate: freeDay() });
    const over = await createProject(request, "Send kickoff after", { eventDate: shiftDay(studioToday(), { days: -3 }) });

    for (const [p, asks] of [
      [waiting, true],
      [answered, false],
      [formless, false],
      [over, false],
    ] as const) {
      await patchProject(p.id, { status: "contract-signed", ...own });
      await page.goto(`/admin/projects/${p.id}?compose=planning-kickoff#compose`);
      const body = await editor(page, "Email body");
      await expect.poll(() => richText(body), p.name).toContain("You can grab a time to plan the day together here:\n");
      const text = await richText(body);
      expect(text.includes("could you fill out a form for me?"), p.name).toBe(asks);
      expect(text.includes("the planning questionnaire"), p.name).toBe(asks);
      expect(text, p.name).not.toContain("questionnaireAsk");

      const json = await (await send(request, p.id, "planning-kickoff")).json();
      expect(json.moved, p.name).toEqual(
        asks
          ? { status: "planning", followUpAt: shiftDay(studioToday(), { days: 7 }), followUpNote: CHECK }
          : { status: "planning" },
      );
      expect(await followUp(p.id), p.name).toEqual(
        asks ? { follow_up_at: shiftDay(studioToday(), { days: 7 }), follow_up_note: CHECK } : own,
      );
    }

    // The reminder, on the one whose answers are in, waits for nothing.
    const reminded = await (await send(request, answered.id, "questionnaire-reminder")).json();
    expect(reminded.moved).toEqual({});
    expect(await followUp(answered.id)).toEqual(own);
  });

  test("the anniversary email clears its own follow-up on a one-off, and no other", async ({ adminRequest: request }) => {
    const p = await newProject(request, "anniversary");
    const at = studioToday();
    await patchProject(p.id, { status: "complete", follow_up_at: at, follow_up_note: ANNIVERSARY });
    expect((await (await send(request, p.id, "anniversary")).json()).moved).toEqual({ followUpCleared: true });
    expect(await followUp(p.id)).toEqual(NONE);

    const own = { follow_up_at: at, follow_up_note: "Ask about the album" };
    await patchProject(p.id, own);
    expect((await (await send(request, p.id, "anniversary")).json()).moved).toEqual({});
    expect(await followUp(p.id)).toEqual(own);
  });

  test("on a booking, the anniversary email clears it on whichever session holds it, sent or noted as sent, with a note there", async ({
    adminRequest: request,
  }) => {
    const held = { follow_up_at: studioToday(), follow_up_note: ANNIVERSARY };
    const b = await engagementAndWedding(request, "Anniversary sent", {
      engagement: { status: "complete" },
      wedding: { status: "complete", ...held },
    });
    // Sent from the engagement, while the wedding holds it.
    const sent = await (await send(request, b.engagement.id, "anniversary")).json();
    expect(sent.moved).toEqual({ anniversaryCleared: [b.wedding.session] });
    expect(sent.notMoved).toBeUndefined();
    expect(await followUp(b.wedding.id)).toEqual(NONE);
    expect(await lastNote(b.wedding.id)).toBe(`Anniversary email cleared. It was sent from ${b.engagement.session}.`);

    // Noted as sent on the session that holds it: nothing on the other moves.
    await patchProject(b.wedding.id, held);
    await patchProject(b.engagement.id, { follow_up_at: studioToday(), follow_up_note: "Ask about the album" });
    const noted = await request.post("/api/admin/update", { data: { id: b.wedding.id, sent: "anniversary" } });
    expect(noted.status(), await noted.text()).toBe(200);
    expect((await noted.json()).moved).toEqual({ followUpCleared: true });
    expect(await followUp(b.wedding.id)).toEqual(NONE);
    expect(await followUp(b.engagement.id)).toEqual({ follow_up_at: studioToday(), follow_up_note: "Ask about the album" });
  });

  test("a follow-up set or reworded while the email was going stays, here and on another session, and nothing is said of it", async ({
    adminRequest: request,
    fakes,
  }) => {
    const held = { follow_up_at: studioToday(), follow_up_note: ANNIVERSARY };
    const b = await engagementAndWedding(request, "Anniversary changed", {
      engagement: { status: "complete", ...held },
      wedding: { status: "complete" },
    });
    // The email is held at Resend while the follow-up changes under it.
    const during = async (projectId: string, change: () => Promise<unknown>) => {
      const before = sentTo(await fakes.calls("resend"), b.engagement.email).length;
      await fakes.script({ emailSendDelayMs: 4000 });
      try {
        const going = send(request, projectId, "anniversary");
        await expect.poll(async () => sentTo(await fakes.calls("resend"), b.engagement.email).length).toBe(before + 1);
        await change();
        const res = await going;
        expect(res.status(), await res.text()).toBe(200);
        return await res.json();
      } finally {
        await fakes.script({ emailSendDelayMs: 0 });
      }
    };

    // Here: the same day, for something else now.
    const reworded = { follow_up_at: studioToday(), follow_up_note: "Ask about the album" };
    const here = await during(b.engagement.id, () => patchProject(b.engagement.id, reworded));
    expect(here.moved).toEqual({});
    expect(here.notMoved).toBeUndefined();
    expect(await followUp(b.engagement.id)).toEqual(reworded);

    // On another session: read after the email went, so what's there then
    // decides, and one that isn't the anniversary's stays.
    await patchProject(b.engagement.id, held);
    const there = await during(b.wedding.id, () => patchProject(b.engagement.id, reworded));
    expect(there.moved).toEqual({});
    expect(there.notMoved).toBeUndefined();
    expect(await followUp(b.engagement.id)).toEqual(reworded);
  });

  test("the follow-up editor's change is refused once the day or the note it was made against changed", async ({
    adminRequest: request,
  }) => {
    const p = await newProject(request, "expect note");
    const at = shiftDay(studioToday(), { days: 9 });
    await patchProject(p.id, { follow_up_at: at, follow_up_note: "Call the venue" });
    const clear = (expectNote?: string) =>
      request.post("/api/admin/update", { data: { id: p.id, followUp: { at: null, expect: at, ...(expectNote === undefined ? {} : { expectNote }) } } });
    for (const other of ["Call the florist", ""]) {
      const res = await clear(other);
      expect(res.status(), other).toBe(409);
      expect((await res.json()).error).toBe("That follow-up changed since this page loaded.");
    }
    expect((await clear("x".repeat(201))).status()).toBe(400);
    expect(await followUp(p.id)).toEqual({ follow_up_at: at, follow_up_note: "Call the venue" });
    expect((await clear("Call the venue")).status()).toBe(200);
    expect(await followUp(p.id)).toEqual(NONE);
  });
});

// ── One conversation ──

const NOTE = "Hi,\n\nA quick note.\n\nJulian";

// A Compose send on a project, as the panel posts it: a body, and whatever
// else the test names (a subject, New subject, a template, a key).
const compose = (request: APIRequestContext, projectId: string, data: Record<string, unknown> = {}) =>
  request.post("/api/admin/send-email", { data: { projectId, body: NOTE, ...data } });

// Each time Resend was asked for a sent email (GET /emails/<id>). A send
// never asks: Resend's get carries no Message-ID, so one that hasn't arrived
// is passed over for the newest one that has.
const emailReads = (calls: FakeCall[]) => calls.filter((c) => c.method === "GET" && /^\/emails\/[^/]+$/.test(c.path));

// The thread row a send was recorded under, by its Resend id.
async function rowSentAs(projectId: string, resendId: string) {
  const row = (await readMessages(projectId, "id, resend_id, message_id")).find((r) => r.resend_id === resendId);
  expect(row, `no row for ${resendId}`).toBeTruthy();
  return row as { id: string; resend_id: string; message_id: string | null };
}

test.describe("one conversation per project", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("the first subject written is the conversation's, later emails go as Re: it, and New subject starts another", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "subject");
    // No subject yet: one has to be written.
    for (const data of [{}, { subject: "   " }]) {
      const res = await compose(request, p.id, data);
      expect(res.status()).toBe(422);
      expect((await res.json()).error).toBe("Write a subject first.");
    }
    // The first one written becomes the conversation's.
    let res = await compose(request, p.id, { subject: "Your wedding inquiry" });
    expect(await res.json()).toMatchObject({ sent: true, subject: "Your wedding inquiry" });
    // After it, a template goes under it, and a subject typed with the switch
    // off is ignored.
    res = await compose(request, p.id, { templateId: "discovery-invite", subject: "Let's find a time" });
    expect(await res.json()).toMatchObject({ sent: true, subject: "Re: Your wedding inquiry" });
    res = await compose(request, p.id);
    expect(await res.json()).toMatchObject({ sent: true, subject: "Re: Your wedding inquiry" });
    // With New subject on, a subject has to be written, and it's checked as
    // before.
    res = await compose(request, p.id, { newSubject: true });
    expect(res.status()).toBe(422);
    expect((await res.json()).error).toBe("Write a subject first.");
    res = await compose(request, p.id, { newSubject: true, subject: "Your [package] gallery" });
    expect(res.status()).toBe(422);
    expect((await res.json()).error).toBe("Fill these in first: [package].");
    res = await compose(request, p.id, { newSubject: true, subject: "Your gallery is ready" });
    expect(await res.json()).toMatchObject({ sent: true, subject: "Your gallery is ready" });
    // The client answers it, and the next email goes on under it.
    await addMessage(p.id, { direction: "in", subject: "Re: Your gallery is ready", body: "We love them!" });
    res = await compose(request, p.id, { subject: "Something else" });
    expect(await res.json()).toMatchObject({ sent: true, subject: "Re: Your gallery is ready" });

    // What went: each one copied to the owner where his alerts go.
    const sent = sentTo(await fakes.calls("resend"), p.email);
    expect(sent.map((c) => c.body?.subject)).toEqual([
      "Your wedding inquiry",
      "Re: Your wedding inquiry",
      "Re: Your wedding inquiry",
      "Your gallery is ready",
      "Re: Your gallery is ready",
    ]);
    for (const c of sent) expect([c.body?.bcc].flat()).toEqual([OWNER]);
    // What the thread keeps: the subject that went, and the template either way.
    const rows = (await readMessages(p.id, "direction, subject, template, status")).filter((r) => r.direction === "out");
    expect(rows.map((r) => [r.subject, r.template, r.status])).toEqual([
      ["Your wedding inquiry", null, "sent"],
      ["Re: Your wedding inquiry", "discovery-invite", "sent"],
      ["Re: Your wedding inquiry", null, "sent"],
      ["Your gallery is ready", null, "sent"],
      ["Re: Your gallery is ready", null, "sent"],
    ]);
  });

  test("References name the client's ids and the owner's from both columns, and In-Reply-To is the client's newest", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "references");
    const at = (n: number) => new Date(Date.now() - (10 - n) * 60_000).toISOString();
    const id = {
      opening: freshMessageId("opening"),
      reply: freshMessageId("reply"),
      alert: freshMessageId("alert"),
      relay: freshMessageId("relay"),
      original: freshMessageId("original"),
      lastReply: freshMessageId("reply"),
      lastAlert: freshMessageId("alert"),
      venue: freshMessageId("venue"),
    };
    // Each send records who it went to, as sendEmail does, so the client
    // holds it. Julian's opening; his Bcc copy holds the same id.
    await addMessage(p.id, {
      direction: "out",
      subject: "Your wedding inquiry",
      toAddr: p.email,
      messageId: id.opening,
      sentAt: at(1),
    });
    // The client's reply, and the site's alert about it in Julian's Gmail.
    await addMessage(p.id, {
      direction: "in",
      subject: "Re: Your wedding inquiry",
      messageId: id.reply,
      ownerMessageId: id.alert,
      singleSender: true,
      sentAt: at(2),
    });
    // Julian's answer from Gmail, relayed: the relay's own id, and his original's.
    await addMessage(p.id, {
      direction: "out",
      kind: "relay",
      subject: "Re: Your wedding inquiry",
      toAddr: p.email,
      messageId: id.relay,
      ownerMessageId: id.original,
      sentAt: at(3),
    });
    // A note of his from Compose whose Message-ID hasn't arrived; the client
    // writes after it.
    await addMessage(p.id, {
      direction: "out",
      subject: "Re: Your wedding inquiry",
      toAddr: p.email,
      resendId: `fake-email-late-${Date.now().toString(36)}`,
      sentAt: at(3.5),
    });
    await addMessage(p.id, {
      direction: "in",
      subject: "Re: Your wedding inquiry",
      messageId: id.lastReply,
      ownerMessageId: id.lastAlert,
      singleSender: true,
      sentAt: at(4),
    });
    // Newest of all, a venue's mail filed on the thread: the client never had it.
    await addMessage(p.id, {
      direction: "in",
      fromAddr: "Riverside Venue <events@venue.example.com>",
      subject: "Load-in",
      messageId: id.venue,
      sentAt: at(5),
    });

    const before = (await fakes.calls("resend")).length;
    const res = await compose(request, p.id, { subject: "Ignored" });
    expect(await res.json()).toMatchObject({ sent: true, subject: "Re: Your wedding inquiry" });
    const calls = (await fakes.calls("resend")).slice(before);
    // The newest message the client holds is theirs; Resend isn't asked
    // about the note before it, which has no Message-ID yet.
    expect(emailReads(calls)).toEqual([]);
    const headers = headersOf(sentTo(calls, p.email).at(-1));
    // The relay's and the alerts' ids ride in References; In-Reply-To is the
    // client's newest.
    expect(headers["In-Reply-To"]).toBe(id.lastReply);
    expect(headers.References).toBe(
      [id.opening, id.reply, id.alert, id.relay, id.original, id.lastAlert, id.lastReply].join(" "),
    );
    expect(JSON.stringify(headers)).not.toContain(id.venue.slice(1, -1));
    const [sent] = (await readMessages(p.id, "direction, kind, status, in_reply_to")).filter(
      (r) => r.direction === "out" && r.kind === "compose" && r.status === "sent" && r.in_reply_to,
    );
    expect(sent.in_reply_to).toBe(id.lastReply);
  });

  test("after a relay whose Message-ID hasn't arrived, Resend isn't asked: the email goes under the opening, and the relay keeps no id", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await startThread(request, fakes);
    const opening = freshMessageId("opening");
    await noteSent(request, p.resendId, opening);
    // Julian answers from his own address, and it's relayed to the client.
    const original = freshMessageId("julian");
    await receive(request, fakes, p, {
      from: `Julian Perez <${JULIAN}>`,
      authentication: VERIFIED,
      subject: "Re: Opening note",
      text: "Saturday works for us.",
      messageId: original,
    });
    const relay = await readMessageByKey(
      receivedKey(p.id, original, "relay-"),
      "id, kind, status, resend_id, message_id, owner_message_id",
    );
    expect(relay).toMatchObject({ kind: "relay", status: "sent", message_id: null, owner_message_id: original });

    const before = (await fakes.calls("resend")).length;
    const res = await compose(request, p.id);
    expect(await res.json()).toMatchObject({ sent: true, subject: "Re: Opening note" });
    const calls = (await fakes.calls("resend")).slice(before);
    expect(emailReads(calls)).toEqual([]);
    const sent = sentTo(calls, p.email).at(-1);
    expect(sent?.body?.reply_to).toBe(p.replyAddress);
    // Under the opening, the newest email the client holds with a known id;
    // Julian's original rides in References, never in In-Reply-To.
    expect(headersOf(sent)["In-Reply-To"]).toBe(opening);
    expect(headersOf(sent).References).toBe([original, opening].join(" "));
    // Nothing is saved on the relay: its id arrives with its own email.sent
    // event, or the daily check's pass over Resend's list.
    expect((await readMessage(String(relay!.id), "message_id"))?.message_id).toBeNull();
  });

  test("a send after one whose Message-ID hasn't arrived falls back to the older id without asking Resend, keeping reply+", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "late fallback");
    const opening = freshMessageId("opening");
    const first = await (await compose(request, p.id, { subject: "Opening note" })).json();
    await noteSent(request, first.id, opening);
    const { reply_token: token } = await readProject(p.id, "reply_token");
    const replyAddress = `reply+${token}@in.example.test`;

    // Sends once more, the newest send before it still waiting for its
    // Message-ID: Resend isn't asked, and the email goes under the opening's
    // id, with reply+ kept. Returns the new send's id.
    const sendAfter = async () => {
      const before = (await fakes.calls("resend")).length;
      const res = await compose(request, p.id);
      expect(res.status()).toBe(200);
      const json = await res.json();
      expect(json.subject).toBe("Re: Opening note");
      const calls = (await fakes.calls("resend")).slice(before);
      expect(emailReads(calls)).toEqual([]);
      const sent = sentTo(calls, p.email).at(-1);
      expect(sent?.body?.reply_to).toBe(replyAddress);
      expect(headersOf(sent)["In-Reply-To"]).toBe(opening);
      expect(headersOf(sent).References).toBe(opening);
      return json.id as string;
    };

    // The opening's id is known when the second send goes.
    const second = (await (await compose(request, p.id)).json()).id as string;
    // The second's Message-ID hasn't arrived.
    const third = await sendAfter();
    expect((await rowSentAs(p.id, second)).message_id).toBeNull();
    // Nor has the third's, whose row names an email Resend never had.
    const unknown = `fake-email-unknown-${Date.now().toString(36)}`;
    await patchMessage((await rowSentAs(p.id, third)).id, { resend_id: unknown });
    await sendAfter();
  });

  test("a send repeated under its key goes once, on a fresh thread and after its late id was filled", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "repeat");
    const key = randomUUID();
    const once = { subject: "Once", body: "Only once.", idempotencyKey: key };
    const first = await compose(request, p.id, once);
    expect(first.status()).toBe(200);
    const went = await first.json();
    expect(went).toMatchObject({ sent: true, subject: "Once" });
    const reads = async () => emailReads(await fakes.calls("resend")).length;

    // Pressed again: the thread has a subject now and the first send's id is
    // late, so the same email would come out different, but nothing is sent
    // or asked of Resend.
    const readsBefore = await reads();
    const again = await compose(request, p.id, once);
    expect(again.status()).toBe(200);
    expect(await again.json()).toMatchObject({ sent: true, id: went.id, subject: "Once" });
    expect(await reads()).toBe(readsBefore);
    // The first one's late id arrives with its email.sent event...
    const lateId = freshMessageId("once");
    await noteSent(request, went.id, lateId);
    expect((await readMessageByKey(key, "message_id"))?.message_id).toBe(lateId);
    // ...and the first, sent again after that, still goes once.
    const late = await compose(request, p.id, once);
    expect(late.status()).toBe(200);
    expect(await late.json()).toMatchObject({ sent: true, id: went.id, subject: "Once" });
    expect(await reads()).toBe(readsBefore);

    expect(sendsUnder(await fakes.calls("resend"), key)).toHaveLength(1);
    const rows = await readMessages(p.id, "status, idempotency_key");
    expect(rows.filter((r) => r.status === "failed")).toEqual([]);
    expect(rows.filter((r) => r.idempotency_key === key)).toHaveLength(1);
  });

  test("a key Resend took for another email, with no row holding it, may have gone already, and nothing is recorded", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "taken");
    const key = randomUUID();
    await takeKey(key);
    const res = await compose(request, p.id, { subject: "Hello", idempotencyKey: key });
    expect(res.status()).toBe(409);
    expect((await res.json()).error).toBe("This email may have gone already: check the thread.");
    // Resend was asked once and answered 409; no row was written, failed or
    // otherwise.
    const tried = sendsUnder(await fakes.calls("resend"), key).filter((c) => [c.body?.to].flat().includes(p.email));
    expect(tried.map((c) => c.status)).toEqual([409]);
    expect(await readMessages(p.id, "id")).toEqual([]);
  });

  // An emailed inquiry's own email is on its thread as the client's: the
  // first email back goes under its subject and answers its Message-ID,
  // whatever the template's subject, as a reply would.
  test("on an emailed inquiry, the first email goes as Re: their email's subject, In-Reply-To its Message-ID; with no subject, one has to be written", async ({
    adminRequest: request,
    fakes,
  }) => {
    const x = await seedEmailInquiry(request, "Send emailed inquiry", { eventDate: "2027-06-12" });
    const res = await compose(request, x.id, { templateId: "inquiry-reply", subject: "Thanks for reaching out" });
    expect(res.status(), await res.text()).toBe(200);
    expect(await res.json()).toMatchObject({ sent: true, subject: "Re: Wedding photography" });
    const headers = headersOf(sentTo(await fakes.calls("resend"), x.email).at(-1));
    expect(headers["In-Reply-To"]).toBe(x.messageId);
    expect(String(headers.References).split(" ")).toContain(x.messageId);

    const blank = await seedEmailInquiry(request, "Send emailed inquiry no subject", { subject: null });
    const asked = await compose(request, blank.id);
    expect(asked.status()).toBe(422);
    expect((await asked.json()).error).toBe("Write a subject first.");
  });

  test("a thread subject holding brackets, or over 300 characters, goes out with New subject off", async ({
    adminRequest: request,
    fakes,
  }) => {
    const bracketed = await newProject(request, "external");
    await addMessage(bracketed.id, { direction: "in", subject: "RE: [EXTERNAL] Timeline", body: "When do you arrive?" });
    let res = await compose(request, bracketed.id);
    expect(res.status()).toBe(200);
    expect((await res.json()).subject).toBe("Re: [EXTERNAL] Timeline");

    const long = `Our timeline ${"and the family shot list ".repeat(14)}`.trim();
    expect(long.length).toBeGreaterThan(300);
    const lengthy = await newProject(request, "long subject");
    await addMessage(lengthy.id, { direction: "in", subject: `Re: ${long}`, body: "Here's everything." });
    res = await compose(request, lengthy.id);
    expect(res.status()).toBe(200);
    expect((await res.json()).subject).toBe(`Re: ${long}`);

    const calls = await fakes.calls("resend");
    expect(sentTo(calls, bracketed.email).at(-1)?.body?.subject).toBe("Re: [EXTERNAL] Timeline");
    expect(sentTo(calls, lengthy.email).at(-1)?.body?.subject).toBe(`Re: ${long}`);
  });
});

test("compose: a conversation subject that appeared after the page was drawn wins, and Compose says what it went as", async ({
  adminRequest: request,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(request, "drawn");
  await page.goto(`/admin/projects/${p.id}?tab=messages`);
  await openComposeBar(page);
  const panel = page.locator("#compose");
  const subject = panel.getByRole("textbox", { name: "Subject", exact: true });
  const send = panel.getByRole("button", { name: "Send to client" });
  // No conversation yet: the subject is typed, with no switch beside it.
  // The editor mounts once the page has woken up, so nothing typed is lost.
  const body = await editor(panel, "Email body");
  await subject.fill("Hello there");
  await writeRich(body, "Hi,\n\nA quick note about Saturday.\n\nJulian");
  await expect(send).toBeEnabled();
  await expect(panel.getByRole("checkbox", { name: /New subject/ })).toHaveCount(0);

  // Meanwhile the client writes, under a subject of their own.
  await addMessage(p.id, { direction: "in", subject: "Our date", body: "Is June 12 still open?" });
  await send.click();
  await expect(panel.getByText('Sent as "Re: Our date", on the conversation.')).toBeVisible();
  expect(sentTo(await fakes.calls("resend"), p.email).map((c) => c.body?.subject)).toEqual(["Re: Our date"]);
  // From now on Compose shows the conversation's subject, read-only, with
  // New subject off.
  await expect(subject).toHaveValue("Re: Our date");
  await expect(subject).toHaveAttribute("readonly", "");
  await expect(panel.getByRole("checkbox", { name: /New subject/ })).not.toBeChecked();
});

// ── The people on the email ──

// The sends the fake Resend took, whatever it answered.
const posts = (calls: FakeCall[]) => calls.filter((c) => c.method === "POST" && c.path === "/emails");

// A request's own address, so a test that posts many times stays under the
// route's limit when it's run again on a server that's still up.
const freshIp = () => `10.253.${Math.floor(Math.random() * 250)}.${2 + Math.floor(Math.random() * 250)}`;

// The key the client's notice about a kept address goes under: the send's
// key and a hash of the address, so each kept address has its own.
const noticeKey = (sendKey: string, address: string) => `people-${sendKey}-${mailHash(address) ?? address}`;

// The project's activity notes, oldest first.
async function notesOn(projectId: string): Promise<string[]> {
  const history = ((await readProject(projectId, "status_history")).status_history ?? []) as {
    kind?: string;
    note?: string;
  }[];
  return history.filter((e) => e.kind === "note").map((e) => String(e.note));
}

const savedCc = async (projectId: string) => (await readProject(projectId, "cc_emails")).cc_emails;

const STUDIO_OWN = "That's one of the studio's own addresses.";

test.describe("a booking with its own contract and payments", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const added = "2026-12-01T17:00:00.000Z";
  const RETAINER: BookingPayment = {
    id: "r",
    kind: "retainer",
    label: "Retainer",
    amountCents: 84_000,
    url: "https://square.example.com/r",
    paidAt: "2026-12-05",
    addedAt: added,
  };
  const SECOND: BookingPayment = {
    id: "p",
    kind: "payment",
    label: "Second payment",
    amountCents: 98_000,
    dueAt: "2099-06-01",
    url: "https://square.example.com/p",
    addedAt: added,
  };
  const statusOf = async (id: string) => (await readProject(id, "status")).status;
  const lastNote = async (id: string) =>
    ((await readProject(id, "status_history")).status_history as { status?: string; note?: string }[]).at(-1);

  test("the booking welcome moves the sessions at Booked with it, settles their earlier follow-ups and leaves a lead, and Compose says so before and after", async ({
    adminRequest: request,
    adminPage: page,
    fakes,
  }) => {
    const settled = { follow_up_at: "2099-01-05", follow_up_note: "Check the agreement and retainer came in" };
    const b = await engagementAndWedding(request, "Welcome money", {
      wedding: { status: "booked", ...settled },
      engagement: { status: "booked", ...settled },
    });
    const lead = await addSession(request, b.wedding, { serviceType: "maternity", status: "in-conversation" });
    const own = { follow_up_at: "2099-01-06", follow_up_note: "Follow up on the quote" };
    await patchProject(lead.id, own);
    // Its questionnaire moved this one on already: it isn't named as moving,
    // and the follow-up an earlier stage left on it goes too.
    const planning = await addSession(request, b.wedding, { serviceType: "family-portraits", status: "planning" });
    await patchProject(planning.id, { ...own, follow_up_note: "Follow up on the proposal" });
    const archived = await addSession(request, b.wedding, { serviceType: "newborn", status: "booked" });
    await patchProject(archived.id, { status: "archived" });
    await bookingMoney(b.id, { contract_url: "https://square.example.com/c", contract_added_at: added, payments: [RETAINER, SECOND] });

    await page.goto(`/admin/projects/${b.wedding.id}?compose=booking-welcome#compose`);
    const panel = page.locator("#compose");
    await expect(panel).toContainText(
      `Sending this moves the project to Contract signed and clears the follow-up it settles. ` +
        `It moves ${b.engagement.session} to Contract signed too. ` +
        `${lead.name} stays at In conversation. Set it to Booked first if this covers it.`,
    );
    const body = await editor(panel, "Email body");
    await expect.poll(() => richText(body)).toContain("You're booked for:");
    const text = await richText(body);
    for (const name of [b.engagement.session, b.wedding.session, planning.name]) expect(text).toContain(`- ${name}\n`);
    expect(text).toContain("Still to pay:\n- Second payment: $980, due June 1, 2099");
    expect(text).not.toContain(lead.name);
    expect(text).not.toContain(archived.name);
    await expect(panel).not.toContainText(`${archived.name} stays at`);
    await fillPrompts(body);
    await page.getByRole("button", { name: "Send to client" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Sent to the client." })).toContainText(
      `${b.engagement.session} moved to Contract signed too.`,
      SEND_WAIT,
    );

    expect(await statusOf(b.wedding.id)).toBe("contract-signed");
    expect(await statusOf(b.engagement.id)).toBe("contract-signed");
    expect(await statusOf(lead.id)).toBe("in-conversation");
    expect(await statusOf(archived.id)).toBe("archived");
    expect(await lastNote(b.engagement.id)).toMatchObject({ note: `Booking welcome sent on ${b.wedding.session}` });
    expect(await statusOf(planning.id)).toBe("planning");
    for (const id of [b.wedding.id, b.engagement.id, planning.id]) {
      expect(await readProject(id, "follow_up_at, follow_up_note"), id).toEqual({ follow_up_at: null, follow_up_note: null });
    }
    expect(await readProject(lead.id, "follow_up_at, follow_up_note")).toEqual(own);
    // One email went: the other sessions moved with it, and none was sent to.
    expect(sentTo(await fakes.calls("resend"), b.wedding.email)).toHaveLength(1);
  });

  test("a welcome noted as sent another way moves them too, and a session with its own contract moves alone", async ({
    adminRequest: request,
  }) => {
    const money = { contract_url: "https://square.example.com/c", contract_added_at: added, payments: [RETAINER] };
    const noted = await engagementAndWedding(request, "Welcome noted", {
      wedding: { status: "booked" },
      engagement: { status: "booked" },
    });
    const lead = await addSession(request, noted.wedding, { serviceType: "maternity", status: "in-conversation" });
    const archived = await addSession(request, noted.wedding, { serviceType: "newborn", status: "booked" });
    await patchProject(archived.id, { status: "archived" });
    await bookingMoney(noted.id, money);
    const res = await request.post("/api/admin/update", { data: { id: noted.wedding.id, sent: "booking-welcome" } });
    expect(res.status()).toBe(200);
    expect((await res.json()).moved).toMatchObject({ status: "contract-signed", alsoMoved: [noted.engagement.session] });
    expect(await statusOf(noted.engagement.id)).toBe("contract-signed");
    expect(await lastNote(noted.engagement.id)).toMatchObject({ note: `Booking welcome sent on ${noted.wedding.session}` });
    expect(await statusOf(lead.id)).toBe("in-conversation");
    expect(await statusOf(archived.id)).toBe("archived");

    const own = await engagementAndWedding(request, "Welcome own", {
      wedding: { status: "booked" },
      engagement: {
        status: "booked",
        documents: [{ id: "own-c", type: "contract", label: "Contract", url: "https://square.example.com/own", uploadedBy: "julian" }],
      },
    });
    await bookingMoney(own.id, money);
    const alone = await (await send(request, own.engagement.id, "booking-welcome")).json();
    expect(alone.moved.status).toBe("contract-signed");
    expect(alone.moved.alsoMoved).toBeUndefined();
    expect(await statusOf(own.wedding.id)).toBe("booked");
  });

  test("a welcome from a finished session with its own contract moves nobody else, as the booking stood before it went", async ({
    adminRequest: request,
  }) => {
    const b = await engagementAndWedding(request, "Welcome finished", {
      wedding: { status: "booked" },
      engagement: {
        status: "delivered",
        documents: [{ id: "own-c", type: "contract", label: "Contract", url: "https://square.example.com/own", uploadedBy: "julian" }],
      },
    });
    await bookingMoney(b.id, { payments: [RETAINER] });
    const res = await send(request, b.engagement.id, "booking-welcome");
    expect(res.status(), await res.text()).toBe(200);
    const json = await res.json();
    expect(json.sent).toBe(true);
    expect(json.moved?.alsoMoved).toBeUndefined();
    expect(json.notMoved).toBeUndefined();
    expect(await statusOf(b.wedding.id)).toBe("booked");
  });

  test("a reminder opened for one payment names it, links it and says how they're paying, and one opened for a paid payment names the next", async ({
    adminRequest: request,
    adminPage: page,
  }) => {
    const b = await engagementAndWedding(request, "Reminder money", { wedding: { status: "contract-signed", payment_method: "zelle" } });
    const later: BookingPayment = { ...SECOND, id: "l", label: "Final payment", amountCents: 60_000, dueAt: "2099-09-01", url: "https://square.example.com/l" };
    await bookingMoney(b.id, { payments: [RETAINER, SECOND, later] });
    for (const [pay, words, url] of [
      ["l", "your final payment of $600", later.url],
      ["r", "your second payment of $980", SECOND.url],
    ]) {
      await page.goto(`/admin/projects/${b.wedding.id}?compose=payment-reminder&pay=${pay}#compose`);
      const body = await editor(page.locator("#compose"), "Email body");
      await expect.poll(() => richText(body), pay).toContain(`${words} for ${b.label}`);
      expect((await richLinks(body)).map((l) => l.href), pay).toContain(url);
      expect(await richText(body), pay).toContain("Pay by Zelle.");
    }
  });

  test("the contract email on a booking paying by Zelle names the booking's retainer and carries the Zelle line", async ({
    adminRequest: request,
    adminPage: page,
  }) => {
    const b = await engagementAndWedding(request, "Contract Zelle", { wedding: { status: "booked", payment_method: "zelle" } });
    const unpaid: BookingPayment = { ...RETAINER, paidAt: undefined };
    await bookingMoney(b.id, { contract_url: "https://square.example.com/c", payments: [unpaid, SECOND] });
    await page.goto(`/admin/projects/${b.wedding.id}?compose=contract-deposit#compose`);
    const body = await editor(page.locator("#compose"), "Email body");
    await expect.poll(() => richText(body)).toContain("Pay the retainer of $840 for your whole booking:");
    expect((await richLinks(body)).map((l) => l.href)).toContain(unpaid.url);
    expect(await richText(body)).toContain("Pay by Zelle.");
  });

  test("on a one-off with two open invoices, a reminder opened for each names that one", async ({
    adminRequest: request,
    adminPage: page,
  }) => {
    const p = await newProject(request, "two invoices");
    const invoice = (id: string, label: string, dueAt: string) => ({
      id,
      type: "invoice",
      label,
      url: `https://square.example.com/${id}`,
      dueAt,
      uploadedBy: "julian",
    });
    const invoices = [invoice("first", "Retainer", "2099-02-01"), invoice("then", "Balance", "2099-03-01")];
    await patchProject(p.id, { status: "contract-signed", documents: invoices });
    for (const own of invoices) {
      await page.goto(`/admin/projects/${p.id}?compose=payment-reminder&pay=${own.id}#compose`);
      const body = await editor(page.locator("#compose"), "Email body");
      await expect.poll(() => richText(body), own.id).toContain(formatHumanDate(own.dueAt));
      const links = (await richLinks(body)).map((l) => l.href);
      expect(links, own.id).toContain(own.url);
      expect(links, own.id).not.toContain(invoices.find((other) => other !== own)!.url);
    }
  });
});

test.describe("the people on the email", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("the surprise plan reaches the client alone, under its own subject: with a partner on file Compose leaves it out, and a partner, a Cc or the thread's subject refuses the send", async ({
    adminRequest: request,
    adminPage: page,
    fakes,
  }) => {
    const option = () =>
      page.getByRole("combobox", { name: "Email template" }).locator("option", { hasText: "Surprise proposal plan" });
    const alone = await newProject(request, "surprise alone");
    await page.goto(`/admin/projects/${alone.id}?tab=messages`);
    await openComposeBar(page);
    await expect(option()).toHaveCount(1);
    // The thread has a subject that names the shoot: the plan opens with New
    // subject on, and is refused under the thread's.
    expect((await compose(request, alone.id, { subject: "Your engagement" })).status()).toBe(200);
    const plan = { templateId: "surprise-plan", subject: "Details for Saturday" };
    const onThread = await compose(request, alone.id, plan);
    expect(onThread.status()).toBe(422);
    expect((await onThread.json()).error).toBe(CLIENT_ALONE_REFUSAL.subject);
    const copied = await compose(request, alone.id, { ...plan, newSubject: true, cc: [stampedAddress("friend")] });
    expect(copied.status()).toBe(422);
    expect((await copied.json()).error).toBe(CLIENT_ALONE_REFUSAL.people);
    await page.goto(`/admin/projects/${alone.id}?compose=surprise-plan#compose`);
    await expect(page.getByRole("checkbox", { name: /New subject/ })).toBeChecked();
    expect((await compose(request, alone.id, { ...plan, newSubject: true })).status()).toBe(200);
    const went = sentTo(await fakes.calls("resend"), alone.email);
    expect(went.map((c) => c.body?.subject)).toEqual(["Your engagement", "Details for Saturday"]);
    expect(toOf(went[1])).toEqual([alone.email]);
    expect(ccOf(went[1])).toEqual([]);

    const both = await newProject(request, "surprise both", { partner: { email: stampedAddress("partner"), name: "Sam Lane" } });
    await page.goto(`/admin/projects/${both.id}?tab=messages`);
    await openComposeBar(page);
    await expect(option()).toHaveCount(0);
    await page.goto(`/admin/projects/${both.id}?compose=surprise-plan#compose`);
    await expect(option()).toHaveCount(0);
    const refused = await compose(request, both.id, plan);
    expect(refused.status()).toBe(422);
    expect((await refused.json()).error).toBe(CLIENT_ALONE_REFUSAL.people);
    expect(sentTo(await fakes.calls("resend"), both.email)).toEqual([]);
  });

  test("Compose goes To the client and the partner, Cc the saved list, with the owner's copy, and the row records them", async ({
    adminRequest: request,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const planner = stampedAddress("planner");
    const parent = stampedAddress("parent");
    const p = await newProject(request, "people", { partner: { email: partner, name: "Sam Lane" }, cc: [planner, parent] });

    const res = await compose(request, p.id, { subject: "Your wedding" });
    expect(res.status()).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({
      sent: true,
      to: [p.email, partner],
      cc: [planner, parent],
      names: "E2E and Sam",
      unkeyed: false,
      kept: [],
    });

    const [sent] = sentTo(await fakes.calls("resend"), p.email);
    expect(toOf(sent)).toEqual([p.email, partner]);
    expect(ccOf(sent)).toEqual([planner, parent]);
    expect(bccOf(sent)).toEqual([OWNER]);
    expect(String(sent.body?.reply_to)).toMatch(new RegExp(`^reply\\+[a-z0-9]+@${INBOUND_DOMAIN.replace(/\./g, "\\.")}$`));
    const [row] = (await readMessages(p.id, "direction, kind, resend_id, to_addr, cc_addr")).filter(
      (r) => r.direction === "out",
    );
    expect(row).toMatchObject({ kind: "compose", resend_id: json.id });
    expect(recipientsOf(row.to_addr)).toEqual([p.email, partner]);
    expect(recipientsOf(row.cc_addr)).toEqual([planner, parent]);
  });

  test("with no partner and no Cc, To is the client as one address, the payload has no Cc, and a form link keeps its key", async ({
    adminRequest: request,
    fakes,
    baseURL,
  }) => {
    const p = await newProject(request, "alone");
    const link = `${baseURL}/questionnaire/weddings?project=${p.id}&key=${formKeyFor(p.id)}`;
    const res = await compose(request, p.id, { subject: "The questionnaire", body: `Hi,\n\nHere it is: ${link}\n\nJulian` });
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ sent: true, to: [p.email], cc: [], unkeyed: false });

    const [sent] = sentTo(await fakes.calls("resend"), p.email);
    expect(sent.body?.to).toBe(p.email);
    expect(sent.body).not.toHaveProperty("cc");
    expect(sent.body?.bcc).toBe(OWNER);
    expect(String(sent.body?.text)).toContain(`Here it is: ${link}\n`);
  });

  test("with anyone in Cc, the project's form links go without their key, in the one email everyone gets and on the thread", async ({
    adminRequest: request,
    fakes,
    baseURL,
  }) => {
    const planner = stampedAddress("planner");
    const p = await newProject(request, "unkeyed", { cc: [planner] });
    const key = formKeyFor(p.id);
    const form = `${baseURL}/questionnaire/weddings`;
    // A pre-shoot email as the panel fills it, and the same link pasted with
    // its key first.
    const body = [
      "Hi,",
      `When you have a few minutes, the planning questionnaire helps me prepare: ${form}?project=${p.id}&key=${key}`,
      `Here it is again: ${form}?key=${key}&project=${p.id}`,
      "Julian",
    ].join("\n\n");
    const sendKey = randomUUID();
    const res = await compose(request, p.id, {
      subject: "Planning your wedding",
      templateId: "planning-kickoff",
      body,
      idempotencyKey: sendKey,
    });
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ sent: true, to: [p.email], cc: [planner], unkeyed: true });

    // One email: the client's copy is the one the Cc gets.
    const went = sendsUnder(await fakes.calls("resend"), sendKey);
    expect(went).toHaveLength(1);
    expect(toOf(went[0])).toEqual([p.email]);
    expect(ccOf(went[0])).toEqual([planner]);
    const text = String(went[0].body?.text);
    expect(text).not.toContain("key=");
    expect(text.split(`${form}?project=${p.id}\n`)).toHaveLength(3);
    expect(String(went[0].body?.html)).not.toContain(key);
    // The thread keeps what went.
    const stored = String((await readMessageByKey(sendKey, "body_text"))?.body_text);
    expect(stored).toBe(text);
  });

  test("a saved Cc taken off for one send: that send has no Cc, its form link keeps its key, and the saved list stays", async ({
    adminRequest: request,
    fakes,
    baseURL,
  }) => {
    const planner = stampedAddress("planner");
    const p = await newProject(request, "one send", { cc: [planner] });
    const link = `${baseURL}/questionnaire/weddings?project=${p.id}&key=${formKeyFor(p.id)}`;
    const res = await compose(request, p.id, { subject: "Just for you", body: `Hi,\n\n${link}\n\nJulian`, cc: [] });
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ sent: true, cc: [], unkeyed: false });

    const calls = await fakes.calls("resend");
    const [sent] = sentTo(calls, p.email);
    expect(sent.body).not.toHaveProperty("cc");
    expect(String(sent.body?.text)).toContain(link);
    expect(ccTo(calls, planner)).toEqual([]);
    expect(await savedCc(p.id)).toEqual([planner]);
  });

  test("a send with a Cc names none of the Message-IDs the couple or a Cc person made; without one, the client's newest is In-Reply-To", async ({
    adminRequest: request,
    fakes,
  }) => {
    const planner = stampedAddress("planner");
    const p = await newProject(request, "cc ids", { cc: [planner] });
    const at = (n: number) => new Date(Date.now() - (10 - n) * 60_000).toISOString();
    const id = {
      opening: freshMessageId("opening"),
      reply: freshMessageId("reply"),
      alert: freshMessageId("alert"),
      direct: freshMessageId("direct"),
      planner: freshMessageId("planner"),
    };
    // Julian's opening, To the client with the planner copied.
    await addMessage(p.id, {
      direction: "out",
      subject: "Your wedding inquiry",
      toAddr: p.email,
      ccAddr: planner,
      messageId: id.opening,
      sentAt: at(1),
    });
    // The client's reply on the thread, and the site's alert about it in
    // Julian's Gmail.
    await addMessage(p.id, {
      direction: "in",
      subject: "Re: Your wedding inquiry",
      messageId: id.reply,
      ownerMessageId: id.alert,
      singleSender: true,
      sentAt: at(2),
    });
    // The client's mail to julian@, then the planner's with the client copied.
    await addMessage(p.id, {
      direction: "in",
      kind: "direct",
      subject: "Re: Your wedding inquiry",
      toAddr: JULIAN,
      messageId: id.direct,
      sentAt: at(3),
    });
    await addMessage(p.id, {
      direction: "in",
      kind: "direct",
      fromAddr: planner,
      subject: "Re: Your wedding inquiry",
      toAddr: JULIAN,
      ccAddr: p.email,
      messageId: id.planner,
      sentAt: at(4),
    });

    // With the saved Cc: only the site's and Julian's ids, In-Reply-To the
    // newest of those the client holds.
    let res = await compose(request, p.id);
    expect(await res.json()).toMatchObject({ sent: true, subject: "Re: Your wedding inquiry", cc: [planner] });
    const withCc = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(ccOf(withCc)).toEqual([planner]);
    const headers = headersOf(withCc);
    expect(headers["In-Reply-To"]).toBe(id.opening);
    expect(headers.References.split(" ")).toEqual([id.alert, id.opening]);
    for (const theirs of [id.reply, id.direct, id.planner]) {
      expect(JSON.stringify(headers), theirs).not.toContain(theirs.slice(1, -1));
    }

    // Without a Cc, the same thread goes under the newest message the client
    // holds, and the couple's ids ride in References.
    res = await compose(request, p.id, { cc: [] });
    expect(await res.json()).toMatchObject({ sent: true, cc: [] });
    const alone = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(ccOf(alone)).toEqual([]);
    expect(headersOf(alone)["In-Reply-To"]).toBe(id.planner);
    expect(headersOf(alone).References).toContain(id.reply);
  });

  test("Keep: the email carries the address, it's saved after, the client gets one notice naming it, and the next send threads on that notice", async ({
    adminRequest: request,
    fakes,
  }) => {
    const planner = stampedAddress("planner");
    const p = await newProject(request, "keep");
    const sendKey = randomUUID();
    const res = await compose(request, p.id, {
      subject: "Your wedding",
      cc: [planner],
      keep: [planner],
      idempotencyKey: sendKey,
    });
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({
      sent: true,
      cc: [planner],
      kept: [{ email: planner, saved: true, notice: "sent" }],
    });

    const calls = await fakes.calls("resend");
    const [went] = sendsUnder(calls, sendKey);
    expect(ccOf(went)).toEqual([planner]);
    const notices = sendsUnder(calls, noticeKey(sendKey, planner));
    expect(notices).toHaveLength(1);
    const [notice] = notices;
    // To the client alone, after the email it was kept on.
    expect(toOf(notice)).toEqual([p.email]);
    expect(ccOf(notice)).toEqual([]);
    expect(bccOf(notice)).toEqual([]);
    expect(String(notice.body?.subject).startsWith(`I'm copying ${planner} on emails about `)).toBe(true);
    expect(calls.indexOf(went)).toBeLessThan(calls.indexOf(notice));
    // Two emails to the client: the one sent, and the notice.
    expect(sentTo(calls, p.email)).toHaveLength(2);
    expect(await savedCc(p.id)).toEqual([planner]);
    expect(await notesOn(p.id)).toContain(`Cc added: ${planner}.`);
    const noticeId = String(responseId(notice));
    expect(
      (await readMessages(p.id, "kind, status, to_addr, resend_id")).filter((r) => r.kind === "update"),
    ).toEqual([{ kind: "update", status: "sent", to_addr: p.email, resend_id: noticeId }]);

    // The notice's Message-ID arrives with its email.sent event, and the
    // notice is now the newest message the client holds, so the next send
    // answers under it without asking Resend.
    const noticeMessageId = freshMessageId("notice");
    await noteSent(request, noticeId, noticeMessageId);
    const before = (await fakes.calls("resend")).length;
    const next = await compose(request, p.id);
    expect(await next.json()).toMatchObject({ sent: true, subject: "Re: Your wedding", cc: [planner], kept: [] });
    const after = (await fakes.calls("resend")).slice(before);
    expect(emailReads(after)).toEqual([]);
    const followUp = sentTo(after, p.email);
    expect(followUp).toHaveLength(1);
    expect(ccOf(followUp[0])).toEqual([planner]);
    expect(headersOf(followUp[0])["In-Reply-To"]).toBe(noticeMessageId);
  });

  test("Keep on two addresses saves both and sends two notices, one naming each, each under its own key", async ({
    adminRequest: request,
    fakes,
  }) => {
    const planner = stampedAddress("planner");
    const parent = stampedAddress("parent");
    const p = await newProject(request, "keep two");
    const sendKey = randomUUID();
    const res = await compose(request, p.id, {
      subject: "Your wedding",
      cc: [planner, parent],
      keep: [planner, parent],
      idempotencyKey: sendKey,
    });
    expect(res.status()).toBe(200);
    expect((await res.json()).kept).toEqual([
      { email: planner, saved: true, notice: "sent" },
      { email: parent, saved: true, notice: "sent" },
    ]);

    const calls = await fakes.calls("resend");
    expect(noticeKey(sendKey, planner)).not.toBe(noticeKey(sendKey, parent));
    for (const address of [planner, parent]) {
      const notices = sendsUnder(calls, noticeKey(sendKey, address));
      expect(notices, address).toHaveLength(1);
      expect(toOf(notices[0])).toEqual([p.email]);
      expect(String(notices[0].body?.subject).startsWith(`I'm copying ${address} on emails about `)).toBe(true);
    }
    // The email and the two notices; nothing else to the client.
    expect(sentTo(calls, p.email)).toHaveLength(3);
    expect(await savedCc(p.id)).toEqual([planner, parent]);
    const notes = await notesOn(p.id);
    expect(notes).toContain(`Cc added: ${planner}.`);
    expect(notes).toContain(`Cc added: ${parent}.`);
  });

  test("the same send retried after Keep saved reads as repeated: nothing is sent again, nothing changes, and no second notice goes", async ({
    adminRequest: request,
    fakes,
  }) => {
    const planner = stampedAddress("planner");
    const p = await newProject(request, "keep again");
    const once = { subject: "Your wedding", cc: [planner], keep: [planner], idempotencyKey: randomUUID() };
    const first = await (await compose(request, p.id, once)).json();
    expect(first.kept).toEqual([{ email: planner, saved: true, notice: "sent" }]);
    const notesBefore = await notesOn(p.id);

    const again = await compose(request, p.id, once);
    expect(again.status()).toBe(200);
    expect(await again.json()).toMatchObject({ sent: true, id: first.id, kept: [{ email: planner, notice: "none" }] });

    const calls = await fakes.calls("resend");
    expect(sendsUnder(calls, once.idempotencyKey)).toHaveLength(1);
    expect(sendsUnder(calls, noticeKey(once.idempotencyKey, planner))).toHaveLength(1);
    expect(sentTo(calls, p.email)).toHaveLength(2);
    expect(await savedCc(p.id)).toEqual([planner]);
    expect(await notesOn(p.id)).toEqual(notesBefore);
    const kinds = (await readMessages(p.id, "kind")).map((r) => r.kind).sort();
    expect(kinds).toEqual(["compose", "update"]);
  });

  test("Keep when the store can't save the address, or can't note it: the email has gone either way, and the answer says which were saved", async ({
    adminRequest: request,
    fakes,
  }) => {
    for (const [write, kept, cc] of [
      ["POST rpc/add_cc", { saved: false, notice: "none", reason: "Couldn't save it. Add it on the Details tab" }, false],
      ["POST rpc/add_activity", { saved: true, notice: "sent" }, true],
    ] as const) {
      await fakes.reset();
      const planner = stampedAddress("planner");
      const p = await newProject(request, "keep store fails");
      let res!: Awaited<ReturnType<typeof compose>>;
      const refusedOne = await refusing(write, 1, async () => {
        res = await compose(request, p.id, {
          subject: "Your wedding",
          cc: [planner],
          keep: [planner],
          idempotencyKey: randomUUID(),
        });
      });
      expect(refusedOne, write).toBe(true);
      expect(await res.json(), write).toMatchObject({ sent: true, cc: [planner], kept: [{ email: planner, ...kept }] });
      expect(await savedCc(p.id), write).toEqual(cc ? [planner] : []);
      // The email, and the client's notice only for an address that was saved.
      expect(sentTo(await fakes.calls("resend"), p.email), write).toHaveLength(cc ? 2 : 1);
      // The note refused above is the first the send makes: the address's.
      expect(await notesOn(p.id), write).not.toContain(`Cc added: ${planner}.`);
    }
  });

  test("a thread that can't be read stops a send with no subject of its own, and one with a subject typed still goes", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "thread unread");
    let res!: Awaited<ReturnType<typeof compose>>;
    const send = (data: Record<string, unknown>) => async () => {
      res = await compose(request, p.id, data);
    };

    expect(await refusing("client_messages", 1, send({}))).toBe(true);
    expect(res.status()).toBe(503);
    expect(await res.json()).toEqual({ error: "Couldn't read the thread, so nothing was sent. Try again." });
    expect(sentTo(await fakes.calls("resend"), p.email)).toEqual([]);

    expect(await refusing("client_messages", 1, send({ subject: "Your wedding", newSubject: true }))).toBe(true);
    expect(await res.json()).toMatchObject({ sent: true, subject: "Your wedding", to: [p.email] });
    expect(sentTo(await fakes.calls("resend"), p.email)).toHaveLength(1);
  });

  test("Keep without the send's key is refused, and nothing is sent or saved", async ({ adminRequest: request, fakes }) => {
    const planner = stampedAddress("planner");
    const p = await newProject(request, "keep no key");
    const before = posts(await fakes.calls("resend")).length;
    const res = await compose(request, p.id, { subject: "Your wedding", cc: [planner], keep: [planner] });
    expect(res.status()).toBe(400);
    expect(posts(await fakes.calls("resend"))).toHaveLength(before);
    expect(await savedCc(p.id)).toEqual([]);
    expect(await readMessages(p.id, "id")).toEqual([]);
  });

  test("Keep whose notice to the client fails: the email went, the address is saved, and the note says the client wasn't told", async ({
    adminRequest: request,
    fakes,
  }) => {
    const planner = stampedAddress("planner");
    const p = await newProject(request, "keep notice fails");
    const send = { subject: "Your wedding", cc: [planner], idempotencyKey: randomUUID() };
    expect((await compose(request, p.id, send)).status()).toBe(200);
    // Posted again with Keep, the email isn't sent again (its key went), and
    // the fake refuses every try of the notice that follows.
    await fakes.script({ emailFailures: 3 });
    const res = await compose(request, p.id, { ...send, keep: [planner] });
    expect(res.status()).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ sent: true, kept: [{ email: planner, saved: true, notice: "failed" }] });
    expect(json.kept[0].reason).toBeTruthy();

    const calls = await fakes.calls("resend");
    expect(sendsUnder(calls, send.idempotencyKey)).toHaveLength(1);
    expect(sendsUnder(calls, noticeKey(send.idempotencyKey, planner)).map((c) => c.status)).toEqual([503, 503, 503]);
    expect(await savedCc(p.id)).toEqual([planner]);
    expect(await notesOn(p.id)).toContain(`Cc added: ${planner}. E2E wasn't emailed about it.`);
    // The notice that didn't go is on the thread as failed.
    expect(
      (await readMessages(p.id, "kind, status, to_addr")).filter((r) => r.kind === "update"),
    ).toEqual([{ kind: "update", status: "failed", to_addr: p.email }]);
  });

  test("Keep when the saved list filled after the page was drawn: the email goes, the address isn't saved, and no notice goes", async ({
    adminRequest: request,
    fakes,
  }) => {
    const drawn = [1, 2, 3, 4].map((n) => stampedAddress(`guest ${n}`));
    const planner = stampedAddress("planner");
    const p = await newProject(request, "keep full", { cc: drawn });
    // A fifth is saved before Send is pressed on the page that drew four.
    const fifth = stampedAddress("guest 5");
    await seedPeople(p.id, { cc: [...drawn, fifth] });

    const sendKey = randomUUID();
    const res = await compose(request, p.id, {
      subject: "Your wedding",
      cc: [...drawn, planner],
      keep: [planner],
      idempotencyKey: sendKey,
    });
    expect(res.status()).toBe(200);
    expect((await res.json()).kept).toEqual([
      { email: planner, saved: false, notice: "none", reason: "The Cc list holds up to 5 addresses." },
    ]);

    const calls = await fakes.calls("resend");
    const [went] = sendsUnder(calls, sendKey);
    expect(ccOf(went)).toEqual([...drawn, planner]);
    expect(sendsUnder(calls, noticeKey(sendKey, planner))).toEqual([]);
    expect(sentTo(calls, p.email)).toHaveLength(1);
    expect(await savedCc(p.id)).toEqual([...drawn, fifth]);
  });

  test("the project's second photographer may be copied on one send, never kept", async ({
    adminRequest: request,
    fakes,
  }) => {
    const photographer = stampedAddress("second shooter");
    const p = await newProject(request, "photographer cc");
    const added = await request.post("/api/admin/collaborators", {
      data: { action: "add", projectId: p.id, email: photographer },
    });
    expect(added.status()).toBe(200);
    const before = posts(await fakes.calls("resend")).length;

    // Kept (posted directly; the panel offers no Keep for them): refused,
    // naming them, and nothing goes.
    const refused = await compose(request, p.id, {
      subject: "Timeline",
      cc: [photographer],
      keep: [photographer],
      idempotencyKey: randomUUID(),
    });
    expect(refused.status()).toBe(422);
    expect((await refused.json()).error).toBe(
      `${photographer}: They have access as a second photographer. Take them off there first.`,
    );
    expect(posts(await fakes.calls("resend"))).toHaveLength(before);

    // Copied on this send alone: it goes with them in Cc, and the list stays
    // empty.
    const res = await compose(request, p.id, { subject: "Timeline", cc: [photographer] });
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ sent: true, to: [p.email], cc: [photographer], kept: [] });
    const [sent] = sentTo(await fakes.calls("resend"), p.email);
    expect(ccOf(sent)).toEqual([photographer]);
    expect(await savedCc(p.id)).toEqual([]);
  });

  test("a Cc of the client's own address, the partner's or one of the studio's is refused, naming it, and nothing goes", async ({
    adminRequest: request,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await newProject(request, "refused cc", { partner: { email: partner } });
    const replyPlus = `reply+e2e${Date.now().toString(36)}@${INBOUND_DOMAIN}`;
    const before = posts(await fakes.calls("resend")).length;
    const cases: [string, string, string][] = [
      [p.email, p.email, "That's the client's own address."],
      [p.email.toUpperCase(), p.email, "That's the client's own address."],
      [partner, partner, "That's the partner's address. Take it off there first."],
      [JULIAN, JULIAN, STUDIO_OWN],
      [ALERTS, ALERTS, STUDIO_OWN],
      [OWNER, OWNER, STUDIO_OWN],
      [replyPlus, replyPlus, STUDIO_OWN],
    ];
    for (const [address, named, reason] of cases) {
      const res = await request.post("/api/admin/send-email", {
        headers: { "x-forwarded-for": freshIp() },
        data: { projectId: p.id, subject: "Hello", body: NOTE, cc: [address] },
      });
      expect(res.status(), address).toBe(422);
      expect((await res.json()).error, address).toBe(`${named}: ${reason}`);
    }
    expect(posts(await fakes.calls("resend"))).toHaveLength(before);
    expect(await readMessages(p.id, "id")).toEqual([]);
  });

  test("an answer to the partner's invite doesn't give the thread a subject, so Compose still asks for one", async ({
    adminRequest: request,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await startThread(request, fakes, { partner: { email: partner, name: "Sam Lane" }, opening: null });
    const invited = await request.post("/api/admin/people", {
      data: { projectId: p.id, action: "invite-partner", email: partner, key: randomUUID() },
    });
    expect(invited.status(), await invited.text()).toBe(200);
    const [invite] = sentTo(await fakes.calls("resend"), partner);
    expect(invite.body?.reply_to).toBe(p.replyAddress);

    // The partner answers it on the thread.
    await receive(request, fakes, p, {
      from: `Sam Lane <${partner}>`,
      authentication: VERIFIED,
      subject: `Re: ${invite.body?.subject}`,
      text: "Thanks, I'm in.",
    });
    const answers = (await readMessages(p.id, "direction, kind, status, from_addr")).filter((r) => r.direction === "in");
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ kind: "reply", status: "received" });
    expect(recipientsOf(answers[0].from_addr)).toEqual([partner]);

    const res = await compose(request, p.id);
    expect(res.status()).toBe(422);
    expect((await res.json()).error).toBe("Write a subject first.");
  });
});

// ── The body as HTML ──

// A Compose send as the panel posts it: the editor's HTML alone, and
// whatever else the test names (a subject, a key, a Cc, a text `body` beside
// it).
const composeHtml = (request: APIRequestContext, projectId: string, bodyHtml: unknown, data: Record<string, unknown> = {}) =>
  request.post("/api/admin/send-email", { data: { projectId, bodyHtml, ...data } });

// An email with formatting and a named link, as the editor writes it (with
// the attributes it adds to a link), and what the server keeps of it: the
// cleaned body and the text derived from it.
const FORMATTED =
  '<p>Hi,</p><p>Here is <strong>everything</strong> for <em>Saturday</em>, <u>all</u> of it:<br><a href="https://links.example.com/day-plan" target="_blank" rel="noopener noreferrer nofollow" class="x">the day plan</a></p><ul><li><p>First look at two</p></li><li><p>Portraits at four</p></li></ul><blockquote><p>Bring the veil.</p></blockquote><p>Julian</p>';
const FORMATTED_CLEAN =
  '<p>Hi,</p><p>Here is <strong>everything</strong> for <em>Saturday</em>, <u>all</u> of it:<br><a href="https://links.example.com/day-plan">the day plan</a></p><ul><li>First look at two</li><li>Portraits at four</li></ul><blockquote><p>Bring the veil.</p></blockquote><p>Julian</p>';
const FORMATTED_TEXT = [
  "Hi,",
  "",
  "Here is everything for Saturday, all of it:",
  "the day plan: https://links.example.com/day-plan",
  "- First look at two",
  "- Portraits at four",
  "",
  "    Bring the veil.",
  "",
  "Julian",
].join("\n");

test.describe("the body as HTML", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("a Compose send with formatting and named links: the HTML part is the layout around the cleaned body, the text part the derived text, and the row keeps both, the body without the layout", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "html parts");
    const key = randomUUID();
    const res = await composeHtml(request, p.id, FORMATTED, { subject: "Saturday", idempotencyKey: key });
    expect(res.status(), await res.text()).toBe(200);
    expect(await res.json()).toMatchObject({ sent: true, subject: "Saturday" });

    const [went] = sendsUnder(await fakes.calls("resend"), key);
    expect(toOf(went)).toEqual([p.email]);
    // The text part is the text the server derived, never one the browser sent.
    expect(went.body?.text).toBe(FORMATTED_TEXT);
    // The HTML part: the branded layout around the body as it was written,
    // the link showing its words, and nothing the cleaner takes off.
    const html = htmlOf(went);
    expect(html).toMatch(/^<!DOCTYPE html/);
    expect(html).toMatch(/<a href="https:\/\/links\.example\.com\/day-plan"[^>]*>the day plan<\/a>/);
    for (const part of ["<strong>everything</strong>", "<em>Saturday</em>", "<u>all</u>", ">First look at two</li>", ">Bring the veil.</p></blockquote>"]) {
      expect(html).toContain(part);
    }
    expect(html).not.toContain('class="x"');
    expect(html).not.toContain("noopener");
    // The row: the same text, and the cleaned body without the layout.
    expect(await readMessageByKey(key, "kind, body_text, body_html")).toEqual({
      kind: "compose",
      body_text: FORMATTED_TEXT,
      body_html: FORMATTED_CLEAN,
    });
  });

  test("the same send retried carries the same HTML under its key, and is kept once", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "html retry");
    const key = randomUUID();
    const send = () => composeHtml(request, p.id, FORMATTED, { subject: "Saturday", idempotencyKey: key });
    const first = await (await send()).json();
    expect(first).toMatchObject({ sent: true });
    // Its row lost, as when the first answer never came back to be kept: the
    // retry goes to Resend again under the same key, and Resend takes it as
    // the same email only if every byte matches.
    await deleteMessageByKey(key);
    const again = await send();
    expect(again.status(), await again.text()).toBe(200);
    expect(await again.json()).toMatchObject({ sent: true, id: first.id });
    const went = sendsUnder(await fakes.calls("resend"), key);
    expect(went.map((c) => c.status)).toEqual([200, 200]);
    expect(htmlOf(went[1])).toBe(htmlOf(went[0]));
    expect(went[1].body?.text).toBe(went[0].body?.text);
    // Pressed once more with its row kept: nothing goes, and it stays one row.
    expect(await (await send()).json()).toMatchObject({ sent: true, id: first.id });
    expect(sendsUnder(await fakes.calls("resend"), key)).toHaveLength(2);
    const rows = (await readMessages(p.id, "idempotency_key, body_html")).filter((r) => r.idempotency_key === key);
    expect(rows).toEqual([{ idempotency_key: key, body_html: FORMATTED_CLEAN }]);
  });

  test("a page left open posting body only is sent as today, with no body_html", async ({ adminRequest: request, fakes }) => {
    const p = await newProject(request, "text only");
    const key = randomUUID();
    const res = await compose(request, p.id, { subject: "Saturday", idempotencyKey: key });
    expect(res.status()).toBe(200);
    const [went] = sendsUnder(await fakes.calls("resend"), key);
    expect(went.body?.text).toBe(NOTE);
    // Drawn from the text as it always was: its paragraphs, in the layout.
    expect(htmlOf(went)).toContain("A quick note.");
    expect(await readMessageByKey(key, "body_text, body_html")).toEqual({ body_text: NOTE, body_html: null });
  });

  test("body and bodyHtml together, body empty or over its cap: body is ignored and the HTML decides", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "both bodies");
    const html = "<p>HTML-DECIDES The garden works.</p>";
    for (const body of ["", "x".repeat(20_001), "A text the HTML outranks."]) {
      const key = randomUUID();
      const res = await composeHtml(request, p.id, html, { subject: "Saturday", body, idempotencyKey: key });
      expect(res.status(), `body of ${body.length}`).toBe(200);
      const [went] = sendsUnder(await fakes.calls("resend"), key);
      expect(went.body?.text).toBe("HTML-DECIDES The garden works.");
      expect((await readMessageByKey(key, "body_text"))?.body_text).toBe("HTML-DECIDES The garden works.");
    }
    // HTML with no words is refused, whatever text comes beside it.
    const empty = await composeHtml(request, p.id, "<p> </p>", { subject: "Saturday", body: "Words in the text." });
    expect(empty.status()).toBe(422);
    expect((await empty.json()).error).toBe("Write a message first.");
  });

  test("empty, spaces only and empty list items are refused with 422 'Write a message first.', even beside body: ''; a body-only empty post answers 400 as today", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "empty html");
    const before = posts(await fakes.calls("resend")).length;
    for (const bodyHtml of ["", "<p> </p>", "<ul><li></li></ul>"]) {
      for (const data of [{}, { body: "" }]) {
        const res = await composeHtml(request, p.id, bodyHtml, { subject: "Hello", ...data });
        expect(res.status(), JSON.stringify({ bodyHtml, ...data })).toBe(422);
        expect((await res.json()).error).toBe("Write a message first.");
      }
    }
    const textOnly = await compose(request, p.id, { subject: "Hello", body: "" });
    expect(textOnly.status()).toBe(400);
    expect(posts(await fakes.calls("resend"))).toHaveLength(before);
    expect(await readMessages(p.id, "id")).toEqual([]);
  });

  test("a javascript:, data: or relative link posted straight to the route is refused with 422 naming its words, and nothing is sent or kept", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "bad link");
    const before = posts(await fakes.calls("resend")).length;
    for (const href of ["javascript:alert(1)", "data:text/html,hi", "/files/plan.pdf"]) {
      const res = await composeHtml(request, p.id, `<p>See <a href="${href}">the plan</a> today.</p>`, {
        subject: "Hello",
        idempotencyKey: randomUUID(),
      });
      expect(res.status(), href).toBe(422);
      expect((await res.json()).error, href).toBe(
        "This link can't go out: the plan. Use a web address, an email address or a phone number.",
      );
    }
    expect(posts(await fakes.calls("resend"))).toHaveLength(before);
    expect(await readMessages(p.id, "id")).toEqual([]);
  });

  test("text or cleaned HTML over its cap is refused with 422 naming the limit, or the formatting message when only the HTML is over; a body-only post over its cap answers 400; never cut, never sent as text", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "html caps");
    const before = posts(await fakes.calls("resend")).length;
    // Over 20,000 characters of text.
    let res = await composeHtml(request, p.id, `<p>${"a".repeat(20_001)}</p>`, { subject: "Hello" });
    expect(res.status()).toBe(422);
    expect((await res.json()).error).toBe("That's too long to send: keep it under 20,000 characters, links included.");
    // A few thousand characters of text, each word bold: the cleaned HTML is
    // over its 50,000.
    const bold = `<p>${"<strong>a</strong> ".repeat(3_000)}</p>`;
    expect(bold.length).toBeLessThan(100_000);
    res = await composeHtml(request, p.id, bold, { subject: "Hello" });
    expect(res.status()).toBe(422);
    expect((await res.json()).error).toBe("That has too much formatting to send. Shorten it or take some formatting out.");
    // A text body over its cap, as a page left open would post it.
    res = await compose(request, p.id, { subject: "Hello", body: "a".repeat(20_001) });
    expect(res.status()).toBe(400);
    expect(posts(await fakes.calls("resend"))).toHaveLength(before);
    expect(await readMessages(p.id, "id")).toEqual([]);
  });

  test("a malformed request (neither body nor bodyHtml, wrong types, bodyHtml over its raw cap) answers 400, with no row and no alert", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "malformed html");
    const before = posts(await fakes.calls("resend")).length;
    const cases: Record<string, unknown>[] = [
      { subject: "Hello" },
      { subject: "Hello", bodyHtml: 42 },
      { subject: "Hello", bodyHtml: ["<p>Hi.</p>"] },
      { subject: "Hello", body: 7 },
      { subject: "Hello", bodyHtml: `<p>${"a".repeat(100_001)}</p>` },
    ];
    for (const data of cases) {
      const res = await request.post("/api/admin/send-email", { data: { projectId: p.id, ...data } });
      expect(res.status(), JSON.stringify(data).slice(0, 60)).toBe(400);
      expect((await res.json()).error).toBe("Invalid request.");
    }
    expect(posts(await fakes.calls("resend"))).toHaveLength(before);
    expect(await readMessages(p.id, "id")).toEqual([]);
  });

  test("a body over maxBytes answers 413, with no row and no alert", async ({ adminRequest: request, fakes }) => {
    const p = await newProject(request, "too large");
    const before = posts(await fakes.calls("resend")).length;
    const res = await composeHtml(request, p.id, `<p>${"a".repeat(700_000)}</p>`, { subject: "Hello" });
    expect(res.status()).toBe(413);
    expect(posts(await fakes.calls("resend"))).toHaveLength(before);
    expect(await readMessages(p.id, "id")).toEqual([]);
  });

  test("a send with a Cc carries no key, in the href (written &amp;key=), the text or the row", async ({
    adminRequest: request,
    fakes,
    baseURL,
  }) => {
    const planner = stampedAddress("planner");
    const p = await newProject(request, "unkeyed html", { cc: [planner] });
    const key = formKeyFor(p.id);
    const form = `${baseURL}/questionnaire/weddings`;
    const bare = `${form}?project=${p.id}`;
    // The questionnaire as a link and written out, its key after "&amp;" as
    // the editor's HTML has it.
    const bodyHtml = [
      "<p>Hi,</p>",
      `<p>When you have a few minutes, there's one thing that helps me prepare: <a href="${bare}&amp;key=${key}">the planning questionnaire</a></p>`,
      `<p>Here it is again: ${bare}&amp;key=${key}</p>`,
      "<p>Julian</p>",
    ].join("");
    const sendKey = randomUUID();
    const res = await composeHtml(request, p.id, bodyHtml, { subject: "Planning your wedding", idempotencyKey: sendKey });
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ sent: true, to: [p.email], cc: [planner], unkeyed: true });

    const went = sendsUnder(await fakes.calls("resend"), sendKey);
    expect(went).toHaveLength(1);
    expect(ccOf(went[0])).toEqual([planner]);
    const text = String(went[0].body?.text);
    const html = htmlOf(went[0]);
    for (const part of [text, html]) {
      expect(part).not.toContain(key);
      expect(part).not.toMatch(/[?&;]key=/);
    }
    expect(text).toContain(`helps me prepare: the planning questionnaire (${bare})\n`);
    expect(text).toContain(`Here it is again: ${bare}\n`);
    expect(html).toMatch(new RegExp(`<a href="${bare.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*>the planning questionnaire</a>`));
    // The row keeps what went, its HTML keyless too.
    const row = await readMessageByKey(sendKey, "body_text, body_html");
    expect(row?.body_text).toBe(text);
    expect(String(row?.body_html)).not.toContain(key);
    expect(String(row?.body_html)).toContain(`<a href="${bare}">the planning questionnaire</a>`);
  });
});

test.describe("the site's tag", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("every send the site makes carries sent_by=site: Compose, an alert, a relay and the sign-in links", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await startThread(request, fakes);
    // An alert about the client's reply, and Julian's answer relayed.
    await receive(request, fakes, p, { from: p.email, text: "Thursday works.", authentication: VERIFIED });
    await receive(request, fakes, p, { from: ADMIN, text: "See you Thursday.", authentication: VERIFIED });
    // The client's sign-in link.
    const asked = await request.post("/api/portal/request-link", { data: { email: p.email, hp_company: "" } });
    expect(asked.status(), await asked.text()).toBe(200);

    const calls = await fakes.calls("resend");
    const toClient = sentTo(calls, p.email);
    const sends = {
      compose: toClient[0],
      alert: sentTo(calls, OWNER).find((c) => String(c.body?.text).includes("Thursday works.")),
      relay: toClient.find((c) => c.body?.text === "See you Thursday."),
      portalLink: toClient.find((c) => /\/verify\?token=/.test(String(c.body?.text))),
      adminLink: sentTo(calls, ADMIN).find((c) => /\/verify\?token=/.test(String(c.body?.text))),
    };
    for (const [name, send] of Object.entries(sends)) {
      expect(send, name).toBeTruthy();
      expect(send?.body?.tags, name).toEqual([{ name: "sent_by", value: "site" }]);
    }
  });
});
