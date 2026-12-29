import { SignJWT } from "jose";
import { test, expect, hasTestStore, magicLinkFor, ADMIN_EMAIL, type FakeCall } from "./support/fixtures";
import { AUTH_SECRET } from "./support/auth-secret";
import { newProject } from "./support/test-store";
import { adminReturnPath } from "../../src/lib/auth";

// Admin area auth. Unlike the client portal (which needs a seeded record to
// sign in), admin sign-in only requires the ADMIN_EMAIL match — so the full
// magic-link loop is testable end-to-end here. The webServer sets
// ADMIN_EMAIL=admin@example.com (see playwright.config.ts). Sign-in returns to
// the studio page it was sent from, keeping only that page's own keys
// (adminReturnPath): the proxy's redirect carries it as `from`, the link
// carries it as `next`, and an expired link keeps it for the fresh one.

const PROJECT = "0f0e3c1a-1111-4222-8333-444455556666";

// The admin sign-in page's address, sent there from `from`.
const signInFrom = (from: string) => `/admin?from=${encodeURIComponent(from)}`;

test("admin: login page renders the email form", async ({ page }) => {
  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "Owner sign-in" })).toBeVisible();
  await expect(page.getByLabel("Email")).toBeVisible();
});

test("admin: protected page without a session redirects to login", async ({
  page,
}) => {
  await page.goto("/admin/projects");
  await expect(page).toHaveURL(signInFrom("/admin/projects"));
  await expect(page.getByRole("heading", { name: "Owner sign-in" })).toBeVisible();
});

test("admin: invalid magic token redirects to login with an error", async ({
  page,
}) => {
  await page.goto("/admin/verify?token=not-a-real-token");
  await expect(page).toHaveURL(/\/admin\?error=invalid-link/);
  await expect(page.getByText(/invalid or has expired/i)).toBeVisible();
});

test("admin: request-link reveals nothing for a non-admin email", async ({
  request,
  fakes,
}) => {
  const res = await request.post("/api/admin/request-link", {
    headers: { "x-forwarded-for": "10.99.9.1" },
    data: { email: "not-the-owner@example.com", hp_company: "" },
  });
  expect(res.status()).toBe(200);
  const json = await res.json();
  expect(json.ok).toBe(true);
  expect(json.devLink).toBeUndefined();
  // And no email went out.
  expect(await fakes.calls("resend")).toHaveLength(0);
});

test("admin: update rejects an unauthenticated request", async ({ request }) => {
  const res = await request.post("/api/admin/update", {
    headers: { "x-forwarded-for": "10.99.9.2" },
    data: { id: "x", fields: { status: "booked" } },
  });
  expect(res.status()).toBe(401);
});

