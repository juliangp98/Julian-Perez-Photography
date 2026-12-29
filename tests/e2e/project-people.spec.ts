import { randomUUID } from "node:crypto";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { test, expect, hasTestStore, magicLinkFor, type FakeCall } from "./support/fixtures";
import { ADMIN, ALERTS, INBOUND_DOMAIN, JULIAN, OWNER, headersOf, sentTo, toOf } from "./support/inbound";
import { refusing } from "./support/asked";
import { newBooking } from "./support/bookings";
import { partOf } from "./support/hub";
import {
  newProject,
  patchProject,
  readMessages,
  readProject,
  seedPeople,
  stampedAddress,
} from "./support/test-store";
import { firstUnanswered } from "../../src/lib/questionnaire-merge";
import { getQuestionnaire, type Field } from "../../src/lib/questionnaires";

// The people on a project beside the client: POST /api/admin/people and the
// Details tab's "Who gets the emails" card. The route saves the partner and
// the Cc list one address at a time, refuses an address that can't take the
// role (with the reason as its answer), emails the client a note naming a
// new partner or Cc address (to the client alone, on the thread), and writes
// an activity note for every change. Its invite emails the saved partner a
// one-click sign-in link to the couple's project, from the alerts address,
// with the project's reply address as Reply-To and no row on the thread. Also
// what two changes at once leave behind, and the card in the browser: each
// change confirmed first, the server's reason shown, the fields' accessible
// descriptions and where focus goes when a Cc address is taken off. On a
// booking's sessions the partner is every session's, the refusals name the
// session they were found on, and the Cc list stays each session's. Every
// partner and Cc address is stamped per run. Sentry is off in the suite, so
// its warnings aren't asserted here.

const ROUTE = "/api/admin/people";

type Action = "set-partner" | "remove-partner" | "add-cc" | "remove-cc" | "invite-partner";
const ACTIONS: Action[] = ["set-partner", "remove-partner", "add-cc", "remove-cc", "invite-partner"];

// The reasons an address is refused, as the people table words them.
const REFUSED = {
  notPlain: "Enter one email address, like name@example.com.",
  noClient: "Add the client's email first.",
  client: "That's the client's own address.",
  partner: "That's the partner's address. Take it off there first.",
  cc: "That address is on the Cc list. Take it off there first.",
  photographer: "They have access as a second photographer. Take them off there first.",
  studio: "That's one of the studio's own addresses.",
};
const CC_FULL = "The Cc list holds up to 5 addresses.";
const REJECTED = "Resend refused it (The recipient was rejected.)";

// The card's help texts.
const CC_HELP =
  "Copied on your emails from the site and on the answers it relays. Their replies are filed here. No portal access.";
const partnerHelp = (first: string) =>
  `Gets your emails from the site and the answers it relays, with ${first}. Can write on the thread, and signs in to the client portal with this address.`;

// The client's notices, line by line.
const partnerNotice = (first: string, address: string, label: string) =>
  [
    `Hi ${first}, I added ${address} to ${label} as your partner.`,
    "From now on my emails about it go to you both. They can write to me on this thread, and they can sign in to your client portal with that address, where they'll see the whole project, our earlier messages included.",
    "If you didn't ask for this, reply to this email and I'll take them off.",
  ].join("\n\n");
const ccNotice = (first: string, address: string, label: string) =>
  [
    `Hi ${first}, from now on I'll copy ${address} on my emails about ${label}.`,
    "They'll see those emails and their links, and they can reply. They can't sign in to your client portal, and the questionnaire link they get doesn't show your details.",
    "If you didn't ask for this, reply to this email and I'll stop.",
  ].join("\n\n");

// An em dash, as text or as an HTML entity.
const EM_DASH = /—|&mdash;|&#8212;|&#x2014;/i;

type Answer = { status: number; body: Record<string, unknown> };

