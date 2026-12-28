import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import { ANSWER_MAX } from "../../src/lib/answer-limit";
import { MADE_UP } from "./support/made-up-plans";
import type { DrawnPlan, Placed } from "./support/render-plan";

// What the two planning PDFs share (src/lib/pdf/parts.tsx): the cover, how a
// couple is named, how a time reads, a section and its lines, a tick box, the
// foot of a page, and what runs on to another page. Each plan is drawn as a
// PDF in a process of its own, without a browser or server, and read from its
// pages as they were laid out. That one is made, emailed and downloaded is in
// plan-pdf.spec.ts.

type Plan = "weddings" | "wedding-films";
type Answers = Record<string, string | string[]>;

async function drawAll(plan: Plan, answers: Answers[]): Promise<DrawnPlan[]> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "tests/e2e/support/render-plan.tsx", plan, JSON.stringify(answers)],
    { timeout: 100_000, maxBuffer: 64 * 1024 * 1024 },
  );
  const plans = JSON.parse(stdout.trim().split("\n").at(-1)!) as DrawnPlan[];
  // The fonts are in the file, so it's never a bare page.
  for (const { size } of plans) expect(size).toBeGreaterThan(5000);
  return plans;
}
const drawn = async (plan: Plan, answers: Answers) => (await drawAll(plan, [answers]))[0].pages;

// The line after a label, or undefined when the label isn't on the page.
const after = (page: string[], label: string) => (page.includes(label) ? page[page.indexOf(label) + 1] : undefined);

const COUPLE = { fullName: "Ada Vale", partnerFullName: "Ben Pike" };

test("both plans name the couple by the names that are filled in, with no stray &", async () => {
  for (const [answers, names] of [
    [COUPLE, "Ada Vale & Ben Pike"],
    [{ ...COUPLE, partnerFullName: "" }, "Ada Vale"],
    [{ partnerFullName: "Ben Pike" }, "Ben Pike"],
  ] as const) {
    const [dayCover, dayPage] = await drawn("weddings", answers);
    expect(dayCover).toEqual(["Julian Perez Photography", "Wedding Day Plan", names]);
    expect(after(dayPage, "Names")).toBe(names);
    const [filmsCover, filmsPage] = await drawn("wedding-films", answers);
    expect(filmsCover.slice(0, 3)).toEqual(["Julian Perez Photography", "Wedding Films Plan", names]);
    expect(after(filmsPage, "Couple")).toBe(names);
  }
});

test("a time reads on the clock in both plans, and words that aren't a time stay as written", async () => {
  const day = await drawn("weddings", {
    ...COUPLE,
    ceremonyStartTime: "16:30",
    cocktailHourTime: "around five",
    receptionStartTime: "6pm",
    sunsetTime: "",
    sendoffTime: "00:15",
  });
  const timeline = day.find((page) => page[0] === "Timeline")!;
  // An unanswered time is left out.
  expect(timeline).toEqual([
    "Timeline",
    ...["Event", "Time"],
    ...["Ceremony", "4:30 PM"],
    ...["Cocktail hour", "around five"],
    ...["Reception", "6pm"],
    ...["Sendoff", "12:15 AM"],
    ...["Timeline", "Page 3 of 7"],
  ]);
  const [, films] = await drawn("wedding-films", { ...COUPLE, gettingReadyTime: "11:05", ceremonyStartTime: "4pm" });
  expect(after(films, "Getting ready start")).toBe("11:05 AM");
  expect(after(films, "Ceremony start")).toBe("4pm");
  expect(films).not.toContain("Reception end");
  for (const text of [...day, films].flat()) expect(text).not.toMatch(/NaN|undefined/);
});

test("both covers say what the plan is, then the couple, the date and the place", async () => {
  const [[day], [films]] = await Promise.all([drawn("weddings", MADE_UP.weddings), drawn("wedding-films", MADE_UP["wedding-films"])]);
  expect(day).toEqual(["Julian Perez Photography", "Wedding Day Plan", "Avery Lane & Jordan Reed", "June 12, 2027", "The Mill House"]);
  expect(films.slice(0, 6)).toEqual([
    "Julian Perez Photography",
    "Wedding Films Plan",
    "Avery Lane & Jordan Reed",
    "Wedding date: June 12, 2027",
    "Venue: The Mill House",
    "Coverage: Cinematic",
  ]);
});

