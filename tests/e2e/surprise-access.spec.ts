import type { APIRequestContext, Page } from "@playwright/test";
import { formKeyFor } from "./support/auth-secret";
import { test, expect, hasTestStore, type FakeCall, type Fakes } from "./support/fixtures";
import { uniqueFile } from "./support/blob";
import { bookingMoney, newBooking, readBookingMoney } from "./support/bookings";
import { partOf } from "./support/hub";
import {
  ADMIN,
  bccOf,
  ccOf,
  JULIAN,
  GRAY,
  receive,
  sentTo,
  startThread,
  toOf,
  VERIFIED,
  type Thread,
} from "./support/inbound";
import { completeQuestionnaire, satisfyVisible } from "./support/questionnaire";
import { act, FIRST_BUILD, keyed, lastAlert, openComposeBar, openThread, rowOn, textOf } from "./support/thread";
import {
  newProject,
  patchProject,
  readMessages,
  readProject,
  seedPeople,
  stampedAddress,
  testStore,
} from "./support/test-store";
import { formatEventDate, shiftDay, studioToday } from "../../src/lib/field-format";
import { BOOKING_REFUSAL } from "../../src/lib/bookings";
import { bundleById } from "../../src/lib/bundles";
import { LEFT_OUT_DETAIL } from "../../src/lib/message-visibility";
import { SURPRISE_OVER, SURPRISE_SEEN } from "../../src/lib/people-limits";
import { PARTNER_LEFT_OUT, PEOPLE_REFUSALS } from "../../src/lib/project-people";
import { fileKey, projectUploadFolder } from "../../src/lib/uploads";

// A surprise proposal whose day hasn't passed, against the site and the test
// store: its partner finds nothing of it in the portal, its files or its
// thread, can't be added or invited, and is sent nothing, whether the email is
// Julian's from Compose, his answer from Gmail, a released reply or a form's
// confirmation. A booking that would show it to them as another session's
// client is refused, and its form's link says only who the couple are. Which
// projects are one, which bookings would show one, and the rule for who an
// email reaches, are checked without a server in surprise.spec.ts, and what the
// link opens with and can change, and which links a thank-you gets, in
// form-landing.spec.ts. Each project here is made with the partner first and
// the package after, as when a package is changed on a project that already has
// one. Sentry is off in the suite, so its warnings aren't asserted.

test.describe.configure({ timeout: 120_000 });

const day = (days: number) => shiftDay(studioToday(), { days });
const origin = (baseURL: string | undefined) => new URL(baseURL!).origin;

// Every send so far that names `address` in To, Cc or Bcc.
const reaching = (calls: FakeCall[], address: string) =>
  calls.filter((c) => c.path === "/emails" && [...toOf(c), ...ccOf(c), ...bccOf(c)].includes(address));

const sends = async (fakes: Fakes) => (await fakes.calls("resend")).filter((c) => c.path === "/emails");

// A thread's project turned into a surprise proposal with a partner on it.
async function makeSurprise(p: Thread, partner: string, columns: Record<string, unknown> = {}) {
  await seedPeople(p.id, { partner: { email: partner, name: "Sam Lane" } });
  await patchProject(p.id, { package: "Surprise Proposal", event_date: day(60), ...columns });
}

async function surpriseThread(
  request: APIRequestContext,
  fakes: Fakes,
  tag: string,
  opts: { cc?: string[] } = {},
) {
  const sam = stampedAddress(`${tag} partner`);
  const p = await startThread(request, fakes, {
    email: stampedAddress(`${tag} client`),
    clientName: "Avery Lane",
    serviceType: "engagements-couples",
    cc: opts.cc,
  });
  return { ...p, sam };
}

// A change to who is on a project, as the owner's card posts it.
const people = (request: APIRequestContext, projectId: string, action: string, email: string) =>
  request.post("/api/admin/people", {
    data: { projectId, action, email, key: crypto.randomUUID() },
    ...FIRST_BUILD,
  });

// Nothing of the project on a page: none of `words` anywhere in its source.
async function expectNoneOf(page: Page, words: string[]) {
  const source = await page.content();
  for (const word of words) expect(source, word).not.toContain(word);
}

