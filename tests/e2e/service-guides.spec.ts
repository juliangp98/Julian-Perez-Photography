import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import { guideRows, guidesToCheck, olderNote, packageId } from "../../src/lib/service-guides";
import { services } from "../../src/lib/services-data";
import type { Guide, ServiceCategory } from "../../src/lib/types";

// "Planning something more?" over a service's packages (src/lib/service-guides.ts):
// where each question leads, which are left out, and what the hub says of those,
// with the block drawn in a process of its own. A page around it is in
// public/services.spec.ts. Run without a browser or server.

const service = (slug: string) => services.find((s) => s.slug === slug)!;
const rowsOf = (s: ServiceCategory) => guideRows(s, services);

// Every link the older notes held, page by page, written out by hand: read back
// from the questions themselves, a lost one would never be missed.
const LINKS: Record<string, string[]> = {
  weddings: ["/services/engagements-couples", "#package-vow-renewal-anniversary"],
  "engagements-couples": ["/services/weddings"],
  maternity: ["/services/newborn", "/services/family-celebrations"],
  newborn: ["/services/maternity", "/services/family-celebrations"],
  "family-portraits": ["/services/family-celebrations"],
  "family-celebrations": ["/services/family-portraits"],
  "corporate-community-events": ["/services/concerts-performances"],
  "concerts-performances": ["/services/brand-commercial", "/services/corporate-community-events"],
  "brand-commercial": ["/services/corporate-community-events"],
  "wedding-films": ["/services/weddings"],
};

// The notes themselves, as they stand in Studio until the questions do.
const OLD_NOTES: Record<string, string> = {
  weddings:
    "Packages are below, and I can also put together a custom one. For wedding packages that include an engagement session, see the [Engagements & Couples page](/services/engagements-couples) for session details. Celebrating an anniversary or planning a vow renewal? See the dedicated package below. It's the same documentary approach, scaled to the day you're planning.",
  "engagements-couples":
    "Booking a wedding? Engagement sessions are included with the Silver, Premium, and Platinum [wedding packages](/services/weddings). If I photographed your proposal, you get $100 off a wedding package of Essentials or higher booked within 12 months, or $350 off if you had the Proposal + Engagement bundle and your wedding package already includes an engagement session.",
  maternity:
    "Planning ahead? The [Newborn & First Year page](/services/newborn) says what the baby's sessions include. Throwing a baby shower or gender reveal too? Those live on the [Family Celebrations](/services/family-celebrations) page.",
  newborn:
    "Expecting? [Maternity photos](/services/maternity) have their own page. If you'd rather mark the 1st birthday with a full party instead of a cake smash, [Family Celebrations](/services/family-celebrations) has documentary event coverage built for it.",
  "family-portraits":
    "Throwing a birthday, reunion, or milestone party instead? Check out [Family Celebrations](/services/family-celebrations) for documentary-style event coverage.",
  "family-celebrations":
    "Just want a posed family session instead of full event coverage? Head over to [Family Portraits](/services/family-portraits).",
  "corporate-community-events":
    "Booking a live music show, a band's set, or a stage performance instead? That coverage lives on the [Concerts & Performances page](/services/concerts-performances).",
  "concerts-performances":
    "Coverage for the brand or venue side of the night (sponsor activations, lobby photo wall, VIP meet-and-greet posed shots) lives on the [Brand & Commercial Content](/services/brand-commercial) page. If your event is more reception or gala than concert, [Corporate & Community Events](/services/corporate-community-events) is the right fit.",
  "brand-commercial":
    "Hosting a live event for the brand (class showcase, launch party, resident happy hour)? Those live on the [Corporate & Community Events page](/services/corporate-community-events).",
  "wedding-films":
    "Already have a photo package booked? Reach out and we'll talk through which video tier fits. See the [Weddings](/services/weddings) page for photo tier inclusions. Hybrid bookings get a single contract and a single point of contact.",
};

type Drawn = { rows: ReturnType<typeof rowsOf>; note?: string; services: { slug: string }[] };
const drawnOf = (s: ServiceCategory, on = services): Drawn => ({ rows: rowsOf(s), note: olderNote(s), services: on });
async function drawn(each: Drawn[]): Promise<string[]> {
  const drawing = promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "tests/e2e/support/render-planning-more.tsx"],
    { timeout: 30_000 },
  );
  // Each has every service with it, which is more than Linux takes as one argument.
  drawing.child.stdin?.end(JSON.stringify(each));
  const { stdout } = await drawing;
  return JSON.parse(stdout) as string[];
}
const words = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