// One change posted to the people route, under its own key unless one is given.
async function post(
  request: APIRequestContext,
  projectId: string,
  action: Action,
  email: string,
  key: string = randomUUID(),
): Promise<Answer> {
  const res = await request.post(ROUTE, { data: { projectId, action, email, key } });
  return { status: res.status(), body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

// What a saved change answers.
const saved = (partnerEmail: string | null, ccEmails: string[], notice: "sent" | "failed" | "none" = "sent") => ({
  status: 200,
  body: { ok: true, partnerEmail, ccEmails, notice },
});
const refused = (error: string) => ({ status: 422, body: { error } });

// The sends the fake Resend took, less the owner's own sign-in link (the
// signed-in fixtures ask for one).
const sends = (calls: FakeCall[]) =>
  calls.filter((c) => c.method === "POST" && c.path === "/emails" && !toOf(c).includes(ADMIN));

// The people a project holds now.
async function stored(id: string) {
  const row = await readProject(id, "partner_email, cc_emails");
  return { partner: row.partner_email as string | null, cc: row.cc_emails as string[] };
}

// The activity notes the people route writes (a partner or Cc change, an
// invite), oldest first.
async function peopleNotes(id: string): Promise<string[]> {
  const { status_history: history } = (await readProject(id, "status_history")) as {
    status_history: { kind?: string; note?: string }[];
  };
  return history
    .filter((e) => e.kind === "note" && /^(Partner email |Cc added: |Cc removed: |Portal invite sent to )/.test(e.note ?? ""))
    .map((e) => String(e.note));
}

// The project's own reply address, as its thread mail carries it.
async function threadAddress(id: string): Promise<string> {
  const { reply_token: token } = await readProject(id, "reply_token");
  expect(token, "the project has no reply address").toBeTruthy();
  return `reply+${String(token)}@${INBOUND_DOMAIN}`;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// A weddings questionnaire as the form sends it without the project's link
// (no project id): the client's own name, email and phone, the partner's
// name as typed, and every other required question answered the way the
// form would, one at a time, so a question an earlier answer reveals is
// answered too. Without the link, the answers land on the open weddings
// project of the client's address.
const WEDDINGS = getQuestionnaire("weddings")!;
const answerFor = (f: Field): string | string[] => {
  if (f.type === "checkbox") return [f.options?.[0] ?? "E2E"];
  if (f.type === "date") return "2027-05-02";
  if (f.type === "time") return "12:00";
  if (f.type === "number") return "1";
  if (f.type === "package") return "Still deciding";
  return f.options?.[0] ?? "E2E test";
};
function keylessWeddings(who: { fullName: string; email: string; partnerFullName: string }) {
  const answers: Record<string, string | string[]> = { ...who, phone: "(703) 555-0177" };
  for (let i = 0; i < 500; i++) {
    const missing = firstUnanswered(WEDDINGS, answers);
    if (!missing) break;
    answers[missing.field.id] = answerFor(missing.field);
  }
  expect(firstUnanswered(WEDDINGS, answers)).toBeNull();
  return { service: "weddings", hp_company: "", answers };
}

// From its own address, so a rerun on a server still up stays under the
// questionnaire's submission limit.
const freshAddress = () => `10.249.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;

test.describe("the people route: signed out and bad bodies", () => {
  test("signed out, every action answers 401", async ({ request }) => {
    for (const [n, action] of ACTIONS.entries()) {
      const res = await request.post(ROUTE, {
        data: { projectId: randomUUID(), action, email: stampedAddress("partner"), key: randomUUID() },
        // The first request to the route; under the dev server it compiles first.
        ...(n === 0 ? { timeout: 110_000 } : {}),
      });
      expect(res.status(), action).toBe(401);
    }
  });

  test("signed in, a bad body answers 400", async ({ adminRequest }) => {
    const good = { projectId: randomUUID(), action: "set-partner", email: stampedAddress("partner"), key: randomUUID() };
    const { projectId: _projectId, ...noProject } = good;
    void _projectId;
    for (const data of [
      { ...good, action: "promote" },
      { ...good, key: "not-a-uuid" },
      { ...good, email: "   " },
      noProject,
    ]) {
      const res = await adminRequest.post(ROUTE, { data });
      expect(res.status(), JSON.stringify(data)).toBe(400);
    }
  });
});

test.describe("the people route: saving the partner and the Cc list", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("a project that isn't there answers 404", async ({ adminRequest }) => {
    expect(await post(adminRequest, randomUUID(), "set-partner", stampedAddress("partner"))).toEqual({
      status: 404,
      body: { error: "That project wasn't found." },
    });
  });

  test("setting the partner saves the address trimmed and in lower case, notes it, and emails the client alone, once", async ({
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await newProject(adminRequest, "People Partner Set");
    const key = randomUUID();
    expect(await post(adminRequest, p.id, "set-partner", `  ${partner.toUpperCase()} `, key)).toEqual(
      saved(partner, []),
    );
    expect(await stored(p.id)).toEqual({ partner, cc: [] });

    // One email: the client's notice, To the client alone, from Julian on the
    // project's thread, under the key the change was posted with.
    const calls = sends(await fakes.calls("resend"));
    expect(calls).toHaveLength(1);
    const [notice] = calls;
    expect(notice.body?.to).toBe(p.email);
    expect(notice.body).not.toHaveProperty("cc");
    expect(notice.body).not.toHaveProperty("bcc");
    expect(notice.body?.from).toBe(`Julian Perez <${JULIAN}>`);
    expect(notice.body?.reply_to).toBe(await threadAddress(p.id));
    expect(notice.headers["idempotency-key"]).toBe(`people-${key}`);
    expect(notice.body?.subject).toBe(`I added ${partner} to your wedding`);
    expect(notice.body?.text).toBe(partnerNotice("E2E", partner, "your wedding"));
    for (const part of [notice.body?.subject, notice.body?.text, notice.body?.html].map(String)) {
      expect(part).not.toMatch(EM_DASH);
    }
    expect(await readMessages(p.id, "direction, kind, status, to_addr, cc_addr, subject, idempotency_key")).toEqual([
      {
        direction: "out",
        kind: "update",
        status: "sent",
        to_addr: p.email,
        cc_addr: null,
        subject: `I added ${partner} to your wedding`,
        idempotency_key: `people-${key}`,
      },
    ]);
    expect(await peopleNotes(p.id)).toEqual([`Partner email set to ${partner}.`]);

    // The same change again under its key: nothing is written or sent again.
    expect(await post(adminRequest, p.id, "set-partner", partner, key)).toEqual(saved(partner, [], "none"));
    expect(sends(await fakes.calls("resend"))).toHaveLength(1);
    expect(await peopleNotes(p.id)).toEqual([`Partner email set to ${partner}.`]);
  });

  test("the partner notice names the address and the project, never the client's name or the partner's stored name", async ({
    keyless,
    adminRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "People Unnamed");
    // The questionnaire without the project's link, onto a project with no
    // answers, fills its empty partner's name as typed, trimmed only: here a
    // line break and a link. Posted with no cookies, as a visitor does.
    const typed = "Sam Lane\nhttps://phish.example.test/sign-in";
    const submitted = await keyless.post("/api/questionnaire", {
      headers: { "x-forwarded-for": freshAddress() },
      data: keylessWeddings({ fullName: p.name, email: p.email, partnerFullName: typed }),
    });
    expect(submitted.status()).toBe(200);
    // It filled this project, the line break and the link with it.
    expect(await submitted.json()).toEqual({ ok: true, attachedToProject: false, applied: false });
    const { partner_name: storedName } = await readProject(p.id, "partner_name");
    expect(storedName).toBe(typed);
    expect(String(storedName)).toContain("\n");
    expect(String(storedName)).toContain("https://phish.example.test/sign-in");

    // The questionnaire's own emails went first; the notice is what follows.
    const before = (await fakes.calls("resend")).length;
    const partner = stampedAddress("partner");
    expect(await post(adminRequest, p.id, "set-partner", partner)).toEqual(saved(partner, []));

    const notices = sentTo((await fakes.calls("resend")).slice(before), p.email);
    expect(notices).toHaveLength(1);
    const [notice] = notices;
    const subject = String(notice?.body?.subject);
    const text = String(notice?.body?.text);
    const html = String(notice?.body?.html);
    // No project name: the service names it, never the client.
    expect(subject).toBe(`I added ${partner} to your wedding`);
    expect(text.split("\n\n")[0]).toBe(`Hi E2E, I added ${partner} to your wedding as your partner.`);
    expect(html).toContain(partner);
    for (const part of [subject, text, html]) {
      expect(part).not.toContain(p.name);
      expect(part).not.toContain("Sam Lane");
      expect(part).not.toContain("phish.example.test");
      expect(part).not.toMatch(EM_DASH);
    }
  });

  test("the Cc notice goes to the client alone, with a partner and a Cc list saved, and names the new address only", async ({
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const planner = stampedAddress("planner");
    const parent = stampedAddress("parent");
    const p = await newProject(adminRequest, "People Cc Notice", {
      serviceType: null,
      partner: { email: partner, name: "Sam Lane" },
      cc: [planner],
    });
    expect(await post(adminRequest, p.id, "add-cc", parent)).toEqual(saved(partner, [planner, parent]));
    expect(await stored(p.id)).toEqual({ partner, cc: [planner, parent] });

    const calls = sends(await fakes.calls("resend"));
    expect(calls).toHaveLength(1);
    const [notice] = calls;
    expect(notice.body?.to).toBe(p.email);
    expect(notice.body).not.toHaveProperty("cc");
    expect(notice.body).not.toHaveProperty("bcc");
    // No service either: "your project".
    expect(notice.body?.subject).toBe(`I'm copying ${parent} on emails about your project`);
    expect(notice.body?.text).toBe(ccNotice("E2E", parent, "your project"));
    for (const part of [notice.body?.subject, notice.body?.text, notice.body?.html].map(String)) {
      expect(part).not.toContain(partner);
      expect(part).not.toContain(planner);
      expect(part).not.toContain("Sam Lane");
      expect(part).not.toMatch(EM_DASH);
    }
    expect(await peopleNotes(p.id)).toEqual([`Cc added: ${parent}.`]);
  });

  test("changing the partner names only the new address, and the note says what it replaced", async ({
    adminRequest,
    fakes,
  }) => {
    const before = stampedAddress("partner");
    const after = stampedAddress("partner");
    const p = await newProject(adminRequest, "People Partner Change", { partner: { email: before } });
    expect(await post(adminRequest, p.id, "set-partner", after)).toEqual(saved(after, []));
    expect((await stored(p.id)).partner).toBe(after);

    const notices = sentTo(sends(await fakes.calls("resend")), p.email);
    expect(notices).toHaveLength(1);
    expect(notices[0].body?.subject).toBe(`I added ${after} to your wedding`);
    for (const part of [notices[0].body?.subject, notices[0].body?.text, notices[0].body?.html].map(String)) {
      expect(part).not.toContain(before);
    }
    expect(await peopleNotes(p.id)).toEqual([`Partner email changed from ${before} to ${after}.`]);
  });

  test("an address that can't be the partner or join the Cc list is refused with its reason, and nothing is written or sent", async ({
    adminRequest,
    fakes,
  }) => {
    const planner = stampedAddress("planner");
    const p = await newProject(adminRequest, "People Refused", { cc: [planner] });
    const photographer = stampedAddress("photographer");
    const granted = await adminRequest.post("/api/admin/collaborators", {
      data: { action: "add", projectId: p.id, email: photographer, sendInvite: false },
    });
    expect(granted.status(), await granted.text()).toBe(200);
    const sam = stampedAddress("sam");
    const onStudioDomain = stampedAddress("someone", "julianperezphotography.com");

    // Refused for either role, in any case and with spaces around it.
    const either: [string, string][] = [
      [`  ${p.email.toUpperCase()} `, REFUSED.client],
      [photographer, REFUSED.photographer],
      [JULIAN, REFUSED.studio],
      [ALERTS, REFUSED.studio],
      [OWNER, REFUSED.studio],
      [ADMIN, REFUSED.studio],
      [onStudioDomain, REFUSED.studio],
      [onStudioDomain.replace("julianperezphotography.com", "JulianPerezPhotography.com"), REFUSED.studio],
      [`reply+x@${INBOUND_DOMAIN}`, REFUSED.studio],
      [`"Sam" <${sam}>`, REFUSED.notPlain],
      [`a,${stampedAddress("b")}`, REFUSED.notPlain],
    ];
    for (const [email, reason] of [...either, [planner, REFUSED.cc] as [string, string]]) {
      expect(await post(adminRequest, p.id, "set-partner", email), `set-partner ${email}`).toEqual(refused(reason));
    }
    for (const [email, reason] of either) {
      expect(await post(adminRequest, p.id, "add-cc", email), `add-cc ${email}`).toEqual(refused(reason));
    }
    // The partner's own address can't join the Cc list.
    const partner = stampedAddress("partner");
    await seedPeople(p.id, { partner: { email: partner } });
    expect(await post(adminRequest, p.id, "add-cc", partner)).toEqual(refused(REFUSED.partner));

    expect(await stored(p.id)).toEqual({ partner, cc: [planner] });
    expect(await peopleNotes(p.id)).toEqual([]);
    expect(sends(await fakes.calls("resend"))).toEqual([]);
    expect(await readMessages(p.id, "id")).toEqual([]);
  });

  test("a project with no client email refuses a partner and a Cc address", async ({ adminRequest, fakes }) => {
    const p = await newProject(adminRequest, "People No Client");
    await patchProject(p.id, { email: "" });
    try {
      expect(await post(adminRequest, p.id, "set-partner", stampedAddress("partner"))).toEqual(
        refused(REFUSED.noClient),
      );
      expect(await post(adminRequest, p.id, "add-cc", stampedAddress("planner"))).toEqual(refused(REFUSED.noClient));
      expect(await stored(p.id)).toEqual({ partner: null, cc: [] });
      expect(await peopleNotes(p.id)).toEqual([]);
      expect(sends(await fakes.calls("resend"))).toEqual([]);
    } finally {
      // Back on its reserved-domain address, so the suite's reset clears it.
      await patchProject(p.id, { email: p.email });
    }
  });

  test("a sixth Cc address is refused", async ({ adminRequest, fakes }) => {
    const five = [1, 2, 3, 4, 5].map((n) => stampedAddress(`cc ${n}`));
    const p = await newProject(adminRequest, "People Sixth Cc", { cc: five });
    expect(await post(adminRequest, p.id, "add-cc", stampedAddress("cc 6"))).toEqual(refused(CC_FULL));
    expect((await stored(p.id)).cc).toEqual(five);
    expect(await peopleNotes(p.id)).toEqual([]);
    expect(sends(await fakes.calls("resend"))).toEqual([]);
  });

  test("the first Cc address on an empty list is saved, and removing the last leaves the list empty", async ({
    adminRequest,
    fakes,
  }) => {
    const planner = stampedAddress("planner");
    const p = await newProject(adminRequest, "People First Cc");
    expect((await stored(p.id)).cc).toEqual([]);
    expect(await post(adminRequest, p.id, "add-cc", planner)).toEqual(saved(null, [planner]));
    expect((await stored(p.id)).cc).toEqual([planner]);
    expect(await post(adminRequest, p.id, "remove-cc", planner)).toEqual(saved(null, [], "none"));
    expect((await stored(p.id)).cc).toEqual([]);
    expect(await peopleNotes(p.id)).toEqual([`Cc added: ${planner}.`, `Cc removed: ${planner}.`]);
    // The add's notice; the removal emails no one.
    expect(sentTo(sends(await fakes.calls("resend")), p.email)).toHaveLength(1);
  });

  test("the same Cc address added twice, or removing one that isn't on the list, changes nothing and emails no one again", async ({
    adminRequest,
    fakes,
  }) => {
    const planner = stampedAddress("planner");
    const p = await newProject(adminRequest, "People Cc Twice");
    expect(await post(adminRequest, p.id, "add-cc", planner)).toEqual(saved(null, [planner]));
    expect(await post(adminRequest, p.id, "add-cc", ` ${planner.toUpperCase()}`)).toEqual(
      saved(null, [planner], "none"),
    );
    expect(await post(adminRequest, p.id, "remove-cc", stampedAddress("parent"))).toEqual(
      saved(null, [planner], "none"),
    );
    expect((await stored(p.id)).cc).toEqual([planner]);
    expect(await peopleNotes(p.id)).toEqual([`Cc added: ${planner}.`]);
    expect(sentTo(sends(await fakes.calls("resend")), p.email)).toHaveLength(1);
  });

  test("saving the partner already saved, or removing an address that isn't the partner, changes nothing", async ({
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await newProject(adminRequest, "People Partner Again", { partner: { email: partner } });
    expect(await post(adminRequest, p.id, "set-partner", partner)).toEqual(saved(partner, [], "none"));
    // A page drawn before the partner changed names an earlier address.
    expect(await post(adminRequest, p.id, "remove-partner", stampedAddress("partner"))).toEqual(
      saved(partner, [], "none"),
    );
    expect(await stored(p.id)).toEqual({ partner, cc: [] });
    // With no partner saved, a removal changes nothing either.
    const none = await newProject(adminRequest, "People No Partner");
    expect(await post(adminRequest, none.id, "remove-partner", partner)).toEqual(saved(null, [], "none"));
    expect(await stored(none.id)).toEqual({ partner: null, cc: [] });

    expect(await peopleNotes(p.id)).toEqual([]);
    expect(await peopleNotes(none.id)).toEqual([]);
    expect(sends(await fakes.calls("resend"))).toEqual([]);
  });

  test("an older row whose partner is the client's own address can still have the partner removed", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "People Older Row");
    await patchProject(p.id, { partner_email: p.email });
    expect(await post(adminRequest, p.id, "remove-partner", p.email)).toEqual(saved(null, [], "none"));
    expect((await stored(p.id)).partner).toBeNull();
    expect(await peopleNotes(p.id)).toEqual([`Partner email removed (${p.email}).`]);
    expect(sends(await fakes.calls("resend"))).toEqual([]);
  });

  test("removing the partner or a Cc address emails no one and notes it, and the partner's open session loses the project at its next request", async ({
    adminRequest,
    portalPage,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const planner = stampedAddress("planner");
    const p = await newProject(adminRequest, "People Removed", { partner: { email: partner }, cc: [planner] });
    const page = await portalPage(partner);
    await page.goto(`/portal/projects/${p.id}`);
    await expect(page.getByRole("region", { name: "Your next step" })).toBeVisible();

    expect(await post(adminRequest, p.id, "remove-partner", partner)).toEqual(saved(null, [planner], "none"));
    expect(await post(adminRequest, p.id, "remove-cc", planner)).toEqual(saved(null, [], "none"));
    expect(await stored(p.id)).toEqual({ partner: null, cc: [] });
    expect(await peopleNotes(p.id)).toEqual([`Partner email removed (${partner}).`, `Cc removed: ${planner}.`]);
    expect(sentTo(await fakes.calls("resend"), p.email)).toEqual([]);

    await page.reload();
    await expect(page.getByRole("heading", { name: "That page isn’t on your account.", exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Your next step" })).toHaveCount(0);
  });

  test("when the client's email about a new partner is refused, the partner is still saved, the answer and the note say so, and the failed email stays on the thread", async ({
    adminRequest,
    fakes,
  }) => {
    const client = stampedAddress("client", "fail.test");
    const p = await newProject(adminRequest, "People Notice Refused", { email: client });
    const partner = stampedAddress("partner");
    expect(await post(adminRequest, p.id, "set-partner", partner)).toEqual({
      status: 200,
      body: { ok: true, partnerEmail: partner, ccEmails: [], notice: "failed", reason: REJECTED },
    });
    expect((await stored(p.id)).partner).toBe(partner);
    expect(await peopleNotes(p.id)).toEqual([`Partner email set to ${partner}. E2E wasn't emailed about it.`]);
    expect(sentTo(await fakes.calls("resend"), client).map((c) => c.status)).toEqual([422]);
    expect(await readMessages(p.id, "direction, kind, status, to_addr")).toEqual([
      { direction: "out", kind: "update", status: "failed", to_addr: client },
    ]);
  });
});

test.describe("the people route: two changes at once", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("three Cc adds at once on a list of three: two are saved and the third is told the list is full", async ({
    adminRequest,
    fakes,
  }) => {
    const listed = [1, 2, 3].map((n) => stampedAddress(`listed ${n}`));
    const adds = [1, 2, 3].map((n) => stampedAddress(`added ${n}`));
    const p = await newProject(adminRequest, "People Three At Once", { cc: listed });
    const answers = await Promise.all(adds.map((a) => post(adminRequest, p.id, "add-cc", a)));

    expect(answers.map((a) => a.status).sort()).toEqual([200, 200, 422]);
    expect(answers.find((a) => a.status === 422)?.body).toEqual({ error: CC_FULL });
    const kept = adds.filter((_, i) => answers[i].status === 200);
    for (const answer of answers.filter((a) => a.status === 200)) {
      expect(answer.body).toMatchObject({ ok: true, partnerEmail: null, notice: "sent" });
    }
    expect([...(await stored(p.id)).cc].sort()).toEqual([...listed, ...kept].sort());
    const subjects = sentTo(sends(await fakes.calls("resend")), p.email).map((c) => String(c.body?.subject));
    expect(subjects.sort()).toEqual(kept.map((a) => `I'm copying ${a} on emails about your wedding`).sort());
    expect((await peopleNotes(p.id)).sort()).toEqual(kept.map((a) => `Cc added: ${a}.`).sort());
  });

  test("two removals of one Cc address at once: both answer, and it's removed and noted once", async ({
    adminRequest,
    fakes,
  }) => {
    const planner = stampedAddress("planner");
    const parent = stampedAddress("parent");
    const p = await newProject(adminRequest, "People Two Removals", { cc: [planner, parent] });
    const answers = await Promise.all([
      post(adminRequest, p.id, "remove-cc", planner),
      post(adminRequest, p.id, "remove-cc", planner),
    ]);
    expect(answers).toEqual([saved(null, [parent], "none"), saved(null, [parent], "none")]);
    expect((await stored(p.id)).cc).toEqual([parent]);
    expect(await peopleNotes(p.id)).toEqual([`Cc removed: ${planner}.`]);
    expect(sends(await fakes.calls("resend"))).toEqual([]);
  });

  test("an address added to the Cc list and set as the partner at once: one lands, the other answers its refusal", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "People Race");
    const address = stampedAddress("sam");
    const [cc, partner] = await Promise.all([
      post(adminRequest, p.id, "add-cc", address),
      post(adminRequest, p.id, "set-partner", address),
    ]);
    const now = await stored(p.id);
    const partnerLanded = now.partner === address;
    expect(now).toEqual(partnerLanded ? { partner: address, cc: [] } : { partner: null, cc: [address] });
    expect(partnerLanded ? cc : partner).toEqual(refused(partnerLanded ? REFUSED.partner : REFUSED.cc));
    expect((partnerLanded ? partner : cc).body).toMatchObject({ ok: true, notice: "sent" });
    expect(sentTo(sends(await fakes.calls("resend")), p.email)).toHaveLength(1);
    expect(await peopleNotes(p.id)).toEqual([partnerLanded ? `Partner email set to ${address}.` : `Cc added: ${address}.`]);
  });
});

