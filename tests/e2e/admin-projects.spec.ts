import type { APIRequestContext } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { ADMIN, ALERTS, INBOUND_DOMAIN, JULIAN, OWNER } from "./support/inbound";
import { YOUR_DETAILS, openPart } from "./support/portal";
import { newProject, patchProject, readProject, seedPeople, stampedAddress } from "./support/test-store";

// Admin projects overview: the board's search/filter params, the project
// page's not-found state, and the shapes /api/admin/update accepts. The shape
// cases use an id no project has ("p1"), so the helpers find no row and do
// nothing while the route still checks the shape; that holds with or without
// the test store. With the test store: the client's email in Details refuses
// an address that is already someone else's on the project (the partner's, a
// Cc address, a second photographer's) or the studio's own, writing nothing
// from that save, while an unchanged email is never checked; the board's
// search finds a project by the people beside the client; and the admin's
// duplicate check reads the client's own projects only, the first in the
// forms' order (not lost before lost, Booked or later before earlier, then the
// newest). The project page itself is in project-page.spec.ts.

// Why a new client email is refused, as the Details form shows it.
const REFUSED = {
  partner: "That's the partner's address. Take it off there first.",
  cc: "That address is on the Cc list. Take it off there first.",
  photographer: "They have access as a second photographer. Take them off there first.",
  studio: "That's one of the studio's own addresses.",
};

// A second photographer granted access through the site's own route, as the
// Details card does, with no invite sent.
async function addPhotographer(request: APIRequestContext, projectId: string, email: string) {
  const res = await request.post("/api/admin/collaborators", {
    data: { action: "add", projectId, email, sendInvite: false },
  });
  expect(res.status()).toBe(200);
}

test("admin update: a note needs a session", async ({ request }) => {
  const res = await request.post("/api/admin/update", {
    headers: { "x-forwarded-for": "10.88.0.1" },
    data: { id: "x", note: "hi" },
  });
  expect(res.status()).toBe(401);
});

test("admin update: a note needs some text, and a project", async ({ adminRequest }) => {
  // A blank note is refused (400), proving the session was accepted.
  expect((await adminRequest.post("/api/admin/update", { data: { id: "p1", note: "   " } })).status()).toBe(400);
  // No project has this id.
  expect(
    (await adminRequest.post("/api/admin/update", { data: { id: "p1", note: "Called, left a voicemail" } })).status(),
  ).toBe(404);
});

test("admin update: an email noted as sent needs a template it knows, and a project", async ({ adminRequest }) => {
  expect((await adminRequest.post("/api/admin/update", { data: { id: "p1", sent: "made-up" } })).status()).toBe(400);
  expect((await adminRequest.post("/api/admin/update", { data: { id: "p1", sent: "referral-ask" } })).status()).toBe(404);
});

test("admin projects: filter params render without error", async ({ adminPage: page }) => {
  // Exercise the server-side filter code path — it must render, not 500.
  await page.goto("/admin/projects?q=test&status=booked&service=weddings");
  await expect(
    page.getByRole("heading", { name: "Projects", level: 1 }),
  ).toBeVisible();
});

test("admin project page: a missing project is the hub's missing page, not a 500", async ({ adminPage: page }) => {
  for (const path of ["/admin/projects/no-such-project", "/admin/projects/no-such-project/client"]) {
    expect((await page.goto(path))?.status(), path).toBe(404);
    await expect(page.getByRole("heading", { level: 1 }), path).toHaveText("That page doesn’t exist.");
    await expect(page.getByRole("banner").getByRole("link", { name: "Projects", exact: true }), path).toBeVisible();
  }
});

test("admin update: accepts a project name when authenticated", async ({ adminRequest: request }) => {
  const res = await request.post("/api/admin/update", {
    data: {
      id: "p1",
      fields: {
        projectName: "The Smiths' Wedding",
      },
    },
  });
  // No project has this id → no-op, but the route accepts the field.
  expect(res.status()).toBe(200);
  expect((await res.json()).ok).toBe(true);
});

test("admin update: accepts the typed service/package/date values when authenticated", async ({ adminRequest: request }) => {
  // The locked-down edit form emits a service slug, a package name, and an ISO
  // event date — confirm those round-trip through the schema.
  const res = await request.post("/api/admin/update", {
    data: {
      id: "p1",
      fields: {
        serviceType: "weddings",
        package: "Silver",
        eventDate: "2027-06-12",
        guestCount: 120,
      },
    },
  });
  expect(res.status()).toBe(200);
  expect((await res.json()).ok).toBe(true);
});

test("admin update: refuses a status it doesn't know", async ({ adminRequest }) => {
  const res = await adminRequest.post("/api/admin/update", { data: { id: "p1", fields: { status: "made-up" } } });
  expect(res.status()).toBe(400);
});