test.describe("a surprise's partner in the portal", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("every page, file, message and change is refused, the client has them all, and the partner is back once the day has passed", async ({
    adminRequest,
    portalPage,
    fakes,
    baseURL,
  }) => {
    const p = await surpriseThread(adminRequest, fakes, "sweep");
    const stamp = `${Date.now()}`;
    const secretName = `Rooftop question ${stamp}`;
    const fileUrl = uniqueFile(projectUploadFolder(p.id), "rooftop-plan.pdf");
    await fakes.seedBlob({ url: fileUrl, body: Buffer.from("plan").toString("base64"), contentType: "application/pdf" });
    await makeSurprise(p, p.sam, {
      project_name: secretName,
      documents: [{ id: "d", type: "other", label: `Ring photo ${stamp}`, url: fileUrl, uploadedBy: "julian" }],
    });
    // The partner signs in through a project of their own.
    const own = await newProject(adminRequest, "Surprise sweep own", {
      serviceType: "family-portraits",
      email: p.sam,
    });
    const file = `/files/${p.id}/${fileKey(fileUrl)}`;
    const secrets = [secretName, `Ring photo ${stamp}`, "rooftop-plan", "Looking forward to it.", p.email];
    const messagesBefore = (await readMessages(p.id, "id")).length;

    const sam = await portalPage(p.sam);
    await sam.goto("/portal/dashboard");
    await expect(sam.getByRole("heading", { name: "Your projects" })).toBeVisible();
    await expect(sam.locator(`a[href="/portal/projects/${own.id}"]`).first()).toBeVisible();
    await expect(sam.locator(`a[href="/portal/projects/${p.id}"]`)).toHaveCount(0);
    await expectNoneOf(sam, secrets);

    // The page, which holds the thread, and the file.
    await sam.goto(`/portal/projects/${p.id}`);
    await expect(sam.getByRole("heading", { name: "That page isn’t on your account.", exact: true })).toBeVisible();
    await expectNoneOf(sam, secrets);
    expect((await sam.request.get(file, { maxRedirects: 0 })).status()).toBe(404);

    // Writing, changing, attaching, uploading and grouping.
    const post = (path: string, data: object) => sam.request.post(path, { data, headers: { origin: origin(baseURL) } });
    const uploaded = uniqueFile(projectUploadFolder(p.id), "note.pdf");
    expect((await post("/api/portal/messages", { projectId: p.id, body: "Hello?" })).status()).toBe(404);
    expect((await post("/api/portal/update", { projectId: p.id, guestCount: 4 })).status()).toBe(404);
    expect((await post("/api/portal/attach-document", { projectId: p.id, url: uploaded, label: "note.pdf" })).status()).toBe(404);
    const token = await post("/api/upload", {
      type: "blob.generate-client-token",
      payload: { pathname: `${projectUploadFolder(p.id)}note.pdf`, clientPayload: null, multipart: false },
    });
    expect(token.status()).toBe(404);
    const join = await post("/api/portal/booking", { action: "join", projectIds: [own.id, p.id], label: `Ours ${stamp}` });
    expect(join.status()).toBe(404);
    // Starting a project of that kind doesn't name theirs as one they have.
    const started = await post("/api/portal/create-project", { serviceType: "engagements-couples" });
    expect(started.status()).toBe(200);
    expect((await started.json()).duplicate).toBeUndefined();
    expect(await readMessages(p.id, "id")).toHaveLength(messagesBefore);
    expect((await readProject(p.id, "guest_count")).guest_count).toBeNull();

    // The client has all of it.
    const avery = await portalPage(p.email);
    await avery.goto("/portal/dashboard");
    await expect(avery.locator(`a[href="/portal/projects/${p.id}"]`).first()).toBeVisible();
    await avery.goto(`/portal/projects/${p.id}`);
    await expect(avery.getByRole("heading", { level: 1 })).toContainText(secretName);
    await expect(avery.getByRole("list", { name: "Messages" })).toBeVisible();
    expect((await avery.request.get(file, { maxRedirects: 0 })).status()).toBe(200);

    // Once the day has passed it's no surprise.
    await patchProject(p.id, { event_date: day(-1) });
    const later = await portalPage(p.sam);
    await later.goto(`/portal/projects/${p.id}`);
    await expect(later.getByRole("heading", { level: 1 })).toContainText(secretName);
    expect((await later.request.get(file, { maxRedirects: 0 })).status()).toBe(200);
  });

  test("a Proposal + Engagement booking is left out whole until the proposal has passed, the engagement after it with it", async ({
    adminRequest,
    portalPage,
  }) => {
    const client = stampedAddress("surprise booking client");
    const partner = stampedAddress("surprise booking partner");
    const couple = { email: client, partner: { email: partner, name: "Sam Lane" } };
    const proposal = await newProject(adminRequest, "Surprise booking proposal", {
      ...couple,
      serviceType: "engagements-couples",
      eventDate: day(60),
    });
    const engagement = await newProject(adminRequest, "Surprise booking engagement", {
      ...couple,
      serviceType: "engagements-couples",
      eventDate: day(200),
    });
    await patchProject(proposal.id, { package: "Surprise Proposal" });
    await patchProject(engagement.id, { package: "Essentials" });
    const label = `E2E surprise ${Date.now()}`;
    const booking = await newBooking(adminRequest, [proposal, engagement], label);
    const own = await newProject(adminRequest, "Surprise booking own", { serviceType: "family-portraits", email: partner });

    const sam = await portalPage(partner);
    await sam.goto("/portal/dashboard");
    await expect(sam.locator(`a[href="/portal/projects/${own.id}"]`).first()).toBeVisible();
    await expectNoneOf(sam, [label, booking, proposal.id, engagement.id]);
    expect((await sam.goto(`/portal/bookings/${booking}`))?.status()).toBe(404);
    for (const session of [proposal, engagement]) {
      await sam.goto(`/portal/projects/${session.id}`);
      await expect(sam.getByRole("heading", { name: "That page isn’t on your account.", exact: true })).toBeVisible();
      await expectNoneOf(sam, [label]);
    }

    const avery = await portalPage(client);
    await avery.goto(`/portal/bookings/${booking}`);
    await expect(avery.locator('section[id^="session-"]')).toHaveCount(2);

    // Shot early counts as passed, and the engagement ahead is no surprise.
    await patchProject(proposal.id, { status: "shot" });
    const later = await portalPage(partner);
    await later.goto(`/portal/bookings/${booking}`);
    await expect(later.locator('section[id^="session-"]')).toHaveCount(2);
  });

  test("an address whose only project is a surprise gets no sign-in link and the answer a stranger gets", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const p = await surpriseThread(adminRequest, fakes, "no sign in");
    await makeSurprise(p, p.sam);
    const before = (await sends(fakes)).length;
    const ask = (email: string) => request.post("/api/portal/request-link", { data: { email, hp_company: "" } });
    const stranger = await ask(stampedAddress("surprise nobody"));
    const partner = await ask(p.sam);
    expect(partner.status()).toBe(200);
    expect(await partner.json()).toEqual(await stranger.json());
    expect(await sends(fakes)).toHaveLength(before);
  });
});