test.describe("the people route: the partner's invite", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("the invite goes to the saved partner alone, from the alerts address with the thread's reply address, says where to get a fresh link (\"sign in here\" linked to /portal in the HTML, the address in the text), and its link opens the couple's project signed in", async ({
    adminRequest,
    page,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await newProject(adminRequest, "People Invite", { partner: { email: partner, name: "Sam Lane" } });
    const key = randomUUID();
    expect(await post(adminRequest, p.id, "invite-partner", partner, key)).toEqual({
      status: 200,
      body: { ok: true, invited: true },
    });

    const calls = sends(await fakes.calls("resend"));
    expect(calls).toHaveLength(1);
    const [invite] = calls;
    expect(invite.body?.to).toBe(partner);
    expect(invite.body).not.toHaveProperty("cc");
    expect(invite.body).not.toHaveProperty("bcc");
    // Not from julian@: it isn't a message on the thread.
    expect(invite.body?.from).toBe(`Julian Perez Photography <${ALERTS}>`);
    expect(headersOf(invite)["X-JPP-Sent-By"]).toBe("site");
    expect(invite.body?.reply_to).toBe(await threadAddress(p.id));
    expect(invite.headers["idempotency-key"]).toBe(`partner-invite-${key}`);
    expect(invite.body?.subject).toBe("Your client portal for your wedding");
    const text = String(invite.body?.text);
    expect(text).toContain("Hi,\n\nI've added you to my client portal for your wedding, along with E2E.");
    expect(text).toContain(
      "Once you sign in, you'll see the plans, our messages, invoices and the questionnaire. The link below signs you straight in.",
    );
    expect(text).toMatch(/Open the project: https?:\/\/\S+\/portal\/verify\?token=\S+/);
    expect(text).toMatch(/This sign-in link expires in 20 minutes\. For a fresh one, sign in at https?:\/\/\S+\/portal with this address\./);
    // The HTML names the sign-in page's link, and only the text part spells out
    // its address.
    const html = String(invite.body?.html);
    expect(html).toMatch(
      /This sign-in link expires in 20 minutes\. For a fresh one, <a[^>]*href="https?:\/\/[^"\s]+\/portal"[^>]*>sign in here<\/a> with this address\.<\/p>/,
    );
    expect(html).not.toContain("sign in at");
    // Signed by Julian, in the text and the HTML.
    expect(text.endsWith("\n\nJulian")).toBe(true);
    expect(html).toMatch(/>Julian<\/p>/);
    for (const part of [invite.body?.subject, text, invite.body?.html].map(String)) {
      expect(part).not.toContain("Sam Lane");
      expect(part).not.toMatch(EM_DASH);
    }
    expect(await peopleNotes(p.id)).toEqual([`Portal invite sent to ${partner}.`]);
    expect(await readMessages(p.id, "id")).toEqual([]);
    expect((await stored(p.id)).partner).toBe(partner);

    // The link signs the partner in and lands on the couple's project.
    const landing = await page.request.get(await magicLinkFor(partner), { maxRedirects: 0 });
    expect(landing.status()).toBe(307);
    expect(new URL(landing.headers()["location"] ?? "", "http://localhost").pathname).toBe(`/portal/projects/${p.id}`);
    await page.goto(`/portal/projects/${p.id}`);
    await expect(page.getByRole("region", { name: "Your next step" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "That page isn’t on your account.", exact: true })).toHaveCount(0);
  });

  test("the invite posted again under its key a second later is answered as sent, with no second email or note", async ({
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await newProject(adminRequest, "People Invite Again", { partner: { email: partner } });
    const key = randomUUID();
    const sent = { status: 200, body: { ok: true, invited: true } };
    expect(await post(adminRequest, p.id, "invite-partner", partner, key)).toEqual(sent);
    // The link is stamped to the second, so a repeat a second later carries
    // another link, and Resend refuses the key with another body.
    await pause(1_100);
    expect(await post(adminRequest, p.id, "invite-partner", partner, key)).toEqual(sent);

    const toPartner = sentTo(await fakes.calls("resend"), partner);
    expect(toPartner.map((c) => c.status)).toEqual([200, 409]);
    expect(toPartner.map((c) => c.headers["idempotency-key"])).toEqual([
      `partner-invite-${key}`,
      `partner-invite-${key}`,
    ]);
    expect(await peopleNotes(p.id)).toEqual([`Portal invite sent to ${partner}.`]);
    expect(await readMessages(p.id, "id")).toEqual([]);
  });

  test("an invite for an address that isn't the partner now answers 409 and sends nothing", async ({
    adminRequest,
    fakes,
  }) => {
    const earlier = stampedAddress("partner");
    const later = stampedAddress("partner");
    const none = await newProject(adminRequest, "People Invite None");
    const changed = await newProject(adminRequest, "People Invite Changed", { partner: { email: later } });
    const removed = await newProject(adminRequest, "People Invite Removed", { partner: { email: earlier } });
    expect((await post(adminRequest, removed.id, "remove-partner", earlier)).status).toBe(200);

    const stale = { status: 409, body: { error: `${earlier} isn't the partner on this project now. Reload the page.` } };
    expect(await post(adminRequest, none.id, "invite-partner", earlier)).toEqual(stale);
    // A page drawn before the partner changed still names the earlier one,
    // read trimmed and in lower case.
    expect(await post(adminRequest, changed.id, "invite-partner", ` ${earlier.toUpperCase()} `)).toEqual(stale);
    expect(await post(adminRequest, removed.id, "invite-partner", earlier)).toEqual(stale);

    expect(sends(await fakes.calls("resend"))).toEqual([]);
    for (const p of [none, changed, removed]) {
      expect((await peopleNotes(p.id)).filter((n) => n.startsWith("Portal invite"))).toEqual([]);
    }
  });

  test("a refused invite answers 502 with Resend's reason, notes nothing and leaves no row", async ({
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("partner", "fail.test");
    const p = await newProject(adminRequest, "People Invite Refused", { partner: { email: partner } });
    expect(await post(adminRequest, p.id, "invite-partner", partner)).toEqual({
      status: 502,
      body: { error: `The sign-in link didn't go: ${REJECTED}.` },
    });
    expect(sentTo(await fakes.calls("resend"), partner).map((c) => c.status)).toEqual([422]);
    expect(await peopleNotes(p.id)).toEqual([]);
    expect(await readMessages(p.id, "id")).toEqual([]);
  });
});

test.describe("the people route: the store failing partway", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const CANT = { status: 500, body: { error: "Couldn't save. Try again." } };

  test("an activity note that can't be written leaves the partner saved and the client told", async ({
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await newProject(adminRequest, "People Note Fails");
    let answer!: Answer;
    const refusedOne = await refusing("rpc/add_activity", 1, async () => {
      answer = await post(adminRequest, p.id, "set-partner", partner);
    });
    expect(refusedOne).toBe(true);
    expect(answer).toEqual(saved(partner, []));
    expect((await stored(p.id)).partner).toBe(partner);
    expect(sentTo(sends(await fakes.calls("resend")), p.email)).toHaveLength(1);
    expect(await peopleNotes(p.id)).toEqual([]);
  });

  test("a partner or a Cc address that can't be written is a 500, with nothing told or noted", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "People Save Fails");
    for (const [action, write] of [
      ["set-partner", "PATCH client_records"],
      ["add-cc", "POST rpc/add_cc"],
    ] as const) {
      let answer!: Answer;
      const refusedOne = await refusing(write, 1, async () => {
        answer = await post(adminRequest, p.id, action, stampedAddress("unsaved"));
      });
      expect(refusedOne, action).toBe(true);
      expect(answer, action).toEqual(CANT);
    }
    expect(await stored(p.id)).toEqual({ partner: null, cc: [] });
    expect(sends(await fakes.calls("resend"))).toEqual([]);
    expect(await peopleNotes(p.id)).toEqual([]);
  });

  test("an invite whose reply address can't be read still goes, answering to the studio's own", async ({
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await newProject(adminRequest, "People Invite Unread", { partner: { email: partner } });
    let answer!: Answer;
    const refusedOne = await refusing(
      "GET client_records",
      1,
      async () => {
        answer = await post(adminRequest, p.id, "invite-partner", partner);
      },
      "select=reply_token",
    );
    expect(refusedOne).toBe(true);
    expect(answer).toEqual({ status: 200, body: { ok: true, invited: true } });
    const [invite] = sentTo(await fakes.calls("resend"), partner);
    expect(invite.body?.reply_to).toBe(JULIAN);
    expect(await peopleNotes(p.id)).toEqual([`Portal invite sent to ${partner}.`]);
  });
});

