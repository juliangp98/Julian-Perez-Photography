import { test, expect, hasTestStore } from "./support/fixtures";
import { ALERTS, headersOf, sentTo } from "./support/inbound";
import { newProject, readMessages } from "./support/test-store";

// Auth-guard coverage for the client portal: the login page, the proxy gate,
// invalid-token handling, and the anti-enumeration response, none of which
// need a client record. The full loop (request a link, verify it, use the
// session) runs against the test store in email-webhook.spec.ts, where a
// client signs in and writes on their project's thread. With the test store,
// a client's link is checked for who it comes from: the site's alerts
// address, since it isn't a message on their thread.

test("portal: login page renders the email form", async ({ page }) => {
  await page.goto("/portal");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByLabel("Email")).toBeVisible();
});

test("portal: protected page without a session redirects to login", async ({
  page,
}) => {
  await page.goto("/portal/dashboard");
  // The proxy bounces unauthenticated visitors back to /portal.
  await expect(page).toHaveURL(/\/portal(\?.*)?$/);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("portal: a project detail page without a session redirects to login", async ({
  page,
}) => {
  // Per-project routes live under /portal/projects/:id and are gated the same
  // way as the dashboard — an unauthenticated visitor is bounced to /portal.
  await page.goto("/portal/projects/any-id");
  await expect(page).toHaveURL(/\/portal(\?.*)?$/);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("portal: an invalid magic token redirects to login with an error", async ({
  page,
}) => {
  await page.goto("/portal/verify?token=not-a-real-token");
  await expect(page).toHaveURL(/\/portal\?error=invalid-link/);
  // Target the message text directly — Next's route-announcer also carries
  // role="alert", which would trip strict mode on a getByRole lookup.
  await expect(
    page.getByText(/invalid or has expired/i),
  ).toBeVisible();
});

test("portal: request-link returns a uniform response (no enumeration)", async ({
  request,
  fakes,
}) => {
  const res = await request.post("/api/portal/request-link", {
    headers: { "x-forwarded-for": "10.99.8.1" },
    data: { email: "definitely-not-a-client@example.com", hp_company: "" },
  });
  expect(res.status()).toBe(200);
  const json = await res.json();
  expect(json.ok).toBe(true);
  // No record has this email, so no link is generated, and the response
  // never reveals that.
  expect(json.devLink).toBeUndefined();
  expect(json.message).toMatch(/if that email matches/i);
  expect(await fakes.calls("resend")).toHaveLength(0);
});

test("portal: a client's sign-in link comes from the site's alerts address and leaves nothing on their thread", async ({
  adminRequest,
  request,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const p = await newProject(adminRequest, "sign-in sender");
  const res = await request.post("/api/portal/request-link", {
    data: { email: p.email, hp_company: "" },
  });
  expect(res.status()).toBe(200);
  const [link] = sentTo(await fakes.calls("resend"), p.email);
  expect(String(link?.body?.text)).toMatch(/\/portal\/verify\?token=/);
  // Not from julian@: a copy sent on to a thread address would pass as his.
  expect(link.body?.from).toBe(`Julian Perez Photography <${ALERTS}>`);
  expect(headersOf(link)["X-JPP-Sent-By"]).toBe("site");
  expect(await readMessages(p.id, "id")).toEqual([]);
});

test("portal: update rejects an unauthenticated request", async ({
  request,
}) => {
  const res = await request.post("/api/portal/update", {
    headers: { "x-forwarded-for": "10.99.8.2" },
    data: { phone: "555-1212" },
  });
  expect(res.status()).toBe(401);
});

test("portal: attach-document rejects an unauthenticated request", async ({
  request,
}) => {
  const res = await request.post("/api/portal/attach-document", {
    headers: { "x-forwarded-for": "10.99.8.3" },
    data: {
      url: "https://example.private.blob.vercel-storage.com/portal/x.pdf",
      label: "x.pdf",
    },
  });
  expect(res.status()).toBe(401);
});
