import { execFile } from "node:child_process";
import { promisify } from "node:util";
import AxeBuilder from "@axe-core/playwright";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { bookingMoney, engagementAndWedding, newBooking } from "./support/bookings";
import { fillTheTabs } from "./support/hub";
import { JULIAN } from "./support/inbound";
import { lookOf } from "./support/looks";
import { belowMenu, expectLandsUnderMenu } from "./support/menu";
import { expectFitsScreen } from "./support/page-width";
import { PHONE } from "./support/phone";
import { goldEdged } from "./support/portal";
import { editor, richText, writeRich } from "./support/rich-text";
import { addMessage, freeDay, newProject, patchProject, stampedAddress } from "./support/test-store";
import { openComposeBar } from "./support/thread";

// The rest of the hub: a project's Call, Messages, Files and Details tabs, the
// Content page's four tabs and the Links page. How each is laid out, at a
// computer's width and on a phone, and that nothing that was on one went missing
// when it was laid out anew: the lists are written out by hand from the pages as
// they were. What each part does is in its own spec (discovery-call.spec.ts,
// messages-tab.spec.ts, project-links.spec.ts, bookings.spec.ts and the rest).

const at = async (el: Locator) => {
  const box = (await el.boundingBox())!;
  return { ...box, right: box.x + box.width, bottom: box.y + box.height };
};
const main = (page: Page) => page.getByRole("main");
const heading = (page: Page, name: string) => main(page).getByRole("heading", { name, exact: true });
const unfold = (page: Page) => page.evaluate(() => document.querySelectorAll("main details").forEach((d) => ((d as HTMLDetailsElement).open = true)));

// What a page has: the words on it, its buttons, its links, and its boxes and
// lists to pick from, by the names a screen reader gives them.
type Held = { says?: (string | RegExp)[]; buttons?: (string | RegExp)[]; links?: (string | RegExp)[]; boxes?: (string | RegExp)[] };

// Every one of them shows, with whatever is folded unfolded. The ones that don't
// are named together.
async function expectHolds(page: Page, held: Held) {
  await unfold(page);
  const missing: string[] = [];
  const look = async (kind: string, names: (string | RegExp)[] = [], find: (name: string | RegExp) => Locator) => {
    for (const name of names) {
      const found = find(name).filter({ visible: true }).first();
      await found.waitFor({ timeout: 3_000 }).catch(() => missing.push(`${kind}: ${name}`));
    }
  };
  const exactly = (name: string | RegExp) => (typeof name === "string" ? { name, exact: true } : { name });
  await look("words", held.says, (name) => main(page).getByText(name, typeof name === "string" ? { exact: true } : {}));
  await look("button", held.buttons, (name) => main(page).getByRole("button", exactly(name)));
  await look("link", held.links, (name) => main(page).getByRole("link", exactly(name)));
  await look("box", held.boxes, (name) => main(page).getByLabel(name, typeof name === "string" ? { exact: true } : {}));
  expect(missing).toEqual([]);
}

// Text under 14px, wherever it is on the page.
const smallText = (page: Page) =>
  page.evaluate(() => {
    const small = new Set<string>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const el = walker.currentNode.parentElement;
      const words = walker.currentNode.textContent?.trim();
      if (!el || !words || el.closest("script, style, option, nextjs-portal")) continue;
      if (parseFloat(getComputedStyle(el).fontSize) < 14) small.add(`${words.slice(0, 40)} (${getComputedStyle(el).fontSize})`);
    }
    return [...small];
  });

