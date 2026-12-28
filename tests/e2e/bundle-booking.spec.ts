import { randomUUID } from "node:crypto";
import type { APIRequestContext, APIResponse, Page } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { OWNER, sentTo } from "./support/inbound";
import {
  bookingMoney,
  callBookingFunction,
  newBooking,
  readBooking,
  readBookingMoney,
  type MoneyColumns,
} from "./support/bookings";
import {
  newProject as createProject,
  patchProject,
  readProject,
  stampedAddress,
  testStore,
  type NewProjectOptions,
} from "./support/test-store";
import { addedEntry } from "../../src/lib/bookings";
import { bundleCatalog, type BundleId } from "../../src/lib/bundles";
import { formatHumanDate, shiftDay, studioToday } from "../../src/lib/field-format";
import { projectDisplayName } from "../../src/lib/project-name";
import { services, serviceTitle } from "../../src/lib/services-data";

// Starting a bundle from a project ("Start a bundle" on its Details tab):
// what `start-bundle` on the owner's booking route writes, all at once or not
// at all (start_bundle_booking in supabase/schema.sql), and what it refuses;
// the form, and picking a bundle as a project's package before it; and what
// the booking's panel says afterwards, "Copy contract details" included.
// Which bundles a project is offered, and what each start is told to write,
// are checked as pure functions in bundle-start.spec.ts, and the forms its
// sessions open in bundle-forms.spec.ts. Every project and booking here is
// the test's own.

const ROUTE = "/api/admin/booking";
const { offered } = bundleCatalog(services);
const priceOf = (id: BundleId) => offered.find((b) => b.id === id)!.priceCents;

const post = (request: APIRequestContext, data: Record<string, unknown>) => request.post(ROUTE, { data });
async function answer(res: APIResponse): Promise<[number, string | undefined]> {
  return [res.status(), ((await res.json()) as { error?: string }).error];
}

// A label no other test or run uses.
let labelSeq = 0;
const stamp = (tag: string) => `E2E bundle ${tag} ${Date.now()}-${++labelSeq}`;

const newProject = (request: APIRequestContext, tag: string, opts: NewProjectOptions = {}) =>
  createProject(request, `Bundle ${tag}`, { serviceType: "maternity", ...opts });

const starting = (project: { id: string }, bundle: BundleId, over: Record<string, unknown> = {}) => ({
  action: "start-bundle",
  projectId: project.id,
  bundle,
  label: "Bundle",
  days: [],
  totalCents: priceOf(bundle),
  ...over,
});

// Starts a bundle through the route and answers the booking's id.
async function start(
  request: APIRequestContext,
  project: { id: string },
  bundle: BundleId,
  over: Record<string, unknown> = {},
): Promise<string> {
  const res = await post(request, starting(project, bundle, { label: stamp("booking"), ...over }));
  expect(res.status(), await res.text()).toBe(200);
  const { bookingId } = (await res.json()) as { bookingId?: string };
  if (!bookingId) throw new Error("Starting the bundle answered no booking id.");
  return bookingId;
}

type Row = {
  id: string;
  service_type: string | null;
  package: string | null;
  included_in: string | null;
  event_date: string | null;
  project_name: string | null;
  status: string;
  email: string;
  created_at: string;
  status_history: { status?: string; note?: string }[];
};

// A booking's rows as the store holds them, the first made first.
async function rowsOf(bookingId: string): Promise<Row[]> {
  const { data, error } = await testStore()!
    .from("client_records")
    .select("id, service_type, package, included_in, event_date, project_name, status, email, created_at, status_history")
    .eq("bundle_id", bookingId)
    .order("created_at");
  if (error) throw new Error(`Reading the test booking's sessions failed: ${error.message}`);
  return data as Row[];
}
const shapeOf = ({ service_type, package: pkg, included_in, event_date, project_name, status }: Row) => ({
  service: service_type,
  package: pkg || null,
  included: included_in,
  date: event_date || null,
  name: project_name || null,
  status,
});

const moneyOf = async (id: string): Promise<MoneyColumns> => {
  const money = await readBookingMoney(id);
  if (!money) throw new Error(`There is no test booking ${id}.`);
  return money;
};
const paymentsOf = async (id: string) =>
  (await moneyOf(id)).payments.map(({ kind, label, amountCents, dueAt }) => [kind, label, amountCents, dueAt ?? null]);
const dueOf = async (id: string) => (await moneyOf(id)).payments.map((p) => p.dueAt ?? null);
const notesOf = async (id: string) =>
  ((await readProject(id, "status_history")) as { status_history: { note?: string }[] | null }).status_history?.map(
    (h) => h.note ?? "",
  ) ?? [];

const inMonths = (months: number) => shiftDay(studioToday(), { months });

