import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import { QUESTIONNAIRES } from "../../src/lib/questionnaires";
import { dayWritten } from "../../src/lib/field-format";
import { NOT_ASKED, joinSharing, type SharingFields } from "../../src/lib/sharing";
import { nextSharing, sharingSaid, sharingSeen, sharingStored, sharingView, type SharingRow } from "../../src/lib/sharing-words";

// The rules behind "Sharing online" (src/lib/sharing-words.ts), without a
// browser: what a client's answers say about sharing their photos, that
// nothing they write turns a yes on, that a no or a limit of theirs holds it
// until he says he checked with them, and which reads may ask for his answer at
// all. The form, the route and the pages it never reaches:
// sharing-online.spec.ts.

const YES = "Yes, share anywhere (website, social, blog, vendor features)";
const NO = "No, please keep all our photos private";
const PARTIAL = "Partial (I'll specify below)";

const answers = (values: Record<string, unknown>) => JSON.stringify(values);
const row = (id: string, values?: Record<string, unknown>, more: Partial<SharingRow> = {}): SharingRow => ({
  id,
  ...(values ? { questionnaireSnapshot: answers(values) } : {}),
  ...more,
});
const fields = (over: Partial<SharingFields> = {}): SharingFields => ({ ...NOT_ASKED, answer: "yes", ...over });
const named = (r: SharingRow) => r.id;
// A project once these fields were saved on it.
const saved = (r: SharingRow, near: SharingRow[], over: Partial<SharingFields> = {}, checked = false): SharingRow => ({
  ...r,
  onlineSharing: nextSharing(r, near, fields(over), checked, new Date().toISOString()),
});

test("a no or a limit in answers waiting for review is known for one, here or on another project", () => {
  const held = (r: SharingRow, near: SharingRow[] = []) => sharingView(r, near, named).heldNo;
  const waiting = (id: string, sharingConsent: string) => row(id, undefined, { questionnairePending: answers({ sharingConsent }) });
  expect(held(waiting("a", NO))).toBe(true);
  expect(held(waiting("a", PARTIAL))).toBe(true);
  expect(held(waiting("a", YES))).toBe(false);
  expect(held(row("a"), [waiting("b", NO)])).toBe(true);
  expect(held(row("a"))).toBe(false);
});