// A page's colors, its text, and its width at a phone's, a small one's and with
// text at twice its size, with everything unfolded.
async function expectReads(page: Page, what: string) {
  const fits = (at: string) => expectFitsScreen(page).catch((err: Error) => expect.soft(err.message, `${what} ${at}`).toBe(""));
  await unfold(page);
  const scan = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect.soft(scan.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`), what).toEqual([]);
  expect.soft(await smallText(page), what).toEqual([]);
  for (const width of [PHONE.width, 320]) {
    await page.setViewportSize({ width, height: PHONE.height });
    await fits(`at ${width}`);
  }
  // Text at twice its size, as a phone's own setting makes it.
  await page.setViewportSize(PHONE);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await fits("with large text");
  await page.setViewportSize({ width: 1280, height: 720 });
}

// ── A project's tabs ──

test.describe("a project's tabs", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const link = (type: string, label: string, over: Record<string, unknown> = {}) => ({
    id: `${type}-${label}`,
    type,
    label,
    url: `https://links.example.com/${encodeURIComponent(label)}`,
    uploadedBy: "julian",
    uploadedAt: "2026-11-28T15:00:00.000Z",
    ...over,
  });

  // A wedding being planned, in no booking, with something in every part of its
  // tabs.
  async function fullProject(request: APIRequestContext, tag: string) {
    const partner = stampedAddress(`${tag} partner`);
    const p = await newProject(request, `Tabs ${tag}`, { eventDate: freeDay(), partner: { email: partner, name: "Sam Lane" } });
    await patchProject(p.id, {
      status: "planning",
      phone: "(703) 555-0142",
      guest_count: 120,
      package: "Silver",
      payment_method: "zelle",
      inquiry_message: "We're getting married and love how your pictures feel.",
      locations: [{ label: "Stone Barn", address: "1 Farm Rd, Leesburg", notes: "Park behind the mill" }],
      secondary_dates: [{ label: "Rehearsal dinner", date: "2027-06-11" }],
      add_ons: [{ id: "album", name: "Linen album", price: "$275" }],
      documents: [
        link("contract", "Riverside agreement"),
        link("invoice", "Retainer", { paidAt: "2026-11-30" }),
        link("invoice", "Balance", { dueAt: "2027-05-11" }),
        link("timeline", "Wedding day timeline"),
        link("gallery", "Your gallery"),
        link("moodboard", "Our moodboard", { uploadedBy: "client" }),
      ],
    });
    await fillTheTabs(p.id);
    return { ...p, partner };
  }

  // A booking of an engagement and a wedding with its paper, some of it still on
  // a session, and the client's other project and other booking beside it.
  async function fullBooking(request: APIRequestContext, tag: string) {
    const b = await engagementAndWedding(request, `tabs ${tag}`, {
      engagement: { status: "booked", included_in: "Platinum" },
      wedding: { status: "booked", documents: [link("invoice", "Travel to Leesburg")] },
    });
    const { email } = b.wedding;
    await bookingMoney(b.id, {
      contract_url: "https://links.example.com/contract",
      package_name: "Premium",
      plan: "total",
      total_cents: 370_000,
      credit_cents: 10_000,
      credit_note: "From the spring session",
      payments: [
        { id: "r", kind: "retainer", label: "Retainer", amountCents: 120_000, url: "https://links.example.com/r", addedAt: "2026-11-28T15:00:00.000Z", paidAt: "2026-11-30" },
        { id: "s", kind: "payment", label: "Balance", amountCents: 240_000, addedAt: "2026-11-28T15:00:00.000Z", dueAt: "2027-05-11" },
      ],
    });
    const alone = await newProject(request, `tabs ${tag} family`, { email, serviceType: "family-portraits" });
    const other = [
      await newProject(request, `tabs ${tag} maternity`, { email, serviceType: "maternity" }),
      await newProject(request, `tabs ${tag} newborn`, { email, serviceType: "newborn" }),
    ];
    const otherLabel = `Our ${tag} year`;
    await newBooking(request, other, otherLabel);
    return { ...b, alone, otherLabel };
  }

  const tabOf = (id: string, tab: string) => `/admin/projects/${id}?tab=${tab}`;

  test("Call: everything that was on it is there, with the notes beside the guide on a computer and last on a phone", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await fullProject(adminRequest, "call");
    // An answer to a question the guide no longer asks, and a message newer than
    // the tailoring.
    await adminRequest.post("/api/admin/update", {
      data: { id: p.id, call: { answers: { "tailored.old": "By the lake." }, asked: { "tailored.old": "Where did he ask?" }, notes: "Grandmother walks slowly." } },
    });
    await page.goto(tabOf(p.id, "call"));
    await expectHolds(page, {
      says: [
        "Couples call",
        "Stone Barn",
        "120",
        "$4,000",
        "Friend or family",
        `${p.email} · (703) 555-0142`,
        "Nothing else is booked or held on this date.",
        "Weddings collections",
        "Premium",
        "$3,700",
        "Most popular",
        "Add-ons",
        "Retainer",
        "Date hold",
        "Gallery turnaround",
        "No sample gallery in Studio yet.",
        "For this client",
        "New messages or answers have come in since this was made. Tailor it again to include them.",
        "At a glance",
        "Two places, one hour apart. They care most about family photos and a relaxed evening.",
        "Your angle",
        "Offer to plan the family photos around dinner, since they already asked.",
        "Internal, don’t read aloud",
        "They have a quote from someone else.",
        "Their questions",
        /^Made December 20, 2026/,
        "Before the call",
        "2 min",
        "Warm open",
        "About me and how I work",
        "Get to know the couple",
        "the heart of the call",
        "You two met at a friend's cookout, right?",
        "About the wedding",
        "logistics and vision",
        "Their photography priorities",
        "Investment and expectations",
        "Position yourself",
        "Close and next steps",
        "Answered under another guide",
        /^From an earlier tailoring, or the guide for another service\./,
        "Call held December 10, 2026.",
        /^Saved \d{1,2}:\d{2} [AP]M$/,
      ],
      buttons: ["Tailor again", "Summarize the call", "Save summary", "Write the recap"],
      boxes: [
        "Who should be in the first family picture?",
        "How did you two meet? How long have you been together?",
        "Is the date locked, or flexible?",
        "Where did he ask?",
        "My notes",
        "Background (can shape client emails)",
        "Event details (can shape client emails)",
        "Photography priorities (can shape client emails)",
        "Budget and logistics (yours only)",
        "My action items (guides the drafts, never quoted)",
      ],
    });
    await expect(page.getByLabel("Where did he ask?")).toHaveValue("By the lake.");

    // The facts lead the left column, with the notes level with them.
    const notes = page.getByLabel("My notes");
    const [facts, title] = [await at(main(page).getByText("Couples call", { exact: true })), await at(heading(page, "My notes"))];
    expect(title.x).toBeGreaterThan(facts.x);
    expect(title.y).toBeLessThan(facts.bottom);
    // They stay in reach the whole call.
    await page.getByRole("button", { name: "Save summary" }).scrollIntoViewIfNeeded();
    await expect(notes).toBeInViewport();

    await page.setViewportSize(PHONE);
    const order = ["For this client", "After the call", "My notes"];
    const tops = await Promise.all(order.map(async (name) => (await at(heading(page, name))).y));
    expect([...tops].sort((a, b) => a - b)).toEqual(tops);
  });

  test("Call: how the notes are saving stays in view under the header on a phone, however far down the page is", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await newProject(adminRequest, "Tabs saving", { eventDate: freeDay() });
    await page.setViewportSize(PHONE);
    await page.goto(tabOf(p.id, "call"));
    const saved = page.getByRole("status").filter({ hasText: /^Saved \d/, visible: true });
    const first = page.getByLabel("How did you two meet? How long have you been together?");
    await expect(async () => {
      await first.fill("At a cookout");
      await first.press("Tab");
      await expect(saved).toBeVisible({ timeout: 3_000 });
    }).toPass();
    for (const place of [first, page.getByLabel("What's the vibe, in three words?"), page.getByRole("button", { name: "Save summary" }), page.getByLabel("My notes")]) {
      await place.evaluate((el) => el.scrollIntoView({ block: "center" }));
      const under = await belowMenu(page, saved);
      expect(under).toBeGreaterThanOrEqual(0);
      expect(under).toBeLessThan(24);
      await expect(saved).toBeInViewport({ ratio: 1 });
    }
    // The line is over the page's own words, not among them.
    expect(await saved.evaluate((el) => {
      const { left, top, height } = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(left + 4, top + height / 2));
    })).toBe(true);
  });

  test("Messages: everything that was on it is there, with the filters as words and a line under the open one", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await fullProject(adminRequest, "messages");
    // One of theirs that's held, and an answer of his held for them.
    await addMessage(p.id, { direction: "in", status: "unverified", singleSender: true, toAddr: JULIAN, body: "HELD-THEIRS Is noon all right?" });
    await page.goto(tabOf(p.id, "messages"));
    await expectHolds(page, {
      says: [
        "Thread summary",
        "They're planned and paid up, with one question open about dinner.",
        "Decided",
        "Open questions",
        "Waiting on Julian",
        "Key facts",
        "The barn closes at 11pm",
        /^Through .+messages\./,
        "Messages",
        "Every email to and from this client, with delivery status. Replies, this client’s mail to julian@ and your emails from Gmail as julian@ land here. Only you see the ones from Gmail.",
        "Bounced",
        "Held for review",
        /^ · Not shown to the client$/,
        "Attachments: timeline.pdf",
        "From table.plan@example.org, an address that isn't on this project.",
        "Shared: Riverside agreement",
        "Invoice paid: Retainer",
        "Filing address",
        "To file an email from your personal Gmail here, forward it or CC it to",
      ],
      buttons: [/^(Expand|Collapse) all$/, "Update", "Write email", "It's from E2E", "Move", "New project from this message", "Copy filing address"],
      links: ["All", "From the client (1)", "From Julian (1)", "Others (1)", "Automatic (0)", "Needs attention (2)"],
    });
    const filters = page.getByRole("navigation", { name: "Message filters" });
    const line = (name: string) => filters.getByRole("link", { name }).evaluate((el) => getComputedStyle(el).borderBottomColor);
    const clear = "rgba(0, 0, 0, 0)";
    expect(await line("All")).not.toBe(clear);
    expect(await line("Others (1)")).toBe(clear);

    // What's written and not sent stays through a filter and a tab.
    await openComposeBar(page);
    const body = await editor(page, "Email body");
    await writeRich(body, "UNSENT Noon works.");
    await filters.getByRole("link", { name: "Others (1)" }).click();
    await expect(page).toHaveURL(/show=others/);
    await expect(filters.getByRole("link", { name: "Others (1)" })).toHaveAttribute("aria-current", "page");
    await expect.poll(() => line("Others (1)")).not.toBe(clear);
    await expect.poll(() => line("All")).toBe(clear);
    await expect.poll(() => richText(body)).toBe("UNSENT Noon works.");
    const tabs = page.getByRole("navigation", { name: "Project" });
    await tabs.getByRole("link", { name: "Files" }).click();
    await expect(heading(page, "Files")).toBeVisible();
    await tabs.getByRole("link", { name: "Messages" }).click();
    await expect.poll(async () => richText(await editor(page, "Email body"))).toBe("UNSENT Noon works.");
  });

  test("Compose is one card, in the order an email is written, with what there is to read right above Send on a phone too", async ({
    adminRequest,
    adminPage: page,
  }) => {
    test.slow();
    // Somebody else has the day, and the client has no address to send to.
    const day = freeDay();
    const theirs = await newProject(adminRequest, "Tabs has the day", { eventDate: day });
    await patchProject(theirs.id, { status: "contract-signed" });
    const p = await newProject(adminRequest, "Tabs compose", { eventDate: day, cc: [stampedAddress("tabs planner")] });
    await patchProject(p.id, {
      status: "new-inquiry",
      inquiry_message: "We love how your pictures feel. Is our day open?",
      ai_results: {
        triage: {
          at: "2026-12-20T15:00:00.000Z",
          result: { summary: "A wedding at a farm.", fit: "good", fitReason: "They want the day as it happens.", urgency: "high", urgencyReason: "They're deciding this week.", keyDetails: ["Around 120 guests"] },
        },
      },
    });
    await page.route("**/api/admin/draft-email", (route) =>
      route.fulfill({ json: { ok: true, drafted: true, subject: "Your day", bodyHtml: "<p>Your day is open, and I'd love to be there.</p>" } }),
    );
    await page.goto(`/admin/projects/${p.id}?compose=inquiry-reply#compose`);
    const panel = page.locator("#compose-panel");
    const body = await editor(page, "Email body");
    await expectHolds(page, {
      says: [
        "Compose email",
        "Pick a template for where this client is in the pipeline. It prefills from the project. Edit, then send or copy.",
        "Their inquiry",
        "We love how your pictures feel. Is our day open?",
        "Good fit",
        /^Assessed December 20, 2026/,
        "A wedding at a farm.",
        "Fit: They want the day as it happens.",
        "Timing: They're deciding this week.",
        "Key details",
        "Around 120 guests",
        "To: E2E",
        "Everyone in Cc gets this email and its links.",
        "With a Cc, the questionnaire link opens without E2E’s details. They get the filled-in form in their portal.",
        "1 of 5",
        "Starts from the project's Cc list. A change here is for this email only, unless you keep the address on the project.",
        "Personalize this with AI",
        "Rewrites the template from this project’s details in your voice. It never sends. You always review and edit first.",
        /^Anything in \[brackets\] has to be filled in before it sends\./,
      ],
      buttons: [/^Remove /, "Add", "Draft with AI", "Send to client", "Copy"],
      boxes: ["Email template", "Cc", "Subject", "Extra instructions for the AI draft", "Email body"],
    });
    // One white card, with no other inside it.
    const boxed = await panel.evaluate((el) =>
      [...el.querySelectorAll<HTMLElement>("div.rounded-lg")].filter((d) => getComputedStyle(d).borderTopWidth !== "0px").length,
    );
    expect(boxed).toBe(1);

    await panel.getByRole("button", { name: "Draft with AI" }).click();
    const drafted = panel.getByText("AI draft. Review and edit before sending.");
    await expect(drafted).toBeVisible();
    const send = panel.getByRole("button", { name: "Send to client" });
    expect(await lookOf(send)).toBe("filled");
    const warnings = panel.getByRole("list", { name: "Before you send" });
    await expect(warnings).toContainText("E2E Tabs has the day");
    const moves = panel.getByText(/^Sending this/);
    const brackets = panel.getByText(/^Anything in/);

    for (const size of [{ width: 1280, height: 900 }, PHONE]) {
      await page.setViewportSize(size);
      const read = [body, drafted, warnings, brackets, moves, send];
      const places = await Promise.all(read.map(at));
      for (let i = 1; i < places.length; i++) expect(places[i].y, `part ${i} at ${size.width}`).toBeGreaterThanOrEqual(places[i - 1].bottom);
      // The four are on the screen together with the button they're about.
      expect(places.at(-1)!.bottom - places[1].y).toBeLessThan(size.height - 64);
      const written = [panel.getByLabel("Email template"), panel.getByText("To: E2E"), panel.getByRole("textbox", { name: "Cc", exact: true }), panel.getByLabel("Subject", { exact: true }), panel.getByLabel("Extra instructions for the AI draft"), body];
      const tops = await Promise.all(written.map(async (el) => (await at(el)).y));
      expect([...tops].sort((a, b) => a - b), `the order at ${size.width}`).toEqual(tops);
    }
    // The AI's button is beside its box on a computer.
    await page.setViewportSize({ width: 1280, height: 900 });
    const [box, ai] = [await at(panel.getByLabel("Extra instructions for the AI draft")), await at(panel.getByRole("button", { name: "Draft with AI" }))];
    expect(ai.x).toBeGreaterThanOrEqual(box.right);
    expect(ai.y).toBeLessThan(box.bottom);

    // No address: said above the button, which is off.
    await patchProject(p.id, { email: "" });
    await page.reload();
    const none = page.getByText("No email on file for this client.", { exact: true });
    await expect(none).toBeVisible();
    await expect(send).toBeDisabled();
    expect((await at(none)).bottom).toBeLessThanOrEqual((await at(send)).y);
  });

  test("Files: everything that was on it is there, a row for each file with what can be done with it at its end, and under it on a phone", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await fullProject(adminRequest, "files");
    await page.goto(tabOf(p.id, "links"));
    await expectHolds(page, {
      says: [
        "Files",
        "What you and the client share on this project. The client sees every entry in their portal. Adding one emails no one.",
        "Contract · Julian · Nov 28, 2026",
        "Moodboard · Client · Nov 28, 2026",
        "Paid November 30, 2026",
        "Due May 11, 2027",
        "Add a link or file",
        "Adding highlights or a highlight film moves the project to Editing, and the gallery to Delivered. Nothing is emailed: use Compose to tell the client.",
        "Client completion link",
        "Send this so the client fills the planning questionnaire. It attaches to this project, so there is no duplicate.",
      ],
      buttons: ["Mark unpaid", "Mark paid", "Remove", "Add link", "Upload a file instead", "Copy questionnaire link"],
      links: ["Riverside agreement", "Retainer", "Balance", "Wedding day timeline", "Our moodboard", "Tell the client", "Open the questionnaire link"],
      boxes: ["Kind", "Shown as (optional)", "Link"],
    });
    await page.getByLabel("Kind", { exact: true }).selectOption("invoice");
    await expect(page.getByRole("textbox", { name: "Due (optional)", exact: true })).toBeVisible();

    const row = page.locator("#links").getByRole("listitem").filter({ hasText: "Balance" });
    const [name, paid] = [row.getByRole("link", { name: "Balance" }), row.getByRole("button", { name: "Mark paid" })];
    expect((await at(paid)).x).toBeGreaterThan((await at(name)).right);
    const beside = heading(page, "Client completion link");
    expect((await at(beside)).x).toBeGreaterThan((await at(row)).right);
    // What a row's button did is said by the list, not down by the form.
    await paid.click();
    const said = page.getByRole("status").filter({ hasText: "Marked paid." });
    await expect(said).toBeVisible();
    expect((await at(said)).bottom).toBeLessThan((await at(heading(page, "Add a link or file"))).y);

    await page.setViewportSize(PHONE);
    expect((await at(row.getByRole("button", { name: "Remove" }))).y).toBeGreaterThanOrEqual((await at(name)).bottom);
    const order = ["Files", "Add a link or file", "Client completion link"];
    const tops = await Promise.all(order.map(async (n) => (await at(heading(page, n))).y));
    expect([...tops].sort((a, b) => a - b)).toEqual(tops);
  });

  const DETAILS: Held = {
    says: [
      "Shared with the client",
      "The client sees these in their portal.",
      "Private",
      "Only you see these. Notes go in the activity log.",
      "Sharing online",
      "Activity",
      "About this project",
      "Source",
      "Created",
      "Last updated",
      "Add-ons",
      "The client sees these with their price. Bill them on an invoice.",
      "Booking",
      "Who gets the emails",
      "Second photographer access",
      /^Grant a second photographer read-only portal access to this project:/,
      "Danger zone",
      "Permanently remove this project, its record and the files stored with it. This can’t be undone.",
    ],
    buttons: ["+ Add location", "Draft with AI", "Save changes", "Add note", "Add", "Grant access", "Delete project"],
    boxes: [
      "Project name (leave blank for the auto name)",
      "Client name",
      "Partner name",
      "Email",
      "Phone",
      "Event date",
      "Guest count",
      "Budget",
      "Are they OK with a journal post about this?",
      "Kids in the photos?",
      "Anything to keep in mind?",
      "Add a note (private)",
      "Cc list",
      "Add a second photographer",
      "Email them a one-click sign-in link",
    ],
  };
  const and = (held: Held, more: Held): Held => ({
    says: [...(held.says ?? []), ...(more.says ?? [])],
    buttons: [...(held.buttons ?? []), ...(more.buttons ?? [])],
    links: [...(held.links ?? []), ...(more.links ?? [])],
    boxes: [...(held.boxes ?? []), ...(more.boxes ?? [])],
  });
  const inOrder = async (page: Page, names: string[]) => {
    const tops = await Promise.all(names.map(async (n) => (await at(heading(page, n))).y));
    expect([...tops].sort((a, b) => a - b), names.join(", ")).toEqual(tops);
  };
  // A fieldset's name isn't a heading.
  const form = (page: Page) => main(page).locator("form").filter({ has: page.getByRole("button", { name: "Save changes" }) });

  test("Details, in no booking: everything that was on it is there, with the booking's card last beside the form, and after the add-ons on a phone", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await fullProject(adminRequest, "details");
    await page.goto(tabOf(p.id, "details"));
    await editor(page, "Plan summary");
    await expectHolds(page, and(DETAILS, {
      says: [
        "Referral",
        "Friend or family",
        "Other dates",
        "Rehearsal dinner: June 11, 2027",
        "Contract signed in Square.",
        "Linen album · $275",
        "Location 1",
        "Wait until both of them have said yes.",
        "Not part of a booking.",
        "Sam Lane",
        p.partner,
        "planner@venue.example.com",
        "1 of 5",
        "Riley Moss",
        "second@example.com",
        "Added December 4, 2026",
      ],
      buttons: ["Remove Linen album, $275", "Turn into a booking", "Add a session", "Send sign-in link", "Change", "Remove", "Remove planner@venue.example.com"],
      boxes: ["How they'll pay", "Label / venue name", "Address", "Notes"],
    }));
    // One to turn it into a booking, one to add a session to it.
    const names = page.locator("#booking").getByLabel("Booking name");
    await expect(names).toHaveCount(2);
    for (const box of await names.all()) await expect(box).toBeVisible();

    const [left, booking, people, danger] = [form(page), page.locator("#booking"), heading(page, "Second photographer access"), heading(page, "Danger zone")];
    expect((await at(booking)).x).toBeGreaterThan((await at(left)).right);
    expect((await at(booking)).y).toBeGreaterThan((await at(people)).bottom);
    expect((await at(danger)).y).toBeGreaterThan(Math.max((await at(left)).bottom, (await at(booking)).bottom));

    await page.setViewportSize(PHONE);
    await inOrder(page, ["Activity", "About this project", "Add-ons", "Booking", "Who gets the emails", "Second photographer access", "Danger zone"]);
    expect((await at(heading(page, "Activity"))).y).toBeGreaterThan((await at(left)).bottom);
  });

  test("Details, on a booking: everything that was on it is there, with the booking across the page under both columns, and right after the form on a phone", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const b = await fullBooking(adminRequest, "wide");
    await page.goto(tabOf(b.wedding.id, "details"));
    const booking = page.locator("#booking");
    await expectHolds(page, and(DETAILS, {
      says: [
        "How they’ll pay is set for the whole booking, under Contract and payments.",
        "The client sees this name in their portal.",
        "Only you see these.",
        "Sessions",
        `No session in ${b.label} has Platinum now.`,
        "Contract and payments",
        "The client sees these at the top of their booking page as soon as you save. Nothing is emailed.",
        "Contract",
        "Square's contract for the whole booking.",
        "Payments",
        "$1,200",
        "$2,400",
        /^Paid November 30, 2026/,
        /^Due May 11, 2027/,
        "Add a payment",
        "Plan",
        "Taken off the total. Leave out anything listed as a payment above.",
        "Only you see this.",
        "Balance: $2,400.",
        "The payments add up to the total after the credit.",
        "On the sessions",
        "Who’s on it",
        `Client: ${b.wedding.name} · ${b.wedding.email}`,
        "Add projects",
        "Join another booking",
      ],
      buttons: [
        "Save name",
        "Save notes",
        `Take out ${b.engagement.session}`,
        `Take out ${b.wedding.session}`,
        "Save contract",
        "Remove the contract",
        "Mark unpaid Retainer",
        "Mark paid Balance",
        "Edit Balance",
        "Remove Balance",
        "Add payment",
        "Save plan",
        "Save for every session",
        `Move as a payment Travel to Leesburg from ${b.wedding.session}`,
        "Add a session",
        `Add to ${b.label}`,
        `Join it into ${b.label}`,
      ],
      links: [b.engagement.session, b.wedding.session, "Open the invoice Retainer", "Travel to Leesburg"],
      boxes: ["Booking name *", "Contract link", "How it's paid", "Package (optional)", "Total (optional)", "Credit (optional)", "What the credit is for (optional)", "How they’ll pay", "Starts at *", "Their other booking"],
    }));

    // Under both columns, as wide as the two of them.
    const left = await at(form(page));
    const [activity, second, wide] = [await at(heading(page, "Activity")), await at(page.getByRole("button", { name: "Grant access" })), await at(booking)];
    expect(wide.x).toBe(left.x);
    expect(wide.right).toBeGreaterThan(second.right);
    expect(wide.width).toBeGreaterThan(left.width + 200);
    expect(activity.x).toBeGreaterThan(left.right);
    expect(wide.y).toBeGreaterThan(Math.max(left.bottom, second.bottom));
    // Its name and notes first, then the sessions beside the contract and
    // payments.
    const [name, notes] = [await at(booking.getByLabel("Booking name")), await at(booking.getByLabel("Notes"))];
    expect(notes.x).toBeGreaterThan(name.right);
    const [sessions, money] = [await at(heading(page, "Sessions")), await at(heading(page, "Contract and payments"))];
    expect(money.x).toBeGreaterThan(sessions.right);
    expect(Math.abs(money.y - sessions.y)).toBeLessThanOrEqual(1);
    expect(sessions.y).toBeGreaterThan(notes.bottom);
    expect((await at(heading(page, "Danger zone"))).y).toBeGreaterThan(wide.bottom);
    // The keyboard goes on to the right column before the booking under both,
    // the order on screen and not the page's own.
    await page.getByRole("button", { name: "Save changes" }).focus();
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Add a note (private)")).toBeFocused();

    await page.setViewportSize(PHONE);
    await inOrder(page, ["Booking", "Sessions", "Contract and payments", "Who’s on it", "Add a session", "Activity", "About this project", "Add-ons", "Who gets the emails", "Second photographer access", "Danger zone"]);
    expect((await at(heading(page, "Booking"))).y).toBeGreaterThan((await at(form(page))).bottom);
  });

  test("a booking made on the tab moves its part of the page with its line in view, and what was typed elsewhere stays", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await newProject(adminRequest, "Tabs made", { eventDate: freeDay() });
    await patchProject(p.id, { status: "booked" });
    await page.goto(tabOf(p.id, "details"));
    await editor(page, "Plan summary");
    const booking = page.locator("#booking");
    await page.getByLabel("Guest count").fill("85");
    await page.getByLabel("Add a note (private)").fill("Ask about the barn");
    await page.getByLabel("Add a second photographer").fill("second@example.com");
    const name = booking.locator("#booking-make-name");
    await name.fill("The Tabs booking");
    await booking.getByRole("button", { name: "Turn into a booking" }).click();
    await expect(booking.locator("#booking-name")).toHaveValue("The Tabs booking");
    await expect(booking.getByRole("status").filter({ hasText: "Saved." })).toBeInViewport();
    await expect(page.getByLabel("Guest count")).toHaveValue("85");
    await expect(page.getByLabel("Add a note (private)")).toHaveValue("Ask about the barn");
    await expect(page.getByLabel("Add a second photographer")).toHaveValue("second@example.com");
    expect((await at(booking)).x).toBe((await at(form(page))).x);

    // Taken apart again, it goes back to its card and says so there.
    page.once("dialog", (d) => void d.accept());
    await booking.getByRole("button", { name: /^Take out / }).click();
    await expect(booking.getByText("Not part of a booking.")).toBeVisible();
    await expect(booking.getByRole("status").filter({ hasText: /^Taken out\./ })).toBeInViewport();
    await expect(page.getByLabel("Guest count")).toHaveValue("85");
  });

  test("every way into a tab lands with its heading in view, under the header", async ({ adminRequest, adminPage: page }) => {
    test.slow();
    const b = await fullBooking(adminRequest, "jumps");
    const project = `/admin/projects/${b.wedding.id}`;
    for (const size of [{ width: 1280, height: 900 }, PHONE]) {
      await page.setViewportSize(size);
      await page.goto(tabOf(b.wedding.id, "links"));
      await page.getByRole("link", { name: "Open contract and payments" }).click();
      await expect(page).toHaveURL(/#booking-money$/);
      await expectLandsUnderMenu(page, heading(page, "Contract and payments"), `payments at ${size.width}`);
      await page.goto(project);
      await page.getByRole("link", { name: `Booking: ${b.label}` }).click();
      await expect(page).toHaveURL(/#booking$/);
      await expectLandsUnderMenu(page, heading(page, "Booking"), `the booking at ${size.width}`);
      await page.goto(tabOf(b.wedding.id, "call"));
      await page.getByRole("link", { name: "Write email", exact: true }).click();
      await expectLandsUnderMenu(page, page.getByRole("button", { name: "Write email", exact: true }), `Compose at ${size.width}`);
      await expect(page.locator("#compose-panel")).toBeVisible();
      // From an email, with the page loaded at the address.
      for (const [address, place] of [
        [`${project}?tab=details#booking`, heading(page, "Booking")],
        [`${project}?tab=details#booking-money`, heading(page, "Contract and payments")],
        [`${project}?tab=details#plan-summary`, page.locator("#a-plan-label")],
        [`${project}?tab=messages#compose`, page.getByRole("button", { name: "Write email", exact: true })],
      ] as const) {
        await page.goto("about:blank");
        await page.goto(address);
        await expectLandsUnderMenu(page, place, `${address} at ${size.width}`);
      }
    }
  });

  test("the tabs fit a phone, a small one and large text, pass the scan with their colors, and have one gold edge at most", async ({
    adminRequest,
    adminPage: page,
  }) => {
    test.setTimeout(300_000);
    const p = await fullProject(adminRequest, "a tab scanned with quite a long name for its couple");
    const long = "Ceremony_and_Reception_Floor_Plan_FINAL_with_the_tent_moved_to_the_other_side.pdf";
    const added = await adminRequest.post("/api/admin/update", {
      data: { id: p.id, addDocument: { type: "timeline", label: long, url: "https://links.example.com/long" } },
    });
    expect(added.status()).toBe(200);
    const b = await fullBooking(adminRequest, "scanned with quite a long name");
    const compose = `/admin/projects/${p.id}?compose=inquiry-reply#compose`;
    for (const path of [
      ...["call", "messages", "links", "details"].map((tab) => tabOf(p.id, tab)),
      compose,
      ...["messages", "links", "details"].map((tab) => tabOf(b.wedding.id, tab)),
    ]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      if (path === compose || path.endsWith("details")) await editor(page, path === compose ? "Email body" : "Plan summary");
      expect.soft(await goldEdged(page), path).toEqual([expect.stringMatching(/^Next step /)]);
      await expectReads(page, path);
    }
  });
});