test.describe("adding and inviting a partner on a surprise", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("both are refused until the day has passed, with no date, a date in words and on the day itself", async ({
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("refused partner");
    const p = await newProject(adminRequest, "Surprise refused", { serviceType: "engagements-couples" });
    await patchProject(p.id, { package: "Surprise Proposal" });
    const before = (await sends(fakes)).length;
    for (const eventDate of [null, "Fall 2027", studioToday()]) {
      await patchProject(p.id, { event_date: eventDate });
      const res = await people(adminRequest, p.id, "set-partner", partner);
      expect(res.status(), String(eventDate)).toBe(422);
      expect(await res.json()).toEqual({ error: PEOPLE_REFUSALS.surprise });
    }
    expect((await readProject(p.id, "partner_email")).partner_email).toBeNull();

    // A partner already saved can't be invited either.
    await seedPeople(p.id, { partner: { email: partner, name: "Sam Lane" } });
    const invite = await people(adminRequest, p.id, "invite-partner", partner);
    expect(invite.status()).toBe(422);
    expect(await invite.json()).toEqual({ error: PEOPLE_REFUSALS.surprise });
    expect(await sends(fakes)).toHaveLength(before);

    await patchProject(p.id, { event_date: day(-1), partner_email: null });
    expect((await people(adminRequest, p.id, "set-partner", partner)).status()).toBe(200);
    expect((await people(adminRequest, p.id, "invite-partner", partner)).status()).toBe(200);
    expect(reaching(await sends(fakes), partner)).toHaveLength(1);
  });

  test("on a booking's engagement session too, while its proposal is ahead", async ({ adminRequest }) => {
    const email = stampedAddress("refused booking client");
    const of = { email, serviceType: "engagements-couples" };
    const proposal = await newProject(adminRequest, "Surprise refused proposal", { ...of, eventDate: day(60) });
    const engagement = await newProject(adminRequest, "Surprise refused engagement", { ...of, eventDate: day(200) });
    await patchProject(proposal.id, { package: "Surprise Proposal" });
    await newBooking(adminRequest, [proposal, engagement], `E2E surprise refused ${Date.now()}`);
    const res = await people(adminRequest, engagement.id, "set-partner", stampedAddress("refused booking partner"));
    expect(res.status()).toBe(422);
    expect(await res.json()).toEqual({ error: PEOPLE_REFUSALS.surprise });
  });

  test("the card says why under the field, and once what to change when it's no longer a surprise", async ({
    adminRequest,
    adminPage,
  }) => {
    const p = await newProject(adminRequest, "Surprise refused card", { serviceType: "engagements-couples" });
    await patchProject(p.id, { package: "Surprise Proposal" });
    await adminPage.goto(`/admin/projects/${p.id}?tab=details`);
    const card = partOf(adminPage, "Who gets the emails");
    await expect(card.getByText(SURPRISE_OVER, { exact: true })).toHaveCount(0);
    adminPage.on("dialog", (d) => d.accept());
    await card.getByLabel("Partner", { exact: true }).fill(stampedAddress("refused card partner"));
    await card.getByRole("button", { name: "Save partner" }).click();
    await expect(card.getByText(PEOPLE_REFUSALS.surprise, { exact: true })).toBeVisible();
    await expect(card.getByText(SURPRISE_OVER, { exact: true })).toHaveCount(1);
  });
});

