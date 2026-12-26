import { test, expect } from "@playwright/test";
import { apartLines, detailsApart } from "../../src/lib/details-apart";
import {
  changedAnswers,
  differingAnswers,
  earlierAnswers,
  firstUnanswered,
  isBlankAnswer,
  keptOpen,
  leftOfHeld,
  mergeAnswers,
  offeredAnswers,
  sameAnswer,
  shownSections,
  type Answers,
  type KeptOpen,
  type Sent,
} from "../../src/lib/questionnaire-merge";
import {
  getQuestionnaire,
  listQuestionnaires,
  resolvePackageOptions,
  type Field,
  type Questionnaire,
} from "../../src/lib/questionnaires";

// The one rule for joining a questionnaire's new answers to the ones a
// project has (src/lib/questionnaire-merge.ts). Run without a browser or a
// server. What the routes and the form do with it is in
// questionnaire-api.spec.ts and earlier-answers.spec.ts.

// A small form with every kind of question the rule treats its own way, and a
// chain: the pets decide their names, and the names' question a third.
const FORM = {
  slug: "portraiture",
  sections: [
    {
      title: "You",
      fields: [
        { id: "fullName", label: "Name", type: "text", required: true },
        { id: "email", label: "Email", type: "email", required: true },
        { id: "eventDate", label: "Date", type: "date", required: true },
        { id: "guestCount", label: "Guests", type: "number" },
        { id: "referral", label: "How did you find me?", type: "text" },
      ],
    },
    {
      title: "The session",
      fields: [
        { id: "vibe", label: "Vibe", type: "radio", options: ["Soft", "Bold"], required: true },
        { id: "pets", label: "Pets?", type: "radio", options: ["Yes", "No"] },
        { id: "petNames", label: "Their names", type: "radio", options: ["Told", "Later"], showIf: { id: "pets", equals: "Yes" } },
        { id: "petNotes", label: "About them", type: "textarea", showIf: { id: "petNames", equals: "Told" } },
        { id: "looks", label: "Looks", type: "checkbox", options: ["Park", "City", "Studio"] },
        { id: "parkNotes", label: "Which park?", type: "text", required: true, showIf: { id: "looks", equals: "Park" } },
        { id: "photos", label: "Inspiration", type: "file" },
        { id: "notes", label: "Notes", type: "textarea" },
      ],
    },
  ],
} as unknown as Questionnaire;

const file = (name: string) => ({ url: `https://store.example/questionnaires/portraiture/${name}`, name, size: 10 });
const files = (...names: string[]) => JSON.stringify(names.map(file));

const STORED: Answers = {
  fullName: "Sam Lane",
  email: "sam@example.com",
  eventDate: "2027-06-14",
  guestCount: "12",
  vibe: "Soft",
  pets: "Yes",
  petNames: "Told",
  petNotes: "Biscuit is shy",
  looks: ["Park", "City"],
  parkNotes: "The one by the river",
  photos: files("a.jpg", "b.jpg"),
  notes: "Grandma uses a wheelchair",
  oldQuestion: "Asked by another form",
};
const HERS = { fullName: "Sam Lane", email: "sam@example.com", eventDate: "2027-06-14" };

// A send from the emailed link: what was typed over what it opened with.
const fromLink = (typed: Answers, stored = STORED, details: Answers = HERS) => {
  const answers = { ...details, ...typed };
  const posted = Object.fromEntries(Object.entries(answers).filter(([, v]) => !isBlankAnswer(v)));
  return mergeAnswers(FORM, stored, { answers: posted, changed: Object.keys(typed) }, details);
};

// A send signed in: the earlier answers with some changed.
const signedIn = (typed: Answers, stored = STORED, details: Answers = HERS) => {
  const base = earlierAnswers(FORM, stored, details);
  const now = { ...base, ...typed };
  const answers: Answers = {};
  for (const f of shownSections(FORM, now).flatMap((s) => s.fields)) {
    if (!isBlankAnswer(now[f.id], f.type)) answers[f.id] = now[f.id];
  }
  const sent = { answers, changed: changedAnswers(FORM, base, now), opened: Object.keys(base) };
  return mergeAnswers(FORM, stored, sent, details);
};