test.describe("what they wrote", () => {
  test("the wedding form's answer reads as a yes, a no or a limit, with the follow-ups it shows", () => {
    expect(sharingSaid(answers({ sharingConsent: YES }))).toMatchObject({ kind: "yes" });
    expect(sharingSaid(answers({ sharingConsent: NO }))).toMatchObject({
      kind: "no",
      lines: [{ label: "How do you feel about me sharing your photos?", text: NO }],
    });
    const partial = { sharingConsent: PARTIAL, sharingChannels: ["Website / portfolio"], sharingLimits: "None" };
    expect(sharingSaid(answers(partial))).toMatchObject({
      kind: "limits",
      lines: [{ text: PARTIAL }, { label: "Where is sharing okay?", text: "Website / portfolio" }],
    });
    // A follow-up left from an answer they changed isn't theirs anymore.
    expect(sharingSaid(answers({ ...partial, sharingConsent: YES }))).toMatchObject({ kind: "yes", lines: [{ text: YES }] });
  });

  test("the limits still read under an earlier form's wording, and in what's left of a set waiting for review", () => {
    const limits = { sharingChannels: ["Website / portfolio"], sharingNotes: "Nothing with grandma" };
    // The words the form offered before they were changed.
    expect(sharingSaid(answers({ sharingConsent: "Partial \u2014 I'll specify below", ...limits }))).toMatchObject({
      kind: "limits",
      lines: [{}, { text: "Website / portfolio" }, { text: "Nothing with grandma" }],
    });
    // Their yes or no was settled by a newer send, and the limits alone wait.
    expect(sharingSaid(answers(limits))).toMatchObject({ kind: "limits", lines: [{}, { text: "Nothing with grandma" }] });
    for (const settled of [YES, NO, "Yes \u2014 share anywhere", "No \u2014 please keep all our photos private"]) {
      expect(sharingSaid(answers({ sharingConsent: settled, ...limits }))?.lines, settled).toEqual([
        { label: "How do you feel about me sharing your photos?", text: settled },
      ]);
    }
  });

  test("the family form's off-limits box is a limit, unless it says there are none", () => {
    expect(sharingSaid(answers({ offLimits: "Please don't post the baby" }))).toMatchObject({
      kind: "limits",
      lines: [{ label: "Anything off-limits?", text: "Please don't post the baby" }],
    });
    for (const none of ["No", "none.", "N/A", "Nope!", "Nothing at all", "not really", "  ", "None, thanks", "No, all good", "No limits", "None at all, thank you!", "Nothing I can think of", "Not that we can think of", "Nothing in particular", "No restrictions", "Nope, nothing", "No, we're good", "No. Thanks!", "N/A - all good", "-"]) {
      expect(sharingSaid(answers({ offLimits: none })), none).toBeNull();
    }
    for (const some of ["No faces online", "Nothing with my ex in it", "None of the kids' faces", "No, just the baby", "No limits except the baby", "Nothing with my ex in it", "Not the kids", "Not online", "No thanks to Facebook"]) {
      expect(sharingSaid(answers({ offLimits: some })), some).toMatchObject({ kind: "limits" });
    }
  });

  test("nothing answered, nothing stored or something unreadable says nothing", () => {
    for (const nothing of [undefined, "", "not json", "[]", answers({ mood: "Relaxed", anythingElse: "Keep this quiet" })]) {
      expect(sharingSaid(nothing)).toBeNull();
    }
  });

  test("the questions marked as sharing are the ones about sharing photos", () => {
    const marked = Object.values(QUESTIONNAIRES).flatMap((q) =>
      q.sections.flatMap((s) => s.fields.filter((f) => f.sharing).map((f) => `${q.slug}: ${f.id}`)),
    );
    expect([...new Set(marked)].sort()).toEqual([
      "family-portraits: offLimits",
      "weddings: sharingChannels",
      "weddings: sharingConsent",
      "weddings: sharingLimits",
      "weddings: sharingNotes",
      "weddings: sharingPhotoTypes",
    ]);
  });
});