// The Details tab's "Who gets the emails" card.
const details = (id: string) => `/admin/projects/${id}?tab=details`;
const peopleCard = (page: Page) => partOf(page, "Who gets the emails");
const partnerField = (card: Locator) => card.getByRole("textbox", { name: "Partner", exact: true });
const ccField = (card: Locator) => card.getByRole("textbox", { name: "Cc list", exact: true });

// Answers the next confirm and gives its question.
function answerConfirm(page: Page, accept: boolean): Promise<string> {
  return new Promise((resolve) => {
    page.once("dialog", (dialog) => {
      resolve(dialog.message());
      void (accept ? dialog.accept() : dialog.dismiss());
    });
  });
}

// The actions the page posts to the people route, in order.
function peoplePosts(page: Page): string[] {
  const posted: string[] = [];
  page.on("request", (r) => {
    if (r.method() !== "POST" || new URL(r.url()).pathname !== ROUTE) return;
    posted.push(String((JSON.parse(r.postData() ?? "{}") as { action?: string }).action));
  });
  return posted;
}

test.describe("the people card", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("the partner: the field is described by its help, a dismissed confirm saves nothing, an accepted one saves and says the client was emailed, and taking them off asks first", async ({
    adminPage: page,
    fakes,
  }) => {
    const p = await newProject(page.request, "People Card Partner");
    const partner = stampedAddress("partner");
    const posted = peoplePosts(page);
    await page.goto(details(p.id));
    const card = peopleCard(page);
    const field = partnerField(card);
    await expect(field).toHaveAccessibleDescription(partnerHelp("E2E"));
    await field.fill(partner);
    const save = card.getByRole("button", { name: "Save partner" });
    const question = `Add ${partner} as E2E's partner? They get your emails from the site with E2E and can sign in to the client portal. E2E gets an email naming them.`;

    const dismissed = answerConfirm(page, false);
    await save.click();
    expect(await dismissed).toBe(question);
    await expect(field).toHaveValue(partner);
    expect(posted).toEqual([]);
    expect((await stored(p.id)).partner).toBeNull();

    const accepted = answerConfirm(page, true);
    await save.click();
    expect(await accepted).toBe(question);
    await expect(card.getByRole("status")).toHaveText("Added. E2E was emailed about it.");
    await expect(card.getByText(partner, { exact: true })).toBeVisible();
    await expect(card.getByRole("button", { name: "Send sign-in link" })).toBeVisible();
    expect(posted).toEqual(["set-partner"]);
    expect((await stored(p.id)).partner).toBe(partner);
    expect(sentTo(sends(await fakes.calls("resend")), p.email)).toHaveLength(1);

    // Taking them off asks first too, and emails no one.
    const remove = card.getByRole("button", { name: "Remove", exact: true });
    const kept = answerConfirm(page, false);
    await remove.click();
    expect(await kept).toBe(`Take ${partner} off? They stop getting your emails and can't open the portal.`);
    expect(posted).toEqual(["set-partner"]);
    await expect(card.getByText(partner, { exact: true })).toBeVisible();
    const off = answerConfirm(page, true);
    await remove.click();
    await off;
    await expect(partnerField(card)).toBeVisible();
    await expect(card.getByText(partner, { exact: true })).toHaveCount(0);
    expect(posted).toEqual(["set-partner", "remove-partner"]);
    expect((await stored(p.id)).partner).toBeNull();
    expect(sends(await fakes.calls("resend"))).toHaveLength(1);
  });

  test("a refused address shows the server's reason as its field's description, and the Cc field is described by its help and count", async ({
    adminPage: page,
    fakes,
  }) => {
    const p = await newProject(page.request, "People Card Refused");
    const planner = stampedAddress("planner");
    await page.goto(details(p.id));
    const card = peopleCard(page);

    // The partner field.
    const partner = partnerField(card);
    await partner.fill(p.email);
    const askedPartner = answerConfirm(page, true);
    await card.getByRole("button", { name: "Save partner" }).click();
    await askedPartner;
    await expect(card.getByText(REFUSED.client)).toBeVisible();
    await expect(partner).toHaveAccessibleDescription(REFUSED.client);
    await partner.fill("");
    await expect(partner).toHaveAccessibleDescription(partnerHelp("E2E"));

    // The Cc field: its help and count, then the refusal in place of the help.
    const cc = ccField(card);
    const add = card.getByRole("button", { name: "Add", exact: true });
    await expect(cc).toHaveAccessibleDescription(`${CC_HELP} 0 of 5`);
    await cc.fill(p.email);
    const askedCc = answerConfirm(page, true);
    await add.click();
    expect(await askedCc).toBe(`Copy ${p.email} on your emails from the site? E2E gets an email naming them.`);
    await expect(cc).toHaveAccessibleDescription(`${REFUSED.client} 0 of 5`);
    await expect(card.getByText(REFUSED.client)).toBeVisible();
    await expect(cc).toHaveValue(p.email);

    // Editing clears it; an address that can join is added, and the cleared
    // field keeps focus.
    await cc.fill(planner);
    await expect(cc).toHaveAccessibleDescription(`${CC_HELP} 0 of 5`);
    const added = answerConfirm(page, true);
    await add.click();
    expect(await added).toBe(`Copy ${planner} on your emails from the site? E2E gets an email naming them.`);
    await expect(card.getByRole("status")).toHaveText("Added. E2E was emailed about it.");
    await expect(card.getByRole("button", { name: `Remove ${planner}`, exact: true })).toBeVisible();
    await expect(cc).toHaveAccessibleDescription(`${CC_HELP} 1 of 5`);
    await expect(cc).toHaveValue("");
    await expect(cc).toBeFocused();

    // The refusals sent nothing; the add sent the client's notice.
    expect(sends(await fakes.calls("resend")).map((c) => String(c.body?.subject))).toEqual([
      `I'm copying ${planner} on emails about your wedding`,
    ]);
    expect(await stored(p.id)).toEqual({ partner: null, cc: [planner] });
  });

  test("at five, the Cc field stays open and a sixth shows the limit without asking or sending", async ({
    adminPage: page,
  }) => {
    const five = [1, 2, 3, 4, 5].map((n) => stampedAddress(`cc ${n}`));
    const p = await newProject(page.request, "People Card Full", { cc: five });
    const posted = peoplePosts(page);
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      void dialog.dismiss();
    });
    await page.goto(details(p.id));
    const card = peopleCard(page);
    const cc = ccField(card);
    await expect(cc).toHaveAccessibleDescription(`${CC_HELP} 5 of 5`);
    await expect(cc).toBeEnabled();
    await cc.fill(stampedAddress("cc 6"));
    const add = card.getByRole("button", { name: "Add", exact: true });
    await expect(add).toBeEnabled();
    await add.click();
    await expect(cc).toHaveAccessibleDescription(`${CC_FULL} 5 of 5`);
    expect(asked).toEqual([]);
    expect(posted).toEqual([]);
    expect((await stored(p.id)).cc).toEqual(five);
  });

  test("removing a Cc address from the keyboard moves focus to the next one's button, then to the field; a dismissed confirm leaves it on the button", async ({
    adminPage: page,
    fakes,
  }) => {
    const first = stampedAddress("planner");
    const second = stampedAddress("parent");
    const p = await newProject(page.request, "People Card Chips", { cc: [first, second] });
    await page.goto(details(p.id));
    const card = peopleCard(page);
    const removeFirst = card.getByRole("button", { name: `Remove ${first}`, exact: true });
    const removeSecond = card.getByRole("button", { name: `Remove ${second}`, exact: true });

    await removeFirst.focus();
    const kept = answerConfirm(page, false);
    await page.keyboard.press("Enter");
    expect(await kept).toBe(`Take ${first} off the Cc list? They stop getting copies.`);
    await expect(removeFirst).toBeFocused();
    expect((await stored(p.id)).cc).toEqual([first, second]);

    const off = answerConfirm(page, true);
    await page.keyboard.press("Enter");
    await off;
    await expect(removeFirst).toHaveCount(0);
    await expect(removeSecond).toBeFocused();

    const last = answerConfirm(page, true);
    await page.keyboard.press("Enter");
    expect(await last).toBe(`Take ${second} off the Cc list? They stop getting copies.`);
    await expect(removeSecond).toHaveCount(0);
    await expect(ccField(card)).toBeFocused();
    expect((await stored(p.id)).cc).toEqual([]);
    expect(sentTo(await fakes.calls("resend"), p.email)).toEqual([]);
  });

  test("when the client's email about a new partner doesn't go, the card says to tell them", async ({
    adminPage: page,
  }) => {
    const client = stampedAddress("client", "fail.test");
    const p = await newProject(page.request, "People Card Notice Refused", { email: client });
    const partner = stampedAddress("partner");
    await page.goto(details(p.id));
    const card = peopleCard(page);
    await partnerField(card).fill(partner);
    const accepted = answerConfirm(page, true);
    await card.getByRole("button", { name: "Save partner" }).click();
    await accepted;
    await expect(card.getByRole("status")).toHaveText(
      `Added. The email to E2E didn't go (${REJECTED}). Tell them yourself.`,
    );
    await expect(card.getByText(partner, { exact: true })).toBeVisible();
    expect((await stored(p.id)).partner).toBe(partner);
  });

  test("the invite: its confirm names the address, the card says the link works for 20 minutes, and the next invite is a new one", async ({
    adminPage: page,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await newProject(page.request, "People Card Invite", { partner: { email: partner, name: "Sam Lane" } });
    const posted = peoplePosts(page);
    await page.goto(details(p.id));
    const card = peopleCard(page);
    await expect(card.getByText("Sam Lane", { exact: true })).toBeVisible();
    await expect(card.getByText(partner, { exact: true })).toBeVisible();
    const send = card.getByRole("button", { name: "Send sign-in link" });
    const question = `Email ${partner} a one-click sign-in link to the client portal?`;

    const dismissed = answerConfirm(page, false);
    await send.click();
    expect(await dismissed).toBe(question);
    expect(posted).toEqual([]);

    for (const n of [1, 2]) {
      const accepted = answerConfirm(page, true);
      await send.click();
      expect(await accepted).toBe(question);
      await expect.poll(async () => sentTo(await fakes.calls("resend"), partner).length).toBe(n);
      await expect(card.getByRole("status")).toHaveText("Sent. The link works for 20 minutes.");
    }
    const keys = sentTo(await fakes.calls("resend"), partner).map((c) => c.headers["idempotency-key"]);
    expect(keys).toHaveLength(2);
    for (const key of keys) expect(key).toMatch(/^partner-invite-/);
    expect(keys[0]).not.toBe(keys[1]);
    expect(sentTo(await fakes.calls("resend"), p.email)).toEqual([]);
  });

  test("a refused invite shows Resend's reason, and trying again reuses its key", async ({ adminPage: page, fakes }) => {
    const partner = stampedAddress("partner", "fail.test");
    const p = await newProject(page.request, "People Card Invite Refused", { partner: { email: partner } });
    await page.goto(details(p.id));
    const card = peopleCard(page);
    const send = card.getByRole("button", { name: "Send sign-in link" });
    for (const n of [1, 2]) {
      const accepted = answerConfirm(page, true);
      await send.click();
      await accepted;
      await expect.poll(async () => sentTo(await fakes.calls("resend"), partner).length).toBe(n);
      // Said once, beside the button.
      await expect(send.locator("xpath=..").getByRole("alert")).toHaveText(`The sign-in link didn't go: ${REJECTED}.`);
      await expect(card.getByRole("alert")).toHaveCount(1);
    }
    // It belongs to the buttons that were there: Change brings others.
    await card.getByRole("button", { name: "Change", exact: true }).click();
    await expect(card.getByRole("alert")).toHaveCount(0);
    const tries = sentTo(await fakes.calls("resend"), partner);
    expect(tries.map((c) => c.status)).toEqual([422, 422]);
    expect(tries[0].headers["idempotency-key"]).toMatch(/^partner-invite-/);
    expect(tries[1].headers["idempotency-key"]).toBe(tries[0].headers["idempotency-key"]);
    expect(await peopleNotes(p.id)).toEqual([]);
    expect(await readMessages(p.id, "id")).toEqual([]);
  });

  test("an invite from a page left open after the partner changed says so and sends nothing", async ({
    adminPage: page,
    fakes,
  }) => {
    const before = stampedAddress("partner");
    const now = stampedAddress("partner");
    const p = await newProject(page.request, "People Card Invite Stale", { partner: { email: before } });
    await page.goto(details(p.id));
    const card = peopleCard(page);
    await expect(card.getByText(before, { exact: true })).toBeVisible();
    // Changed elsewhere after the page was drawn.
    await seedPeople(p.id, { partner: { email: now } });
    const accepted = answerConfirm(page, true);
    await card.getByRole("button", { name: "Send sign-in link" }).click();
    await accepted;
    await expect(card.getByRole("alert")).toHaveText(
      `${before} isn't the partner on this project now. Reload the page.`,
    );
    const calls = await fakes.calls("resend");
    expect(sentTo(calls, before)).toEqual([]);
    expect(sentTo(calls, now)).toEqual([]);
  });
});

