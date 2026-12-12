import type { Page } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { advanceToLastSection, satisfyVisible } from "./support/questionnaire";
import { formKeyFor } from "./support/auth-secret";
import { newProject, patchProject, stampedAddress } from "./support/test-store";
import { serviceNoun } from "../../src/lib/project-name";

// A6/C4 — every bundled service's questionnaire ends with the same generated
// "Related sessions" prompt, listing the OTHER services in its bundle group.
// To reach that final section without coupling to the exact schema, the shared
// details are prefilled via URL and a generic filler satisfies whatever
// required date / radio gates each intermediate section has, then advances.
// The thank-you then offers each sibling's questionnaire with the answers it
// also asks for carried in its address. After a trusted submit (the project's
// key), a sibling the address has an open project for links to that project's
// keyed form, which opens with what the project knows and carries no package;
// after a keyless one the links are plain.

test("questionnaire: a bundled service ends with the consistent bundle prompt", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "10.99.22.1" });
  const params = new URLSearchParams({
    fullName: "Bundle Prompt Test",
    email: "bundle-prompt@example.com",
    phone: "(703) 555-7777",
    bookingStatus: "I'm already booked, let's plan",
    package: "Still deciding",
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

test("questionnaire: a keyless submit's sibling links carry the answers as before, with no project or key", async ({
  page,
}) => {
  test.slow();
  const params = new URLSearchParams({
    fullName: "Bundle Keyless",
    email: stampedAddress("bundle keyless"),
    phone: "(703) 555-7777",
    bookingStatus: "I'm already booked, let's plan",
    package: "Still deciding",
  });
  await page.goto(`/questionnaire/maternity?${params.toString()}`);
  const reply = await submitWalked(page);
  expect(reply).not.toHaveProperty("siblings");

  const link = await siblingLink(page, "newborn");
  expect(link.pathname).toBe("/questionnaire/newborn");
  expect(link.searchParams.has("project")).toBe(false);
  expect(link.searchParams.has("key")).toBe(false);
  expect(link.searchParams.get("fullName")).toBe("Bundle Keyless");
  expect(link.searchParams.get("package")).toBe("Still deciding");
  // Contact details never ride in an address.
  expect(link.searchParams.has("email")).toBe(false);
  expect(link.searchParams.has("phone")).toBe(false);
});

test("questionnaire: after a trusted submit, the sibling the address has open links to its project's keyed form, which prefers the project's details and carries no package", async ({
  page,
  adminRequest,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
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
  // A sibling with no project of the address's links as before.
  const plain = await siblingLink(page, "family-portraits");
  expect(plain.searchParams.has("project")).toBe(false);
  expect(plain.searchParams.has("key")).toBe(false);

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