test("admin: full sign-in loop reaches the projects dashboard", async ({
  page,
  request,
}) => {
  // 1. Request a link for the configured admin email; it arrives by email.
  await request.post("/api/admin/request-link", {
    data: { email: ADMIN_EMAIL, hp_company: "" },
  });

  // 2. Follow the link → sets the admin session and redirects to /admin/projects.
  await page.goto(await magicLinkFor(ADMIN_EMAIL));
  await expect(page).toHaveURL(/\/admin\/projects$/);

  // 3. The dashboard renders (store-agnostic — the heading is always present
  //    whether or not the Supabase store is configured in this environment).
  await expect(
    page.getByRole("heading", { name: "Projects", level: 1 }),
  ).toBeVisible();

  // The hub's own header, with the page it's on marked.
  const nav = page.getByRole("banner").getByRole("navigation", { name: "Main" });
  await expect(nav.getByRole("link", { name: "Projects", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();

  // 4. The Links page is reachable once signed in. 30s timeout: under the
  //    dev server the first navigation to this route triggers a cold compile
  //    that can outlast the configured assertion window on a fresh suite run.
  await expect(nav.getByRole("link")).toHaveText(["Projects", "Content", "Links"]);
  await nav.getByRole("link", { name: "Links", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Links", level: 1, exact: true }),
  ).toBeVisible({ timeout: 30_000 });
});

test("admin: logout is POST-only — a prefetch GET cannot end the session", async ({
  page,
  request,
}) => {
  // Sign in.
  await request.post("/api/admin/request-link", {
    data: { email: ADMIN_EMAIL, hp_company: "" },
  });
  await page.goto(await magicLinkFor(ADMIN_EMAIL));
  await expect(
    page.getByRole("heading", { name: "Projects", level: 1 }),
  ).toBeVisible();

  // A GET to the logout route — exactly what a `<Link>` prefetch would send —
  // must NOT clear the session. The route is POST-only, so it answers 405.
  const getLogout = await page.request.get("/admin/logout", {
    maxRedirects: 0,
  });
  expect(getLogout.status()).toBe(405);

  // Still authenticated after the prefetch-style GET.
  await page.goto("/admin/projects");
  await expect(
    page.getByRole("heading", { name: "Projects", level: 1 }),
  ).toBeVisible();

  // A deliberate POST actually signs out (303 back to the login).
  const postLogout = await page.request.post("/admin/logout", {
    maxRedirects: 0,
  });
  expect(postLogout.status()).toBe(303);

  // Now unauthenticated — the dashboard bounces to the admin login.
  await page.goto("/admin/projects");
  await expect(page).toHaveURL(signInFrom("/admin/projects"));
});

test("admin: sign-in returns only to a studio page, keeping only that page's own keys", () => {
  const id = "0f0e3c1a-1111-4222-8333-444455556666";
  const key = "0123456789abcdef";
  const project = `/admin/projects/${id}`;
  const kept: [string, string][] = [
    // Each page as it is.
    ["/admin/projects", "/admin/projects"],
    [project, project],
    [`${project}/client`, `${project}/client`],
    ["/admin/content", "/admin/content"],
    ["/admin/links", "/admin/links"],
    [`/files/${id}/${key}`, `/files/${id}/${key}`],
    // The board never keeps its search, or anything else.
    ["/admin/projects?q=Smith", "/admin/projects"],
    ["/admin/projects?service=weddings&q=x", "/admin/projects"],
    // A project keeps its tab, Compose template, link entry and thread filter, in that order.
    [`${project}?tab=links`, `${project}?tab=links`],
    [`${project}?doc=abc-123&q=x&compose=inquiry-reply&tab=messages`, `${project}?tab=messages&compose=inquiry-reply&doc=abc-123`],
    [`${project}?show=client&doc=abc-123&tab=messages`, `${project}?tab=messages&doc=abc-123&show=client`],
    [`${project}?tab=messages&show=attention`, `${project}?tab=messages&show=attention`],
    [`${project}?tab=links#top`, `${project}?tab=links`],
    // An unknown tab, template, entry or filter is dropped, and so is the Overview's empty tab.
    [`${project}?tab=nope&compose=not-a-template&doc=bad_entry&show=bogus`, project],
    [`${project}?tab=messages&show=bogus`, `${project}?tab=messages`],
    [`${project}?tab=messages&show=`, `${project}?tab=messages`],
    [`${project}?tab=`, project],
    [`${project}?doc=${"a".repeat(64)}`, `${project}?doc=${"a".repeat(64)}`],
    [`${project}?doc=${"a".repeat(65)}`, project],
    // View as client, Links and a file keep no query.
    [`${project}/client?tab=links`, `${project}/client`],
    ["/admin/links?tab=links", "/admin/links"],
    [`/files/${id}/${key}?download=1`, `/files/${id}/${key}`],
    // Content keeps its tab and guide service, in that order.
    ["/admin/content?service=weddings&tab=emails", "/admin/content?tab=emails&service=weddings"],
    ["/admin/content?tab=bogus&service=Not%20A%20Slug", "/admin/content"],
    // And the project a journal post starts from, by an id alone.
    [`/admin/content?tab=copy&project=${id}`, `/admin/content?tab=copy&project=${id}`],
    ["/admin/content?tab=copy&project=not-an-id", "/admin/content?tab=copy"],
    [`/admin/content?tab=copy&project=${id}&sessions=all`, `/admin/content?tab=copy&project=${id}&sessions=all`],
    [`/admin/content?tab=copy&project=${id}&sessions=two`, `/admin/content?tab=copy&project=${id}`],
  ];
  for (const [given, expected] of kept) expect(adminReturnPath(given), given).toBe(expected);

  for (const bad of [
    "/\t/evil.example",
    "/admin/links#x",
    "/admin/links\n",
    "/admin/links/",
    "/admin/projects/../links",
    ["/admin/links"],
    undefined,
    null,
    42,
    "https://evil.example/admin/links",
    "//evil.example/admin/links",
    "//",
    "/admin\\links",
    "\\/evil.example",
    "/admin/verify",
    "/admin/logout",
    "/api/x",
    "/admin",
    "/admin?from=/admin/links",
    "/admin/projects/not-an-id",
    "/ADMIN/links",
    "/admin/Links",
    // The portal's pages are the client's: a project's and a booking's.
    `/portal/projects/${id}`,
    `/portal/bookings/${id}`,
  ]) {
    expect(adminReturnPath(bad), JSON.stringify(bad)).toBeUndefined();
  }
});

test("signed out, a studio page sends the visitor to sign in with that page and its own keys, nothing else", async ({
  request,
}) => {
  const signInFor = async (path: string) => {
    const res = await request.get(path, { maxRedirects: 0 });
    expect(res.status(), path).toBe(307);
    const location = res.headers()["location"] ?? "";
    const url = new URL(location, "http://localhost");
    expect(url.pathname, path).toBe("/admin");
    return { location, query: [...url.searchParams] };
  };

  // A project's Links tab comes back as that path and tab alone.
  const project = await signInFor(`/admin/projects/${PROJECT}?tab=links`);
  expect(project.query).toEqual([["from", `/admin/projects/${PROJECT}?tab=links`]]);

  // The thread's filter comes back with its tab, and a filter that isn't one is dropped.
  const filtered = await signInFor(`/admin/projects/${PROJECT}?tab=messages&show=client`);
  expect(filtered.query).toEqual([["from", `/admin/projects/${PROJECT}?tab=messages&show=client`]]);
  const bogus = await signInFor(`/admin/projects/${PROJECT}?tab=messages&show=bogus`);
  expect(bogus.query).toEqual([["from", `/admin/projects/${PROJECT}?tab=messages`]]);
  expect(bogus.location).not.toContain("bogus");

  // The board's search never travels on.
  const board = await signInFor("/admin/projects?q=Smith");
  expect(board.query).toEqual([["from", "/admin/projects"]]);
  expect(board.location).not.toContain("Smith");
  expect(board.location).not.toContain("q=");
});

test("signing in from a project's Links tab lands back on it", async ({ adminRequest, page }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, `Admin return ${Date.now()}`);
  const path = `/admin/projects/${p.id}?tab=links`;
  await page.goto(path);
  await expect(page).toHaveURL(signInFrom(path));
  await page.getByLabel("Email").fill(ADMIN_EMAIL);
  await page.getByRole("button", { name: /send/i }).click();
  await expect(page.getByText(/sign-in link is on its way/)).toBeVisible();

  await page.goto(await magicLinkFor(ADMIN_EMAIL));
  await expect(page).toHaveURL(path);
  await expect(page.getByRole("navigation", { name: "Project" }).locator('[aria-current="page"]')).toHaveText(
    "Files",
  );
});

const UNIFORM = { ok: true, message: "If that email is authorized, a sign-in link is on its way." };
const adminMail = (calls: FakeCall[]) =>
  calls.filter((c) => c.path === "/emails" && [c.body?.to].flat().includes(ADMIN_EMAIL));

// The claims a sign-in link's token carries, read without checking it.
const tokenPayload = (link: string) => {
  const token = new URL(link).searchParams.get("token") ?? "";
  return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
};

test("request-link: a `next` over 400 characters gets the uniform answer and no link", async ({ request, fakes }) => {
  // Long only for its search, which the filter would drop; the cap alone refuses it.
  const next = `/admin/projects/${PROJECT}?tab=links&q=`.padEnd(401, "x");
  const res = await request.post("/api/admin/request-link", {
    data: { email: ADMIN_EMAIL, hp_company: "", next },
  });
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual(UNIFORM);
  expect(adminMail(await fakes.calls("resend"))).toHaveLength(0);
});

test("request-link: a `next` the filter refuses still sends the link, without a page to return to", async ({
  request,
  fakes,
}) => {
  const ask = async (next: string) => {
    const before = adminMail(await fakes.calls("resend")).length;
    const res = await request.post("/api/admin/request-link", {
      data: { email: ADMIN_EMAIL, hp_company: "", next },
    });
    expect(res.status(), next).toBe(200);
    expect(await res.json()).toEqual(UNIFORM);
    await expect.poll(async () => adminMail(await fakes.calls("resend")).length, { message: next }).toBe(before + 1);
    return tokenPayload(await magicLinkFor(ADMIN_EMAIL));
  };

  // A page it keeps, with only its own keys, so the reading below is sound.
  const kept = await ask(`/admin/projects/${PROJECT}?tab=links&q=Smith`);
  expect(kept).toMatchObject({ email: ADMIN_EMAIL, purpose: "admin-magic", next: `/admin/projects/${PROJECT}?tab=links` });

  for (const next of ["/admin/verify", "https://evil.example/admin/links"]) {
    const payload = await ask(next);
    expect(payload, next).toMatchObject({ email: ADMIN_EMAIL, purpose: "admin-magic" });
    expect(payload, next).not.toHaveProperty("next");
  }
});

test("an expired studio link keeps its page, and only at the studio's own verify route", async ({ request }) => {
  const filePath = `/files/${PROJECT}/0123456789abcdef`;
  const projectPath = `/admin/projects/${PROJECT}?tab=links`;
  // A link that ran out a minute ago. A file path is a page both sign-ins may
  // return to, so only the link's purpose can keep it out.
  const expired = (purpose: "magic" | "admin-magic", email: string, next: string, secret = AUTH_SECRET) =>
    new SignJWT({ email, next, purpose })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(new TextEncoder().encode(secret));
  const landing = async (route: string, token: string) => {
    const res = await request.get(`${route}?token=${encodeURIComponent(token)}`, { maxRedirects: 0 });
    return new URL(res.headers()["location"] ?? "", "http://localhost");
  };

  // At /admin/verify, an expired studio link keeps its page for the fresh one.
  const studio = await landing("/admin/verify", await expired("admin-magic", ADMIN_EMAIL, projectPath));
  expect(studio.pathname).toBe("/admin");
  expect([...studio.searchParams]).toEqual([
    ["error", "invalid-link"],
    ["from", projectPath],
  ]);

  // A studio link at the portal's verify route keeps nothing.
  const atPortal = await landing("/portal/verify", await expired("admin-magic", ADMIN_EMAIL, filePath));
  expect(atPortal.pathname).toBe("/portal");
  expect([...atPortal.searchParams]).toEqual([["error", "invalid-link"]]);

  // Nor does a portal link at the studio's.
  const portalLink = await landing("/admin/verify", await expired("magic", "client@example.com", filePath));
  expect(portalLink.pathname).toBe("/admin");
  expect([...portalLink.searchParams]).toEqual([["error", "invalid-link"]]);

  // Nor a link the site didn't sign.
  const forged = await landing(
    "/admin/verify",
    await expired("admin-magic", ADMIN_EMAIL, projectPath, "not-the-site-secret-0123456789abcdef"),
  );
  expect(forged.pathname).toBe("/admin");
  expect([...forged.searchParams]).toEqual([["error", "invalid-link"]]);
});

test("already signed in, the sign-in page goes straight on to the page it was sent from", async ({ adminPage: page }) => {
  await page.goto(signInFrom("/admin/links"));
  await expect(page).toHaveURL("/admin/links");
  await expect(page.getByRole("heading", { name: "Links", level: 1, exact: true })).toBeVisible({ timeout: 30_000 });
  // A page it may not return to is the board.
  await page.goto(signInFrom("https://evil.example/admin/links"));
  await expect(page).toHaveURL("/admin/projects");
});
