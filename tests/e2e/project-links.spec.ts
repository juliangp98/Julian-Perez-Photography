import AxeBuilder from "@axe-core/playwright";
import type { APIRequestContext } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { newProject as createProject, patchProject, readProject, type NewProjectOptions } from "./support/test-store";
import { uniqueFile } from "./support/blob";
import { looksIn } from "./support/looks";
import { editor, richLinks } from "./support/rich-text";
import { fileHref, projectUploadFolder } from "../../src/lib/uploads";

// Links and files on a project: the proposal, contract, invoice, highlights,
// gallery and film links Julian adds from the admin, and the files a client
// uploads. The owner's changes go through /api/admin/update; a client's upload
// through /api/portal/attach-document, which only takes the kinds a client may
// add. Adding highlights, the gallery or a film moves the project along, by
// what it owes (src/lib/deliveries.ts), and emails no one. A film is a link to
// watch it on, never a file.
// A stored file on the admin pages opens through the file route, never at its
// Blob address. The portal shows the client every entry and how they're paying,
// never the budget; a second photographer sees neither money nor paperwork.
// The project's add-ons go through the same route: the client sees them with
// their prices, and a second photographer's page never holds them.
// Compose's hand-off fills the link in as a named link, read from the Email
// body's links (richLinks).

const link = (path: string) => `https://links.example.com/${path}`;

test("admin update: a link change needs the owner's session", async ({ request }) => {
  const res = await request.post("/api/admin/update", {
    data: { id: "p1", addDocument: { type: "gallery", label: "Gallery", url: link("gallery") } },
  });
  expect(res.status()).toBe(401);
});

test("admin update: a link must be a web address, of a kind Julian can add", async ({
  adminRequest: request,
}) => {
  const rejected = [
    { type: "gallery", label: "Gallery", url: "javascript:alert(1)" },
    { type: "gallery", label: "Gallery", url: "not a link" },
    { type: "gallery", label: "", url: link("gallery") },
    // Filed by the site itself, never added by hand.
    { type: "questionnaire-pdf", label: "Answers", url: link("answers.pdf") },
    { type: "made-up", label: "Something", url: link("x") },
    { type: "invoice", label: "Invoice", url: link("invoice"), dueAt: "June 1" },
  ];
  for (const addDocument of rejected) {
    const res = await request.post("/api/admin/update", { data: { id: "p1", addDocument } });
    expect(res.status(), JSON.stringify(addDocument)).toBe(400);
  }
});

test("admin update: a film is a link to watch it on, never one of the site's own files", async ({
  adminRequest: request,
}) => {
  // No project has the id "p1", so a link that gets past the refusal is a 404.
  const add = (type: string, url: string, more: Record<string, unknown> = {}) =>
    request.post("/api/admin/update", { data: { id: "p1", addDocument: { type, label: "Film", url }, ...more } });
  const file = uniqueFile("portal/", "film.mp4");
  for (const type of ["highlight-film", "film"]) {
    for (const url of [
      file,
      `${file}?download=1`,
      `${file}#t=10`,
      // As the project's own pages link to it.
      new URL(fileHref("p1", file), "https://example.com").toString(),
    ]) {
      const refused = await add(type, url);
      expect(refused.status(), `${type}: ${url}`).toBe(422);
      expect((await refused.json()).error).toBe(
        "That's a private file, so your client couldn't open it. Add a link to watch the film.",
      );
    }
    expect((await add(type, "https://youtu.be/dQw4w9WgXcQ")).status(), type).toBe(404);
  }
  // The other kinds still take a file of the site's.
  for (const type of ["gallery", "highlights", "timeline", "other"]) {
    expect((await add(type, file)).status(), type).toBe(404);
  }
});

test("admin update: an add needs a project that's there, and a change or removal an entry it lists", async ({
  adminRequest: request,
}) => {
  // No project has this id.
  const added = await request.post("/api/admin/update", {
    data: { id: "p1", addDocument: { type: "invoice", label: "Retainer", url: link("invoice"), dueAt: "2027-06-01" } },
  });
  expect(added.status()).toBe(404);
  expect((await added.json()).error).toBe("That project wasn't found.");
  // A field's edit changes nothing either, but the route accepts each shape.
  for (const change of [
    { fields: { paymentMethod: "zelle" } },
    { fields: { paymentMethod: "" } },
  ]) {
    const res = await request.post("/api/admin/update", { data: { id: "p1", ...change } });
    expect(res.status(), JSON.stringify(change)).toBe(200);
    expect((await res.json()).ok).toBe(true);
  }
  // Removed, or moved up to its booking, since the page loaded.
  for (const change of [
    { patchDocument: { id: "abc", paidAt: "2027-05-20" } },
    { patchDocument: { id: "abc", paidAt: null } },
    { patchDocument: { id: "abc", type: "map" } },
    { removeDocumentId: "abc" },
  ]) {
    const res = await request.post("/api/admin/update", { data: { id: "p1", ...change } });
    expect(res.status(), JSON.stringify(change)).toBe(404);
    expect((await res.json()).error).toBe("That link isn't on the session any more. Reload the page.");
  }
  const unknown = await request.post("/api/admin/update", {
    data: { id: "p1", fields: { paymentMethod: "barter" } },
  });
  expect(unknown.status()).toBe(400);
});

