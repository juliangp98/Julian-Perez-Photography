import { test as plain, type APIRequestContext } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { addMessage, newProject, patchProject, seedPlan, stampedAddress } from "./support/test-store";
import { fillTheTabs } from "./support/hub";
import { bookingMoney, engagementAndWedding, newBooking } from "./support/bookings";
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

type Shot = { route: string; area: "portal" | "hub"; name: string; path: string; ready?: "compose" | "fold"; from?: RegExp; tallest?: number };

// One client's projects at each point a project can be at, with what each is
// likely to hold by then, and a booking of three sessions, one done and one
// closed.
async function everyState(request: APIRequestContext, email: string, on: (days: number) => string) {
  const link = (type: string, label: string, over: Record<string, unknown> = {}) => ({
    id: `${type}-${label}`,
    type,
    label,
    url: `https://links.example.com/${type}`,
    uploadedBy: "julian",
    uploadedAt: "2026-11-28T15:00:00.000Z",
    ...over,
  });
  const contract = link("contract", "Contract");
  const retainer = link("invoice", "Retainer", { paidAt: "2026-11-30" });
  const make = async (name: string, serviceType: string | null, columns: Record<string, unknown>) => {
    const p = await newProject(request, `pictures ${name}`, { email, serviceType });
    await patchProject(p.id, columns);
    return { name, id: p.id };
  };
  const partner = stampedAddress("pictures partner");

  const planning = await make("planning", "weddings", {
    status: "planning",
    event_date: on(500),
    client_name: "Avery Montgomery-Castellanos",
    partner_name: "Jordan Vandenberghe-Whitfield",
    partner_email: partner,
    guest_count: 120,
    package: "Silver",
    payment_method: "zelle",
    locations: [
      { label: "Ceremony", address: "1 Farm Road, Leesburg, VA", notes: "By the oak" },
      { label: "Reception", address: "Stone Barn, 2 Farm Road, Leesburg, VA" },
    ],
    secondary_dates: [{ label: "Rehearsal dinner", date: on(499) }],
    add_ons: [{ id: "album", name: "Heirloom album", price: "$450" }],
    documents: [
      contract,
      retainer,
      link("invoice", "Balance", { dueAt: "2028-05-11" }),
      link("timeline", "Wedding day timeline"),
      link("moodboard", "Our moodboard of late spring light and green fields.pdf", { uploadedBy: "client" }),
    ],
    questionnaire_snapshot: JSON.stringify({ gettingReady: "Yes", gettingReadyAddress: "12 Garden Lane" }),
  });
  await seedPlan(planning.id, {
    html: "<p>Getting ready from 11am, first look at 2pm, ceremony at 4pm by the oak.</p><ul><li>Family pictures right after</li><li>Golden hour at 7pm</li></ul><p>Dinner is at 6pm.</p>",
  });
  await addMessage(planning.id, { direction: "in", body: "Could we fit in a few pictures with the whole family?" });
  await addMessage(planning.id, { direction: "out", body: "Of course. I'll keep time for it after the ceremony." });
  await fillTheTabs(planning.id);
  const triage = {
    at: "2026-12-20T15:00:00.000Z",
    result: {
      summary: "A fall wedding for about 120 at a farm in Leesburg. They found you through a friend.",
      fit: "good",
      fitReason: "They want the day as it happens, which is how you shoot.",
      urgency: "medium",
      urgencyReason: "The season is a year out, and they're writing to a few people.",
      keyDetails: ["Fall 2027, no day yet", "Around 120 guests", "Ceremony and dinner in one place"],
    },
  };

  const projects = [
    await make("lead", "weddings", {
      status: "responded",
      event_date: "Fall 2027",
      inquiry_message: "Hi Julian,\n\nWe're getting married next fall and love how your pictures feel. Are you open?",
      ai_results: { triage },
    }),
    await make("no-kind", null, { status: "new-inquiry" }),
    await make("reserving", "maternity", {
      status: "booked",
      event_date: on(300),
      documents: [contract, link("invoice", "Retainer", { dueAt: "2027-01-15" })],
    }),
    planning,
    await make("tomorrow", "newborn", { status: "scheduled", event_date: on(1), documents: [contract, retainer] }),
    await make("captured", "engagements-couples", { status: "shot", event_date: on(-3), documents: [contract, retainer] }),
    await make("delivered", "weddings", {
      status: "delivered",
      event_date: on(-60),
      documents: [
        contract,
        retainer,
        link("invoice", "Balance", { dueAt: "2026-12-01" }),
        link("gallery", "Your gallery"),
        link("highlight-film", "Your highlight film"),
      ],
    }),
    await make("complete", "family-portraits", { status: "complete", event_date: on(-200), documents: [link("gallery", "Your gallery")] }),
    await make("closed", "corporate-community-events", {
      status: "lost",
      event_date: on(200),
      status_history: [{ status: "proposal-sent", changedAt: "2026-10-01T15:00:00.000Z" }],
      documents: [link("proposal", "Your proposal")],
    }),
  ];

  const sessions = [
    await make("maternity session", "maternity", { status: "complete", event_date: on(-90) }),
    await make("newborn session", "newborn", { status: "contract-signed", event_date: on(30), included_in: "Growing family" }),
    await make("family session", "family-portraits", {
      status: "declined",
      status_history: [{ status: "contract-signed", changedAt: "2026-10-01T15:00:00.000Z" }],
    }),
  ];
  const booking = await newBooking(request, sessions, "Growing family");
  await bookingMoney(booking, {
    contract_url: "https://links.example.com/contract",
    package_name: "Growing family",
    total_cents: 120_000,
    credit_cents: 10_000,
    plan: "total",
    payments: [
      { id: "first", kind: "retainer", label: "Retainer", amountCents: 40_000, url: "https://links.example.com/one", addedAt: "2026-09-01T15:00:00.000Z", paidAt: "2026-09-02" },
      { id: "second", kind: "payment", label: "Second payment", amountCents: 40_000, url: "https://links.example.com/two", addedAt: "2026-09-01T15:00:00.000Z", dueAt: on(20) },
      { id: "third", kind: "payment", label: "Last payment", amountCents: 30_000, addedAt: "2026-09-01T15:00:00.000Z", dueAt: on(60) },
    ],
  });
  return { projects, planning: planning.id, booking, partner };
}

