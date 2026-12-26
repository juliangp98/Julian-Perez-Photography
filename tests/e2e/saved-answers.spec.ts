import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import ts from "typescript";
import { fingerprint, sendFor } from "../../src/components/forms/kept";
import { openingAnswers } from "../../src/components/forms/opening-answers";
import {
  answersToShare,
  changesFrom,
  changesToSend,
  draftStands,
  planAnswers,
  postedAnswers,
  withBlanks,
  withChanges,
  withDraft,
  type Changes,
} from "../../src/components/forms/questionnaire/saved-answers";
import { BOOKING_FORM_OMITS } from "../../src/lib/booking-fields";
import {
  changedAnswers,
  earlierAnswers,
  keptOpen,
  mergeAnswers,
  offeredAnswers,
  sameAnswer,
  type Answers,
} from "../../src/lib/questionnaire-merge";
import {
  getQuestionnaire,
  listQuestionnaires,
  resolvePackageOptions,
  type Field,
  type Questionnaire,
} from "../../src/lib/questionnaires";

// What a questionnaire keeps in the browser, opens with again and sends
// (saved-answers.ts and opening-answers.ts), and how it draws a question,
// without a browser. The form in one, over the test store:
// questionnaire-drafts.spec.ts and earlier-answers.spec.ts.

const FORM: Pick<Questionnaire, "slug" | "sections"> = {
  slug: "portraiture",
  sections: [
    {
      title: "You",
      fields: [
        { id: "fullName", label: "Name", type: "text", required: true },
        { id: "email", label: "Email", type: "email", required: true },
        { id: "eventDate", label: "Date", type: "date", required: true },
      ],
    },
    {
      title: "The session",
      fields: [
        { id: "vibe", label: "Vibe", type: "radio", required: true, options: ["Soft", "Bold", "Open to ideas"] },
        { id: "pets", label: "Pets?", type: "radio", options: ["Yes", "No"] },
        { id: "petNames", label: "Their names", type: "text", showIf: { id: "pets", equals: "Yes" } },
        { id: "looks", label: "Looks", type: "checkbox", options: ["Park", "City", "Studio"] },
        { id: "photos", label: "Photos", type: "file" },
        { id: "notes", label: "Notes", type: "textarea" },
        { id: "referral", label: "How did you find me?", type: "text" },
      ],
    },
  ],
};
const files = (...names: string[]) =>
  JSON.stringify(names.map((name) => ({ url: `https://files.example/${name}`, name, size: 1 })));
const HERS: Answers = { fullName: "Sam Lane", email: "sam@example.com", eventDate: "2027-06-14" };
const STORED: Answers = {
  ...HERS,
  vibe: "Soft",
  pets: "Yes",
  petNames: "Biscuit",
  looks: ["Park", "City"],
  photos: files("a.jpg", "b.jpg"),
  notes: "Grandma walks slowly, so keep it near the car.",
  referral: "venue",
  referralOther: "The Mill",
};

// A value as the browser keeps it and reads it back.
const reread = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
// The form opened signed in on `base`, with nothing from the address.
const opened = (base: Answers, given = base) => ({ base, given });
// What a signed-in form opens with on `now`, after the visitor left `state`
// on a form that had opened with `before`.
const reopened = (before: Answers, state: Answers, now: Answers = before) =>
  withChanges(FORM, opened(now), reread(changesFrom(FORM, opened(before), state)));

