import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import { openingAnswers } from "../../src/components/forms/opening-answers";
import { changesFrom, offeredDraft, postedAnswers, withChanges, withDraft } from "../../src/components/forms/questionnaire/saved-answers";
import {
  changedAnswers,
  differingAnswers,
  earlierAnswers,
  firstUnanswered,
  keptOpen,
  leftOfHeld,
  mergeAnswers,
  offeredAnswers,
  shownSections,
  type Answers,
} from "../../src/lib/questionnaire-merge";
import {
  QUESTIONNAIRE_SLUGS,
  conditionsOf,
  evaluateShowIf,
  getQuestionnaire,
  resolvePackageOptions,
  type Field,
  type Questionnaire,
  type ShowIf,
} from "../../src/lib/questionnaires";
import type { Boxes } from "./support/films-boxes";
import type { MadeUp, ReadOuts } from "./support/read-made-up";
import { runScript } from "./support/run-script";

// The rules that show and hide a questionnaire's questions, which the page, the
// submit's check, the merge and the read-outs share (shownSections in
// src/lib/questionnaire-merge.ts): what they may name, rules that need two
// things at once, and an answer saved in words its choice no longer has. No
// browser, no server, no store.

const shown = (q: Questionnaire, answers: Answers, kept?: Parameters<typeof shownSections>[2]) =>
  shownSections(q, answers, kept).flatMap((s) => s.fields.map((f) => f.id));

// ── The forms' own rules ──

test.describe("what a form's rules name", () => {
  // Every condition on a form, with what it opens and the questions before it.
  const conditions = QUESTIONNAIRE_SLUGS.flatMap((slug) => {
    const { sections } = getQuestionnaire(slug)!;
    const before: Field[] = [];
    return sections.flatMap((s) => {
      const earlier = [...before];
      const found = conditionsOf(s.showIf).map((clause) => ({ slug, opens: s.title, clause, earlier }));
      for (const f of s.fields) {
        found.push(...conditionsOf(f.showIf).map((clause) => ({ slug, opens: f.id, clause, earlier: [...before] })));
        before.push(f);
      }
      return found;
    });
  });
  const wordsIn = ({ equals, equalsAny, notEquals, notEqualsAny }: (typeof conditions)[number]["clause"]) =>
    [equals, notEquals, ...(equalsAny ?? []), ...(notEqualsAny ?? [])].filter((v) => v !== undefined);

  test("every package a rule names is one that service sells", () => {
    const onPackage = conditions.filter(({ clause }) => clause.id === "package");
    expect(onPackage.length).toBeGreaterThan(20);
    for (const { slug, opens, clause } of onPackage) {
      const sold = resolvePackageOptions(slug);
      expect(wordsIn(clause).filter((name) => !sold.includes(name)), `${slug}: ${opens}`).toEqual([]);
    }
  });

  test("every other answer a rule names is one its question offers, asked before what it opens", () => {
    for (const { slug, opens, clause, earlier } of conditions) {
      const decider = earlier.find((f) => f.id === clause.id);
      expect(decider, `${slug}: ${opens} waits on ${clause.id}`).toBeDefined();
      expect(wordsIn(clause).length, `${slug}: ${opens}`).toBeGreaterThan(0);
      expect(wordsIn(clause).filter((v) => !decider!.options?.includes(v)), `${slug}: ${opens}`).toEqual([]);
    }
  });

  test("the packages the couples' plans go by are ones their services sell", () => {
    const named = (file: string, rule: RegExp) =>
      [...readFileSync(`src/lib/pdf/${file}.tsx`, "utf8").matchAll(rule)].flatMap((m) => [...m[1].matchAll(/"([^"]+)"/g)].map((q) => q[1]));
    const mini = named("wedding-day-plan", /"package"\) === ("[^"]+")/g);
    const films = named("wedding-films-plan", /Tiers = \[([^\]]+)\]/g);
    expect([mini.length, films.length]).toEqual([1, 5]);
    expect(mini.filter((name) => !resolvePackageOptions("weddings").includes(name))).toEqual([]);
    expect(films.filter((name) => !resolvePackageOptions("wedding-films").includes(name))).toEqual([]);
  });

  test("a choice's earlier words lead to one the question offers, and are none of its own, and a package never has any", () => {
    for (const slug of QUESTIONNAIRE_SLUGS) {
      for (const f of getQuestionnaire(slug)!.sections.flatMap((s) => s.fields)) {
        if (f.type === "package") expect(f.reworded, `${slug}: a renamed package is asked again`).toBeUndefined();
        for (const [was, now] of Object.entries(f.reworded ?? {})) {
          expect(f.options, `${slug}: ${f.id}: ${was}`).toContain(now);
          expect(f.options, `${slug}: ${f.id}`).not.toContain(was);
        }
      }
    }
  });
});

