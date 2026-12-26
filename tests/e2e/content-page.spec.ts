import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { test, expect } from "./support/fixtures";
import { editor, noRichBox, readClipboard, richText, writeRich } from "./support/rich-text";
import { discoveryGuide } from "../../src/lib/discovery-guides";
import { EMAIL_TEMPLATES, GROUPED_TEMPLATES, OPTIONAL_TOKENS } from "../../src/lib/email/email-pipeline";
import { templateEffectsLine } from "../../src/lib/email/send-effects";
import { statusTitle } from "../../src/lib/labels";
import { bundleCatalog, bundleHasService, bundleHubLine } from "../../src/lib/bundles";
import { bookingTerms, services } from "../../src/lib/services-data";

// The admin Content page: what Julian says to clients. The call guide for each
// kind of shoot, every email template by stage with what sending it does, each
// service's collections, then the website copy drafter and the alt-text tool.
// A journal post's body is drafted into the rich-text field, edited there and
// copied as HTML and text. Content comes from the built-in catalog here
// (Sanity is off in the suite), and the AI replies from the fake provider.

const scan = async (page: Page) => {
  // Folded content counts too.
  await page.evaluate(() => document.querySelectorAll("details").forEach((d) => (d.open = true)));
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).disableRules(["color-contrast"]).analyze();
  expect(result.violations).toEqual([]);
};
const sectionTitles = (page: Page) => page.locator("details > summary > span.font-serif").allTextContents();
// The journal draft's Body, by its name, and its Copy.
const bodyBox = (page: Page) => page.getByRole("textbox", { name: "Body", exact: true });
const copyBody = (page: Page) => page.getByRole("button", { name: "Copy Body", exact: true });

// Drafts a journal post from a topic, with the fake AI's reply as given, and
// returns the Body editor once it has mounted.
async function draftPost(page: Page, fakes: { script: (s: { replies: string[] }) => Promise<void> }, body: string) {
  await fakes.script({
    replies: [JSON.stringify({ title: "Documentary weddings", excerpt: "A teaser.", body, tags: ["weddings"] })],
  });
  await page.getByRole("button", { name: "Draft post" }).click();
  return editor(page, "Body");
}

test("booking terms read as Studio sets them, with 0 days as none set", () => {
  const unset = "Not set in Studio";
  expect(bookingTerms({})).toEqual([
    { label: "Retainer", value: unset },
    { label: "Date hold", value: unset },
    { label: "Gallery turnaround", value: unset },
  ]);
  expect(bookingTerms({ retainerPercent: 30, holdDays: 7, turnaroundDays: 28 }).map((t) => t.value)).toEqual([
    "30%",
    "7 days",
    "28 days",
  ]);
  expect(bookingTerms({ retainerPercent: 0, holdDays: 0, turnaroundDays: 0 }).map((t) => t.value)).toEqual([
    "0%",
    unset,
    unset,
  ]);
  expect(bookingTerms({ holdDays: 1 })[1].value).toBe("1 day");
  // Wedding Films hands over a film; every other service a gallery.
  for (const { slug } of services) {
    expect(bookingTerms({ slug }).at(-1)?.label, slug).toBe(
      slug === "wedding-films" ? "Film turnaround" : "Gallery turnaround",
    );
  }
  // Studio can hand back nulls for fields never filled in.
  const nulls = { retainerPercent: null, holdDays: null, turnaroundDays: null } as unknown as Parameters<
    typeof bookingTerms
  >[0];
  expect(bookingTerms(nulls).map((t) => t.value)).toEqual([unset, unset, unset]);
});

test("the Content page is the owner's alone", async ({ page }) => {
  for (const path of ["/admin/content", "/admin/content?tab=emails", "/admin/content?tab=copy"]) {
    await page.goto(path);
    expect(new URL(page.url()).pathname, path).toBe("/admin");
    await expect(page.getByRole("heading", { name: "Owner sign-in" })).toBeVisible();
  }
});