test("admin update: an add-on needs the owner's session, a name and a project that's there", async ({
  keyless,
  adminRequest,
}) => {
  const post = (as: APIRequestContext, data: Record<string, unknown>) =>
    as.post("/api/admin/update", { data: { id: "p1", ...data } });
  const album = { addAddOn: { name: "Album", price: "$350" } };
  expect((await post(keyless, album)).status()).toBe(401);
  expect((await post(keyless, { removeAddOnId: "a1" })).status()).toBe(401);

  for (const name of ["", "   "]) {
    const unnamed = await post(adminRequest, { addAddOn: { name, price: "$350" } });
    expect(unnamed.status()).toBe(422);
    expect((await unnamed.json()).error).toBe("Name the add-on first.");
  }
  // Longer than a name or a price may be.
  expect((await post(adminRequest, { addAddOn: { name: "n".repeat(121) } })).status()).toBe(400);
  expect((await post(adminRequest, { addAddOn: { name: "Album", price: "1".repeat(61) } })).status()).toBe(400);
  // No project has the id "p1".
  for (const change of [album, { removeAddOnId: "a1" }]) {
    const gone = await post(adminRequest, change);
    expect(gone.status()).toBe(404);
    expect((await gone.json()).error).toBe("That project wasn't found.");
  }
});

test("add-ons: a project holds up to 20, two added at once included, and one already off can be taken off again", async ({
  adminRequest,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "add-on limit");
  const held = Array.from({ length: 19 }, (_, i) => ({ id: `a${i}`, name: `Add-on ${i}`, price: "$25 each" }));
  await patchProject(p.id, { add_ons: held });
  const add = (name: string) =>
    adminRequest.post("/api/admin/update", { data: { id: p.id, addAddOn: { name } } });

  // The last place goes to one of the two.
  const both = await Promise.all([add("One"), add("Other")]);
  expect(both.map((r) => r.status()).sort()).toEqual([200, 422]);
  const refused = both.find((r) => r.status() === 422)!;
  expect((await refused.json()).error).toBe("A session holds up to 20 add-ons.");
  const saved = ((await readProject(p.id, "add_ons"))?.add_ons ?? []) as { id: string; name: string; price?: string }[];
  expect(saved).toHaveLength(20);
  expect(saved.slice(0, 19)).toEqual(held);
  // No price given, none kept.
  expect(Object.keys(saved[19]).sort()).toEqual(["id", "name"]);

  // Taken off, then again from a page that hasn't caught up.
  await p.update({ removeAddOnId: "a3" });
  await p.update({ removeAddOnId: "a3" });
  const left = ((await readProject(p.id, "add_ons"))?.add_ons ?? []) as { id: string }[];
  expect(left.map((a) => a.id)).toEqual(saved.map((a) => a.id).filter((id) => id !== "a3"));
});

// A fresh project for one test, a wedding unless it says otherwise, with the
// address its client signs in with and the owner's changes to it.
async function newProject(adminRequest: APIRequestContext, tag: string, opts?: NewProjectOptions) {
  const p = await createProject(adminRequest, `Links ${tag}`, opts);
  const update = async (data: Record<string, unknown>) => {
    const r = await adminRequest.post("/api/admin/update", { data: { id: p.id, ...data } });
    expect(r.status(), JSON.stringify(data)).toBe(200);
  };
  return { ...p, update };
}