// ── The Content and Links pages ──

const CONTENT = {
  "/admin/content?service=weddings": {
    says: [
      "Content",
      /^What you say to clients: the call guides, the emails and the collections\./,
      /^Each guide reads as it does on a project’s Call tab/,
      "Weddings projects use the couples guide.",
      "Before the call",
      "Get to know the couple",
      "Ask",
      "How did you two meet? How long have you been together?",
      "Investment and expectations",
      "Position yourself",
      "Close and next steps",
      "After the call",
    ],
    links: ["Call guides", "Emails", "Collections", "Website copy"],
    boxes: ["Guide for"],
  },
  "/admin/content?tab=emails": {
    says: [
      "What drafts learn from",
      /^(Each draft reads up to three of your emails|Drafts aren't using your emails)/,
      "Add one of your emails",
      /^Every email template, grouped by stage, as Compose starts it\./,
      "Inquiry reply",
      "Subject",
      "Body",
    ],
    buttons: ["Learn from my emails", "Check it"],
    boxes: ["An email you sent a client", "What kind of email it is *"],
  },
  "/admin/content?tab=collections": {
    says: [
      /^Each service’s collections as the site lists them, with the booking terms set in Studio\./,
      "Weddings",
      "Hidden on the site",
      "Most popular",
      "$3,700",
      "Bundles",
      "Add-ons",
      "Retainer",
      "Date hold",
      "Gallery turnaround",
      "Film turnaround",
      "No sample gallery in Studio yet.",
    ],
  },
  "/admin/content?tab=copy": {
    says: [
      "Journal posts and page copy",
      /^Give it a topic for a new journal post, start one from a project you.ve finished, or pick a page to tighten or rewrite/,
      "Portfolio image alt text",
      /^Describe gallery photos for screen readers and search\./,
    ],
    buttons: ["Polish copy"],
    boxes: ["What to draft", "What to do", "Angle / emphasis (optional)", "Gallery"],
  },
  "/admin/links": {
    says: [
      "What you share with clients, the tools you work in, and the services the site runs on.",
      "Links you share",
      /^Copy one into an email or a message\./,
      "Booking calls",
      "The Square booking links. A client picks a time from these.",
      "Reviews",
      "Where a happy client leaves a review.",
      "Client galleries",
      "Where clients sign in to see their galleries.",
      "Sample galleries",
      "A full gallery per service, to send with a quote.",
      /^Not set in Studio yet: /,
      "How to pay",
      "What a client sees in their portal for the payment method on their project.",
      "Tools you use",
      "Where the work happens day to day.",
      "Contracts, invoices, payments and the booking calls.",
      "The studio inbox. Mail to the studio address forwards here.",
      "Site services",
      "The dashboards behind the site, and whether each is set up.",
      "Hosting",
      "Email and texts",
      "Monitoring and code",
      "Search and security",
      "Configured",
      "Not set",
    ],
    buttons: ["Copy Google review link", "Copy Pic-Time client login", "Copy Zelle"],
    links: ["Studio", "Google review link", "Pic-Time client login", "Square dashboard", "Pic-Time", "Gmail", "Vercel dashboard", "Sanity Studio", "Resend", "Sentry"],
  },
} satisfies Record<string, Held>;

test("Content and Links: everything that was on each page is there", async ({ adminPage: page }) => {
  for (const [path, held] of Object.entries(CONTENT)) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await test.step(path, () => expectHolds(page, held));
  }
});

