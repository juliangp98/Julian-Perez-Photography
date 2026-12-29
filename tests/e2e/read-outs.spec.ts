import { test, expect } from "@playwright/test";
import { emailPlaceName, INQUIRY_PLACE, placeName, placeShown } from "../../src/lib/place-name";
import { fillTemplate, EMAIL_TEMPLATES } from "../../src/lib/email/email-pipeline";
import { formatHumanDate, STUDIO_TIME_ZONE } from "../../src/lib/field-format";
import { buildAnswerDigest, buildAnswerGroups, shootAnswers } from "../../src/lib/questionnaire-digest";
import { answerLabel, askedField, getQuestionnaire, QUESTIONNAIRES, type Field } from "../../src/lib/questionnaires";

// How what a client typed is named when it's read back: a project's place
// (src/lib/place-name.ts), and a questionnaire's answers, whose labels never
// depend on who filled in the form. No browser, no server, no store.

test.describe("a place's name", () => {
  const typed = (address?: string) => ({ label: INQUIRY_PLACE, address });

  test("is its label, else its address, and the inquiry form's label is no name", () => {
    expect(INQUIRY_PLACE).toBe("Venue / location");
    expect(placeName({ label: "Stone Barn", address: "1 Farm Rd" })).toBe("Stone Barn");
    expect(placeName({ address: " 1 Farm Rd " })).toBe("1 Farm Rd");
    expect(placeName(typed("The Lake House, Leesburg"))).toBe("The Lake House, Leesburg");
    expect(placeName({ label: " Venue / location ", address: "The Lake House" })).toBe("The Lake House");
    for (const none of [undefined, {}, typed(), typed("  "), { label: " " }]) expect(placeName(none)).toBeUndefined();
    // As typed everywhere but an email.
    expect(placeName(typed("TBD"))).toBe("TBD");
  });

  test("a place that isn't one yet leaves an email its bracket", () => {
    for (const none of ["TBD", "TBD?", "tba", "Not sure", "Not sure?", "not sure yet", "Not  sure yet.", "undecided", "N/A", "None", " tbd "]) {
      expect(emailPlaceName(typed(none)), none).toBeUndefined();
      expect(emailPlaceName({ label: none }), none).toBeUndefined();
    }
    for (const place of ["The Lake House", "None Such Farm", "TBD Brewing Co.", "Not sure, maybe Leesburg"]) {
      expect(emailPlaceName(typed(place)), place).toBe(place);
    }
    // A name to come beside an address they do have.
    expect(emailPlaceName({ label: "TBD", address: "1 Farm Rd" })).toBe("1 Farm Rd");
    // A part of the day names no place: the address does, or the bracket stays.
    expect(emailPlaceName({ label: "Stone Barn", address: "1 Farm Rd" })).toBe("Stone Barn");
    const parts = ["Ceremony", "Getting ready", "the reception", "Ceremony & reception", "Ceremony/Reception", "Ceremony:"];
    for (const part of [...parts, "Prep, first look and the ceremony", "Getting ready, ceremony, and reception"]) {
      expect(emailPlaceName({ label: part, address: "1 Farm Rd" }), part).toBe("1 Farm Rd");
      expect(emailPlaceName({ label: part }), part).toBeUndefined();
      expect(emailPlaceName({ label: part, address: "TBD" }), part).toBeUndefined();
      // Beside its address, in a list of the day's places, the part is its name.
      expect(placeName({ label: part, address: "1 Farm Rd" }), part).toBe(part);
      expect(placeShown({ label: part, address: "1 Farm Rd" }), part).toBe("1 Farm Rd");
    }
    // One that names a place among them is a name.
    for (const name of ["Ceremony & Sons Barn", "The Reception House", "Ceremony at the Mill", "Reception Hall / Garden"]) {
      expect(emailPlaceName({ label: name, address: "1 Farm Rd" }), name).toBe(name);
    }
    expect(emailPlaceName(undefined)).toBeUndefined();

    const recap = EMAIL_TEMPLATES.find((t) => t.id === "discovery-recap")!;
    expect(fillTemplate(recap.body, { venue: emailPlaceName(typed("TBD")) })).toContain("at [venue].");
    expect(fillTemplate(recap.body, { venue: emailPlaceName({ label: "Ceremony", address: "1 Farm Rd" }) })).toContain("at 1 Farm Rd.");
    expect(fillTemplate(recap.body, { venue: emailPlaceName(typed("The Lake House")) })).toContain("at The Lake House.");
  });
});