test("links: highlights move the project to Editing and the gallery to Delivered, with no email", async ({
  adminRequest,
  adminPage,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "advance");

  await p.update({ addDocument: { type: "highlights", label: "Highlights", url: link("highlights") } });
  // A save of other fields carries no status, so it leaves the new one alone.
  await p.update({ fields: { partnerName: "Sam" } });
  await adminPage.goto(`/admin/projects/${p.id}?tab=links`);
  await expect(adminPage.locator("#project-status")).toHaveValue("editing");

  await p.update({ addDocument: { type: "gallery", label: "Gallery", url: link("gallery") } });
  // A later highlights link never moves a delivered project back.
  await p.update({ addDocument: { type: "highlights", label: "More highlights", url: link("more") } });
  await adminPage.reload();
  await expect(adminPage.locator("#project-status")).toHaveValue("delivered");

  const links = adminPage.locator("#links");
  await expect(links.getByRole("link", { name: "More highlights" })).toHaveAttribute("href", link("more"));
  // The gallery has a template that carries its link, so it offers the
  // hand-off: Compose's bar opens on that template, filled with the link as
  // its words (alone on its line, so with a capital), in view.
  await links.getByRole("link", { name: "Tell the client" }).click();
  await expect(adminPage).toHaveURL(/compose=gallery-delivery/);
  await expect(adminPage.getByRole("button", { name: "Write email", exact: true })).toHaveAttribute("aria-expanded", "true");
  const body = await editor(adminPage, "Email body");
  await expect.poll(() => richLinks(body)).toContainEqual({ words: "Your gallery", href: link("gallery") });
  await expect(adminPage.getByRole("heading", { name: "Compose email" })).toBeInViewport();

  // A replacement gallery link added after Compose opened on that template
  // gets a fresh draft carrying the new link.
  await adminPage.getByRole("navigation", { name: "Project" }).getByRole("link", { name: "Files" }).click();
  await links.getByLabel("Kind").selectOption({ label: "Gallery" });
  await links.getByLabel("Link", { exact: true }).fill(link("gallery-final"));
  await links.getByLabel("Shown as (optional)").fill("Final gallery");
  await links.getByRole("button", { name: "Add link" }).click();
  await expect(links.getByRole("status").filter({ hasText: "Added." })).toBeVisible();
  // Only the entry the email would carry (the newest gallery) offers it.
  await expect(links.getByRole("link", { name: "Tell the client" })).toHaveCount(1);
  await links
    .getByRole("listitem")
    .filter({ hasText: "Final gallery" })
    .getByRole("link", { name: "Tell the client" })
    .click();
  const fresh = await editor(adminPage, "Email body");
  await expect.poll(() => richLinks(fresh)).toContainEqual({ words: "Your gallery", href: link("gallery-final") });
  expect((await richLinks(fresh)).map((l) => l.href)).not.toContain(link("gallery"));

  // Adding a link tells the client nothing: that's a Compose email.
  const sent = (await fakes.calls("resend")).filter(
    (c) => c.path === "/emails" && [c.body?.to].flat().includes(p.email),
  );
  expect(sent).toEqual([]);
});

const statusOf = async (id: string) => (await readProject(id, "status")).status;
const FILMS = { serviceType: "wedding-films" };

test("links: a highlight film moves a project to Editing, and a full film moves one that owes a film alone to Delivered", async ({
  adminRequest,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "film", FILMS);
  await p.update({ fields: { package: "Story Film" } });
  const add = (type: string, url = link(type)) => p.update({ addDocument: { type, label: type, url } });

  await add("highlight-film");
  expect(await statusOf(p.id)).toBe("editing");
  // A second look, or the photos' own, moves it no further.
  await add("highlight-film", link("highlight-film-again"));
  await add("highlights");
  expect(await statusOf(p.id)).toBe("editing");
  // A playlist is one link, like any other, kept as it was pasted.
  const playlist = "https://www.youtube.com/playlist?list=PLe2eExample";
  await add("film", playlist);
  expect(await statusOf(p.id)).toBe("delivered");
  const saved = (await readProject(p.id, "documents")).documents as { id: string; type: string; url: string }[];
  expect(saved.at(-1)).toMatchObject({ type: "film", url: playlist });

  // One added since, or taken off, leaves the status where it is.
  await add("highlight-film", link("late"));
  await p.update({ removeDocumentId: saved.at(-1)!.id });
  expect(await statusOf(p.id)).toBe("delivered");

  // A closed project isn't opened again.
  await p.update({ fields: { status: "archived" } });
  expect(await statusOf(p.id)).toBe("archived");
  await add("film");
  expect(await statusOf(p.id)).toBe("archived");

  const sent = (await fakes.calls("resend")).filter(
    (c) => c.path === "/emails" && [c.body?.to].flat().includes(p.email),
  );
  expect(sent).toEqual([]);
});