test.describe("starting a bundle through the route", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  // Each bundle from a new inquiry of its first session's service, with a day
  // for every session: the others it adds, then its payments.
  const EACH: {
    id: BundleId;
    name: string;
    service: string;
    project?: string;
    added: [service: string, name: string | null][];
    total: number;
    payments: number[];
  }[] = [
    {
      id: "first-year",
      name: "First Year Bundle",
      service: "newborn",
      added: [["newborn", "6-month sitter session"], ["newborn", "1-year cake smash"]],
      total: 140_000,
      payments: [28_000, 22_000, 45_000, 45_000],
    },
    {
      id: "maternity-newborn",
      name: "Maternity + Newborn",
      service: "maternity",
      added: [["newborn", null]],
      total: 120_000,
      payments: [24_000, 36_000, 60_000],
    },
    {
      id: "maternity-first-year",
      name: "Maternity + First Year",
      service: "maternity",
      added: [["newborn", null], ["newborn", "6-month sitter session"], ["newborn", "1-year cake smash"]],
      total: 180_000,
      payments: [36_000, 9_000, 45_000, 45_000, 45_000],
    },
    {
      id: "proposal-engagement",
      name: "Proposal + Engagement",
      service: "engagements-couples",
      project: "Surprise proposal",
      added: [["engagements-couples", null]],
      total: 70_000,
      payments: [14_000, 21_000, 35_000],
    },
    {
      id: "family-twice-a-year",
      name: "Family Twice a Year",
      service: "family-portraits",
      added: [["family-portraits", null]],
      total: 90_000,
      payments: [18_000, 27_000, 45_000],
    },
  ];
  const ORDER = ["First payment", "Second payment", "Third payment", "Fourth payment"];

  for (const b of EACH) {
    test(`${b.name}: the booking, its sessions in order, its terms and its payments, and nothing sent`, async ({ adminRequest, fakes }) => {
      const p = await newProject(adminRequest, b.id, { serviceType: b.service });
      await fakes.reset();
      const label = stamp(b.id);
      const days = [0, ...b.added.map((_, i) => i + 1)].map((i) => inMonths(3 + i * 4));
      const id = await start(adminRequest, p, b.id, { label, days });

      expect(await readBooking(id)).toMatchObject({ label, notes: "" });
      const rows = await rowsOf(id);
      expect(rows[0].id).toBe(p.id);
      expect(rows.map(shapeOf)).toEqual([
        { service: b.service, package: b.name, included: null, date: days[0], name: b.project ?? null, status: "new-inquiry" },
        ...b.added.map(([service, name], i) => ({
          service,
          package: null,
          included: b.name,
          date: days[i + 1],
          name,
          status: "in-conversation",
        })),
      ]);
      // One transaction, so the order is kept by a millisecond each.
      const made = rows.map((r) => Date.parse(r.created_at));
      expect(made.every((at, i) => i === 0 || at > made[i - 1])).toBe(true);
      expect(rows.every((r) => r.email === p.email)).toBe(true);
      for (const row of rows.slice(1)) {
        expect(row.status_history).toMatchObject([{ status: "in-conversation", note: addedEntry(label, false, "in-conversation") }]);
      }

      const money = await moneyOf(id);
      expect(money).toMatchObject({
        plan: "total",
        package_name: b.name,
        total_cents: b.total,
        credit_cents: null,
        contract_url: null,
      });
      expect(await paymentsOf(id)).toEqual(
        b.payments.map((cents, i) =>
          i === 0 ? ["retainer", "Retainer", cents, null] : ["payment", ORDER[i - 1], cents, days[i - 1]],
        ),
      );
      expect(new Set(money.payments.map((x) => x.id)).size).toBe(money.payments.length);
      expect(money.payments.every((x) => !x.url && !x.paidAt && !!x.addedAt)).toBe(true);

      const total = `$${(b.total / 100).toLocaleString("en-US")}`;
      expect(await notesOf(p.id)).toContain(`Started ${b.name}: ${b.added.length + 1} sessions, ${total}.`);
      const calls = await fakes.calls("resend");
      for (const address of [p.email, OWNER]) expect(sentTo(calls, address), address).toEqual([]);
    });
  }

  test("signed out it's 401, and malformed it's 400", async ({ keyless, adminRequest }) => {
    const p = { id: randomUUID() };
    expect((await keyless.post(ROUTE, { data: starting(p, "maternity-newborn") })).status()).toBe(401);
    for (const over of [
      { bundle: "maternity" },
      { bundle: undefined },
      { label: " " },
      { label: undefined },
      { days: ["June 1"] },
      { days: [null, null, null, null, null] },
      { totalCents: undefined },
      { totalCents: 0 },
      { totalCents: "1200" },
    ]) {
      expect((await post(adminRequest, starting(p, "maternity-newborn", over))).status(), JSON.stringify(over)).toBe(400);
    }
  });

  test("what it refuses, each in its own words, with the project left as it was", async ({ adminRequest }) => {
    const paper = "This project has its own contract or invoice. Turn it into a booking and move those first.";
    const entry = (type: string) => [
      { id: type, type, label: type, url: `https://links.example.com/${type}`, uploadedBy: "julian" },
    ];
    expect(await answer(await post(adminRequest, starting({ id: randomUUID() }, "maternity-newborn")))).toEqual([
      404,
      "That booking or project wasn't found. Reload the page.",
    ]);

    const p = await newProject(adminRequest, "refused", { eventDate: inMonths(4) });
    await patchProject(p.id, { package: "Premium" });
    const changed = `${projectDisplayName({ clientName: p.name, serviceType: "maternity", eventDate: p.eventDate })} changed since this page loaded. Reload the page.`;
    const cases: [Record<string, unknown>, Record<string, unknown>, number, string][] = [
      [{ email: "" }, {}, 422, "Add the client's email first."],
      [{ documents: entry("contract") }, {}, 422, paper],
      [{ documents: entry("invoice") }, {}, 422, paper],
      [{ status: "planning" }, {}, 409, changed],
      [{ status: "archived" }, {}, 409, changed],
      // The page it was started from showed another service.
      [{}, { bundle: "family-twice-a-year", totalCents: priceOf("family-twice-a-year") }, 409, changed],
      [{}, { totalCents: priceOf("maternity-newborn") - 5000 }, 409, "The price changed. Reload the page."],
    ];
    const plain = { email: p.email, documents: [], status: "in-conversation" };
    const COLUMNS = "package, included_in, event_date, project_name, status, bundle_id, status_history";
    try {
      for (const [columns, over, status, words] of cases) {
        await patchProject(p.id, { ...plain, ...columns });
        const before = await readProject(p.id, COLUMNS);
        expect(await answer(await post(adminRequest, starting(p, "maternity-newborn", over))), words).toEqual([status, words]);
        expect(await readProject(p.id, COLUMNS), words).toEqual(before);
      }
    } finally {
      await patchProject(p.id, plain);
    }
  });

  test("pressed again it's 409, and two at once make one booking", async ({ adminRequest }) => {
    const taken = "It's already in a booking. Reload the page.";
    const p = await newProject(adminRequest, "twice");
    const data = starting(p, "maternity-newborn", { label: stamp("twice") });
    const answers = await Promise.all((await Promise.all([post(adminRequest, data), post(adminRequest, data)])).map(answer));
    expect(answers.sort(([a], [b]) => a - b)).toEqual([[200, undefined], [409, taken]]);
    expect(await answer(await post(adminRequest, data))).toEqual([409, taken]);

    const { data: bookings } = await testStore()!.from("bookings").select("id").eq("label", data.label);
    expect(bookings).toHaveLength(1);
    expect(await rowsOf(bookings![0].id)).toHaveLength(2);
    const { data: theirs } = await testStore()!.from("client_records").select("id").eq("email", p.email);
    expect(theirs).toHaveLength(2);
    expect((await notesOf(p.id)).filter((n) => n.startsWith("Started "))).toHaveLength(1);
  });

  test("refused on its last payment, nothing is written: no booking, no session, and the project as it was", async ({ adminRequest }) => {
    const p = await newProject(adminRequest, "rollback");
    await patchProject(p.id, { package: "Premium", included_in: "Silver", event_date: "Fall 2027" });
    const before = await readProject(p.id, "*");
    const label = stamp("rollback");
    const at = new Date().toISOString();
    const retainer = () => ({ id: randomUUID(), kind: "retainer", label: "Retainer", amountCents: 24_000, addedAt: at });
    const args = {
      p_id: p.id,
      p_label: label,
      p_project: { package: "Maternity + Newborn", event_date: inMonths(3), project_name: "Named" },
      p_sessions: [
        { service_type: "newborn", included_in: "Maternity + Newborn", status: "in-conversation", status_history: [] },
      ],
      p_terms: { plan: "total", package: "Maternity + Newborn", total: 120_000 },
      p_payments: [retainer(), { ...retainer(), kind: "payment", label: "First payment" }, retainer()],
    };
    await expect(callBookingFunction("start_bundle_booking", args)).rejects.toThrow(/payment 3 was refused \(retainer\)/);
    expect(await readProject(p.id, "*")).toEqual(before);
    const { data: bookings } = await testStore()!.from("bookings").select("id").eq("label", label);
    expect(bookings).toEqual([]);
    const { data: theirs } = await testStore()!.from("client_records").select("id").eq("email", p.email);
    expect(theirs).toEqual([{ id: p.id }]);

    // A project already in a booking is join_booking's to refuse, in its own
    // answer.
    const held = await newBooking(adminRequest, [p], stamp("rollback held"));
    expect(await callBookingFunction("start_bundle_booking", { ...args, p_payments: [retainer()] })).toMatchObject([
      { outcome: "other-booking" },
    ]);
    expect(await rowsOf(held)).toHaveLength(1);
    expect((await readProject(p.id, "package")).package).toBe("Premium");
  });

  test("a project's own day stays, whatever is posted for it, and its payment goes by it", async ({ adminRequest }) => {
    const day = inMonths(5);
    const p = await newProject(adminRequest, "own day", { eventDate: day });
    await patchProject(p.id, { status: "booked", package: "Signature", project_name: "Lane maternity" });
    const later = inMonths(8);
    const id = await start(adminRequest, p, "maternity-newborn", { days: [inMonths(2), later] });
    expect((await rowsOf(id)).map(shapeOf)).toEqual([
      { service: "maternity", package: "Maternity + Newborn", included: null, date: day, name: "Lane maternity", status: "booked" },
      { service: "newborn", package: null, included: "Maternity + Newborn", date: later, name: null, status: "booked" },
    ]);
    expect(await dueOf(id)).toEqual([null, day, later]);
  });

  test("a date in words stays when no day is picked, and its payment has no due day", async ({ adminRequest }) => {
    const p = await newProject(adminRequest, "words");
    await patchProject(p.id, { event_date: "Fall 2027" });
    const id = await start(adminRequest, p, "maternity-newborn", { days: [null, null] });
    expect((await readProject(p.id, "event_date")).event_date).toBe("Fall 2027");
    expect(await dueOf(id)).toEqual([null, null, null]);

    const q = await newProject(adminRequest, "words picked");
    await patchProject(q.id, { event_date: "Fall 2027" });
    const day = inMonths(10);
    const picked = await start(adminRequest, q, "maternity-newborn", { days: [day, null] });
    expect((await readProject(q.id, "event_date")).event_date).toBe(day);
    expect(await dueOf(picked)).toEqual([null, day, null]);
  });

  test("from the newborn, with its day alone or none at all, no payment has a due day and the maternity is the one added", async ({ adminRequest }) => {
    for (const day of [inMonths(6), undefined]) {
      const p = await newProject(adminRequest, `newborn ${day ? "dated" : "undated"}`, {
        serviceType: "newborn",
        ...(day ? { eventDate: day } : {}),
      });
      const id = await start(adminRequest, p, "maternity-newborn", { days: [null, null] });
      expect((await rowsOf(id)).map((r) => [r.id === p.id, r.service_type, r.event_date || null])).toEqual([
        [true, "newborn", day ?? null],
        [false, "maternity", null],
      ]);
      expect(await dueOf(id)).toEqual([null, null, null]);
    }
  });

  test("an Essentials project becomes the engagement session, and the proposal is added with its own name", async ({ adminRequest }) => {
    const p = await newProject(adminRequest, "essentials", { serviceType: "engagements-couples" });
    await patchProject(p.id, { package: "Essentials", status: "proposal-sent" });
    const [proposal, engagement] = [inMonths(2), inMonths(5)];
    const id = await start(adminRequest, p, "proposal-engagement", { days: [proposal, engagement] });
    // As bundle-forms.spec.ts seeds the two, so each opens its own form.
    expect((await rowsOf(id)).map(shapeOf)).toEqual([
      { service: "engagements-couples", package: "Proposal + Engagement", included: null, date: engagement, name: null, status: "proposal-sent" },
      { service: "engagements-couples", package: null, included: "Proposal + Engagement", date: proposal, name: "Surprise proposal", status: "proposal-sent" },
    ]);
    expect(await dueOf(id)).toEqual([null, proposal, engagement]);
    expect(await notesOf(p.id)).toContain("Started Proposal + Engagement: 2 sessions, $700. The package was Essentials.");
  });

  test("the log names the package it replaced, so it can be picked again", async ({ adminRequest }) => {
    const p = await newProject(adminRequest, "replaced");
    await patchProject(p.id, { package: "Premium" });
    await start(adminRequest, p, "maternity-newborn");
    expect(await notesOf(p.id)).toContain("Started Maternity + Newborn: 2 sessions, $1,200. The package was Premium.");
  });
});