// The rules of a return (openingAnswers), without a browser: what was saved,
// what the form was prefilled with then, and what it's prefilled with this
// time.
test.describe("a return's answers", () => {
  const JUNE_12 = "2027-06-12";
  const JUNE_14 = "2027-06-14";
  const JULY_10 = "2027-07-10";

  // One visit after another on the same browser, each opening on what the
  // last one left: what it's prefilled with, then what the client types.
  function visits(...each: { prefill: Answers; types?: Answers; leaveOut?: readonly string[] }[]): Answers {
    let saved: Answers | null = null;
    let prefilled: Answers | null = null;
    for (const { prefill, types, leaveOut } of each) {
      const opened: { answers: Answers; prefilled: Answers } = saved
        ? openingAnswers({ saved, prefilled, prefill, leaveOut })
        : { answers: { ...prefill }, prefilled: prefill };
      // Saved and read back as JSON, as the browser keeps them.
      saved = JSON.parse(JSON.stringify({ ...opened.answers, ...types })) as Answers;
      prefilled = JSON.parse(JSON.stringify(opened.prefilled)) as Answers;
    }
    return saved ?? {};
  }

  test("the client changed an answer and the project didn't: theirs stays, on a second return too", () => {
    const again = { prefill: { eventDate: JUNE_12 } };
    expect(visits({ ...again, types: { eventDate: JUNE_14 } }, again)).toEqual({ eventDate: JUNE_14 });
    expect(visits({ ...again, types: { eventDate: JUNE_14 } }, again, again, again)).toEqual({ eventDate: JUNE_14 });
    // Set back to what it was, it's theirs as well.
    expect(visits({ ...again, types: { eventDate: JUNE_14 } }, { ...again, types: { eventDate: JUNE_12 } }, again)).toEqual({
      eventDate: JUNE_12,
    });
  });

  test("a cleared answer is a change: text, a list and an answer no longer saved", () => {
    const prefill = { partnerFullName: "Sam Lane", purpose: ["Print / wall art", "Other"] };
    expect(visits({ prefill, types: { partnerFullName: "", purpose: [] } }, { prefill }, { prefill })).toEqual({
      partnerFullName: "",
      purpose: [],
    });
    expect(openingAnswers({ saved: {}, prefilled: prefill, prefill }).answers).toEqual({});
  });

  test("the client didn't touch an answer: it follows the project", () => {
    expect(visits({ prefill: { eventDate: JUNE_12, vibe: "" }, types: { vibe: "Soft" } }, { prefill: { eventDate: JULY_10 } })).toEqual({
      eventDate: JULY_10,
      vibe: "Soft",
    });
    // The project had none before.
    expect(visits({ prefill: {}, types: { vibe: "Soft" } }, { prefill: { eventDate: JULY_10 } })).toEqual({
      eventDate: JULY_10,
      vibe: "Soft",
    });
  });

  test("both changed: the project wins, and a correction made after that stays", () => {
    const before = { prefill: { eventDate: JUNE_12 }, types: { eventDate: JUNE_14 } };
    const after = { prefill: { eventDate: JULY_10 } };
    expect(visits(before, after)).toEqual({ eventDate: JULY_10 });
    expect(visits(before, { ...after, types: { eventDate: JUNE_14 } }, after)).toEqual({ eventDate: JUNE_14 });
    // Cleared by the client, then changed on the project.
    expect(visits({ ...before, types: { eventDate: "" } }, after)).toEqual({ eventDate: JULY_10 });
  });

  test("a visit with no value for a field blanks nothing, and the one after it still keeps the client's answer", () => {
    const first = { prefill: { eventDate: JUNE_12, guestCount: "80" }, types: { eventDate: JUNE_14 } };
    const kept = { eventDate: JUNE_14, guestCount: "80" };
    // No key on the link or a failed read, then a value that's blank.
    for (const none of [{}, { eventDate: "", guestCount: " " }, { eventDate: [""] }] as Answers[]) {
      expect(visits(first, { prefill: none })).toEqual(kept);
      expect(visits(first, { prefill: none }, { prefill: first.prefill })).toEqual(kept);
      // The project's change since is followed once it's read again.
      expect(visits(first, { prefill: none }, { prefill: { eventDate: JULY_10, guestCount: "80" } })).toEqual({
        eventDate: JULY_10,
        guestCount: "80",
      });
    }
  });

  test("with no record of what was prefilled (the service's draft, or an older one), the project wins and the rest stays", () => {
    const opened = openingAnswers({
      saved: { eventDate: JUNE_14, partnerFullName: "", vibe: "Soft" },
      prefilled: null,
      prefill: { eventDate: JUNE_12, partnerFullName: "Sam Lane" },
    });
    expect(opened.answers).toEqual({ eventDate: JUNE_12, partnerFullName: "Sam Lane", vibe: "Soft" });
    expect(opened.prefilled).toEqual({ eventDate: JUNE_12, partnerFullName: "Sam Lane" });
  });

  test("a booking's session's package never comes from the saved answers, whatever they were prefilled with", () => {
    const saved = { package: "Mini", bundleInterest: ["Newborn"], vibe: "Soft" };
    const open = (prefill: Answers, prefilled: Answers | null) =>
      openingAnswers({ saved, prefilled, prefill, leaveOut: BOOKING_FORM_OMITS }).answers;
    expect(open({}, null)).toEqual({ vibe: "Soft" });
    expect(open({ package: "Full Day" }, null)).toEqual({ package: "Full Day", vibe: "Soft" });
    expect(open({ package: "Full Day" }, { package: "Full Day" })).toEqual({ package: "Full Day", vibe: "Soft" });
    // Off a booking the client's pick stays.
    expect(openingAnswers({ saved, prefilled: null, prefill: {} }).answers).toEqual(saved);
  });

  test("typed on a form that opened short, an answer stays when a later one opens in full, and a blank takes the project's", () => {
    // It opened with the couple alone, and can't say the project has a date.
    const couple: Answers = { fullName: "Sam Lane", email: "sam@example.com" };
    const full = { ...couple, eventDate: JUNE_12 };
    const left = (typed: Answers) => ({ saved: { ...couple, ...typed }, prefilled: reread(withBlanks(FORM, couple)) });
    const opened = openingAnswers({ ...left({ eventDate: JUNE_14 }), prefill: full });
    expect(opened.answers).toEqual({ ...couple, eventDate: JUNE_14 });
    // On the visit after it too, one that couldn't read the project between.
    expect(openingAnswers({ saved: opened.answers, prefilled: opened.prefilled, prefill: full }).answers).toEqual(opened.answers);
    const unread = openingAnswers({ ...left({ eventDate: JUNE_14 }), prefill: {} });
    expect(openingAnswers({ saved: unread.answers, prefilled: unread.prefilled, prefill: full }).answers).toEqual(opened.answers);
    for (const typed of [{}, { eventDate: "" }, { eventDate: " " }] as Answers[]) {
      expect(openingAnswers({ ...left(typed), prefill: full }).answers, JSON.stringify(typed)).toEqual(full);
    }
    // One a full form showed before it isn't blank there, so it still follows
    // the project.
    const before = { saved: { ...couple, eventDate: JUNE_12 }, prefilled: withBlanks(FORM, full) };
    expect(openingAnswers({ ...before, prefill: { ...full, eventDate: JULY_10 } }).answers).toEqual({ ...couple, eventDate: JULY_10 });
  });

  test("one choice reads the same as text and as a list of one", () => {
    const opened = openingAnswers({
      saved: { purpose: [] },
      prefilled: { purpose: "Other" },
      prefill: { purpose: ["Other"] },
    });
    expect(opened.answers).toEqual({ purpose: [] });
  });

  // The inquiry opens by the same rules, and is opened on a phone from an ad
  // or a search: nothing it loads may bring every questionnaire along.
  test("the inquiry form loads none of the questionnaires for them", () => {
    const root = join(__dirname, "../..");
    const fileOf = (from: string, name: string) => {
      const at = name.startsWith("@/") ? join(root, "src", name.slice(2)) : name.startsWith(".") ? resolve(dirname(from), name) : "";
      return [".ts", ".tsx", "/index.ts", "/index.tsx", ""].map((end) => at + end).find((f) => /\.tsx?$/.test(f) && existsSync(f));
    };
    // Every file it loads, and what loads each. An import of types alone is
    // gone once compiled.
    const loads = new Map<string, string>();
    const load = (path: string, by: string) => {
      if (loads.has(path)) return;
      loads.set(path, by);
      const { outputText } = ts.transpileModule(readFileSync(path, "utf8"), {
        fileName: path,
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.Preserve },
      });
      for (const [, name] of outputText.matchAll(/(?:\bfrom|\bimport|\bimport\()\s*"([^"]+)"/g)) {
        const next = fileOf(path, name);
        if (next) load(next, relative(root, path));
      }
    };
    load(join(root, "src/components/forms/InquiryForm.tsx"), "");
    const loaded = Object.fromEntries([...loads].map(([path, by]) => [relative(root, path), by]));
    expect(loaded).toHaveProperty(["src/components/forms/opening-answers.ts"]);
    expect(Object.entries(loaded).filter(([path]) => /questionnaire/.test(path))).toEqual([]);
  });

  test("opening twice in a row changes nothing the second time", () => {
    const prefill = { eventDate: JULY_10, partnerFullName: "Sam Lane" };
    const once = openingAnswers({
      saved: { eventDate: JUNE_14, partnerFullName: "" },
      prefilled: { eventDate: JUNE_12, partnerFullName: "Sam Lane" },
      prefill,
    });
    expect(once.answers).toEqual({ eventDate: JULY_10, partnerFullName: "" });
    expect(openingAnswers({ saved: once.answers, prefilled: once.prefilled, prefill })).toEqual(once);
  });

  test("a saved choice the form no longer offers is asked again, and what followed from it is kept", () => {
    const headshots = getQuestionnaire("corporate-headshots")!;
    const field = headshots.sections.flatMap((s) => s.fields).find((f) => f.id === "sessionType")!;
    const team = field.options!.find((o) => o.startsWith("Team Bundle"))!;
    const saved: Answers = { fullName: "Sam Lane", sessionType: `${team}, reworded since`, teamSize: "8" };
    expect(offeredAnswers(saved, headshots)).toEqual({ fullName: "Sam Lane", teamSize: "8" });
    // One still offered stays, and so do a blank and an answer to no field.
    const kept: Answers = { sessionType: team, locationType: "", somethingElse: "Yes" };
    expect(offeredAnswers(kept, headshots)).toEqual(kept);
  });

  test("a reworded entry leaves a list of ticked boxes, and the rest stay", () => {
    const weddings = getQuestionnaire("weddings")!;
    const field = weddings.sections.flatMap((s) => s.fields).find((f) => f.id === "firstLook")!;
    expect(field.type).toBe("checkbox");
    const [first] = field.options!;
    expect(offeredAnswers({ firstLook: [`${first}, reworded since`, first] }, weddings)).toEqual({ firstLook: [first] });
    expect(offeredAnswers({ firstLook: [`${first}, reworded since`] }, weddings)).toEqual({});
    expect(offeredAnswers({ firstLook: [first] }, weddings)).toEqual({ firstLook: [first] });
  });
});