test("links: a Solo Hybrid is Delivered once the gallery and the full film are both on it, whichever came first", async ({
  adminRequest,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  for (const [first, second] of [
    ["gallery", "film"],
    ["film", "gallery"],
  ]) {
    const p = await newProject(adminRequest, `hybrid ${first} first`, FILMS);
    await p.update({ fields: { package: "Solo Hybrid" } });
    const add = (type: string) => p.update({ addDocument: { type, label: type, url: link(type) } });
    await add("highlight-film");
    expect(await statusOf(p.id), first).toBe("editing");
    await add(first);
    expect(await statusOf(p.id), first).toBe("editing");
    // The same kind again isn't the other one.
    await add(first);
    expect(await statusOf(p.id), first).toBe("editing");
    await add(second);
    expect(await statusOf(p.id), second).toBe("delivered");
  }

  // Both added at the same moment: whichever is saved last sees them both.
  const p = await newProject(adminRequest, "hybrid at once", FILMS);
  await p.update({ fields: { package: "Solo Hybrid" } });
  await Promise.all(
    ["gallery", "film"].map((type) => p.update({ addDocument: { type, label: type, url: link(type) } })),
  );
  expect(await statusOf(p.id)).toBe("delivered");
});

test("links: a full film on a photo project waits for its gallery", async ({ adminRequest }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "photo film");
  await p.update({ addDocument: { type: "film", label: "Full film", url: link("film") } });
  expect(await statusOf(p.id)).toBe("editing");
  await p.update({ addDocument: { type: "gallery", label: "Gallery", url: link("gallery") } });
  expect(await statusOf(p.id)).toBe("delivered");
});

test("links: a private file refused as a film leaves the project as it was, and so does the rest of that change", async ({
  adminRequest,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "private film", FILMS);
  const before = await readProject(p.id, "status, documents, partner_name");
  for (const type of ["highlight-film", "film"]) {
    const res = await adminRequest.post("/api/admin/update", {
      data: {
        id: p.id,
        fields: { partnerName: "Sam" },
        addDocument: { type, label: "Film", url: uniqueFile("portal/", "film.mp4") },
      },
    });
    expect(res.status(), type).toBe(422);
  }
  expect(await readProject(p.id, "status, documents, partner_name")).toEqual(before);
});

test("links: the form takes a film as a link alone, says where each kind moves the project, and offers the newest film's email", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "film form", FILMS);
  await page.goto(`/admin/projects/${p.id}?tab=links`);
  const links = page.locator("#links");
  const moves = (what: string) =>
    links.getByText(
      `Adding highlights or a highlight film moves the project to Editing, and ${what}. Nothing is emailed: use Compose to tell the client.`,
      { exact: true },
    );
  const paste = links.getByText(
    "Paste the video's YouTube address. Your client sees it in their portal as soon as it's added. The WeTransfer copy goes in the email, since its link stops working after a while.",
    { exact: true },
  );
  const upload = links.getByRole("button", { name: "Upload a file instead" });
  await expect(moves("the full film to Delivered")).toBeVisible();

  // Both film kinds come after Gallery.
  const kinds = await links.getByLabel("Kind").getByRole("option").allTextContents();
  const at = kinds.indexOf("Gallery");
  expect(kinds.slice(at, at + 3)).toEqual(["Gallery", "Highlight film", "Full film"]);
  await links.getByLabel("Kind").selectOption({ label: "Gallery" });
  await expect(upload).toBeVisible();
  await expect(paste).toHaveCount(0);
  for (const kind of ["Highlight film", "Full film"]) {
    await links.getByLabel("Kind").selectOption({ label: kind });
    await expect(paste, kind).toBeVisible();
    await expect(upload, kind).toHaveCount(0);
  }

  // A private file's address is refused where it was typed.
  await links.getByLabel("Link", { exact: true }).fill(uniqueFile("portal/", "film.mp4"));
  await links.getByRole("button", { name: "Add link" }).click();
  await expect(
    links.getByText("That's a private file, so your client couldn't open it. Add a link to watch the film.", { exact: true }),
  ).toBeVisible();
  await expect(links.getByRole("listitem")).toHaveCount(0);

  // Two full films and a highlight film: the newest of each offers its email.
  for (const [type, label] of [
    ["film", "Ceremony"],
    ["highlight-film", "Highlights reel"],
    ["film", "Whole day"],
  ]) {
    await p.update({ addDocument: { type, label, url: link(label.replace(" ", "-")) } });
  }
  await page.reload();
  const row = (label: string) => links.getByRole("listitem").filter({ hasText: label });
  await expect(links.getByRole("link", { name: "Tell the client" })).toHaveCount(2);
  await expect(row("Whole day").getByRole("link", { name: "Tell the client" })).toHaveAttribute(
    "href",
    /[?&]compose=film-delivery&/,
  );
  await expect(row("Highlights reel").getByRole("link", { name: "Tell the client" })).toHaveAttribute(
    "href",
    /[?&]compose=highlight-film&/,
  );
  await expect(row("Whole day")).toContainText("Full film");

  // What it owes follows the package, then the service.
  await p.update({ fields: { package: "Solo Hybrid" } });
  await page.reload();
  await expect(moves("it moves to Delivered once the gallery and the full film are both here")).toBeVisible();
  const photos = await newProject(adminRequest, "photo form");
  await page.goto(`/admin/projects/${photos.id}?tab=links`);
  await expect(moves("the gallery to Delivered")).toBeVisible();
});