test.describe("the questions about the couple's families", () => {
  const FAMILY = ["brideParentsNames", "groomParentsNames", "brideSiblingsNames", "groomSiblingsNames"];
  const fields = getQuestionnaire("weddings")!.sections.flatMap((s) => s.fields);
  const family = FAMILY.map((id) => fields.find((f) => f.id === id) as Field);
  const asked = (answers: Record<string, unknown>) => family.map((f) => askedField(f, answers).label);
  const PLAIN = ["Your parents' names", "Your partner's parents' names", "Your siblings' names", "Your partner's siblings' names"];

  test("go by the two first names as typed", () => {
    expect(asked({ fullName: "Alex Kim", partnerFullName: " Sam Lane " })).toEqual([
      "Alex's parents' names",
      "Sam's parents' names",
      "Alex's siblings' names",
      "Sam's siblings' names",
    ]);
  });

  test("with no name yet, or one name for both, they say your and your partner's", () => {
    expect(asked({})).toEqual(PLAIN);
    expect(asked({ fullName: "  ", partnerFullName: 7 })).toEqual(PLAIN);
    expect(asked({ fullName: "Alex Kim", partnerFullName: "alex Lane" })).toEqual(PLAIN);
    expect(asked({ partnerFullName: "Sam Lane" })).toEqual([PLAIN[0], "Sam's parents' names", PLAIN[2], "Sam's siblings' names"]);
  });

  test("every other question is asked, and read back, as it's written", () => {
    const answers = { fullName: "Alex Kim", partnerFullName: "Sam Lane" };
    for (const f of fields.filter((f) => !FAMILY.includes(f.id))) {
      expect(askedField(f, answers), f.id).toBe(f);
      expect(answerLabel(f), f.id).toBe(f.label);
    }
  });

  test("an older set, filled in by either of them, puts no name on the parents when it's read back", () => {
    const LABELS = [
      "Partner 1's parents' names",
      "Partner 2's parents' names",
      "Partner 1's siblings' names",
      "Partner 2's siblings' names",
    ];
    expect(family.map(answerLabel)).toEqual(LABELS);
    const snapshot = JSON.stringify({
      fullName: "Alex Kim",
      partnerFullName: "Sam Lane",
      ...Object.fromEntries(FAMILY.map((id, i) => [id, `Family ${i}`])),
    });
    const groups = buildAnswerGroups("weddings", snapshot)!;
    const items = groups.flatMap((g) => g.items).filter((i) => "value" in i && i.value.startsWith("Family "));
    expect(items.map((i) => i.label)).toEqual(LABELS);
    const digest = buildAnswerDigest("weddings", snapshot)!;
    for (const [i, label] of LABELS.entries()) expect(digest).toContain(`- ${label}: Family ${i}`);
    expect(digest).not.toMatch(/Bride's|Groom's|(Alex|Sam)'s/);
    // What a second photographer is handed reads the same.
    const theirs = buildAnswerGroups("weddings", shootAnswers("weddings", snapshot)!)!;
    expect(theirs.flatMap((g) => g.items.map((i) => i.label))).toEqual(expect.arrayContaining(LABELS));
  });
});

test("an answer the form promises not to share never reaches a second photographer", () => {
  const snapshot = JSON.stringify({ mood: "Relaxed", anythingElse: "Keep my parents apart" });
  const theirs = shootAnswers("weddings", snapshot)!;
  expect(theirs).not.toContain("Keep my parents apart");
  // Julian and the couple still read it.
  expect(buildAnswerDigest("weddings", snapshot)).toContain("Keep my parents apart");
  expect(JSON.stringify(buildAnswerGroups("weddings", snapshot))).toContain("Keep my parents apart");

  // Every question that makes the promise keeps it, in every form, and only
  // those are held back beside the ones about the booking.
  let promised = 0;
  for (const slug of Object.keys(QUESTIONNAIRES)) {
    for (const field of getQuestionnaire(slug)!.sections.flatMap((s) => s.fields)) {
      const words = [field.label, field.help, field.placeholder].join(" ");
      const promises = /nothing here gets shared|won't be shared|stays between us/i.test(words);
      expect(!!field.confidential, `${slug}: ${field.id}`).toBe(promises);
      if (promises) promised += 1;
      const kept = Object.keys(JSON.parse(shootAnswers(slug, JSON.stringify({ [field.id]: "said" }))!));
      expect(kept, `${slug}: ${field.id}`).toEqual(field.booking || promises ? [] : [field.id]);
    }
  }
  expect(promised).toBeGreaterThan(0);
});

test("an answer the form doesn't ask has words of its own: the detail beside how they found Julian, and a question no longer asked", () => {
  const celebration = getQuestionnaire("family-celebrations")!;
  expect(celebration.sections.flatMap((s) => s.fields.map((f) => f.id))).not.toContain("secondShooter");

  const snapshot = JSON.stringify({ referral: "venue", referralOther: "Stone Barn", secondShooter: "Yes", madeUp: "kept" });
  const groups = buildAnswerGroups("family-celebrations", snapshot)!;
  expect(groups.find((g) => g.section === "Coverage")?.items).toEqual([
    { label: "Adding the second-shooter add-on for broader coverage of a large group?", value: "Yes" },
  ]);
  expect(groups.find((g) => g.section === "Other")?.items).toEqual([
    { label: "More on how you found me", value: "Stone Barn" },
    { label: "madeUp", value: "kept" },
  ]);
  const digest = buildAnswerDigest("family-celebrations", snapshot)!;
  expect(digest).toContain("- More on how you found me: Stone Barn");
  expect(digest).not.toMatch(/referralOther|secondShooter/);

  // Words a client reads never draw on how they found Julian, and a second
  // photographer is handed the answer alone, never the detail beside it.
  expect(buildAnswerDigest("family-celebrations", snapshot, { forClient: true })).not.toContain("Stone Barn");
  expect(Object.keys(JSON.parse(shootAnswers("family-celebrations", snapshot)!))).toEqual(["referral"]);
});

test("a journal post's date is the studio's day, whatever the server's clock says", () => {
  // Nine in the evening on the last day of the month, Eastern.
  expect(formatHumanDate("2028-03-01T02:00:00Z", { timeZone: STUDIO_TIME_ZONE })).toBe("February 29, 2028");
});