test.describe("signed in", () => {
  test("one changed answer changes, and the rest stay, another form's included", () => {
    const { saved, changes } = signedIn({ vibe: "Bold" });
    expect(saved).toEqual({ ...STORED, vibe: "Bold" });
    expect(changes).toEqual([{ id: "vibe", was: "Soft", now: "Bold" }]);
  });

  test("a cleared answer is cleared, and one left empty that was empty isn't a change", () => {
    const { saved, changes } = signedIn({ notes: "  " });
    expect(saved).not.toHaveProperty("notes");
    expect(changes).toEqual([{ id: "notes", was: STORED.notes }]);
  });

  test("boxes and files are taken as they came, one taken away included", () => {
    const { saved } = signedIn({ looks: ["Park"], photos: files("b.jpg") });
    expect(saved.looks).toEqual(["Park"]);
    expect(saved.photos).toBe(files("b.jpg"));
  });

  test("the same boxes ticked in another order, or nothing at all, changes nothing", () => {
    expect(signedIn({ looks: ["City", "Park"] }).changes).toEqual([]);
    expect(signedIn({})).toMatchObject({ saved: STORED, changes: [] });
  });

  test("a changed parent takes its follow-ups with it, and theirs", () => {
    const { saved, changes } = signedIn({ pets: "No" });
    expect(saved).toEqual({ ...without(STORED, "petNames", "petNotes"), pets: "No" });
    expect(changes.map((c) => c.id)).toEqual(["pets", "petNames", "petNotes"]);
  });

  test("a required answer that was cleared is asked for", () => {
    const { read } = signedIn({ vibe: "" });
    expect(firstUnanswered(FORM, read)?.field.id).toBe("vibe");
  });
});

test.describe("from the emailed link", () => {
  test("an answer replaces, a blank changes nothing, and every other one stays", () => {
    const { saved, changes, read } = fromLink({ vibe: "Bold", notes: "" });
    expect(saved).toEqual({ ...STORED, vibe: "Bold" });
    expect(changes.map((c) => c.id)).toEqual(["vibe"]);
    expect(firstUnanswered(FORM, read)).toBeNull();
  });

  test("files and boxes are added once each, and never taken away", () => {
    const { saved } = fromLink({ looks: ["Studio", "Park"], photos: files("b.jpg", "c.jpg") });
    expect(saved.looks).toEqual(["Park", "City", "Studio"]);
    expect(saved.photos).toBe(files("a.jpg", "b.jpg", "c.jpg"));
    expect(fromLink({ looks: ["Park"], photos: files("a.jpg") }).changes).toEqual([]);
  });

  test("a form that says it opened with answers clears nothing unless the route believes it", () => {
    const sent = { answers: { ...HERS }, changed: ["notes"] };
    expect(mergeAnswers(FORM, STORED, sent, HERS).saved.notes).toBe(STORED.notes);
    expect(mergeAnswers(FORM, STORED, { ...sent, opened: ["notes"] }, HERS).saved).not.toHaveProperty("notes");
    // An answer the form never opened with isn't cleared either.
    expect(mergeAnswers(FORM, STORED, { ...sent, opened: ["vibe"] }, HERS).saved.notes).toBe(STORED.notes);
  });

  test("with no list of changes, all of it counts and nothing is cleared", () => {
    const { saved, counted } = mergeAnswers(FORM, STORED, { answers: { ...HERS, vibe: "Bold" } }, HERS);
    expect(saved).toEqual({ ...STORED, vibe: "Bold" });
    expect(counted).toEqual(["fullName", "email", "eventDate", "vibe"]);
  });

  test("the form is told which questions are answered and open, never an answer", () => {
    const kept = keptOpen(FORM, STORED, HERS);
    expect(kept).toEqual({
      answered: ["fullName", "email", "eventDate", "vibe", "parkNotes"],
      sections: [],
      fields: ["petNames", "petNotes", "parkNotes"],
    });
    const shown = (answers: Answers) => shownSections(FORM, answers, kept).flatMap((s) => s.fields.map((f) => f.id));
    expect(shown({})).toEqual(expect.arrayContaining(["petNames", "petNotes", "parkNotes"]));
    // Its own pick decides once there is one, and a box ticked adds to the
    // ones ticked before.
    expect(shown({ pets: "No" })).not.toContain("petNames");
    expect(shown({ pets: "No" })).not.toContain("petNotes");
    expect(shown({ looks: ["City"] })).toContain("parkNotes");
    expect(firstUnanswered(FORM, {}, kept)).toBeNull();
  });
});