test("no link the older notes held is lost from the block, with the questions in it and with only the notes", async () => {
  const slugs = Object.keys(LINKS);
  expect(Object.keys(OLD_NOTES)).toEqual(slugs);
  const withQuestions = await drawn(slugs.map((slug) => drawnOf(service(slug))));
  const withNotes = await drawn(slugs.map((slug) => drawnOf({ ...service(slug), guides: [], comboNote: OLD_NOTES[slug] })));
  slugs.forEach((slug, i) => {
    for (const link of LINKS[slug]) expect(withQuestions[i], slug).toContain(`href="${link}"`);
    // The note only pointed at the package in words.
    for (const link of LINKS[slug].filter((to) => to.startsWith("/"))) expect(withNotes[i], slug).toContain(`href="${link}"`);
  });

  // Nor what they said besides.
  const said = (htmls: string[], slug: string) => words(htmls[slugs.indexOf(slug)]);
  for (const htmls of [withQuestions, withNotes]) {
    expect(said(htmls, "engagements-couples")).toContain("$100 off a wedding package of Essentials or higher booked within 12 months");
    expect(said(htmls, "engagements-couples")).toContain("$350 off if you had the Proposal + Engagement bundle");
    expect(said(htmls, "weddings")).toMatch(/vow renewal/i);
  }
  expect(said(withQuestions, "wedding-films")).toContain("one contract and one point of contact");
  expect(said(withNotes, "wedding-films")).toContain("a single contract and a single point of contact");
  expect(service("weddings").packagesNote).toContain("I can also put together a custom one.");
  // New with the questions, from Weddings to the films.
  expect(withQuestions[slugs.indexOf("weddings")]).toContain('href="/services/wedding-films"');
});

test("a link typed into a service's own text is plain words while the service it leads to isn't on the site", async () => {
  const newborn = { ...service("newborn"), guides: [], comboNote: OLD_NOTES.newborn };
  const without = services.filter(({ slug }) => slug !== "family-celebrations");
  const [all, hidden] = await drawn([drawnOf(newborn), drawnOf(newborn, without)]);
  expect(all).toContain('href="/services/family-celebrations"');
  expect(hidden).not.toContain("family-celebrations");
  expect(hidden).toContain('href="/services/maternity"');
  // Not a word of it goes.
  expect(words(hidden).replace(/ /g, "")).toBe(words(all).replace(/ /g, ""));
  expect(hidden).toContain("a cake smash, Family Celebrations has documentary event coverage");
});

test("every answer is drawn under its question", async () => {
  const asked = services.filter((s) => s.guides?.length);
  const htmls = await drawn(asked.map((s) => drawnOf(s)));
  asked.forEach((s, i) => {
    for (const { question, line } of s.guides!) expect(words(htmls[i]), s.slug).toContain(`${question} ${line}`);
  });
});

test("a link's words are the page's or the package's own name, and no question of the code's is left out", () => {
  for (const s of services) {
    const rows = rowsOf(s);
    expect(rows, s.slug).toHaveLength(s.guides?.length ?? 0);
    for (const { href, label, here } of rows) {
      const names = here ? s.packages.map((p) => p.name) : [service(href.replace("/services/", "")).title];
      expect(names, `${s.slug}: ${href}`).toContain(label);
    }
    // The code keeps no second copy of the words.
    expect(s.comboNote, s.slug).toBeUndefined();
    // No two packages of a page share a place on it.
    expect(new Set(s.packages.map((p) => packageId(p.name))).size, s.slug).toBe(s.packages.length);
  }
  expect(guidesToCheck(services)).toEqual([]);
});

const asks = (over: Partial<Guide>): Guide => ({ question: "Anything else?", line: "There is.", ...over });
const page = (guides: ServiceCategory["guides"], comboNote?: string): ServiceCategory => ({ ...service("weddings"), guides, comboNote });

test("a question that leads nowhere is left off, with a line in the hub that says why", () => {
  const others = services.map((s) => (s.slug === "pet" ? { ...s, hidden: true } : s));
  const lost: [Guide, string][] = [
    [asks({ service: "pet" }), "it leads to Pet Photography, which isn't on the site"],
    // Studio's answer for a service that's been deleted.
    [asks({ service: "" }), "it leads to a service, which isn't on the site"],
    [asks({ package: "Vow Renewal" }), "no package there is called Vow Renewal"],
    [asks({ service: null, package: null }), "it leads nowhere yet"],
    [asks({ package: "  " }), "it leads nowhere yet"],
  ];
  const kept = asks({ question: "Renewing?", package: " vow renewal & anniversary " });
  const s = page([...lost.map(([guide]) => guide), kept]);
  expect(guideRows(s, others)).toEqual([
    { question: "Renewing?", line: "There is.", label: "Vow Renewal & Anniversary", href: "#package-vow-renewal-anniversary", here: true },
  ]);
  const catalog = others.map((other) => (other.slug === "weddings" ? s : other));
  expect(guidesToCheck(catalog)).toEqual(lost.map(([, why]) => `On the Weddings page, “Anything else?” is left off: ${why}.`));
  // A hidden page has nobody to leave it out for.
  expect(guidesToCheck(catalog.map((other) => ({ ...other, hidden: true })))).toEqual([]);
});

test("the older note shows only while there are no questions, even ones that lead nowhere", () => {
  expect(olderNote(page(undefined, "Old words"))).toBe("Old words");
  expect(olderNote(page(null, "Old words"))).toBe("Old words");
  expect(olderNote(page([], "Old words"))).toBe("Old words");
  expect(olderNote(page([asks({ service: "no-such-service" })], "Old words"))).toBeUndefined();
  expect(olderNote(page(undefined))).toBeUndefined();
  expect(olderNote(page([], ""))).toBeUndefined();
});
