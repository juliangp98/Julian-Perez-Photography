import { test, expect } from "@playwright/test";
import { ANSWER_MAX } from "../../src/lib/answer-limit";
import { drawable } from "../../src/lib/pdf/letters";
import { after, badBreaks, drawAll, isFoot, upTo, type Answers, type CouplesPlan } from "./support/drawn-plans";
import { MADE_UP } from "./support/made-up-plans";
import { NEVER_PRINTED, wedding } from "./support/made-up-shoots";

// What the two planning PDFs share (src/lib/pdf/parts.tsx): the cover, how a
// couple is named, how a time reads, a section and its lines, a tick box, the
// foot of a page, the page of what a couple told him, and what runs on to
// another page. Each plan is drawn as a PDF in a process of its own, without a
// browser or server, and read from its pages as they were laid out
// (support/drawn-plans.ts). That one is made, emailed and downloaded is in
// plan-pdf.spec.ts, and Julian's own shoot plan is in shoot-plan.spec.ts.

const drawn = async (plan: CouplesPlan, answers: Answers) => (await drawAll(plan, [answers]))[0].pages;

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

test("what the fonts can't draw is left out of every plan, and no name, title or answer is left empty", async () => {
  for (const [written, printed] of [
    // As they were: accents, Greek, Cyrillic, and the signs the font has.
    ["Zoë Nguyễn, Αλέξανδρος & Жанна", "Zoë Nguyễn, Αλέξανδρος & Жанна"],
    ["“5–10” ½ → ★ $5", "“5–10” ½ → ★ $5"],
    ["  ", "  "],
    // An emoji goes with the space it stood in, whatever it's made of.
    ["Zoë 🌸", "Zoë"],
    ["🌸 flowers 🌸 everywhere", "flowers everywhere"],
    ["The 👩‍👩‍👧 table, the oak 🌳.", "The table, the oak."],
    // Letters it lacks leave a sign that something was there.
    ["花子", "…"],
    ["Plan 会場図 🌸.pdf", "Plan ….pdf"],
    ["From 花 子, May 20", "From …, May 20"],
    ["🌸🌸", "…"],
    // A letter written another way, in its plain form.
    ["𝓛𝓸𝓿𝓮 ﬁnd Ａ e\u0301", "Love find A é"],
    ["one\r\ntwo\tthree", "one\ntwo three"],
  ]) {
    expect(drawable(written), written).toBe(printed);
  }
  // Both couple's plans and Julian's, with it in every answer.
  const emoji = Object.fromEntries(Object.entries(MADE_UP.weddings).map(([id, v]) => [id, Array.isArray(v) || /[Tt]ime|Date/.test(id) ? v : `${v} 🌸 花`]));
  const plans = [
    ...(await drawAll("weddings", [emoji, { ...COUPLE, partnerFullName: "花子 🌸" }])),
    ...(await drawAll("wedding-films", [{ ...emoji, fullName: "🌸" }])),
    ...(await drawAll("shoot-plan", [{ names: "花子", under: "Wedding 🌸", glance: [{ kind: "line", label: "Place", said: { text: "The oak 🌳", href: "https://example.com" } }], sections: [], foot: "Shoot plan", leftOff: { answers: 0, brief: 0 } }])),
  ];
  for (const { pages } of plans) for (const text of pages.flat()) expect(text, text).not.toMatch(/[\u{1f000}-\u{1ffff}\u4e00-\u9fff]/u);
  expect(plans[0].pages.flat().filter((text) => text.includes("…")).length).toBeGreaterThan(20);
  expect(plans[1].pages[0]).toContain("Ada Vale & …");
  expect(plans[3].pages[0].slice(0, 4)).toEqual(["…", "Wedding", "Place", "The oak"]);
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
    ...["Timeline", "Page 3 of 3"],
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
    "What you told me",
    "The Couple",
    "Timeline",
    "Venues & Logistics",
    "Details & Getting Ready",
    "Ceremony & Reception",
    "Family Portraits",
    "Vendors & Coordination",
    "Notes",
  ];
  expect(day.slice(1).map((page) => page.slice(-2))).toEqual(parts.map((part, i) => [part, `Page ${i + 2} of 10`]));
  // The films plan runs on under one name, each page with its own number.
  const films = await drawn("wedding-films", MADE_UP["wedding-films"]);
  expect(films[1].slice(-2)).toEqual(["What you told me", "Page 2 of 5"]);
  expect(films.slice(2).map((page) => page.slice(-2))).toEqual([3, 4, 5].map((n) => ["Wedding Films", `Page ${n} of 5`]));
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
  const films = (await drawn("wedding-films", { ...COUPLE, package: "Cinematic", sharingIntent: "With family" })).flat();
  expect(films).toContain("Sharing and delivery");
  for (const title of ["Ceremony", "Drone footage", "Reception structure", "Pre-wedding interview prep", "Vendor coordination"]) {
    expect(films).not.toContain(title);
  }
  // Nor does a page: the names alone make a cover and the page they're on.
  expect((await drawn("weddings", COUPLE)).map((page) => page[0])).toEqual(["Julian Perez Photography", "The Couple"]);
});

// ── What you told me ──

const told = (page: string[]) => page.slice(0, -2);

