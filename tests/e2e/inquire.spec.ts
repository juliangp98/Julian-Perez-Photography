import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect, hasTestStore, type FakeCall } from "./support/fixtures";
import { formKeyFor } from "./support/auth-secret";
import { bccOf, ccOf, toOf } from "./support/inbound";
import { opened, openRow, rowOn, threadStatus } from "./support/thread";
import { newBooking } from "./support/bookings";
import { dateBox } from "./support/calendar";
import {
  freeDay,
  newProject,
  patchProject,
  readMessage,
  readMessages,
  readProject,
  stampedAddress,
  testStore,
} from "./support/test-store";
import { PHONE } from "./support/phone";
import { expectThankYouInView } from "./support/thank-you";

const OWNER = "owner@example.com"; // INQUIRY_TO in playwright.config.ts
const OWNER_PHONE = "+15555550199"; // INQUIRY_SMS_TO in playwright.config.ts
const ownerAlert = (calls: FakeCall[]) =>
  calls.filter((c) => c.path === "/emails" && toOf(c).includes(OWNER)).at(-1);
const ownerText = (calls: FakeCall[]) => calls.filter((c) => c.body?.To === OWNER_PHONE).at(-1);
// When each side last wrote, as the Today list reads it.
const lastContact = async (projectId: string) => {
  const { data } = await testStore()!
    .from("client_last_contact")
    .select("last_in_at, last_held_at")
    .eq("project_id", projectId)
    .maybeSingle();
  return { last_in_at: data?.last_in_at ?? null, last_held_at: data?.last_held_at ?? null };
};

// Submits the public inquiry form and asserts the success screen. The emails
// it sends go to the fake Resend (see playwright.config.ts).
test("inquiry form: fill required fields and submit → success screen", async ({
  page,
}) => {
  // Route all browser requests through a unique forwarded-for IP so
  // this test gets its own rate-limit bucket, isolated from other
  // tests that hit /api/inquire.
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "10.99.3.1" });
  await page.goto("/inquire");

  await page.getByLabel("Name").fill("E2E Test User");
  await page.getByLabel("Email").fill("e2e@example.com");
  await page.getByLabel("Service").selectOption({ index: 1 });
  await page
    .getByLabel("Tell me about your vision")
    .fill("Automated test submission — please ignore.");

  await page.getByRole("button", { name: "Send to Julian" }).click();

  // 30s (not 10s): the first POST to `/api/inquire` in a Playwright run
  // triggers Turbopack's cold JIT compile of the route, which regularly
  // takes ~9-10s before the handler even executes. A 10s assertion
  // timeout races that compile step and flakes on first-start runs.
  // 30s matches `actionTimeout` in `playwright.config.ts` and leaves
  // headroom inside the test's 60s overall budget.
  await expect(page.getByRole("heading", { name: "Thank you." })).toBeVisible({
    timeout: 30_000,
  });
});

// At phone size the form is far longer than the thank-you that takes its
// place. A confirmation the client's inbox refuses doesn't hold it back; an
// alert that never reaches Julian does, and the form stays with the error.
test("inquiry form: at phone size the thank-you comes into view with the focus, even when the confirmation fails; when Julian's alert fails the form says so instead", async ({
  page,
  fakes,
}) => {
  test.slow();
  await page.setViewportSize(PHONE);
  await page.goto("/inquire");
  const send = async (email: string) => {
    await page.getByLabel("Name").fill("E2E Phone Inquiry");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Service").selectOption({ index: 1 });
    await page.getByLabel("Tell me about your vision").fill("E2E: a session by the water.");
    await page.getByRole("button", { name: "Send to Julian" }).click();
  };

  // Every try of the alert fails.
  await fakes.script({ emailFailures: 3 });
  await send(stampedAddress("phone inquiry"));
  await expect(page.getByText(/Could not send right now\./)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Thank you." })).toHaveCount(0);

  await fakes.script({ emailFailures: 0 });
  const refused = stampedAddress("phone inquiry", "fail.test");
  await send(refused);
  await expect(page.getByRole("heading", { name: "Thank you." })).toBeVisible({ timeout: 30_000 });
  await expectThankYouInView(page);
  const confirmation = (await fakes.calls("resend")).find((c) => c.path === "/emails" && toOf(c).includes(refused));
  expect(confirmation?.status).toBeGreaterThanOrEqual(400);
});

// The writing help on an inquiry field: its notes start from what's typed,
// and the draft goes back into the plain text box as text, its paragraphs as
// blank lines and its address as written, with no tags.
test("inquiry form: Help me write this, Draft this and Use this put the draft in the text box as plain text", async ({
  page,
}) => {
  const draft = "We'd love a spring wedding at the barn.\n\nThe venue map is at https://maps.example.com/barn if it helps.";
  // The draft is made up here, since only what the field does with it matters.
  await page.route("**/api/assist/draft", (route) => route.fulfill({ json: { draft } }));
  await page.goto("/inquire");
  const field = page.getByLabel("Tell me about your vision");
  await field.fill("spring wedding, barn");

  await page.getByRole("button", { name: "Help me write this" }).click();
  await expect(page.getByLabel("Your rough notes")).toHaveValue("spring wedding, barn");
  await page.getByRole("button", { name: "Draft this" }).click();
  await page.getByRole("button", { name: "Use this" }).click();

  await expect(field).toHaveValue(draft);
  await expect(field).toHaveJSProperty("tagName", "TEXTAREA");
  await expect(page.getByRole("toolbar", { name: "Formatting" })).toHaveCount(0);
});

// A blank required field is caught client-side: the form points at the offending
// field with an inline message and never submits (no success screen, no POST).
test("inquiry form: a missing required field shows an inline error and blocks submit", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "10.99.3.2" });
  await page.goto("/inquire");

  // Everything except the email.
  await page.getByLabel("Name").fill("E2E Test User");
  await page.getByLabel("Service").selectOption({ index: 1 });
  await page
    .getByLabel("Tell me about your vision")
    .fill("Automated test submission — please ignore.");

  await page.getByRole("button", { name: "Send to Julian" }).click();

  // Field-level error surfaces and the email field is flagged for assistive tech.
  await expect(
    page.getByText("Please enter your email address."),
  ).toBeVisible();
  await expect(page.getByLabel("Email")).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  // Validation blocked the submit — the success screen never appears.
  await expect(page.getByRole("heading", { name: "Thank you." })).toHaveCount(
    0,
  );
});

// The shared field primitives auto-format on the public inquiry form.
test("inquiry form: phone / budget / date auto-format and a bad email flags", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "10.99.3.3" });
  await page.goto("/inquire");

  const phone = page.getByLabel("Phone");
  await phone.fill("7035551234");
  await expect(phone).toHaveValue("(703) 555-1234");

  const date = dateBox(page, "Event date (if known)");
  await date.fill("06152027");
  await expect(date).toHaveValue("06/15/2027");

  const budget = page.getByLabel("Budget");
  await budget.fill("2500");
  await budget.blur();
  await expect(budget).toHaveValue("$2,500");
  // Anything that isn't an amount alone stays as typed.
  for (const said of ["around 3000", "Not sure", "2500 to 3500"]) {
    await budget.fill(said);
    await budget.blur();
    await expect(budget).toHaveValue(said);
  }

  const email = page.getByLabel("Email");
  await email.fill("not-an-email");
  await email.blur();
  await expect(
    page.getByText("Please enter a valid email address."),
  ).toBeVisible();
});

// Two edge colors in one class string go by the order Tailwind writes them in,
// and the plain one wins, so a wrong box would look like any other.
test("inquiry form: a wrong box has a red edge and keeps it while it's typed in", async ({ page }) => {
  await page.goto("/inquire");
  const email = page.getByLabel("Email");
  const edge = (name: string) =>
    page.evaluate((className) => {
      const swatch = document.body.appendChild(document.createElement("p"));
      swatch.className = className;
      const { borderTopColor } = getComputedStyle(swatch);
      swatch.remove();
      return borderTopColor;
    }, name);
  const plain = await edge("border-field");
  const wrong = await edge("border-danger");
  await expect(email).toHaveCSS("border-top-color", plain);

  // What's typed before the page runs its scripts isn't checked.
  await expect(async () => {
    await email.fill("not-an-email");
    await email.blur();
    await expect(email).toHaveAttribute("aria-invalid", "true", { timeout: 1_000 });
  }).toPass();
  await expect(email).toHaveCSS("border-top-color", wrong);
  await email.focus();
  await email.pressSequentially("@");
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await expect(email).toHaveCSS("border-top-color", wrong);

  await email.fill("e2e@example.com");
  await email.blur();
  await expect(email).toHaveCSS("border-top-color", plain);
});

