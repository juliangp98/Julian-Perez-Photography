import AxeBuilder from "@axe-core/playwright";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { bookingMoney, engagementAndWedding, newBooking } from "./support/bookings";
import { lookOf, looksIn, expectTall } from "./support/looks";
import { expectLandsUnderMenu } from "./support/menu";
import { expectFitsScreen } from "./support/page-width";
import { PHONE } from "./support/phone";
import { GROUPING, YOUR_DETAILS, goldEdged, openPart, shareRow } from "./support/portal";
import { editor } from "./support/rich-text";
import { addMessage, newProject, patchProject, readProject, seedPlan, stampedAddress } from "./support/test-store";
import { uniqueFile } from "./support/blob";
import { shownLabel, statusBesideTracker } from "../../src/lib/client-status";
import { formatEventDate, shiftDay, studioToday } from "../../src/lib/field-format";
import { documentLine, documentPress } from "../../src/lib/labels";
import { clientPaymentsStep, paymentsStepAsks } from "../../src/lib/next-step";
import { placeShown } from "../../src/lib/place-name";
import type { BookingPayment } from "../../src/lib/bookings";

// How the client portal's pages are laid out, and that nothing a client had on
// them went missing: a project, a booking, the list of projects, a second
// photographer's page and the owner's "View as client". What each page says, and
// to whom, is in portal-path.spec.ts and booking-portal.spec.ts.

// ── Words, read without a page ──

test("a file's line says what it is, unless its name does, and when it was added", () => {
  const uploadedAt = "2026-11-28T20:00:00.000Z";
  const line = (doc: Partial<Parameters<typeof documentLine>[0]>) => documentLine({ label: "", ...doc });
  expect(line({ type: "contract", label: "Riverside agreement", uploadedAt })).toBe("Contract, added November 28, 2026");
  expect(line({ type: "contract", label: "Wedding contract", uploadedAt })).toBe("Added November 28, 2026");
  expect(line({ type: "film", label: "Whole day" })).toBe("Full film");
  expect(line({ type: "gallery", label: "Your gallery" })).toBe("");
  // "General" says nothing of what a file is.
  expect(line({ type: "other", label: "Notes.pdf" })).toBe("");
  expect(line({ label: "Notes.pdf", uploadedAt })).toBe("Added November 28, 2026");
  // Late in the evening here it's the next day in UTC.
  expect(line({ label: "Notes.pdf", uploadedAt: "2026-11-29T03:00:00.000Z" })).toBe("Added November 28, 2026");
  // An invoice says where it stands instead.
  expect(line({ type: "invoice", label: "Balance", uploadedAt, dueAt: "2027-05-11" })).toBe("Due May 11, 2027");
  expect(line({ type: "invoice", label: "Balance", uploadedAt, dueAt: "2027-05-11", paidAt: "2027-05-01" })).toBe("Paid May 1, 2027");
  expect(line({ type: "invoice", label: "Balance", uploadedAt })).toBe("Not paid yet");

  expect(["contract", "highlight-film", "film", "gallery", undefined].map((type) => documentPress({ type }))).toEqual([
    "Open", "Watch", "Watch", "Open", "Open",
  ]);
  expect(documentPress({ type: "invoice" })).toBe("Pay");
  expect(documentPress({ type: "invoice", paidAt: "2027-05-01" })).toBe("Open");
});