test("admin update: accepts the declined status and a locations array", async ({ adminRequest: request }) => {
  // The new terminal "declined" status (booked-elsewhere) and the admin-editable
  // locations array both round-trip through the update schema.
  const res = await request.post("/api/admin/update", {
    data: {
      id: "p1",
      fields: {
        status: "declined",
        locations: [
          {
            label: "The Manor",
            address: "123 Main St, Arlington, VA",
            notes: "",
          },
        ],
      },
    },
  });
  expect(res.status()).toBe(200);
  expect((await res.json()).ok).toBe(true);
});

test.describe("the client's email and the people on the project", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("admin update: a new client email that is someone else's on the project, or the studio's, is refused and nothing in that save is written", async ({
    adminRequest,
  }) => {
    const partner = stampedAddress("email partner");
    const planner = stampedAddress("email planner");
    const second = stampedAddress("email second");
    const p = await newProject(adminRequest, "Email refusal", {
      partner: { email: partner, name: "Sam Lane" },
      cc: [planner],
    });
    await addPhotographer(adminRequest, p.id, second);

    const refused: [string, string][] = [
      [partner, REFUSED.partner],
      [partner.toUpperCase(), REFUSED.partner],
      [planner, REFUSED.cc],
      [second, REFUSED.photographer],
      [JULIAN, REFUSED.studio],
      [ALERTS, REFUSED.studio],
      [OWNER, REFUSED.studio],
      [ADMIN, REFUSED.studio],
      ["someone@julianperezphotography.com", REFUSED.studio],
      [`reply+x@${INBOUND_DOMAIN}`, REFUSED.studio],
    ];
    for (const [email, reason] of refused) {
      const res = await adminRequest.post("/api/admin/update", {
        data: { id: p.id, fields: { email, clientName: "E2E Renamed", guestCount: 80 } },
      });
      expect(res.status(), email).toBe(422);
      expect((await res.json()).error, email).toBe(reason);
    }
    // Nothing from those saves was written: not the email, not the rest.
    expect(await readProject(p.id, "email, client_name, guest_count")).toEqual({
      email: p.email,
      client_name: p.name,
      guest_count: null,
    });

    // An address nobody on the project has saves, with the rest of the form.
    const moved = stampedAddress("email new client");
    const ok = await adminRequest.post("/api/admin/update", {
      data: { id: p.id, fields: { email: moved, clientName: "E2E Renamed" } },
    });
    expect(ok.status()).toBe(200);
    expect(await readProject(p.id, "email, client_name")).toEqual({ email: moved, client_name: "E2E Renamed" });
  });

  test("admin update: an unchanged client email is never checked, so an older row that shares it with another role still saves", async ({
    adminRequest,
  }) => {
    const p = await newProject(adminRequest, "Email unchanged");
    // An older row from before the one-role rule: the client's own address is
    // also a second photographer's, the partner's and on the Cc list.
    await patchProject(p.id, {
      collaborators: [{ email: p.email, name: "Older Row", addedAt: new Date().toISOString() }],
      collaborator_emails: [p.email],
    });
    await seedPeople(p.id, { partner: { email: p.email }, cc: [p.email] });

    // The same address, as stored and in another case, is the same email.
    for (const [email, clientName] of [
      [p.email, "E2E Saved Once"],
      [p.email.toUpperCase(), "E2E Saved Twice"],
    ]) {
      const res = await adminRequest.post("/api/admin/update", { data: { id: p.id, fields: { email, clientName } } });
      expect(res.status(), email).toBe(200);
      expect(await readProject(p.id, "email, client_name")).toEqual({ email: p.email, client_name: clientName });
    }
  });

  test("details: a client email that is someone else's on the project shows its reason under Save changes, and that save writes nothing", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const partner = stampedAddress("details partner");
    const planner = stampedAddress("details planner");
    const second = stampedAddress("details second");
    const p = await newProject(adminRequest, "Details refusal", {
      partner: { email: partner, name: "Sam Lane" },
      cc: [planner],
    });
    await addPhotographer(adminRequest, p.id, second);

    await page.goto(`/admin/projects/${p.id}?tab=details`);
    await page.locator("#a-name").fill("E2E Renamed");
    const save = page.getByRole("button", { name: "Save changes" });
    for (const [email, reason] of [
      [partner, REFUSED.partner],
      [planner, REFUSED.cc],
      [second, REFUSED.photographer],
    ]) {
      await page.locator("#a-email").fill(email);
      await save.click();
      await expect(page.getByRole("alert").filter({ hasText: reason }), email).toBeVisible();
    }
    expect(await readProject(p.id, "email, client_name")).toEqual({ email: p.email, client_name: p.name });

    // Any other failure keeps the form's own wording, never the server's.
    await page.route("**/api/admin/update", (route) =>
      route.fulfill({ status: 500, json: { error: "An internal detail" } }),
    );
    await save.click();
    await expect(page.getByRole("alert").filter({ hasText: "Couldn't save. Try again." })).toBeVisible();
    await expect(page.getByText("An internal detail")).toHaveCount(0);
    await page.unroute("**/api/admin/update");

    // The client's own address again: the email is unchanged, so the rest saves.
    await page.locator("#a-email").fill(p.email);
    await save.click();
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
    expect(await readProject(p.id, "email, client_name")).toEqual({ email: p.email, client_name: "E2E Renamed" });
  });

  test("a stored phone nobody edits is saved back as it was, in the studio and in the portal", async ({
    adminRequest,
    adminPage: page,
    portalPage,
  }) => {
    test.slow();
    for (const phone of ["+44 20 7946 0958", "7035550142 x12", "703-555-0142"]) {
      const p = await newProject(adminRequest, "Details phone");
      await patchProject(p.id, { phone });
      await page.goto(`/admin/projects/${p.id}?tab=details`);
      await expect(page.locator("#a-phone")).toHaveValue(phone);
      // Through the box and out again, which tidies only what was edited.
      await page.locator("#a-phone").focus();
      await page.locator("#a-name").fill("E2E Phone Kept");
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
      expect(await readProject(p.id, "phone, client_name")).toEqual({ phone, client_name: "E2E Phone Kept" });

      const client = await portalPage(p.email);
      await client.goto(`/portal/projects/${p.id}`);
      await openPart(client, YOUR_DETAILS);
      const box = client.getByLabel("Phone");
      await expect(box).toHaveValue(phone);
      await box.focus();
      await client.getByLabel("Partner name").fill("Sam Lane");
      await client.getByRole("button", { name: "Save changes" }).click();
      await expect(client.getByText("Saved. Thank you!")).toBeVisible();
      expect(await readProject(p.id, "phone, partner_name")).toEqual({ phone, partner_name: "Sam Lane" });
    }
  });

  test("admin projects: the board's search finds a project by its partner's address or name, or an address on its Cc list", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const stamp = Date.now();
    const partner = stampedAddress("board partner");
    const planner = stampedAddress("board planner");
    const partnerName = `Sam Board${stamp}`;
    const p = await newProject(adminRequest, `Board people ${stamp}`, {
      partner: { email: partner, name: partnerName },
      cc: [stampedAddress("board parent"), planner],
    });
    for (const q of [partner, partnerName, planner]) {
      await page.goto(`/admin/projects?q=${encodeURIComponent(q)}`);
      await expect(page.getByText(/^1 of \d+ projects?$/), q).toBeVisible();
      const leads = page.getByRole("heading", { name: /^Leads/ }).locator("..");
      await expect(leads.getByText(p.name), q).toBeVisible();
      await expect(leads.locator('a[href^="/admin/projects/"]'), q).toHaveCount(1);
    }
  });

  test("admin create-project: the duplicate check reads the client's own projects, never one the address is the partner on", async ({
    adminRequest,
  }) => {
    const partner = stampedAddress("duplicate partner");
    const p = await newProject(adminRequest, "Duplicate couple", { partner: { email: partner, name: "Sam Lane" } });

    // The client's own address finds their project, named as theirs.
    const own = await adminRequest.post("/api/admin/create-project", {
      data: { email: p.email, serviceType: "weddings" },
    });
    expect(own.status()).toBe(200);
    expect((await own.json()).duplicate).toMatchObject({ id: p.id, as: "client", clientFirst: "E2E" });

    // The partner's address finds none, so the project made is theirs.
    const theirs = await adminRequest.post("/api/admin/create-project", {
      data: { email: partner, serviceType: "weddings" },
    });
    expect(theirs.status()).toBe(200);
    const made = await theirs.json();
    expect(made.duplicate).toBeUndefined();
    expect(made.id).toBeTruthy();
    expect(made.id).not.toBe(p.id);
    expect(await readProject(made.id, "email, partner_email")).toEqual({ email: partner, partner_email: null });
  });

  test("admin create-project: with two matches the duplicate check takes the forms' order: not lost before lost, Booked or later before earlier, then the newest", async ({
    adminRequest,
  }) => {
    const email = stampedAddress("duplicate order");
    const booked = await newProject(adminRequest, "Duplicate booked", { email });
    await patchProject(booked.id, { status: "booked" });
    const newer = await newProject(adminRequest, "Duplicate newer", { email });
    const duplicate = async () => {
      const res = await adminRequest.post("/api/admin/create-project", { data: { email, serviceType: "weddings" } });
      expect(res.status()).toBe(200);
      return (await res.json()).duplicate;
    };

    // The Booked one, older as it is.
    expect(await duplicate()).toMatchObject({ id: booked.id, as: "client" });
    // Neither Booked: the newest.
    await patchProject(booked.id, { status: "proposal-sent" });
    expect(await duplicate()).toMatchObject({ id: newer.id, as: "client" });
    // Lost goes last, however far it had come.
    await patchProject(booked.id, { status: "contract-signed" });
    expect(await duplicate()).toMatchObject({ id: booked.id });
    await patchProject(booked.id, { status: "lost" });
    expect(await duplicate()).toMatchObject({ id: newer.id });
  });
});