test.describe("the project's own details", () => {
  test("one left as shown is no change and reaches nothing, and the plan is drawn with the project's", () => {
    // The project's date was moved by hand after the answers came.
    const details = { ...HERS, eventDate: "2027-06-12" };
    for (const { saved, changes, counted, read } of [
      fromLink({ vibe: "Bold" }, STORED, details),
      signedIn({ vibe: "Bold" }, STORED, details),
    ]) {
      expect(saved.eventDate).toBe("2027-06-14");
      expect(changes.map((c) => c.id)).toEqual(["vibe"]);
      expect(counted).toEqual(["vibe"]);
      expect(read.eventDate).toBe("2027-06-12");
    }
  });

  test("one changed back to the earlier answer still counts, though the answer is the same", () => {
    const { changes, counted, read } = signedIn({ eventDate: "2027-06-14" }, STORED, { ...HERS, eventDate: "2027-06-12" });
    expect(changes).toEqual([]);
    expect(counted).toEqual(["eventDate"]);
    expect(read.eventDate).toBe("2027-06-14");
  });

  test("one with no answer yet is saved, and isn't told as a change", () => {
    const { saved, changes } = fromLink({ vibe: "Bold" }, without(STORED, "eventDate"));
    expect(saved.eventDate).toBe("2027-06-14");
    expect(changes.map((c) => c.id)).toEqual(["vibe"]);
  });

  test("a date the project no longer has stays its own to lack", () => {
    const { counted } = signedIn({ vibe: "Bold" }, STORED, without(HERS, "eventDate"));
    expect(counted).toEqual(["vibe"]);
  });

  test("the project's package decides what a form shows while it's left blank, and isn't saved", () => {
    const q = getQuestionnaire("weddings")!;
    const sectionsOf = (pkg: string) => q.sections.filter((s) => s.showIf && shownSections(q, { package: pkg }).some((x) => x.title === s.title));
    const [small, full] = resolvePackageOptions("weddings").sort((a, b) => sectionsOf(a).length - sectionsOf(b).length).filter((_, i, all) => i === 0 || i === all.length - 1);
    expect(sectionsOf(small).length).toBeLessThan(sectionsOf(full).length);
    const stored = { package: full, notes: "Kept" };
    const { saved, read } = mergeAnswers(q, stored, { answers: { venueName: "The Mill" }, changed: ["venueName"] }, { package: small });
    expect(saved.package).toBe(full);
    expect(read.package).toBe(small);
    expect(keptOpen(q, stored, { package: small }).sections).toEqual(sectionsOf(small).map((s) => s.title));
    // A bundle's name isn't one of the form's packages, so the answer decides.
    expect(earlierAnswers(q, stored, { package: "Not a package" }).package).toBe(full);
  });

  test("answers his own change hid stay when the client adds one", () => {
    const q = getQuestionnaire("weddings")!;
    const gated = q.sections.find((s) => s.showIf)!;
    const field = gated.fields.find((f) => !f.showIf && f.type === "text") ?? gated.fields[0];
    const packages = resolvePackageOptions("weddings");
    const open = packages.find((p) => shownSections(q, { package: p }).some((s) => s.title === gated.title))!;
    const shut = packages.find((p) => !shownSections(q, { package: p }).some((s) => s.title === gated.title))!;
    const stored = { package: open, [field.id]: "Theirs" };
    const { saved } = mergeAnswers(q, stored, { answers: { venueName: "The Mill" }, changed: ["venueName"] }, { package: shut });
    expect(saved[field.id]).toBe("Theirs");

    // Nor are they lost when the form was opened before his change, and so
    // still sent them: as they were, changed, or answered for the first time.
    const opened = [{}, { opened: ["package", field.id] }];
    for (const believed of opened) {
      const send = (was: Answers, now: string, ...changed: string[]) =>
        mergeAnswers(q, was, { answers: { package: open, [field.id]: now }, changed, ...believed }, { package: shut });
      expect(send(stored, "Theirs")).toMatchObject({ saved: stored, changes: [] });
      expect(send(stored, "Another", field.id)).toMatchObject({
        saved: { [field.id]: "Another" },
        changes: [{ id: field.id, was: "Theirs", now: "Another" }],
      });
      expect(send({ package: open }, "New", field.id).saved[field.id]).toBe("New");
    }
  });
});

