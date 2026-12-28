import { randomUUID } from "node:crypto";
import { test as pure, type Page } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { advanceToLastSection, satisfyVisible } from "./support/questionnaire";
import { formKeyFor } from "./support/auth-secret";
import { newBooking } from "./support/bookings";
import { newProject, patchProject, stampedAddress } from "./support/test-store";
import { serviceNoun } from "../../src/lib/project-name";
import { bundleSiblings, siblingForm } from "../../src/lib/questionnaire-bundles";
import { listQuestionnaires, type Field } from "../../src/lib/questionnaires";

// Every bundled service's questionnaire ends with the same generated
// "Related sessions" prompt, listing the other services in its bundle group.
// To reach that final section without coupling to the exact schema, the shared
// details are prefilled via the address and a generic filler satisfies
// whatever required date / radio gates each intermediate section has, then
// advances. The thank-you then offers each sibling's questionnaire with the
// answers it also asks for carried in its address, never the package or the
// date (each names this session's), and the page never prefills either from
// an address, an older link's included. After a trusted submit (the
// project's key), a sibling the address has an open project for links to
// that project's keyed form, which opens with what the project knows; after a
// keyless one the links are plain. On a booking's session the thank-you links
// only the booking's other services, each to its first open session with no
// answers, under "Your other sessions". What a link is called and carries is
// siblingForm's (src/lib/questionnaire-bundles.ts), worked out on the server.

pure("every form hands another the answers both ask for, and never a file, a package, a date or a contact detail", () => {
  const forms = listQuestionnaires().map((q) => ({ slug: q.slug, fields: q.sections.flatMap((s) => s.fields) }));
  expect(forms).toHaveLength(14);
  const stays = (f: Field) =>
    ["file", "package", "date", "email", "tel"].includes(f.type) || /email|phone/i.test(f.id) || f.id === "bundleInterest";
  for (const from of forms) {
    for (const to of forms.filter((f) => f !== from)) {
      const asks = (id: string) => [from, to].map(({ fields }) => fields.filter((f) => f.id === id));
      const both = new Set(from.fields.map((f) => f.id).filter((id) => asks(id).every((fields) => fields.length)));
      const { noun, carries } = siblingForm(from.slug, to.slug);
      expect([...carries].sort(), `${from.slug} to ${to.slug}`).toEqual(
        [...both].filter((id) => !asks(id).flat().some(stays)).sort(),
      );
      expect(carries, `${from.slug} to ${to.slug}`).toContain("fullName");
      expect(noun).toBe(serviceNoun(to.slug));
    }
  }
});

test("questionnaire: a bundled service ends with the consistent bundle prompt", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "10.99.22.1" });
  const params = new URLSearchParams({
    fullName: "Bundle Prompt Test",
    email: "bundle-prompt@example.com",
    phone: "(703) 555-7777",
    bookingStatus: "I'm already booked, let's plan",
  });
  await page.goto(`/questionnaire/maternity?${params.toString()}`);

  await advanceToLastSection(page);

  await expect(
    page.getByRole("heading", { name: "Related sessions" }),
  ).toBeVisible();
  await expect(
    page.getByText(/Interested in adding any of these/i),
  ).toBeVisible();
  // A maternity bundle sibling renders as an option.
  await expect(page.getByText(/Newborn/i).first()).toBeVisible();
  // Not every pair it lists has a bundle, so it promises no saving.
  await expect(page.getByText("Many clients pair these sessions together.")).toBeVisible();
  await expect(page.getByText(/bundling can save|save you/i)).toHaveCount(0);
});

test("questionnaire: a non-bundled service has no bundle prompt", async ({
  page,
}) => {
  // Graduation isn't in any bundle group, so it never gets the section.
  await page.goto("/questionnaire/graduation");
  await expect(page.getByText("Related sessions")).toHaveCount(0);
});