test("a status is said beside the name only where the tracker leaves something unsaid", () => {
  const said = (status: string, more = {}) => statusBesideTracker({ status, ...more }, status);
  expect(
    Object.fromEntries(
      ["new-inquiry", "responded", "in-conversation", "proposal-sent", "booked", "contract-signed", "planning", "scheduled", "shot", "editing", "delivered", "complete", "lost"].map(
        (s) => [s, said(s)],
      ),
    ),
  ).toEqual({
    "new-inquiry": "Inquiry received",
    responded: "In touch",
    "in-conversation": undefined,
    "proposal-sent": undefined,
    booked: undefined,
    "contract-signed": undefined,
    planning: undefined,
    scheduled: undefined,
    shot: "Captured",
    editing: "In editing",
    delivered: undefined,
    complete: undefined,
    // The tracker says where it closed.
    lost: undefined,
  });
  // Read as the tracker is: the date still being reserved, the shoot gone by.
  expect(said("planning", { reserving: true })).toBeUndefined();
  expect(said("contract-signed", { shot: true })).toBe("Captured");
  // With no tracker, always.
  expect(statusBesideTracker({}, "booked")).toBe("In progress");
  expect(statusBesideTracker({}, "lost")).toBe(shownLabel({}, "lost"));
});

test("a day in words has its weekday, and a date that names no day reads as it was typed", () => {
  expect(formatEventDate("2027-05-21", { weekday: true })).toBe("Friday, May 21, 2027");
  expect(formatEventDate("2027-05-21")).toBe("May 21, 2027");
  expect(formatEventDate("Fall 2027", { weekday: true })).toBe("Fall 2027");
  expect(formatEventDate("", { weekday: true })).toBe("");
});

test("a place alone under a name is where it is, not the part of the day that's there", () => {
  const address = "1 Farm Rd, Leesburg";
  expect(placeShown({ label: "Ceremony", address })).toBe(address);
  expect(placeShown({ label: "Getting ready", address })).toBe(address);
  expect(placeShown({ label: "Ceremony" })).toBe("Ceremony");
  expect(placeShown({ label: "Stone Barn", address })).toBe("Stone Barn");
  expect(placeShown({ label: "The Reception House", address })).toBe("The Reception House");
  expect(placeShown({ address })).toBe(address);
  expect(placeShown(undefined)).toBeUndefined();
});

test("a booking's payments lead its page only while they ask for something", () => {
  const today = "2026-12-28";
  const paid = { id: "r", kind: "retainer", label: "Retainer", url: "https://pay.example.com/r", addedAt: today, paidAt: today } as const;
  const asks = (paper: { contract: boolean; retainer?: BookingPayment; confirmed?: boolean }, payments: BookingPayment[] = []) => {
    const sharing = [{ id: "w", status: "booked" }];
    const whole = { confirmed: false, running: true, ...paper };
    const step = clientPaymentsStep(
      { statuses: ["booked"], paper: whole, sharing, contractHref: paper.contract ? "https://sign.example.com/c" : undefined, underway: 1, payments },
      { today },
    );
    return [step?.title, paymentsStepAsks(step, !!paper.retainer?.paidAt)];
  };
  const open = { ...paid, paidAt: undefined };
  expect(asks({ contract: true })).toEqual(["Sign your contract", true]);
  expect(asks({ contract: true, retainer: open })).toEqual(["Sign your contract and pay the retainer", true]);
  expect(asks({ contract: false, retainer: open })).toEqual(["Your contract is on its way", true]);
  // Nothing to do but wait.
  expect(asks({ contract: true, retainer: paid })).toEqual(["Your retainer is in", false]);
  expect(asks({ contract: false, retainer: paid })).toEqual(["Your retainer is in", false]);
  // Confirmed, with a payment due.
  const second = { ...open, id: "s", kind: "payment", label: "Second payment" } as const;
  expect(asks({ contract: true, retainer: paid, confirmed: true }, [paid, second])).toEqual(["Your next payment", true]);
  expect(paymentsStepAsks(undefined, false)).toBe(false);
});

// ── The pages ──