// ── The pages ──

const details = (id: string) => `/admin/projects/${id}?tab=details`;
const panelOf = (page: Page) => page.locator("#booking");
const formOf = (page: Page) => panelOf(page).getByRole("form", { name: "Start a bundle", exact: true });
const says = (part: ReturnType<Page["locator"]>, text: string) =>
  expect(part.getByRole("status").getByText(text, { exact: true })).toBeVisible();
const dateFor = (form: ReturnType<typeof formOf>, session: string) =>
  form.getByRole("textbox", { name: `Date (optional) for ${session}`, exact: true });
// A day as it's typed into a date box, which adds the slashes.
const typedDay = (iso: string) => iso.replace(/(\d{4})-(\d{2})-(\d{2})/, "$2$3$1");

test.describe("picking and starting a bundle on the project page", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("picked as the package in Details, the Overview names it and the form has it picked; another service clears it, and in a booking it isn't offered", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await newProject(adminRequest, "picked");
    await page.goto(details(p.id));
    const pkg = page.locator("#a-package");
    await expect(formOf(page).getByLabel("Bundle", { exact: true })).toHaveValue("");
    const own = services.find((s) => s.slug === "maternity")!.packages.map((x) => x.name);
    const options = async () => (await pkg.locator("option").allTextContents()).filter((o) => own.includes(o) || o.includes(" + "));
    expect(await options()).toEqual([...own, "Maternity + Newborn", "Maternity + First Year"]);

    // A service whose own packages don't have it.
    await pkg.selectOption({ label: "Maternity + Newborn" });
    await page.locator("#a-service").selectOption("newborn");
    await expect(pkg).toHaveValue("");
    expect((await pkg.locator("option").allTextContents()).filter((o) => o === "First Year Bundle")).toHaveLength(1);
    await page.locator("#a-service").selectOption("maternity");

    await pkg.selectOption({ label: "Maternity + Newborn" });
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
    expect((await readProject(p.id, "package")).package).toBe("Maternity + Newborn");
    await expect(formOf(page).getByLabel("Bundle", { exact: true })).toHaveValue("maternity-newborn");
    await expect(formOf(page).getByLabel("Booking name")).toHaveValue("Maternity + Newborn");

    // With no message from them, and above one.
    await page.goto(`/admin/projects/${p.id}`);
    await expect(page.getByText("Bundle: Maternity + Newborn", { exact: true })).toBeVisible();
    await expect(page.getByText("No inquiry message on this project.")).toBeVisible();
    await patchProject(p.id, { inquiry_message: "Hello from the test." });
    await page.reload();
    await expect(page.getByText("Hello from the test.")).toBeVisible();
    await expect(page.getByText("Bundle: Maternity + Newborn", { exact: true })).toHaveCount(1);

    const id = await start(adminRequest, p, "maternity-newborn");
    await page.goto(`/admin/projects/${p.id}`);
    await expect(page.getByText("Hello from the test.")).toBeVisible();
    await expect(page.getByText("Bundle: Maternity + Newborn", { exact: true })).toHaveCount(0);
    await page.goto(details(p.id));
    await expect(pkg).toHaveValue("Maternity + Newborn");
    expect(await options()).toEqual([...own, "Maternity + Newborn"]);
    await expect(formOf(page)).toHaveCount(0);
    const newborn = (await rowsOf(id)).find((r) => r.id !== p.id)!;
    await page.goto(details(newborn.id));
    await expect(pkg).toHaveValue("included:Maternity + Newborn");
    expect((await pkg.locator("option").allTextContents()).filter((o) => o.startsWith("Maternity + "))).toEqual([]);
  });

  test("the form shows what it will write, starts the booking, and a save after it keeps the package, the name and the day", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const partner = { email: stampedAddress("bundle form partner"), name: "Sam Lane" };
    const p = await newProject(adminRequest, "form", { partner });
    await patchProject(p.id, {
      package: "Premium",
      event_date: "Fall 2027",
      add_ons: [{ id: "a1", name: "Hand-tied newborn wrap (yours to keep)", price: "$50" }],
    });
    await newProject(adminRequest, "form other", { email: p.email, serviceType: "newborn", partner });
    await page.goto(details(p.id));
    const form = formOf(page);
    const bundle = form.getByLabel("Bundle", { exact: true });
    await expect(bundle.locator("option")).toHaveText(["Select a bundle", "Maternity + Newborn", "Maternity + First Year"]);
    await expect(form.getByRole("button", { name: /^Start / })).toHaveCount(0);

    await bundle.selectOption({ label: "Maternity + Newborn" });
    await expect(form.getByLabel("Booking name")).toHaveValue("Maternity + Newborn");
    await expect(form.getByText("The client sees this name in their portal.")).toBeVisible();
    const rows = form.getByRole("region", { name: "Sessions" }).getByRole("listitem");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("Signature maternity session");
    await expect(rows.nth(0)).toContainText("This project");
    await expect(rows.nth(0)).toContainText("Fall 2027");
    await expect(rows.nth(1)).toContainText("Newborn In-Home session");
    await expect(rows.nth(1)).not.toContainText("This project");
    for (const words of [
      "Total $1,200, in 2 payments of $600. The first is split into a $240 retainer and $360. Separately $1,300.",
      `They also have a ${serviceTitle("newborn")} project. To use it, turn this into a booking, add that project, then set the package and total.`,
      "Premium will be replaced by Maternity + Newborn.",
      "The total leaves out this project's add-ons: Hand-tied newborn wrap (yours to keep), $50.",
      "The client will see 2 sessions, the total and 3 payments in the portal right away.",
    ]) {
      await expect(form.getByText(words, { exact: true }), words).toBeVisible();
    }

    // Another bundle and back: the name follows, and the days picked stay.
    const [first, second] = [inMonths(3), inMonths(6)];
    await dateFor(form, "Signature maternity session").fill(typedDay(first));
    await bundle.selectOption({ label: "Maternity + First Year" });
    await expect(form.getByLabel("Booking name")).toHaveValue("Maternity + First Year");
    await expect(rows).toHaveCount(4);
    await bundle.selectOption({ label: "Maternity + Newborn" });
    await expect(dateFor(form, "Signature maternity session")).toHaveValue(formatTyped(first));

    // A day half typed isn't dropped.
    const button = form.getByRole("button", { name: "Start Maternity + Newborn", exact: true });
    await dateFor(form, "Newborn In-Home session").fill("0110");
    await button.click();
    await expect(form.getByText("Enter the full date, like 06/07/2027, or leave it blank.")).toBeVisible();
    expect((await readProject(p.id, "bundle_id")).bundle_id).toBeNull();
    await dateFor(form, "Newborn In-Home session").fill(typedDay(second));
    const label = stamp("form");
    await form.getByLabel("Booking name").fill(label);
    await button.click();

    // The page shows the booking, with the line where its name is.
    await says(panelOf(page), "Started. 2 sessions, $1,200: a $240 retainer, then $360 and $600.");
    await expect(panelOf(page).locator("#booking-name")).toHaveValue(label);
    await expect(panelOf(page).getByRole("region", { name: "Sessions" }).getByRole("listitem")).toHaveCount(2);
    await expect(form).toHaveCount(0);
    const id = String((await readProject(p.id, "bundle_id")).bundle_id);
    expect(await dueOf(id)).toEqual([null, first, second]);
    expect((await moneyOf(id)).total_cents).toBe(120_000);

    // The project form was open the whole time.
    await expect(page.locator("#a-package")).toHaveValue("Maternity + Newborn");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
    expect(await readProject(p.id, "package, event_date")).toEqual({ package: "Maternity + Newborn", event_date: first });
  });

  test("the project form keeps what was typed before a start, and an older copy of the page never undoes one", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await newProject(adminRequest, "form open", { serviceType: "engagements-couples" });
    await patchProject(p.id, { package: "Surprise Proposal" });
    const saved = () => readProject(p.id, "project_name, package, event_date, phone, guest_count");
    const day = inMonths(3);

    // Another copy of the page, open since before the start.
    const older = await page.context().newPage();
    await older.goto(details(p.id));
    await expect(older.locator("#a-package")).toHaveValue("Surprise Proposal");

    // A phone number typed and not saved, then the start.
    await page.goto(details(p.id));
    await page.locator("#a-phone").fill("7035550177");
    const form = formOf(page);
    await form.getByLabel("Bundle", { exact: true }).selectOption({ label: "Proposal + Engagement" });
    await dateFor(form, "Surprise proposal").fill(typedDay(day));
    await form.getByRole("button", { name: "Start Proposal + Engagement", exact: true }).click();
    await says(panelOf(page), "Started. 2 sessions, $700: a $140 retainer, then $210 and $350.");
    const started = { project_name: "Surprise proposal", package: "Proposal + Engagement", event_date: day };
    expect(await saved()).toMatchObject({ ...started, phone: null });

    // The form has what the start wrote beside what was typed, and saves both.
    await expect(page.locator("#a-project-name")).toHaveValue("Surprise proposal");
    await expect(page.locator("#a-phone")).toHaveValue(/703.*555.*0177/);
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
    const after = await saved();
    expect(after).toMatchObject(started);
    expect(String(after.phone).replace(/\D/g, "")).toMatch(/7035550177$/);

    // The older copy sends only what's changed on it.
    await older.getByLabel("Guest count").fill("2");
    await older.getByRole("button", { name: "Save changes" }).click();
    await expect(older.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
    expect(await saved()).toEqual({ ...after, guest_count: 2 });
    await older.close();
  });

  test("a project's day shows with no field, the note says a surprise leaves the partner out, and two alike have names of their own", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const day = "2028-03-04";
    const partner = { email: stampedAddress("bundle surprise partner"), name: "Sam Lane" };
    const p = await newProject(adminRequest, "surprise", { serviceType: "engagements-couples", eventDate: day, partner });
    await patchProject(p.id, { package: "Proposal + Engagement" });
    await page.goto(details(p.id));
    const form = formOf(page);
    await expect(form.getByText("March 4, 2028. To change it, use Event date on this page.", { exact: true })).toBeVisible();
    await expect(dateFor(form, "Surprise proposal")).toHaveCount(0);
    await expect(dateFor(form, "Essentials engagement session")).toBeVisible();
    await expect(
      form.getByText("Their partner is left out until the day has passed.", { exact: true }),
    ).toBeVisible();

    const family = await newProject(adminRequest, "two alike", { serviceType: "family-portraits" });
    await patchProject(family.id, { package: "Family Twice a Year" });
    await page.goto(details(family.id));
    for (const n of [1, 2]) await expect(dateFor(form, `Signature family session (${n})`)).toBeVisible();
  });

  test("where it can't start, the card says why or has no such form, and a price changed while it was open is refused", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await newProject(adminRequest, "cannot");
    const form = formOf(page);
    await patchProject(p.id, {
      documents: [{ id: "c", type: "contract", label: "Contract", url: "https://links.example.com/c", uploadedBy: "julian" }],
    });
    await page.goto(details(p.id));
    await expect(
      form.getByText("This project has its own contract or invoice. Turn it into a booking and move those first.", { exact: true }),
    ).toBeVisible();
    await expect(form.getByRole("combobox")).toHaveCount(0);

    for (const columns of [
      { documents: [], status: "planning" },
      { documents: [], status: "in-conversation", service_type: "weddings" },
    ]) {
      await patchProject(p.id, columns);
      await page.reload();
      await expect(panelOf(page).getByRole("heading", { name: "Turn into a booking" })).toBeVisible();
      await expect(form, JSON.stringify(columns)).toHaveCount(0);
    }

    // The route answers for the total the form showed.
    await patchProject(p.id, { service_type: "maternity", package: "Maternity + Newborn" });
    await page.reload();
    await page.route(`**${ROUTE}`, async (route) => {
      const data = route.request().postDataJSON() as Record<string, unknown>;
      await route.continue({ postData: JSON.stringify({ ...data, totalCents: 115_000 }) });
    });
    await form.getByRole("button", { name: "Start Maternity + Newborn", exact: true }).click();
    await expect(form.getByRole("alert").getByText("The price changed. Reload the page.", { exact: true })).toBeVisible();
    expect((await readProject(p.id, "bundle_id")).bundle_id).toBeNull();
  });

  test("a session with a bundle's own name is listed with its client's, on the board alone", async ({ adminRequest, adminPage: page }) => {
    const p = await newProject(adminRequest, "listed", { serviceType: "newborn" });
    const id = await start(adminRequest, p, "first-year");
    await page.goto(`/admin/projects?q=${encodeURIComponent(p.email)}`);
    const [sitter, cake] = (await rowsOf(id)).slice(1);
    for (const [row, name] of [[sitter, "6-month sitter session"], [cake, "1-year cake smash"]] as const) {
      const card = page.locator(`a[href="/admin/projects/${row.id}"]`);
      await expect(card.getByText(`${name} · ${p.name}`, { exact: true }).first(), name).toBeVisible();
    }
    await page.goto(`/admin/projects/${sitter.id}`);
    await expect(page.getByRole("heading", { level: 1 })).not.toContainText(" · ");
  });
});