// ── A booking's sessions ──
//
// The sessions of a booking share one pair of addresses, so the partner is
// every session's: set, changed or taken off on all of them in one write, or
// on none, after the address is checked against every session's people. The
// client's notice still goes once, on the session the change was made on,
// and each session gets the note. The Cc list stays each session's own.

const CHANGED = "The client or partner changed since this page loaded. Reload the page.";

// Two projects of one client made into a booking named per run, each
// session named per run, with the partner given seeded on both first.
async function bookedPair(request: APIRequestContext, tag: string, opts: { partner?: string } = {}) {
  const people = opts.partner ? { partner: { email: opts.partner } } : {};
  const first = await newProject(request, `People ${tag} first`, people);
  const second = await newProject(request, `People ${tag} second`, { email: first.email, ...people });
  const stamp = Date.now();
  const names = { first: `E2E ${tag} Wedding ${stamp}`, second: `E2E ${tag} Engagement ${stamp}` };
  await patchProject(first.id, { project_name: names.first });
  await patchProject(second.id, { project_name: names.second });
  const label = `E2E People ${tag} ${stamp}`;
  await newBooking(request, [first, second], label);
  return { first, second, names, label };
}

test.describe("the people route on a booking's sessions", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("a partner address on another session's Cc list, or a second photographer there, is refused naming that session, and nothing is written or sent", async ({
    adminRequest,
    fakes,
  }) => {
    const b = await bookedPair(adminRequest, "Elsewhere");
    const planner = stampedAddress("planner");
    await seedPeople(b.second.id, { cc: [planner] });
    const photographer = stampedAddress("photographer");
    const granted = await adminRequest.post("/api/admin/collaborators", {
      data: { action: "add", projectId: b.second.id, email: photographer, sendInvite: false },
    });
    expect(granted.status(), await granted.text()).toBe(200);

    expect(await post(adminRequest, b.first.id, "set-partner", planner)).toEqual(
      refused(`That address is on the Cc list of ${b.names.second}. Take it off there first.`),
    );
    expect(await post(adminRequest, b.first.id, "set-partner", photographer)).toEqual(
      refused(`They have access as a second photographer on ${b.names.second}. Take them off there first.`),
    );
    expect(await stored(b.first.id)).toEqual({ partner: null, cc: [] });
    expect(await stored(b.second.id)).toEqual({ partner: null, cc: [planner] });
    for (const id of [b.first.id, b.second.id]) expect(await peopleNotes(id)).toEqual([]);
    expect(sends(await fakes.calls("resend"))).toEqual([]);
  });

  test("taking the partner off clears it on every session, and is refused naming the session where that address is the client", async ({
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const b = await bookedPair(adminRequest, "Off", { partner });
    expect(await post(adminRequest, b.second.id, "remove-partner", partner)).toEqual(saved(null, [], "none"));
    for (const id of [b.first.id, b.second.id]) {
      expect(await stored(id)).toEqual({ partner: null, cc: [] });
      expect(await peopleNotes(id)).toEqual([`Partner email removed (${partner}).`]);
    }
    expect(sends(await fakes.calls("resend"))).toEqual([]);

    // Swapped roles: one person is the client on one session and the partner
    // on the other, so they can't come off as the partner.
    const other = stampedAddress("swapped");
    const wedding = await newProject(adminRequest, "People Swapped wedding", { partner: { email: other } });
    const engagement = await newProject(adminRequest, "People Swapped engagement", {
      email: other,
      partner: { email: wedding.email },
    });
    const engagementName = `E2E Swapped Engagement ${Date.now()}`;
    await patchProject(engagement.id, { project_name: engagementName });
    await newBooking(adminRequest, [wedding, engagement], `E2E People Swapped ${Date.now()}`);
    expect(await post(adminRequest, wedding.id, "remove-partner", other)).toEqual({
      status: 422,
      body: { error: `${other} is the client on ${engagementName}. Change that session's client first.` },
    });
    expect(await stored(wedding.id)).toEqual({ partner: other, cc: [] });
    expect(await stored(engagement.id)).toEqual({ partner: wedding.email, cc: [] });
    for (const id of [wedding.id, engagement.id]) expect(await peopleNotes(id)).toEqual([]);
  });

  test("when the sessions' people no longer agree (one changed since it was read), the partner change answers 409 and writes nothing", async ({
    adminRequest,
    fakes,
  }) => {
    const b = await bookedPair(adminRequest, "Changed");
    const elsewhere = stampedAddress("changed partner");
    // Another session's partner set outside this change, after the session
    // it's made on was read as having none.
    await patchProject(b.second.id, { partner_email: elsewhere });
    expect(await post(adminRequest, b.first.id, "set-partner", stampedAddress("partner"))).toEqual({
      status: 409,
      body: { error: CHANGED },
    });
    expect(await stored(b.first.id)).toEqual({ partner: null, cc: [] });
    expect(await stored(b.second.id)).toEqual({ partner: elsewhere, cc: [] });
    for (const id of [b.first.id, b.second.id]) expect(await peopleNotes(id)).toEqual([]);
    expect(sends(await fakes.calls("resend"))).toEqual([]);
  });

  test("a Cc address added on one session is on that session's list alone", async ({ adminRequest }) => {
    const b = await bookedPair(adminRequest, "Cc");
    const planner = stampedAddress("planner");
    expect(await post(adminRequest, b.first.id, "add-cc", planner)).toEqual(saved(null, [planner]));
    expect(await stored(b.first.id)).toEqual({ partner: null, cc: [planner] });
    expect(await stored(b.second.id)).toEqual({ partner: null, cc: [] });
    expect(await peopleNotes(b.first.id)).toEqual([`Cc added: ${planner}.`]);
    expect(await peopleNotes(b.second.id)).toEqual([]);
  });
});

