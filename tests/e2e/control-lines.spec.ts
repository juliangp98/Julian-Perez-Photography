import type { Locator, Page } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { newProject, readMessages, readProject } from "./support/test-store";
import { appendRich, editor, richText, writeRich } from "./support/rich-text";
import { expectTall, lookOf } from "./support/looks";

// What the hub's and the portal's controls show when their request fails: one
// line beside the button that was pressed, never the browser's or the server's
// own words, with everything typed or picked still there. The words are decided
// by src/lib/post-json.ts (post-json.spec.ts); here a save, a delete, a
// message, a new project and a row on Today stand for the rest, each with its
// requests answered as signed out, as a server failure, or not at all. An
// upload's are in uploads.spec.ts.

const SIGNED_OUT = "You're signed out. Sign in again in another tab, then try again.";
const STILL_HERE = "What you typed is still here.";
const NO_ANSWER = "Couldn't reach the site. Check your connection and try again.";
const UNSURE = "tell whether that went through. Open this page in another tab to check before trying again.";

// What a request is answered with: null for no answer at all.
type Answer = { status: number; json?: unknown; body?: string } | null;
const unauthorized: Answer = { status: 401, json: { error: "Not authorized." } };
const broken: Answer = { status: 500, json: { error: "An internal detail" } };
// The host's own page, for a route that was cut off.
const cutOff: Answer = { status: 504, body: "<h1>An error occurred</h1>" };

// Answers every request to `api` with whatever was given last.
async function answering(page: Page, api: string) {
  let answer: Answer = null;
  await page.route(api, (route) => (answer ? route.fulfill(answer) : route.abort()));
  return (next: Answer) => {
    answer = next;
  };
}

// The line in the same row as a button.
const beside = (button: Locator) => button.locator("xpath=..").getByRole("alert");

// Presses until the page says why it didn't work: a press made before the page
// is listening does nothing. Pressed once more, the same words are a new line,
// which a screen reader reads out again.
async function fails(press: () => Promise<void>, line: Locator, words: string) {
  await expect(async () => {
    await press();
    await expect(line).toHaveText(words, { timeout: 3_000 });
  }).toPass({ timeout: 45_000 });
  const first = await line.elementHandle();
  await press();
  await expect.poll(() => first?.evaluate((el) => el.isConnected)).toBe(false);
  await expect(line).toHaveText(words);
}

// Presses a button until what it opens shows.
async function opens(button: Locator, shown: Locator) {
  await expect(async () => {
    if (!(await shown.isVisible())) await button.click({ timeout: 2_000 });
    await expect(shown).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 45_000 });
}

test.beforeEach(() => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  test.slow();
});

test("a save in the hub: the line is beside Save changes, and the form keeps what was typed", async ({
  adminRequest,
  adminPage: page,
}) => {
  const p = await newProject(adminRequest, "Lines save");
  const answer = await answering(page, "**/api/admin/update");
  await page.goto(`/admin/projects/${p.id}?tab=details`);
  const name = page.locator("#a-project-name");
  const save = page.getByRole("button", { name: "Save changes" });
  await name.fill("E2E Lines kept");
  for (const [given, words] of [
    [unauthorized, `${SIGNED_OUT} ${STILL_HERE}`],
    [broken, "Couldn't save. Try again."],
    [cutOff, "Couldn't save. Try again."],
    [{ status: 503, body: "<h1>Unavailable</h1>" }, "Couldn't save. Try again."],
    [null, NO_ANSWER],
  ] as const) {
    answer(given);
    await fails(() => save.click(), beside(save), words);
    await expect(name).toHaveValue("E2E Lines kept");
  }
  await page.unroute("**/api/admin/update");
  await save.click();
  await expect(save.locator("xpath=..").getByRole("status")).toHaveText("Saved.");
  expect((await readProject(p.id, "project_name")).project_name).toBe("E2E Lines kept");
});

test("a delete: the line is under its button, says nothing of what was typed, and the project and the page stay", async ({
  adminRequest,
  adminPage: page,
}) => {
  const p = await newProject(adminRequest, "Lines delete");
  const answer = await answering(page, "**/api/admin/delete-project");
  await page.goto(`/admin/projects/${p.id}?tab=details`);
  const confirm = page.getByLabel("Type DELETE to confirm");
  await opens(page.getByRole("button", { name: "Delete project" }), confirm);
  await confirm.fill("DELETE");
  const remove = page.getByRole("button", { name: "Delete permanently" });
  const line = remove.locator("xpath=../..").getByRole("alert");
  for (const [given, words] of [
    [unauthorized, SIGNED_OUT],
    [broken, "Couldn't delete. Try again."],
    [null, NO_ANSWER],
  ] as const) {
    answer(given);
    await fails(() => remove.click(), line, words);
    await expect(confirm).toHaveValue("DELETE");
  }
  await expect(page).toHaveURL(new RegExp(`/admin/projects/${p.id}`));
  expect((await readProject(p.id, "id")).id).toBe(p.id);
});