// A day as its box shows it.
function formatTyped(iso: string): string {
  return iso.replace(/(\d{4})-(\d{2})-(\d{2})/, "$2/$3/$1");
}

test.describe("a bundle's booking afterwards", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const copyButton = (page: Page) => panelOf(page).getByRole("button", { name: /^(Copy contract details|Copied)$/ });
  // Presses Copy and answers what is on the clipboard.
  async function copied(page: Page): Promise<string> {
    await copyButton(page).click();
    await expect(copyButton(page)).toHaveText("Copied");
    return page.evaluate(() => navigator.clipboard.readText());
  }
  const lineOf = (text: string, start: string) => text.split("\n").find((l) => l.startsWith(start));

  test("Copy puts the contract details on the clipboard, at the prices of December 24 for a project from before it, and the line says what's left", async ({
    adminRequest,
    adminPage: page,
  }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const day = inMonths(4);
    const p = await newProject(adminRequest, "copy", { eventDate: day });
    await patchProject(p.id, { created_at: "2026-11-01T15:00:00Z", package: "Maternity + Newborn" });
    await page.goto(details(p.id));
    await expect(formOf(page).getByText(/ Separately \$1,300\.$/)).toBeVisible();
    await expect(copyButton(page)).toHaveCount(0);

    const id = await start(adminRequest, p, "maternity-newborn");
    await page.goto(details(p.id));
    const text = await copied(page);
    expect(text.startsWith("Booked for: [")).toBe(true);
    expect(lineOf(text, "Bundle:")).toBe("Bundle: Maternity + Newborn, 2 sessions");
    expect(lineOf(text, "Session 1:")).toBe(
      `Session 1: Signature maternity session, ${formatHumanDate(day)}, 90 minutes, at least 75 images, [place]. Price if booked alone: $600`,
    );
    expect(lineOf(text, "Session 2:")).toBe(
      "Session 2: Newborn In-Home session, [when], 2 hours, at least 60 images, [place]. Price if booked alone: $700",
    );
    expect(lineOf(text, "Total price:")).toBe("Total price: $1,200");
    expect(lineOf(text, "Retainer:")).toBe(
      "Retainer: $240 (20% of the total), due when this Contract is signed, unless already paid",
    );
    expect(lineOf(text, "Payment plan:")).toBe("Payment plan: Set payments of $600 and $600");
    await expect(
      panelOf(page).getByText("Still to fill in: who it's for, session 2's date, both places, the delivery time.", { exact: true }),
    ).toBeVisible();

    // Its own total and payments stand, whatever the bundle costs today.
    const money = await moneyOf(id);
    await bookingMoney(id, {
      total_cents: 115_000,
      payments: money.payments.map((x, i) => ({ ...x, amountCents: [23_000, 34_500, 57_500][i] })),
    });
    await page.reload();
    const older = await copied(page);
    expect(lineOf(older, "Total price:")).toBe("Total price: $1,150");
    expect(lineOf(older, "Retainer:")).toContain("$230 (20% of the total)");
    expect(lineOf(older, "Payment plan:")).toBe("Payment plan: Set payments of $575 and $575");
    expect((await moneyOf(id)).total_cents).toBe(115_000);
  });

  test("an add-on is on its own line of the contract, never in the total", async ({ adminRequest, adminPage: page }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const p = await newProject(adminRequest, "add-on", { serviceType: "newborn" });
    await patchProject(p.id, { add_ons: [{ id: "a1", name: "Hand-tied newborn wrap (yours to keep)", price: "$50" }] });
    const id = await start(adminRequest, p, "maternity-newborn");
    expect((await moneyOf(id)).total_cents).toBe(120_000);
    expect((await paymentsOf(id)).map((x) => x[2])).toEqual([24_000, 36_000, 60_000]);
    await page.goto(details(p.id));
    const text = await copied(page);
    expect(lineOf(text, "Add-ons:")).toBe("Add-ons: Hand-tied newborn wrap (yours to keep), $50");
    expect(lineOf(text, "Total price:")).toBe("Total price: $1,200");
    // The definition's order, whichever session the project was.
    expect(lineOf(text, "Session 1:")).toContain("Signature maternity session");
    await expect(panelOf(page).getByText(/ Check that the total covers the add-ons\.$/)).toBeVisible();
  });

  test("a session swapped for another package: Copy describes the new one, the total stands, and no session is said to be missing", async ({
    adminRequest,
    adminPage: page,
  }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const p = await newProject(adminRequest, "swapped");
    const id = await start(adminRequest, p, "maternity-newborn");
    const before = await moneyOf(id);
    await page.goto(details(p.id));
    await page.locator("#a-package").selectOption({ label: "Premium" });
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
    await expect(
      panelOf(page).getByText(/ Session 1 is Premium, not the bundle's Signature\. Check the total\.$/),
    ).toBeVisible();
    expect(lineOf(await copied(page), "Session 1:")).toBe(
      "Session 1: Premium maternity session, [when], 2 hours, at least 100 images, [place]. Price if booked alone: $900",
    );
    expect(await moneyOf(id)).toEqual(before);
    await expect(panelOf(page).getByText(/^No session in /)).toHaveCount(0);
  });

  test("Take out says the total and payments are his to change, and the package of the session that held the bundle; Copy has one session fewer", async ({
    adminRequest,
    adminPage: page,
  }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const p = await newProject(adminRequest, "taken out");
    const label = stamp("taken out");
    const id = await start(adminRequest, p, "maternity-newborn", { label });
    const newborn = (await rowsOf(id)).find((r) => r.id !== p.id)!;
    await page.goto(details(p.id));
    const sessions = panelOf(page).getByRole("region", { name: "Sessions" }).getByRole("listitem");
    const own = sessions.filter({ has: page.locator('a[aria-current="page"]') });
    const other = sessions.filter({ hasNot: page.locator('a[aria-current="page"]') });
    const ask = async (row: typeof own, accept: boolean) => {
      const asked = new Promise<string>((resolve) =>
        page.once("dialog", (dialog) => {
          resolve(dialog.message());
          void (accept ? dialog.accept() : dialog.dismiss());
        }),
      );
      await row.getByRole("button", { name: /^Take out / }).click();
      return asked;
    };
    const stays = `Its mail and files stay with it. The booking's payments, plan, package and total stay with ${label}. Change the total and payments yourself.`;
    expect(await ask(own, false)).toMatch(new RegExp(`${escaped(stays)} Then change its package in Details\\.$`));
    expect(await ask(other, true)).toMatch(new RegExp(`${escaped(stays)}$`));
    await expect(sessions).toHaveCount(1);
    expect((await readProject(newborn.id, "bundle_id")).bundle_id).toBeNull();
    expect((await moneyOf(id)).total_cents).toBe(120_000);
    const text = await copied(page);
    expect(lineOf(text, "Bundle:")).toBe("Bundle: Maternity + Newborn, 1 session");
    expect(lineOf(text, "Session 2:")).toBeUndefined();
  });

  test("a package typed Mat/Newborn has no Copy, and the plan offers the bundle's own name while its sessions fit", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await newProject(adminRequest, "typed");
    const newborn = await newProject(adminRequest, "typed newborn", { email: p.email, serviceType: "newborn" });
    const id = await newBooking(adminRequest, [p, newborn], stamp("typed"));
    await patchProject(p.id, { package: "Mat/Newborn" });
    await patchProject(newborn.id, { included_in: "Mat/Newborn" });
    await bookingMoney(id, { package_name: "Mat/Newborn", total_cents: 120_000 });
    await page.goto(details(p.id));
    const plan = panelOf(page).getByRole("form", { name: "Plan" });
    await expect(plan.getByLabel("Package (optional)")).toHaveValue("Mat/Newborn");
    await expect(copyButton(page)).toHaveCount(0);
    await plan.getByRole("button", { name: "Use Maternity + Newborn", exact: true }).click();
    await expect(plan.getByLabel("Package (optional)")).toHaveValue("Maternity + Newborn");
    await plan.getByRole("button", { name: "Save plan" }).click();
    await says(plan, "Saved.");
    await expect(copyButton(page)).toBeVisible();

    // One session swapped is no longer that bundle.
    await bookingMoney(id, { package_name: "Mat/Newborn" });
    await patchProject(newborn.id, { included_in: null, package: "Cake Smash" });
    await page.reload();
    await expect(plan.getByLabel("Package (optional)")).toHaveValue("Mat/Newborn");
    await expect(plan.getByRole("button", { name: "Use Maternity + Newborn", exact: true })).toHaveCount(0);
  });
});

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