// ── Two things at once ──

const PAGES = { id: "album", equals: "Yes" };
const LARGE = { id: "size", equalsAny: ["Large", "Largest"] };
const formOf = (...fields: (Pick<Field, "id" | "type"> & Partial<Field>)[]) =>
  ({
    slug: "portraiture",
    title: "Made up",
    intro: "",
    estimatedMinutes: 1,
    sections: [{ title: "Made up", fields: fields.map((f) => ({ label: f.id, ...f })) }],
  }) as Questionnaire;
// An album, its size, and a cover to pick only for a large one; and what
// follows from the cover.
const ALBUM = formOf(
  { id: "fullName", type: "text", required: true },
  { id: "album", type: "radio", options: ["Yes", "No"] },
  { id: "size", type: "radio", options: ["Small", "Large", "Largest"], showIf: PAGES },
  { id: "cover", type: "radio", options: ["Linen", "Leather"], required: true, showIf: { all: [PAGES, LARGE] } },
  { id: "leather", type: "text", required: true, showIf: { id: "cover", equals: "Leather" } },
);
const FULL: Answers = { fullName: "Sam Lane", album: "Yes", size: "Large", cover: "Leather", leather: "Brown" };

test.describe("a rule that needs two things at once", () => {
  test("holds only when both do, each read as it would be alone", () => {
    const both: ShowIf = { all: [PAGES, LARGE] };
    expect(evaluateShowIf(both, { album: "Yes", size: "Largest" })).toBe(true);
    for (const one of [{}, { album: "Yes" }, { size: "Large" }, { album: "No", size: "Large" }, { album: "Yes", size: "Small" }]) {
      expect(evaluateShowIf(both, one), JSON.stringify(one)).toBe(false);
    }
    // One that only rules something out still holds while nothing is picked.
    const not: ShowIf = { all: [PAGES, { id: "package", notEquals: "Mini" }] };
    expect([{ album: "Yes" }, { album: "Yes", package: "Mini" }, { package: "Gold" }].map((a) => evaluateShowIf(not, a))).toEqual([true, false, false]);
    expect(evaluateShowIf({ all: [] }, {})).toBe(true);
    expect(evaluateShowIf(undefined, {})).toBe(true);
  });

  test("a section can have one too", () => {
    const q = { ...ALBUM, sections: [ALBUM.sections[0], { title: "Large", showIf: { all: [PAGES, LARGE] }, fields: [{ id: "x", label: "X", type: "text" as const }] }] };
    expect(shown(q, { album: "Yes", size: "Large" })).toContain("x");
    expect(shown(q, { album: "Yes", size: "Small" })).not.toContain("x");
  });

  test("what follows goes with it, and what follows from that, on the page and in the submit's check", () => {
    expect(shown(ALBUM, FULL)).toEqual(["fullName", "album", "size", "cover", "leather"]);
    // The size still says large behind the no, and decides nothing.
    const changed = { ...FULL, album: "No" };
    expect(shown(ALBUM, changed)).toEqual(["fullName", "album"]);
    expect(postedAnswers(ALBUM, changed)).toEqual({ fullName: "Sam Lane", album: "No" });
    expect(firstUnanswered(ALBUM, { ...changed, leather: "" })).toBeNull();
    expect(firstUnanswered(ALBUM, { ...FULL, leather: "" })?.field.id).toBe("leather");
    expect(firstUnanswered(ALBUM, { fullName: "Sam Lane", album: "Yes", size: "Large" })?.field.id).toBe("cover");
    expect(firstUnanswered(ALBUM, { fullName: "Sam Lane", album: "Yes", size: "Small" })).toBeNull();
  });

  test("a follow-up never outlives the question that opened it, however long the chain", () => {
    const ids = ["one", "two", "three", "four", "five", "six"];
    const chain = formOf(
      ...ids.map((id, i) => ({
        id,
        type: "radio" as const,
        required: true,
        options: ["Yes", "No"],
        ...(i ? { showIf: { id: ids[i - 1], equals: "Yes" } } : {}),
      })),
    );
    const yes = Object.fromEntries(ids.map((id) => [id, "Yes"]));
    expect(shown(chain, yes)).toEqual(ids);
    expect(shown(chain, { ...yes, one: "No" })).toEqual(["one"]);
    expect(shown(chain, { ...yes, three: "No" })).toEqual(["one", "two", "three"]);
    // Nor is anything behind it asked for.
    expect(firstUnanswered(chain, { one: "No", four: "Yes" })).toBeNull();
    expect(mergeAnswers(chain, yes, { answers: { one: "No" }, changed: ["one"] }).saved).toEqual({ one: "No" });
  });

  test("joining a project's answers, either one changing takes away what they opened", () => {
    const send = (edit: Answers) => mergeAnswers(ALBUM, FULL, { answers: edit, changed: Object.keys(edit) });
    expect(send({ size: "Small" }).saved).toEqual({ fullName: "Sam Lane", album: "Yes", size: "Small" });
    expect(send({ album: "No" }).saved).toEqual({ fullName: "Sam Lane", album: "No" });
    expect(send({ size: "Largest" }).saved).toEqual({ ...FULL, size: "Largest" });
    // One accepted by Julian stays saved, and is left out of what a plan reads.
    const accepted = mergeAnswers(ALBUM, FULL, { answers: { size: "Small" }, changed: ["size"], keepsHidden: true });
    expect(accepted.saved).toEqual({ ...FULL, size: "Small" });
    expect(accepted.read).toEqual({ fullName: "Sam Lane", album: "Yes", size: "Small" });
  });

  test("the emailed link's form is told which half holds, never an answer, and the visitor can answer the other", () => {
    const small = keptOpen(ALBUM, { ...FULL, size: "Small" }, {});
    expect(small).toEqual({ answered: ["fullName", "cover", "leather"], sections: [], fields: ["size", "cover#1", "leather"] });
    expect(shown(ALBUM, {}, small)).toEqual(["fullName", "album", "size"]);
    expect(shown(ALBUM, { size: "Large" }, small)).toContain("cover");
    expect(shown(ALBUM, { size: "Large", album: "No" }, small)).toEqual(["fullName", "album"]);
    const large = keptOpen(ALBUM, FULL, {});
    expect(large.fields).toEqual(["size", "cover#1", "cover#2", "leather"]);
    expect(shown(ALBUM, {}, large)).toEqual(["fullName", "album", "size", "cover", "leather"]);
    expect(shown(ALBUM, { size: "Small" }, large)).not.toContain("cover");
  });
});