test.describe("his answer beside their words", () => {
  const check = (r: SharingRow, near: SharingRow[] = []) => sharingView(r, near, named).check;

  test("a no or a limit waits until he says he checked with them, and nothing else settles it", () => {
    for (const theirs of [{ sharingConsent: NO }, { sharingConsent: PARTIAL }, { offLimits: "Not the kids" }]) {
      const p = row("p", theirs);
      expect(check(p)).toBe("waiting");
      // A yes, then a note, names and kids: still waiting.
      const yes = saved(p, []);
      expect(check(yes)).toBe("waiting");
      expect(check(saved(yes, [], { note: "Asked in May", client: true, kids: "none" }))).toBe("waiting");
      // The tick settles it, and a later edit leaves it settled.
      const ticked = saved(yes, [], {}, true);
      expect(check(ticked)).toBe("checked");
      expect(check(saved(ticked, [], { note: "Any time after June" }))).toBe("checked");
    }
  });

  test("their words changing makes it wait again; the same words sent again don't", () => {
    const ticked = saved(row("p", { offLimits: "Not the kids" }), [], {}, true);
    const now = (values: Record<string, unknown>) => ({ ...ticked, questionnaireSnapshot: answers(values) });
    expect(check(now({ offLimits: "Not the kids", mood: "Changed something else" }))).toBe("checked");
    expect(check(now({ offLimits: "Not the kids or the house" }))).toBe("waiting");
    expect(check(now({ sharingConsent: NO }))).toBe("waiting");
    expect(check(now({ sharingConsent: YES }))).toBe("none");
    // A yes noted before they wrote anything waits on the first no.
    const early = saved(row("p"), []);
    expect(check(early)).toBe("none");
    expect(check({ ...early, questionnaireSnapshot: answers({ sharingConsent: NO }) })).toBe("waiting");
  });

  test("a save that says what's stored already is the same one, unless it checks something it hasn't", () => {
    const mine = row("a", { sharingConsent: NO });
    const no = { answer: "no", note: "Asked them on the phone." } as const;
    const stored = saved(mine, [], no, true);
    // Sent twice, with the space the first save trimmed.
    expect(sharingStored(stored, [], fields({ ...no, note: `${no.note} ` }), true)).toEqual(stored.onlineSharing);
    expect(sharingStored(stored, [], fields(no), false)).toEqual(stored.onlineSharing);
    // Another answer, name or note, or nothing stored, is a save of its own.
    for (const other of [{ answer: "yes" }, { client: true }, { kids: "no" }, { note: "" }] as Partial<SharingFields>[]) {
      expect(sharingStored(stored, [], fields({ ...no, ...other }), true), JSON.stringify(other)).toBeNull();
    }
    expect(sharingStored(mine, [], fields(no), true)).toBeNull();
    // Their words changed since, or he hadn't checked: his check is news.
    const changed = { ...stored, questionnaireSnapshot: answers({ sharingConsent: PARTIAL }) };
    expect(sharingStored(changed, [], fields(no), true)).toBeNull();
    expect(sharingStored(saved(mine, [], no), [], fields(no), true)).toBeNull();
  });

  test("a yes for a partner who has another name now is a new one, though the stored one says the same", () => {
    const yes = { answer: "yes", client: true, partner: true } as const;
    const then = saved(row("a", undefined, { clientName: "Ana Diaz", partnerName: "Ben Cole" }), [], yes);
    expect(sharingStored(then, [], fields(yes), false)).toEqual(then.onlineSharing);
    const renamed = { ...then, partnerName: "Chris Cole" };
    expect(sharingStored(renamed, [], fields(yes), false)).toBeNull();
    expect(sharingStored(renamed, [row("b", { sharingConsent: NO })], fields(yes), false)).toBeNull();
    // A no stands whoever is on it, but what was checked was with someone else.
    const no = { answer: "no", client: false, partner: true } as const;
    const refused = saved(row("a", { sharingConsent: NO }, { clientName: "Ana Diaz", partnerName: "Ben Cole" }), [], no, true);
    expect(sharingStored(refused, [], fields(no), true)).toEqual(refused.onlineSharing);
    expect(sharingStored({ ...refused, partnerName: "Chris Cole" }, [], fields(no), true)).toBeNull();
  });

  test("their yes never fills his in", () => {
    const view = sharingView(row("p", { sharingConsent: YES }), [], named);
    expect(view).toMatchObject({ saved: NOT_ASKED, at: "", check: "none", saidNo: false, said: [{ text: YES }] });
  });

  test("a no or a limit on another project shows with its name, a yes doesn't, and one that leaves stops counting", () => {
    const p = row("p");
    const theirNo = row("film", { sharingConsent: NO });
    const hisNo = saved(row("newborn"), [], { answer: "no", note: "Grandparents only" });
    const yes = saved(row("engagement", { sharingConsent: YES }), []);
    const view = sharingView(p, [theirNo, hisNo, yes, p], named);
    expect(view.others).toEqual([
      { id: "film", name: "film", lines: [{ label: "How do you feel about me sharing your photos?", text: NO }] },
      { id: "newborn", name: "newborn", lines: [{ label: "You noted", text: "No. Grandparents only" }] },
    ]);
    expect(view.check).toBe("waiting");
    const ticked = saved(p, [theirNo, hisNo, yes], {}, true);
    expect(check(ticked, [theirNo, hisNo, yes])).toBe("checked");
    expect(check(ticked, [theirNo])).toBe("checked");
    expect(check(ticked, [])).toBe("none");
    // His note there changing is something new to check.
    expect(check(ticked, [theirNo, saved(hisNo, [], { answer: "no", note: "Nobody at all" })])).toBe("waiting");
  });

  test("answers waiting for review are named when they mention sharing, here or on another project", () => {
    const pending = (id: string, values: Record<string, unknown>) => row(id, {}, { questionnairePending: answers(values) });
    const held = (r: SharingRow, near: SharingRow[] = []) => sharingView(r, near, named).held;
    expect(held(pending("p", { sharingConsent: NO }))).toEqual([""]);
    expect(held(pending("p", { sharingConsent: YES }))).toEqual([""]);
    expect(held(pending("p", { mood: "Relaxed" }))).toEqual([]);
    expect(held(row("p"), [pending("film", { sharingNotes: "No kids" }), pending("newborn", { sharingConsent: YES })])).toEqual(["film"]);
    expect(sharingSeen(row("p"), [pending("film", { sharingConsent: NO })])).not.toBe(sharingSeen(row("p"), [row("film")]));
  });

  test("a yes was the people's on the project then: another first name asks again, a no stays", () => {
    const couple = { clientName: "Avery Lane", partnerName: "Sam Lane" };
    const p = saved(row("p", undefined, couple), [], { client: true, partner: true, kids: "hide", note: "After June" });
    const now = (names: Partial<SharingRow>) => sharingView({ ...p, ...names }, [], named);
    expect(now({})).toMatchObject({ moved: false, saved: { answer: "yes", client: true, partner: true } });
    // The same people, written another way.
    expect(now({ clientName: "avery  Lane-Reed", partnerName: "Sam" }).moved).toBe(false);
    for (const partnerName of ["Alex Reed", "", undefined]) {
      expect(now({ partnerName }), String(partnerName)).toMatchObject({
        moved: true,
        saved: { answer: "", client: true, partner: false, kids: "hide", note: "After June" },
      });
    }
    // Asked again and saved, it stands.
    const again = saved({ ...p, partnerName: "Alex Reed" }, [], { partner: true });
    expect(sharingView(again, [], named)).toMatchObject({ moved: false, saved: { answer: "yes", partner: true } });
    const no = saved(row("p", undefined, couple), [], { answer: "no" });
    expect(sharingView({ ...no, partnerName: "Alex Reed" }, [], named)).toMatchObject({ moved: false, saved: { answer: "no" } });
    // Renamed in the same save as another edit: the yes was still the last one's.
    const save = (over: Partial<SharingFields>, after: Partial<SharingRow>, near: SharingRow[] = [], checked = false) => ({
      ...p,
      ...after,
      onlineSharing: nextSharing(p, near, { ...p.onlineSharing!, ...over }, checked, new Date().toISOString(), after),
    });
    for (const partnerName of ["Alex Reed", ""]) {
      const noted = save({ note: "Weekday" }, { clientName: "Avery Lane", partnerName });
      expect(sharingView(noted, [], named), partnerName).toMatchObject({
        moved: true,
        saved: { answer: "", client: true, partner: false, note: "Weekday" },
      });
      // And one named after that is asked too.
      expect(sharingView({ ...noted, partnerName: "Jo Park" }, [], named).saved.partner).toBe(false);
    }
    // What he checked with one of them has to be checked with the next.
    const film = [row("film", { sharingConsent: NO })];
    const checkedWith = save({}, {}, film, true);
    expect(sharingView(checkedWith, film, named).check).toBe("checked");
    expect(sharingView({ ...checkedWith, partnerName: "Alex Reed" }, film, named).check).toBe("waiting");
    // A name filled in later was there all along.
    const early = saved(row("p", undefined, { clientName: "Avery Lane" }), []);
    expect(sharingView({ ...early, partnerName: "Sam Lane" }, [], named)).toMatchObject({ moved: false, saved: { answer: "yes" } });
    expect(sharingSeen({ ...p, partnerName: "Alex" }, [])).not.toBe(sharingSeen(p, []));
  });

  test("what's picked joins what was saved elsewhere: the newer answer wins, an untouched field keeps the pick, a note keeps both", () => {
    const base = fields({ answer: "" });
    const join = (mine: Partial<SharingFields>, theirs: Partial<SharingFields>) =>
      joinSharing({ ...base, ...mine }, base, { ...base, ...theirs });
    expect(join({ answer: "yes" }, { answer: "no" })).toEqual({ ...base, answer: "no" });
    expect(join({ note: "Ask Sam", client: true }, { kids: "hide" })).toEqual({ ...base, note: "Ask Sam", client: true, kids: "hide" });
    expect(join({}, { answer: "no", note: "Family only" })).toEqual({ ...base, answer: "no", note: "Family only" });
    expect(join({ note: "Ask Sam" }, { note: "Family only" }).note).toBe("Family only\nAsk Sam");
    // The first save landed though its answer never came back.
    expect(join({ note: "Family only. After June" }, { note: "Family only" }).note).toBe("Family only. After June");
    expect(join({ note: "Family" }, { note: "Family only" }).note).toBe("Family only");
    // A no picked here is never lost to what was saved, or to a changed name.
    const yes = fields({ answer: "yes" });
    expect(joinSharing({ ...yes, answer: "no" }, yes, { ...yes, answer: "" }).answer).toBe("no");
    expect(joinSharing({ ...base, answer: "no" }, base, yes).answer).toBe("no");
    expect(join({ note: "x".repeat(2000) }, { note: "Family only" }).note).toHaveLength(2000);
  });

  test("what a save was made beside changes with anything of theirs on the page, and only with that", () => {
    const p = row("p", { offLimits: "Not the kids" });
    const seen = sharingSeen(p, []);
    expect(sharingSeen(saved(p, [], { note: "His own note" }), [])).toBe(seen);
    expect(sharingSeen({ ...p, questionnaireSnapshot: answers({ offLimits: "Not the kids", mood: "Soft" }) }, [])).toBe(seen);
    for (const changed of [
      sharingSeen(row("p", { offLimits: "Not the dog" }), []),
      sharingSeen({ ...p, questionnairePending: answers({ sharingConsent: NO }) }, []),
      sharingSeen(p, [row("film", { sharingConsent: NO })]),
    ]) {
      expect(changed).not.toBe(seen);
    }
    // The order the store answers in doesn't matter.
    const two = [row("a", { sharingConsent: NO }), row("b", { offLimits: "Not the kids" })];
    expect(sharingSeen(p, two)).toBe(sharingSeen(p, [...two].reverse()));
  });
});