test("a plan without a time has no timeline page, and the foot of every page says its part and its number", async () => {
  const bare = await drawn("weddings", COUPLE);
  expect(bare.map((page) => page[0])).not.toContain("Timeline");
  const day = await drawn("weddings", MADE_UP.weddings);
  const parts = [
    "Couple & Style",
    "Timeline",
    "Venues & Logistics",
    "Details & Getting Ready",
    "Ceremony & Reception",
    "Family Portraits",
    "Vendors & Coordination",
    "Notes",
  ];
  expect(day.slice(1).map((page) => page.slice(-2))).toEqual(parts.map((part, i) => [part, `Page ${i + 2} of 9`]));
  // The films plan runs on under one name, each page with its own number.
  const films = await drawn("wedding-films", MADE_UP["wedding-films"]);
  expect(films.slice(1).map((page) => page.slice(-2))).toEqual([2, 3, 4].map((n) => ["Wedding Films", `Page ${n} of 4`]));
  // The cover has no foot.
  for (const [cover] of [day, films]) expect(cover.join(" ")).not.toMatch(/Page \d/);
});

test("the plans keep to print sizes", async () => {
  for (const plan of ["weddings", "wedding-films"] as const) {
    const [{ placed }] = await drawAll(plan, [MADE_UP[plan]]);
    const sizes = new Set(placed.slice(1).flat().map(({ size }) => size));
    // A title, what's read, a label and the foot.
    expect([...sizes].sort((a, b) => b - a), plan).toEqual([18, 11, 10, 9]);
  }
});

test("a section nobody answered leaves no title behind", async () => {
  const films = (await drawn("wedding-films", { ...COUPLE, package: "Cinematic", musicLove: "A cello" })).flat();
  expect(films).toContain("Music and tone");
  for (const title of ["Ceremony", "Drone footage", "Reception structure", "Pre-wedding interview prep", "Vendor coordination"]) {
    expect(films).not.toContain(title);
  }
  expect((await drawn("weddings", COUPLE)).flat()).not.toContain("Photography Style");
});

// ── What runs on to another page ──

// Where a page's words end: its height less the margin at its foot.
const FOOT = 744;
const isFoot = (t: Placed) => t.size === 9;

// What's wrong with how a plan's pages break: words past the foot, a page with
// nothing on it, or a title or a label with nothing under or beside it.
function badBreaks({ placed }: DrawnPlan): string[] {
  return placed.slice(1).flatMap((page, i) => {
    const words = page.filter((t) => !isFoot(t));
    const on = `page ${i + 2}`;
    const read = words.filter((t) => t.size === 11);
    const names = (t: Placed) =>
      read.some((r) => (r.left > t.left && Math.abs(r.top - t.top) < 3) || (r.top > t.top && r.top - t.bottom < (t.size === 18 ? 60 : 20)));
    return [
      ...(words.length ? [] : [`${on} is empty`]),
      ...words.filter((t) => t.bottom > FOOT + 1).map((t) => `${on}: "${t.text.slice(0, 40)}" goes past the foot`),
      // The timeline's two column names stand over its rows.
      ...words.filter((t) => t.size !== 11 && !["Event", "Time"].includes(t.text) && !names(t)).map((t) => `${on}: "${t.text}" stands alone`),
    ];
  });
}

const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

test("wherever a page ends, no title or label is left alone at its foot", async () => {
  test.slow();
  // An answer a line longer each time moves everything after it down a line.
  const lines = (n: number) => upTo(n).map((i) => `Line ${i}`).join("\n");
  const moved: [Plan, string][] = [
    ["wedding-films", "culturalElements"],
    ["wedding-films", "speakers"],
    ["weddings", "stylePreferenceOther"],
    ["weddings", "timelineNotes"],
    ["weddings", "mustTakePhotos"],
    ["weddings", "familyPortraitNotes"],
  ];
  for (const [plan, answer] of moved) {
    const plans = await drawAll(plan, upTo(45).map((n) => ({ ...MADE_UP[plan], [answer]: lines(n) })));
    plans.forEach((p, i) => {
      expect(badBreaks(p), `${answer}, ${i + 1} lines`).toEqual([]);
      expect(p.pages.flat().join(" "), answer).toContain(`Line ${i + 1}`);
    });
  }
});