test.describe("signed in", () => {
  test.skip(!pictureSet(), "pictures are taken only when PICTURES names a set (npm run pictures)");

  test("a picture of every page of the hub and the portal", async ({ adminRequest, adminPage: page, portalPage }) => {
    // Skipping here would leave a set with no hub or portal in it that says it
    // was taken.
    expect(hasTestStore, "the hub's and portal's pictures need the suite's own store (support/own-store.ts)").toBe(true);
    test.setTimeout(30 * 60_000);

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
    const states = await everyState(adminRequest, wedding.email, on);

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
        from: /^(Leads|Booked)\b.*\d\)?$/,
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
      { route: "/admin/content", area: "hub", name: "content-collection-open", path: "/admin/content?tab=collections", ready: "fold" },
      { route: "/admin/links", area: "hub", name: "links", path: "/admin/links" },
      { route: "/admin/projects/[id]/client", area: "hub", name: "view-as-client", path: `${project}/client` },
      ...states.projects.map((p): Shot => ({
        route: "/admin/projects/[id]",
        area: "hub",
        name: `project-${p.name}`,
        path: `/admin/projects/${p.id}`,
      })),
      ...PROJECT_TABS.filter((t) => t.key).map((t): Shot => ({
        route: "/admin/projects/[id]",
        area: "hub",
        name: `full-${t.key}`,
        path: `/admin/projects/${states.planning}?tab=${t.key}`,
      })),
      {
        route: "/admin/projects/[id]",
        area: "hub",
        name: "full-compose",
        path: `/admin/projects/${states.projects[0].id}?compose=inquiry-reply`,
        ready: "compose",
      },
    ];
    const client: Shot[] = [
      { route: "/portal/dashboard", area: "portal", name: "dashboard", path: "/portal/dashboard" },
      { route: "/portal/projects/[id]", area: "portal", name: "project", path: `/portal/projects/${single.id}` },
      { route: "/portal/bookings/[id]", area: "portal", name: "booking", path: `/portal/bookings/${booking.id}` },
      { route: "/portal/bookings/[id]", area: "portal", name: "booking-of-three", path: `/portal/bookings/${states.booking}` },
      ...states.projects.map((p): Shot => ({
        route: "/portal/projects/[id]",
        area: "portal",
        name: `project-${p.name}`,
        path: `/portal/projects/${p.id}`,
      })),
    ];
    const partner: Shot[] = [
      { route: "/portal/dashboard", area: "portal", name: "dashboard-partner", path: "/portal/dashboard" },
      { route: "/portal/projects/[id]", area: "portal", name: "project-partner", path: `/portal/projects/${states.planning}` },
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
            if (shot.ready === "fold") await page.locator("main summary").first().click();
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
      [states.partner, partner],
      [second, photographer],
    ] as const) {
      await page.context().clearCookies();
      await portalPage(email);
      await take(shots);
    }
    expect([...taken].sort()).toEqual([...SIGNED_IN_ROUTES].sort());
  });
});