test("a client's message: the line is beside Send, the message stays in the box, and one that may have gone says to look first", async ({
  adminRequest,
  portalPage,
}) => {
  const p = await newProject(adminRequest, "Lines message");
  const page = await portalPage(p.email);
  const answer = await answering(page, "**/api/portal/messages");
  await page.goto(`/portal/projects/${p.id}`);
  const messages = page.getByRole("region", { name: "Messages", exact: true });
  const box = await editor(messages, "Write to Julian");
  const send = messages.getByRole("button", { name: "Send", exact: true });
  await writeRich(box, "Can we start at four?");
  for (const [given, words] of [
    [unauthorized, `${SIGNED_OUT} ${STILL_HERE}`],
    [broken, "Couldn't send. Try again."],
    [{ status: 429, json: { error: "Too many requests." } }, "Too many requests."],
    [cutOff, `I couldn't ${UNSURE} ${STILL_HERE}`],
    [null, `I couldn't ${UNSURE} ${STILL_HERE}`],
  ] as const) {
    answer(given);
    await fails(() => send.click(), beside(send), words);
    expect(await richText(box)).toBe("Can we start at four?");
  }
  expect((await readMessages(p.id, "kind")).filter((r) => r.kind === "portal")).toEqual([]);
  await page.unroute("**/api/portal/messages");
  await send.click();
  const sent = messages.getByText("Sent. I'll see it in my email too.");
  await expect(sent).toBeVisible();
  await expect.poll(() => richText(box)).toBe("");

  // Words added while one is on its way weren't in it, so they stay.
  let release = () => {};
  const added = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/portal/messages", async (route) => {
    await added;
    await route.fulfill({ json: { ok: true } });
  });
  await writeRich(box, "See you then.");
  await expect(sent).toHaveCount(0);
  await send.click();
  await expect(messages.getByRole("button", { name: "Sending…" })).toBeVisible();
  await appendRich(box, " Thanks!");
  release();
  await expect(sent).toBeVisible();
  expect(await richText(box)).toBe("See you then. Thanks!");
});

test("a new project: Create can be tried again, and \"Create another anyway\" keeps its warning up and says to look first", async ({
  adminPage: page,
}) => {
  const answer = await answering(page, "**/api/admin/create-project");
  await page.goto("/admin/projects");
  const email = page.locator("#np-email");
  await opens(page.getByRole("button", { name: "New project" }), email);
  await page.locator("#np-name").fill("Avery Lane");
  await email.fill("avery.lane@example.com");
  // Every service, one the site hides included.
  await expect(page.locator("#np-service option", { hasText: "Modeling" })).toHaveCount(1);
  await page.locator("#np-service").selectOption("weddings");
  const create = page.getByRole("button", { name: "Create project" });
  const kept = async () => {
    await expect(page.locator("#np-name")).toHaveValue("Avery Lane");
    await expect(email).toHaveValue("avery.lane@example.com");
    await expect(page.locator("#np-service")).toHaveValue("weddings");
  };
  for (const [given, words] of [
    [unauthorized, `${SIGNED_OUT} ${STILL_HERE}`],
    [broken, "Couldn't create. Try again."],
    [null, NO_ANSWER],
    // A success that names no project.
    [{ status: 200, json: { ok: true } }, NO_ANSWER],
  ] as const) {
    answer(given);
    await fails(() => create.click(), beside(create), words);
    await kept();
  }

  const id = "0f0e3c1a-1111-4222-8333-444455556666";
  answer({ status: 200, json: { ok: true, duplicate: { id, serviceType: "weddings", as: "client", clientFirst: "Avery" } } });
  await create.click();
  const another = page.getByRole("button", { name: "Create another anyway" });
  await expect(another).toBeVisible();
  for (const choice of [page.getByRole("link", { name: "Open it" }), another]) {
    expect(await lookOf(choice)).toBe("words");
    await expectTall(choice);
  }
  await expect(beside(create)).toHaveCount(0);
  for (const [given, words] of [
    [broken, "Couldn't create. Try again."],
    [null, `Couldn't ${UNSURE} ${STILL_HERE}`],
    [{ status: 200, json: { ok: true } }, `Couldn't ${UNSURE} ${STILL_HERE}`],
  ] as const) {
    answer(given);
    await fails(() => another.click(), beside(another), words);
    // Said once, beside the button pressed.
    await expect(beside(create)).toHaveCount(0);
    await kept();
  }
});

test("a row on Today: the line is beside the row's own buttons, and the row stays", async ({
  adminRequest,
  adminPage: page,
}) => {
  const tag = `Lines today ${Date.now()}`;
  await newProject(adminRequest, tag);
  const answer = await answering(page, "**/api/admin/update");
  await page.goto("/admin/projects");
  const today = page.getByRole("region", { name: "Today" });
  const row = today.getByRole("listitem").filter({ hasText: `E2E ${tag}` }).getByRole("listitem");
  await expect(row).toHaveCount(1);
  const handled = row.getByRole("button", { name: "Handled", exact: true });
  for (const [given, words] of [
    [unauthorized, SIGNED_OUT],
    [broken, "Couldn't save that. Try again."],
    [null, NO_ANSWER],
  ] as const) {
    answer(given);
    // Handled and Snooze stand together, the line after the two.
    await fails(() => handled.click(), handled.locator("xpath=../..").getByRole("alert"), words);
    await expect(today.getByRole("alert")).toHaveCount(1);
  }
  await page.unroute("**/api/admin/update");
  await handled.click();
  await expect(today.getByRole("status").filter({ hasText: "Marked handled." })).toBeVisible();
  await expect(row).toHaveCount(0);
});
