import { randomUUID } from "node:crypto";
import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect, hasTestStore, magicLinkFor, type Fakes } from "./support/fixtures";
import { refusing } from "./support/asked";
import {
  addMessage,
  newProject as createProject,
  patchMessage,
  patchProject,
  readMessages,
  readProject,
  stampedAddress,
  type NewProjectOptions,
} from "./support/test-store";
import {
  addSession,
  bookingMoney,
  callBookingFunction,
  newBooking,
  readBooking,
  runBackfill,
  seedBundle,
} from "./support/bookings";
import { OWNER, sentTo } from "./support/inbound";
import { looksIn } from "./support/looks";
import { expectLandsUnderMenu } from "./support/menu";
import { GROUPING, PROJECT_DETAILS, YOUR_DETAILS, openPart, shareRow } from "./support/portal";
import { openRow, rowOn, textOf, thread } from "./support/thread";
import { editor, noRichBox, richLinks, writeRich } from "./support/rich-text";
import { BLOB_STORE_HOST, uniqueFile } from "./support/blob";
import { projectDisplayName, sessionName } from "../../src/lib/project-name";
import type { BookingPayment } from "../../src/lib/bookings";
import { formatEventDate, formatHumanDate, shiftDay, studioToday } from "../../src/lib/field-format";
import { fileHref, projectUploadFolder } from "../../src/lib/uploads";
import { CLIENT_STATUS_CLIENT_LABEL } from "../../src/lib/client-status";
import { BOOKING_PLANS, LINK_WORDS, paymentMethodLabel } from "../../src/lib/labels";
import { serviceTitle } from "../../src/lib/services-data";

// A booking as its couple meet it in the portal: one page for the booking
// (/portal/bookings/<id>), with a section for each session they own, in
// session order and named as the owner's pages name them, each piece of a
// project's page inside it named for its session; the booking's own contract
// and payments at the top of it, for whoever owns every session and no one
// else; the project address of a session, which sends its owners to that
// section; sign-in, which lands on the booking when every project a person
// owns is in it; the dashboard's card for each booking; the owner's View as
// client; the booking's one message box, filed on the session that's current
// when a message is sent; a client or partner grouping their own open leads
// into a booking, or taking one out (/api/portal/booking); and a second
// photographer, who never reads a booking. Every test makes its own projects on its own addresses, its own
// bookings through the owner's route (support/bookings.ts), and reads back
// only its own rows and its own provider calls. The one backfill passes its
// own group's id.

// The portal's refusals, in Julian's words.
const NOT_THEIRS = "That project isn't on your account any more. Reload the page.";
const NOT_GROUPABLE = "Only projects that aren't booked yet can be grouped here. Write to me to change a booking.";
const TWO_BOOKINGS = "Those are in two different bookings. Write to me and I'll join them.";
const MIXED =
  "These projects have different people on them, so they can't be grouped here. Write to me and I'll sort it out.";
const ONLY_SESSION = "That's the booking's only session. Write to me to change a booking.";

const LABEL = "Wedding + Engagement";
const inMonths = (months: number) => shiftDay(studioToday(), { months });
const daysFromNow = (days: number) => shiftDay(studioToday(), { days });
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

// A project for one test, from "E2E Booking <tag>" on its own address unless
// one is given.
const newProject = (adminRequest: APIRequestContext, tag: string, opts: NewProjectOptions = {}) =>
  createProject(adminRequest, `Booking ${tag}`, opts);

// A client's wedding, seven months out, and their engagement session, two
// months out unless `engagementDate` says otherwise (null for none), both
// new inquiries with the partner saved on each, so the two share one pair.
// Each comes with its name in a booking (sessionName).
async function couple(
  adminRequest: APIRequestContext,
  tag: string,
  { engagementDate }: { engagementDate?: string | null } = {},
) {
  const partner = stampedAddress(`booking ${tag} partner`);
  const people = { partner: { email: partner, name: "Sam Lane" } };
  const wedding = await newProject(adminRequest, `${tag} wedding`, { eventDate: inMonths(7), ...people });
  const engagementDay = engagementDate === undefined ? inMonths(2) : (engagementDate ?? undefined);
  const engagement = await newProject(adminRequest, `${tag} engagement`, {
    email: wedding.email,
    serviceType: "engagements-couples",
    ...(engagementDay ? { eventDate: engagementDay } : {}),
    ...people,
  });
  return {
    email: wedding.email,
    partner,
    wedding: { ...wedding, name: sessionName({ serviceType: "weddings", eventDate: wedding.eventDate }) },
    engagement: {
      ...engagement,
      name: sessionName({ serviceType: "engagements-couples", eventDate: engagementDay }),
    },
  };
}

// A session's section on the booking page, and the session ids in the order
// the page draws their sections.
const sectionOf = (page: Page, id: string) => page.locator(`[id="session-${id}"]`);
const sectionOrder = (page: Page) =>
  page.locator('section[id^="session-"]').evaluateAll((sections) => sections.map((s) => s.id.slice("session-".length)));

// A region by its whole name.
const region = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

// The name of every section on the page that's a region (its aria-label, else
// the text of what labels it, the visually hidden part included).
const regionNames = (page: Page) =>
  page.locator("section[aria-label], section[aria-labelledby]").evaluateAll((sections) =>
    sections.map((s) =>
      (
        s.getAttribute("aria-label") ??
        (s.getAttribute("aria-labelledby") ?? "")
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? "")
          .join(" ")
      )
        .replace(/\s+/g, " ")
        .trim(),
    ),
  );

// A project's grouping as the store holds it, and the activity notes on it.
const groupOf = (id: string) => readProject(id, "bundle_id, bundle_label");
async function notesOn(id: string): Promise<string[]> {
  const { status_history } = await readProject(id, "status_history");
  return ((status_history ?? []) as { note?: string }[]).map((e) => e.note ?? "").filter(Boolean);
}

// A grouping request as the dashboard's panel posts it.
const group = (client: APIRequestContext, data: Record<string, unknown>) =>
  client.post("/api/portal/booking", { data });

// A post as the booking page's box sends it: the session the box was drawn
// for, and the booking's id.
const postInBox = (client: APIRequestContext, projectId: string, bookingId: string, words: string) =>
  client.post("/api/portal/messages", { data: { projectId, bookingId, bodyHtml: `<p>${words}</p>` }, timeout: 60_000 });

// The text of the couple's portal posts filed on a project.
const portalPosts = async (id: string) =>
  (await readMessages(id, "kind, body_text")).filter((r) => r.kind === "portal").map((r) => r.body_text);

// The labels of a project's links and files.
const documentLabels = async (id: string) =>
  (((await readProject(id, "documents")).documents ?? []) as { label?: string }[]).map((d) => d.label);

// Answers the browser's upload to Vercel Blob the way Blob does: the stored
// file's address in the site's private store, with a random suffix before
// the extension (uploads.spec.ts checks the upload itself).
async function answerUploads(page: Page) {
  await page.route(
    (url) => url.searchParams.has("pathname") && /\/blob\/?$/.test(url.pathname),
    async (route) => {
      const pathname = new URL(route.request().url()).searchParams.get("pathname") ?? "";
      const stored = pathname.replace(/(\.[^./]*)?$/, `-${Date.now().toString(36)}$1`);
      const url = new URL(stored, `https://${BLOB_STORE_HOST}`).href;
      await route.fulfill({
        status: 200,
        headers: { "access-control-allow-origin": "*" },
        json: { url, downloadUrl: `${url}?download=1`, pathname: stored, contentType: "application/pdf", contentDisposition: "inline" },
      });
    },
  );
}

// Where a sign-in link lands a person (the page verify sends them to), asked
// for from an address of its own so the sign-in limit never trips.
let ipSeq = 0;
async function landing(
  request: APIRequestContext,
  fakes: Pick<Fakes, "calls">,
  email: string,
  next?: string,
): Promise<string> {
  const before = sentTo(await fakes.calls("resend"), email).length;
  const asked = await request.post("/api/portal/request-link", {
    data: { email, hp_company: "", ...(next ? { next } : {}) },
    headers: { "x-forwarded-for": `10.248.${Math.floor(Math.random() * 250)}.${(++ipSeq % 250) + 1}` },
  });
  expect(asked.status()).toBe(200);
  await expect.poll(async () => sentTo(await fakes.calls("resend"), email).length, { message: "a new sign-in link" }).toBe(
    before + 1,
  );
  const res = await request.get(await magicLinkFor(email), { maxRedirects: 0 });
  return new URL(res.headers().location ?? "", "http://localhost").pathname;
}

