import { test, expect, hasTestStore } from "./support/fixtures";
import { ALERTS, JULIAN, toOf } from "./support/inbound";
import { newProject, readMessages, readProject, stampedAddress } from "./support/test-store";

// Per-project second-photographer access. The admin grants/revokes a
// collaborator email via /api/admin/collaborators; the portal magic-link gate
// then also issues links to collaborator emails. This covers the admin route's
// auth and validation (on an id no project has, so the grant changes nothing)
// and the uniform portal request-link response; with the test store it also
// grants access on a real project from the admin page, and refuses an address
// that is already someone's on the project (the client's, the partner's or on
// the Cc list), one address having one role, with the route's reason shown
// under Grant access. Every address is stamped per run, since the store is
// shared. Cross-account read access and the owner-only write guarantee are
// verified manually against real data.

// Why an address can't be a second photographer, as the route answers it and
// the Details card shows it.
const REFUSED = {
  client: "That's the client's own address.",
  partner: "That's the partner's address. Take it off there first.",
  cc: "That address is on the Cc list. Take it off there first.",
};

test("admin collaborators: rejects an unauthenticated request", async ({
  request,
}) => {
  const res = await request.post("/api/admin/collaborators", {
    headers: { "x-forwarded-for": "10.71.0.1" },
    data: { action: "add", projectId: "p1", email: stampedAddress("second") },
  });
  expect(res.status()).toBe(401);
});

test("admin collaborators: rejects an invalid email when authenticated", async ({ adminRequest: request }) => {
  // A malformed email is a schema violation (400), proving the session was
  // accepted (otherwise this would be 401).
  const res = await request.post("/api/admin/collaborators", {
    data: { action: "add", projectId: "p1", email: "not-an-email" },
  });
  expect(res.status()).toBe(400);
});

test("admin collaborators: accepts an add when authenticated", async ({ adminRequest: request }) => {
  const res = await request.post("/api/admin/collaborators", {
    data: {
      action: "add",
      projectId: "p1",
      email: stampedAddress("second"),
      name: "Second Shooter",
      sendInvite: false,
    },
  });
  // No project has this id → the helper does nothing, but the route accepts it.
  expect(res.status()).toBe(200);
  expect((await res.json()).ok).toBe(true);
});

test("admin collaborators: accepts a remove when authenticated", async ({ adminRequest: request }) => {
  const res = await request.post("/api/admin/collaborators", {
    data: { action: "remove", projectId: "p1", email: stampedAddress("second") },
  });
  expect(res.status()).toBe(200);
  expect((await res.json()).ok).toBe(true);
});

test("portal request-link: stays uniform for a collaborator email", async ({
  request,
}) => {
  // The gate also considers collaborator access. This address isn't on any
  // project, and the anti-enumeration response must stay a uniform 200.
  const res = await request.post("/api/portal/request-link", {
    headers: { "x-forwarded-for": "10.71.0.5" },
    data: { email: stampedAddress("second"), hp_company: "" },
  });
  expect(res.status()).toBe(200);
  expect((await res.json()).ok).toBe(true);
});

