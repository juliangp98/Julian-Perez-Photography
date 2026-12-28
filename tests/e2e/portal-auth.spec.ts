import { test, expect, hasTestStore, magicLinkFor } from "./support/fixtures";
import { ALERTS, bccOf, ccOf, ccTo, headersOf, sentTo, toOf } from "./support/inbound";
import { newProject, patchProject, readMessages, stampedAddress } from "./support/test-store";

// Auth-guard coverage for the client portal: the login page (what it says when
// a link couldn't be asked for included), the proxy gate, invalid-token
// handling, and the anti-enumeration response, none of which need a client
// record. The full loop (request a link, verify it, use the
// session) runs against the test store in email-webhook.spec.ts, where a
// client signs in and writes on their project's thread. With the test store,
// a client's link is checked for who it comes from: the site's alerts
// address, since it isn't a message on their thread. The partner saved on a
// project signs in the same way, by their own address or from the invite
// the owner sends them, and lands on the couple's project; an address on a
// project's Cc list gets the same answer as an unknown one, and no link.

test("portal: login page renders the email form", async ({ page }) => {
  await page.goto("/portal");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByLabel("Email")).toBeVisible();
});

// The portal's and the studio's sign-in are one form (PortalLoginForm).
for (const [where, path, api] of [
  ["portal", "/portal", "**/api/portal/request-link"],
  ["studio", "/admin", "**/api/admin/request-link"],
] as const) {
  test(`${where}: the sign-in form says a link is on its way only when the route has said so, and keeps the address otherwise`, async ({
    page,
  }) => {
    const TOO_MANY = "Too many requests. Wait a moment and try again.";
    const FAILED = "Something went wrong. Try again.";
    const sent = page.getByText(/sign-in link is on its way/);
    const email = page.getByLabel("Email");
    let answer: { status: number; json: unknown } | null = null;
    await page.route(api, (route) => (answer ? route.fulfill(answer) : route.abort()));
    await page.goto(path);
    await email.fill("avery.lane@example.com");
    for (const [given, line] of [
      [{ status: 429, json: { error: TOO_MANY } }, TOO_MANY],
      [{ status: 500, json: { error: "An internal detail" } }, FAILED],
      [{ status: 200, json: {} }, FAILED],
      [null, "Couldn't reach the site. Check your connection and try again."],
    ] as const) {
      answer = given;
      await page.getByRole("button", { name: "Send my sign-in link" }).click();
      await expect(page.getByRole("alert").filter({ hasText: line })).toBeVisible();
      await expect(email).toHaveValue("avery.lane@example.com");
      await expect(sent).toHaveCount(0);
    }
    answer = { status: 200, json: { ok: true } };
    await page.getByRole("button", { name: "Send my sign-in link" }).click();
    await expect(sent).toBeVisible();
  });
}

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
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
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

test("portal: the partner's sign-in link goes to them alone and lands on the couple's project; taken off, they get none", async ({
  adminRequest,
  request,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const partner = stampedAddress("auth partner");
  const p = await newProject(adminRequest, "partner sign-in", { partner: { email: partner, name: "Sam Lane" } });
  const res = await request.post("/api/portal/request-link", {
    data: { email: partner, hp_company: "" },
  });
  expect(res.status()).toBe(200);
  const calls = await fakes.calls("resend");
  const [link] = sentTo(calls, partner);
  expect(toOf(link)).toEqual([partner]);
  expect(ccOf(link)).toEqual([]);
  expect(bccOf(link)).toEqual([]);
  expect(link.body?.from).toBe(`Julian Perez Photography <${ALERTS}>`);
  // Nothing goes to the client, and nothing lands on the thread.
  expect(sentTo(calls, p.email)).toEqual([]);
  expect(await readMessages(p.id, "id")).toEqual([]);

  // The couple's one project opens straight away.
  const url = String(link.body?.text).match(/https?:\/\/\S+\/verify\?token=\S+/)?.[0];
  expect(url, "no sign-in link in the email").toBeTruthy();
  const landing = await request.get(url!, { maxRedirects: 0 });
  expect(landing.status()).toBe(307);
  expect(landing.headers()["set-cookie"]).toBeTruthy();
  expect(new URL(landing.headers().location ?? "", "http://localhost").pathname).toBe(`/portal/projects/${p.id}`);

  // Taken off the project, the same address gets the uniform answer and no
  // link.
  await patchProject(p.id, { partner_email: null });
  const before = (await fakes.calls("resend")).length;
  const again = await request.post("/api/portal/request-link", {
    data: { email: partner, hp_company: "" },
  });
  expect(again.status()).toBe(200);
  expect((await again.json()).message).toMatch(/if that email matches/i);
  expect(await fakes.calls("resend")).toHaveLength(before);
});

test("portal: an address on a project's Cc list gets the same answer as an unknown one, and no link", async ({
  adminRequest,
  request,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const planner = stampedAddress("auth planner");
  const p = await newProject(adminRequest, "cc sign-in", { cc: [planner] });
  expect(p.cc).toEqual([planner]);
  const before = (await fakes.calls("resend")).length;
  const unknown = await request.post("/api/portal/request-link", {
    data: { email: stampedAddress("auth nobody"), hp_company: "" },
  });
  const cc = await request.post("/api/portal/request-link", {
    data: { email: planner, hp_company: "" },
  });
  expect(cc.status()).toBe(200);
  expect(unknown.status()).toBe(200);
  expect(await cc.json()).toEqual(await unknown.json());
  const calls = await fakes.calls("resend");
  expect(calls).toHaveLength(before);
  expect(sentTo(calls, planner)).toEqual([]);
  expect(ccTo(calls, planner)).toEqual([]);
});

test("portal: the owner's invite signs the partner straight in to the couple's project, read as the partner", async ({
  adminRequest,
  page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const partner = stampedAddress("auth invite partner");
  const p = await newProject(adminRequest, "partner invite", { partner: { email: partner, name: "Sam Lane" } });
  const res = await adminRequest.post("/api/admin/people", {
    data: { projectId: p.id, action: "invite-partner", email: partner, key: crypto.randomUUID() },
  });
  expect(res.status(), await res.text()).toBe(200);
  expect(await res.json()).toEqual({ ok: true, invited: true });

  await page.goto(await magicLinkFor(partner));
  await expect(page).toHaveURL(new RegExp(`/portal/projects/${p.id}$`));
  await expect(page.getByRole("heading", { level: 1 })).toContainText(p.name);
  // The client's view of the project, with the partner's own details form.
  await expect(page.getByRole("region", { name: "Your next step" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Update the project’s details" })).toBeVisible();
  await expect(page.getByText("Shared with you")).toHaveCount(0);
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