// What the form keeps, says and sends when things don't go to plan. The
// route's answers are made up in the browser: what the route itself does is
// further down.
test.describe("the inquiry form's sends", () => {
  const NO_ANSWER =
    "I couldn't tell whether that went through. Check your connection and send it again. It won't reach me twice. Your answers are still here.";
  const STILL_SENDING = "Still sending. This can take a minute.";
  const SLOW =
    "This is taking longer than usual, and your message may already be with me. If you don't get a confirmation email in a few minutes, send it again. Your answers are still here.";
  const HALF_DATE = "Enter the full date, like 06/07/2027, or leave it blank.";
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const VISION = "E2E: a morning by the river.";

  const vision = (page: Page) => page.getByLabel("Tell me about your vision");
  const date = (page: Page) => dateBox(page, "Event date (if known)");
  const alertOf = (page: Page, words: string) => page.getByRole("alert").filter({ hasText: words });
  const thanks = (page: Page) => page.getByRole("heading", { name: "Thank you." });
  const press = (page: Page) => page.getByRole("button", { name: "Send to Julian" }).click();
  const kept = (page: Page) => page.evaluate(() => JSON.stringify({ ...window.sessionStorage }));

  async function fillIn(page: Page, { email = "avery.lane@example.com" } = {}) {
    await page.getByLabel("Name").fill("Avery Lane");
    if (email) await page.getByLabel("Email").fill(email);
    await page.getByLabel("Service").selectOption("maternity");
    await vision(page).fill(VISION);
  }

  // Answers /api/inquire for as long as the page is open, and keeps each
  // post. "none" drops the connection, "never" leaves it waiting.
  async function answering(page: Page, first: "ok" | "none" | "never") {
    const route = { answer: first, posts: [] as Record<string, unknown>[] };
    await page.route("**/api/inquire", async (r) => {
      route.posts.push(r.request().postDataJSON());
      if (route.answer === "ok") await r.fulfill({ json: { ok: true } });
      if (route.answer === "none") await r.abort();
    });
    return route;
  }

  test("a send that gets no answer says so in its own words, with the focus, and keeps everything; the same words go again under the same id, through a reload too, and changed ones under a new id", async ({
    page,
  }) => {
    const route = await answering(page, "none");
    await page.goto("/inquire");
    await fillIn(page);
    await press(page);
    await expect(alertOf(page, NO_ANSWER)).toBeFocused();
    await expect(page.getByText(/Failed to fetch|NetworkError|Load failed/)).toHaveCount(0);
    await expect(page.getByLabel("Name")).toHaveValue("Avery Lane");
    await expect(page.getByLabel("Service")).toHaveValue("maternity");
    await expect(vision(page)).toHaveValue(VISION);

    // Loaded again, the tab still has what was typed.
    await page.reload();
    await expect(vision(page)).toHaveValue(VISION);
    await expect(page.getByLabel("Email")).toHaveValue("avery.lane@example.com");
    await press(page);
    await expect(alertOf(page, NO_ANSWER)).toBeFocused();

    await vision(page).fill(`${VISION} With the dog.`);
    route.answer = "ok";
    await press(page);
    await expect(thanks(page)).toBeVisible();

    const ids = route.posts.map((post) => String(post.sendId));
    expect(ids).toHaveLength(3);
    for (const id of ids) expect(id).toMatch(UUID);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
    // Sent, so the tab keeps none of it.
    expect(await kept(page)).not.toContain("Avery");
    await page.goto("/inquire");
    await expect(page.getByRole("button", { name: "Send to Julian" })).toBeVisible();
    await expect(vision(page)).toHaveValue("");
  });

  test("a send that's slow says it's still going after 10 seconds and gives up after 75, with the button back", async ({
    page,
  }) => {
    await page.clock.install();
    const route = await answering(page, "never");
    await page.goto("/inquire");
    await fillIn(page);
    await press(page);
    await expect(page.getByRole("button", { name: "Sending…" })).toBeDisabled();
    await expect(page.getByText(STILL_SENDING)).toHaveCount(0);
    await expect.poll(() => route.posts.length).toBe(1);
    await page.clock.fastForward(11_000);
    await expect(page.getByText(STILL_SENDING)).toBeVisible();
    await page.clock.fastForward(65_000);
    await expect(alertOf(page, SLOW)).toBeFocused();
    await expect(page.getByText(STILL_SENDING)).toHaveCount(0);
    await expect(vision(page)).toHaveValue(VISION);

    route.answer = "ok";
    await press(page);
    await expect(thanks(page)).toBeVisible();
    expect(route.posts[1].sendId).toBe(route.posts[0].sendId);
  });

  test("with the browser's storage blocked the form still sends, and sends again under the same id", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, "sessionStorage", {
        get() {
          throw new DOMException("The operation is insecure.", "SecurityError");
        },
      });
    });
    const route = await answering(page, "none");
    await page.goto("/inquire");
    await fillIn(page);
    await press(page);
    await expect(alertOf(page, NO_ANSWER)).toBeFocused();
    route.answer = "ok";
    await press(page);
    await expect(thanks(page)).toBeVisible();
    expect(route.posts[1].sendId).toBe(route.posts[0].sendId);
  });

  test("a message typed before a bundle's button is still there after it, with the bundle; one that's removed stays removed", async ({
    page,
  }) => {
    const LINK = "/inquire?service=maternity&bundle=maternity-newborn";
    const asking = page.getByText(/^You're asking about /);
    const route = await answering(page, "ok");
    await page.goto("/inquire");
    await page.getByLabel("Service").selectOption("weddings");
    await vision(page).fill(VISION);

    await page.goto("/services/maternity");
    await page.getByRole("link", { name: "Ask about this bundle: Maternity + Newborn", exact: true }).click();
    await expect(page).toHaveURL(LINK);
    await expect(asking).toBeVisible();
    await expect(page.getByLabel("Service")).toHaveValue("maternity");
    await expect(vision(page)).toHaveValue(VISION);

    await page.getByRole("button", { name: "Remove Maternity + Newborn", exact: true }).click();
    await expect(asking).toHaveCount(0);
    await page.reload();
    await expect(vision(page)).toHaveValue(VISION);
    await expect(asking).toHaveCount(0);

    // Another bundle's link is another choice.
    await page.goto("/inquire?service=newborn&bundle=first-year");
    await expect(asking).toBeVisible();
    await expect(vision(page)).toHaveValue(VISION);
    await page.getByLabel("Name").fill("Avery Lane");
    await page.getByLabel("Email").fill("avery.lane@example.com");
    await press(page);
    await expect(thanks(page)).toBeVisible();
    expect(route.posts).toEqual([expect.objectContaining({ service: "newborn", bundle: "first-year", message: VISION })]);
  });

  test("another link wins with its service and its bundle together, even one that shares either with the link before it", async ({ page }) => {
    const asking = page.getByText(/^You're asking about /);
    const service = page.getByLabel("Service");
    const about = (from: string) => `/inquire?service=${from}&bundle=maternity-newborn`;
    // Opens a link, and waits for what the tab kept to be back.
    const open = async (link: string) => {
      await page.goto(link);
      await expect(vision(page)).toHaveValue(VISION);
    };

    // A service's link, its service changed by hand, then a bundle's link that
    // names the first service again.
    await page.goto("/inquire?service=maternity");
    await vision(page).fill(VISION);
    await service.selectOption("family-portraits");
    await open("/inquire?service=maternity");
    await expect(service).toHaveValue("family-portraits");
    await open(about("maternity"));
    await expect(service).toHaveValue("maternity");
    await expect(asking).toBeVisible();

    // The bundle removed stays so on the same link, also after a visit with
    // no link, until another of its services' links asks about it.
    await page.getByRole("button", { name: "Remove Maternity + Newborn", exact: true }).click();
    await expect(asking).toHaveCount(0);
    await open("/inquire");
    await open(about("maternity"));
    await expect(asking).toHaveCount(0);
    await open(about("newborn"));
    await expect(service).toHaveValue("newborn");
    await expect(asking).toBeVisible();
  });

  test("a link to a service hidden since asks about that one each time it's opened, and without the link it isn't offered", async ({ page }) => {
    const service = page.getByLabel("Service");
    const hidden = service.locator("option", { hasText: "Modeling" });
    const route = await answering(page, "ok");
    await page.goto("/inquire?service=modeling");
    await expect(service).toHaveValue("modeling");
    await expect(service.locator("option:checked")).toHaveText("Modeling");
    await vision(page).fill(VISION);
    await expect.poll(() => kept(page)).toContain(VISION);

    // Nothing takes its place on the plain page.
    await page.goto("/inquire");
    await expect(vision(page)).toHaveValue(VISION);
    await expect(service).toHaveValue("");
    await expect(hidden).toHaveCount(0);

    await page.goto("/inquire?service=modeling");
    await expect(vision(page)).toHaveValue(VISION);
    await expect(service).toHaveValue("modeling");
    await page.getByLabel("Name").fill("Avery Lane");
    await page.getByLabel("Email").fill("avery.lane@example.com");
    await press(page);
    await expect(thanks(page)).toBeVisible();
    expect(route.posts).toEqual([expect.objectContaining({ service: "modeling", message: VISION })]);
  });

  test("a link to a service nobody has chooses none, and Send asks for one", async ({ page }) => {
    const service = page.getByLabel("Service");
    const route = await answering(page, "ok");
    await page.goto("/inquire?service=nothing-real");
    await page.getByLabel("Name").fill("Avery Lane");
    await page.getByLabel("Email").fill("avery.lane@example.com");
    await vision(page).fill(VISION);
    await expect.poll(() => kept(page)).toContain(VISION);
    await expect(service).toHaveValue("");
    await press(page);
    await expect(page.getByText("Please choose a service.")).toBeVisible();
    await expect(service).toBeFocused();
    expect(route.posts).toEqual([]);
  });

  test("a budget or a phone number sent with Enter, before its box is left, goes as the box leaves it, and again under the same id", async ({
    page,
  }) => {
    const route = await answering(page, "none");
    await page.goto("/inquire");
    await fillIn(page);
    for (const [label, typed, tidy] of [
      ["Budget", "3000", "$3,000"],
      ["Phone", "7035550177 ", "(703) 555-0177"],
    ]) {
      const box = page.getByLabel(label);
      await box.pressSequentially(typed);
      await box.press("Enter");
      await expect(alertOf(page, NO_ANSWER)).toBeFocused();
      // The error took the focus, so the box was left.
      await expect(box).toHaveValue(tidy);
      await press(page);
      await expect.poll(() => route.posts.length).toBe(2);
      await expect(alertOf(page, NO_ANSWER)).toBeFocused();
      const [first, again] = route.posts.splice(0);
      expect(first).toMatchObject({ [label.toLowerCase()]: tidy });
      expect(again).toEqual(first);
    }
  });

  test("a project's link brings its own name and email over what was kept, keeps a correction on a reload, and never keeps its key", async ({
    page,
  }) => {
    // No such project, so its older link's own fields fill the form.
    const project = "00000000-0000-4000-8000-0000000000b2";
    const link = (email: string) =>
      `/inquire?${new URLSearchParams({ project, key: "not-the-key", fullName: "Avery Lane", email })}`;
    await page.goto(link("avery.lane@example.com"));
    const email = page.getByLabel("Email");
    await expect(email).toHaveValue("avery.lane@example.com");
    await email.fill("avery.home@example.com");
    await vision(page).fill(VISION);
    await expect.poll(() => kept(page)).toContain(VISION);
    expect(await kept(page)).not.toContain("not-the-key");
    expect(await kept(page)).not.toContain("hp_company");

    await page.reload();
    await expect(email).toHaveValue("avery.home@example.com");
    // The project's address has changed since: the link's wins.
    await page.goto(link("avery.new@example.com"));
    await expect(email).toHaveValue("avery.new@example.com");
    await expect(vision(page)).toHaveValue(VISION);
    // It's kept for that project alone.
    await page.goto("/inquire");
    await expect(page.getByRole("button", { name: "Send to Julian" })).toBeVisible();
    await expect(vision(page)).toHaveValue("");
  });

  // The line under a box that was left moves the button below it. Pressed at
  // its top edge, it would be gone from under the pointer.
  test("what's wrong with a box shows once the press that left it ends, so the press isn't lost", async ({ page }) => {
    const route = await answering(page, "ok");
    const button = page.getByRole("button", { name: "Send to Julian" });
    const top = async () => Math.round((await button.boundingBox())!.y);
    const wrong = [
      { box: date(page), typed: "06/07", line: HALF_DATE },
      { box: page.getByLabel("Email"), typed: "avery.lane@", line: "Please enter a valid email address." },
      // A phone number that isn't one is said, and never stops the send.
      { box: page.getByLabel("Phone"), typed: "555", line: "Enter a 10-digit US number, or start with + for another country." },
    ];
    for (const { box, typed, line } of wrong) {
      await page.goto("/inquire");
      // The box last, and never left before: once it has been, it says what's
      // wrong as it's typed in.
      await fillIn(page, { email: typed.includes("@") ? "" : undefined });
      await box.fill(typed);
      await button.scrollIntoViewIfNeeded();
      const { x, y, width } = (await button.boundingBox())!;
      const before = await top();
      await page.mouse.move(x + width / 2, y + 3);
      await page.mouse.down();
      await expect(box).not.toBeFocused();
      await expect(page.getByText(line)).toHaveCount(0);
      expect(await top(), `${typed}: the button stays under the pointer`).toBe(before);
      await page.mouse.up();
      if (typed === "555") {
        await expect(thanks(page)).toBeVisible();
      } else {
        await expect(box).toBeFocused();
        await expect(box).toHaveAccessibleDescription(line);
      }
    }
    expect(route.posts).toHaveLength(1);

    // Left with the keyboard, there's no press to wait for.
    await page.goto("/inquire");
    await date(page).fill("06/07");
    await date(page).press("Tab");
    await expect(date(page)).toHaveAccessibleDescription(HALF_DATE);
  });

  test("a date half typed stops the send with the focus on its box, and 6/7/2027 goes as that day", async ({ page }) => {
    const route = await answering(page, "ok");
    await page.goto("/inquire");
    await fillIn(page);
    for (const half of ["06/07", "6/7/27"]) {
      await date(page).fill(half);
      await press(page);
      await expect(date(page)).toBeFocused();
      await expect(date(page)).toHaveAccessibleDescription(HALF_DATE);
    }
    expect(route.posts).toEqual([]);

    // Typed key by key, with its slashes. Backspace over one leaves it off.
    await date(page).fill("");
    await date(page).pressSequentially("12");
    await date(page).pressSequentially("2");
    await expect(date(page)).toHaveValue("12/2");
    await date(page).press("Backspace");
    await expect(date(page)).toHaveValue("12/");
    await date(page).press("Backspace");
    await expect(date(page)).toHaveValue("12");
    await date(page).fill("");
    await date(page).pressSequentially("6/7/2027");
    await expect(date(page)).toHaveValue("6/7/2027");
    await date(page).blur();
    await expect(date(page)).toHaveValue("06/07/2027");
    await press(page);
    await expect(thanks(page)).toBeVisible();
    expect(route.posts).toEqual([expect.objectContaining({ eventDate: "2027-06-07" })]);
  });

  test("a phone number that isn't whole is pointed out and still goes, and one with a country code goes as typed", async ({
    page,
  }) => {
    const LINE = "Enter a 10-digit US number, or start with + for another country.";
    const route = await answering(page, "none");
    await page.goto("/inquire");
    await fillIn(page);
    const phone = page.getByLabel("Phone");
    await phone.pressSequentially("+44 20 7946 0958");
    await phone.blur();
    await expect(phone).toHaveValue("+44 20 7946 0958");
    await expect(page.getByText(LINE)).toHaveCount(0);
    await press(page);
    await expect(alertOf(page, NO_ANSWER)).toBeFocused();

    await phone.fill("555-01");
    await phone.blur();
    await expect(phone).toHaveAccessibleDescription(LINE);
    route.answer = "ok";
    await press(page);
    await expect(thanks(page)).toBeVisible();
    expect(route.posts.map((post) => post.phone)).toEqual(["+44 20 7946 0958", "555-01"]);
  });

  test("a message over the limit is named and never sent, and the route's own refusal shows in its words", async ({ page }) => {
    const LONG = "Your answer to “Tell me about your vision” is too long. Keep it under 5,000 characters.";
    let posts = 0;
    await page.route("**/api/inquire", (r) => {
      posts += 1;
      return r.fulfill({ status: 429, json: { error: "Too many requests. Wait a moment and try again." } });
    });
    await page.goto("/inquire");
    await fillIn(page);
    await vision(page).fill("x".repeat(5_001));
    await press(page);
    await expect(vision(page)).toBeFocused();
    await expect(vision(page)).toHaveAccessibleDescription(LONG);
    expect(posts).toBe(0);
    await vision(page).fill("x".repeat(5_000));
    await press(page);
    await expect(alertOf(page, "Too many requests. Wait a moment and try again.")).toBeFocused();
    expect(posts).toBe(1);
  });
});

