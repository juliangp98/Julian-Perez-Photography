import { test, expect, hasTestStore } from "./support/fixtures";
import { formKeyFor as key } from "./support/auth-secret";
import { newBooking } from "./support/bookings";
import { newProject, patchProject, readProject, stampedAddress } from "./support/test-store";
import { sentTo } from "./support/inbound";
import { advanceToLastSection, satisfyVisible } from "./support/questionnaire";
import { editor, richLinks, richText } from "./support/rich-text";
import { keepsEarlierPrices } from "../../src/lib/price-history";
import { siteSettingsFallback } from "../../src/lib/site-settings-data";

// A project's form links and the emails that carry them. The questionnaire
// link (and the inquiry link for a project with no service) names only the
// project and its key; the form reads the client's details on the server when
// the key matches, so their email and phone never ride in an address. Every
// email before the shoot asks for the questionnaire while it isn't back, how
// to pay shows only while an invoice is open, and the planning call is the
// one for the service. Compose fills each link token as a named link: the
// words LINK_WORDS gives it (with a capital where it starts a line) going to
// the token's address. The body is read as the text the server stores for it
// (richText: "words: address" alone on a line, "words (address)" beside other
// words) and as its links (richLinks), never as the editor's own text. A
// booking's session's keyed link opens the booking's form, which leaves out
// the package and "Related sessions" and says so when it posts.

// The questionnaire line's words before its link, to the couple alone.
const KEYED_NUDGE =
  "When you have a few minutes, there's one thing that helps me prepare, and it's already filled in with what I have:";

const esc = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The questionnaire's package question, by its label.
const PACKAGE_QUESTION = /Which package are you booked into/;

// The questionnaire's address with the project's key, whatever the origin.
const keyedForm = (id: string) => new RegExp(`/questionnaire/weddings\\?project=${id}&key=${key(id)}$`);