test("a collection left out of its service's groups stands under a name of its own, as on the site's page", async () => {
  const drawn = async (packages: object[]) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--import", "tsx", "tests/e2e/support/render-hub-collections.tsx", JSON.stringify({ slug: "wedding-films", packages })],
      { timeout: 30_000 },
    );
    return [...stdout.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(([, inside]) => inside.replace(/<[^>]*>/g, ""));
  };
  const pkg = (name: string, group: string | null) => ({ name, group, price: "$100", inclusions: ["One hour"] });
  const grouped = await drawn([pkg("One", "Solo"), pkg("Two", null)]);
  expect(grouped.indexOf("Other")).toBeGreaterThan(grouped.indexOf("Solo"));
  expect(await drawn([pkg("One", null), pkg("Two", null)])).not.toContain("Other");
});

test("Content and Links stand at the page's own left edge, one readable column on Content and two lists on Links", async ({ adminPage: page }) => {
  for (const path of Object.keys(CONTENT)) {
    await page.goto(path);
    const h1 = await at(page.getByRole("heading", { level: 1 }));
    const name = await at(page.getByRole("banner").getByRole("link", { name: "Julian Perez Photography" }));
    expect(Math.abs(h1.x - name.x), path).toBeLessThanOrEqual(1);
  }
  await page.goto("/admin/content?tab=collections");
  await main(page).locator("summary").first().click();
  const cards = main(page).locator("[data-price]").filter({ visible: true });
  const [one, two, three] = [await at(cards.nth(0)), await at(cards.nth(1)), await at(cards.nth(2))];
  // Two of the site's cards across, their prices level.
  expect(two.x).toBeGreaterThan(one.right);
  expect(two.y).toBe(one.y);
  expect(three.x).toBe(one.x);
  expect((await at(main(page).locator("details").first())).width).toBeLessThanOrEqual(870);
  // The four tabs stand on one row, on a phone too.
  await page.setViewportSize(PHONE);
  const row = page.getByRole("navigation", { name: "Content" });
  const tabs = await row.getByRole("link").all();
  expect(new Set(await Promise.all(tabs.map(async (t) => Math.round((await at(t)).y)))).size).toBe(1);
  // All of them show whole, with the last one open too. On a small phone the row
  // scrolls, as far as the open one.
  await page.goto("/admin/content?tab=copy");
  expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 320, height: PHONE.height });
  await page.reload();
  const open = row.getByRole("link", { name: "Website copy" });
  // A scroll stops at a whole pixel, and a word doesn't end at one.
  await expect(open).toBeInViewport({ ratio: 0.99 });
  // And back again for the first one, which that left cut off.
  const guides = row.getByRole("link").first();
  await guides.click();
  await expect(guides).toHaveAttribute("aria-current", "page");
  await expect.poll(() => row.evaluate((el) => el.querySelector("a")!.getBoundingClientRect().left - el.getBoundingClientRect().left)).toBeGreaterThanOrEqual(-1);

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/admin/links");
  const [share, tools, site] = [await at(heading(page, "Links you share")), await at(heading(page, "Tools you use")), await at(heading(page, "Site services"))];
  expect(tools.x).toBeGreaterThan(share.right);
  expect(Math.abs(tools.y - share.y)).toBeLessThanOrEqual(1);
  expect(site.x).toBe(share.x);
  await page.setViewportSize(PHONE);
  expect((await at(heading(page, "Tools you use"))).y).toBeGreaterThan((await at(page.getByRole("button", { name: "Copy Google review link" }))).bottom);
});

test("Content and Links fit a phone, a small one and large text, and pass the scan with their colors", async ({ adminPage: page }) => {
  test.setTimeout(240_000);
  for (const path of Object.keys(CONTENT)) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect.soft(await goldEdged(page), path).toEqual([]);
    await expectReads(page, path);
  }
});