// The route's own part of a form sent more than once: the send id the form
// posts makes its alert, its confirmation and its texts go once, while changed
// words, or the project's link this time, always go. The stand-in's usual
// answer isn't an assessment, so these run with none.
test.describe("the inquiry route's sends", () => {
  const CONFIRMATION = "Thanks for your inquiry | Julian Perez Photography";
  const CLIENT_PHONE = "+17035550177";
  let sent = 0;
  // Each from its own address, so a rerun on a server still up stays under
  // the inquiry limit.
  const inquire = (request: APIRequestContext, data: Record<string, unknown>) =>
    request.post("/api/inquire", {
      headers: { "x-forwarded-for": `10.249.${Math.floor(Math.random() * 250)}.${1 + (++sent % 250)}` },
      data: { name: "Avery Lane", service: "newborn", phone: "(703) 555-0177", hp_company: "", ...data },
    });
  const taken = (calls: FakeCall[]) => calls.filter((c) => c.path === "/emails" && c.status === 200);
  const alerts = (calls: FakeCall[]) => taken(calls).filter((c) => toOf(c).includes(OWNER));
  const confirmations = (calls: FakeCall[], email: string) =>
    taken(calls).filter((c) => toOf(c).includes(email) && c.body?.subject === CONFIRMATION);
  // A repeat of a send answers the first one's id, so what went is told by
  // the ids.
  const went = (calls: FakeCall[]) => new Set(calls.map((c) => (c.response as { id: string }).id)).size;
  const textsTo = (calls: FakeCall[], to: string) => calls.filter((c) => c.body?.To === to);

  test("the same form sent twice is one alert, one confirmation and one text each, and the visitor hears the same", async ({
    keyless,
    fakes,
  }) => {
    const email = stampedAddress("inquire twice");
    const form = { email, message: "A morning at home with the baby.", sendId: crypto.randomUUID() };
    for (const time of ["once", "twice"]) {
      const res = await inquire(keyless, form);
      expect(res.status(), time).toBe(200);
      expect(await res.json(), time).toEqual({ ok: true });
    }
    const emails = await fakes.calls("resend");
    expect(went(alerts(emails))).toBe(1);
    expect(went(confirmations(emails, email))).toBe(1);
    const texts = await fakes.calls("twilio");
    expect(textsTo(texts, OWNER_PHONE)).toHaveLength(1);
    expect(textsTo(texts, CLIENT_PHONE)).toHaveLength(1);
  });

  test("one word changed is another alert and another confirmation, even under the same id; with no id every send goes", async ({
    keyless,
    fakes,
  }) => {
    const email = stampedAddress("inquire changed");
    const sendId = crypto.randomUUID();
    for (const message of ["A morning at home.", "An evening at home."]) {
      expect((await inquire(keyless, { email, message, sendId })).status()).toBe(200);
    }
    let emails = await fakes.calls("resend");
    expect(went(alerts(emails))).toBe(2);
    expect(went(confirmations(emails, email))).toBe(2);
    expect(String(ownerAlert(emails)?.body?.text)).toContain("An evening at home.");

    const other = stampedAddress("inquire no id");
    // An id that isn't one counts as none.
    for (const id of [undefined, "not-an-id"]) {
      expect((await inquire(keyless, { email: other, message: "Sent as it always was.", sendId: id })).status()).toBe(200);
    }
    emails = await fakes.calls("resend");
    expect(went(alerts(emails))).toBe(4);
  });

  test("a send whose alert couldn't go is sent again as one alert", async ({ keyless, fakes }) => {
    const email = stampedAddress("inquire alert failed");
    const form = { email, message: "A morning at home with the baby.", sendId: crypto.randomUUID() };
    // Every try of the alert fails.
    await fakes.script({ emailFailures: 3 });
    const failed = await inquire(keyless, form);
    expect(failed.status()).toBe(500);
    expect((await failed.json()).error).toMatch(/^Could not send right now\. Email \S+@\S+ directly\.$/);
    expect(await fakes.calls("twilio")).toEqual([]);

    expect((await inquire(keyless, form)).status()).toBe(200);
    const emails = await fakes.calls("resend");
    expect(went(alerts(emails))).toBe(1);
    expect(went(confirmations(emails, email))).toBe(1);
    expect(textsTo(await fakes.calls("twilio"), CLIENT_PHONE)).toHaveLength(1);
  });

  test("with the texts not answering, the alert and the confirmation go and the visitor hears it worked", async ({
    keyless,
    fakes,
  }) => {
    test.slow();
    const email = stampedAddress("inquire texts stuck");
    await fakes.script({ smsDelayMs: 20_000 });
    // A filled honeypot stops short of everything, so the route is compiled
    // before the clock starts.
    expect((await inquire(keyless, { email, message: "Bot.", hp_company: "Bot" })).status()).toBe(200);
    const from = Date.now();
    const res = await inquire(keyless, { email, message: "A morning at home.", sendId: crypto.randomUUID() });
    expect(res.status()).toBe(200);
    // Both texts are given up on together, 8 seconds after they started.
    expect(Date.now() - from).toBeLessThan(15_000);
    const emails = await fakes.calls("resend");
    expect(went(alerts(emails))).toBe(1);
    expect(went(confirmations(emails, email))).toBe(1);
    // Neither was tried again, since the first may still have gone.
    const texts = await fakes.calls("twilio");
    expect(textsTo(texts, OWNER_PHONE)).toHaveLength(1);
    expect(textsTo(texts, CLIENT_PHONE)).toHaveLength(1);
  });

  test("a number outside the US and Canada gets no text, and the inquiry goes through with it as typed", async ({
    keyless,
    fakes,
  }) => {
    const email = stampedAddress("inquire abroad");
    const phone = "+44 20 7946 0958";
    expect((await inquire(keyless, { email, message: "A morning at home.", phone })).status()).toBe(200);
    expect(String(ownerAlert(await fakes.calls("resend"))?.body?.text)).toContain(phone);
    expect((await fakes.calls("twilio")).map((c) => c.body?.To)).toEqual([OWNER_PHONE]);
  });

  test("a message over the limit → 400, naming its question", async ({ keyless, fakes }) => {
    const email = stampedAddress("inquire too long");
    const res = await inquire(keyless, { email, message: "a".repeat(5001) });
    expect(res.status()).toBe(400);
    expect((await res.json()).error).toBe(
      "Your answer to “Tell me about your vision” is too long. Keep it under 5,000 characters.",
    );
    expect(await fakes.calls("resend")).toEqual([]);
    expect((await inquire(keyless, { email, message: "a".repeat(5000) })).status()).toBe(200);
  });

  test("the same id and words without the project's link and then with it are two alerts, the first held and the second not", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
    const p = await newProject(adminRequest, "Inquire link later", { serviceType: "newborn" });
    await patchProject(p.id, { inquiry_message: "Our first note to you." });
    const form = { email: p.email, message: "Could we move to May?", sendId: crypto.randomUUID(), project: p.id };
    // Sent twice each way.
    for (const key of [undefined, undefined, formKeyFor(p.id), formKeyFor(p.id)]) {
      const res = await inquire(keyless, { ...form, key });
      expect(res.status()).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    }
    const kept = alerts(await fakes.calls("resend"));
    expect(went(kept)).toBe(2);
    const HELD = "This inquiry came without the project's link, so it's held for you only.";
    expect(String(kept[0].body?.text).startsWith(HELD)).toBe(true);
    expect(String(kept.at(-1)?.body?.text).startsWith(HELD)).toBe(false);
    // One message on the thread, received now.
    const rows = (await readMessages(p.id, "kind, status, body_text")).filter((m) => m.kind === "inquiry");
    expect(rows).toEqual([{ kind: "inquiry", status: "received", body_text: form.message }]);
  });
});

