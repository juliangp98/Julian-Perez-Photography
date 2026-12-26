// What a public form opens with when the browser saved its answers before.
// The inquiry and the questionnaires share it, so it imports types alone: the
// inquiry page never loads the questionnaires.

import type { Answer, Answers } from "@/lib/questionnaire-merge";

// Whether a prefilled value says anything: a blank one is no value.
const says = (value: Answer) => [value].flat().some((v) => v.trim());

// Whether two prefilled values are the same. A single choice comes as text or
// as a list of one.
const same = (a: Answer, b: Answer) => JSON.stringify([a].flat()) === JSON.stringify([b].flat());

// The answers to open with, and the prefilled values to save beside them.
// - A field this visit has no value for keeps its saved answer, so a link
//   without its key, or a project that couldn't be read, never blanks one.
// - A field prefilled as it was before keeps its saved answer too: the
//   client's own when they changed it, a cleared one included.
// - A field a form showed blank without saying whether the project has a value
//   (a blank prefilled one) keeps what the client typed there.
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
    const typed = before !== undefined && !says(before) && says(saved[id] ?? "");
    const theirs = before !== undefined && (typed || same(before, value));
    if (!theirs || leaveOut.includes(id)) answers[id] = value;
  }
  return { answers, prefilled: { ...prefilled, ...Object.fromEntries(given) } };
}