test("only the owner's one-project read, and the projects beside it, ask for the answer about sharing", () => {
  const code = (path: string) => readFileSync(join(process.cwd(), path), "utf8").replace(/^\s*\/\/.*$/gm, "");
  const clients = code("src/lib/clients.ts");
  const body = (name: string) => {
    const at = clients.indexOf(`function ${name}(`);
    expect(at, name).toBeGreaterThan(0);
    return clients.slice(at, clients.indexOf("\n}", at));
  };
  for (const name of ["safeSelect", "fullSelect", "projectForOwnerSelect", "collaboratorSelect", "listBookingMembers"]) {
    expect(body(name), name).not.toMatch(/sharing/i);
  }
  for (const name of ["detailSelect", "listSharingNear"]) expect(body(name), name).toContain("cols(sharingGroup)");
  // And beside the rules, only the save names it.
  const files = readdirSync(join(process.cwd(), "src"), { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => `src/${f}`);
  expect(files.filter((f) => /online_sharing|onlineSharing|sharingGroup/.test(code(f))).sort()).toEqual([
    "src/app/api/admin/update/route.ts",
    "src/lib/clients.ts",
    "src/lib/sharing-words.ts",
  ]);
});

test("dates that aren't one day match when they're written the same, if they name a day at all", () => {
  for (const [one, other] of [
    ["2026-11-20", "Nov 20, 2026"],
    ["Nov 20-21, 2026", "nov 20-21,2026"],
    ["20-21 November 2026", "20-21  November 2026"],
    ["6/5/27", "6/5/27"],
    ["TBD June 6, 2027", "TBD June 6, 2027."],
  ]) {
    expect(dayWritten(one), one).not.toBe("");
    expect(dayWritten(one), one).toBe(dayWritten(other));
  }
  for (const text of ["", undefined, "TBD", "Fall 2028", "Fall '28", "10/2028", "Q4 2028", "2028", "2028-10", "May or June 2027", "Oct 2028"]) {
    expect(dayWritten(text), String(text)).toBe("");
  }
});