test("call guides: one per kind of shoot, read as the Call tab draws them", async ({ adminPage: page, fakes }) => {
  await page.goto("/admin/content");
  await expect(page.getByRole("heading", { name: "Content", level: 1 })).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Content" }).getByRole("link", { name: "Call guides" }),
  ).toHaveAttribute("aria-current", "page");

  // No service yet: the general guide.
  const general = discoveryGuide(undefined);
  await expect(page.getByText("Projects with no service yet use the general guide.")).toBeVisible();
  expect(await sectionTitles(page)).toEqual(general.sections.map((s) => s.title));
  const people = general.sections.find((s) => s.id === "people")!;
  await expect(page.getByText(people.questions![0].ask, { exact: true })).toBeVisible();

  // Picking a service opens its guide.
  await page.getByLabel("Guide for").selectOption("weddings");
  await page.waitForURL(/service=weddings/);
  await expect(page.getByText("Weddings projects use the couples guide.")).toBeVisible();
  expect(await sectionTitles(page)).toEqual(discoveryGuide("weddings").sections.map((s) => s.title));

  // A service's own sections: the film adds one and drops the question it covers.
  await page.goto("/admin/content?service=wedding-films");
  expect(await sectionTitles(page)).toEqual(discoveryGuide("wedding-films").sections.map((s) => s.title));
  const filmAsk = discoveryGuide("weddings")
    .sections.find((s) => s.id === "priorities")!
    .questions!.find((q) => q.id === "film")!.ask;
  await expect(page.getByText(filmAsk, { exact: true })).toHaveCount(0);
  await page.goto("/admin/content?service=engagements-couples");
  const engagements = discoveryGuide("engagements-couples");
  expect(await sectionTitles(page)).toEqual(engagements.sections.map((s) => s.title));
  // Its own opener, drawn among the section's talking points (folded text
  // counts).
  const open = engagements.sections.find((s) => s.id === "open")!;
  const openFold = page.locator("details").filter({ has: page.getByText(open.title, { exact: true }) });
  await expect(openFold).toContainText(open.say!.at(-1)!);
  await expect(openFold).not.toContainText("ongratulations");

  // A hidden service still has its guide, marked as hidden on the site.
  await page.goto("/admin/content?service=modeling");
  await expect(page.getByText("Modeling projects use the individual guide.")).toBeVisible();
  await expect(page.getByLabel("Guide for").locator("option", { hasText: "Modeling (hidden on the site)" })).toHaveCount(1);

  // Anything else reads as no service.
  for (const q of ["service=nope", "service=constructor", "service=__proto__", "service=weddings&service=newborn"]) {
    await page.goto(`/admin/content?${q}`);
    await expect(page.getByText("Projects with no service yet use the general guide."), q).toBeVisible();
  }
  // The guides are read from code: no AI.
  expect((await fakes.calls("ai")).filter((c) => c.path === "/chat/completions")).toEqual([]);
  await scan(page);
});

test("emails: every template by stage, with what sending it does and its words as Compose starts them", async ({
  adminPage: page,
}) => {
  await page.goto("/admin/content?tab=emails");
  // What drafts learn from comes first (voice-learning.spec.ts), then the
  // templates.
  await expect(page.getByRole("heading", { level: 2 })).toHaveText([
    "What drafts learn from",
    ...GROUPED_TEMPLATES.map((g) => statusTitle(g.stage)),
  ]);
  await expect(page.locator('details:not(section[aria-labelledby="voice-heading"] *)')).toHaveCount(EMAIL_TEMPLATES.length);
  const lines = new Map<string, number>();
  for (const t of EMAIL_TEMPLATES) {
    await expect(page.getByText(t.name, { exact: true }), t.id).toBeVisible();
    lines.set(templateEffectsLine(t), (lines.get(templateEffectsLine(t)) ?? 0) + 1);
  }
  for (const [line, count] of lines) await expect(page.getByText(line, { exact: true }), line).toHaveCount(count);

  // A delivery's email moves the project to Delivered by what it owes.
  expect(lines.get("Sending this moves the project forward to Delivered, once everything it owes is out.")).toBe(2);
  // The intro names what's left out when there's nothing for it, the films'
  // line and review ask among them, and the line that says a date is open.
  const intro = page.getByText(/^Every email template, grouped by stage/);
  for (const token of [...OPTIONAL_TOKENS, "proposalUrl", "galleryReviewUrl", "filmReviewUrl", "questionnaireAsk", "dateLine"]) {
    await expect(intro, token).toContainText(`{{${token}}}`);
  }

  // Opened, a template shows its subject and body with the tokens unfilled.
  const reply = EMAIL_TEMPLATES.find((t) => t.id === "inquiry-reply")!;
  await page.getByText(reply.name, { exact: true }).click();
  const opened = page.locator("details[open]");
  await expect(opened.getByText(reply.subject, { exact: true })).toBeVisible();
  await expect(opened).toContainText("{{");
  // A film's email shows its film's token and the blanks for the WeTransfer
  // link.
  await page.getByText("Full film", { exact: true }).click();
  const fullFilm = opened.filter({ hasText: "Your full film is ready" });
  for (const part of ["{{filmUrl}}", "{{filmReviewUrl}}", "[last day of the WeTransfer link]", "[WeTransfer link]"]) {
    await expect(fullFilm, part).toContainText(part);
  }
  // Reading only: nothing here sends or copies.
  await expect(page.getByRole("button", { name: /^(send|copy)\b/i })).toHaveCount(0);
  await scan(page);
});