test.describe("a booking's page in the portal", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("a booking that can't be read leaves a session's own page up, and it leads to the booking again once it can", async ({
    adminRequest,
    portalPage,
  }) => {
    const wedding = await newProject(adminRequest, "Portal booking unread", { serviceType: "weddings" });
    const id = await newBooking(adminRequest, [wedding], LABEL);
    const page = await portalPage(wedding.email);
    const own = `/portal/projects/${wedding.id}`;

    const refusedOne = await refusing("GET bookings", 1, async () => {
      await page.goto(own);
      await expect(page.getByRole("region", { name: "Your next step" })).toBeVisible();
    });
    expect(refusedOne).toBe(true);
    expect(new URL(page.url()).pathname).toBe(own);

    await page.goto(own);
    await expect(page).toHaveURL(new RegExp(`/portal/bookings/${id}#session-${wedding.id}$`));
  });

  test("the client reads the booking's name, its sessions in order, a section for each with every piece named for it, then Messages", async ({
    adminRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "page", { engagementDate: null });
    const proposal = (label: string) => [
      { id: "p", type: "proposal", label, url: `https://links.example.com/${encodeURIComponent(label)}`, uploadedBy: "julian" },
    ];
    await patchProject(c.wedding.id, { documents: proposal("Wedding proposal") });
    await patchProject(c.engagement.id, { documents: proposal("Engagement proposal") });
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);

    const page = await portalPage(c.email);
    await page.goto(`/portal/bookings/${id}`);
    await expect(page.getByRole("heading", { level: 1, name: LABEL, exact: true })).toBeVisible();
    // The dated wedding first, then the undated engagement; the list to jump
    // to each, then to the messages.
    expect(c.engagement.name).toBe("Engagement");
    const jump = page.getByRole("navigation", { name: "On this page" }).getByRole("link");
    await expect(jump).toHaveText([c.wedding.name, c.engagement.name, "Messages"]);
    expect(await jump.evaluateAll((links) => links.map((a) => a.getAttribute("href")))).toEqual([
      `#session-${c.wedding.id}`,
      `#session-${c.engagement.id}`,
      "#messages",
    ]);
    expect(await sectionOrder(page)).toEqual([c.wedding.id, c.engagement.id]);

    for (const [s, service, proposed] of [
      [c.wedding, "weddings", "Wedding proposal"],
      [c.engagement, "engagements-couples", "Engagement proposal"],
    ] as const) {
      const section = sectionOf(page, s.id);
      await expect(region(page, s.name)).toBeVisible();
      await expect(section.getByRole("heading", { level: 2, name: s.name, exact: true })).toBeVisible();
      await expect(section).toContainText(s.eventDate ? formatEventDate(s.eventDate) : "Date to be set");
      await expect(section).toContainText(CLIENT_STATUS_CLIENT_LABEL["new-inquiry"]);
      // Each session's own next step: its proposal is linked.
      await expect(region(page, `Next step for ${s.name}`).getByRole("heading", { name: "Your proposal is ready" })).toBeVisible();
      await expect(section.getByText(/^Step \d+ of \d+: Inquiry$/)).toBeVisible();
      await expect(region(page, `Files for ${s.name}`).getByRole("link", { name: proposed })).toBeVisible();
      await expect(region(page, `Your day for ${s.name}`)).toContainText(serviceTitle(service) ?? "");
      await expect(section.getByRole("link", { name: /^Open your .+ questionnaire/ })).toHaveAttribute(
        "href",
        new RegExp(`^/questionnaire/${service}\\?project=${s.id}&`),
      );
      // Its questionnaire card is headed inside the section, as an h3.
      await expect(section.getByRole("heading", { level: 3, name: "Your planning questionnaire" })).toBeVisible();
      // The details fold shut; the upload is the session's own.
      await expect(page.getByRole("button", { name: `${YOUR_DETAILS} for ${s.name}`, exact: true })).toBeVisible();
      await expect(region(page, `${YOUR_DETAILS} for ${s.name}`)).toHaveCount(0);
      await expect(shareRow(page, s.name)).toBeVisible();
    }
    // Nothing is named as a one-off's page names it, so no two regions share
    // a name.
    await expect(page.getByRole("region", { name: "Your next step" })).toHaveCount(0);
    const names = await regionNames(page);
    expect(names).toContain(`Files for ${c.engagement.name}`);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
    // The messages come after every session.
    await expect(region(page, "Messages")).toBeVisible();
    expect(
      await page.locator("#messages").evaluate((messages) =>
        [...document.querySelectorAll('section[id^="session-"]')].every(
          (s) => !!(s.compareDocumentPosition(messages) & Node.DOCUMENT_POSITION_FOLLOWING),
        ),
      ),
    ).toBe(true);
  });

  test("three undated newborn sessions read in one order, by the same numbered names, in the owner's header and on the couple's page", async ({
    adminRequest,
    adminPage,
    portalPage,
  }) => {
    const first = await newProject(adminRequest, "newborn", { serviceType: "newborn" });
    const label = "First Year Bundle";
    const second = await addSession(adminRequest, first, { serviceType: "newborn", status: "in-conversation", label });
    const third = await addSession(adminRequest, first, { serviceType: "newborn", status: "in-conversation" });
    const id = String((await readProject(first.id, "bundle_id")).bundle_id);
    const ids = [first.id, second.id, third.id];
    const noun = sessionName({ serviceType: "newborn" });
    const names = [1, 2, 3].map((n) => `${noun} (${n})`);
    expect([second.name, third.name]).toEqual(names.slice(1));

    await adminPage.goto(`/admin/projects/${second.id}`);
    const switcher = adminPage.getByRole("navigation", { name: `Sessions in ${label}` }).getByRole("link");
    await expect(switcher).toHaveCount(3);
    expect(await switcher.evaluateAll((links) => links.map((a) => a.getAttribute("href")))).toEqual(
      ids.map((s) => `/admin/projects/${s}`),
    );
    for (const [i, name] of names.entries()) await expect(switcher.nth(i)).toContainText(name);
    await expect(switcher.nth(1)).toHaveAttribute("aria-current", "page");

    const page = await portalPage(first.email);
    await page.goto(`/portal/bookings/${id}`);
    expect(await sectionOrder(page)).toEqual(ids);
    await expect(page.getByRole("navigation", { name: "On this page" }).getByRole("link")).toHaveText([...names, "Messages"]);
    for (const [i, s] of ids.entries()) {
      await expect(sectionOf(page, s).getByRole("heading", { level: 2, name: names[i], exact: true })).toBeVisible();
    }
  });

  test("the partner reads the same page, each section as the partner: their own name, and no phone", async ({
    adminRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "partner page");
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    const page = await portalPage(c.partner);
    await page.goto(`/portal/bookings/${id}`);
    await expect(page.getByRole("heading", { level: 1, name: LABEL, exact: true })).toBeVisible();
    expect(await sectionOrder(page)).toEqual([c.engagement.id, c.wedding.id]);
    for (const s of [c.engagement, c.wedding]) {
      const details = await openPart(page, PROJECT_DETAILS, s.name);
      await expect(details.getByLabel("Your name")).toHaveValue("Sam Lane");
      await expect(details.getByLabel("Phone")).toHaveCount(0);
    }
  });

  test("with roles swapped between sessions, the phone shows only in the sections where the reader is the client", async ({
    adminRequest,
    portalPage,
  }) => {
    const other = stampedAddress("booking swapped other");
    const wedding = await newProject(adminRequest, "swapped wedding", {
      eventDate: inMonths(7),
      partner: { email: other, name: "Sam Lane" },
    });
    // The same two people, the other way round.
    const engagement = await newProject(adminRequest, "swapped engagement", {
      email: other,
      serviceType: "engagements-couples",
      eventDate: inMonths(2),
      partner: { email: wedding.email, name: "Avery Lane" },
    });
    const id = await newBooking(adminRequest, [wedding, engagement], LABEL);
    const page = await portalPage(wedding.email);
    await page.goto(`/portal/bookings/${id}`);
    expect(await sectionOrder(page)).toEqual([engagement.id, wedding.id]);

    const asClient = await openPart(page, YOUR_DETAILS, sessionName({ serviceType: "weddings", eventDate: wedding.eventDate }));
    await expect(asClient.getByLabel("Phone")).toBeVisible();
    await expect(asClient.getByLabel("Partner name")).toHaveValue("Sam Lane");
    const asPartner = await openPart(
      page,
      PROJECT_DETAILS,
      sessionName({ serviceType: "engagements-couples", eventDate: engagement.eventDate }),
    );
    await expect(asPartner.getByLabel("Phone")).toHaveCount(0);
    await expect(asPartner.getByLabel("Your name")).toHaveValue("Avery Lane");
  });

  test("a stranger, a second photographer on one of its sessions, an id that isn't one and a booking that ended all get a 404", async ({
    adminRequest,
    portalRequest,
  }) => {
    const c = await couple(adminRequest, "not found");
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    const address = `/portal/bookings/${id}`;

    const stranger = await newProject(adminRequest, "stranger");
    let client = await portalRequest(stranger.email);
    expect((await client.get(address)).status()).toBe(404);

    const second = stampedAddress("booking second shooter");
    const shared = await adminRequest.post("/api/admin/collaborators", {
      data: { action: "add", projectId: c.wedding.id, email: second, sendInvite: false },
    });
    expect(shared.status()).toBe(200);
    client = await portalRequest(second);
    expect((await client.get(address)).status()).toBe(404);

    client = await portalRequest(c.email);
    expect((await client.get(address)).status()).toBe(200);
    expect((await client.get("/portal/bookings/not-an-id")).status()).toBe(404);

    // Taking out one of two ends the booking; its page goes with it.
    const out = await adminRequest.post("/api/admin/booking", { data: { action: "unlink", projectId: c.engagement.id } });
    expect(out.status(), await out.text()).toBe(200);
    expect(await out.json()).toMatchObject({ dissolved: true });
    expect((await client.get(address)).status()).toBe(404);
  });

  test("signed out, the booking page sends the client to sign in, and the link brings them back to it", async ({
    adminRequest,
    page,
  }) => {
    const c = await couple(adminRequest, "signed out");
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    await page.goto(`/portal/bookings/${id}`);
    await expect(page).toHaveURL(/\/portal\?from=/);
    expect(new URL(page.url()).searchParams.get("from")).toBe(`/portal/bookings/${id}`);
    await page.getByLabel("Email").fill(c.email);
    await page.getByRole("button", { name: /send/i }).click();
    await expect(page.getByText(/sign-in link is on its way/)).toBeVisible();
    await page.goto(await magicLinkFor(c.email));
    await expect(page).toHaveURL(new RegExp(`/portal/bookings/${id}$`));
    expect(await sectionOrder(page)).toEqual([c.engagement.id, c.wedding.id]);
  });

  test("a session whose partner was changed by hand shows only to whoever still owns it", async ({
    adminRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "pair broken");
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    await patchProject(c.engagement.id, { partner_email: stampedAddress("booking pair broken other") });

    let page = await portalPage(c.partner);
    await page.goto(`/portal/bookings/${id}`);
    expect(await sectionOrder(page)).toEqual([c.wedding.id]);
    await expect(page.getByRole("navigation", { name: "On this page" }).getByRole("link")).toHaveText([
      c.wedding.name,
      "Messages",
    ]);

    page = await portalPage(c.email);
    await page.goto(`/portal/bookings/${id}`);
    expect(await sectionOrder(page)).toEqual([c.engagement.id, c.wedding.id]);
  });

  test("a session whose stored email differed from the client's only in case is theirs on the booking page once the backfill made it", async ({
    adminRequest,
    portalPage,
  }) => {
    const wedding = await newProject(adminRequest, "case wedding", { eventDate: inMonths(7) });
    const engagement = await newProject(adminRequest, "case engagement", {
      email: wedding.email,
      serviceType: "engagements-couples",
    });
    // Stored by older code as typed.
    await patchProject(engagement.id, { email: wedding.email.toUpperCase() });
    const groupId = await seedBundle([wedding, engagement], undefined, LABEL);
    expect(await runBackfill([groupId])).toEqual({ made: 1, cleared: 0, leftMixed: 0 });
    expect((await readProject(engagement.id, "email")).email).toBe(wedding.email);

    const page = await portalPage(wedding.email);
    await page.goto(`/portal/bookings/${groupId}`);
    // Both sessions show: every session of the booking is theirs.
    expect(await sectionOrder(page)).toEqual([wedding.id, engagement.id]);
  });

  test("the thread holds every session's rows and events, each named by its session, with each row's links named by its own session's words", async ({
    adminRequest,
    portalPage,
    baseURL,
  }) => {
    const c = await couple(adminRequest, "thread");
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    const origin = new URL(baseURL!).origin;
    const weddingPage = `${origin}/portal/projects/${c.wedding.id}`;
    const bookingPage = `${origin}/portal/bookings/${id}`;
    await addMessage(c.wedding.id, { direction: "in", body: `THREAD-WEDDING our page ${weddingPage}`, sentAt: hoursAgo(2) });
    await addMessage(c.engagement.id, {
      direction: "in",
      body: `THREAD-ENGAGEMENT the booking ${bookingPage} and the wedding ${weddingPage}`,
      sentAt: hoursAgo(1),
    });
    // The same events on both sessions, under the same ids: the answers
    // coming in, and a file Julian shared.
    const at = hoursAgo(3);
    const shared = { id: "same", type: "proposal", label: "Proposal", url: "https://links.example.com/proposal", uploadedBy: "julian", uploadedAt: at };
    for (const s of [c.wedding, c.engagement]) await patchProject(s.id, { questionnaire_at: at, documents: [shared] });

    const page = await portalPage(c.email);
    const keyWarnings: string[] = [];
    page.on("console", (m) => {
      if (/same key/i.test(m.text())) keyWarnings.push(m.text());
    });
    await page.goto(`/portal/bookings/${id}`);

    const weddingRow = rowOn(page, "THREAD-WEDDING");
    await expect(weddingRow).toContainText(c.wedding.name);
    await expect(weddingRow).not.toContainText(c.engagement.name);
    const engagementRow = rowOn(page, "THREAD-ENGAGEMENT");
    await expect(engagementRow).toContainText(c.engagement.name);
    await expect(engagementRow).not.toContainText(c.wedding.name);

    for (const text of ["Your questionnaire answers came in", "I shared Proposal"]) {
      const events = thread(page).getByRole("listitem").filter({ hasText: text });
      await expect(events).toHaveCount(2);
      await expect(events.filter({ hasText: c.wedding.name })).toHaveCount(1);
      await expect(events.filter({ hasText: c.engagement.name })).toHaveCount(1);
    }

    // The wedding's own address reads as its portal on its own row; on the
    // engagement's row only the booking's page does.
    const weddingBody = await openRow(weddingRow);
    await expect(weddingBody.getByRole("link", { name: LINK_WORDS.portal, exact: true })).toHaveAttribute("href", weddingPage);
    const engagementBody = await openRow(engagementRow);
    await expect(engagementBody.getByRole("link", { name: LINK_WORDS.portal, exact: true })).toHaveAttribute(
      "href",
      bookingPage,
    );
    const otherSession = engagementBody.locator(`a[href="${weddingPage}"]`);
    await expect(otherSession).toHaveCount(1);
    await expect(otherSession).not.toHaveText(LINK_WORDS.portal);
    expect(keyWarnings).toEqual([]);
  });

  test("a booking of one session: one section, and its rows name no session", async ({ adminRequest, portalPage }) => {
    const p = await newProject(adminRequest, "one session", { eventDate: inMonths(7) });
    const id = await newBooking(adminRequest, [p], "Our wedding");
    await addMessage(p.id, { direction: "in", body: "ONE-SESSION are we all set?" });
    const page = await portalPage(p.email);
    await page.goto(`/portal/bookings/${id}`);
    expect(await sectionOrder(page)).toEqual([p.id]);
    const row = rowOn(page, "ONE-SESSION are we all set?");
    await expect(row).toBeVisible();
    await expect(row).not.toContainText(sessionName({ serviceType: "weddings", eventDate: p.eventDate }));
  });

  test("a session the booking's package includes reads Included in Silver, on its section and at a glance", async ({
    adminRequest,
    portalPage,
  }) => {
    const wedding = await newProject(adminRequest, "included wedding", { eventDate: inMonths(7) });
    await patchProject(wedding.id, { package: "Silver" });
    const engagement = await addSession(adminRequest, wedding, {
      serviceType: "engagements-couples",
      status: "in-conversation",
      pkg: { kind: "included", name: "Silver" },
      label: LABEL,
    });
    expect(await readProject(engagement.id, "package, included_in")).toEqual({ package: null, included_in: "Silver" });
    const id = String((await readProject(wedding.id, "bundle_id")).bundle_id);

    const page = await portalPage(wedding.email);
    await page.goto(`/portal/bookings/${id}`);
    await expect(sectionOf(page, engagement.id).getByText("Included in Silver", { exact: true }).first()).toBeVisible();
    await expect(region(page, `Your day for ${engagement.name}`)).toContainText("Included in Silver");
    // The wedding holds Silver as its own package.
    const weddingName = sessionName({ serviceType: "weddings", eventDate: wedding.eventDate });
    await expect(region(page, `Your day for ${weddingName}`)).toContainText("Silver");
    await expect(region(page, `Your day for ${weddingName}`)).not.toContainText("Included in");
  });

  test("each section's file links, questionnaire, details and upload act on its own session", async ({
    adminRequest,
    portalPage,
  }) => {
    test.slow();
    const c = await couple(adminRequest, "own session");
    const files = { wedding: uniqueFile("portal/", "wedding-timeline.pdf"), engagement: uniqueFile("portal/", "engagement-timeline.pdf") };
    for (const [s, url, label] of [
      [c.wedding, files.wedding, "Wedding timeline"],
      [c.engagement, files.engagement, "Engagement timeline"],
    ] as const) {
      await patchProject(s.id, { documents: [{ id: "t", type: "timeline", label, url, uploadedBy: "julian" }] });
    }
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    const page = await portalPage(c.email);
    await page.goto(`/portal/bookings/${id}`);

    // Its files open through the file route under its own id, and its
    // questionnaire answers it.
    await expect(
      region(page, `Files for ${c.wedding.name}`).getByRole("link", { name: "Wedding timeline" }),
    ).toHaveAttribute("href", fileHref(c.wedding.id, files.wedding));
    await expect(
      region(page, `Files for ${c.engagement.name}`).getByRole("link", { name: "Engagement timeline" }),
    ).toHaveAttribute("href", fileHref(c.engagement.id, files.engagement));
    for (const [s, service] of [
      [c.wedding, "weddings"],
      [c.engagement, "engagements-couples"],
    ] as const) {
      await expect(sectionOf(page, s.id).getByRole("link", { name: /^Open your .+ questionnaire/ })).toHaveAttribute(
        "href",
        new RegExp(`^/questionnaire/${service}\\?project=${s.id}&`),
      );
    }

    // Its details save on it alone.
    const details = await openPart(page, YOUR_DETAILS, c.engagement.name);
    await details.getByLabel("Guest count").fill("40");
    await details.getByRole("button", { name: "Save changes" }).click();
    await expect(details.getByText("Saved. Thank you!")).toBeVisible();
    expect((await readProject(c.engagement.id, "guest_count")).guest_count).toBe(40);
    expect((await readProject(c.wedding.id, "guest_count")).guest_count).toBeNull();

    // A file uploaded in a session's section goes to that session's folder,
    // and is linked to it alone.
    await answerUploads(page);
    for (const [s, other, name] of [
      [c.wedding, c.engagement, "venue floor plan.pdf"],
      [c.engagement, c.wedding, "trail map.pdf"],
    ] as const) {
      const attached = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/portal/attach-document");
      const upload = shareRow(page, s.name);
      await upload
        .locator('input[type="file"]')
        .setInputFiles({ name, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 e2e plan") });
      const sent = (await attached).postDataJSON() as { projectId: string; url: string };
      expect(sent.projectId).toBe(s.id);
      expect(new URL(sent.url).pathname.startsWith(`/${projectUploadFolder(s.id)}`), sent.url).toBe(true);
      await expect(upload.getByText("Uploaded!")).toBeVisible();
      expect(await documentLabels(s.id)).toContain(name);
      expect(await documentLabels(other.id)).not.toContain(name);
    }
  });

  test("the review is asked only in the review session's section; a session done before the others looks forward to the current one", async ({
    adminRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "review");
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    const next = (page: Page, name: string) => region(page, `Next step for ${name}`);
    const reviewAsks = (page: Page) => page.getByRole("heading", { name: "Leave a review", exact: true });

    // The engagement is done while the wedding is still ahead: no review yet.
    await patchProject(c.engagement.id, { status: "complete" });
    await patchProject(c.wedding.id, { status: "planning" });
    const page = await portalPage(c.email);
    await page.goto(`/portal/bookings/${id}`);
    await expect(next(page, c.engagement.name).getByRole("heading", { name: "Thank you", exact: true })).toBeVisible();
    await expect(next(page, c.engagement.name)).toContainText(`I'm looking forward to ${c.wedding.name}.`);
    await expect(reviewAsks(page)).toHaveCount(0);

    // Both done: the last session asks for the review, the other thanks them.
    await patchProject(c.wedding.id, { status: "complete" });
    await page.reload();
    await expect(next(page, c.wedding.name).getByRole("heading", { name: "Leave a review", exact: true })).toBeVisible();
    await expect(reviewAsks(page)).toHaveCount(1);
    await expect(next(page, c.engagement.name).getByRole("heading", { name: "Thank you", exact: true })).toBeVisible();
    await expect(next(page, c.engagement.name)).toContainText("It was a joy working with you.");

    // The review went out on the wedding; a session added since, in planning,
    // doesn't take the ask from it.
    const asked = await addMessage(c.wedding.id, {
      direction: "out",
      kind: "compose",
      subject: "Would you leave a review?",
      toAddr: c.email,
    });
    await patchMessage(asked, { template: "review-request" });
    const family = await addSession(adminRequest, c.wedding, { serviceType: "family-portraits", status: "planning" });
    await page.reload();
    await expect(next(page, c.wedding.name).getByRole("heading", { name: "Leave a review", exact: true })).toBeVisible();
    await expect(reviewAsks(page)).toHaveCount(1);
    await expect(next(page, c.engagement.name)).toContainText(`I'm looking forward to ${family.name}.`);
  });

  test("a review request noted as sent by hand pins the review session here too, as on the owner's page", async ({
    adminRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "noted-review");
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    const next = (page: Page, name: string) => region(page, `Next step for ${name}`);

    // The engagement is delivered while the wedding is still ahead, so only
    // the ask can make it the review session.
    await patchProject(c.engagement.id, { status: "delivered" });
    await patchProject(c.wedding.id, { status: "planning" });
    const noted = await adminRequest.post("/api/admin/update", { data: { id: c.engagement.id, sent: "review-request" } });
    expect(noted.ok()).toBe(true);

    const page = await portalPage(c.email);
    await page.goto(`/portal/bookings/${id}`);
    await expect(next(page, c.engagement.name).getByRole("heading", { name: "Leave a review", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Leave a review", exact: true })).toHaveCount(1);
  });
});

test.describe("the booking's message box", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  // The engagement is delivered and the wedding in planning, so the wedding,
  // second in order, is the current session.
  async function deliveredEngagement(adminRequest: APIRequestContext, tag: string) {
    const c = await couple(adminRequest, tag, { engagementDate: daysFromNow(-30) });
    await patchProject(c.engagement.id, { status: "delivered" });
    await patchProject(c.wedding.id, { status: "planning" });
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    return { ...c, id };
  }

  test("a message written in the box is filed on the current session, its alert comes from it, and it shows after the refresh", async ({
    adminRequest,
    portalPage,
    fakes,
  }) => {
    const c = await deliveredEngagement(adminRequest, "box");
    const page = await portalPage(c.email);
    await page.goto(`/portal/bookings/${c.id}`);
    expect(await sectionOrder(page)).toEqual([c.engagement.id, c.wedding.id]);
    const box = await editor(region(page, "Messages"), "Write to Julian");
    await writeRich(box, "BOX-POST can we add a sunset walk?");
    const posted = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/portal/messages");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    // The box posts the booking beside the session it was drawn for.
    expect((await posted).postDataJSON()).toMatchObject({ projectId: c.wedding.id, bookingId: c.id });
    await expect(page.getByRole("status").filter({ hasText: "Sent. I'll see it in my email too." })).toBeVisible();
    await expect(rowOn(page, "BOX-POST can we add a sunset walk?")).toContainText(c.wedding.name);

    expect(await portalPosts(c.wedding.id)).toEqual(["BOX-POST can we add a sunset walk?"]);
    expect(await portalPosts(c.engagement.id)).toEqual([]);
    const alert = sentTo(await fakes.calls("resend"), OWNER).at(-1);
    expect(textOf(alert)).toContain(`/admin/projects/${c.wedding.id}?tab=messages`);
    expect(textOf(alert)).not.toContain(c.engagement.id);
  });

  test("a post after the current session closed is filed on the session current now", async ({
    adminRequest,
    portalRequest,
  }) => {
    const c = await deliveredEngagement(adminRequest, "box closed");
    const client = await portalRequest(c.email);
    // The page drew the box on the wedding; the wedding has closed since.
    await patchProject(c.wedding.id, { status: "complete" });
    const res = await postInBox(client, c.wedding.id, c.id, "CLOSED-SINCE");
    expect(res.status(), await res.text()).toBe(200);
    expect(await portalPosts(c.engagement.id)).toEqual(["CLOSED-SINCE"]);
    expect(await portalPosts(c.wedding.id)).toEqual([]);
  });

  test("a post after the box's session was taken out is filed on the booking's current session, never the one taken out", async ({
    adminRequest,
    portalRequest,
  }) => {
    const c = await couple(adminRequest, "box taken out");
    const family = await newProject(adminRequest, "box taken out family", {
      email: c.email,
      serviceType: "family-portraits",
      eventDate: inMonths(4),
      partner: { email: c.partner, name: "Sam Lane" },
    });
    const id = await newBooking(adminRequest, [c.engagement, family, c.wedding], "Our year");
    const client = await portalRequest(c.email);
    // The page drew the box on the engagement, the soonest; it was taken out since.
    const out = await adminRequest.post("/api/admin/booking", { data: { action: "unlink", projectId: c.engagement.id } });
    expect(out.status(), await out.text()).toBe(200);
    expect(await out.json()).toMatchObject({ dissolved: false });
    const res = await postInBox(client, c.engagement.id, id, "TAKEN-OUT-SINCE");
    expect(res.status(), await res.text()).toBe(200);
    expect(await portalPosts(family.id)).toEqual(["TAKEN-OUT-SINCE"]);
    expect(await portalPosts(c.engagement.id)).toEqual([]);
    expect(await portalPosts(c.wedding.id)).toEqual([]);
  });

  test("with every session closed, a post is filed on the last", async ({ adminRequest, portalRequest }) => {
    const c = await couple(adminRequest, "box all closed");
    await patchProject(c.engagement.id, { status: "complete" });
    await patchProject(c.wedding.id, { status: "archived" });
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    const client = await portalRequest(c.email);
    const res = await postInBox(client, c.engagement.id, id, "ALL-CLOSED");
    expect(res.status(), await res.text()).toBe(200);
    expect(await portalPosts(c.wedding.id)).toEqual(["ALL-CLOSED"]);
    expect(await portalPosts(c.engagement.id)).toEqual([]);
  });
});

// A payment on a booking, and its retainer, as the store holds them.
const payment = (id: string, label: string, over: Partial<BookingPayment> = {}): BookingPayment => ({
  id,
  kind: "payment",
  label,
  addedAt: hoursAgo(1),
  ...over,
});
const RETAINER_URL = "https://pay.example.com/booking-retainer";
const retainer = (over: Partial<BookingPayment> = {}): BookingPayment =>
  payment("retainer", "Retainer", { kind: "retainer", amountCents: 84_000, url: RETAINER_URL, ...over });
const CONTRACT_URL = "https://sign.example.com/booking-contract";

// The booking's own contract and payments at the top of its page, the one
// thing they ask for next, and the step of a session.
const PAPERWORK = "Contract and payments";
const paperwork = (page: Page) => region(page, PAPERWORK);
const paperworkStep = (page: Page) => region(page, "Next step for contract and payments");
const stepOf = (page: Page, session: { name: string }) => region(page, `Next step for ${session.name}`);

test.describe("a booking's own contract and payments on its page", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("they come first, on the page and in the list to jump to, and ask once: a session's section points up to them", async ({
    adminRequest,
    adminPage,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "money page");
    for (const s of [c.wedding, c.engagement]) await patchProject(s.id, { status: "booked" });
    await patchProject(c.wedding.id, { payment_method: "zelle" });
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    const [due, paid] = [daysFromNow(5), daysFromNow(-2)];
    await bookingMoney(id, {
      contract_url: CONTRACT_URL,
      payments: [
        retainer({ dueAt: due }),
        payment("second", "Second payment", { amountCents: 98_000, paidAt: paid, url: "https://pay.example.com/second" }),
        payment("extra", "Extra hour"),
      ],
      plan: "per-session",
      package_name: "Silver",
      total_cents: 280_000,
      credit_cents: 30_000,
      credit_note: "SENTINEL-NOTE from an earlier album",
    });

    const page = await portalPage(c.email);
    await page.goto(`/portal/bookings/${id}`);
    const jump = page.getByRole("navigation", { name: "On this page" }).getByRole("link");
    await expect(jump).toHaveText([PAPERWORK, c.engagement.name, c.wedding.name, "Messages"]);
    await expect(jump.first()).toHaveAttribute("href", "#payments");
    expect(
      await page.locator("#payments").evaluate((panel) =>
        [...document.querySelectorAll('section[id^="session-"]')].every(
          (s) => !!(panel.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING),
        ),
      ),
    ).toBe(true);

    // Headed at a session's level, with its step a level below.
    const panel = paperwork(page);
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText(PAPERWORK);
    await expect(panel.getByRole("heading", { level: 3 })).toHaveText(["Sign your contract and pay the retainer"]);
    const step = paperworkStep(page);
    await expect(step).toContainText(`The retainer is due ${formatHumanDate(due)}.`);
    await expect(step).toContainText("Your dates are reserved once both are in.");
    await expect(step.getByRole("link", { name: "Sign the contract" })).toHaveAttribute("href", CONTRACT_URL);
    await expect(step.getByRole("link", { name: "Pay the retainer" })).toHaveAttribute("href", RETAINER_URL);
    // One of the two leads: the contract, with the retainer in words beside it.
    expect(await looksIn(step)).toEqual([
      ["Sign the contract", "outlined"],
      ["Pay the retainer", "words"],
    ]);

    // What they booked, the contract, and each payment by its name.
    for (const words of ["Silver", "$2,800", "$300", paymentMethodLabel("zelle")]) {
      await expect(panel.getByText(words, { exact: true })).toBeVisible();
    }
    await expect(panel.getByRole("link", { name: "Your contract" })).toHaveAttribute("href", CONTRACT_URL);
    const rows = panel.getByRole("listitem");
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(1)).toContainText(`$840 · Due ${formatHumanDate(due)}`);
    await expect(rows.nth(2).getByRole("link", { name: /^Second payment/ })).toHaveAttribute(
      "href",
      "https://pay.example.com/second",
    );
    await expect(rows.nth(2)).toContainText(`$980 · Paid ${formatHumanDate(paid)}`);
    // With no invoice yet it's listed all the same, with nothing to open.
    await expect(rows.nth(3)).toContainText("Extra hour");
    await expect(rows.nth(3)).toContainText("Not paid yet");
    await expect(rows.nth(3).getByRole("link")).toHaveCount(0);
    await expect(panel.getByText("Each session is invoiced on its own, in its section below.", { exact: true })).toBeVisible();

    // The ask is on the page once; each section's step goes up to it.
    await expect(page.getByRole("link", { name: "Sign the contract" })).toHaveCount(1);
    await expect(page.getByRole("link", { name: "Pay the retainer" })).toHaveCount(1);
    for (const s of [c.engagement, c.wedding]) {
      const own = stepOf(page, s);
      await expect(own.getByRole("heading", { name: "Reserving your date" })).toBeVisible();
      await expect(own).toContainText("Your contract and retainer are at the top of this page.");
      await expect(own.getByRole("link")).toHaveText(["Go to contract and payments"]);
    }
    await stepOf(page, c.wedding).getByRole("link").click();
    await expect(page).toHaveURL(/#payments$/);
    await expectLandsUnderMenu(page, panel.getByRole("heading", { level: 2 }));
    await expect(panel.getByRole("heading", { level: 2 })).toBeInViewport();
    // Every link at the top lands with its heading clear of the menu too. In a
    // low window even the last part has page enough under it to come all the way
    // up.
    await page.setViewportSize({ width: 1280, height: 400 });
    for (const link of await jump.all()) {
      const name = await link.innerText();
      await link.click();
      await expectLandsUnderMenu(page, region(page, name).getByRole("heading", { level: 2, name, exact: true }), name);
    }
    const names = await regionNames(page);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);

    // The thread has the contract and the payment, on no session.
    const messages = region(page, "Messages");
    await expect(messages.getByText("I shared Contract", { exact: true })).toBeVisible();
    await expect(messages.getByText("Invoice paid: Second payment", { exact: true })).toBeVisible();

    // The credit's note is Julian's alone, and so are the plan's name and
    // what's left of the total ($2,800 less the $300 credit and the $980 paid).
    const html = await page.content();
    for (const kept of ["SENTINEL-NOTE", ...BOOKING_PLANS.map((p) => p.label), "$1,520"]) {
      expect(html, kept).not.toContain(kept);
    }

    // View as client draws the same, less the button that stays on the page.
    await adminPage.goto(`/admin/projects/${c.wedding.id}/client`);
    await expect(paperworkStep(adminPage).getByRole("link", { name: "Sign the contract" })).toHaveAttribute("href", CONTRACT_URL);
    await expect(paperwork(adminPage).getByRole("listitem")).toHaveCount(4);
    await expect(stepOf(adminPage, c.wedding).getByRole("heading", { name: "Reserving your date" })).toBeVisible();
    await expect(adminPage.getByRole("link", { name: "Go to contract and payments" })).toHaveCount(0);
    expect(await adminPage.content()).not.toContain("SENTINEL-NOTE");
  });

  test("a total alone, or payments and a credit, beside a wedding that holds its own contract and retainer: the facts, and the wedding does the asking", async ({
    adminRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "money facts");
    await patchProject(c.wedding.id, {
      status: "booked",
      documents: [
        { id: "c", type: "contract", label: "Contract", url: "https://sign.example.com/wedding", uploadedBy: "julian" },
        { id: "i", type: "invoice", label: "Retainer", url: "https://pay.example.com/wedding", uploadedBy: "julian" },
      ],
    });
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    await bookingMoney(id, { total_cents: 280_000 });
    const page = await portalPage(c.email);
    const wedding = stepOf(page, c.wedding);

    await page.goto(`/portal/bookings/${id}`);
    await expect(paperwork(page).getByText("$2,800", { exact: true })).toBeVisible();
    await expect(paperwork(page).getByRole("heading", { level: 3 })).toHaveCount(0);
    await expect(paperworkStep(page)).toHaveCount(0);
    await expect(wedding.getByRole("link", { name: "Sign the contract" })).toHaveAttribute(
      "href",
      "https://sign.example.com/wedding",
    );

    const due = daysFromNow(20);
    await bookingMoney(id, {
      total_cents: null,
      credit_cents: 30_000,
      payments: [payment("second", "Second payment", { amountCents: 98_000, dueAt: due, url: "https://pay.example.com/second" })],
    });
    await page.reload();
    await expect(paperwork(page).getByText("$300", { exact: true })).toBeVisible();
    await expect(paperworkStep(page).getByRole("heading", { name: "Your next payment" })).toBeVisible();
    await expect(paperworkStep(page)).toContainText(`Second payment, $980, is due ${formatHumanDate(due)}.`);
    // A payment on its own is filled.
    expect(await looksIn(paperworkStep(page))).toEqual([["Pay the invoice", "filled"]]);
    await expect(paperwork(page).getByText("Your contract")).toHaveCount(0);
    await expect(wedding.getByRole("link", { name: "Pay the retainer" })).toBeVisible();
  });

  test("with every session a lead, the contract is asked for at the top and no section promises one; taken off, the promise is back and nothing is asked", async ({
    adminRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "money leads");
    for (const s of [c.wedding, c.engagement]) await patchProject(s.id, { status: "in-conversation" });
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    await bookingMoney(id, { contract_url: CONTRACT_URL, package_name: "Silver" });
    const promise = "When you're ready to book, I'll send your contract and the invoice for the retainer.";
    const page = await portalPage(c.email);

    await page.goto(`/portal/bookings/${id}`);
    await expect(paperworkStep(page).getByRole("heading", { name: "Sign your contract", exact: true })).toBeVisible();
    for (const s of [c.engagement, c.wedding]) {
      await expect(stepOf(page, s).getByRole("heading", { name: "We're working out the details" })).toBeVisible();
    }
    await expect(page.getByText(promise)).toHaveCount(0);

    await bookingMoney(id, { contract_url: null, contract_added_at: null });
    await page.reload();
    await expect(paperwork(page).getByText("Silver", { exact: true })).toBeVisible();
    await expect(paperworkStep(page)).toHaveCount(0);
    await expect(page.getByText(promise)).toHaveCount(2);
  });

  test("a bundle just started, before its contract: each session, the total and every payment show, nothing is asked for, and it can't be regrouped", async ({
    adminRequest,
    portalPage,
    portalRequest,
  }) => {
    const day = inMonths(3);
    const p = await newProject(adminRequest, "bundle started", { serviceType: "maternity", eventDate: day });
    const loose = await newProject(adminRequest, "bundle loose", { email: p.email, serviceType: "family-portraits" });
    const started = await adminRequest.post("/api/admin/booking", {
      data: {
        action: "start-bundle",
        projectId: p.id,
        bundle: "maternity-newborn",
        label: "Maternity + Newborn",
        days: [day, null],
        totalCents: 120_000,
      },
    });
    expect(started.status(), await started.text()).toBe(200);
    const { bookingId } = (await started.json()) as { bookingId: string };

    const page = await portalPage(p.email);
    await page.goto(`/portal/bookings/${bookingId}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Maternity + Newborn");
    const order = await sectionOrder(page);
    expect(order).toHaveLength(2);
    expect(order[0]).toBe(p.id);
    await expect(sectionOf(page, order[1])).toContainText("Included in Maternity + Newborn");
    const panel = paperwork(page);
    await expect(panel.getByText("$1,200", { exact: true })).toBeVisible();
    const rows = panel.getByRole("listitem");
    await expect(rows).toHaveCount(3);
    for (const [i, words] of [["Retainer", "$240"], ["First payment", `$360 · Due ${formatHumanDate(day)}`], ["Second payment", "$600"]].entries()) {
      for (const part of words) await expect(rows.nth(i), part).toContainText(part);
    }
    await expect(rows.getByRole("link")).toHaveCount(0);
    await expect(paperworkStep(page)).toHaveCount(0);

    const client = await portalRequest(p.email);
    for (const data of [
      { action: "join", projectIds: [loose.id, p.id] },
      { action: "leave", projectId: order[1] },
    ]) {
      const res = await group(client, data);
      expect(res.status(), data.action).toBe(422);
      expect(await res.json()).toEqual({ error: NOT_GROUPABLE });
    }
    expect((await groupOf(loose.id)).bundle_id).toBeNull();
    for (const id of order) expect((await groupOf(id)).bundle_id).toBe(bookingId);
  });

  test("a retainer alone while every session is a lead, and a payment left open once every session closed: listed, never asked for", async ({
    adminRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "money unasked");
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    await bookingMoney(id, { payments: [retainer({ dueAt: daysFromNow(5) })] });
    const page = await portalPage(c.email);
    await page.goto(`/portal/bookings/${id}`);
    await expect(paperwork(page).getByRole("link", { name: /^Retainer/ })).toHaveAttribute("href", RETAINER_URL);
    await expect(paperworkStep(page)).toHaveCount(0);

    await patchProject(c.wedding.id, { status: "archived" });
    await patchProject(c.engagement.id, { status: "lost" });
    await bookingMoney(id, {
      contract_url: CONTRACT_URL,
      payments: [payment("late", "Balance", { dueAt: daysFromNow(-9), url: "https://pay.example.com/balance" })],
    });
    await page.reload();
    await expect(paperwork(page).getByRole("link", { name: /^Balance/ })).toBeVisible();
    await expect(paperwork(page).getByRole("link", { name: "Your contract" })).toHaveAttribute("href", CONTRACT_URL);
    await expect(paperworkStep(page)).toHaveCount(0);
  });

  test("the payment asked for is the first that can be paid now: never one with no link, an undated one before a far-off one, an overdue one as overdue", async ({
    adminRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "money next");
    for (const s of [c.wedding, c.engagement]) await patchProject(s.id, { status: "contract-signed" });
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    const late = daysFromNow(-3);
    const second = (over: Partial<BookingPayment>) => payment("second", "Second payment", { amountCents: 98_000, ...over });
    await bookingMoney(id, { payments: [second({ dueAt: late })] });
    const page = await portalPage(c.email);
    await page.goto(`/portal/bookings/${id}`);
    await expect(paperwork(page).getByRole("listitem")).toContainText(`$980 · Due ${formatHumanDate(late)}`);
    await expect(paperworkStep(page)).toHaveCount(0);

    await bookingMoney(id, {
      payments: [
        second({ dueAt: daysFromNow(120), url: "https://pay.example.com/second" }),
        payment("extra", "Extra hour", { amountCents: 40_000, url: "https://pay.example.com/extra" }),
      ],
    });
    await page.reload();
    await expect(paperworkStep(page).getByRole("heading", { name: "Your next payment" })).toBeVisible();
    await expect(paperworkStep(page)).toContainText("Extra hour, $400, is ready to pay.");
    await expect(paperworkStep(page).getByRole("link", { name: "Pay the invoice" })).toHaveAttribute(
      "href",
      "https://pay.example.com/extra",
    );

    await bookingMoney(id, { payments: [second({ dueAt: late, url: "https://pay.example.com/second" })] });
    await page.reload();
    await expect(paperworkStep(page).getByRole("heading", { name: "A payment is overdue" })).toBeVisible();
    await expect(paperworkStep(page)).toContainText(`Second payment, $980, was due ${formatHumanDate(late)}.`);
  });

  test("how it's paid, alone, draws nothing: the page reads as it does with no money", async ({
    adminRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "money plan alone");
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    await bookingMoney(id, { plan: "total" });
    const page = await portalPage(c.email);
    await page.goto(`/portal/bookings/${id}`);
    await expect(page.getByRole("navigation", { name: "On this page" }).getByRole("link")).toHaveText([
      c.engagement.name,
      c.wedding.name,
      "Messages",
    ]);
    await expect(page.locator("#payments")).toHaveCount(0);
  });

  test("the couple's one way to pay is said at the top for every session; two ways stay with their sessions", async ({
    adminRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "money method");
    await patchProject(c.wedding.id, { payment_method: "zelle" });
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    await bookingMoney(id, { total_cents: 280_000 });
    const page = await portalPage(c.email);
    const glance = (s: { name: string }) => region(page, `Your day for ${s.name}`);

    // The engagement has none, so Zelle is the only one.
    await page.goto(`/portal/bookings/${id}`);
    await expect(paperwork(page).getByText("Paying by", { exact: true })).toBeVisible();
    await expect(paperwork(page).getByText(paymentMethodLabel("zelle"), { exact: true })).toBeVisible();
    await expect(page.getByText("Paying by", { exact: true })).toHaveCount(1);

    await patchProject(c.engagement.id, { payment_method: "cash" });
    await page.reload();
    await expect(paperwork(page).getByText("$2,800", { exact: true })).toBeVisible();
    await expect(paperwork(page).getByText("Paying by", { exact: true })).toHaveCount(0);
    await expect(glance(c.wedding).getByText(paymentMethodLabel("zelle"), { exact: true })).toBeVisible();
    await expect(glance(c.engagement).getByText(paymentMethodLabel("cash"), { exact: true })).toBeVisible();
  });

  test("a contract that's a PDF on one session opens from the top through that session, and once the retainer is in no section asks for anything", async ({
    adminRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "money pdf");
    for (const s of [c.wedding, c.engagement]) await patchProject(s.id, { status: "booked" });
    const file = uniqueFile("portal/", "contract.pdf");
    await patchProject(c.wedding.id, {
      documents: [{ id: "c", type: "contract", label: "Contract", url: file, uploadedBy: "julian" }],
    });
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    await bookingMoney(id, { payments: [retainer()] });
    const page = await portalPage(c.email);

    await page.goto(`/portal/bookings/${id}`);
    const opens = fileHref(c.wedding.id, file);
    await expect(paperworkStep(page).getByRole("link", { name: "Sign the contract" })).toHaveAttribute("href", opens);
    await expect(paperwork(page).getByRole("link", { name: "Your contract" })).toHaveAttribute("href", opens);
    await expect(stepOf(page, c.engagement).getByRole("heading", { name: "Reserving your date" })).toBeVisible();

    await bookingMoney(id, { payments: [retainer({ paidAt: studioToday() })] });
    await page.reload();
    await expect(paperworkStep(page)).toContainText("Thank you. Your booking confirmation is on its way.");
    for (const s of [c.engagement, c.wedding]) {
      const own = stepOf(page, s);
      await expect(own.getByRole("heading", { name: "Your retainer is in" })).toBeVisible();
      await expect(own).toContainText("It covers this session too. I'll confirm it by email.");
      await expect(own.getByRole("link")).toHaveCount(0);
    }
  });

  test("a session set to Booked after the booking welcome went reads that the retainer covers it, and asks for nothing", async ({
    adminRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "money late booked");
    await patchProject(c.wedding.id, { status: "booked" });
    await patchProject(c.engagement.id, { status: "in-conversation" });
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    await bookingMoney(id, {
      contract_url: CONTRACT_URL,
      contract_added_at: hoursAgo(2),
      payments: [retainer({ paidAt: studioToday() })],
    });
    const noted = await adminRequest.post("/api/admin/update", { data: { id: c.wedding.id, sent: "booking-welcome" } });
    expect(noted.status()).toBe(200);
    await patchProject(c.engagement.id, { status: "booked" });

    const page = await portalPage(c.email);
    await page.goto(`/portal/bookings/${id}`);
    const own = stepOf(page, c.engagement);
    await expect(own.getByRole("heading", { name: "Your retainer is in" })).toBeVisible();
    await expect(own).toContainText("It covers this session too. I'll confirm it by email.");
    await expect(own.getByRole("link")).toHaveCount(0);
    await expect(paperworkStep(page)).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Sign the contract" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Pay the retainer" })).toHaveCount(0);
  });

  test("whoever owns only some of the sessions sees no contract, payment or amount, and the page and the list read each session by its own paperwork", async ({
    adminRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "money pair broken");
    // Planning, with the booking's contract and retainer still open.
    await patchProject(c.wedding.id, { status: "planning" });
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    await bookingMoney(id, {
      contract_url: CONTRACT_URL,
      payments: [
        retainer({ amountCents: 184_000, dueAt: daysFromNow(5) }),
        payment("second", "SENTINEL-PAYMENT", { amountCents: 198_700, paidAt: daysFromNow(-1), url: "https://pay.example.com/second" }),
      ],
      package_name: "SENTINEL-PACKAGE",
      total_cents: 281_300,
      credit_cents: 130_900,
    });
    await patchProject(c.engagement.id, { partner_email: stampedAddress("booking money pair other") });
    const line = (page: Page) => page.locator(`a[href="/portal/bookings/${id}#session-${c.wedding.id}"]`);

    let page = await portalPage(c.partner);
    for (const address of [`/portal/bookings/${id}`, "/portal/dashboard"]) {
      await page.goto(address);
      const html = await page.content();
      for (const kept of ["SENTINEL-", CONTRACT_URL, "pay.example.com", "$1,840", "$1,987", "$2,813", "$1,309"]) {
        expect(html, `${kept} on ${address}`).not.toContain(kept);
      }
    }
    await expect(line(page)).toContainText(CLIENT_STATUS_CLIENT_LABEL.planning);
    await page.goto(`/portal/bookings/${id}`);
    await expect(page.locator("#payments")).toHaveCount(0);
    await expect(sectionOf(page, c.wedding.id).getByText(/^Step \d+ of \d+: Planning$/)).toBeVisible();
    await expect(page.getByText("I shared Contract")).toHaveCount(0);

    // The client still owns both, so the booking's paperwork is theirs to
    // read, and the wedding is still being reserved in both places.
    page = await portalPage(c.email);
    await page.goto(`/portal/bookings/${id}`);
    await expect(paperworkStep(page).getByRole("link", { name: "Sign the contract" })).toBeVisible();
    await expect(sectionOf(page, c.wedding.id)).toContainText(CLIENT_STATUS_CLIENT_LABEL.booked);
    await page.goto("/portal/dashboard");
    await expect(line(page)).toContainText(CLIENT_STATUS_CLIENT_LABEL.booked);

    // With the contract on the wedding instead, the top of the page follows
    // the session that has it, though the engagement comes first.
    await bookingMoney(id, { contract_url: null });
    await patchProject(c.engagement.id, { status: "booked" });
    await patchProject(c.wedding.id, {
      status: "booked",
      documents: [{ id: "c1", type: "contract", label: "Contract", url: "https://sign.example.com/on-the-wedding", uploadedBy: "julian" }],
    });
    await page.goto(`/portal/bookings/${id}`);
    await expect(paperworkStep(page).getByRole("link", { name: "Sign the contract" })).toHaveAttribute(
      "href",
      "https://sign.example.com/on-the-wedding",
    );
  });

  test("a session put straight into Planning is asked for the overdue payment, and one that stood at Booked for what its reservation still needs", async ({
    adminRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "money straight to planning");
    await patchProject(c.wedding.id, { status: "planning" });
    const id = await newBooking(adminRequest, [c.wedding], LABEL);
    await bookingMoney(id, {
      contract_url: CONTRACT_URL,
      contract_added_at: hoursAgo(1),
      payments: [payment("second", "Second payment", { amountCents: 98_000, dueAt: daysFromNow(-2), url: "https://pay.example.com/second" })],
    });
    const page = await portalPage(c.email);
    await page.goto(`/portal/bookings/${id}`);
    await expect(paperworkStep(page)).toContainText("A payment is overdue");
    await expect(paperworkStep(page).getByRole("link", { name: "Pay the invoice" })).toHaveAttribute("href", "https://pay.example.com/second");

    await patchProject(c.wedding.id, { status_history: [{ status: "booked", changedAt: hoursAgo(3) }, { status: "planning", changedAt: hoursAgo(2) }] });
    await page.reload();
    await expect(paperworkStep(page)).toContainText("The invoice for the retainer is on its way");
    await expect(paperworkStep(page).getByRole("link", { name: "Sign the contract" })).toBeVisible();
  });

  test("a second photographer on a session gets no payment, amount or link of the booking's", async ({
    adminRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "money shooter");
    await patchProject(c.wedding.id, { status: "booked" });
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    await bookingMoney(id, {
      contract_url: CONTRACT_URL,
      payments: [retainer({ label: "SENTINEL-RETAINER", amountCents: 184_000 })],
      package_name: "SENTINEL-PACKAGE",
      total_cents: 281_300,
    });
    const second = stampedAddress("booking money shooter");
    const shared = await adminRequest.post("/api/admin/collaborators", {
      data: { action: "add", projectId: c.wedding.id, email: second, sendInvite: false },
    });
    expect(shared.status()).toBe(200);
    const page = await portalPage(second);
    for (const address of [`/portal/projects/${c.wedding.id}`, "/portal/dashboard"]) {
      await page.goto(address);
      const html = await page.content();
      for (const kept of ["SENTINEL-", CONTRACT_URL, RETAINER_URL, "$1,840", "$2,813"]) {
        expect(html, `${kept} on ${address}`).not.toContain(kept);
      }
    }
  });
});

test.describe("a session's project address, sign-in and the dashboard", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("an owner opening a session's project address lands on its section of the booking page, by a click and by the address", async ({
    adminRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "redirect");
    const page = await portalPage(c.email);
    // The list as it stood before the two became a booking.
    await page.goto("/portal/dashboard");
    const card = page.locator(`a[href="/portal/projects/${c.engagement.id}"]`);
    await expect(card).toBeVisible();
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    await card.click();
    await expect(page).toHaveURL(new RegExp(`/portal/bookings/${id}#session-${c.engagement.id}$`));
    await expect(sectionOf(page, c.engagement.id)).toBeVisible();

    await page.goto(`/portal/projects/${c.wedding.id}`);
    await expect(page).toHaveURL(new RegExp(`/portal/bookings/${id}#session-${c.wedding.id}$`));
    await expect(sectionOf(page, c.wedding.id)).toBeVisible();
  });

  test("an email's portal link on a session is the session's own address, which opens its section", async ({
    adminRequest,
    adminPage,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "portal link");
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    await adminPage.goto(`/admin/projects/${c.engagement.id}?compose=booking-welcome`);
    const body = await editor(adminPage.locator("#compose"), "Email body");
    const portal = (await richLinks(body)).find((l) => l.href.includes("/portal/"));
    expect(portal, "the email's portal link").toBeTruthy();
    expect(new URL(portal!.href).pathname).toBe(`/portal/projects/${c.engagement.id}`);

    const page = await portalPage(c.email);
    await page.goto(portal!.href);
    await expect(page).toHaveURL(new RegExp(`/portal/bookings/${id}#session-${c.engagement.id}$`));
  });

  test("a one-off whose old group no booking names keeps its own page, with no chip, and the list shows its group's projects loose", async ({
    adminRequest,
    portalPage,
  }) => {
    // Grouped by older code, with a partner on one only, so no backfill makes
    // a booking of it.
    const wedding = await newProject(adminRequest, "raw wedding", {
      eventDate: inMonths(7),
      partner: { email: stampedAddress("booking raw partner") },
    });
    const engagement = await newProject(adminRequest, "raw engagement", {
      email: wedding.email,
      serviceType: "engagements-couples",
    });
    const label = `Older group ${Date.now().toString(36)}`;
    await seedBundle([wedding, engagement], undefined, label);

    const page = await portalPage(wedding.email);
    await page.goto(`/portal/projects/${wedding.id}`);
    await expect(page).toHaveURL(new RegExp(`/portal/projects/${wedding.id}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(projectDisplayName({ clientName: wedding.name, serviceType: "weddings", eventDate: wedding.eventDate }));
    await expect(page.getByText("↔")).toHaveCount(0);
    await expect(page.getByText(label)).toHaveCount(0);

    await page.goto("/portal/dashboard");
    await expect(page.locator(`a[href="/portal/projects/${wedding.id}"]`)).toBeVisible();
    await expect(page.locator(`a[href="/portal/projects/${engagement.id}"]`)).toBeVisible();
    await expect(page.locator('a[href^="/portal/bookings/"]')).toHaveCount(0);
    await expect(page.getByText(label)).toHaveCount(0);
  });

  test("a second photographer on a session keeps the project's own page, and nothing of the booking reaches it", async ({
    adminRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "second shooter");
    const label = `Sentinel booking ${Date.now().toString(36)}`;
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], label);
    const second = stampedAddress("booking shooter");
    const shared = await adminRequest.post("/api/admin/collaborators", {
      data: { action: "add", projectId: c.wedding.id, email: second, sendInvite: false },
    });
    expect(shared.status()).toBe(200);
    const album = { id: "album", name: "Sentinel album", price: "$275 as agreed" };
    await patchProject(c.wedding.id, { add_ons: [album] });

    const page = await portalPage(second);
    await page.goto(`/portal/projects/${c.wedding.id}`);
    await expect(page).toHaveURL(new RegExp(`/portal/projects/${c.wedding.id}$`));
    await expect(region(page, "Call sheet")).toBeVisible();
    // Nowhere in the document, the page's inline payload included.
    const html = await page.content();
    expect(html).not.toContain(label);
    expect(html).not.toContain(id);
    expect(html).not.toContain(album.name);
    expect(html).not.toContain(album.price);

    // The client's booking page lists it with its price, on its session alone.
    const theirs = await portalPage(c.email);
    await theirs.goto(`/portal/bookings/${id}`);
    const listed = `${album.name}, ${album.price}`;
    await expect(sectionOf(theirs, c.wedding.id).getByText(listed, { exact: true })).toHaveCount(1);
    await expect(theirs.getByText(listed, { exact: true })).toHaveCount(1);
  });

  test("sign-in lands on the booking when everything the person owns is in it, else on the list, and a link's own page wins", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    test.slow();
    const one = await couple(adminRequest, "verify one");
    const oneId = await newBooking(adminRequest, [one.wedding, one.engagement], LABEL);
    // A booking and a one-off.
    const loose = await couple(adminRequest, "verify loose");
    const looseId = await newBooking(adminRequest, [loose.wedding, loose.engagement], LABEL);
    await newProject(adminRequest, "verify loose family", { email: loose.email, serviceType: "family-portraits" });
    // A booking, and a project shared with them as a second photographer.
    const shared = await couple(adminRequest, "verify shared");
    await newBooking(adminRequest, [shared.wedding, shared.engagement], LABEL);
    const elsewhere = await newProject(adminRequest, "verify elsewhere");
    const granted = await adminRequest.post("/api/admin/collaborators", {
      data: { action: "add", projectId: elsewhere.id, email: shared.email, sendInvite: false },
    });
    expect(granted.status()).toBe(200);
    // A booking of one session.
    const single = await newProject(adminRequest, "verify single", { eventDate: inMonths(7) });
    const singleId = await newBooking(adminRequest, [single], "Our wedding");

    expect(await landing(request, fakes, one.email)).toBe(`/portal/bookings/${oneId}`);
    expect(await landing(request, fakes, loose.email)).toBe("/portal/dashboard");
    expect(await landing(request, fakes, shared.email)).toBe("/portal/dashboard");
    expect(await landing(request, fakes, single.email)).toBe(`/portal/bookings/${singleId}`);
    expect(await landing(request, fakes, loose.email, `/portal/bookings/${looseId}`)).toBe(`/portal/bookings/${looseId}`);
    expect(await landing(request, fakes, one.email, "/portal/dashboard")).toBe("/portal/dashboard");
  });

  test("the list: a card per booking, in the place its first session comes, linking to each session's section; then loose and shared projects", async ({
    adminRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "dashboard");
    const pId = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    const maternity = await newProject(adminRequest, "dashboard maternity", { email: c.email, serviceType: "maternity" });
    const qLabel = "Maternity + Newborn";
    const qId = await newBooking(adminRequest, [maternity], qLabel);
    const portrait = await newProject(adminRequest, "dashboard portrait", { email: c.email, serviceType: "portraiture" });
    const elsewhere = await newProject(adminRequest, "dashboard elsewhere");
    const granted = await adminRequest.post("/api/admin/collaborators", {
      data: { action: "add", projectId: elsewhere.id, email: c.email, sendInvite: false },
    });
    expect(granted.status()).toBe(200);
    // Newest first: the maternity session, the loose portrait, the wedding,
    // then the engagement.
    await patchProject(maternity.id, { updated_at: hoursAgo(0) });
    await patchProject(portrait.id, { updated_at: hoursAgo(1) });
    await patchProject(c.wedding.id, { updated_at: hoursAgo(2) });
    await patchProject(c.engagement.id, { updated_at: hoursAgo(3) });

    const page = await portalPage(c.email);
    await page.goto("/portal/dashboard");
    const ours = [pId, qId, c.wedding.id, c.engagement.id, maternity.id, portrait.id, elsewhere.id];
    const links = await page
      .locator('a[href^="/portal/"]')
      .evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
    expect(links.filter((href) => ours.some((id) => href.includes(id)))).toEqual([
      `/portal/bookings/${qId}`,
      `/portal/bookings/${qId}#session-${maternity.id}`,
      `/portal/bookings/${pId}`,
      `/portal/bookings/${pId}#session-${c.engagement.id}`,
      `/portal/bookings/${pId}#session-${c.wedding.id}`,
      `/portal/projects/${portrait.id}`,
      `/portal/projects/${elsewhere.id}`,
    ]);

    const card = page.getByRole("article", { name: LABEL });
    await expect(card.getByRole("heading", { level: 2 })).toHaveText(LABEL);
    const weddingLine = card.locator(`a[href="/portal/bookings/${pId}#session-${c.wedding.id}"]`);
    await expect(weddingLine).toContainText(c.wedding.name);
    await expect(weddingLine).toContainText(formatEventDate(c.wedding.eventDate, { weekday: true }));
    await expect(weddingLine).toContainText(CLIENT_STATUS_CLIENT_LABEL["new-inquiry"]);
    const maternityLine = page
      .getByRole("article", { name: qLabel })
      .locator(`a[href="/portal/bookings/${qId}#session-${maternity.id}"]`);
    await expect(maternityLine).toContainText(sessionName({ serviceType: "maternity" }));
    await expect(maternityLine).toContainText("Date to be set");
    await expect(page.getByRole("heading", { name: "Shared with you" })).toBeVisible();
  });

  test("View as client on a session shows the booking page read-only, at that session's section, and signed out the owner signs in first", async ({
    adminRequest,
    adminPage,
  }) => {
    const c = await couple(adminRequest, "view as client");
    await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    await adminPage.goto(`/admin/projects/${c.wedding.id}`);
    await adminPage.getByRole("link", { name: "View as client" }).click();
    await expect(adminPage).toHaveURL(new RegExp(`/admin/projects/${c.wedding.id}/client#session-${c.wedding.id}$`));
    await expect(adminPage.getByText("Viewing as the client")).toBeVisible();
    await expect(adminPage.getByRole("heading", { level: 1, name: LABEL, exact: true })).toBeVisible();
    expect(await sectionOrder(adminPage)).toEqual([c.engagement.id, c.wedding.id]);
    await expect(sectionOf(adminPage, c.wedding.id)).toBeInViewport();
    // Nothing to send, save or upload from here.
    await noRichBox(adminPage);
    await expect(adminPage.getByRole("button", { name: "Send", exact: true })).toHaveCount(0);
    await expect(adminPage.getByRole("button", { name: "Save changes" })).toHaveCount(0);
    await expect(adminPage.getByRole("button", { name: /^Update / })).toHaveCount(0);
    await expect(adminPage.getByText("Share a file with me")).toHaveCount(0);
    await expect(adminPage.locator('input[type="file"]')).toHaveCount(0);

    await adminPage.context().clearCookies();
    await adminPage.goto(`/admin/projects/${c.wedding.id}/client`);
    await expect(adminPage).toHaveURL(`/admin?from=${encodeURIComponent(`/admin/projects/${c.wedding.id}/client`)}`);
  });
});

test.describe("grouping in the portal", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("the client groups two of their open leads into a new booking: each is noted, and Julian is emailed", async ({
    adminRequest,
    portalRequest,
    fakes,
  }) => {
    const wedding = await newProject(adminRequest, "group wedding", { eventDate: inMonths(7) });
    const engagement = await newProject(adminRequest, "group engagement", {
      email: wedding.email,
      serviceType: "engagements-couples",
    });
    const client = await portalRequest(wedding.email);
    const res = await group(client, { action: "join", projectIds: [wedding.id, engagement.id], label: LABEL });
    expect(res.status(), await res.text()).toBe(200);
    const { bookingId } = (await res.json()) as { bookingId: string };
    expect(await readBooking(bookingId)).toMatchObject({ label: LABEL, notes: "" });
    for (const p of [wedding, engagement]) {
      expect(await groupOf(p.id)).toEqual({ bundle_id: bookingId, bundle_label: LABEL });
      expect(await notesOn(p.id)).toContain(`E2E grouped this into ${LABEL} in the portal.`);
    }
    const told = sentTo(await fakes.calls("resend"), OWNER).at(-1);
    expect(told?.body?.subject).toBe("E2E grouped projects in the portal");
    expect(textOf(told)).toContain(`E2E grouped 2 projects into ${LABEL}`);
    expect(textOf(told)).toContain(sessionName({ serviceType: "weddings", eventDate: wedding.eventDate }));
    expect(textOf(told)).toContain(`/admin/projects/${wedding.id}`);
  });

  test("an open lead joins a booking of open leads, which keeps its name", async ({ adminRequest, portalRequest }) => {
    const wedding = await newProject(adminRequest, "join wedding", { eventDate: inMonths(7) });
    const email = wedding.email;
    const engagement = await newProject(adminRequest, "join engagement", { email, serviceType: "engagements-couples" });
    const family = await newProject(adminRequest, "join family", { email, serviceType: "family-portraits" });
    const client = await portalRequest(email);
    const made = await group(client, { action: "join", projectIds: [wedding.id, engagement.id], label: LABEL });
    expect(made.status(), await made.text()).toBe(200);
    const { bookingId } = (await made.json()) as { bookingId: string };

    const res = await group(client, { action: "join", projectIds: [family.id, wedding.id], label: "Something else" });
    expect(res.status(), await res.text()).toBe(200);
    expect(await res.json()).toEqual({ ok: true, bookingId });
    expect(await groupOf(family.id)).toEqual({ bundle_id: bookingId, bundle_label: LABEL });
    expect(await readBooking(bookingId)).toMatchObject({ label: LABEL });
    expect(await notesOn(family.id)).toContain(`E2E grouped this into ${LABEL} in the portal.`);
  });

  test("a booked project, one with Julian's contract or invoice, or a booking with a session at Booked can't be grouped: 422, and nothing is written", async ({
    adminRequest,
    portalRequest,
  }) => {
    const lead = await newProject(adminRequest, "refused lead", { eventDate: inMonths(7) });
    const email = lead.email;
    const booked = await newProject(adminRequest, "refused booked", { email, serviceType: "engagements-couples" });
    await patchProject(booked.id, { status: "booked" });
    const paper = (type: string) => [
      { id: type, type, label: type, url: `https://links.example.com/${type}`, uploadedBy: "julian" },
    ];
    const contract = await newProject(adminRequest, "refused contract", { email, serviceType: "family-portraits" });
    await patchProject(contract.id, { documents: paper("contract") });
    const invoice = await newProject(adminRequest, "refused invoice", { email, serviceType: "maternity" });
    await patchProject(invoice.id, { documents: paper("invoice") });
    // Julian's booking of a booked session and an open lead.
    const inBooked = await newProject(adminRequest, "refused booked session", { email, serviceType: "newborn" });
    await patchProject(inBooked.id, { status: "booked" });
    const beside = await newProject(adminRequest, "refused beside", { email, serviceType: "portraiture" });
    const theirs = await newBooking(adminRequest, [inBooked, beside], "Newborn + Portraits");

    const client = await portalRequest(email);
    for (const other of [booked, contract, invoice]) {
      const res = await group(client, { action: "join", projectIds: [lead.id, other.id], label: "Grouped" });
      expect(res.status(), other.name).toBe(422);
      expect(await res.json()).toEqual({ error: NOT_GROUPABLE });
    }
    const intoBooked = await group(client, { action: "join", projectIds: [lead.id, beside.id] });
    expect(intoBooked.status()).toBe(422);
    expect(await intoBooked.json()).toEqual({ error: NOT_GROUPABLE });

    for (const p of [lead, booked, contract, invoice]) {
      expect(await groupOf(p.id), p.name).toEqual({ bundle_id: null, bundle_label: null });
    }
    for (const p of [inBooked, beside]) expect((await groupOf(p.id)).bundle_id).toBe(theirs);
  });

  test("a booking of leads with only a plan on it can't be grouped from here: 422, it isn't offered, and the write refuses it under its own lock", async ({
    adminRequest,
    portalRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "group money");
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    const loose = await newProject(adminRequest, "group money family", {
      email: c.email,
      serviceType: "family-portraits",
      partner: { email: c.partner, name: "Sam Lane" },
    });
    await bookingMoney(id, { plan: "total" });
    const client = await portalRequest(c.email);
    for (const data of [
      { action: "join", projectIds: [loose.id, c.wedding.id] },
      { action: "leave", projectId: c.engagement.id },
    ]) {
      const res = await group(client, data);
      expect(res.status(), data.action).toBe(422);
      expect(await res.json()).toEqual({ error: NOT_GROUPABLE });
    }
    // Money added between the route's read and its write.
    expect(await callBookingFunction("join_booking_as_client", { p_booking: id, p_ids: [loose.id] })).toEqual([
      { outcome: "money", booking_id: id },
    ]);
    expect(await groupOf(loose.id)).toEqual({ bundle_id: null, bundle_label: null });
    for (const s of [c.wedding, c.engagement]) expect((await groupOf(s.id)).bundle_id).toBe(id);

    const page = await portalPage(c.email);
    await page.goto("/portal/dashboard");
    await expect(page.getByRole("article", { name: LABEL })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Take out / })).toHaveCount(0);
    await expect(page.getByRole("button", { name: GROUPING })).toHaveCount(0);
  });

  test("projects in two bookings can't be grouped: 422, and each stays in its own", async ({
    adminRequest,
    portalRequest,
  }) => {
    const wedding = await newProject(adminRequest, "two bookings wedding", { eventDate: inMonths(7) });
    const engagement = await newProject(adminRequest, "two bookings engagement", {
      email: wedding.email,
      serviceType: "engagements-couples",
    });
    const one = await newBooking(adminRequest, [wedding], "Our wedding");
    const two = await newBooking(adminRequest, [engagement], "Our engagement");
    const client = await portalRequest(wedding.email);
    const res = await group(client, { action: "join", projectIds: [wedding.id, engagement.id] });
    expect(res.status()).toBe(422);
    expect(await res.json()).toEqual({ error: TWO_BOOKINGS });
    expect((await groupOf(wedding.id)).bundle_id).toBe(one);
    expect((await groupOf(engagement.id)).bundle_id).toBe(two);
  });

  test("the partner's own project and the couple's can't be grouped: 422, and nothing is written", async ({
    adminRequest,
    portalRequest,
  }) => {
    const c = await couple(adminRequest, "two clients");
    const own = await newProject(adminRequest, "two clients own", { email: c.partner, serviceType: "family-portraits" });
    const client = await portalRequest(c.partner);
    const res = await group(client, { action: "join", projectIds: [own.id, c.wedding.id], label: "Everything" });
    expect(res.status()).toBe(422);
    expect(await res.json()).toEqual({ error: MIXED });
    for (const p of [own, c.wedding]) expect(await groupOf(p.id)).toEqual({ bundle_id: null, bundle_label: null });
  });

  test("a project that isn't the partner's any more answers 404 to grouping and taking out, and the booking stands", async ({
    adminRequest,
    portalRequest,
  }) => {
    const c = await couple(adminRequest, "taken off");
    let client = await portalRequest(c.email);
    const made = await group(client, { action: "join", projectIds: [c.wedding.id, c.engagement.id], label: LABEL });
    expect(made.status(), await made.text()).toBe(200);
    const { bookingId } = (await made.json()) as { bookingId: string };
    // Signed in while on both, then taken off the wedding.
    client = await portalRequest(c.partner);
    await patchProject(c.wedding.id, { partner_email: null });

    const out = await group(client, { action: "leave", projectId: c.wedding.id });
    expect(out.status()).toBe(404);
    expect(await out.json()).toEqual({ error: NOT_THEIRS });
    const again = await group(client, { action: "join", projectIds: [c.wedding.id, c.engagement.id], label: "Something else" });
    expect(again.status()).toBe(404);
    expect(await again.json()).toEqual({ error: NOT_THEIRS });
    for (const p of [c.wedding, c.engagement]) expect(await groupOf(p.id)).toEqual({ bundle_id: bookingId, bundle_label: LABEL });
  });

  test("the partner takes one of two out: the booking ends, the session is noted, and Julian is emailed", async ({
    adminRequest,
    portalRequest,
    fakes,
  }) => {
    const c = await couple(adminRequest, "take out");
    let client = await portalRequest(c.email);
    const made = await group(client, { action: "join", projectIds: [c.wedding.id, c.engagement.id], label: LABEL });
    expect(made.status(), await made.text()).toBe(200);
    const { bookingId } = (await made.json()) as { bookingId: string };

    client = await portalRequest(c.partner);
    const res = await group(client, { action: "leave", projectId: c.engagement.id });
    expect(res.status(), await res.text()).toBe(200);
    expect(await res.json()).toEqual({ ok: true, dissolved: true });
    expect(await readBooking(bookingId)).toBeNull();
    for (const p of [c.wedding, c.engagement]) expect(await groupOf(p.id)).toEqual({ bundle_id: null, bundle_label: null });
    expect(await notesOn(c.engagement.id)).toContain(`Sam took this out of ${LABEL} in the portal.`);
    const told = sentTo(await fakes.calls("resend"), OWNER).at(-1);
    expect(told?.body?.subject).toBe(`Sam took ${c.engagement.name} out of ${LABEL}`);
    expect(textOf(told)).toContain(`${LABEL} ended, since one session was left.`);
    expect(textOf(told)).toContain(`/admin/projects/${c.engagement.id}`);

    // Pressed again after a lost answer: done, with nothing noted or sent twice.
    const mail = sentTo(await fakes.calls("resend"), OWNER).length;
    const twice = await group(client, { action: "leave", projectId: c.engagement.id });
    expect(twice.status(), await twice.text()).toBe(200);
    expect(await twice.json()).toEqual({ ok: true, dissolved: false });
    expect(sentTo(await fakes.calls("resend"), OWNER)).toHaveLength(mail);
    expect((await notesOn(c.engagement.id)).filter((n) => n.startsWith("Sam took this out"))).toHaveLength(1);

    // Nothing else reads as done: a project that isn't theirs any more, and one
    // whose booking id names no booking.
    await patchProject(c.engagement.id, { bundle_id: randomUUID(), bundle_label: LABEL });
    const orphan = await group(client, { action: "leave", projectId: c.engagement.id });
    expect(orphan.status()).toBe(404);
    await patchProject(c.engagement.id, { bundle_id: null, bundle_label: null, partner_email: null });
    const off = await group(client, { action: "leave", projectId: c.engagement.id });
    expect(off.status()).toBe(404);
    expect(await off.json()).toEqual({ error: NOT_THEIRS });
  });

  test("a booking's only session can't be taken out, nor a booked one: 422, and nothing is written, Julian's notes kept", async ({
    adminRequest,
    portalRequest,
  }) => {
    const only = await newProject(adminRequest, "only session", { eventDate: inMonths(7) });
    const onlyId = await newBooking(adminRequest, [only], "Our wedding");
    const noted = await adminRequest.post("/api/admin/booking", {
      data: { action: "notes", bookingId: onlyId, notes: "The deposit covers the engagement too." },
    });
    expect(noted.status(), await noted.text()).toBe(200);
    let client = await portalRequest(only.email);
    const last = await group(client, { action: "leave", projectId: only.id });
    expect(last.status()).toBe(422);
    expect(await last.json()).toEqual({ error: ONLY_SESSION });
    expect(await readBooking(onlyId)).toMatchObject({ notes: "The deposit covers the engagement too." });
    expect((await groupOf(only.id)).bundle_id).toBe(onlyId);

    // Julian's booking with the wedding at Booked: neither session comes out here.
    const c = await couple(adminRequest, "booked out");
    await patchProject(c.wedding.id, { status: "booked" });
    const id = await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    client = await portalRequest(c.email);
    for (const p of [c.wedding, c.engagement]) {
      const res = await group(client, { action: "leave", projectId: p.id });
      expect(res.status(), p.name).toBe(422);
      expect(await res.json()).toEqual({ error: NOT_GROUPABLE });
      expect((await groupOf(p.id)).bundle_id).toBe(id);
    }
  });

  test("the panel lists only what can be grouped, with Take out only on a booking of two or more, and adds to and takes out of a booking", async ({
    adminRequest,
    portalPage,
  }) => {
    const wedding = await newProject(adminRequest, "panel wedding", { eventDate: inMonths(7) });
    const email = wedding.email;
    const engagement = await newProject(adminRequest, "panel engagement", {
      email,
      serviceType: "engagements-couples",
      eventDate: inMonths(2),
    });
    const maternity = await newProject(adminRequest, "panel maternity", { email, serviceType: "maternity" });
    const family = await newProject(adminRequest, "panel family", { email, serviceType: "family-portraits" });
    const booked = await newProject(adminRequest, "panel portrait", { email, serviceType: "portraiture" });
    await patchProject(booked.id, { status: "booked" });
    await newBooking(adminRequest, [wedding, engagement], LABEL);
    const oneLabel = "Maternity + Newborn";
    const one = await newBooking(adminRequest, [maternity], oneLabel);
    const weddingName = sessionName({ serviceType: "weddings", eventDate: wedding.eventDate });
    const engagementName = sessionName({ serviceType: "engagements-couples", eventDate: engagement.eventDate });

    const page = await portalPage(email);
    await page.goto("/portal/dashboard");
    await openPart(page, GROUPING);
    await expect(page.getByRole("heading", { level: 3, name: LABEL, exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { level: 3, name: oneLabel, exact: true })).toBeVisible();
    // Take out on the booking of two alone.
    await expect(page.getByRole("button", { name: /^Take out / })).toHaveCount(2);
    await expect(page.getByRole("button", { name: `Take out ${weddingName}`, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: `Take out ${engagementName}`, exact: true })).toBeVisible();
    // The loose open lead to tick; the booked project isn't offered.
    const boxes = page.getByRole("checkbox");
    await expect(boxes).toHaveCount(1);
    await expect(page.getByRole("checkbox", { name: projectDisplayName({ clientName: family.name, serviceType: "family-portraits" }) })).toBeVisible();

    const addTo = page.getByRole("button", { name: `Add to ${oneLabel}`, exact: true });
    await expect(async () => {
      await page.getByLabel("Booking", { exact: true }).selectOption({ label: oneLabel });
      await boxes.check();
      await expect(addTo).toBeEnabled({ timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
    await addTo.click();
    await expect(page.getByText(`Added to ${oneLabel}.`, { exact: true })).toBeVisible();
    expect((await groupOf(family.id)).bundle_id).toBe(one);

    await page.getByRole("button", { name: `Take out ${weddingName}`, exact: true }).click();
    await expect(page.getByText(`Taken out. ${LABEL} ended, since one session was left.`, { exact: true })).toBeVisible();
    for (const p of [wedding, engagement]) expect(await groupOf(p.id)).toEqual({ bundle_id: null, bundle_label: null });
  });

  test("the panel shows for a booking of two as the only thing to group, and not for fewer than two", async ({
    adminRequest,
    portalPage,
  }) => {
    const c = await couple(adminRequest, "panel only booking");
    await newBooking(adminRequest, [c.wedding, c.engagement], LABEL);
    let page = await portalPage(c.email);
    await page.goto("/portal/dashboard");
    await openPart(page, GROUPING);
    await expect(page.getByRole("button", { name: /^Take out / })).toHaveCount(2);
    await expect(page.getByRole("checkbox")).toHaveCount(0);

    // One open lead and one booked project: only one thing to group.
    const lead = await newProject(adminRequest, "panel lone lead");
    const booked = await newProject(adminRequest, "panel lone booked", { email: lead.email, serviceType: "portraiture" });
    await patchProject(booked.id, { status: "booked" });
    page = await portalPage(lead.email);
    await page.goto("/portal/dashboard");
    await expect(page.locator(`a[href="/portal/projects/${lead.id}"]`)).toBeVisible();
    await expect(page.getByRole("button", { name: GROUPING })).toHaveCount(0);
  });

  test("signed out answers 401; a malformed request, a new booking of one project or with no name, 400", async ({
    adminRequest,
    portalRequest,
    keyless,
  }) => {
    const signedOut = await keyless.post("/api/portal/booking", {
      headers: { "x-forwarded-for": "10.99.7.11" },
      data: { action: "join", projectIds: ["a", "b"], label: LABEL },
    });
    expect(signedOut.status()).toBe(401);

    const wedding = await newProject(adminRequest, "malformed wedding", { eventDate: inMonths(7) });
    const engagement = await newProject(adminRequest, "malformed engagement", {
      email: wedding.email,
      serviceType: "engagements-couples",
    });
    const client = await portalRequest(wedding.email);
    for (const data of [
      { action: "join", projectIds: [] },
      { action: "link", projectIds: [wedding.id, engagement.id], label: LABEL },
      { action: "leave" },
      { action: "join", projectIds: [wedding.id], label: LABEL },
      { action: "join", projectIds: [wedding.id, engagement.id] },
      { action: "join", projectIds: [wedding.id, engagement.id], label: "   " },
    ]) {
      expect((await group(client, data)).status(), JSON.stringify(data)).toBe(400);
    }
    for (const p of [wedding, engagement]) expect(await groupOf(p.id)).toEqual({ bundle_id: null, bundle_label: null });
  });
});