// Walks the open questionnaire to its end and submits it; answers the route's
// reply.
async function submitWalked(page: Page): Promise<Record<string, unknown>> {
  await advanceToLastSection(page);
  await satisfyVisible(page);
  const submitted = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/questionnaire" && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Submit questionnaire" }).click();
  const res = await submitted;
  expect(res.status(), await res.text()).toBe(200);
  await expect(page.getByRole("heading", { name: "Thank you." })).toBeVisible();
  return (await res.json()) as Record<string, unknown>;
}

// The address a sibling's "Continue planning" button on the thank-you links to.
async function siblingLink(page: Page, service: string): Promise<URL> {
  const noun = serviceNoun(service)!.toLowerCase();
  const href = await page.getByRole("link", { name: new RegExp(`^Continue planning your ${noun}\\b`) }).getAttribute("href");
  expect(href, `no link to ${service}`).toBeTruthy();
  return new URL(href!, "http://localhost");
}

test("questionnaire: a keyless submit's sibling links carry the answers as before, with no project or key, and never the package or the date", async ({
  page,
}) => {
  test.slow();
  const params = new URLSearchParams({
    fullName: "Bundle Keyless",
    email: stampedAddress("bundle keyless"),
    phone: "(703) 555-7777",
    bookingStatus: "I'm already booked, let's plan",
  });
  await page.goto(`/questionnaire/maternity?${params.toString()}`);
  let answers: Record<string, unknown> = {};
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/questionnaire" && r.method() === "POST") answers = r.postDataJSON().answers;
  });
  const reply = await submitWalked(page);
  expect(reply).not.toHaveProperty("siblings");
  await expect(page.getByText("Booking more than one session?", { exact: true })).toBeVisible();

  // Each link holds the answers just given that its form asks for too, and
  // nothing else.
  await expect(page.getByRole("link", { name: /^Continue planning your / })).toHaveCount(bundleSiblings("maternity").length);
  for (const service of bundleSiblings("maternity")) {
    const given = siblingForm("maternity", service).carries.filter((id) => id in answers);
    const { searchParams } = await siblingLink(page, service);
    expect([...new Set(searchParams.keys())].sort(), service).toEqual(given.sort());
    for (const id of given) expect(searchParams.getAll(id), `${service}: ${id}`).toEqual([answers[id]].flat());
  }

  const link = await siblingLink(page, "newborn");
  expect(link.pathname).toBe("/questionnaire/newborn");
  expect(link.searchParams.has("project")).toBe(false);
  expect(link.searchParams.has("key")).toBe(false);
  expect(link.searchParams.get("fullName")).toBe("Bundle Keyless");
  // The package and the date are this session's, so neither rides along.
  expect(link.searchParams.has("package")).toBe(false);
  expect(link.searchParams.has("eventDate")).toBe(false);
  // Contact details never ride in an address.
  expect(link.searchParams.has("email")).toBe(false);
  expect(link.searchParams.has("phone")).toBe(false);
});

test("questionnaire: a booking's other sessions the answer doesn't describe still link by project and key, and carry only what the page knows to", async ({
  page,
}) => {
  test.slow();
  const session = () => ({ project: randomUUID(), key: "0123456789abcdef" });
  const [described, bare, matching, broken] = [session(), session(), session(), session()];
  await page.route("**/api/questionnaire", (route) =>
    route.fulfill({
      json: {
        ok: true,
        attachedToProject: true,
        booking: true,
        siblings: {
          weddings: { ...described, noun: "Wedding", carries: ["fullName"] },
          // As the route answered before it named them.
          portraiture: bare,
          newborn: matching,
          graduation: { ...broken, noun: 7, carries: "fullName" },
        },
      },
    }),
  );
  const params = new URLSearchParams({
    fullName: "Bundle Older Answer",
    email: "bundle-older-answer@example.com",
    phone: "(703) 555-7777",
    bookingStatus: "I'm already booked, let's plan",
  });
  await page.goto(`/questionnaire/maternity?${params.toString()}`);
  await submitWalked(page);
  await expect(page.getByText("Your other sessions", { exact: true })).toBeVisible();

  const links = page.getByRole("link", { name: /^Continue planning your / });
  await expect(links).toHaveText([/your wedding\b/, /your portraiture\b/, /your newborn session\b/, /your graduation\b/]);
  const hrefs = await links.evaluateAll((all) => all.map((a) => a.getAttribute("href")!));
  const [wedding, portrait, newborn, graduation] = hrefs.map((href) => new URL(href, "http://localhost"));
  expect(wedding.pathname).toBe("/questionnaire/weddings");
  expect(Object.fromEntries(wedding.searchParams)).toEqual({ fullName: "Bundle Older Answer", ...described });
  // Outside maternity's own matches, so the page can't say what it's called or
  // asks.
  expect(portrait.pathname).toBe("/questionnaire/portraiture");
  expect(Object.fromEntries(portrait.searchParams)).toEqual(bare);
  expect(graduation.pathname).toBe("/questionnaire/graduation");
  expect(Object.fromEntries(graduation.searchParams)).toEqual(broken);
  // One of them, so the page knows both.
  expect(newborn.pathname).toBe("/questionnaire/newborn");
  expect(Object.fromEntries(newborn.searchParams)).toMatchObject({ fullName: "Bundle Older Answer", ...matching });
});

