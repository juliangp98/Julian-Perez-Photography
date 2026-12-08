import type { APIRequestContext } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { newProject, patchProject, readProject, stampedAddress } from "./support/test-store";

// Bundle linking APIs. A bundle groups two or more of one person's projects
// (e.g. wedding + engagement) under a shared label. Two endpoints write it:
// /api/portal/bundle (the client or the partner, on the projects they're on)
// and /api/admin/bundle (the owner, on any one client's projects).
//
// Admin sign-in needs only ADMIN_EMAIL, so the admin endpoint is testable
// end-to-end without the store: the ids are ones no project has, so the
// helpers find nothing to link and a well-formed authenticated request returns
// ok without changing any record. Over the test store, the portal endpoint
// runs for the partner saved on a couple's projects: they link and unlink the
// couple's projects, never their own with the couple's (a bundle stays within
// one client), and once taken off they change nothing. A bundle the owner
// makes across a project with a partner and one without shows the partner
// only the project they're on.

test("portal bundle: rejects an unauthenticated request", async ({
  request,
}) => {
  const res = await request.post("/api/portal/bundle", {
    headers: { "x-forwarded-for": "10.99.7.1" },
    data: { action: "link", projectIds: ["a", "b"], label: "Wedding + Engagement" },
  });
  expect(res.status()).toBe(401);
});

test("admin bundle: rejects an unauthenticated request", async ({ request }) => {
  const res = await request.post("/api/admin/bundle", {
    headers: { "x-forwarded-for": "10.99.7.2" },
    data: { action: "link", projectIds: ["a", "b"], label: "Maternity + Newborn" },
  });
  expect(res.status()).toBe(401);
});

test("admin bundle: rejects a malformed body when authenticated", async ({ adminRequest: request }) => {
  // A link needs 2+ project ids — one is a schema violation (400), proving the
  // session was accepted (otherwise this would be 401).
  const res = await request.post("/api/admin/bundle", {
    data: { action: "link", projectIds: ["only-one"], label: "Bundle" },
  });
  expect(res.status()).toBe(400);
});

test("admin bundle: accepts a well-formed link when authenticated", async ({ adminRequest: request }) => {
  const res = await request.post("/api/admin/bundle", {
    data: {
      action: "link",
      projectIds: ["p1", "p2"],
      label: "Wedding + Engagement",
    },
  });
  // No project has these ids, so the helper links nothing, but the route
  // accepts the request and returns ok.
  expect(res.status()).toBe(200);
  expect((await res.json()).ok).toBe(true);
});

test("admin bundle: accepts an unlink when authenticated", async ({ adminRequest: request }) => {
  const res = await request.post("/api/admin/bundle", {
    data: { action: "unlink", projectId: "p1" },
  });
  expect(res.status()).toBe(200);
  expect((await res.json()).ok).toBe(true);
});

const LINKED = "Wedding + Engagement";
const TWO_CLIENTS = "These projects are under two different clients, so they can't be linked.";
const NOT_THEIRS = "That project isn't on your account any more. Reload the page.";

// A client's wedding and engagement session, with the partner saved on the
// wedding and, unless `engagementPartner` is false, on the engagement too.
async function couple(adminRequest: APIRequestContext, tag: string, { engagementPartner = true } = {}) {
  const partner = stampedAddress(`bundle ${tag} partner`);
  const wedding = await newProject(adminRequest, `Bundle ${tag} wedding`, {
    partner: { email: partner, name: "Sam Lane" },
  });
  const engagement = await newProject(adminRequest, `Bundle ${tag} engagement`, {
    email: wedding.email,
    serviceType: "engagements-couples",
    ...(engagementPartner ? { partner: { email: partner } } : {}),
  });
  return { partner, wedding, engagement };
}

const bundleOf = (id: string) => readProject(id, "bundle_id, bundle_label");