// A second inquiry from someone already on the books: on an open project it
// goes on the thread as the client writing (the project keeps its first
// message), when it comes with the project's link; after their project was
// archived or completed it starts a new one; a lost lead's project still
// takes it, held until the owner confirms it when it came without the link.
test.describe("a repeat inquiry", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  // Each from its own address, so a rerun on a server still up stays under
  // the inquiry limit.
  let sent = 0;
  const inquire = (request: APIRequestContext, email: string, message: string, link: { project?: string; key?: string } = {}) =>
    request.post("/api/inquire", {
      data: { name: "E2E Repeat", email, service: "newborn", message, ...link },
      headers: { "x-forwarded-for": `10.253.${Math.floor(Math.random() * 250)}.${++sent}` },
    });
  const projects = async (email: string) => {
    const { data } = await testStore()!
      .from("client_records")
      .select("id, status, inquiry_message")
      .eq("email", email)
      .order("created_at", { ascending: true });
    return (data ?? []) as { id: string; status: string; inquiry_message: string }[];
  };
  const inquiries = async (projectId: string) => {
    const { data } = await testStore()!
      .from("client_messages")
      .select("direction, kind, status, body_text, subject, from_addr")
      .eq("project_id", projectId)
      .eq("kind", "inquiry");
    return data ?? [];
  };

  test("with the project's link it lands on the open project's thread as the client writing", async ({ keyless, fakes }) => {
    const email = `e2e-repeat-${Date.now()}@example.com`;
    expect((await inquire(keyless, email, "First message.")).status()).toBe(200);
    const [p, ...rest] = await projects(email);
    expect(rest).toEqual([]);
    const link = { project: p.id, key: formKeyFor(p.id) };
    expect((await inquire(keyless, email, "Second message, with a question.", link)).status()).toBe(200);
    expect((await projects(email)).map((r) => r.id)).toEqual([p.id]);
    expect(p.inquiry_message).toBe("First message.");
    expect(await inquiries(p.id)).toEqual([
      {
        direction: "in",
        kind: "inquiry",
        status: "received",
        body_text: "Second message, with a question.",
        subject: "New inquiry: Newborn & First Year",
        from_addr: email,
      },
    ]);
    // It counts as the client writing last.
    expect((await lastContact(p.id)).last_in_at).toBeTruthy();
    // The first message again stores nothing new, and the repeat sent again
    // (a retry, a double click) is kept once.
    expect((await inquire(keyless, email, "First message.", link)).status()).toBe(200);
    expect((await inquire(keyless, email, "Second message, with a question.", link)).status()).toBe(200);
    expect(await inquiries(p.id)).toHaveLength(1);
    // Sent again without the link, it's the row already received, so its
    // alert isn't held.
    expect((await inquire(keyless, email, "Second message, with a question.")).status()).toBe(200);
    expect((await inquiries(p.id)).map((m) => m.status)).toEqual(["received"]);
    expect(String(ownerAlert(await fakes.calls("resend"))?.body?.text)).toMatch(/^New inquiry from /);
  });

  test("after an archived project it starts a new one, and a lost lead's project takes it, held without the link", async ({
    keyless,
  }) => {
    const email = `e2e-repeat-closed-${Date.now()}@example.com`;
    await inquire(keyless, email, "The first time.");
    const [first] = await projects(email);
    await patchProject(first.id, { status: "archived" });

    await inquire(keyless, email, "Back again.");
    const after = await projects(email);
    expect(after).toHaveLength(2);
    expect(after[1]).toMatchObject({ status: "new-inquiry", inquiry_message: "Back again." });
    expect(await inquiries(first.id)).toEqual([]);

    // Without the link the lead's "Still interested." is held, so the Today
    // list stays quiet about it until the owner confirms it.
    await patchProject(after[1].id, { status: "lost" });
    await inquire(keyless, email, "Still interested.");
    expect(await projects(email)).toHaveLength(2);
    expect((await inquiries(after[1].id)).map((m) => [m.body_text, m.status])).toEqual([
      ["Still interested.", "unverified"],
    ]);
    expect(await lastContact(after[1].id)).toEqual({ last_in_at: null, last_held_at: null });
  });
});