test.describe("form links against the test store", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("the questionnaire link names the project and its key, and opens with the client's details", async ({
    adminRequest,
    portalPage,
    page,
    browser,
    baseURL,
  }) => {
    const p = await newProject(adminRequest, `Form ${Date.now()}`);
    await patchProject(p.id, { phone: "(703) 555-0177" });
    const link = `/questionnaire/weddings?project=${p.id}&key=${key(p.id)}`;

    // The portal's button carries only that.
    const client = await portalPage(p.email);
    await client.goto(`/portal/projects/${p.id}`);
    const button = client.locator(`a[href^="/questionnaire/weddings?project="]`).first();
    await expect(button).toHaveAttribute("href", link);

    await page.goto(link);
    await expect(page.getByLabel("Your full name")).toHaveValue(p.name);
    await expect(page.getByLabel("Email address")).toHaveValue(p.email);
    await expect(page.getByLabel("Phone number")).toHaveValue("(703) 555-0177");

    // A wrong key opens the form empty, whatever its characters, in a browser
    // that isn't signed in and never had the right one.
    const elsewhere = await browser.newContext({ baseURL });
    const stranger = await elsewhere.newPage();
    await stranger.goto(`/questionnaire/weddings?project=${p.id}&key=0000000000000000`);
    await expect(stranger.getByLabel("Email address")).toHaveValue("");
    const odd = await stranger.goto(`/questionnaire/weddings?project=${p.id}&key=${encodeURIComponent("é".repeat(16))}`);
    expect(odd?.status()).toBe(200);
    await expect(stranger.getByLabel("Email address")).toHaveValue("");
    // An older link's own fields still prefill.
    await stranger.goto(`/questionnaire/weddings?project=${p.id}&fullName=Older+Link`);
    await expect(stranger.getByLabel("Your full name")).toHaveValue("Older Link");
    await elsewhere.close();
  });

  test("a project's own form names the prices it began under, with or without its key, and a form with no project the day's", async ({ adminRequest, page }) => {
    const p = await newProject(adminRequest, `Form prices ${Date.now()}`, { serviceType: "graduation" });
    // The page's whole source, so a line it doesn't show isn't in it either.
    const expectPrices = async (query: string, earlier: boolean) => {
      const html = await (await page.request.get(`/questionnaire/graduation${query}`)).text();
      const lines = ["each additional grad is +$60.", "each additional grad is +$50."];
      const [shown, other] = earlier ? lines : lines.toReversed();
      expect(html, query).toContain(shown);
      expect(html, query).not.toContain(other);
      return html;
    };
    // The link in an email with anyone in Cc carries no key.
    const bare = `?project=${p.id}`;
    const keyed = `${bare}&key=${key(p.id)}`;
    await patchProject(p.id, { created_at: "2026-12-22T17:00:00Z" });
    expect(await expectPrices(keyed, true)).toContain(p.email);
    // The day a project began is all a link without the key gives away.
    expect(await expectPrices(bare, true)).not.toContain(p.email);
    await patchProject(p.id, { created_at: "2027-01-02T17:00:00Z" });
    await expectPrices(keyed, false);
    await expectPrices(bare, false);
    await expectPrices("", keepsEarlierPrices(new Date().toISOString()));
  });

  test("a booking's session's keyed link opens the form without the package or Related sessions, and its answers go in without them", async ({
    adminRequest,
    page,
  }) => {
    test.slow();
    const email = stampedAddress("form booking");
    const engagement = await newProject(adminRequest, `Form booking engagement ${Date.now()}`, {
      serviceType: "engagements-couples",
      eventDate: "2030-03-01",
      email,
    });
    const wedding = await newProject(adminRequest, `Form booking wedding ${Date.now()}`, { eventDate: "2030-06-01", email });
    await newBooking(adminRequest, [engagement, wedding], `E2E Form booking ${Date.now()}`);
    const oneOff = await newProject(adminRequest, `Form one-off engagement ${Date.now()}`, { serviceType: "engagements-couples" });
    const bookingStatus = page.getByText(/^Are you already booked, or still exploring\?/).first();
    const keyedLink = (id: string) =>
      `/questionnaire/engagements-couples?${new URLSearchParams({ project: id, key: key(id), phone: "(703) 555-0177" })}`;
    // The keyed link fills the first section (the details), so Next opens the
    // second: the booking status.
    const toBookingStatus = async () => {
      await page.getByRole("button", { name: /Next →/ }).click();
      await expect(bookingStatus).toBeVisible();
    };

    // A one-off's keyed form asks for the package beside the booking status.
    await page.goto(keyedLink(oneOff.id));
    await toBookingStatus();
    await expect(page.getByLabel(PACKAGE_QUESTION)).toBeVisible();

    // The session's keyed form: the same section without it, and no "Related
    // sessions" at the end.
    await page.goto(keyedLink(engagement.id));
    await expect(page.getByLabel("Your full name")).toHaveValue(engagement.name);
    await toBookingStatus();
    await expect(page.getByLabel(PACKAGE_QUESTION)).toHaveCount(0);
    await advanceToLastSection(page);
    await expect(page.getByRole("heading", { name: "Related sessions" })).toHaveCount(0);
    await satisfyVisible(page);
    const submitted = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/questionnaire" && r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Submit questionnaire" }).click();
    const res = await submitted;
    expect(res.status(), await res.text()).toBe(200);
    const posted = res.request().postDataJSON() as { project?: string; key?: string; bookingForm?: boolean; answers: object };
    expect(posted).toMatchObject({ project: engagement.id, key: key(engagement.id), bookingForm: true });
    expect(posted.answers).not.toHaveProperty("package");
    expect(posted.answers).not.toHaveProperty("bundleInterest");
    expect(await res.json()).toMatchObject({ ok: true, attachedToProject: true, booking: true });
    await expect(page.getByRole("heading", { name: "Thank you." })).toBeVisible();
    expect((await readProject(engagement.id, "questionnaire_snapshot")).questionnaire_snapshot).toBeTruthy();
  });

  test("a booking's session's keyed form shows its stored package's sections, and a draft's package from the public form never steers it", async ({
    adminRequest,
    page,
  }) => {
    test.slow();
    // Each wedding in a booking of its own client, beside an engagement.
    const bookedWedding = async (tag: string) => {
      const email = stampedAddress(`form package ${tag}`);
      const engagement = await newProject(adminRequest, `Form package ${tag} engagement ${Date.now()}`, {
        serviceType: "engagements-couples",
        eventDate: "2030-03-01",
        email,
      });
      const wedding = await newProject(adminRequest, `Form package ${tag} wedding ${Date.now()}`, {
        eventDate: "2030-06-01",
        email,
      });
      await newBooking(adminRequest, [engagement, wedding], `E2E Form package ${tag} ${Date.now()}`);
      return { ...wedding, email };
    };
    const keyedLink = (id: string) =>
      `/questionnaire/weddings?${new URLSearchParams({
        project: id,
        key: key(id),
        phone: "(703) 555-0177",
        partnerFullName: "E2E Partner",
        bookingStatus: "I'm already booked, let's plan",
      })}`;
    const submitAll = async () => {
      await advanceToLastSection(page);
      await satisfyVisible(page);
      const submitted = page.waitForResponse(
        (r) => new URL(r.url()).pathname === "/api/questionnaire" && r.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Submit questionnaire" }).click();
      const res = await submitted;
      expect(res.status(), await res.text()).toBe(200);
      return (res.request().postDataJSON() as { answers: Record<string, unknown> }).answers;
    };

    // A Mini wedding: the form asks what a Mini asks, with no getting-ready
    // question, and posts no package.
    const mini = await bookedWedding("mini");
    await patchProject(mini.id, { package: "Mini" });
    await page.goto(keyedLink(mini.id));
    const asMini = await submitAll();
    expect(asMini).not.toHaveProperty("gettingReady");
    expect(asMini).not.toHaveProperty("package");

    // No package stored, and the public form's draft (same address) said
    // Mini: the form still asks the full wedding's questions, as the submit
    // checks them.
    const full = await bookedWedding("draft");
    await page.addInitScript(
      ([k, v]) => window.localStorage.setItem(k, v),
      ["questionnaire-draft-weddings", JSON.stringify({ email: full.email, package: "Mini" })] as const,
    );
    await page.goto(keyedLink(full.id));
    const asFull = await submitAll();
    expect(asFull).toHaveProperty("gettingReady");
    expect(asFull).not.toHaveProperty("package");
  });

  test("a project with no service gets an inquiry link the same way", async ({ adminRequest, portalPage, page }) => {
    const email = `e2e-form-inq-${Date.now()}@example.com`;
    const created = await adminRequest.post("/api/admin/create-project", {
      data: { email, clientName: "E2E No Service", force: true },
    });
    const { id } = await created.json();
    const client = await portalPage(email);
    await client.goto(`/portal/projects/${id}`);
    const link = client.getByRole("link", { name: "Tell me what you're thinking →" });
    await expect(link).toHaveAttribute("href", `/inquire?project=${id}&key=${key(id)}`);
    await page.goto(`/inquire?project=${id}&key=${key(id)}`);
    await expect(page.getByLabel(/^Email/).first()).toHaveValue(email);
  });

  test("every email before the shoot asks for the questionnaire while it isn't back: the sentence as text, the planning questionnaire linked to the keyed address", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await newProject(adminRequest, `Nudge ${Date.now()}`);
    await page.goto(`/admin/projects/${p.id}?compose=discovery-recap#compose`);
    const body = await editor(page, "Email body");
    await expect.poll(() => richText(body)).toContain(`\n\n${KEYED_NUDGE} the planning questionnaire (`);
    // Only its last words link, to the form with the project's key.
    expect((await richLinks(body)).filter((l) => l.href.includes("/questionnaire/"))).toEqual([
      { words: "the planning questionnaire", href: expect.stringMatching(keyedForm(p.id)) },
    ]);
    // No address in it, in the text or in any link.
    const text = await richText(body);
    for (const address of [p.email, encodeURIComponent(p.email)]) {
      expect(text).not.toContain(address);
      for (const link of await richLinks(body)) expect(link.href).not.toContain(address);
    }

    // Back: the line is left out, with its blank line. (The same address with
    // its #compose is a same-page jump, so the page is reloaded.)
    await patchProject(p.id, { questionnaire_snapshot: JSON.stringify({ fullName: p.name }) });
    await page.reload();
    const back = await editor(page, "Email body");
    await expect.poll(() => richText(back)).toContain("It was so great talking today");
    expect(await richText(back)).not.toContain("one thing that helps me prepare");
    expect(await richText(back)).not.toMatch(/\n\n\n/);
    expect((await richLinks(back)).filter((l) => l.href.includes("/questionnaire/"))).toEqual([]);

    // A service with no questionnaire never asks.
    const pet = await newProject(adminRequest, `Pet ${Date.now()}`, { serviceType: "pet" });
    await page.goto(`/admin/projects/${pet.id}?compose=inquiry-reply#compose`);
    const petBody = await editor(page, "Email body");
    await expect.poll(() => richText(petBody)).toContain("The easiest next step is a quick 15-20 minute call");
    expect(await richText(petBody)).not.toContain("one thing that helps me prepare");
    expect((await richLinks(petBody)).map((l) => l.words)).not.toContain("the planning questionnaire");
  });

  test("a template with link tokens fills as link nodes with the map's words and the token's address, a link alone on its line starting with a capital", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await newProject(adminRequest, `Named ${Date.now()}`);
    const proposal = "https://links.example.com/named-proposal";
    await patchProject(p.id, {
      documents: [{ id: "pr", type: "proposal", label: "Proposal", url: proposal, uploadedBy: "julian" }],
    });
    const call = siteSettingsFallback.calls.discoveryCall.url;
    await page.goto(`/admin/projects/${p.id}?compose=discovery-recap#compose`);
    const body = await editor(page, "Email body");
    await expect.poll(() => richLinks(body)).toContainEqual({ words: "Your proposal", href: proposal });
    const links = await richLinks(body);
    // Alone on their lines, after a lead-in: a capital.
    expect(links).toContainEqual({ words: "A quick call", href: call });
    // After the line's own words: none.
    expect(links.filter((l) => l.href.includes("/questionnaire/"))).toEqual([
      { words: "the planning questionnaire", href: expect.stringMatching(keyedForm(p.id)) },
    ]);
    // The service's gallery of work, when it has one, reads the same way.
    for (const gallery of links.filter((l) => /gallery of my work/i.test(l.words))) {
      expect(gallery.words).toBe("A gallery of my work");
    }
    // The text the server stores: each link alone on its line as "words:
    // address", and never the address on its own.
    const text = await richText(body);
    expect(text).toContain(`\nHere's everything in full:\nYour proposal: ${proposal}\n`);
    expect(text).toContain(`I'm always happy to talk again too:\nA quick call: ${call}\n`);
    expect(text).not.toMatch(new RegExp(`(?:^|\\n)${esc(proposal)}`));
  });

  test("a link token with no value shows as [contractUrl] text, not a link, and the send is blocked", async ({
    adminRequest,
    adminPage: page,
    fakes,
  }) => {
    const p = await newProject(adminRequest, `No link ${Date.now()}`);
    await page.goto(`/admin/projects/${p.id}?compose=contract-deposit#compose`);
    const body = await editor(page, "Email body");
    await expect.poll(() => richText(body)).toContain("Sign here: [contractUrl]\n");
    expect((await richLinks(body)).map((l) => l.words)).not.toContain("the agreement");

    await page.getByRole("button", { name: "Send to client" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Fill these in first: " })).toContainText("[contractUrl]");
    // The route refuses the same in the HTML Compose posts.
    const res = await adminRequest.post("/api/admin/send-email", {
      data: { projectId: p.id, subject: "Your contract", bodyHtml: "<p>Sign here:<br>[contractUrl]</p>" },
    });
    expect(res.status()).toBe(422);
    expect((await res.json()).error).toBe("Fill these in first: [contractUrl].");
    expect(sentTo(await fakes.calls("resend"), p.email)).toEqual([]);
  });

  test("how to pay shows only while an invoice is open, and the planning call fits the service", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await newProject(adminRequest, `Pay ${Date.now()}`);
    await patchProject(p.id, { payment_method: "zelle", status: "booked" });
    const zelle = siteSettingsFallback.paymentInstructions.zelle;
    await page.goto(`/admin/projects/${p.id}?compose=contract-deposit#compose`);
    let body = await editor(page, "Email body");
    await expect.poll(() => richText(body)).toContain("Sign here: ");
    expect(await richText(body)).not.toContain(zelle);
    await patchProject(p.id, {
      documents: [{ id: "inv-1", type: "invoice", label: "Retainer", url: "https://pay.example.com/r", addedAt: new Date().toISOString() }],
    });
    await page.reload();
    body = await editor(page, "Email body");
    await expect.poll(() => richText(body)).toContain(zelle);
    // The invoice reads as its words, after the line's own.
    expect(await richLinks(body)).toContainEqual({ words: "your invoice", href: "https://pay.example.com/r" });

    // The timeline call for a wedding, the planning call for a newborn
    // session, each alone on its line.
    await page.goto(`/admin/projects/${p.id}?compose=planning-kickoff#compose`);
    body = await editor(page, "Email body");
    await expect
      .poll(() => richLinks(body))
      .toContainEqual({ words: "The timeline call", href: siteSettingsFallback.calls.weddingTimelineCall.url });
    const newborn = await newProject(adminRequest, `Newborn ${Date.now()}`, { serviceType: "newborn" });
    await page.goto(`/admin/projects/${newborn.id}?compose=planning-kickoff#compose`);
    body = await editor(page, "Email body");
    await expect
      .poll(() => richLinks(body))
      .toContainEqual({ words: "The planning call", href: siteSettingsFallback.calls.planningCall.url });
    expect(await richText(body)).toContain("could you fill out a form for me?");

    // A service with no questionnaire: the kickoff asks for none, and still
    // offers the call.
    const pet = await newProject(adminRequest, `Pet kickoff ${Date.now()}`, { serviceType: "pet" });
    await page.goto(`/admin/projects/${pet.id}?compose=planning-kickoff#compose`);
    body = await editor(page, "Email body");
    await expect.poll(() => richText(body)).toContain("You can grab a time to plan the day together here:\n");
    expect(await richText(body)).not.toMatch(/fill out a form|questionnaire|\n\n\n/i);
  });

  test("Compose and the send route refuse anything left in brackets, written as text or as HTML", async ({
    adminRequest,
    adminPage: page,
    fakes,
  }) => {
    const p = await newProject(adminRequest, `Brackets ${Date.now()}`);
    const res = await adminRequest.post("/api/admin/send-email", {
      data: { projectId: p.id, subject: "Hello", body: "Hi [firstName], see [the gallery](https://x.example.com)." },
    });
    expect(res.status()).toBe(422);
    expect((await res.json()).error).toBe("Fill these in first: [firstName], [the gallery].");
    // The same as HTML, as Compose posts it: the link written out as text,
    // and a link whose words are in brackets.
    for (const bodyHtml of [
      "<p>Hi [firstName], see [the gallery](https://x.example.com).</p>",
      '<p>Hi [firstName], see <a href="https://x.example.com">[the gallery]</a>.</p>',
    ]) {
      const html = await adminRequest.post("/api/admin/send-email", { data: { projectId: p.id, subject: "Hello", bodyHtml } });
      expect(html.status(), bodyHtml).toBe(422);
      expect((await html.json()).error, bodyHtml).toBe("Fill these in first: [firstName], [the gallery].");
    }
    expect((await fakes.calls("resend")).filter((c) => c.path === "/emails" && [c.body?.to].flat().includes(p.email))).toEqual([]);

    await page.goto(`/admin/projects/${p.id}?compose=inquiry-reply#compose`);
    await editor(page, "Email body");
    await page.getByRole("button", { name: "Send to client" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Fill these in first: [A line or two answering something specific they shared.], [Whether the date is free, and a package that would suit them.]." })).toBeVisible();
  });
});