test("questionnaire: an older link carrying the package and the date prefills neither, and its other answers still prefill", async ({
  page,
}) => {
  const params = new URLSearchParams({
    fullName: "Bundle Older Link",
    email: stampedAddress("bundle older link"),
    phone: "(703) 555-7777",
    bookingStatus: "I'm already booked, let's plan",
    package: "Still deciding",
    eventDate: "2030-05-05",
  });
  await page.goto(`/questionnaire/maternity?${params.toString()}`);
  await expect(page.getByLabel("Your full name")).toHaveValue("Bundle Older Link");
  await page.getByRole("button", { name: /Next →/ }).click();
  await expect(page.getByLabel(/Which package are you booked into/)).toHaveValue("");
  await expect(page.locator("input#eventDate")).toHaveValue("");
});

test("questionnaire: after a trusted submit, the sibling the address has open links to its project's keyed form, which prefers the project's details and carries no package or date", async ({
  page,
  adminRequest,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  test.slow();
  const email = stampedAddress("bundle keyed");
  const maternity = await newProject(adminRequest, "Bundle maternity", { serviceType: "maternity", email });
  const newborn = await newProject(adminRequest, "Bundle newborn", { serviceType: "newborn", email });
  await patchProject(newborn.id, { phone: "(703) 555-0123" });

  const params = new URLSearchParams({
    project: maternity.id,
    key: formKeyFor(maternity.id),
    phone: "(703) 555-7777",
    bookingStatus: "I'm already booked, let's plan",
  });
  await page.goto(`/questionnaire/maternity?${params.toString()}`);
  await expect(page.getByLabel("Your full name")).toHaveValue(maternity.name);
  const reply = await submitWalked(page);
  expect(reply).toEqual({
    ok: true,
    attachedToProject: true,
    siblings: { newborn: { project: newborn.id, key: formKeyFor(newborn.id) } },
  });

  // The open sibling: its project and key, the answers it asks for, no package.
  const keyed = await siblingLink(page, "newborn");
  expect(keyed.pathname).toBe("/questionnaire/newborn");
  expect(keyed.searchParams.get("project")).toBe(newborn.id);
  expect(keyed.searchParams.get("key")).toBe(formKeyFor(newborn.id));
  expect(keyed.searchParams.get("fullName")).toBe(maternity.name);
  expect(keyed.searchParams.has("package")).toBe(false);
  expect(keyed.searchParams.has("eventDate")).toBe(false);
  // A sibling with no project of the address's links as before, with neither
  // the package nor the date either.
  const plain = await siblingLink(page, "family-portraits");
  expect(plain.searchParams.has("project")).toBe(false);
  expect(plain.searchParams.has("key")).toBe(false);
  expect(plain.searchParams.has("package")).toBe(false);
  expect(plain.searchParams.has("eventDate")).toBe(false);

  // Its page opens with the newborn project's details over the carried ones,
  // and no package, even one put in its address.
  keyed.searchParams.set("package", "Still deciding");
  await page.goto(`${keyed.pathname}${keyed.search}`);
  await expect(page.getByLabel("Your full name")).toHaveValue(newborn.name);
  await expect(page.getByLabel("Email address")).toHaveValue(email);
  await expect(page.getByLabel("Phone number")).toHaveValue("(703) 555-0123");
  await page.getByRole("button", { name: /Next →/ }).click();
  await expect(page.getByLabel(/Which package are you booked into/)).toHaveValue("");
});

test("questionnaire: after a trusted submit on a booking's session, the thank-you links each of the booking's other services to its first session with no answers, and nothing else", async ({
  page,
  adminRequest,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  test.slow();
  const email = stampedAddress("bundle booking");
  // Days a few years ahead, so every session stays upcoming whenever the
  // suite runs.
  const year = new Date().getFullYear();
  const session = (tag: string, serviceType: string, eventDate: string) =>
    newProject(adminRequest, `Bundle booking ${tag}`, { serviceType, eventDate, email });
  const maternity = await session("maternity", "maternity", `${year + 4}-02-01`);
  const newbornLater = await session("newborn later", "newborn", `${year + 5}-03-01`);
  const newbornSoon = await session("newborn soon", "newborn", `${year + 4}-12-01`);
  // Its bundle sibling, but answered already: no link.
  const family = await session("family", "family-portraits", `${year + 5}-06-01`);
  await patchProject(family.id, { questionnaire_snapshot: JSON.stringify({ fullName: family.name }) });
  // Outside the maternity bundle, but in the booking: a link.
  const portrait = await session("portrait", "portraiture", `${year + 5}-09-01`);
  await newBooking(adminRequest, [maternity, newbornLater, newbornSoon, family, portrait], `E2E Bundle booking ${Date.now()}`);
  // The address's newborn one-off, sooner than either session, outside the
  // booking: never linked from it.
  const outside = await session("newborn outside", "newborn", `${year + 4}-06-01`);

  const params = new URLSearchParams({
    project: maternity.id,
    key: formKeyFor(maternity.id),
    phone: "(703) 555-7777",
    bookingStatus: "I'm already booked, let's plan",
  });
  await page.goto(`/questionnaire/maternity?${params.toString()}`);
  await expect(page.getByLabel("Your full name")).toHaveValue(maternity.name);
  const reply = await submitWalked(page);
  expect(reply).toEqual({
    ok: true,
    attachedToProject: true,
    siblings: {
      newborn: { project: newbornSoon.id, key: formKeyFor(newbornSoon.id), ...siblingForm("maternity", "newborn") },
      portraiture: { project: portrait.id, key: formKeyFor(portrait.id), ...siblingForm("maternity", "portraiture") },
    },
    booking: true,
  });

  await expect(page.getByText("Your other sessions", { exact: true })).toBeVisible();
  await expect(page.getByText("Booking more than one session?")).toHaveCount(0);
  // The two links and no others: every one keyed, none from the bundle group
  // outside the booking.
  await expect(page.getByRole("link", { name: /^Continue planning your / })).toHaveCount(2);
  const newborn = await siblingLink(page, "newborn");
  const portraitLink = await siblingLink(page, "portraiture");
  for (const [link, to] of [
    [newborn, newbornSoon],
    [portraitLink, portrait],
  ] as const) {
    expect(link.searchParams.get("project")).toBe(to.id);
    expect(link.searchParams.get("key")).toBe(formKeyFor(to.id));
    expect(link.searchParams.get("project")).not.toBe(outside.id);
    expect(link.searchParams.get("fullName")).toBe(maternity.name);
    expect(link.searchParams.has("package")).toBe(false);
    expect(link.searchParams.has("eventDate")).toBe(false);
  }
  expect(newborn.pathname).toBe("/questionnaire/newborn");
  expect(portraitLink.pathname).toBe("/questionnaire/portraiture");
  await expect(page.getByRole("link", { name: /^Continue planning your family/ })).toHaveCount(0);
});