// A repeat inquiry with neither the project's link nor the couple's sign-in
// is held for the owner alone: it's on the project's thread for him, marked
// held, off the Today list and the drafts and out of the portal, until he
// presses "It's from …". Its alert, the alert's preview and the owner's text
// say it's held, the alert is still assessed, opens the project's messages
// with no draft offered, and its footer warns that a reply may not reach
// whoever sent it, and the client's confirmation goes off the thread. The same text sent again with the link, or while the
// client is signed in, is received, and a held row with that text is promoted.
test.describe("a repeat inquiry without the project's link", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const HELD =
    "This inquiry came without the project's link, so it's held for you only. If it's theirs, confirm it on the project's thread.";
  const KEYLESS = "It came without the project's link, so it's shown to you only.";
  // The line a held repeat's reply+ footer ends with.
  const REPLY_REACH = "It came without the link, so whoever sent it may not be who a reply reaches.";
  const CONFIRMATION = "Thanks for your inquiry | Julian Perez Photography";

  let sent = 0;
  // `request` is `keyless` for a submit with no sign-in, or the portal page's
  // own request for one signed in as the client.
  const inquire = (request: APIRequestContext, data: Record<string, unknown>) =>
    request.post("/api/inquire", {
      headers: { "x-forwarded-for": `10.251.${Math.floor(Math.random() * 250)}.${1 + (++sent % 250)}` },
      data: { name: "Avery Lane", service: "newborn", hp_company: "", ...data },
    });
  // The project a first inquiry from `email` made.
  const firstInquiry = async (request: APIRequestContext, email: string) => {
    expect((await inquire(request, { email, message: "Our first note to you." })).status()).toBe(200);
    const { data } = await testStore()!.from("client_records").select("id, email").eq("email", email).single();
    return data as { id: string; email: string };
  };
  type Row = { id: string; direction: string; kind: string; status: string; status_detail: string | null; body_text: string; from_addr: string };
  const rowsOf = async (projectId: string, kind: string) =>
    (await readMessages(projectId, "id, direction, kind, status, status_detail, body_text, from_addr")).filter(
      (m) => m.kind === kind,
    ) as unknown as Row[];
  const confirmationsTo = (calls: FakeCall[], email: string) =>
    calls.filter((c) => c.path === "/emails" && toOf(c).includes(email) && String(c.body?.subject).includes("Thanks for your inquiry"));
  const assessment = (summary: string) =>
    JSON.stringify({
      summary,
      fit: "good",
      fitReason: "Newborn sessions are a core service.",
      urgency: "high",
      urgencyReason: "The baby is due next month.",
      keyDetails: ["Due next month"],
    });

  test("is held for the owner: its alert, preview and text say so, the confirmation goes off the thread, and neither Today nor the portal shows it", async ({
    keyless,
    fakes,
    portalPage,
  }) => {
    const email = stampedAddress("inquire held");
    await fakes.script({ replies: [assessment("A newborn session next month."), assessment("Asking to add a sibling.")] });
    const p = await firstInquiry(keyless, email);

    const message = "Could we add a sibling to the session?";
    expect((await inquire(keyless, { email, message })).status()).toBe(200);
    expect(await rowsOf(p.id, "inquiry")).toEqual([
      expect.objectContaining({ direction: "in", status: "unverified", status_detail: KEYLESS, body_text: message, from_addr: email }),
    ]);

    // The alert opens with the hold and is still assessed. It opens the
    // project's messages, where the hold is confirmed, offers no draft, and
    // its footer says a reply may not reach whoever sent it.
    const calls = await fakes.calls();
    const alert = ownerAlert(calls);
    const text = String(alert?.body?.text);
    expect(text.split("\n")[0]).toBe(HELD);
    expect(text).toContain("AI assessment: Good fit, high urgency");
    expect(text).toContain("Asking to add a sibling.");
    const opens = text.split("\n").find((line) => line.startsWith("Open the project: "));
    expect(opens).toMatch(new RegExp(`/admin/projects/${p.id}\\?tab=messages$`));
    expect(text).not.toContain("Draft a reply");
    expect(text.endsWith(`\n${REPLY_REACH}`)).toBe(true);
    const html = String(alert?.body?.html);
    expect(html).toContain("This inquiry came without the project");
    expect(html).toContain("Held: Good fit, high urgency. Asking to add a sibling.");
    expect(html).toContain(`/admin/projects/${p.id}?tab=messages`);
    expect(html).not.toContain("Draft a reply");
    expect(html).not.toContain("compose=inquiry-reply");
    expect(html).toContain(REPLY_REACH);
    const sms = String(ownerText(calls)?.body?.Body);
    expect(sms).toMatch(/^Held: New inquiry: Avery Lane/);
    expect(sms).toContain(`/admin/projects/${p.id}?tab=messages`);

    // The confirmation goes to the address alone, off the thread: the thread
    // keeps only the first inquiry's.
    const confirmations = confirmationsTo(calls, email);
    expect(confirmations).toHaveLength(2);
    expect(toOf(confirmations[1])).toEqual([email]);
    expect(confirmations[1].body?.subject).toBe(CONFIRMATION);
    expect(await rowsOf(p.id, "confirmation")).toHaveLength(1);

    // Off the Today list: nothing counts as the client writing, and it isn't
    // mail Today points at as held.
    expect(await lastContact(p.id)).toEqual({ last_in_at: null, last_held_at: null });

    // Out of the portal.
    const portal = await portalPage(email);
    await portal.goto(`/portal/projects/${p.id}`);
    const thread = portal.getByRole("list", { name: "Messages" });
    await expect(thread).toBeVisible();
    await expect(thread.getByText(message)).toHaveCount(0);
  });

  test("\"It's from Avery\" confirms it: received, on the Today list as the client writing, and in the portal", async ({
    keyless,
    adminPage,
    portalPage,
  }) => {
    const email = stampedAddress("inquire confirm");
    const p = await firstInquiry(keyless, email);
    const message = "Is March 10 still open?";
    await inquire(keyless, { email, message });
    const [row] = await rowsOf(p.id, "inquiry");
    expect(row.status).toBe("unverified");

    await adminPage.goto(`/admin/projects/${p.id}?tab=messages`);
    const held = adminPage.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ hasText: message });
    await expect(held).toContainText("Held for review");
    const confirmed = adminPage.waitForResponse((r) => r.url().endsWith("/api/admin/messages"), { timeout: 60_000 });
    await opened(held).getByRole("button", { name: "It's from Avery" }).click();
    expect((await confirmed).status()).toBe(200);
    await expect(threadStatus(adminPage)).toHaveText("Confirmed.");
    expect(await readMessage(row.id, "status, status_detail")).toEqual({ status: "received", status_detail: "Confirmed by you." });
    expect((await lastContact(p.id)).last_in_at).toBeTruthy();

    const portal = await portalPage(email);
    await portal.goto(`/portal/projects/${p.id}`);
    await expect((await openRow(rowOn(portal, message))).getByText(message)).toBeVisible();
  });

  test("a repeat with the project's link, or from the client signed in, is received, its alert not held and its confirmation on the thread", async ({
    keyless,
    fakes,
    portalPage,
  }) => {
    const email = stampedAddress("inquire trusted");
    const p = await firstInquiry(keyless, email);

    const keyed = await inquire(keyless, { email, message: "Sent with the link.", project: p.id, key: formKeyFor(p.id) });
    expect(keyed.status()).toBe(200);
    expect(String(ownerAlert(await fakes.calls("resend"))?.body?.text)).not.toContain(HELD);

    const signedIn = (await portalPage(email)).request;
    expect((await inquire(signedIn, { email, message: "Sent while signed in, with no link." })).status()).toBe(200);
    const calls = await fakes.calls();
    expect(String(ownerAlert(calls)?.body?.text)).not.toContain(HELD);
    expect(String(ownerText(calls)?.body?.Body)).toMatch(/^New inquiry: Avery Lane/);

    expect((await rowsOf(p.id, "inquiry")).map((m) => [m.body_text, m.status])).toEqual([
      ["Sent with the link.", "received"],
      ["Sent while signed in, with no link.", "received"],
    ]);
    // Each confirmation joined the thread.
    expect(await rowsOf(p.id, "confirmation")).toHaveLength(3);
    expect((await lastContact(p.id)).last_in_at).toBeTruthy();
  });

  test("the same text sent without the link and then with it: the held row is promoted, and the second alert isn't held", async ({
    keyless,
    fakes,
  }) => {
    const email = stampedAddress("inquire promote");
    const p = await firstInquiry(keyless, email);
    const message = "Can we add a second location?";

    await inquire(keyless, { email, message });
    expect(String(ownerAlert(await fakes.calls("resend"))?.body?.text).split("\n")[0]).toBe(HELD);

    expect((await inquire(keyless, { email, message, project: p.id, key: formKeyFor(p.id) })).status()).toBe(200);
    expect(await rowsOf(p.id, "inquiry")).toEqual([
      expect.objectContaining({ status: "received", status_detail: "Confirmed by its link.", body_text: message }),
    ]);
    const calls = await fakes.calls();
    expect(String(ownerAlert(calls)?.body?.text)).not.toContain(HELD);
    expect(String(ownerText(calls)?.body?.Body)).not.toMatch(/^Held: /);
    expect((await lastContact(p.id)).last_in_at).toBeTruthy();
  });

  test("a wrong, empty, cut-off or mangled key, or another project's, submits without the link, never a 400", async ({
    keyless,
  }) => {
    const email = stampedAddress("inquire bad key");
    const p = await firstInquiry(keyless, email);
    const other = await firstInquiry(keyless, stampedAddress("inquire other key"));
    const key = formKeyFor(p.id);
    const cases = [
      ["", "Sent with an empty key."],
      [key.slice(0, 10), "Sent with a cut-off key."],
      [`zz${key.slice(2)}`, "Sent with a mangled key."],
      [key.toUpperCase(), "Sent with the key in capitals."],
      [formKeyFor(other.id), "Sent with another project's key."],
    ] as const;
    for (const [bad, message] of cases) {
      expect((await inquire(keyless, { email, message, project: p.id, key: bad })).status(), message).toBe(200);
    }
    expect((await rowsOf(p.id, "inquiry")).map((m) => [m.body_text, m.status, m.status_detail])).toEqual(
      cases.map(([, message]) => [message, "unverified", KEYLESS]),
    );
    expect(await rowsOf(other.id, "inquiry")).toEqual([]);
  });

  test("project A's link typed with client B's email lands on B without the link, held", async ({ keyless }) => {
    const a = await firstInquiry(keyless, stampedAddress("inquire link a"));
    const b = await firstInquiry(keyless, stampedAddress("inquire link b"));
    const message = "Typed into someone else's link.";
    expect((await inquire(keyless, { email: b.email, message, project: a.id, key: formKeyFor(a.id) })).status()).toBe(200);
    expect((await rowsOf(b.id, "inquiry")).map((m) => [m.body_text, m.status])).toEqual([[message, "unverified"]]);
    expect(await rowsOf(a.id, "inquiry")).toEqual([]);
  });

  test("the alert names the address's other open projects", async ({ keyless, adminRequest, fakes }) => {
    const email = stampedAddress("inquire two open");
    const booked = await newProject(adminRequest, "Inquire two open booked", { email });
    const other = await newProject(adminRequest, "Inquire two open other", { email });
    await patchProject(booked.id, { status: "booked" });
    const label = `E2E Their other wedding ${Date.now()}`;
    await patchProject(other.id, { project_name: label });

    const message = "Which of our dates works for you?";
    expect((await inquire(keyless, { email, service: "weddings", message })).status()).toBe(200);
    // The Booked one took it, and the alert names the other.
    expect((await readProject(booked.id, "inquiry_message")).inquiry_message).toBe(message);
    expect((await readProject(other.id, "inquiry_message")).inquiry_message).toBeNull();
    const text = String(ownerAlert(await fakes.calls("resend"))?.body?.text);
    expect(text.split("\n")[0]).toBe(`Also open for this address: ${label}`);
    expect(String(ownerAlert(await fakes.calls("resend"))?.body?.html)).toContain(`Also open for this address: ${label}`);
  });

  // The check itself, its failures and the footer without a reply address are
  // in form-landing.spec.ts.
  test("the alert names another client's project on the date they gave, first inquiry or held repeat, and nothing they're sent does", async ({
    keyless,
    adminRequest,
    fakes,
  }) => {
    const day = freeDay();
    const label = `E2E Taken by another ${Date.now()}`;
    const taken = await newProject(adminRequest, "Inquire taken day", { eventDate: day });
    await patchProject(taken.id, { status: "booked", project_name: label });

    const email = stampedAddress("inquire taken day");
    const lines = async () => String(ownerAlert(await fakes.calls("resend"))?.body?.text).split("\n").filter(Boolean);
    expect((await inquire(keyless, { email, eventDate: day, message: "Is this day open?" })).status()).toBe(200);
    expect((await lines())[0]).toMatch(/^This date: /);
    expect((await lines())[0]).toContain(`Booked: ${label}`);
    expect(String(ownerAlert(await fakes.calls("resend"))?.body?.html)).toContain(label);

    // A repeat without the link fills nothing, and its date is still told.
    expect((await inquire(keyless, { email, eventDate: day, message: "Any news about the day?" })).status()).toBe(200);
    const [held, line] = await lines();
    expect(held).toBe(HELD);
    expect(line).toContain(`Booked: ${label}`);

    // Another day has no line, and no one but the owner is told a name.
    const free = freeDay();
    expect((await inquire(keyless, { email, eventDate: free, message: "And this one?" })).status()).toBe(200);
    expect((await lines()).join("\n")).not.toContain(label);
    const calls = await fakes.calls("resend");
    const toOthers = calls.filter((c) => c.path === "/emails" && !toOf(c).includes(OWNER));
    expect(confirmationsTo(calls, email).length).toBeGreaterThan(0);
    expect(JSON.stringify(toOthers)).not.toContain(label);
  });
});

