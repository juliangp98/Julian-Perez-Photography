import { test, expect, hasTestStore } from "./support/fixtures";
import { newProject, patchProject, stampedAddress } from "./support/test-store";

// Natural-language admin search (/api/admin/search). The owner types a plain
// query; the AI turns it into a structured filter applied to the client list,
// and the route returns matching projects, matching a name or address against
// the client, the partner and the Cc list. Admin-gated, rate-limited,
// read-only.
//
// The fake provider is scripted with the filter the model would return, so the
// result doesn't depend on what else is in the store. Without a store there are
// no projects and the route answers before calling the provider.

test("admin search: rejects an unauthenticated request", async ({ request }) => {
  const res = await request.post("/api/admin/search", {
    headers: { "x-forwarded-for": "10.99.17.1" },
    data: { query: "weddings in June with no contract yet" },
  });
  expect(res.status()).toBe(401);
});

test("admin search: rejects a malformed body when authenticated", async ({ adminRequest: request }) => {
  // Missing `query` — a schema violation (400), proving the session was accepted.
  const res = await request.post("/api/admin/search", {
    data: {},
  });
  expect(res.status()).toBe(400);
});

test("admin search: a filter that matches nothing returns no matches", async ({ adminRequest: request, fakes }) => {
  await fakes.script({ replies: [JSON.stringify({ text: "nobody-by-this-name", summary: "No one" })] });
  const res = await request.post("/api/admin/search", {
    data: { query: "weddings in June with no contract yet" },
  });
  expect(res.status()).toBe(200);
  const json = await res.json();
  expect(json.ok).toBe(true);
  expect(json.matches).toEqual([]);
});

test("admin search: finds the project the filter describes", async ({ adminRequest: request, fakes }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const email = `e2e-search-${Date.now()}@example.com`;
  const created = await request.post("/api/admin/create-project", {
    data: { email, clientName: "E2E Search", serviceType: "weddings", force: true },
  });
  const { id } = await created.json();
  await fakes.script({ replies: [JSON.stringify({ text: email, summary: "Projects for that address" })] });
  const res = await request.post("/api/admin/search", { data: { query: `the project for ${email}` } });
  expect(res.status()).toBe(200);
  const json = await res.json();
  expect(json.summary).toBe("Projects for that address");
  expect(json.matches.map((m: { id: string }) => m.id)).toEqual([id]);
});

// Delivered is everything the project owes (src/lib/deliveries.ts) on it, or
// its status; having a gallery is the gallery link alone.
test("admin search: delivered finds a project by what it owes or its status, and has a gallery by the gallery link", async ({
  adminRequest: request,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const name = `Search films ${Date.now()}`;
  const make = async (
    tag: string,
    columns: { service: string; package?: string; status: string; links: string[] },
  ) => {
    const p = await newProject(request, `${name} ${tag}`, { serviceType: columns.service });
    // Written straight to the store, so the status stays as given.
    await patchProject(p.id, {
      status: columns.status,
      ...(columns.package ? { package: columns.package } : {}),
      documents: columns.links.map((type) => ({
        id: `${p.id}-${type}`,
        type,
        label: type,
        url: `https://links.example.com/${type}`,
        uploadedAt: new Date().toISOString(),
        uploadedBy: "julian",
      })),
    });
    return p.id;
  };
  const films = "wedding-films";
  const ids = {
    film: await make("film", { service: films, status: "editing", links: ["film"] }),
    look: await make("look", { service: films, status: "editing", links: ["highlight-film"] }),
    // Handed over with a Gallery link, before there was a kind for a film.
    older: await make("older", { service: films, status: "delivered", links: ["gallery"] }),
    half: await make("half", { service: films, package: "Solo Hybrid", status: "editing", links: ["gallery"] }),
    both: await make("both", { service: films, package: "Solo Hybrid", status: "editing", links: ["gallery", "film"] }),
    photos: await make("photos", { service: "weddings", status: "editing", links: ["gallery"] }),
    due: await make("due", { service: "weddings", status: "editing", links: ["film"] }),
  };
  const found = async (filter: Record<string, unknown>) => {
    await fakes.script({ replies: [JSON.stringify({ text: name, summary: "Those", ...filter })] });
    const res = await request.post("/api/admin/search", { data: { query: "delivered projects" } });
    expect(res.status()).toBe(200);
    return ((await res.json()).matches as { id: string }[]).map((m) => m.id).sort();
  };
  const those = (...keys: (keyof typeof ids)[]) => keys.map((k) => ids[k]).sort();
  expect(await found({ delivered: true })).toEqual(those("film", "older", "both", "photos"));
  expect(await found({ delivered: false })).toEqual(those("look", "half", "due"));
  expect(await found({ hasGallery: true })).toEqual(those("older", "half", "both", "photos"));
  expect(await found({ hasGallery: false })).toEqual(those("film", "look", "due"));
});

// The people beside the client are searched too: the partner's address and
// name, and every address on the Cc list.
test("admin search: finds a project by its partner's address or name, or an address on its Cc list", async ({
  adminRequest: request,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const partner = stampedAddress("search partner");
  const planner = stampedAddress("search planner");
  const partnerName = `Sam Lane${Date.now()}`;
  const { id } = await newProject(request, "Search people", {
    partner: { email: partner, name: partnerName },
    cc: [stampedAddress("search parent"), planner],
  });
  for (const text of [partner, partnerName, planner]) {
    await fakes.script({ replies: [JSON.stringify({ text, summary: "Projects for that person" })] });
    const res = await request.post("/api/admin/search", { data: { query: `the project with ${text} on it` } });
    expect(res.status(), text).toBe(200);
    const json = await res.json();
    expect(json.summary, text).toBe("Projects for that person");
    expect(json.matches.map((m: { id: string }) => m.id), text).toEqual([id]);
  }
});