test.describe("whether a draft still counts", () => {
  const JUNE_3 = "2027-06-03T15:00:00.000Z";

  test("on a project with no answers, or a form with no project's word, always", () => {
    expect(draftStands(JUNE_3, undefined)).toBe(true);
    expect(draftStands(null, undefined)).toBe(true);
  });

  test("once answers exist, only one changed since they came", () => {
    expect(draftStands("2027-06-03T15:00:01.000Z", { at: JUNE_3 })).toBe(true);
    expect(draftStands("2027-06-03T14:59:59.000Z", { at: JUNE_3 })).toBe(false);
    // The store writes its own time zone.
    expect(draftStands("2027-06-03T14:59:59.000Z", { at: "2027-06-03T15:00:00+00:00" })).toBe(false);
  });

  test("one with no time, or one that can't be read, doesn't, whether or not the answers' time was kept", () => {
    for (const at of [null, undefined, "", "yesterday"]) {
      expect(draftStands(at, { at: JUNE_3 })).toBe(false);
      expect(draftStands(at, {})).toBe(false);
    }
    expect(draftStands(JUNE_3, {})).toBe(true);
  });
});

test.describe("what a signed-in form keeps", () => {
  test("nothing while nothing changed, the same boxes ticked in another order included", () => {
    expect(changesFrom(FORM, opened(STORED), { ...STORED })).toEqual({});
    expect(changesFrom(FORM, opened(STORED), { ...STORED, looks: ["City", "Park"], hp_company: "x" })).toEqual({});
  });

  test("only the questions changed, and none of an earlier answer's own words", () => {
    const state = {
      ...STORED,
      vibe: "Bold",
      looks: ["City", "Studio"],
      photos: files("b.jpg", "new.jpg"),
      notes: "Grandpa walks slowly, so keep it near the gate.",
      petNames: "",
    };
    const kept = JSON.stringify(changesFrom(FORM, opened(STORED), state));
    expect(Object.keys(JSON.parse(kept)).sort()).toEqual(["looks", "notes", "petNames", "photos", "vibe"]);
    for (const theirs of ["Bold", "Studio", "new.jpg", "Grandpa", "gate."]) expect(kept).toContain(theirs);
    for (const earlier of ["Soft", "Park", "City", "a.jpg", "b.jpg", "Grandma", "walks", "car.", "Biscuit", "Sam", "Mill"]) {
      expect(kept, earlier).not.toContain(earlier);
    }
    expect(reopened(STORED, state)).toEqual(state);
  });

  test("a cleared answer is a change: text, a choice, every box and every file", () => {
    const cleared = { notes: "", pets: "", looks: [], photos: files() };
    expect(reopened(STORED, { ...STORED, ...cleared })).toEqual({ ...STORED, ...cleared });
  });

  test("each change goes over the answer it replaced, and the rest are read fresh", () => {
    const state = { ...STORED, vibe: "Bold", notes: "Bring the stroller." };
    const now = { ...STORED, pets: "No", eventDate: "2027-06-20" };
    expect(reopened(STORED, state, now)).toEqual({ ...now, vibe: "Bold", notes: "Bring the stroller." });
  });

  test("where the answer it replaced has changed since, the newer one shows", () => {
    const state = { ...STORED, vibe: "Bold", notes: "", looks: ["Park"] };
    const now = { ...STORED, vibe: "Open to ideas", looks: ["Park", "Studio"] };
    expect(reopened(STORED, state, now)).toEqual({ ...now, notes: "" });
    // Cleared by someone else, or answered where there was nothing.
    expect(reopened(STORED, state, { ...STORED, vibe: "" }).vibe).toBe("");
    expect(reopened(HERS, { ...HERS, notes: "Mine" }, STORED).notes).toBe(STORED.notes);
  });

  test("the same earlier answer in another order is still the one it replaced", () => {
    const state = { ...STORED, looks: ["City", "Studio"], photos: files("b.jpg", "c.jpg") };
    const now = { ...STORED, looks: ["City", "Park"], photos: files("b.jpg", "a.jpg") };
    expect(reopened(STORED, state, now)).toMatchObject({ looks: state.looks, photos: state.photos });
  });

  test("a choice the form no longer offers leaves the earlier answer, never a blank", () => {
    const changes = reread(changesFrom(FORM, opened(STORED), { ...STORED, vibe: "Moody" }));
    expect(withChanges(FORM, opened(STORED), changes)).toEqual(STORED);
  });

  test("the detail beside how they found Julian goes with the answer it belongs to", () => {
    const state = { ...STORED, referral: "vendor", referralOther: "A planner" };
    expect(reopened(STORED, state)).toEqual(state);
    const now = { ...STORED, referral: "other" };
    expect(reopened(STORED, state, now)).toEqual(now);
  });

  test("a hidden follow-up keeps what was typed there, and what the address gave can be cleared", () => {
    const state = { ...STORED, pets: "No", petNames: "Biscuit and Mochi" };
    expect(reopened(STORED, state)).toEqual(state);
    const given = { ...HERS, notes: "Carried here" };
    const changes = changesFrom(FORM, { base: HERS, given }, { ...given, notes: "" });
    expect(withChanges(FORM, { base: HERS, given }, reread(changes)).notes).toBe("");
    // Typed over, it stays on a visit whose address carries nothing.
    const typed = reread(changesFrom(FORM, { base: HERS, given }, { ...given, notes: "Mine" }));
    expect(withChanges(FORM, opened(HERS), typed).notes).toBe("Mine");
  });

  test("anything else found under the key changes nothing", () => {
    for (const odd of [null, [], "x", { vibe: null }, { vibe: { now: ["Bold"] } }, { vibe: { was: 1, now: "Bold" } }]) {
      expect(withChanges(FORM, opened(STORED), odd as unknown as Changes)).toEqual(STORED);
    }
  });

  test("a booking's session's package is no change of theirs", () => {
    expect(changesFrom(FORM, { base: STORED, given: { ...STORED, package: "Mini" } }, { ...STORED, package: "Mini" })).toEqual({});
  });
});

