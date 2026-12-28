import { test as plain } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { addMessage, newProject, patchProject, seedPlan, stampedAddress } from "./support/test-store";
import { bookingMoney, engagementAndWedding } from "./support/bookings";
import { openComposeBar } from "./support/thread";
import {
  NOT_PICTURED,
  PICTURE_SIZES,
  PUBLIC_ROUTES,
  SIGNED_IN_ROUTES,
  appRoutes,
  onRoute,
  pictureSet,
  takePicture,
  type PictureSize,
} from "./support/pictures";
import { CONTENT_TABS, PROJECT_TABS } from "../../src/lib/admin-tabs";
import { shiftDay, studioToday } from "../../src/lib/field-format";

// The signed-in pages' half of npm run pictures (the public pages are in
// public/pictures.spec.ts), with made-up projects in the test store, and the
// check that no page is left out of both.

plain("every page is pictured, or listed with the reason it isn't", () => {
  const listed = [...PUBLIC_ROUTES, ...SIGNED_IN_ROUTES, ...Object.keys(NOT_PICTURED)];
  expect(appRoutes().sort(), "tests/e2e/support/pictures.ts lists each page once").toEqual(listed.sort());
});

type Shot = { route: string; area: "portal" | "hub"; name: string; path: string; ready?: "compose"; from?: RegExp; tallest?: number };

test.describe("signed in", () => {
  test.skip(!pictureSet(), "pictures are taken only when PICTURES names a set (npm run pictures)");

  test("a picture of every page of the hub and the portal", async ({ adminRequest, adminPage: page, portalPage }) => {
    // Skipping here would leave a set with no hub or portal in it that says it
    // was taken.
    expect(hasTestStore, "the hub's and portal's pictures need the suite's own store (support/own-store.ts)").toBe(true);
    test.setTimeout(20 * 60_000);

    // Days nobody else in the test store is likely to have, over a year out:
    // a project page names every other booking on its date.
    const far = 400 + (Math.floor(Date.now() / 1_000) % 1_500);
    const on = (days: number) => shiftDay(studioToday(), { days });
    // A booked engagement and wedding in one booking, a project on its own,
    // and a second photographer on it.
    const booking = await engagementAndWedding(adminRequest, "pictures", {
      label: "Avery and Jordan",
      engagement: { status: "booked", event_date: on(far - 100) },
      wedding: { status: "booked", event_date: on(far), guest_count: 120, locations: [{ label: "Stone Barn", address: "1 Farm Rd" }] },
    });
    const { wedding } = booking;
    await bookingMoney(booking.id, {
      contract_url: "https://links.example.com/contract",
      total_cents: 450_000,
      payments: [
        {
          id: "retainer",
          kind: "retainer",
          label: "Retainer",
          amountCents: 100_000,
          url: "https://links.example.com/retainer",
          addedAt: new Date().toISOString(),
        },
      ],
    });
    const single = await newProject(adminRequest, "pictures family", { email: wedding.email, serviceType: "family" });
    await patchProject(single.id, {
      status: "proposal-sent",
      event_date: on(far - 200),
      documents: [
        { id: "pr", type: "proposal", label: "Your proposal", url: "https://links.example.com/proposal", uploadedBy: "julian" },
      ],
    });
    for (const id of [wedding.id, single.id]) {
      await seedPlan(id, { html: "<p>Start at the house, then the garden before the light goes.</p>" });
      await addMessage(id, { direction: "in", body: "Could we fit in a few pictures with the whole family?" });
      await addMessage(id, { direction: "out", body: "Of course. I'll keep time for it after the ceremony." });
    }
    const second = stampedAddress("pictures second");
    const grant = await adminRequest.post("/api/admin/collaborators", {
      data: { action: "add", projectId: single.id, email: second, sendInvite: false },
    });
    expect(grant.status()).toBe(200);

    const project = `/admin/projects/${wedding.id}`;
    const hub: Shot[] = [
      // Today and the board list every project in the test store, so the top of
      // the page, then the board with this run's own.
      { route: "/admin/projects", area: "hub", name: "projects", path: "/admin/projects", tallest: 3_000 },
      {
        route: "/admin/projects",
        area: "hub",
        name: "projects-found",
        path: `/admin/projects?q=${encodeURIComponent(wedding.email)}`,
        from: /^(Leads|Booked)\b.*\(\d+\)$/,
        tallest: 3_000,
      },
      ...PROJECT_TABS.map((t): Shot => ({
        route: "/admin/projects/[id]",
        area: "hub",
        name: `project-${t.key || "overview"}`,
        path: t.key ? `${project}?tab=${t.key}` : project,
      })),
      {
        route: "/admin/projects/[id]",
        area: "hub",
        name: "project-compose",
        path: `${project}?tab=messages`,
        ready: "compose",
      },
      ...CONTENT_TABS.map((t): Shot => ({
        route: "/admin/content",
        area: "hub",
        name: `content-${t.key || "call-guides"}`,
        path: t.key ? `/admin/content?tab=${t.key}` : "/admin/content",
      })),
      { route: "/admin/links", area: "hub", name: "links", path: "/admin/links" },
      { route: "/admin/projects/[id]/client", area: "hub", name: "view-as-client", path: `${project}/client` },
    ];
    const client: Shot[] = [
      { route: "/portal/dashboard", area: "portal", name: "dashboard", path: "/portal/dashboard" },
      { route: "/portal/projects/[id]", area: "portal", name: "project", path: `/portal/projects/${single.id}` },
      { route: "/portal/bookings/[id]", area: "portal", name: "booking", path: `/portal/bookings/${booking.id}` },
    ];
    const photographer: Shot[] = [
      { route: "/portal/projects/[id]", area: "portal", name: "second-photographer", path: `/portal/projects/${single.id}` },
    ];

    const taken = new Set<string>();
    const take = async (shots: Shot[]) => {
      for (const shot of shots) {
        for (const size of Object.keys(PICTURE_SIZES) as PictureSize[]) {
          try {
            await page.setViewportSize(PICTURE_SIZES[size]);
            await page.goto(shot.path);
            await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
            // A redirect would file another page under this one's name.
            expect(onRoute(shot.route, new URL(page.url()).pathname), `${shot.path} went to ${page.url()}`).toBe(true);
            if (shot.ready === "compose") await openComposeBar(page);
            const from = shot.from && page.getByRole("heading", { level: 2, name: shot.from }).first();
            await takePicture(page, shot.area, shot.name, size, { from, tallest: shot.tallest });
            taken.add(shot.route);
          } catch (err) {
            // The other pages are still taken; this one reads as missing.
            expect.soft(String(err), `${shot.area}/${shot.name}-${size}`).toBe("");
          }
        }
      }
    };

    await page.emulateMedia({ reducedMotion: "reduce" });
    await take(hub);
    // Each viewer signs in alone, so no page shows the owner's additions.
    for (const [email, shots] of [
      [wedding.email, client],
      [second, photographer],
    ] as const) {
      await page.context().clearCookies();
      await portalPage(email);
      await take(shots);
    }
    expect([...taken].sort()).toEqual([...SIGNED_IN_ROUTES].sort());
  });
});