test.describe("a booking that would show a surprise to the person being proposed to", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const BUNDLE = bundleById("proposal-engagement")!.name;
  const REFUSED = [422, { error: BOOKING_REFUSAL.surprise }];
  const COLUMNS =
    "bundle_id, bundle_label, package, included_in, project_name, event_date, status, status_history, phone, updated_at";
  const rowsOf = (...projects: { id: string }[]) => Promise.all(projects.map((p) => readProject(p.id, COLUMNS)));
  const answer = async (res: { status(): number; json(): Promise<unknown> }) => [res.status(), await res.json()];
  const post = async (ctx: APIRequestContext, data: object) => answer(await ctx.post("/api/admin/booking", { data }));
  const save = async (ctx: APIRequestContext, id: string, fields: object) =>
    answer(await ctx.post("/api/admin/update", { data: { id, fields } }));
  const label = (tag: string) => `E2E ${tag} ${Date.now()}`;

  // Two projects of one couple: a couples session with Avery the client, and a
  // family session with the two the other way round.
  async function bothWaysRound(request: APIRequestContext, tag: string) {
    const [avery, sam] = [stampedAddress(`${tag} client`), stampedAddress(`${tag} partner`)];
    const averys = await newProject(request, `${tag} couples`, {
      serviceType: "engagements-couples",
      eventDate: day(60),
      email: avery,
      partner: { email: sam, name: "Sam Lane" },
    });
    const sams = await newProject(request, `${tag} family`, {
      serviceType: "family-portraits",
      eventDate: day(200),
      email: sam,
      partner: { email: avery, name: "Avery Lane" },
    });
    return { averys, sams, avery, sam };
  }

  test("adding a project and joining two bookings are refused and change nothing, and work the day after", async ({
    adminRequest,
  }) => {
    const { averys, sams } = await bothWaysRound(adminRequest, "both ways");
    await patchProject(averys.id, { package: "Surprise Proposal" });
    const [into, from] = [
      await newBooking(adminRequest, [averys], label("into")),
      await newBooking(adminRequest, [sams], label("from")),
    ];
    const merge = { action: "merge", bookingId: into, fromBookingId: from };
    let before = await rowsOf(averys, sams);
    expect(await post(adminRequest, merge)).toEqual(REFUSED);
    expect(await post(adminRequest, { ...merge, bookingId: from, fromBookingId: into })).toEqual(REFUSED);
    expect(await rowsOf(averys, sams)).toEqual(before);

    // Named only by the package of the booking that's joined into the other.
    await patchProject(averys.id, { package: null });
    await bookingMoney(into, { package_name: BUNDLE });
    before = await rowsOf(averys, sams);
    expect(await post(adminRequest, { ...merge, bookingId: from, fromBookingId: into })).toEqual(REFUSED);
    expect(await rowsOf(averys, sams)).toEqual(before);
    await bookingMoney(into, { package_name: null });
    await patchProject(averys.id, { package: "Surprise Proposal" });

    expect(await post(adminRequest, { action: "unlink", projectId: sams.id })).toEqual([200, { ok: true, dissolved: true }]);
    const link = { action: "link", bookingId: into, projectIds: [sams.id] };
    before = await rowsOf(averys, sams);
    expect(await post(adminRequest, link)).toEqual(REFUSED);
    expect(await rowsOf(averys, sams)).toEqual(before);

    await patchProject(averys.id, { event_date: day(-1) });
    expect(await post(adminRequest, link)).toEqual([200, { ok: true }]);
    expect((await readProject(sams.id, "bundle_id")).bundle_id).toBe(into);
  });

  test("a session added and a package typed are refused only where they make a surprise, never on a one-off", async ({
    adminRequest,
  }) => {
    const { averys, sams, avery } = await bothWaysRound(adminRequest, "both ways added");
    // An ordinary pair, the two ways round, is a booking like any other.
    const booking = await newBooking(adminRequest, [averys, sams], label("added"));
    const sessions = async () =>
      ((await testStore()!.from("client_records").select("id").eq("bundle_id", booking)).data ?? []).length;
    const add = (projectId: string, more: object = {}) =>
      post(adminRequest, {
        action: "add-session",
        projectId,
        serviceType: "engagements-couples",
        pkg: { kind: "own", name: "Surprise Proposal" },
        status: "contract-signed",
        ...more,
      });
    const before = await rowsOf(averys, sams);
    for (const from of [averys, sams]) expect(await add(from.id, { eventDate: day(90) }), from.name).toEqual(REFUSED);
    expect(await sessions()).toBe(2);
    const terms = (fields: object) => post(adminRequest, { action: "terms", bookingId: booking, ...fields });
    expect(await terms({ package: BUNDLE.toLowerCase(), total: "700" })).toEqual(REFUSED);
    expect(await readBookingMoney(booking)).toMatchObject({ package_name: null, total_cents: null });
    expect(await rowsOf(averys, sams)).toEqual(before);

    expect(await terms({ package: "Our year", total: "700" })).toEqual([200, { ok: true }]);
    expect((await add(averys.id, { pkg: { kind: "own", name: "Essentials" } }))[0]).toBe(200);
    // One that's over already gives nothing away.
    expect((await add(averys.id, { eventDate: day(-1) }))[0]).toBe(200);
    expect(await sessions()).toBe(4);

    const alone = await newProject(adminRequest, "Both ways one-off", {
      serviceType: "family-portraits",
      email: avery,
      partner: { email: stampedAddress("both ways other"), name: "Sam Lane" },
    });
    expect((await add(alone.id, { label: label("one-off") }))[0]).toBe(200);
  });

  test("a save that would make one is refused, a booking already that way still saves, and so does the fix", async ({
    adminRequest,
  }) => {
    const { averys, sams } = await bothWaysRound(adminRequest, "both ways saved");
    await newBooking(adminRequest, [averys, sams], label("saved"));
    const over = { package: "Surprise Proposal", project_name: null, included_in: null };
    // What the couples session is before each save, and the save.
    for (const [tag, was, fields] of [
      ["package", { package: "Essentials" }, { package: "Surprise Proposal" }],
      ["name", { package: "Essentials" }, { projectName: "Surprise proposal" }],
      ["date", { ...over, event_date: day(-1) }, { eventDate: day(30) }],
      ["no date", { ...over, event_date: day(-1) }, { eventDate: "" }],
      ["status", { ...over, event_date: day(60), status: "shot" }, { status: "planning" }],
    ] as const) {
      await patchProject(averys.id, { event_date: day(60), status: "contract-signed", ...was });
      const before = await rowsOf(averys, sams);
      expect(await save(adminRequest, averys.id, { ...fields, phone: "(703) 555-0111" }), tag).toEqual(REFUSED);
      expect(await rowsOf(averys, sams), tag).toEqual(before);
    }
    // Included in a bundle another session holds, which is over by itself.
    await patchProject(sams.id, { package: BUNDLE, event_date: day(-1) });
    await patchProject(averys.id, { package: "Essentials", project_name: "Downtown at sunset", status: "contract-signed" });
    const before = await rowsOf(averys, sams);
    expect(await save(adminRequest, averys.id, { includedIn: BUNDLE })).toEqual(REFUSED);
    expect(await rowsOf(averys, sams)).toEqual(before);
    await patchProject(sams.id, { package: null, event_date: day(200) });

    // Already that way, by hand.
    await patchProject(averys.id, over);
    expect((await save(adminRequest, averys.id, { phone: "(703) 555-0122" }))[0]).toBe(200);
    expect((await save(adminRequest, averys.id, { eventDate: day(61) }))[0]).toBe(200);
    expect(await readProject(averys.id, "phone, event_date")).toEqual({ phone: "(703) 555-0122", event_date: day(61) });
    expect((await save(adminRequest, averys.id, { package: "Essentials" }))[0]).toBe(200);
    expect((await readProject(averys.id, "package")).package).toBe("Essentials");
  });

  test("grouping them in the portal is refused in the words for different people, and works the day after", async ({
    adminRequest,
    portalPage,
  }) => {
    const { averys, sams, avery } = await bothWaysRound(adminRequest, "both ways portal");
    await patchProject(averys.id, { package: "Surprise Proposal" });
    const { request } = await portalPage(avery);
    const join = async () =>
      answer(
        await request.post("/api/portal/booking", {
          data: { action: "join", projectIds: [averys.id, sams.id], label: label("portal") },
        }),
      );
    const before = await rowsOf(averys, sams);
    expect(await join()).toEqual([422, { error: BOOKING_REFUSAL.mixedPortal }]);
    expect(await rowsOf(averys, sams)).toEqual(before);
    await patchProject(averys.id, { event_date: day(-1) });
    expect((await join())[0]).toBe(200);
  });

  test("one already that way says so in red on every session, by the people card and in Compose, until the day has passed", async ({
    adminRequest,
    adminPage,
  }) => {
    test.slow();
    const { averys, sams } = await bothWaysRound(adminRequest, "both ways red");
    await newBooking(adminRequest, [averys, sams], label("red"));
    const card = partOf(adminPage, "Who gets the emails");
    const details = async (id: string) => {
      await adminPage.goto(`/admin/projects/${id}?tab=details`);
      await expect(card).toBeVisible();
    };
    const seen = adminPage.getByText(SURPRISE_SEEN, { exact: true });
    const leftOut = adminPage.getByText(PARTNER_LEFT_OUT, { exact: true });
    await details(averys.id);
    await expect(seen).toHaveCount(0);

    await patchProject(averys.id, { package: "Surprise Proposal" });
    for (const { id } of [averys, sams]) {
      await details(id);
      await expect(card.getByText(SURPRISE_SEEN, { exact: true })).toBeVisible();
      await expect(seen).toHaveClass(/text-danger/);
      await expect(leftOut).toHaveCount(0);
      await adminPage.goto(`/admin/projects/${id}?tab=messages`);
      await openComposeBar(adminPage);
      await expect(seen).toBeVisible();
      await expect(seen).toHaveClass(/text-danger/);
      await expect(leftOut).toHaveCount(0);
    }

    await patchProject(averys.id, { event_date: day(-1) });
    await details(averys.id);
    await expect(seen).toHaveCount(0);
  });

  test("a refused save says why beside its button", async ({ adminRequest, adminPage }) => {
    const { averys, sams } = await bothWaysRound(adminRequest, "both ways button");
    await newBooking(adminRequest, [averys, sams], label("button"));
    await patchProject(averys.id, { package: "Surprise Proposal", status: "shot" });
    await adminPage.goto(`/admin/projects/${averys.id}`);
    await adminPage.locator("#project-status").selectOption("planning");
    await adminPage.getByRole("button", { name: "Save status" }).click();
    await expect(adminPage.getByRole("alert").filter({ hasText: BOOKING_REFUSAL.surprise })).toBeVisible();
    expect((await readProject(averys.id, "status")).status).toBe("shot");
  });
});