test.describe("a draft from the emailed link, opened signed in", () => {
  // The link's form opens with the project's details alone.
  const join = (typed: Answers, answers = STORED, details = HERS) =>
    withDraft(FORM, answers, { saved: { ...HERS, ...typed }, prefilled: HERS }, { details });

  test("what they changed there joins their answers, and nothing else moves", () => {
    expect(join({})).toEqual(STORED);
    expect(join({ vibe: "Bold", notes: "" })).toEqual({ ...STORED, vibe: "Bold" });
    expect(join({ looks: ["Studio"], photos: files("c.jpg") })).toEqual({
      ...STORED,
      looks: ["Park", "City", "Studio"],
      photos: files("a.jpg", "b.jpg", "c.jpg"),
    });
  });

  test("a detail left as it was follows the project, and one they changed is theirs", () => {
    const details = { ...HERS, eventDate: "2027-06-20" };
    const answers = { ...STORED, ...details };
    expect(join({}, answers, details)).toEqual(answers);
    expect(join({ fullName: "Samantha Lane", email: "" }, answers, details)).toEqual({ ...answers, fullName: "Samantha Lane" });
  });

  test("one from a form that opened short brings the date they typed there, and a date left blank there brings nothing", () => {
    const couple: Answers = { fullName: HERS.fullName, email: HERS.email };
    const short = (typed: Answers) =>
      withDraft(FORM, STORED, { saved: { ...couple, ...typed }, prefilled: withBlanks(FORM, couple) }, { details: HERS });
    expect(short({ eventDate: "2027-06-20" })).toEqual({ ...STORED, eventDate: "2027-06-20" });
    expect(short({ eventDate: "" })).toEqual(STORED);
    expect(short({})).toEqual(STORED);
  });

  test("a follow-up its answers hide keeps the earlier one, so nothing is cleared by turning back", () => {
    const joined = join({ pets: "No" });
    expect(joined).toEqual({ ...STORED, pets: "No" });
    expect(postedAnswers(FORM, joined)).not.toHaveProperty("petNames");
  });

  test("another way they found Julian leaves the last one's detail behind", () => {
    expect(join({ referral: "instagram" })).toEqual({ ...STORED, referral: "instagram", referralOther: "" });
    expect(join({ referral: "vendor", referralOther: "A planner" })).toMatchObject({ referralOther: "A planner" });
  });

  test("it lands as a send from the link would, and is kept as their changes", () => {
    const typed = { ...HERS, vibe: "Bold", looks: ["Studio"], pets: "No" };
    const kept = keptOpen(FORM, STORED, HERS);
    const sent = { answers: postedAnswers(FORM, typed, kept), changed: changedAnswers(FORM, HERS, typed, kept) };
    const fromLink = mergeAnswers(FORM, STORED, sent, HERS).saved;
    const joined = reopened(STORED, join(typed));
    const own = { answers: postedAnswers(FORM, joined), changed: changedAnswers(FORM, STORED, joined), opened: Object.keys(STORED) };
    expect(mergeAnswers(FORM, STORED, own, HERS).saved).toEqual(fromLink);
  });
});