test("admin collaborators: granting access on a project confirms and lists them", async ({
  adminRequest,
  adminPage,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const stamp = Date.now();
  const created = await adminRequest.post("/api/admin/create-project", {
    data: { email: `e2e-collab-${stamp}@example.com`, clientName: "E2E Collab", serviceType: "weddings", force: true },
  });
  const { id } = await created.json();
  const second = `e2e-second-${stamp}@example.com`;

  await adminPage.goto(`/admin/projects/${id}?tab=details`);
  await adminPage.getByLabel("Add a second photographer").fill(second);
  await adminPage.getByLabel("Email them a one-click sign-in link").uncheck();
  await adminPage.getByRole("button", { name: "Grant access" }).click();
  await expect(adminPage.getByRole("status").filter({ hasText: "Added." })).toBeVisible();
  // The list comes from the server: it shows the new address without a reload.
  await expect(adminPage.getByRole("listitem").filter({ hasText: second })).toBeVisible();
});

test("admin collaborators: the invite is in Julian's voice, comes from the site with replies to Julian, and says where to get a fresh link, \"sign in here\" linked to /portal in the HTML and the address in the text", async ({
  adminRequest,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const stamp = Date.now();
  const created = await adminRequest.post("/api/admin/create-project", {
    data: { email: `e2e-invite-${stamp}@example.com`, clientName: "E2E Invite", serviceType: "newborn", force: true },
  });
  const { id } = await created.json();
  const second = `e2e-invited-${stamp}@example.com`;
  const res = await adminRequest.post("/api/admin/collaborators", {
    data: { action: "add", projectId: id, email: second, sendInvite: true },
  });
  expect(res.status()).toBe(200);
  const invite = (await fakes.calls("resend")).find((c) => c.path === "/emails" && [c.body?.to].flat().includes(second));
  const text = String(invite?.body?.text);
  expect(text).toContain("I've shared the project");
  expect(text).toContain("the client's planning notes");
  expect(text).not.toContain("couple");
  expect(text).toMatch(/This sign-in link expires in 20 minutes\. For a fresh one, sign in at https?:\/\/[^\s]+\/portal\./);
  // The HTML names the sign-in page's link, and only the text part spells out
  // its address.
  const html = String(invite?.body?.html);
  expect(html).toMatch(
    /This sign-in link expires in 20 minutes\. For a fresh one, <a[^>]*href="https?:\/\/[^"\s]+\/portal"[^>]*>sign in here<\/a>\.<\/p>/,
  );
  expect(html).not.toContain("sign in at");
  // It isn't a message on the client's thread, so it goes from the alerts
  // address, not julian@, and leaves no row; a reply still reaches Julian.
  expect(invite?.body?.from).toBe(`Julian Perez Photography <${ALERTS}>`);
  expect(invite?.body?.reply_to).toBe(JULIAN);
  expect(await readMessages(id, "id")).toEqual([]);
});

test.describe("one address, one role", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("admin collaborators: the client's, the partner's or a Cc address is refused with its reason, and nothing is granted or sent", async ({
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("collab partner");
    const planner = stampedAddress("collab planner");
    const p = await newProject(adminRequest, "Collab roles", {
      partner: { email: partner, name: "Sam Lane" },
      cc: [planner],
    });
    for (const [email, reason] of [
      [p.email, REFUSED.client],
      [partner, REFUSED.partner],
      [partner.toUpperCase(), REFUSED.partner],
      [planner, REFUSED.cc],
    ]) {
      const res = await adminRequest.post("/api/admin/collaborators", {
        data: { action: "add", projectId: p.id, email, name: "Second Shooter", sendInvite: true },
      });
      expect(res.status(), email).toBe(422);
      expect((await res.json()).error, email).toBe(reason);
    }
    const row = await readProject(p.id, "collaborators, collaborator_emails");
    expect(row.collaborators ?? []).toEqual([]);
    expect(row.collaborator_emails ?? []).toEqual([]);
    // No invite went to any of them.
    const sends = (await fakes.calls("resend")).filter((c) => c.method === "POST" && c.path === "/emails");
    for (const address of [p.email, partner, planner]) {
      expect(sends.filter((c) => toOf(c).includes(address)), address).toEqual([]);
    }
  });

  test("admin collaborators: a refused address shows the route's reason under Grant access, and any other failure the card's own", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const partner = stampedAddress("collab card partner");
    const planner = stampedAddress("collab card planner");
    const p = await newProject(adminRequest, "Collab card", {
      partner: { email: partner, name: "Sam Lane" },
      cc: [planner],
    });
    await page.goto(`/admin/projects/${p.id}?tab=details`);
    await page.getByLabel("Email them a one-click sign-in link").uncheck();
    const grant = page.getByRole("button", { name: "Grant access" });
    for (const [email, reason] of [
      [p.email, REFUSED.client],
      [partner, REFUSED.partner],
      [planner, REFUSED.cc],
    ]) {
      await page.getByLabel("Add a second photographer").fill(email);
      await grant.click();
      await expect(page.getByRole("alert").filter({ hasText: reason }), email).toBeVisible();
    }
    expect((await readProject(p.id, "collaborator_emails")).collaborator_emails ?? []).toEqual([]);

    // A failure that isn't a refusal keeps the card's wording, never the
    // server's.
    await page.route("**/api/admin/collaborators", (route) =>
      route.fulfill({ status: 500, json: { error: "An internal detail" } }),
    );
    await page.getByLabel("Add a second photographer").fill(stampedAddress("collab card second"));
    await grant.click();
    await expect(page.getByRole("alert").filter({ hasText: "Couldn't update. Try again." })).toBeVisible();
    await expect(page.getByText("An internal detail")).toHaveCount(0);
  });
});