test.describe("what is sent about a surprise", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("Compose names the client alone, offers the surprise plan, and sends to the client and the Cc list", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const planner = stampedAddress("surprise planner");
    const p = await surpriseThread(adminRequest, fakes, "compose", { cc: [planner] });
    await makeSurprise(p, p.sam);

    await adminPage.goto(`/admin/projects/${p.id}?tab=messages`);
    await openComposeBar(adminPage);
    await expect(adminPage.getByText("To: Avery", { exact: true })).toBeVisible();
    await expect(adminPage.getByText(PARTNER_LEFT_OUT, { exact: true })).toBeVisible();
    await expect(
      adminPage.getByRole("combobox", { name: "Email template" }).locator("option", { hasText: "Surprise proposal plan" }),
    ).toHaveCount(1);
    await adminPage.goto(`/admin/projects/${p.id}?tab=details`);
    const card = partOf(adminPage, "Who gets the emails");
    await expect(card.getByText(PARTNER_LEFT_OUT, { exact: true })).toBeVisible();
    await expect(card.getByText(/^Gets your emails from the site/)).toHaveCount(0);
    await expect(card.getByText(SURPRISE_OVER, { exact: true })).toHaveCount(1);
    await expect(card.getByText(p.sam, { exact: true })).toBeVisible();
    // With no partner on it yet, the empty field promises them nothing either.
    await patchProject(p.id, { partner_email: null, partner_name: null });
    await adminPage.reload();
    await expect(card.getByLabel("Partner", { exact: true })).toBeVisible();
    await expect(card.getByText(/^Gets your emails from the site/)).toHaveCount(0);
    await expect(card.getByText(PARTNER_LEFT_OUT, { exact: true })).toHaveCount(0);
    await patchProject(p.id, { package: "Essentials" });
    await adminPage.reload();
    await expect(card.getByText(/^Gets your emails from the site/)).toBeVisible();
    await makeSurprise(p, p.sam);

    const send = (data: object) =>
      adminRequest.post("/api/admin/send-email", {
        data: { projectId: p.id, subject: "Saturday", body: "See you then.", ...data },
      });
    expect((await send({})).status()).toBe(200);
    const went = sentTo(await sends(fakes), p.email).at(-1);
    expect(toOf(went)).toEqual([p.email]);
    expect(ccOf(went)).toEqual([planner]);
    // Their address still takes no other role.
    expect((await send({ cc: [p.sam] })).status()).toBe(422);
    expect(reaching(await sends(fakes), p.sam)).toEqual([]);
  });

  test("Julian's answer from Gmail and a released reply go to the client alone", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const p = await surpriseThread(adminRequest, fakes, "gmail");
    await seedPeople(p.id, { partner: { email: p.sam, name: "Sam Lane" } });
    // Held while the partner was still one of the people, so held for both.
    const held = await receive(adminRequest, fakes, p, {
      from: `Julian Perez <${JULIAN}>`,
      text: "Held before the package changed.",
      authentication: GRAY,
    });
    const row = await keyed(p, held);
    expect(row?.to_addr).toBe(`${p.email}, ${p.sam}`);
    await patchProject(p.id, { package: "Surprise Proposal", event_date: day(60) });

    await receive(adminRequest, fakes, p, { from: ADMIN, text: "The roof is booked.", authentication: VERIFIED });
    const relay = sentTo(await sends(fakes), p.email).at(-1);
    expect(relay?.body?.text).toBe("The roof is booked.");
    expect(toOf(relay)).toEqual([p.email]);

    await openThread(adminPage, p);
    // The owner's thread still names the partner; Release names the client.
    await expect(
      rowOn(adminPage, "Held before the package changed.").getByRole("button", { name: /^Release to / }),
    ).toHaveText("Release to Avery");
    expect((await act(adminRequest, "release", p.id, String(row!.id))).status()).toBe(200);
    const released = sentTo(await sends(fakes), p.email).at(-1);
    expect(released?.body?.text).toBe("Held before the package changed.");
    expect(toOf(released)).toEqual([p.email]);
    expect(reaching(await sends(fakes), p.sam)).toEqual([]);
  });

  test("the partner's own reply is filed for Julian alone, saying why, and his alert names who an answer reaches", async ({
    adminRequest,
    adminPage,
    portalPage,
    fakes,
  }) => {
    const p = await surpriseThread(adminRequest, fakes, "reply");
    await makeSurprise(p, p.sam);
    const reply = await receive(adminRequest, fakes, p, {
      from: `Sam Lane <${p.sam}>`,
      text: "What are we doing on Saturday?",
      authentication: VERIFIED,
    });
    expect(await keyed(p, reply)).toMatchObject({ status: "unverified", status_detail: LEFT_OUT_DETAIL });
    const alert = await lastAlert(fakes);
    const lines = textOf(alert).trimEnd().split("\n");
    expect(lines[0]).toBe(
      "Sam Lane replied on Avery Lane. They're left out until the day has passed, so this is filed for you only. An answer goes to Avery.",
    );
    expect(lines.at(-1)).toContain("Avery");
    expect(lines.at(-1)).not.toContain("Sam");
    expect(reaching(await sends(fakes), p.sam)).toEqual([]);

    await openThread(adminPage, p);
    await expect(rowOn(adminPage, "What are we doing on Saturday?")).toContainText("Sam (partner)");
    await expect(adminPage.getByRole("region", { name: "Next step" })).toContainText(
      "they're left out until the day has passed",
    );
    const avery = await portalPage(p.email);
    await avery.goto(`/portal/projects/${p.id}`);
    await expect(avery.getByRole("list", { name: "Messages" })).toBeVisible();
    await expectNoneOf(avery, ["What are we doing on Saturday?"]);
  });
});