test.describe("the portal's pages", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const DAY = shiftDay(studioToday(), { months: 8 });
  const link = (type: string, label: string, over: Record<string, unknown> = {}) => ({
    id: `${type}-${label}`,
    type,
    label,
    url: `https://links.example.com/${encodeURIComponent(label)}`,
    uploadedBy: "julian",
    uploadedAt: "2026-11-28T15:00:00.000Z",
    ...over,
  });

  // A wedding being planned, with everything on it a client can be shown.
  async function fullWedding(request: APIRequestContext, tag: string) {
    const p = await newProject(request, `Pages ${tag}`, { eventDate: DAY });
    await patchProject(p.id, {
      status: "planning",
      partner_name: "Sam Lane",
      phone: "(703) 555-0142",
      guest_count: 120,
      package: "Silver",
      payment_method: "zelle",
      locations: [{ label: "Stone Barn", address: "1 Farm Rd, Leesburg", notes: "Park behind the mill" }],
      secondary_dates: [{ label: "Rehearsal dinner", date: "2027-06-11" }],
      add_ons: [{ id: "album", name: "Linen album", price: "$275" }],
      documents: [
        link("contract", "Riverside agreement"),
        link("invoice", "Retainer", { paidAt: "2026-11-30" }),
        link("invoice", "Balance", { dueAt: "2027-05-11" }),
        link("highlight-film", "The short one"),
        link("moodboard", "Our moodboard", { uploadedBy: "client" }),
      ],
    });
    await seedPlan(p.id, { html: "<p>Getting ready at the inn, then the garden.</p>" });
    await addMessage(p.id, { direction: "in", body: "Could we fit in the whole family?" });
    await addMessage(p.id, { direction: "out", body: "Of course. After the ceremony." });
    return p;
  }

  const at = async (el: Locator) => {
    const box = (await el.boundingBox())!;
    return { ...box, right: box.x + box.width, bottom: box.y + box.height };
  };
  const region = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

  test("a project has its messages beside its files and day on a computer, and after them on a phone, one press away", async ({
    adminRequest,
    portalPage,
  }) => {
    const p = await fullWedding(adminRequest, "layout");
    const page = await portalPage(p.email);
    await page.goto(`/portal/projects/${p.id}`);
    const step = region(page, "Your next step");
    const files = region(page, "Payments and files");
    const day = region(page, "Your day");
    const messages = region(page, "Messages");
    const write = page.getByRole("link", { name: "Write to Julian", exact: true });
    await editor(page, "Write to Julian");

    // What it is, its day and its place, on one line under the name.
    await expect(page.getByRole("heading", { level: 1 }).locator("xpath=following-sibling::p[1]")).toHaveText(
      `Wedding${formatEventDate(DAY, { weekday: true })}Stone Barn`,
    );
    const [s, f, d, m] = [await at(step), await at(files), await at(day), await at(messages)];
    expect(m.right).toBeLessThan(f.x);
    expect(d.x).toBe(f.x);
    expect(d.y).toBeGreaterThan(f.bottom);
    // The two columns start level under the step, which goes across both.
    expect(Math.abs(m.y - f.y)).toBeLessThanOrEqual(1);
    expect(s.bottom).toBeLessThan(m.y);
    expect([s.x, s.right]).toEqual([m.x, f.right]);
    await expect(write).toBeHidden();

    expect(await goldEdged(page)).toEqual([expect.stringMatching(/^Your next step /)]);

    await page.setViewportSize(PHONE);
    const [f2, d2, m2, w2] = [await at(files), await at(day), await at(messages), await at(write)];
    expect(w2.y).toBeGreaterThan((await at(step)).bottom - 1);
    expect([w2.y < f2.y, f2.bottom < d2.y, d2.bottom < m2.y]).toEqual([true, true, true]);
    await expectTall(write);
    await write.click();
    await expectLandsUnderMenu(page, messages.getByRole("heading", { name: "Messages" }));
    // A keyboard goes on from there.
    await expect(messages).toBeFocused();
    // Pressed again from the top, with the address there already, it goes again.
    await page.evaluate(() => window.scrollTo(0, 0));
    await write.click();
    await expectLandsUnderMenu(page, messages.getByRole("heading", { name: "Messages" }));
  });

  // Everything today's client has on a project, written out by hand.
  const SAID = [
    "Fill in your planning questionnaire",
    "What you already told me is filled in. It goes straight back to this project.",
    "Riverside agreement",
    "Contract, added November 28, 2026",
    "Retainer",
    "Paid November 30, 2026",
    "Balance",
    "Due May 11, 2027",
    "The short one",
    "Highlight film, added November 28, 2026",
    "Our moodboard",
    "Pay by Zelle. Ask me for the details if you don't have them.",
    "Getting ready at the inn, then the garden.",
    "Service",
    "Weddings",
    "Package",
    "Silver",
    "Event date",
    "Guest count",
    "120",
    "Sam Lane",
    "Paying by",
    "Zelle",
    "Other dates",
    "Rehearsal dinner: June 11, 2027",
    "Add-ons",
    "Linen album, $275",
    "Locations",
    "1 Farm Rd, Leesburg",
    "Park behind the mill",
    "Your planning questionnaire",
    "Of course. After the ceremony.",
    "Could we fit in the whole family?",
    "I shared Riverside agreement",
    "Invoice paid: Retainer",
  ];
  const LINKS = {
    "Riverside agreement": "Open",
    Retainer: "Open",
    Balance: "Pay",
    "The short one": "Watch",
    "Our moodboard": "Open",
  };
  // What only its couple can do there.
  const DONE_BY_THEM = ["Send", "Upload a document", "Save changes", YOUR_DETAILS];

  test("nothing a client had on a project is lost, and View as client and a second photographer have what's theirs alone", async ({
    adminRequest,
    adminPage,
    portalPage,
  }) => {
    test.slow();
    const p = await fullWedding(adminRequest, "inventory");
    const second = stampedAddress("pages second");
    const grant = await adminRequest.post("/api/admin/collaborators", {
      data: { action: "add", projectId: p.id, email: second, sendInvite: false },
    });
    expect(grant.status()).toBe(200);
    const main = (page: Page) => page.getByRole("main");
    const everything = async (page: Page) => {
      for (const words of SAID) await expect(main(page).getByText(words, { exact: true }).filter({ visible: true }).first(), words).toBeVisible();
      for (const [name, press] of Object.entries(LINKS)) {
        const row = main(page).getByRole("link", { name: new RegExp(`^${name}.*${press}$`) });
        await expect(row, name).toHaveAttribute("href", `https://links.example.com/${encodeURIComponent(name)}`);
        await expect(row, name).toHaveAttribute("target", "_blank");
      }
    };

    // Before the hub's page, whose sign-in is another cookie of the same browser.
    let page = await portalPage(p.email);
    await page.goto(`/portal/projects/${p.id}`);
    await expect(page.getByRole("textbox", { name: "Write to Julian" })).toBeVisible();
    await everything(page);
    const details = await openPart(page, YOUR_DETAILS);
    await expect(details).toContainText("Keep your contact info current. I’ll see any changes you make here.");
    for (const field of [/^Project name/, "Phone", "Partner name", "Guest count"]) await expect(details.getByLabel(field)).toBeVisible();
    await expect(shareRow(page)).toContainText("Share anything useful: a venue floor plan, a timeline, an inspiration PDF.");
    await expect(shareRow(page).getByLabel("Document type")).toBeVisible();
    for (const name of DONE_BY_THEM.slice(0, 3)) await expect(page.getByRole("button", { name, exact: true }), name).toBeVisible();
    await expect(page.getByRole("button", { name: "Expand all" })).toBeVisible();
    const asks = main(page).getByRole("link", { name: /questionnaire/ });
    await expect(asks).toHaveText(["Open the questionnaire", "Open your Weddings questionnaire →"]);
    // The step asks for it, so the box under the day asks quietly.
    expect([await lookOf(asks.first()), await lookOf(asks.last())]).toEqual(["outlined", "words"]);

    await adminPage.goto(`/admin/projects/${p.id}/client`);
    await expect(adminPage.getByText("Viewing as the client.")).toBeVisible();
    await everything(adminPage);
    for (const name of [...DONE_BY_THEM, "Close"]) await expect(adminPage.getByRole("button", { name, exact: true }), name).toHaveCount(0);
    await expect(adminPage.getByRole("link", { name: "Write to Julian" })).toHaveCount(0);
    await expect(adminPage.getByText("Share a file with me")).toHaveCount(0);
    await expect(main(adminPage).getByRole("link", { name: /questionnaire/ })).toHaveCount(0);
    expect(await goldEdged(adminPage)).toHaveLength(1);

    await page.context().clearCookies();
    page = await portalPage(second);
    await page.goto(`/portal/projects/${p.id}`);
    await expect(page.getByText("Shared with you.")).toBeVisible();
    const sheet = region(page, "Call sheet");
    for (const words of ["Stone Barn", "1 Farm Rd, Leesburg", "Park behind the mill", "Rehearsal dinner: June 11, 2027", "Not shared yet."]) {
      await expect(sheet.getByText(words, { exact: true }), words).toBeVisible();
    }
    await expect(sheet.getByText(formatEventDate(DAY, { weekday: true }), { exact: true })).toBeVisible();
    await expect(region(page, "Files").getByRole("link", { name: /^Our moodboard/ })).toBeVisible();
    // Julian's number is large enough to press in a hurry.
    await expectTall(sheet.getByRole("link", { name: "(703) 555-0123" }));
    const html = await page.content();
    for (const hidden of ["Riverside agreement", "Silver", "$275", "Zelle", "Getting ready at the inn", "whole family", "(703) 555-0142", p.email]) {
      expect(html, hidden).not.toContain(hidden);
    }
    await expect(page.getByText("Your next step")).toHaveCount(0);
    expect(await goldEdged(page)).toEqual([]);
  });

  test("the details form keeps what was typed when it's folded, and a closed project keeps its files and messages with no step", async ({
    adminRequest,
    portalPage,
  }) => {
    const p = await fullWedding(adminRequest, "folds");
    const page = await portalPage(p.email);
    await page.goto(`/portal/projects/${p.id}`);
    const details = await openPart(page, YOUR_DETAILS);
    await details.getByLabel("Guest count").fill("90");
    await page.getByRole("button", { name: `Close ${YOUR_DETAILS}`, exact: true }).click();
    await expect(details).toBeHidden();
    await page.getByRole("button", { name: YOUR_DETAILS, exact: true }).click();
    await expect(details.getByLabel("Guest count")).toHaveValue("90");

    // The first fact on a project comes from the form itself, which stays open and
    // says it's saved.
    const bare = await newProject(adminRequest, "Pages bare", { serviceType: null, email: p.email });
    await page.goto(`/portal/projects/${bare.id}`);
    await expect(page.getByRole("heading", { name: "Your day" })).toHaveCount(0);
    const first = await openPart(page, YOUR_DETAILS);
    await first.getByLabel("Guest count").fill("30");
    await first.getByRole("button", { name: "Save changes" }).click();
    await expect(region(page, "Your day").getByText("30", { exact: true })).toBeVisible();
    await expect(first.getByText("Saved. Thank you!")).toBeVisible();

    await patchProject(p.id, { status: "lost", status_history: [{ status: "proposal-sent" }] });
    await page.goto(`/portal/projects/${p.id}`);
    await expect(page.getByText("Closed at Quote", { exact: true })).toBeVisible();
    await expect(region(page, "Your next step")).toHaveCount(0);
    expect(await goldEdged(page)).toEqual([]);
    await expect(region(page, "Payments and files").getByRole("link", { name: /^Riverside agreement/ })).toBeVisible();
    await expect(region(page, "Messages").getByRole("paragraph").filter({ hasText: "Of course. After the ceremony." })).toBeVisible();
    // The way to the box still stands under the tracker.
    await page.setViewportSize(PHONE);
    await expect(page.getByRole("link", { name: "Write to Julian", exact: true })).toBeVisible();
  });

  test("one step on a booking has the gold edge: the contract and payments', else the current session's, else none", async ({
    adminRequest,
    portalPage,
  }) => {
    const b = await engagementAndWedding(adminRequest, "pages gold", {
      engagement: { status: "delivered" },
      wedding: { status: "contract-signed" },
    });
    const page = await portalPage(b.wedding.email);
    const writes = page.getByRole("link", { name: "Write to Julian", exact: true });
    await page.goto(`/portal/bookings/${b.id}`);
    // The engagement is done, so the wedding is the one they're at.
    await expect(region(page, `Next step for ${b.engagement.session}`)).toBeVisible();
    expect(await goldEdged(page)).toEqual([expect.stringMatching(/^Your next step You're booked/)]);

    await bookingMoney(b.id, {
      total_cents: 280_000,
      payments: [
        {
          id: "s",
          kind: "payment",
          label: "Second payment",
          amountCents: 98_000,
          url: "https://pay.example.com/second",
          dueAt: shiftDay(studioToday(), { days: 5 }),
          addedAt: new Date().toISOString(),
        },
      ],
    });
    await page.reload();
    expect(await goldEdged(page)).toEqual([expect.stringMatching(/^Your next step Your next payment/)]);
    const paperwork = region(page, "Contract and payments");
    expect(await looksIn(paperwork.getByRole("listitem").filter({ hasText: "Second payment" }))).toHaveLength(1);
    await expect(paperwork.getByRole("link", { name: /^Second payment.*Pay$/ })).toBeVisible();
    // The terms stand beside what's to pay.
    const [terms, rows] = [await at(paperwork.getByText("$2,800", { exact: true })), await at(paperwork.getByRole("list"))];
    expect(terms.right).toBeLessThan(rows.x);
    expect(terms.bottom).toBeGreaterThan(rows.y);

    // On a phone, one way down to the box, under that step.
    await page.setViewportSize(PHONE);
    await expect(writes).toHaveCount(1);
    await writes.click();
    // The last part of the page, which may not have a screen's worth under it.
    await expect(page.getByRole("heading", { name: "Messages", exact: true })).toBeInViewport();
    await expect(region(page, "Messages")).toBeFocused();

    for (const s of [b.engagement, b.wedding]) await patchProject(s.id, { status: "archived" });
    await page.reload();
    await expect(page.getByText(/^Closed at /)).toHaveCount(2);
    expect(await goldEdged(page)).toEqual([]);
  });

  test("the list of projects: white cards one across, headed by kind only when there are two, with grouping and the form for a new one folded", async ({
    adminRequest,
    portalPage,
  }) => {
    const wedding = await newProject(adminRequest, "Pages list", { eventDate: DAY });
    const { email } = wedding;
    const page = await portalPage(email);
    const h1 = page.getByRole("heading", { level: 1 });
    await page.goto("/portal/dashboard");
    await expect(h1).toHaveText("Your projects");
    await expect(page.getByRole("heading", { level: 2 })).toHaveCount(0);
    const card = page.locator(`a[href="/portal/projects/${wedding.id}"]`);
    await expect(card).toContainText(`Wedding, ${formatEventDate(DAY)}`);
    await expect(card).toContainText("Inquiry received");
    await expect(card.getByRole("img", { name: "Step 1 of 10: Inquiry" })).toBeVisible();
    await expect(page.getByRole("button", { name: GROUPING })).toHaveCount(0);

    // The button stands across from the title, and the form opens under it.
    const start = page.getByRole("button", { name: "Start a new project", exact: true });
    expect((await at(start)).x).toBeGreaterThan((await at(h1)).right);
    await expect(async () => {
      await start.click({ timeout: 1_000 });
      await expect(page.getByLabel("What are you thinking?")).toBeVisible({ timeout: 1_000 });
    }).toPass();
    await page.getByLabel("What are you thinking?").selectOption("weddings");
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page.getByText("You already have a Weddings project.")).toBeVisible();
    expect(await goldEdged(page)).toEqual([]);
    await expect(h1).toBeVisible();

    // A second kind: each kind headed, a card across the page for each project.
    const family = await newProject(adminRequest, "Pages list family", { email, serviceType: "family-portraits" });
    await page.goto("/portal/dashboard");
    await expect(page.getByRole("heading", { level: 2 })).toHaveText(["Weddings & Couples", "Family & Life Events"]);
    const [one, two] = [await at(card), await at(page.locator(`a[href="/portal/projects/${family.id}"]`))];
    expect([one.x, one.width]).toEqual([two.x, two.width]);
    expect(two.y).toBeGreaterThan(one.bottom);
    await expect(openPart(page, GROUPING)).resolves.toBeTruthy();
    await expect(page.getByRole("checkbox")).toHaveCount(2);

    // Grouped, both are lines of one card, and no kind needs a heading.
    await newBooking(adminRequest, [wedding, family], "Our year");
    await page.goto("/portal/dashboard");
    await expect(page.getByRole("heading", { level: 2 })).toHaveText(["Our year"]);
    await expect(page.getByRole("article", { name: "Our year" }).getByRole("link")).toHaveCount(3);
  });

  // Each page of the portal as it reads for its own reader, at three widths, and
  // scanned with its colors.
  test("every page fits a phone, a small one and large text, and passes the scan with its colors", async ({
    adminRequest,
    adminPage,
    portalPage,
  }) => {
    test.slow();
    const cc = "events.coordinator@rosewoodestates.example.com";
    const p = await fullWedding(adminRequest, "a page scanned with quite a long name for its couple");
    // Names with nowhere to break, in the files, the thread and the answers.
    const long = "Ceremony_and_Reception_Floor_Plan_FINAL_with_the_tent_moved.pdf";
    const { documents } = (await readProject(p.id, "documents")) as { documents: object[] };
    await patchProject(p.id, {
      cc_emails: [cc],
      documents: [...documents, link("other", long, { uploadedBy: "client" })],
      questionnaire_snapshot: JSON.stringify({
        inspirationFiles: JSON.stringify([{ url: uniqueFile("questionnaires/weddings/", "x.png"), name: long, size: 1 }]),
      }),
    });
    await addMessage(p.id, { direction: "in", body: "The room opens at noon.", fromAddr: cc, toAddr: p.email });
    const b = await engagementAndWedding(adminRequest, "pages scan", {
      wedding: { status: "booked", included_in: "Growing family" },
      engagement: { status: "lost" },
    });
    await bookingMoney(b.id, {
      contract_url: "https://links.example.com/contract",
      total_cents: 280_000,
      payments: [{ id: "r", kind: "retainer", label: "Retainer", amountCents: 84_000, url: "https://links.example.com/r", addedAt: new Date().toISOString() }],
    });
    const second = stampedAddress("pages scan second");
    await adminRequest.post("/api/admin/collaborators", {
      data: { action: "add", projectId: p.id, email: second, sendInvite: false },
    });
    const check = async (page: Page, path: string) => {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const scan = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
      expect(scan.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`), path).toEqual([]);
      for (const width of [PHONE.width, 320]) {
        await page.setViewportSize({ width, height: PHONE.height });
        await expectFitsScreen(page);
      }
      // Text at twice its size, as a phone's own setting makes it.
      await page.setViewportSize(PHONE);
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await expectFitsScreen(page);
      await page.setViewportSize({ width: 1280, height: 720 });
    };
    for (const [email, paths] of [
      [p.email, [`/portal/projects/${p.id}`, "/portal/dashboard"]],
      [b.wedding.email, [`/portal/bookings/${b.id}`, "/portal/dashboard"]],
      [second, [`/portal/projects/${p.id}`]],
    ] as const) {
      const page = await portalPage(email);
      for (const path of paths) await check(page, path);
    }
    await check(adminPage, `/admin/projects/${p.id}/client`);
    await check(adminPage, `/admin/projects/${b.wedding.id}/client`);
  });
});