test("forty family groupings run on to another page, none of them split, with the last one there", async () => {
  // Some take a line, some two or three.
  const groupings = upTo(40).map((n) => `Grouping ${n}: the cousins${", and everyone who came on the bus from Ohio".repeat(n % 5)}`);
  const upstairs = upTo(20).map((n) => `${n} o'clock${", or whenever the second bus from town is in".repeat(n % 4)}`);
  const plans = await drawAll("weddings", [
    ...upTo(12).map((n) => ({
      ...MADE_UP.weddings,
      grandparentsNames: upTo(n).map((i) => `Grandparent ${i}`).join("\n"),
      additionalFamilyGroupings: groupings.join("\n"),
      detailPhotos: groupings,
      ceremonyStartTime: upstairs[n],
      timelineNotes: "",
    })),
  ]);
  plans.forEach((p, i) => {
    expect(badBreaks(p)).toEqual([]);
    const family = p.pages.filter((page) => page.at(-2) === "Family Portraits");
    expect(family.length).toBeGreaterThan(2);
    // Each stands whole on one page, once, in order.
    const shown = family.flat().filter((text) => text.startsWith("Grouping"));
    expect(shown.map((text) => text.trim())).toEqual(groupings);
    expect(p.pages.filter((page) => page.at(-2) === "Details & Getting Ready").flat()).toEqual(expect.arrayContaining(groupings));
    const timeline = p.pages.find((page) => page[0] === "Timeline")!;
    expect(after(timeline, "Ceremony")).toBe(upstairs[i + 1]);
  });
});

test("a timeline row is never split, wherever its page ends", async () => {
  // Times nobody asked for in words, long enough to fill the page.
  const long = (n: number) => `about ${"a quarter past the hour, ".repeat(n)}or so`;
  const times = ["photoStartTime", "gettingReadyTime", "firstLookTime", "ceremonyStartTime", "cocktailHourTime", "receptionStartTime", "sunsetTime"];
  const plans = await drawAll("weddings", upTo(24).map((n) => ({
    ...MADE_UP.weddings,
    ...Object.fromEntries(times.map((time, i) => [time, long(n + i)])),
  })));
  for (const [i, p] of plans.entries()) {
    expect(badBreaks(p)).toEqual([]);
    const timeline = p.pages.filter((page) => page.at(-2) === "Timeline").flat();
    times.forEach((_, t) => expect(timeline).toContain(long(i + 1 + t)));
  }
  // The longest of them take more than one page.
  expect(plans.at(-1)!.pages.length).toBeGreaterThan(plans[0].pages.length);
});

test("an answer of 5,000 letters runs on, with every word of it on a page", async () => {
  const sentence = "We would love a photo of everyone by the oak before the light goes. ";
  const end = " and these are the last words.";
  const answer = sentence.repeat(80).slice(0, ANSWER_MAX - end.length) + end;
  expect(answer).toHaveLength(ANSWER_MAX);
  // Its letters, however its lines broke.
  const letters = (text: string) => text.replace(/[\s-]/g, "");
  const cases: [Plan, string][] = [
    ["weddings", "mustTakePhotos"],
    ["weddings", "timelineNotes"],
    ["weddings", "ceremonyStartTime"],
    // One grouping, longer than a page: it's let run on rather than cut.
    ["weddings", "additionalFamilyGroupings"],
    ["wedding-films", "speakers"],
    ["wedding-films", "anythingElse"],
  ];
  for (const [plan, question] of cases) {
    const [whole] = await drawAll(plan, [{ ...MADE_UP[plan], [question]: answer }]);
    expect(badBreaks(whole), question).toEqual([]);
    const words = whole.placed.flat().filter((t) => !isFoot(t)).map((t) => t.text);
    expect(letters(words.join("")), question).toContain(letters(answer));
    // The last page's own number is the count of them all.
    expect(whole.pages.at(-1)!.at(-1)).toBe(`Page ${whole.pages.length} of ${whole.pages.length}`);
  }
});