test.describe("what goes out", () => {
  test("the questions the form shows that have an answer, and the detail while its source asks for one", () => {
    expect(postedAnswers(FORM, STORED)).toEqual(STORED);
    expect(postedAnswers(FORM, { ...STORED, pets: "No", notes: "", photos: files(), referral: "instagram" })).toEqual({
      ...HERS,
      vibe: "Soft",
      pets: "No",
      looks: ["Park", "City"],
      referral: "instagram",
    });
  });

  test("a question changed in a send that may have arrived still counts once its answer is put back, while the form shows it", () => {
    const sent = { ...STORED, vibe: "Bold", pets: "No", referral: "vendor", referralOther: "A planner" };
    const said = changesToSend(FORM, STORED, sent);
    expect(said).toEqual(changedAnswers(FORM, STORED, sent));
    expect(said).toEqual(["vibe", "pets", "referral", "referralOther"]);
    expect(changesToSend(FORM, STORED, STORED)).toEqual([]);
    expect(changesToSend(FORM, STORED, STORED, undefined, said)).toEqual(said);
    // Said once each, with what changed since.
    expect(changesToSend(FORM, STORED, { ...STORED, vibe: "Bold", notes: "" }, undefined, ["vibe"])).toEqual(["vibe", "notes"]);
    // A follow-up hidden again decides nothing.
    expect(changesToSend(FORM, STORED, { ...STORED, pets: "No" }, undefined, ["petNames"])).toEqual(["pets"]);
  });

  test("put back after a send that did arrive, an answer changes the project's again, one that was blank included", () => {
    const base: Answers = { ...STORED, notes: "" };
    const first = { ...base, vibe: "Bold", notes: "Bring the stroller." };
    const said = changesToSend(FORM, base, first);
    const opened = Object.keys(base).filter((id) => id !== "notes");
    const arrived = mergeAnswers(FORM, base, { answers: postedAnswers(FORM, first), changed: said, opened }, HERS).saved;
    expect(arrived).toMatchObject({ vibe: "Bold", notes: "Bring the stroller." });
    const again = (unsure: string[]) =>
      mergeAnswers(
        FORM,
        arrived,
        {
          answers: postedAnswers(FORM, base),
          changed: changesToSend(FORM, base, base, undefined, unsure),
          opened: [...opened, ...unsure],
        },
        HERS,
      );
    expect(again(said).changes).toEqual([
      { id: "vibe", was: "Bold", now: "Soft" },
      { id: "notes", was: "Bring the stroller." },
    ]);
    // Without it the send would say nothing changed, and the project would
    // keep what they took back.
    expect(again([]).changes).toEqual([]);
  });

  test("with the project unread, a draft's value nobody touched never replaces the project's own", () => {
    // The link's form opened on June 14, and its visitor changed the vibe.
    // The project's date moved, and couldn't be read on the next visit.
    const draft = { saved: { ...HERS, vibe: "Bold" }, prefilled: HERS };
    const { answers, prefilled } = openingAnswers({ ...draft, prefill: {} });
    const changed = changesToSend(FORM, prefilled, answers);
    expect(changed).toEqual(["vibe"]);
    const moved = { ...HERS, eventDate: "2027-06-20" };
    const merged = mergeAnswers(FORM, { ...STORED, ...moved }, { answers: postedAnswers(FORM, answers), changed }, moved);
    expect(merged.counted).toEqual(["vibe"]);
    expect(merged.saved).toMatchObject({ eventDate: "2027-06-20", vibe: "Bold" });
    // One they did change is theirs.
    expect(changesToSend(FORM, prefilled, { ...answers, eventDate: "2027-07-10" })).toEqual(["eventDate", "vibe"]);
  });

  test("the plan's preview and download leave out files from another form, and the send keeps them", () => {
    const at = (folder: string, name: string) => ({
      url: `https://e2estore.private.blob.vercel-storage.com/questionnaires/${folder}/1-${name}`,
      name,
      size: 1,
    });
    const [theirs, mine] = [at("weddings", "old.jpg"), at("portraiture", "new.jpg")];
    const rest = Object.fromEntries(Object.entries(STORED).filter(([id]) => id !== "photos"));
    const answers = { ...rest, photos: JSON.stringify([theirs, mine]) };
    expect(planAnswers(FORM, answers)).toEqual({ ...answers, photos: JSON.stringify([mine]) });
    expect(planAnswers(FORM, { ...answers, photos: JSON.stringify([mine]) })).toEqual({ ...answers, photos: JSON.stringify([mine]) });
    expect(planAnswers(FORM, { ...answers, photos: JSON.stringify([theirs]) })).toEqual(rest);
    expect(planAnswers(FORM, rest)).toEqual(rest);
    expect(postedAnswers(FORM, answers)).toEqual(answers);
  });

  test("the same answers go under the same send with the changes it said, and a hidden send keeps no answer", () => {
    const first = sendFor(null, STORED, { changed: ["vibe"], hidden: true });
    expect(JSON.stringify(first)).not.toMatch(/Soft|Biscuit|Sam|Mill/);
    // Read again after a reload whose form found nothing changed.
    expect(sendFor(reread(first), { ...STORED }, { changed: [], hidden: true })).toEqual(first);
    const edited = sendFor(first, { ...STORED, vibe: "Bold" }, { changed: ["vibe"], hidden: true });
    expect(edited.id).not.toBe(first.id);
    // The same answers, one of them put back after someone else changed it:
    // another send, which says so.
    const back = sendFor(first, { ...STORED }, { changed: ["vibe", "notes"], hidden: true });
    expect(back.id).not.toBe(first.id);
    expect(back.changed).toEqual(["vibe", "notes"]);
    // One kept by a form that said nothing of changes is still the same send.
    const older = sendFor(null, HERS);
    expect(sendFor(older, { ...HERS }, { changed: ["fullName"] })).toEqual(older);
    // A form with no project says nothing of changes, and keeps its text.
    expect(sendFor(null, HERS)).toEqual({ id: expect.any(String), of: JSON.stringify(HERS) });
  });

  test("a fingerprint is short, the same for the same text, and another for any other", () => {
    const texts = Array.from({ length: 5_000 }, (_, i) => `answer ${i}`);
    const prints = texts.map(fingerprint);
    expect(new Set(prints).size).toBe(texts.length);
    expect(Math.max(...prints.map((p) => p.length))).toBeLessThanOrEqual(11);
    expect(fingerprint("answer 7")).toBe(prints[7]);
  });
});