test.describe("reworded and older answers", () => {
  test("a choice the form no longer offers is asked again, the package included, and kept until it's answered", () => {
    const stored = { ...STORED, vibe: "Moody", package: "Retired package" };
    const asking = (options?: string[]) => ({
      sections: [{ title: "P", fields: [{ id: "package", label: "Package", type: "package" as const, options }] }],
    });
    expect(offeredAnswers(stored, asking(resolvePackageOptions("portraiture")))).not.toHaveProperty("package");
    // One with no choices offers nothing, rather than everything.
    expect(offeredAnswers({ package: "Still deciding" }, asking())).toEqual({});
    const kept = keptOpen(FORM, stored, HERS);
    expect(kept.answered).not.toContain("vibe");
    const { saved, read } = fromLink({ notes: "More" }, stored);
    expect(saved.vibe).toBe("Moody");
    expect(firstUnanswered(FORM, read)?.field.id).toBe("vibe");
  });

  test("every form offers its own service's packages, so one already picked is never dropped", () => {
    for (const q of listQuestionnaires()) {
      const asked = q.sections.flatMap((s) => s.fields).filter((f) => f.type === "package");
      expect(asked.map((f) => f.options), q.slug).toEqual([resolvePackageOptions(q.slug)]);
    }
  });

  test("another answer to how they found Julian leaves the last one's detail behind", () => {
    const stored = { ...STORED, referral: "venue", referralOther: "The Mill" };
    expect(fromLink({ referral: "instagram" }, stored).saved).not.toHaveProperty("referralOther");
    expect(fromLink({ notes: "More" }, stored).saved.referralOther).toBe("The Mill");
    const base = earlierAnswers(FORM, stored, HERS);
    expect(changedAnswers(FORM, base, { ...base, referralOther: "The Barn" })).toEqual(["referralOther"]);
  });

  test("a project with no answers takes all that came", () => {
    const { saved, changes } = fromLink({ vibe: "Soft", looks: ["City"] }, {});
    expect(saved).toEqual({ ...HERS, vibe: "Soft", looks: ["City"] });
    expect(changes.map((c) => c.id)).toEqual(["vibe", "looks"]);
  });

  test("what an answer says is the same as text or a list of one, in any case for an email", () => {
    expect(sameAnswer("vibe", "Soft", ["Soft"])).toBe(true);
    expect(sameAnswer("email", "Sam@Example.com", "sam@example.com ")).toBe(true);
    expect(sameAnswer("fullName", "sam lane", "Sam Lane")).toBe(false);
    expect(sameAnswer("photos", undefined, "[]", "file")).toBe(true);
  });
});