test("collections: each service's packages and booking terms, hidden services last", async ({ adminPage: page }) => {
  await page.goto("/admin/content?tab=collections");
  const ordered = [...services.filter((s) => !s.hidden), ...services.filter((s) => s.hidden)];
  // Each summary starts with the service's title (a badge may follow it).
  await expect(page.locator("details > summary > span:first-child")).toHaveText(ordered.map((s) => s.title));
  const card = (title: string) => page.locator("details").filter({ has: page.getByText(title, { exact: true }) });
  await expect(card("Modeling")).toContainText("Hidden on the site");

  const weddings = services.find((s) => s.slug === "weddings")!;
  const panel = card("Weddings");
  await panel.locator("summary").click();
  await expect(panel).toContainText(weddings.packages[0].name);
  await expect(panel).toContainText(weddings.packages[0].price);
  await expect(panel).toContainText(weddings.packages[0].inclusions[0]);
  await expect(panel).toContainText(weddings.addOns![0].name);
  // The built-in catalog carries no booking terms or sample gallery.
  await expect(panel.getByText("Not set in Studio", { exact: true })).toHaveCount(3);
  await expect(panel.getByText("No sample gallery in Studio yet.")).toBeVisible();

  // The bundles a service is part of, each on a line with its item's name in
  // Square, and none on a service with none.
  const { offered } = bundleCatalog(services);
  for (const { slug, title } of ordered) {
    const lines = offered.filter((b) => bundleHasService(b, slug)).map(bundleHubLine);
    await expect(card(title).getByText("Bundles", { exact: true }), slug).toHaveCount(lines.length ? 1 : 0);
    for (const line of lines) await expect(card(title).getByText(line, { exact: true }), slug).toHaveCount(1);
  }
  await card("Maternity").locator("summary").click();
  await expect(
    card("Maternity").getByText(
      "Maternity + Newborn: $1,200, in 2 payments of $600. Separately $1,300. In Square: Bundle: Maternity + Newborn.",
      { exact: true },
    ),
  ).toBeVisible();
  // Every bundle can be described, and every text has its right prices.
  await expect(page.getByRole("heading", { name: "Bundles to check" })).toHaveCount(0);
  await scan(page);
});