// A question as its form draws it (FieldRenderer). Pressing Clear, and where
// the focus goes: earlier-answers.spec.ts.
test.describe("a question on the page", () => {
  const drawn = async (props: { field: Partial<Field>; value?: Answers[string]; clearable?: boolean }) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--import", "tsx", "tests/e2e/support/render-question.tsx", JSON.stringify(props)],
      { timeout: 60_000 },
    );
    return stdout;
  };
  const question = (type: Field["type"], required = true) => ({ id: "q", label: "Which one?", type, required, options: ["Soft", "Bold"] });

  test("one that must be answered says so to a screen reader, and one that needn't doesn't", async () => {
    const box = /<input[^>]* aria-required="true"/;
    const says: Partial<Record<Field["type"], RegExp>> = {
      text: box,
      email: box,
      tel: box,
      number: box,
      date: box,
      time: box,
      textarea: /<textarea[^>]* aria-required="true"/,
      select: /<select[^>]* aria-required="true"/,
      radio: /<div role="radiogroup"[^>]* aria-required="true"/,
    };
    for (const [type, words] of Object.entries(says) as [Field["type"], RegExp][]) {
      expect(await drawn({ field: question(type) }), type).toMatch(words);
      expect(await drawn({ field: question(type, false) }), type).not.toContain("aria-required");
    }
    // Neither a group of boxes nor a file input can say it itself.
    for (const type of ["checkbox", "file"] as const) {
      const html = await drawn({ field: question(type) });
      expect(html, type).toMatch(/<label id="q-label"[^>]*>Which one\?<span class="sr-only"> \(required\)<\/span>/);
      expect(html, type).not.toContain("aria-required");
      expect(await drawn({ field: question(type, false) }), type).not.toContain("(required)");
    }
  });

  test("a single choice offers Clear once one is picked, where a dropdown can be cleared", async () => {
    const field = question("radio");
    const picked = await drawn({ field, value: "Soft", clearable: true });
    expect(picked).toMatch(/<button[^>]* aria-label="Clear: Which one\?"[^>]*>Clear<\/button>/);
    for (const none of [{ value: "", clearable: true }, { clearable: true }, { value: "Soft" }]) {
      expect(await drawn({ field, ...none })).not.toContain("<button");
    }
  });
});