test("a couple's plan opens with what they want, in their words, and says none of it twice", async () => {
  const day = await drawn("weddings", MADE_UP.weddings);
  expect(told(day[1])).toEqual([
    "What you told me",
    "The feel",
    ...["Style", "Candid / photojournalistic: captured as it happens"],
    ...["Notes on it", "A few posed ones for our parents, then let the day run."],
    ...["Mood", "Warm, easy, a little bit silly"],
    "What matters most",
    ...["Must-have photos", "The two of us with my grandmother, by the oak. The table my father built."],
    ...["What's unique", "The cords for the handfasting, laid out before the ceremony."],
    ...["Traditions", "A handfasting, led by Jordan's aunt, right after the vows."],
    ...["Ceremony", "Processional, Vows, Ring exchange, First kiss, Recessional"],
    ...["Reception", "Grand entrance, First dance, Toasts, Cake cutting, Open dancing"],
  ]);
  const films = await drawn("wedding-films", MADE_UP["wedding-films"]);
  expect(told(films[1])).toEqual([
    "What you told me",
    "The feel",
    ...["Mood", "Warm, easy, a little bit silly"],
    ...["Songs you love", "Anything with a cello. The song from our first road trip."],
    ...["Songs to avoid", "Nothing from the charts."],
    "What matters most",
    ...["What the film should say", "That our people got us here."],
  ]);
  for (const pages of [day, films]) {
    const rest = pages.toSpliced(1, 1).flat();
    for (const answer of told(pages[1]).filter((line) => line.length > 20)) expect(rest, answer).not.toContain(answer);
    for (const gone of ["Photography Style", "Music and tone", "How they found me"]) expect(pages.flat()).not.toContain(gone);
  }
  // How they found him was for him, and it's on the project.
  expect(day.flat().join("\n")).not.toContain(MADE_UP.weddings.referral as string);
});

test("what they left blank makes no page or heading: none of it, a Mini, and a film without interviews", async () => {
  const [some] = await drawAll("weddings", [{ ...COUPLE, vibe: "Quiet" }]);
  expect(told(some.pages[1])).toEqual(["What you told me", "The feel", "Mood", "Quiet"]);
  for (const plan of ["weddings", "wedding-films"] as const) expect((await drawn(plan, COUPLE)).flat()).not.toContain("What you told me");

  // A Mini has no reception, so its answers to one are left out with its page.
  const [mini] = await drawAll("weddings", [
    {
      ...COUPLE,
      package: "Mini",
      venueName: "City Hall",
      vibe: "Small",
      ceremonyMoments: ["Vow reading"],
      receptionMoments: ["Cake cutting & first bites"],
      formalExit: "Yes",
      elopementWitnesses: "4",
    },
  ]);
  expect(badBreaks(mini)).toEqual([]);
  expect(mini.pages.slice(1).map((page) => page.at(-2))).toEqual(["What you told me", "The Couple", "Venues & Logistics", "Notes"]);
  expect(told(mini.pages[1]).slice(-2)).toEqual(["Ceremony", "Vow reading"]);

  const [short] = await drawAll("wedding-films", [{ ...COUPLE, package: "Ceremony Film", filmMessage: "Our people.", ceremonyType: "Civil" }]);
  expect(badBreaks(short)).toEqual([]);
  expect(short.pages.flat().join("\n")).not.toMatch(/What you told me|Our people\./);
});

test("a couple's plan holds only what they wrote, whatever else their project holds", async () => {
  // Everything on a project with a call behind it, handed over beside the
  // answers: the call, his notes, its summary, the plan summary, the budget.
  const { questionnaireSnapshot: _, ...rest } = wedding;
  void _;
  const project = Object.fromEntries(Object.entries(rest).map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)]));
  const flat = { ...project, ...wedding.calls!.discovery!.answers, notes: wedding.calls!.discovery!.notes! };
  for (const plan of ["weddings", "wedding-films"] as const) {
    const [alone, beside] = await drawAll(plan, [MADE_UP[plan], { ...flat, ...MADE_UP[plan] }]);
    expect(beside.pages, plan).toEqual(alone.pages);
    const words = beside.pages.flat().join("\n");
    for (const never of [...Object.values(NEVER_PRINTED), "walking shots", "divorced"]) expect(words, `${plan}: ${never}`).not.toContain(never);
  }
});

// ── What runs on to another page ──

test("wherever a page ends, no title or label is left alone at its foot", async () => {
  test.slow();
  // An answer a line longer each time moves everything after it down a line.
  const lines = (n: number) => upTo(n).map((i) => `Line ${i}`).join("\n");
  const moved: [CouplesPlan, string][] = [
    ["wedding-films", "culturalElements"],
    ["wedding-films", "speakers"],
    ["weddings", "stylePreferenceOther"],
    ["weddings", "uniqueElements"],
    ["wedding-films", "musicLove"],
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

test("a Mini with nothing said of an elopement never ends on an empty page, wherever its last answer stops", async () => {
  const mini = { ...COUPLE, package: "Mini", venueName: "City Hall" };
  const plans = await drawAll("weddings", upTo(50).map((n) => ({ ...mini, anythingElse: upTo(n).map((i) => `Line ${i}`).join("\n") })));
  plans.forEach((p, i) => expect(badBreaks(p), `${i + 1} lines`).toEqual([]));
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
  const cases: [CouplesPlan, string][] = [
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