// ── A choice in its earlier words ──

const WAS = "Studio only";
const NOW = "A rented studio (an add-on)";
// The same form before its choices changed, and since: its rules name today's.
const REWORDED = { place: { [WAS]: NOW, "Out of doors": "Outdoors" }, looks: { "Formal wear": "Formal" } };
const formWith = (words: boolean) =>
  formOf(
    { id: "fullName", type: "text", required: true },
    { id: "place", type: "radio", required: true, options: words ? [NOW, "Outdoors"] : [WAS, "Out of doors"], ...(words ? { reworded: REWORDED.place } : {}) },
    { id: "lights", type: "text", required: true, showIf: { id: "place", equals: words ? NOW : WAS } },
    { id: "looks", type: "checkbox", options: words ? ["Formal", "Casual"] : ["Formal wear", "Casual"], ...(words ? { reworded: REWORDED.looks } : {}) },
    { id: "gown", type: "text", showIf: { all: [{ id: "looks", equals: words ? "Formal" : "Formal wear" }, { id: "place", notEquals: words ? "Outdoors" : "Out of doors" }] } },
  );
const [BEFORE, SINCE] = [formWith(false), formWith(true)];
const OLD: Answers = { fullName: "Sam Lane", place: WAS, lights: "Soft", looks: ["Formal wear", "Casual"], gown: "Long" };