test.describe("answers held for review", () => {
  const HELD: Answers = { ...HERS, vibe: "Bold", notes: "New notes", looks: ["Studio"], photos: files("z.jpg") };

  test("the client's own send takes out what it settled and what the project now has", () => {
    const left = leftOfHeld(FORM, HELD, signedIn({ vibe: "Bold" }));
    expect(left).toEqual({ fullName: HELD.fullName, email: HELD.email, notes: "New notes", looks: ["Studio"], photos: HELD.photos });
  });

  test("files and boxes only added to are still waiting", () => {
    const left = leftOfHeld(FORM, HELD, fromLink({ looks: ["City"], photos: files("c.jpg") }));
    expect(left).toMatchObject({ looks: ["Studio"], photos: HELD.photos });
  });

  test("nothing is left once everything but who sent it is there", () => {
    const merged = mergeAnswers(FORM, STORED, { answers: HELD }, HERS);
    expect(leftOfHeld(FORM, { ...HELD, fullName: "Alex Lane", email: "alex@example.com" }, merged)).toBeNull();
  });

  // Two people's names are read from whoever wrote them: the client's set
  // names the partner, and the partner's names the client.
  test("the partner's name stays with who sent it while the project's answers are from the other", () => {
    const stored = { ...STORED, partnerFullName: "Alex Lane" };
    const settled = ["partnerFullName"];
    const theirs = { fullName: "Alex Lane", email: "alex@example.com", partnerFullName: "Sam Lane", notes: "New notes" };
    expect(leftOfHeld(FORM, theirs, { saved: stored, settled })).toEqual(theirs);
    expect(leftOfHeld(FORM, theirs, { saved: { ...stored, partnerFullName: "Sam Lane" }, settled: [] })).toEqual(theirs);
    // From the same person, the one they gave last stands.
    const own = { ...HERS, email: "SAM@example.com", partnerFullName: "Alx Lane", notes: "New notes" };
    expect(leftOfHeld(FORM, own, { saved: stored, settled })).toEqual(without(own, "partnerFullName", "eventDate"));
    // It's never all that's left, unless it's news.
    const alone = without(theirs, "notes");
    expect(leftOfHeld(FORM, alone, { saved: stored, settled })).toBeNull();
    expect(leftOfHeld(FORM, alone, { saved: stored, settled: [] })).toEqual(alone);
  });

  test("an accepted set adds, removes none, and counts only where it differs", () => {
    const changed = differingAnswers(FORM, STORED, HELD);
    expect(changed.sort()).toEqual(["looks", "notes", "photos", "vibe"]);
    const { saved } = mergeAnswers(FORM, STORED, { answers: HELD, changed }, HERS);
    expect(saved).toEqual({
      ...STORED,
      vibe: "Bold",
      notes: "New notes",
      looks: ["Park", "City", "Studio"],
      photos: files("a.jpg", "b.jpg", "z.jpg"),
    });
  });

  test("an accepted set that hides an answer leaves it saved, and out of what the form reads", () => {
    const answers = { ...HERS, pets: "No" };
    const accepted = mergeAnswers(FORM, STORED, { answers, changed: ["pets"], keepsHidden: true }, HERS);
    expect(accepted.saved).toEqual({ ...STORED, pets: "No" });
    expect(accepted.changes).toEqual([{ id: "pets", was: "Yes", now: "No" }]);
    expect(accepted.read).not.toHaveProperty("petNames");
    expect(accepted.read).not.toHaveProperty("petNotes");
    // Nor do they come back with the next answers, whoever sends them.
    const next = { ...STORED, pets: "No" };
    for (const { saved, read } of [fromLink({ vibe: "Bold" }, next), signedIn({ vibe: "Bold" }, next)]) {
      expect(saved).toEqual({ ...next, vibe: "Bold" });
      expect(read).not.toHaveProperty("petNames");
      expect(read).not.toHaveProperty("petNotes");
    }
    // Where nobody said no, they're still read.
    const unasked = { ...STORED };
    delete unasked.pets;
    expect(fromLink({ vibe: "Bold" }, unasked).read).toMatchObject({ petNames: "Told" });
    // The client's own answer takes them with it.
    expect(mergeAnswers(FORM, STORED, { answers, changed: ["pets"] }, HERS).saved).not.toHaveProperty("petNotes");
  });
});