test("links: a map the couple sent as something else is put right on the Files tab, between the kinds they can choose alone", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "wrong kind");
  await p.update({ addDocument: { type: "other", label: "Venue floor plan", url: link("floor-plan") } });
  await p.update({ addDocument: { type: "contract", label: "Agreement", url: link("agreement") } });
  const entries = async () => (await readProject(p.id, "documents")).documents as { id: string; label: string; type: string }[];
  const kinds = async () => (await entries()).map((d) => `${d.label}: ${d.type}`);

  await page.goto(`/admin/projects/${p.id}?tab=links`);
  const links = page.locator("#links");
  const kind = links.getByLabel("What Venue floor plan is", { exact: true });
  const save = links.getByRole("button", { name: "Save what Venue floor plan is" });
  await expect(kind).toHaveValue("other");
  await expect(kind.getByRole("option")).toHaveText(["Timeline", "Map or floor plan", "Moodboard", "General"]);
  // A contract keeps its kind.
  await expect(links.getByLabel("What Agreement is")).toHaveCount(0);
  // Going through the list saves nothing, and the pick waits for Save.
  await expect(save).toHaveCount(0);
  await kind.selectOption({ label: "Moodboard" });
  await kind.selectOption({ label: "Map or floor plan" });
  expect(await kinds()).toEqual(["Venue floor plan: other", "Agreement: contract"]);
  // One that couldn't be saved stays picked.
  await page.route("**/api/admin/update", (route) => route.fulfill({ status: 500, json: { error: "An internal detail" } }), { times: 1 });
  await save.click();
  await expect(links.getByRole("alert")).toHaveText("Couldn't save that. Try again.");
  await expect(kind).toHaveValue("map");
  // While the page hasn't caught up, it stays what was picked, with nothing left
  // to save.
  let arrive = () => {};
  const held = new Promise<void>((resolve) => (arrive = resolve));
  const refresh = (url: URL) => url.searchParams.has("_rsc");
  await page.route(refresh, async (route) => {
    await held;
    await route.continue();
  });
  const row = links.getByRole("listitem").filter({ hasText: "Venue floor plan" });
  await save.click();
  await expect(links.getByRole("status").filter({ hasText: "Kind changed." })).toBeVisible();
  await expect(row).toContainText("General · Julian");
  await expect(kind).toHaveValue("map");
  await expect(save).toHaveCount(0);
  arrive();
  await expect(row).toContainText("Map or floor plan · Julian");
  expect(await kinds()).toEqual(["Venue floor plan: map", "Agreement: contract"]);

  // The route holds to the same: neither into another kind nor out of one.
  const [map, contract] = await entries();
  const change = (id: string, type: string) => adminRequest.post("/api/admin/update", { data: { id: p.id, patchDocument: { id, type } } });
  for (const type of ["contract", "gallery", "film", "questionnaire-pdf", "nonsense"]) expect((await change(map.id, type)).status(), type).toBe(400);
  const kept = await change(contract.id, "map");
  expect(kept.status()).toBe(422);
  expect((await kept.json()).error).toBe("That one keeps its kind. Remove it and add it again under another.");
  expect(await kinds()).toEqual(["Venue floor plan: map", "Agreement: contract"]);
});

test("links: the status in the header follows a link that moved it, and saving details keeps it", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "form");
  await page.goto(`/admin/projects/${p.id}?tab=links`);
  await expect(page.locator("#project-status")).toHaveValue("new-inquiry");

  const links = page.locator("#links");
  await links.getByLabel("Kind").selectOption({ label: "Highlights" });
  await links.getByLabel("Link", { exact: true }).fill(link("highlights"));
  await links.getByRole("button", { name: "Add link" }).click();
  await expect(links.getByRole("status").filter({ hasText: "Added." })).toBeVisible();
  // No reload: the header shows the new status, and the tracker the new stage.
  await expect(page.locator("#project-status")).toHaveValue("editing");
  await expect(page.getByText(/^Step \d+ of \d+: Editing$/)).toBeVisible();

  // Saving the details never writes a status back.
  await page.goto(`/admin/projects/${p.id}?tab=details`);
  await page.getByLabel("Partner name").fill("Sam");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await page.reload();
  await expect(page.locator("#project-status")).toHaveValue("editing");
  await expect(page.getByLabel("Partner name")).toHaveValue("Sam");
});