test.describe("an answer saved in words its choice no longer has", () => {
  test("ticks the choice, opens what follows from it, and counts as answered", async () => {
    expect(shown(SINCE, OLD)).toEqual(shown(BEFORE, OLD));
    expect(shown(SINCE, OLD)).toEqual(["fullName", "place", "lights", "looks", "gown"]);
    expect(firstUnanswered(SINCE, OLD)).toBeNull();
    const opened = earlierAnswers(SINCE, OLD, {});
    expect(opened).toEqual({ ...OLD, place: NOW, looks: ["Formal", "Casual"] });
    // The emailed link is told the same of it as of one in today's words.
    expect(keptOpen(SINCE, OLD, {})).toEqual(keptOpen(SINCE, opened, {}));
    // A choice that has gone for good is still asked again.
    expect(offeredAnswers({ place: "On a boat" }, SINCE)).toEqual({});

    // As the form draws it.
    const drawn = async (id: string) => {
      const field = SINCE.sections[0].fields.find((f) => f.id === id);
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ["--import", "tsx", "tests/e2e/support/render-question.tsx", JSON.stringify({ field, value: opened[id] })],
        { timeout: 60_000 },
      );
      return [...stdout.matchAll(/<input[^>]*type="(?:radio|checkbox)"[^>]*>/g)].map((m) => / checked=""/.test(m[0]));
    };
    expect(await drawn("place")).toEqual([true, false]);
    expect(await drawn("looks")).toEqual([true, true]);
  });

  test("a draft the browser kept from before opens on it, with what was typed over a prefilled one", () => {
    const draft = { saved: { place: "Out of doors", looks: ["Formal wear"] }, prefilled: { place: WAS } };
    const { answers } = openingAnswers({ ...offeredDraft(SINCE, draft), prefill: { place: NOW } });
    expect(answers).toEqual({ place: "Outdoors", looks: ["Formal"] });
    const joined = withDraft(SINCE, earlierAnswers(SINCE, OLD, {}), draft, { details: {} });
    expect(joined.place).toBe("Outdoors");

    // One kept over an earlier answer in the old words isn't put back by guess:
    // the project's answer shows, in today's.
    const base = earlierAnswers(BEFORE, OLD, {});
    const kept = changesFrom(BEFORE, { base, given: base }, { ...base, looks: ["Casual"], lights: "Hard" });
    const now = earlierAnswers(SINCE, OLD, {});
    expect(withChanges(SINCE, { base: now, given: now }, kept)).toEqual({ ...now, lights: "Hard" });
  });

  test("left alone, or picked again, it's no change, and it keeps the words it was picked in", () => {
    const base = earlierAnswers(SINCE, OLD, {});
    expect(changedAnswers(SINCE, base, base)).toEqual([]);
    // Signed in, with another answer changed.
    const now = { ...base, gown: "Short" };
    const sent = { answers: postedAnswers(SINCE, now), changed: changedAnswers(SINCE, base, now), opened: Object.keys(base) };
    expect(mergeAnswers(SINCE, OLD, sent)).toMatchObject({
      saved: { ...OLD, gown: "Short" },
      changes: [{ id: "gown", was: "Long", now: "Short" }],
    });
    // From the link, picked again: today's words are the ones picked.
    const again = mergeAnswers(SINCE, OLD, { answers: { place: NOW }, changed: ["place"] });
    expect(again).toMatchObject({ saved: { ...OLD, place: NOW }, changes: [] });
    // A plan is drawn from it in today's words.
    expect(again.read).toEqual(base);
    // Another choice is a change, told in the words each was picked in.
    const other = mergeAnswers(SINCE, OLD, { answers: { place: "Outdoors" }, changed: ["place"] });
    expect(other.changes).toEqual([
      { id: "place", was: WAS, now: "Outdoors" },
      { id: "lights", was: "Soft" },
      { id: "gown", was: "Long" },
    ]);
  });

  test("a box ticked before and again now is there once, and a form opened before the change can still be sent", () => {
    const more = (looks: string[], stored: string[]) =>
      mergeAnswers(SINCE, { ...OLD, looks: stored }, { answers: { looks }, changed: ["looks"] });
    expect(more(["Formal", "Casual"], ["Formal wear"]).saved.looks).toEqual(["Formal wear", "Casual"]);
    expect(more(["Formal"], ["Formal wear"]).changes).toEqual([]);
    expect(more(["Formal wear"], ["Formal", "Casual"])).toMatchObject({ saved: { looks: ["Formal", "Casual"] }, changes: [] });
    // Its answers are complete by today's rules too.
    expect(firstUnanswered(SINCE, mergeAnswers(SINCE, {}, { answers: OLD }).read)).toBeNull();
  });

  test("a set held for review in the old words says nothing new against the same answers in today's", () => {
    const today = earlierAnswers(SINCE, OLD, {});
    expect(differingAnswers(SINCE, today, OLD)).toEqual([]);
    expect(leftOfHeld(SINCE, OLD, { saved: today, settled: [] })).toBeNull();
    expect(leftOfHeld(SINCE, { ...OLD, looks: ["Formal wear"] }, { saved: { ...today, looks: ["Casual"] }, settled: [] })).toMatchObject({
      looks: ["Formal wear"],
    });
  });

  test("finds its tick on the films plan, whose boxes are the form's own choices", async () => {
    const field = getQuestionnaire("wedding-films")!.sections.flatMap((s) => s.fields).find((f) => f.id === "audioSetup")!;
    const [was, now] = [field.options![0], "The officiant can wear a small microphone"];
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--import", "tsx", "tests/e2e/support/films-boxes.tsx", JSON.stringify([was, now])],
      { timeout: 60_000 },
    );
    const boxes: Boxes = [now, ...field.options!.slice(1)].map((option) => [option, option === now]);
    expect(JSON.parse(stdout.trim().split("\n").at(-1)!)).toEqual([boxes, boxes]);
  });

  test("is read back in the words it was picked in, on every read-out, and the shoot plan opens what follows from it", async () => {
    const read = await runScript<ReadOuts>("read-made-up", {
      service: "portraiture",
      // Under names the shoot plan has a place for.
      sections: JSON.parse(
        JSON.stringify(SINCE.sections).replaceAll('"place"', '"locationPreference"').replaceAll('"lights"', '"locationIdeas"'),
      ),
      answers: { fullName: "Sam Lane", locationPreference: WAS, locationIdeas: "By the river", looks: ["Formal wear"] },
    } satisfies MadeUp);
    for (const [name, out] of Object.entries({ ...read, sharing: WAS, files: WAS, secondFiles: WAS, planFiles: WAS })) {
      expect(JSON.stringify(out), name).toContain(WAS);
      expect(JSON.stringify(out), name).not.toContain("add-on");
    }
    const places = read.plans.map((plan) => plan.sections.find((s) => s.id === "places")?.blocks.length);
    expect(places).toEqual([2, 2]);
  });
});

// ── A page opened before a question went ──

test("files and boxes sent for a question that has gone are added to the ones there, never put in their place", () => {
  const files = (...names: string[]) => JSON.stringify(names.map((name) => ({ url: `https://store.example/${name}`, name, size: 1 })));
  const stored: Answers = { fullName: "Sam Lane", goneFiles: files("a.jpg"), goneBoxes: ["One"], goneWords: "Then" };
  const answers = { goneFiles: files("b.jpg"), goneBoxes: ["Two"], goneWords: "Now" };
  const { saved, changes, settled } = mergeAnswers(ALBUM, stored, { answers, changed: Object.keys(answers) });
  expect(saved).toEqual({ fullName: "Sam Lane", goneFiles: files("a.jpg", "b.jpg"), goneBoxes: ["One", "Two"], goneWords: "Now" });
  expect(changes.map((c) => c.id)).toEqual(["goneFiles", "goneBoxes", "goneWords"]);
  // A held set's own files still wait after these were only added to.
  expect(settled).toEqual(["goneWords"]);
});