// Every real form, with made-up answers and made-up edits: whatever a visitor
// does, the submit reads the form the way they saw it, and nothing they left
// alone is lost.
// The one comparison of a client's date and package with the project's, read
// by the guard on a booked project, the alert, the project page, the drafts
// and the form.
test.describe("their date and package against the project's", () => {
  const WEDDING = { eventDate: "2027-06-12", package: "Signature", serviceType: "weddings" };
  const THEIRS = { eventDate: "2027-06-14", package: "Essentials" };

  test("each that differs has its line, in words", () => {
    expect(apartLines(detailsApart(THEIRS, WEDDING))).toEqual([
      "They wrote June 14, 2027 for the date. The project still says June 12, 2027.",
      "They wrote Essentials for the package. The project still says Signature.",
    ]);
    // A date that isn't one day is compared as it's written.
    expect(apartLines(detailsApart({ eventDate: "2027-10-02" }, { eventDate: "Fall 2027" }))).toEqual([
      "They wrote October 2, 2027 for the date. The project still says Fall 2027.",
    ]);
  });

  test("the same in other words, a blank on either side, and what isn't theirs to say have none", () => {
    const cases: [string, Answers, Parameters<typeof detailsApart>[1]][] = [
      ["the same day and name", { eventDate: "June 12, 2027", package: " signature " }, WEDDING],
      ["no answers", {}, WEDDING],
      ["blank answers", { eventDate: " ", package: "" }, WEDDING],
      ["blanks on the project", THEIRS, { serviceType: "weddings", eventDate: null, package: "  " }],
      ["still deciding", { package: "Still deciding" }, WEDDING],
      ["a booking's session", { package: "Essentials" }, { ...WEDDING, session: true }],
      ["a bundle", { package: "Premium" }, { serviceType: "engagements-couples", package: "Proposal + Engagement" }],
      ["a package from the service it had before", { package: "Essentials" }, { ...WEDDING, serviceType: "newborn" }],
    ];
    for (const [name, answers, project] of cases) {
      const apart = detailsApart(answers, project);
      if (name.startsWith("a package from")) expect(resolvePackageOptions("newborn"), name).not.toContain("Essentials");
      expect(apart, name).toEqual([]);
    }
    // One that just came was picked for the project as it is.
    const now = detailsApart({ package: "Essentials" }, { ...WEDDING, serviceType: "newborn" }, { justCame: true });
    expect(now.map((d) => d.id)).toEqual(["package"]);
  });
});