// An inquiry that lands on a booking's session without the project's link or
// the couple's sign-in fills nothing there, not even an empty field, whether
// or not the session holds a first message: it's a held repeat on the
// session's thread for the owner alone, and its assessment isn't saved. With
// the link, or signed in, it fills what's empty as on any project. A service
// the booking has no session of starts a project of its own, outside it.
test.describe("an inquiry on a booking's session", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const HELD =
    "This inquiry came without the project's link, so it's held for you only. If it's theirs, confirm it on the project's thread.";
  const KEYLESS = "It came without the project's link, so it's shown to you only.";
  // What an inquiry could fill on a session, and what saving its assessment
  // would change.
  const FILLABLE = "phone, budget, event_date, inquiry_message, updated_at, ai_results";

  let sent = 0;
  // `request` is `keyless` for a submit with no sign-in, or the portal page's
  // own request for one signed in as the client.
  const inquire = (request: APIRequestContext, data: Record<string, unknown>) =>
    request.post("/api/inquire", {
      headers: { "x-forwarded-for": `10.250.${Math.floor(Math.random() * 250)}.${1 + (++sent % 250)}` },
      data: { name: "Avery Lane", hp_company: "", ...data },
    });
  const inquiries = async (projectId: string) =>
    (await readMessages(projectId, "direction, kind, status, status_detail, body_text, from_addr")).filter(
      (m) => m.kind === "inquiry",
    );
  const assessment = (summary: string) =>
    JSON.stringify({
      summary,
      fit: "good",
      fitReason: "A core service.",
      urgency: "medium",
      urgencyReason: "The date is a while off.",
      keyDetails: ["Booked already"],
    });

  // The client's booking: a wedding that came with a first message and has no
  // phone or budget yet, and an engagement added to it with no message.
  async function weddingBooking(adminRequest: APIRequestContext, tag: string) {
    const email = stampedAddress(tag);
    const wedding = await newProject(adminRequest, `${tag} wedding`, { eventDate: "2030-06-01", email });
    await patchProject(wedding.id, { inquiry_message: "Our first note to you.", phone: null, budget: null });
    const engagement = await newProject(adminRequest, `${tag} engagement`, {
      serviceType: "engagements-couples",
      eventDate: "2030-03-01",
      email,
    });
    await newBooking(adminRequest, [wedding, engagement], `E2E ${tag} ${Date.now()}`);
    return { email, wedding, engagement };
  }

  test("without the link it's a held repeat on the session, with or without a first message there: nothing filled and no assessment saved", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    test.slow();
    const { email, wedding, engagement } = await weddingBooking(adminRequest, "Inquire booking held");
    await fakes.script({
      replies: [assessment("Asking about the wedding timeline."), assessment("Asking about the engagement shoot.")],
    });
    for (const [session, service, message] of [
      [wedding, "weddings", "Can we start the wedding an hour earlier?"],
      [engagement, "engagements-couples", "Could the engagement shoot be downtown?"],
    ] as const) {
      const before = await readProject(session.id, FILLABLE);
      const res = await inquire(keyless, {
        email,
        service,
        message,
        phone: "(703) 555-0123",
        budget: "$4,000",
        eventDate: "2030-09-09",
      });
      expect(res.status(), service).toBe(200);
      // Nothing written on the session: no empty field filled, its message
      // and its time as they were, and no assessment saved.
      expect(await readProject(session.id, FILLABLE), service).toEqual(before);
      expect(await inquiries(session.id), service).toEqual([
        { direction: "in", kind: "inquiry", status: "unverified", status_detail: KEYLESS, body_text: message, from_addr: email },
      ]);
      const text = String(ownerAlert(await fakes.calls("resend"))?.body?.text);
      expect(text.split("\n")[0], service).toBe(HELD);
      // Assessed for the alert all the same.
      expect(text, service).toContain("AI assessment: ");
      expect(text, service).toContain(`/admin/projects/${session.id}?tab=messages`);
      expect(await lastContact(session.id), service).toEqual({ last_in_at: null, last_held_at: null });
    }
    // No project of its own either.
    const { data } = await testStore()!.from("client_records").select("id").eq("email", email);
    expect((data ?? []).map((r) => r.id).sort()).toEqual([wedding.id, engagement.id].sort());
  });

  test("with the project's link, or from the client signed in, it fills what's empty, as on any project", async ({
    adminRequest,
    keyless,
    portalPage,
    fakes,
  }) => {
    const { email, wedding, engagement } = await weddingBooking(adminRequest, "Inquire booking trusted");
    await fakes.script({ replies: [assessment("Asking to add a second shooter."), assessment("An engagement shoot in spring.")] });

    const keyed = await inquire(keyless, {
      email,
      service: "weddings",
      message: "Sent with the link.",
      phone: "(703) 555-0123",
      budget: "$4,000",
      project: wedding.id,
      key: formKeyFor(wedding.id),
    });
    expect(keyed.status()).toBe(200);
    // The empty fields filled; the first message kept, and the repeat on the
    // thread as the client writing.
    expect(await readProject(wedding.id, "phone, budget, inquiry_message")).toEqual({
      phone: "(703) 555-0123",
      budget: "$4,000",
      inquiry_message: "Our first note to you.",
    });
    expect((await inquiries(wedding.id)).map((m) => [m.body_text, m.status])).toEqual([["Sent with the link.", "received"]]);

    const signedIn = (await portalPage(email)).request;
    const message = "Sent while signed in, about the engagement.";
    expect((await inquire(signedIn, { email, service: "engagements-couples", message })).status()).toBe(200);
    const { inquiry_message: stored, ai_results: saved } = await readProject(engagement.id, "inquiry_message, ai_results");
    expect(stored).toBe(message);
    expect(saved).toHaveProperty("triage");
    expect(await inquiries(engagement.id)).toEqual([]);
  });

  test("a service the booking has no session of starts a project of its own, outside the booking", async ({
    adminRequest,
    keyless,
  }) => {
    const { email, wedding, engagement } = await weddingBooking(adminRequest, "Inquire booking new service");
    const message = "We're expecting in the spring. Could you do a newborn session too?";
    expect((await inquire(keyless, { email, service: "newborn", message })).status()).toBe(200);
    const { data } = await testStore()!
      .from("client_records")
      .select("id, service_type, status, bundle_id, bundle_label, inquiry_message")
      .eq("email", email);
    const made = (data ?? []).filter((r) => r.id !== wedding.id && r.id !== engagement.id);
    expect(made).toEqual([
      expect.objectContaining({
        service_type: "newborn",
        status: "new-inquiry",
        bundle_id: null,
        bundle_label: null,
        inquiry_message: message,
      }),
    ]);
    for (const session of [wedding, engagement]) expect(await inquiries(session.id)).toEqual([]);
  });
});