// Every real form, with made-up earlier answers and made-up edits.
test.describe("on every form, whatever is changed", () => {
  // The same picks on every run.
  function picker(seed: number) {
    let state = seed;
    const next = () => (state = (state * 1664525 + 1013904223) % 4294967296) / 4294967296;
    return { chance: (p: number) => next() < p, of: <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)] };
  }
  type Picker = ReturnType<typeof picker>;
  const madeUp = (f: Field, slug: string, r: Picker, whose: string): Answers[string] => {
    if (f.type === "package") return r.of(resolvePackageOptions(slug));
    if (f.type === "checkbox") return (f.options ?? []).filter(() => r.chance(0.4));
    if (f.type === "file") return files(...["a", "b", "c"].filter(() => r.chance(0.5)).map((n) => `${whose}-${n}.jpg`));
    if (f.options) return r.of(f.options);
    return Array.from({ length: 4 }, () => `${whose}${r.of(["One", "Two", "Three"])}`).join(" ");
  };

  for (const q of listQuestionnaires()) {
    test(`${q.slug}: a reload brings back every change, posts the same, and the browser holds no earlier answer`, () => {
      const r = picker(q.slug.length * 6151 + 3);
      const fields = q.sections.flatMap((s) => s.fields);
      for (let round = 0; round < 40; round++) {
        const stored: Answers = {};
        for (const f of fields) if (r.chance(0.8)) stored[f.id] = madeUp(f, q.slug, r, "earlier");
        const base = earlierAnswers(q, stored, {});
        const state = { ...base };
        for (let i = 0; i < 8; i++) {
          const f = r.of(fields);
          const was = state[f.id];
          if (r.chance(0.25)) state[f.id] = f.type === "checkbox" ? [] : "";
          // An edit of the text that's there, a word at a time.
          else if (!f.options && f.type !== "file" && f.type !== "package" && typeof was === "string") {
            state[f.id] = was.split(" ").map((w) => (r.chance(0.5) ? w : "typed")).join(" ");
          } else state[f.id] = madeUp(f, q.slug, r, "typed");
        }
        const kept = JSON.stringify(changesFrom(q, opened(base), state));
        expect(kept).not.toContain("earlier");
        const back = withChanges(q, opened(base), JSON.parse(kept));
        for (const f of fields) expect(sameAnswer(f.id, back[f.id], state[f.id], f.type), f.id).toBe(true);
        expect(changedAnswers(q, base, back)).toEqual(changedAnswers(q, base, state));
      }
    });
  }
});

test("only what the visitor changed goes on to another form, never an earlier answer they put back", () => {
  const base = { vibe: "Soft", notes: "Theirs", looks: ["Park", "City"] };
  const posted = { ...base, vibe: "Bold", looks: ["City", "Park"], venueName: "The Mill" };
  expect(answersToShare(base, posted, ["vibe", "looks", "notes", "venueName"])).toEqual({
    vibe: "Bold",
    venueName: "The Mill",
  });
  expect(answersToShare(base, posted)).toEqual({});
});