test("links: two added at the same moment are both kept", async ({ adminRequest, adminPage }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "pair");
  await Promise.all([
    p.update({ addDocument: { type: "proposal", label: "Proposal", url: link("proposal") } }),
    p.update({ addDocument: { type: "contract", label: "Contract", url: link("contract") } }),
  ]);
  await adminPage.goto(`/admin/projects/${p.id}?tab=links`);
  const links = adminPage.locator("#links");
  await expect(links.getByRole("link", { name: "Proposal" })).toBeVisible();
  await expect(links.getByRole("link", { name: "Contract" })).toBeVisible();
});

test("links: the owner adds an invoice, marks it paid and removes it from the project page", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "page");
  await page.goto(`/admin/projects/${p.id}?tab=links`);
  const links = page.locator("#links");
  await expect(links.getByText(/Nothing here yet/)).toBeVisible();

  // A link that isn't a web address is caught before it's sent.
  await links.getByLabel("Kind").selectOption({ label: "Invoice" });
  await links.getByLabel("Link", { exact: true }).fill("ftp://files.example.com/invoice");
  await links.getByRole("button", { name: "Add link" }).click();
  await expect(links.getByRole("alert")).toContainText("starting with https://");

  await links.getByLabel("Link", { exact: true }).fill(link("retainer"));
  await links.getByLabel("Shown as (optional)").fill("Retainer invoice");
  await links.getByRole("button", { name: "Add link" }).click();
  await expect(links.getByRole("status").filter({ hasText: "Added." })).toBeVisible();
  const row = links.getByRole("listitem").filter({ hasText: "Retainer invoice" });
  await expect(row.getByRole("link", { name: "Retainer invoice" })).toHaveAttribute("href", link("retainer"));
  await expect(row).toContainText("Invoice · Julian");
  await expect(row).toContainText("Not paid yet");

  await row.getByRole("button", { name: "Mark paid" }).click();
  await expect(links.getByRole("status").filter({ hasText: "Marked paid." })).toBeVisible();
  await expect(row).toContainText(/Paid \w+ \d+, \d{4}/);
  await expect(row.getByRole("button", { name: "Mark unpaid" })).toBeVisible();

  const scan = await new AxeBuilder({ page })
    .include("#links")
    .withTags(["wcag2a", "wcag2aa"])
    .disableRules(["color-contrast"])
    .analyze();
  expect(scan.violations).toEqual([]);

  page.once("dialog", (dialog) => dialog.accept());
  await row.getByRole("button", { name: "Remove" }).click();
  await expect(links.getByRole("status").filter({ hasText: "Removed." })).toBeVisible();
  await expect(links.getByRole("link", { name: "Retainer invoice" })).toHaveCount(0);
});

test("links: a stored proposal, file and questionnaire upload open through the file route on the Overview and the Links tab", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "stored");
  const proposal = uniqueFile("portal/", "proposal.pdf");
  const floorPlan = uniqueFile("portal/", "floor-plan.pdf");
  const upload = uniqueFile("questionnaires/weddings/", "mood.png");
  await p.update({ addDocument: { type: "proposal", label: "Your proposal", url: proposal } });
  await p.update({ addDocument: { type: "other", label: "Floor plan", url: floorPlan } });
  await p.update({ addDocument: { type: "invoice", label: "Retainer invoice", url: link("retainer") } });
  await patchProject(p.id, {
    questionnaire_snapshot: JSON.stringify({
      gettingReady: "Yes",
      inspirationFiles: JSON.stringify([{ url: upload, name: "mood.png", size: 1 }]),
    }),
  });

  // The Overview (a lead's, which shows the proposal link), and the upload in
  // the client's answers.
  await page.goto(`/admin/projects/${p.id}`);
  await expect(page.locator(`a[href="${fileHref(p.id, proposal)}"]`).first()).toBeVisible();
  await expect(page.locator(`a[href="${fileHref(p.id, upload)}"]`)).toHaveCount(1);
  await expect(page.locator('a[href*="blob.vercel-storage.com"]')).toHaveCount(0);

  // The Links tab: each stored file through the route, a link as it is.
  await page.goto(`/admin/projects/${p.id}?tab=links`);
  const links = page.locator("#links");
  await expect(links.getByRole("link", { name: "Your proposal" })).toHaveAttribute("href", fileHref(p.id, proposal));
  await expect(links.getByRole("link", { name: "Floor plan" })).toHaveAttribute("href", fileHref(p.id, floorPlan));
  await expect(links.getByRole("link", { name: "Retainer invoice" })).toHaveAttribute("href", link("retainer"));
  await expect(page.locator('a[href*="blob.vercel-storage.com"]')).toHaveCount(0);
});