test.describe("the people card on a booking's session", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("the partner's confirms name the booking, and the partner is set and taken off on every session, with one notice filed on the session it was set on", async ({
    adminPage: page,
    fakes,
  }) => {
    const b = await bookedPair(page.request, "Card Booking");
    const partner = stampedAddress("partner");
    await page.goto(details(b.first.id));
    const card = peopleCard(page);
    await partnerField(card).fill(partner);
    const accepted = answerConfirm(page, true);
    await card.getByRole("button", { name: "Save partner" }).click();
    expect(await accepted).toBe(
      `Add ${partner} as E2E's partner on every session of ${b.label}? They get your emails from the site with E2E and can sign in to the client portal. E2E gets an email naming them.`,
    );
    await expect(card.getByRole("status")).toHaveText("Added. E2E was emailed about it.");
    for (const id of [b.first.id, b.second.id]) {
      expect(await stored(id)).toEqual({ partner, cc: [] });
      expect(await peopleNotes(id)).toEqual([`Partner email set to ${partner}.`]);
    }
    // One notice to the client, on the thread of the session it was set on.
    expect(sentTo(sends(await fakes.calls("resend")), b.first.email)).toHaveLength(1);
    expect(await readMessages(b.first.id, "direction, kind, to_addr")).toEqual([
      { direction: "out", kind: "update", to_addr: b.first.email },
    ]);
    expect(await readMessages(b.second.id, "id")).toEqual([]);

    const off = answerConfirm(page, true);
    await card.getByRole("button", { name: "Remove", exact: true }).click();
    expect(await off).toBe(
      `Take ${partner} off as the partner on every session of ${b.label}? They stop getting your emails and can't open the portal.`,
    );
    await expect(card.getByText(partner, { exact: true })).toHaveCount(0);
    for (const id of [b.first.id, b.second.id]) {
      expect(await stored(id)).toEqual({ partner: null, cc: [] });
      expect(await peopleNotes(id)).toEqual([`Partner email set to ${partner}.`, `Partner email removed (${partner}).`]);
    }
    expect(sends(await fakes.calls("resend"))).toHaveLength(1);
  });
});