test.describe("on every form, whatever is typed", () => {
  // The same picks on every run.
  function picker(seed: number) {
    let state = seed;
    const next = () => {
      state = (state * 1664525 + 1013904223) % 4294967296;
      return state / 4294967296;
    };
    return {
      chance: (p: number) => next() < p,
      of: <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)],
    };
  }
  type Picker = ReturnType<typeof picker>;

  const madeUp = (f: Field, slug: string, r: Picker): Answers[string] => {
    if (f.type === "package") return r.of(resolvePackageOptions(slug));
    if (f.type === "checkbox") {
      const ticked = (f.options ?? ["A"]).filter(() => r.chance(0.5));
      return ticked.length ? ticked : [(f.options ?? ["A"])[0]];
    }
    if (f.type === "file") return files(r.of(["a.jpg", "b.jpg", "c.jpg"]));
    if (f.options) return r.of(f.options);
    if (f.type === "date") return r.of(["2027-05-02", "2027-06-12", "2027-07-10"]);
    return r.of(["One", "Two", "Three"]);
  };
  const idsOf = (q: Questionnaire, answers: Answers, kept?: KeptOpen) =>
    shownSections(q, answers, kept).flatMap((s) => s.fields.map((f) => f.id));
  const DETAILS = ["fullName", "email", "phone", "partnerFullName", "eventDate", "guestCount", "package"];
  // The ones a send writes onto the project.
  const SYNCED = ["partnerFullName", "eventDate", "guestCount", "package"];

  // One project's answers and details, and a visitor's edits over what a form
  // opened with.
  function visit(q: Questionnaire, r: Picker, base: Answers, kept?: KeptOpen) {
    const state = { ...base };
    for (let i = 0; i < 6; i++) {
      const field = r.of(shownSections(q, state, kept).flatMap((s) => s.fields));
      if (r.chance(0.25)) state[field.id] = field.type === "checkbox" ? [] : "";
      else state[field.id] = madeUp(field, q.slug, r);
    }
    const answers: Answers = {};
    for (const f of shownSections(q, state, kept).flatMap((s) => s.fields)) {
      if (!isBlankAnswer(state[f.id], f.type)) answers[f.id] = state[f.id];
    }
    return { state, answers, changed: changedAnswers(q, base, state, kept) };
  }
  function project(q: Questionnaire, r: Picker) {
    const stored: Answers = { fromAnotherForm: "Kept" };
    const all = q.sections.flatMap((s) => s.fields);
    for (const f of all) if (r.chance(0.8)) stored[f.id] = madeUp(f, q.slug, r);
    const details: Answers = {};
    for (const f of all) {
      if (DETAILS.includes(f.id) && r.chance(0.7)) details[f.id] = r.chance(0.5) && stored[f.id] ? stored[f.id] : madeUp(f, q.slug, r);
    }
    return { stored, details };
  }

  for (const q of listQuestionnaires()) {
    test(`${q.slug}: the submit reads the form as the visitor saw it`, () => {
      const r = picker(q.slug.length * 7919 + 1);
      const types = new Map(q.sections.flatMap((s) => s.fields.map((f) => [f.id, f.type] as const)));
      for (let round = 0; round < 60; round++) {
        const { stored, details } = project(q, r);

        // From the emailed link, which shows the project's details but its
        // package, and no earlier answer.
        const kept = keptOpen(q, stored, details);
        const link = visit(q, r, offeredAnswers(without(details, "package"), q), kept);
        const added = mergeAnswers(q, stored, { answers: link.answers, changed: link.changed }, details);
        expect(idsOf(q, added.read), "the emailed link's questions").toEqual(idsOf(q, link.state, kept));
        expect(firstUnanswered(q, added.read)?.field.id).toBe(firstUnanswered(q, link.state, kept)?.field.id);

        // Signed in.
        const base = earlierAnswers(q, stored, details);
        const own = visit(q, r, base);
        const sent = { answers: own.answers, changed: own.changed, opened: Object.keys(base) };
        const merged = mergeAnswers(q, stored, sent, details);
        expect(idsOf(q, merged.read), "the signed-in questions").toEqual(idsOf(q, own.state));
        for (const id of idsOf(q, own.state)) {
          expect(sameAnswer(id, merged.read[id], own.state[id], types.get(id)), `${id} as it was shown`).toBe(true);
        }

        for (const [one, went] of [
          [added, link],
          [merged, own],
        ] as const) {
          // An answer is gone only when it was cleared or its question no
          // longer shows.
          const told = new Set(one.changes.map((c) => c.id));
          for (const [id, was] of Object.entries(stored)) {
            if (told.has(id)) continue;
            expect(sameAnswer(id, one.saved[id], was, types.get(id)), `${id} was left alone`).toBe(true);
          }
          const shown = new Set(idsOf(q, one.read));
          for (const c of one.changes) {
            if (went.changed.includes(c.id)) continue;
            expect(c.now, `${c.id} changed unasked`).toBeUndefined();
            expect(shown.has(c.id)).toBe(false);
          }
        }

        // The same answers sent again change nothing, the project's details
        // having followed the first send.
        const again = (first: typeof added, posted: Sent) => {
          const synced = Object.fromEntries(
            first.counted.filter((id) => SYNCED.includes(id)).map((id) => [id, posted.answers[id]]),
          );
          return mergeAnswers(q, first.saved, posted, { ...details, ...synced }).changes;
        };
        expect(again(merged, sent)).toEqual([]);
        expect(again(added, { answers: link.answers, changed: link.changed })).toEqual([]);
      }
    });
  }
});

function without(answers: Answers, ...ids: string[]): Answers {
  return Object.fromEntries(Object.entries(answers).filter(([id]) => !ids.includes(id)));
}