test("portal: a client can upload a timeline, never a contract", async ({
  adminRequest,
  adminPage,
  portalRequest,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "upload");
  const portal = await portalRequest(p.email);
  // An upload of its own in the project's folder: entries are shared across the test store.
  const file = uniqueFile(projectUploadFolder(p.id), "day-of.pdf");
  const attach = (type: string) =>
    portal.post("/api/portal/attach-document", {
      data: { projectId: p.id, url: file, label: "Day-of timeline.pdf", type },
    });

  for (const type of ["contract", "invoice", "proposal", "gallery", "highlight-film", "film"]) {
    expect((await attach(type)).status(), type).toBe(400);
  }
  expect((await attach("timeline")).status()).toBe(200);

  await adminPage.goto(`/admin/projects/${p.id}?tab=links`);
  const row = adminPage.locator("#links").getByRole("listitem").filter({ hasText: "Day-of timeline.pdf" });
  await expect(row).toContainText("Timeline · Client");
  await expect(adminPage.locator("#links").getByRole("listitem")).toHaveCount(1);
});

// A project with money, paperwork and a shared timeline on it.
async function bookedProject(adminRequest: APIRequestContext, tag: string) {
  const p = await newProject(adminRequest, tag);
  await p.update({ fields: { package: "Silver", budget: "$3,000", paymentMethod: "zelle" } });
  await p.update({ addDocument: { type: "invoice", label: "Retainer invoice", url: link("retainer"), dueAt: "2027-06-01" } });
  await p.update({ addDocument: { type: "timeline", label: "Day-of timeline", url: link("timeline") } });
  await p.update({ addDocument: { type: "gallery", label: "Gallery", url: link("gallery") } });
  await p.update({ addAddOn: { name: "Linen album", price: "$275 as agreed" } });
  await p.update({ addAddOn: { name: "Drone footage" } });
  return p;
}