// An inquiry about a bundle, from someone with a project already. The bundle
// becomes the project's package only when the submit is trusted and the
// project is an open lead with no package, outside a booking; the owner's
// alert names it either way. A repeat's message on the thread opens with the
// bundle. One that names a surprise lands only on a project that's a surprise
// already or takes the bundle now with no partner on it (the rest of its cases
// are in surprise-access.spec.ts and form-landing.spec.ts).
// What a new project and a bundle's id that isn't one get is in
// bundle-pages.spec.ts.
test.describe("an inquiry about a bundle, on a project the client has", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const ABOUT = "About the Maternity + Newborn bundle.";
  const FIRST = "Our first note to you.";

  let sent = 0;
  // `request` is `keyless` for a submit with no sign-in, or the portal page's
  // own request for one signed in as the client.
  const inquire = (request: APIRequestContext, data: Record<string, unknown>) =>
    request.post("/api/inquire", {
      headers: { "x-forwarded-for": `10.248.${Math.floor(Math.random() * 250)}.${1 + (++sent % 250)}` },
      data: { name: "Avery Lane", service: "maternity", bundle: "maternity-newborn", hp_company: "", ...data },
    });
  const withLink = (p: { id: string; email: string }) => ({ email: p.email, project: p.id, key: formKeyFor(p.id) });
  const packageOf = async (id: string) => (await readProject(id, "package")).package;
  // The inquiries on a project's thread: each one's words and status.
  const inquiries = async (id: string) =>
    (await readMessages(id, "kind, status, body_text")).filter((m) => m.kind === "inquiry").map((m) => [m.body_text, m.status]);
  const alertText = async (fakes: { calls: (p: "resend") => Promise<FakeCall[]> }) =>
    String(ownerAlert(await fakes.calls("resend"))?.body?.text);
  // A maternity lead that came with a first message.
  async function lead(request: APIRequestContext, tag: string, columns: Record<string, unknown> = {}, serviceType = "maternity") {
    const p = await newProject(request, tag, { serviceType, email: stampedAddress(tag) });
    await patchProject(p.id, { inquiry_message: FIRST, ...columns });
    return p;
  }

  test("a lead with no package, through its link or from the client signed in, takes the bundle's name", async ({
    adminRequest,
    keyless,
    portalPage,
    fakes,
  }) => {
    const keyed = await lead(adminRequest, "Bundle by link");
    expect((await inquire(keyless, { ...withLink(keyed), message: "Could we do both?" })).status()).toBe(200);
    expect(await packageOf(keyed.id)).toBe("Maternity + Newborn");
    expect(await inquiries(keyed.id)).toEqual([[`${ABOUT}\n\nCould we do both?`, "received"]]);
    expect(await alertText(fakes)).toMatch(/\nBundle: {4}Maternity \+ Newborn\n/);
    // The alert's message is their own words.
    expect(await alertText(fakes)).toContain("\nMessage:\nCould we do both?\n");
    expect(await alertText(fakes)).not.toContain(ABOUT);

    const signed = await lead(adminRequest, "Bundle signed in");
    const signedIn = (await portalPage(signed.email)).request;
    expect((await inquire(signedIn, { email: signed.email, message: "Could we do both?" })).status()).toBe(200);
    expect(await packageOf(signed.id)).toBe("Maternity + Newborn");
  });

  test("a project with a package keeps it", async ({ adminRequest, keyless, fakes }) => {
    const p = await lead(adminRequest, "Bundle over a package", { package: "Essentials" });
    expect((await inquire(keyless, { ...withLink(p), message: "Could we do both?" })).status()).toBe(200);
    expect(await packageOf(p.id)).toBe("Essentials");
    expect(await inquiries(p.id)).toEqual([[`${ABOUT}\n\nCould we do both?`, "received"]]);
    expect(await alertText(fakes)).toMatch(/\nBundle: {4}Maternity \+ Newborn\n/);
  });

  test("a project at Booked isn't given one", async ({ adminRequest, keyless, fakes }) => {
    const p = await lead(adminRequest, "Bundle at Booked", { status: "booked" });
    expect((await inquire(keyless, { ...withLink(p), message: "Could we do both?" })).status()).toBe(200);
    expect(await packageOf(p.id)).toBeNull();
    expect(await inquiries(p.id)).toEqual([[`${ABOUT}\n\nCould we do both?`, "received"]]);
    expect(await alertText(fakes)).toMatch(/\nBundle: {4}Maternity \+ Newborn\n/);
  });

  test("a booking's session isn't given one, through its link", async ({ adminRequest, keyless, fakes }) => {
    const p = await lead(adminRequest, "Bundle in a booking");
    const other = await newProject(adminRequest, "Bundle in a booking family", { serviceType: "family-portraits", email: p.email });
    await newBooking(adminRequest, [p, other], `E2E Bundle in a booking ${Date.now()}`);
    expect((await inquire(keyless, { ...withLink(p), message: "Could we do both?" })).status()).toBe(200);
    expect(await packageOf(p.id)).toBeNull();
    expect(await inquiries(p.id)).toEqual([[`${ABOUT}\n\nCould we do both?`, "received"]]);
    expect(await alertText(fakes)).toMatch(/\nBundle: {4}Maternity \+ Newborn\n/);
  });

  test("a repeat without the link is held, and leaves the package empty", async ({ adminRequest, keyless, fakes }) => {
    const p = await lead(adminRequest, "Bundle without a link");
    expect((await inquire(keyless, { email: p.email, message: "Could we do both?" })).status()).toBe(200);
    expect(await packageOf(p.id)).toBeNull();
    expect(await inquiries(p.id)).toEqual([[`${ABOUT}\n\nCould we do both?`, "unverified"]]);
    expect(await alertText(fakes)).toMatch(/\nBundle: {4}Maternity \+ Newborn\n/);
  });

  test("Proposal + Engagement never lands on a project whose partner would read it: it starts its own", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    const ask = { service: "engagements-couples", bundle: "proposal-engagement", message: "Could we do both?" };
    const partnered = await newProject(adminRequest, "Bundle surprise", {
      serviceType: "engagements-couples",
      email: stampedAddress("Bundle surprise"),
      partner: { email: stampedAddress("Bundle surprise partner") },
    });
    await patchProject(partnered.id, { inquiry_message: FIRST });
    expect((await inquire(keyless, { ...withLink(partnered), ...ask })).status()).toBe(200);
    expect(await packageOf(partnered.id)).toBeNull();
    expect(await inquiries(partnered.id)).toEqual([]);
    expect(await alertText(fakes)).toMatch(/\nBundle: {4}Proposal \+ Engagement\n/);
    const own = await testStore()!
      .from("client_records")
      .select("package, partner_email, inquiry_message")
      .eq("email", partnered.email)
      .neq("id", partnered.id);
    expect(own.data).toEqual([
      { package: "Proposal + Engagement", partner_email: null, inquiry_message: "Could we do both?" },
    ]);

    // With no partner on the project there's no one to spoil it for.
    const alone = await lead(adminRequest, "Bundle no partner", {}, "engagements-couples");
    expect((await inquire(keyless, { ...withLink(alone), ...ask })).status()).toBe(200);
    expect(await packageOf(alone.id)).toBe("Proposal + Engagement");
    expect(await inquiries(alone.id)).toEqual([["About the Proposal + Engagement bundle.\n\nCould we do both?", "received"]]);
  });

  test("the same words about another bundle are a new message, and about the same one they aren't", async ({ keyless }) => {
    const email = stampedAddress("Bundle same words");
    const message = "Could you tell me more?";
    expect((await inquire(keyless, { email, message })).status()).toBe(200);
    const { data } = await testStore()!.from("client_records").select("id, email, package").eq("email", email).single();
    const p = data as { id: string; email: string; package: string };
    expect(p.package).toBe("Maternity + Newborn");

    // Sent again (a retry, a double click), it's the message the project
    // already holds.
    expect((await inquire(keyless, { ...withLink(p), message })).status()).toBe(200);
    expect(await inquiries(p.id)).toEqual([]);

    const other = "About the Maternity + First Year bundle.\n\nCould you tell me more?";
    for (const time of ["once", "twice"]) {
      expect((await inquire(keyless, { ...withLink(p), message, bundle: "maternity-first-year" })).status(), time).toBe(200);
      expect(await inquiries(p.id), time).toEqual([[other, "received"]]);
    }
    // The first bundle stays the package.
    expect(await packageOf(p.id)).toBe("Maternity + Newborn");
  });

  test("a form sent twice is one message on a project that can't take the bundle, and a new one where it's taken now", async ({
    adminRequest,
    keyless,
  }) => {
    const message = "Is this open in June?";
    // Without the project's link the package is left alone.
    const p = await newProject(adminRequest, "Bundle sent twice", { serviceType: "maternity" });
    for (const time of ["once", "twice"]) {
      expect((await inquire(keyless, { email: p.email, message })).status(), time).toBe(200);
      expect(await inquiries(p.id), time).toEqual([]);
    }
    expect(await packageOf(p.id)).toBeNull();

    // Through the link the project takes it, which is news about words it holds.
    expect((await inquire(keyless, { ...withLink(p), message })).status()).toBe(200);
    expect(await packageOf(p.id)).toBe("Maternity + Newborn");
    expect(await inquiries(p.id)).toEqual([[`${ABOUT}\n\n${message}`, "received"]]);
  });
});

