// What a questionnaire opens with when the browser saved its answers before.
// The form saves two entries together: the answers, and the values it was
// prefilled with. The second tells an answer the client changed from one the
// project gave. Pure.

import type { Questionnaire } from "@/lib/questionnaires";
import type { Value } from "./types";

// Values by field id.
export type Answers = Record<string, Value>;

// Whether a prefilled value says anything: a blank one is no value.
const says = (value: Value) => [value].flat().some((v) => v.trim());

// Whether two prefilled values are the same. A single choice comes as text or
// as a list of one.
const same = (a: Value, b: Value) => JSON.stringify([a].flat()) === JSON.stringify([b].flat());

// The answers the form can show, of those saved here or carried by a link. A
// choice the form doesn't offer (its option was reworded, or a sibling form
// asks the same question its own way) shows as nothing picked, can't be taken
// off, and can hide or show the questions that follow from it. It's left out,
// and the form asks again.
export function offeredAnswers(given: Answers, questionnaire: Pick<Questionnaire, "sections">): Answers {
  const answers = { ...given };
  for (const { id, type, options } of questionnaire.sections.flatMap((s) => s.fields)) {
    const value = answers[id];
    if (!options || !["radio", "select", "checkbox"].includes(type) || value === undefined) continue;
    const picked = [value].flat().filter((v) => v !== "");
    const offered = picked.filter((v) => options.includes(v));
    if (offered.length === picked.length) continue;
    if (offered.length) answers[id] = offered;
    else delete answers[id];
  }
  return answers;
}

// The answers to open with, and the prefilled values to save beside them.
// - A field this visit has no value for keeps its saved answer, so a link
//   without its key, or a project that couldn't be read, never blanks one.
// - A field prefilled as it was before keeps its saved answer too: the
//   client's own when they changed it, a cleared one included.
// - Any other field takes this visit's value: the project changed since, or
//   nothing says what the form was prefilled with (`prefilled` is null for a
//   draft taken over from the service's form, or saved without one).
// A field in `leaveOut` never comes from the saved answers.
// A value stays in the prefilled entry through a visit that has none for its
// field, so the next visit still tells the client's change.
export function openingAnswers({
  saved,
  prefilled,
  prefill,
  leaveOut = [],
}: {
  saved: Answers;
  prefilled: Answers | null;
  prefill: Answers;
  leaveOut?: readonly string[];
}): { answers: Answers; prefilled: Answers } {
  const given = Object.entries(prefill).filter(([, value]) => says(value));
  const answers = Object.fromEntries(Object.entries(saved).filter(([id]) => !leaveOut.includes(id)));
  for (const [id, value] of given) {
    const before = prefilled?.[id];
    if (before === undefined || !same(before, value) || leaveOut.includes(id)) answers[id] = value;
  }
  return { answers, prefilled: { ...prefilled, ...Object.fromEntries(given) } };
}