test("website copy: one drafter for journal posts and page copy, beside the alt-text tool", async ({
  adminPage: page,
  fakes,
}) => {
  await page.goto("/admin/content?tab=copy");
  await expect(page.getByRole("heading", { name: "Journal posts and page copy" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Portfolio image alt text" })).toBeVisible();
  // The code's own galleries stand in for Studio's here, and have no photos,
  // which isn't his to put right.
  await expect(page.getByText(/no photos yet/)).toHaveCount(0);
  // The meta-description drafter is gone.
  await expect(page.getByText(/meta description/i)).toHaveCount(0);

  // Pages the site doesn't show aren't offered.
  await expect(page.getByLabel("What to draft").locator("option", { hasText: "Modeling" })).toHaveCount(0);

  // A journal post from a topic.
  await page.getByLabel("What to draft").selectOption("journal");
  await expect(page.getByLabel("What to do")).toHaveCount(0);
  await page.getByLabel("Topic or brief").fill("Why I shoot weddings documentary-style");
  await fakes.script({
    replies: [JSON.stringify({ title: "Documentary weddings", excerpt: "A teaser.", body: "One.\n\nTwo.", tags: ["weddings"] })],
  });
  await page.getByRole("button", { name: "Draft post" }).click();
  await expect(page.getByText("Documentary weddings", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy Title" })).toBeVisible();
  // The body in an editor of its own, as its paragraphs, and the page clean
  // with the editor mounted.
  const body = await editor(page, "Body");
  await expect.poll(() => richText(body)).toBe("One.\n\nTwo.");
  await expect(copyBody(page)).toBeVisible();
  await scan(page);

  // Switching to a page clears the post, then drafts that page's copy.
  await page.getByLabel("What to draft").selectOption("service:weddings");
  await expect(page.getByRole("button", { name: "Copy Title" })).toHaveCount(0);
  await expect(bodyBox(page)).toHaveCount(0);
  await noRichBox(page);
  await expect(page.getByLabel("What to do")).toBeVisible();
  await fakes.script({
    replies: [JSON.stringify({ tagline: "Your day, as it was", description: "Told as it happened.", intro: [] })],
  });
  await page.getByRole("button", { name: "Polish copy" }).click();
  await expect(page.getByText("Your day, as it was", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy Tagline" })).toBeVisible();
  await scan(page);
});

test("website copy: a draft or an error never stays on screen under a new choice", async ({
  adminPage: page,
  fakes,
}) => {
  await page.goto("/admin/content?tab=copy");
  // An error clears when the choice changes. Unscripted, the fake provider's
  // plain reply isn't a draft.
  await page.getByLabel("What to draft").selectOption("journal");
  await page.getByLabel("Topic or brief").fill("A topic");
  await page.getByRole("button", { name: "Draft post" }).click();
  await expect(page.getByText("Couldn't read the draft. Try again.")).toBeVisible();
  await page.getByLabel("What to draft").selectOption("service:weddings");
  await expect(page.getByText("Couldn't read the draft. Try again.")).toHaveCount(0);

  // A reply to a request made before the change is dropped.
  await page.getByLabel("What to draft").selectOption("journal");
  await fakes.script({
    replies: [JSON.stringify({ title: "A late post", excerpt: "", body: "One.", tags: [] })],
  });
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/admin/draft-copy", async (route) => {
    await held;
    await route.continue();
  });
  await page.getByRole("button", { name: "Draft post" }).click();
  await expect(page.getByRole("button", { name: "Drafting…" })).toBeVisible();
  await page.getByLabel("What to draft").selectOption("service:weddings");
  const answered = page.waitForResponse("**/api/admin/draft-copy");
  release();
  // Let the late reply be read and any render it causes land before checking.
  await (await answered).finished();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.waitForTimeout(300);
  await expect(page.getByText("A late post", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy Title" })).toHaveCount(0);
  await expect(bodyBox(page)).toHaveCount(0);
  await noRichBox(page);
  await expect(page.getByRole("button", { name: "Polish copy" })).toBeEnabled();
});

test("journal draft: a new draft starts the Body editor afresh, and a new choice clears it", async ({
  adminPage: page,
  fakes,
}) => {
  await page.goto("/admin/content?tab=copy");
  await page.getByLabel("What to draft").selectOption("journal");
  await page.getByLabel("Topic or brief").fill("Why I shoot weddings documentary-style");
  let body = await draftPost(page, fakes, "One.\n\nTwo.");
  await expect.poll(() => richText(body)).toBe("One.\n\nTwo.");
  await writeRich(body, "Changed by hand.");
  await expect.poll(() => richText(body)).toBe("Changed by hand.");

  // Drafted again: the editor starts from the new draft, not the edit.
  body = await draftPost(page, fakes, "Three.\n\nFour.");
  await expect.poll(() => richText(body)).toBe("Three.\n\nFour.");

  // A new choice clears the draft and its editor, and back on a journal
  // post there is none until one is drafted.
  await page.getByLabel("What to draft").selectOption("service:weddings");
  await expect(bodyBox(page)).toHaveCount(0);
  await noRichBox(page);
  await page.getByLabel("What to draft").selectOption("journal");
  await expect(page.getByRole("button", { name: "Draft post" })).toBeVisible();
  await expect(bodyBox(page)).toHaveCount(0);
  await noRichBox(page);
});

test("journal draft: Copy after editing puts the edited body on the clipboard as HTML and as text", async ({
  adminPage: page,
  fakes,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/admin/content?tab=copy");
  await page.getByLabel("What to draft").selectOption("journal");
  await page.getByLabel("Topic or brief").fill("Why I shoot weddings documentary-style");
  const body = await draftPost(page, fakes, "One.\n\nTwo.");
  await expect.poll(() => richText(body)).toBe("One.\n\nTwo.");
  await writeRich(body, "Edited one.\n\nEdited two, with a list:\n- Getting ready\n- Portraits");
  const edited = "Edited one.\n\nEdited two, with a list:\n- Getting ready\n- Portraits";
  await expect.poll(() => richText(body)).toBe(edited);

  await copyBody(page).click();
  await expect(page.getByRole("button", { name: "Copied Body", exact: true })).toBeVisible();
  const copied = await readClipboard(page);
  expect(copied.text).toBe(edited);
  // Chromium cleans copied HTML (and may put a <meta charset> first), so
  // its parts are matched, not the whole.
  const html = copied.html ?? "";
  expect(html).toMatch(/<p[^>]*>Edited one\.<\/p>/);
  expect(html).toMatch(/<p[^>]*>Edited two, with a list:<\/p>/);
  expect(html).toMatch(/<ul[^>]*>\s*<li[^>]*>Getting ready<\/li>\s*<li[^>]*>Portraits<\/li>\s*<\/ul>/);
  expect(html).not.toContain("One.");
});

test("an unknown tab opens the call guides", async ({ adminPage: page }) => {
  for (const q of ["tab=meta", "tab=", "tab=emails&tab=copy"]) {
    await page.goto(`/admin/content?${q}`);
    await expect(
      page.getByRole("navigation", { name: "Content" }).getByRole("link", { name: "Call guides" }),
      q,
    ).toHaveAttribute("aria-current", "page");
  }
});