test.describe("the forms and a surprise", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const PHONE = "(703) 555-0177";
  const texted = async (fakes: Fakes) => (await fakes.calls("twilio")).filter((c) => c.body?.To === "+17035550177");
  const freshIp = () => `10.247.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
  const submit = (ctx: APIRequestContext, path: string, data: object) =>
    ctx.post(path, { headers: { "x-forwarded-for": freshIp() }, data });
  const inquiry = (email: string, extra: object = {}) => ({
    name: "Sam Lane",
    email,
    phone: PHONE,
    service: "engagements-couples",
    message: "Is June open?",
    hp_company: "",
    ...extra,
  });
  // The projects an address is the client of.
  const projectsOf = async (email: string) =>
    ((await testStore()!.from("client_records").select("id").eq("email", email)).data ?? []).map((r) => r.id as string);

  test("the partner's inquiry and questionnaire start projects of their own, by their address or the surprise's link", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    const p = await surpriseThread(adminRequest, fakes, "forms partner");
    await makeSurprise(p, p.sam);
    const columns = "inquiry_message, questionnaire_snapshot, partner_email, phone";
    const before = await readProject(p.id, columns);
    const link = { project: p.id, key: formKeyFor(p.id) };

    expect((await submit(keyless, "/api/inquire", inquiry(p.sam, link))).status()).toBe(200);
    const theirs = await projectsOf(p.sam);
    expect(theirs).toHaveLength(1);
    expect(theirs).not.toContain(p.id);

    const form = completeQuestionnaire(
      "engagements-couples",
      p.id,
      { fullName: "Sam Lane", email: p.sam, partnerFullName: "Avery Lane" },
      link.key,
    );
    expect((await submit(keyless, "/api/questionnaire", form)).status()).toBe(200);
    expect(await readProject(p.id, columns)).toEqual(before);
    // Nothing about the surprise's own project goes to them.
    for (const email of reaching(await sends(fakes), p.sam)) {
      expect(JSON.stringify(email.body)).not.toContain(p.id);
    }
  });

  test("the bare link opens with the couple alone, and Essentials sent from it changes nothing but the alert", async ({
    adminRequest,
    page,
    fakes,
  }) => {
    test.slow();
    const service = "engagements-couples";
    const bundle = bundleById("proposal-engagement")!.name;
    const couple = {
      serviceType: service,
      eventDate: day(60),
      email: stampedAddress("bare link client"),
      partner: { email: stampedAddress("bare link partner"), name: "Sam Lane" },
    };
    const secret = "The rose garden gate";
    const { answers } = completeQuestionnaire(service, undefined, {
      fullName: "Avery Lane",
      email: couple.email,
      partnerFullName: "Sam Lane",
      package: "Surprise Proposal",
      eventDate: day(60),
      proposalLocation: secret,
    });
    const answered = { client_name: "Avery Lane", phone: PHONE, guest_count: 2, questionnaire_snapshot: JSON.stringify(answers) };

    const alone = await newProject(adminRequest, "Bare link alone", couple);
    await patchProject(alone.id, { ...answered, package: "Surprise Proposal" });
    const proposal = await newProject(adminRequest, "Bare link proposal", couple);
    const engagement = await newProject(adminRequest, "Bare link engagement", { ...couple, eventDate: day(200) });
    const booking = await newBooking(adminRequest, [proposal, engagement], `E2E bare link ${Date.now()}`);
    await bookingMoney(booking, { package_name: bundle });
    await patchProject(proposal.id, { ...answered, package: bundle, project_name: "Surprise proposal" });
    await patchProject(engagement.id, { included_in: bundle });

    await page.setExtraHTTPHeaders({ "x-forwarded-for": freshIp() });
    const [year, month, date] = day(90).split("-");
    for (const p of [alone, proposal]) {
      const res = await page.goto(`/questionnaire/${service}?project=${p.id}&key=${formKeyFor(p.id)}`);
      const source = (await res?.text()) ?? "";
      for (const words of [secret, day(60), formatEventDate(day(60))]) expect(source, words).not.toContain(words);
      await expect(page.getByText("Your answers autosave in this browser.")).toBeVisible();
      const line = page.getByText("Already sent your answers?", { exact: false });
      await expect(line).toHaveText("Already sent your answers? Sign in to see them.");
      await expect(line.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", `/portal/projects/${p.id}`);
      await expect(page.locator("#fullName")).toHaveValue("Avery Lane");
      await expect(page.locator("#email")).toHaveValue(couple.email);

      const sections: string[] = [];
      for (let i = 1; i <= 20; i++) {
        await expect(page.getByText(new RegExp(`^Section ${i} of \\d+$`))).toBeVisible();
        sections.push(...(await page.getByRole("heading", { level: 2 }).allInnerTexts()));
        const packages = page.locator("#package");
        if (await packages.count()) {
          await expect(packages).toHaveValue("");
          await expect(page.locator("#eventDate")).toHaveValue("");
          await packages.selectOption("Essentials");
          await page.locator("#eventDate").fill(`${month}/${date}/${year}`);
        }
        await satisfyVisible(page);
        const next = page.getByRole("button", { name: /Next →/ });
        if (!(await next.count())) break;
        await next.click();
      }
      expect(sections).toContain("Session planning");
      expect(sections).not.toContain("Surprise proposal logistics");

      const before = await readProject(p.id, "package, event_date");
      const sent = page.waitForResponse(
        (r) => new URL(r.url()).pathname === "/api/questionnaire" && r.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Submit questionnaire" }).click();
      expect((await sent).status()).toBe(200);
      expect(await readProject(p.id, "package, event_date")).toEqual(before);
      const { questionnaire_snapshot } = await readProject(p.id, "questionnaire_snapshot");
      expect(JSON.parse(String(questionnaire_snapshot))).toMatchObject({ proposalLocation: secret });
      const alert = textOf(await lastAlert(fakes));
      expect(alert).toContain("They wrote Essentials for the package. The project still says Surprise Proposal.");
      expect(alert).toContain(`The project still says ${formatEventDate(day(60))}.`);
    }
  });

  test("a session beside a surprise tells Julian the package and sessions its short form asked for, and its answer says nothing of the booking but to the client signed in", async ({
    adminRequest,
    keyless,
    portalPage,
    fakes,
  }) => {
    const couple = {
      email: stampedAddress("short form client"),
      partner: { email: stampedAddress("short form partner"), name: "Sam Lane" },
    };
    const proposal = await newProject(adminRequest, "Short form proposal", {
      ...couple,
      serviceType: "engagements-couples",
      eventDate: day(60),
    });
    const wedding = await newProject(adminRequest, "Short form wedding", { ...couple, serviceType: "weddings", eventDate: day(300) });
    await newBooking(adminRequest, [proposal, wedding], `E2E short form ${Date.now()}`);
    await patchProject(proposal.id, { package: "Surprise Proposal" });

    const who = { fullName: "Avery Lane", email: couple.email, partnerFullName: "Sam Lane", package: "Mini", eventDate: day(300) };
    const form = completeQuestionnaire("weddings", wedding.id, who, formKeyFor(wedding.id));
    const answers = { ...form.answers, bundleInterest: ["Wedding Films"] };
    const res = await submit(keyless, "/api/questionnaire", { ...form, answers });
    expect(res.status(), await res.text()).toBe(200);
    // As a one-off's answer reads.
    const said = await res.json();
    expect(said).toMatchObject({ ok: true, attachedToProject: true });
    expect(said).not.toHaveProperty("booking");
    expect(said).not.toHaveProperty("siblings");
    const alert = textOf(await lastAlert(fakes));
    expect(alert).toMatch(/Which package are you booked into[^\n]*\n {2}Mini\n/);
    expect(alert).toMatch(/Interested in adding any of these\?:\n {2}Wedding Films\n/);
    // A session of a booking takes its package from Julian alone.
    expect((await readProject(wedding.id, "package")).package).toBeNull();

    const client = (await portalPage(couple.email)).request;
    const theirs = await submit(client, "/api/questionnaire", { ...form, answers });
    expect(theirs.status(), await theirs.text()).toBe(200);
    expect(await theirs.json()).toMatchObject({
      attachedToProject: true,
      siblings: { "engagements-couples": { project: proposal.id } },
      booking: true,
    });
  });

  test("signed in as the partner, the client's address and the project's id don't make a form trusted", async ({
    adminRequest,
    portalPage,
    fakes,
  }) => {
    const p = await surpriseThread(adminRequest, fakes, "forms signed in");
    await makeSurprise(p, p.sam, {
      phone: "(703) 555-0100",
      inquiry_message: "Our first note to you.",
      questionnaire_snapshot: JSON.stringify({ fullName: "Avery Lane", vibe: "Quiet" }),
    });
    // The partner signs in through a project of their own.
    await newProject(adminRequest, "Surprise forms own", { serviceType: "family-portraits", email: p.sam });
    const { request: sam } = await portalPage(p.sam);
    const columns =
      "client_name, email, phone, package, event_date, partner_email, partner_name, guest_count, status, inquiry_message, questionnaire_snapshot, documents";
    const before = await readProject(p.id, columns);
    const inquiries = async () =>
      (await readMessages(p.id, "kind, status, body_text"))
        .filter((m) => m.kind === "inquiry")
        .map((m) => [m.body_text, m.status]);

    expect((await submit(sam, "/api/inquire", inquiry(p.email, { project: p.id }))).status()).toBe(200);
    expect(await inquiries()).toEqual([["Is June open?", "unverified"]]);
    const form = completeQuestionnaire("engagements-couples", p.id, {
      fullName: "Avery Lane",
      email: p.email,
      partnerFullName: "Someone Else",
    });
    expect((await submit(sam, "/api/questionnaire", form)).status()).toBe(200);
    expect(String((await readProject(p.id, "questionnaire_pending")).questionnaire_pending)).toContain("Someone Else");
    expect(await readProject(p.id, columns)).toEqual(before);

    // Once the day has passed, the same sign-in is the partner's again.
    await patchProject(p.id, { event_date: day(-1) });
    const later = inquiry(p.email, { project: p.id, message: "And in July?" });
    expect((await submit(sam, "/api/inquire", later)).status()).toBe(200);
    expect(await inquiries()).toContainEqual(["And in July?", "received"]);
  });

  test("an inquiry about the bundle on a lead that wouldn't say it's a surprise starts a project that does, once", async ({
    adminRequest,
    keyless,
  }) => {
    const bundle = bundleById("proposal-engagement")!;
    for (const { tag, own, linked } of [
      { tag: "bundle keyless", own: undefined, linked: false },
      { tag: "bundle linked", own: "Essentials", linked: true },
    ]) {
      const lead = await newProject(adminRequest, `Surprise ${tag}`, {
        serviceType: "engagements-couples",
        email: stampedAddress(tag),
      });
      await patchProject(lead.id, { inquiry_message: "Our first note to you.", ...(own ? { package: own } : {}) });
      const columns = "package, inquiry_message, phone, partner_email";
      const before = await readProject(lead.id, columns);
      const about = inquiry(lead.email, {
        name: "Avery Lane",
        bundle: bundle.id,
        ...(linked ? { project: lead.id, key: formKeyFor(lead.id) } : {}),
      });
      const made = async () => (await projectsOf(lead.email)).filter((id) => id !== lead.id);
      for (const time of ["once", "twice"]) {
        expect((await submit(keyless, "/api/inquire", about)).status(), `${tag}, ${time}`).toBe(200);
        expect(await made(), `${tag}, ${time}`).toHaveLength(1);
      }
      expect(await readProject(lead.id, columns), tag).toEqual(before);
      expect((await readMessages(lead.id, "kind")).filter((m) => m.kind === "inquiry"), tag).toEqual([]);

      const [id] = await made();
      expect((await readProject(id, "package")).package, tag).toBe(bundle.name);
      const res = await people(adminRequest, id, "set-partner", stampedAddress(`${tag} partner`));
      expect(res.status(), tag).toBe(422);
      expect(await res.json(), tag).toEqual({ error: PEOPLE_REFUSALS.surprise });
    }
  });

  test("the client gets the confirmation email and no text, from either form and from an inquiry about the bundle", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    const p = await surpriseThread(adminRequest, fakes, "forms client");
    await makeSurprise(p, p.sam);
    const link = { project: p.id, key: formKeyFor(p.id) };
    const confirmations = async (to: string) =>
      reaching(await sends(fakes), to).filter((c) => String(c.body?.subject) !== "Opening note").length;

    let before = await confirmations(p.email);
    expect((await submit(keyless, "/api/inquire", inquiry(p.email, { ...link, name: "Avery Lane" }))).status()).toBe(200);
    expect(await confirmations(p.email)).toBeGreaterThan(before);

    before = await confirmations(p.email);
    const form = completeQuestionnaire(
      "engagements-couples",
      p.id,
      {
        fullName: "Avery Lane",
        email: p.email,
        partnerFullName: "Sam Lane",
        phone: PHONE,
        package: "Surprise Proposal",
        eventDate: day(60),
      },
      link.key,
    );
    expect((await submit(keyless, "/api/questionnaire", form)).status()).toBe(200);
    expect(await confirmations(p.email)).toBeGreaterThan(before);

    const asking = stampedAddress("forms bundle lead");
    const about = inquiry(asking, { bundle: "proposal-engagement" });
    expect((await submit(keyless, "/api/inquire", about)).status()).toBe(200);
    expect(await confirmations(asking)).toBeGreaterThan(0);

    expect(await texted(fakes)).toEqual([]);
    expect(reaching(await sends(fakes), p.sam)).toEqual([]);

    // Any other inquiry is texted, so the silence above is the rule's.
    expect((await submit(keyless, "/api/inquire", inquiry(stampedAddress("forms ordinary")))).status()).toBe(200);
    expect(await texted(fakes)).toHaveLength(1);
  });
});