// A questionnaire sent without a project link lands on the open project for
// that email and service, never on a completed one, and fills it, since it
// has no answers yet.
test("a questionnaire without a project link goes to the open project, not last year's", async ({ keyless }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const email = `e2e-repeat-q-${Date.now()}@example.com`;
  const ip = () => ({ "x-forwarded-for": `10.254.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
  await keyless.post("/api/inquire", {
    data: { name: "E2E Again", email, service: "portraiture", message: "Last year." },
    headers: ip(),
  });
  const { data: first } = await testStore()!.from("client_records").select("id").eq("email", email).single();
  await patchProject(first!.id, { status: "complete", questionnaire_snapshot: '{"old":"answers"}' });
  await keyless.post("/api/inquire", {
    data: { name: "E2E Again", email, service: "portraiture", message: "This year." },
    headers: ip(),
  });
  const res = await keyless.post("/api/questionnaire", {
    headers: ip(),
    data: {
      service: "portraiture",
      hp_company: "",
      answers: {
        fullName: "E2E Again",
        email,
        phone: "(703) 555-0177",
        bookingStatus: "I'm strongly considering and want an accurate quote",
        package: "Still deciding",
        eventDate: "2027-05-02",
        vibe: "Soft / outdoor / golden hour",
        wardrobeHelp: "No",
        locationPreference: "Outdoor only",
      },
    },
  });
  expect(res.status()).toBe(200);
  const { data: rows } = await testStore()!
    .from("client_records")
    .select("id, questionnaire_snapshot")
    .eq("email", email)
    .order("created_at", { ascending: true });
  expect(rows).toHaveLength(2);
  expect(rows![0].questionnaire_snapshot).toBe('{"old":"answers"}');
  expect(String(rows![1].questionnaire_snapshot)).toContain("Soft / outdoor / golden hour");
});

// The project's link (its id) takes the partner's inquiry too: it attaches to
// the couple's project and is read from the partner's side, so the client's
// own name, email and phone are never filled from it, and the confirmation
// goes to the partner alone. With no link the form finds the open projects
// the sender is the client or the partner on, so the partner's inquiry lands
// on the couple's project, read from their side the same way.
test.describe("the partner's inquiry", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  // Each from its own address, so a rerun on a server still up stays under
  // the inquiry limit.
  const ip = () => ({
    "x-forwarded-for": `10.252.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`,
  });
  const ownProjects = async (email: string) => {
    const { data, error } = await testStore()!
      .from("client_records")
      .select("id, inquiry_message")
      .eq("email", email);
    if (error) throw new Error(`Reading the test projects failed: ${error.message}`);
    return (data ?? []) as { id: string; inquiry_message: string | null }[];
  };

  test("posted with the project's id and the partner's email, it attaches there; the client's empty name and phone stay empty, and the partner's name is saved", async ({
    keyless,
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("inquire partner");
    const p = await newProject(adminRequest, "Inquire partner", { partner: { email: partner, name: "Sam Lane" } });
    // A project that knows only the client's and the partner's addresses.
    await patchProject(p.id, { client_name: null, phone: null, partner_name: null });

    const message = "Sam here, writing for the two of us about the wedding.";
    const res = await keyless.post("/api/inquire", {
      headers: ip(),
      data: {
        name: "Sam Lane",
        email: partner,
        phone: "(703) 555-0123",
        service: "weddings",
        message,
        project: p.id,
        hp_company: "",
      },
    });
    expect(res.status()).toBe(200);

    expect(await readProject(p.id, "email, client_name, phone, partner_email, partner_name, inquiry_message")).toEqual({
      email: p.email,
      client_name: null,
      phone: null,
      partner_email: partner,
      partner_name: "Sam Lane",
      inquiry_message: message,
    });
    // Attached, so the partner has no project of their own.
    expect(await ownProjects(partner)).toEqual([]);

    // The confirmation goes to whoever wrote, alone; nothing goes to the
    // client.
    const sends = (await fakes.calls("resend")).filter((c) => c.method === "POST" && c.path === "/emails");
    const confirmations = sends.filter((c) => toOf(c).includes(partner));
    expect(confirmations).toHaveLength(1);
    expect(toOf(confirmations[0])).toEqual([partner]);
    expect(ccOf(confirmations[0])).toEqual([]);
    expect(bccOf(confirmations[0])).toEqual([]);
    expect(String(confirmations[0].body?.subject)).toContain("Thanks for your inquiry");
    expect(sends.filter((c) => toOf(c).includes(p.email))).toEqual([]);
  });

  test("the partner's inquiry never saves the client's name as the partner's, and never replaces a saved one", async ({
    keyless,
    adminRequest,
  }) => {
    const partner = stampedAddress("inquire partner name");
    const p = await newProject(adminRequest, "Inquire partner name", { partner: { email: partner } });
    const post = (name: string) =>
      keyless.post("/api/inquire", {
        headers: ip(),
        data: { name, email: partner, service: "weddings", message: "About our date.", project: p.id, hp_company: "" },
      });

    // The keyed link prefilled the client's name and the partner kept it.
    expect((await post(` ${p.name.toUpperCase()} `)).status()).toBe(200);
    expect(await readProject(p.id, "client_name, partner_name")).toEqual({ client_name: p.name, partner_name: null });

    await patchProject(p.id, { partner_name: "Sam Lane" });
    expect((await post("Someone Else")).status()).toBe(200);
    expect(await readProject(p.id, "partner_name")).toEqual({ partner_name: "Sam Lane" });
  });

  test("posted with no project, the partner's email lands on the couple's open project; the client's empty name and phone stay empty", async ({
    keyless,
    adminRequest,
  }) => {
    const partner = stampedAddress("inquire keyless partner");
    const p = await newProject(adminRequest, "Inquire keyless", { partner: { email: partner, name: "Sam Lane" } });
    // A project that knows only the client's address, beside the partner.
    await patchProject(p.id, { client_name: null, phone: null });

    const message = "Sam here, without the project's link.";
    const res = await keyless.post("/api/inquire", {
      headers: ip(),
      data: { name: "Sam Lane", email: partner, phone: "(703) 555-0123", service: "weddings", message, hp_company: "" },
    });
    expect(res.status()).toBe(200);

    expect(await ownProjects(partner)).toEqual([]);
    expect(await readProject(p.id, "email, client_name, phone, partner_email, partner_name, inquiry_message")).toEqual({
      email: p.email,
      client_name: null,
      phone: null,
      partner_email: partner,
      partner_name: "Sam Lane",
      inquiry_message: message,
    });
  });
});