test("portal: the client sees their links, the invoice's due date and how they're paying, not the budget", async ({
  adminRequest,
  portalPage,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await bookedProject(adminRequest, "client");
  const page = await portalPage(p.email);
  await page.goto(`/portal/projects/${p.id}`);

  // Delivered, so the next step is the gallery, with the open invoice beside it.
  const next = page.getByRole("region", { name: "Your next step" });
  await expect(next.getByRole("link", { name: "View your gallery" })).toHaveAttribute("href", link("gallery"));
  await expect(next.getByRole("link", { name: "Pay the invoice" })).toHaveAttribute("href", link("retainer"));
  expect(await looksIn(next)).toEqual([
    ["View your gallery", "outlined"],
    ["Pay the invoice", "filled"],
  ]);
  const invoice = page.getByRole("link", { name: /Retainer invoice/ });
  await expect(invoice).toHaveAttribute("href", link("retainer"));
  await expect(invoice).toContainText("Due June 1, 2027");
  await expect(page.getByRole("heading", { name: "Payments and files", exact: true })).toBeVisible();
  await expect(page.getByText("Paying by")).toBeVisible();
  await expect(page.getByText("Zelle", { exact: true })).toBeVisible();
  // The how-to-pay line for that method sits under it, and the next step
  // that asks for the payment carries it too.
  const howToPay = "Pay by Zelle. Ask me for the details if you don't have them.";
  await expect(page.getByText(howToPay, { exact: true })).toBeVisible();
  await expect(next).toContainText(howToPay);
  await expect(page.getByText("Silver", { exact: true })).toBeVisible();
  // The add-ons, in the order they were added, each with its price if it has one.
  const addOns = page.getByText("Add-ons", { exact: true }).locator("xpath=..").getByRole("listitem");
  await expect(addOns).toHaveText(["Linen album, $275 as agreed", "Drone footage"]);

  await expect(page.getByText("Budget")).toHaveCount(0);
  await expect(page.getByText("$3,000")).toHaveCount(0);

  // The upload picker offers only the kinds a client may add.
  // It opens on none of them, and asks.
  const asks = page.getByLabel("What is it?");
  await expect(asks).toHaveValue("");
  await expect(asks.getByRole("option")).toHaveText(["What is it?", "Timeline", "Map or floor plan", "Moodboard", "General"]);
});

test("portal: the client reads what's ready, watches the newest film from the card, and finds every one under its kind", async ({
  adminRequest,
  portalPage,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "films portal", FILMS);
  await p.update({ fields: { package: "Solo Hybrid" } });
  const add = (type: string, label: string, url: string) => p.update({ addDocument: { type, label, url } });
  await add("highlight-film", "Highlights reel", link("reel"));
  const page = await portalPage(p.email);
  const next = page.getByRole("region", { name: "Your next step" });
  await page.goto(`/portal/projects/${p.id}`);
  await expect(next).toContainText("Your highlight film is ready");
  await expect(next).toContainText("Your gallery and full film come next.");
  await expect(next.getByRole("link", { name: "Watch your highlight film" })).toHaveAttribute("href", link("reel"));
  await expect(next.getByRole("link", { name: "Watch your highlight film" })).toHaveAttribute("target", "_blank");

  await add("gallery", "Wedding gallery", link("gallery"));
  await add("film", "Ceremony", link("ceremony"));
  await add("film", "Whole day", link("whole-day"));
  await page.reload();
  await expect(next).toContainText("Your gallery and full film are ready");
  await expect(next.getByRole("link", { name: "Watch your full film" })).toHaveAttribute("href", link("whole-day"));
  await expect(next.getByRole("link", { name: "View your gallery" })).toHaveAttribute("href", link("gallery"));
  // Each says its kind, a word and not a stored slug, and is watched, not opened.
  for (const [name, url, kind] of [
    ["Highlights reel", "reel", "Highlight film, added "],
    ["Ceremony", "ceremony", "Full film, added "],
    ["Whole day", "whole-day", "Full film, added "],
  ]) {
    const row = page.getByRole("link", { name: new RegExp(name) });
    await expect(row).toHaveAttribute("href", link(url));
    await expect(row).toContainText(kind);
    await expect(row).toContainText("Watch");
  }
});

test("portal: a second photographer sees the timeline, not the money or the paperwork", async ({
  adminRequest,
  portalPage,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await bookedProject(adminRequest, "second");
  await p.update({ addDocument: { type: "highlight-film", label: "The short one", url: link("short-film") } });
  await p.update({ addDocument: { type: "film", label: "The long one", url: link("long-film") } });
  await p.update({ addDocument: { type: "map", label: "Venue floor plan", url: link("floor-plan") } });
  // The client's planning answers: some about the shoot, some about the
  // booking (the tier, an add-on), and one key the questionnaire doesn't know.
  await patchProject(p.id, {
    questionnaire_snapshot: JSON.stringify({
      bookingStatus: "I'm already booked, let's plan",
      package: "Silver",
      essentialsSecondShooter: "Yes",
      gettingReady: "Yes",
      gettingReadyAddress: "12 Garden Lane, Fairfax, VA",
      legacyNote: "Booked the Silver tier",
    }),
  });
  const second = `e2e-links-shooter-${Date.now()}@example.com`;
  const grant = await adminRequest.post("/api/admin/collaborators", {
    data: { action: "add", projectId: p.id, email: second, sendInvite: false },
  });
  expect(grant.status()).toBe(200);

  const page = await portalPage(second);
  await page.goto(`/portal/projects/${p.id}`);
  await expect(page.getByText("Shared with you")).toBeVisible();
  await expect(page.getByRole("link", { name: /Day-of timeline/ })).toHaveAttribute("href", link("timeline"));
  await expect(page.getByRole("link", { name: /Venue floor plan/ })).toHaveAttribute("href", link("floor-plan"));
  // The planning answers they shoot from are there; the booking ones are not.
  await expect(page.getByText("Would you like getting-ready coverage?")).toBeVisible();
  await expect(page.getByText("12 Garden Lane, Fairfax, VA")).toBeVisible();

  for (const hidden of [
    "Budget",
    "$3,000",
    "Package",
    "Silver",
    "already booked",
    "second-shooter add-on",
    "legacyNote",
    "Paying by",
    "Zelle",
    "Retainer invoice",
    "Add-ons",
    "Linen album",
    "$275",
    "Drone footage",
    "Highlight film",
    "The short one",
    "Full film",
    "The long one",
  ]) {
    await expect(page.getByText(hidden), hidden).toHaveCount(0);
  }
  await expect(page.getByRole("link", { name: /View your gallery/ })).toHaveCount(0);
  // The same holds for what the page was sent, not only what it draws.
  const html = await page.content();
  for (const hidden of [
    "$3,000",
    "Silver",
    "already booked",
    link("retainer"),
    link("gallery"),
    link("short-film"),
    link("long-film"),
    "Linen album",
    "$275",
    "Drone footage",
  ]) {
    expect(html, hidden).not.toContain(hidden);
  }
});