test.describe("the portal bundle route for the partner", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  test("a signed-in partner's malformed link is refused with 400", async ({ adminRequest, portalRequest }) => {
    const { partner, wedding } = await couple(adminRequest, "malformed");
    const sam = await portalRequest(partner);
    const res = await sam.post("/api/portal/bundle", {
      data: { action: "link", projectIds: [wedding.id], label: LINKED },
    });
    expect(res.status()).toBe(400);
    expect((await bundleOf(wedding.id)).bundle_id).toBeNull();
  });

  test("the partner links two of the client's projects, and unlinks one", async ({ adminRequest, portalRequest }) => {
    const { partner, wedding, engagement } = await couple(adminRequest, "partner links");
    const sam = await portalRequest(partner);
    const res = await sam.post("/api/portal/bundle", {
      data: { action: "link", projectIds: [wedding.id, engagement.id], label: LINKED },
    });
    expect(res.status(), await res.text()).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const [a, b] = [await bundleOf(wedding.id), await bundleOf(engagement.id)];
    expect(a.bundle_id).toBeTruthy();
    expect(b.bundle_id).toBe(a.bundle_id);
    expect([a.bundle_label, b.bundle_label]).toEqual([LINKED, LINKED]);

    const unlinked = await sam.post("/api/portal/bundle", { data: { action: "unlink", projectId: engagement.id } });
    expect(unlinked.status()).toBe(200);
    expect(await unlinked.json()).toEqual({ ok: true });
    expect(await bundleOf(engagement.id)).toEqual({ bundle_id: null, bundle_label: null });
    expect((await bundleOf(wedding.id)).bundle_id).toBe(a.bundle_id);
  });

  test("the partner's own project and the client's can't be linked: 422, and nothing is written", async ({
    adminRequest,
    portalRequest,
  }) => {
    const { partner, wedding } = await couple(adminRequest, "two clients");
    // The partner is the client on a project of their own.
    const own = await newProject(adminRequest, "Bundle two clients own", {
      email: partner,
      serviceType: "engagements-couples",
    });
    const sam = await portalRequest(partner);
    const res = await sam.post("/api/portal/bundle", {
      data: { action: "link", projectIds: [own.id, wedding.id], label: LINKED },
    });
    expect(res.status()).toBe(422);
    expect(await res.json()).toEqual({ error: TWO_CLIENTS });
    expect(await bundleOf(own.id)).toEqual({ bundle_id: null, bundle_label: null });
    expect(await bundleOf(wedding.id)).toEqual({ bundle_id: null, bundle_label: null });
  });

  test("a partner taken off since the page loaded links or unlinks nothing: 404, and the bundle stands", async ({
    adminRequest,
    portalRequest,
  }) => {
    const { partner, wedding, engagement } = await couple(adminRequest, "taken off");
    const linked = await adminRequest.post("/api/admin/bundle", {
      data: { action: "link", projectIds: [wedding.id, engagement.id], label: LINKED },
    });
    expect(linked.status()).toBe(200);
    const before = await bundleOf(wedding.id);
    expect(before.bundle_id).toBeTruthy();
    // Signed in while still on both projects, then taken off them.
    const sam = await portalRequest(partner);
    await patchProject(wedding.id, { partner_email: null });
    await patchProject(engagement.id, { partner_email: null });

    const unlink = await sam.post("/api/portal/bundle", { data: { action: "unlink", projectId: wedding.id } });
    expect(unlink.status()).toBe(404);
    expect(await unlink.json()).toEqual({ error: NOT_THEIRS });
    const relink = await sam.post("/api/portal/bundle", {
      data: { action: "link", projectIds: [wedding.id, engagement.id], label: "Something else" },
    });
    expect(relink.status()).toBe(404);
    expect(await relink.json()).toEqual({ error: NOT_THEIRS });
    expect(await bundleOf(wedding.id)).toEqual(before);
    expect(await bundleOf(engagement.id)).toEqual(before);
  });

  test("the owner's bundle of a project with a partner and one without shows the partner only theirs, and the client both", async ({
    adminRequest,
    portalPage,
  }) => {
    const { partner, wedding, engagement } = await couple(adminRequest, "owner links", { engagementPartner: false });
    const res = await adminRequest.post("/api/admin/bundle", {
      data: { action: "link", projectIds: [wedding.id, engagement.id], label: LINKED },
    });
    expect(res.status()).toBe(200);
    const [a, b] = [await bundleOf(wedding.id), await bundleOf(engagement.id)];
    expect(a.bundle_id).toBeTruthy();
    expect(b.bundle_id).toBe(a.bundle_id);

    let page = await portalPage(partner);
    const card = (id: string) => page.locator(`a[href="/portal/projects/${id}"]`);
    await page.goto("/portal/dashboard");
    await expect(page.getByRole("heading", { name: LINKED, level: 2 })).toBeVisible();
    await expect(card(wedding.id)).toBeVisible();
    await expect(card(engagement.id)).toHaveCount(0);

    page = await portalPage(wedding.email);
    await page.goto("/portal/dashboard");
    await expect(page.getByRole("heading", { name: LINKED, level: 2 })).toBeVisible();
    await expect(card(wedding.id)).toBeVisible();
    await expect(card(engagement.id)).toBeVisible();
  });
});
