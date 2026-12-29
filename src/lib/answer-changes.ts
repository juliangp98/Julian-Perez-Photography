// What changed in a project's questionnaire answers, in words: each question
// with what it said and what it says now, for the owner's alert. The merge
// (src/lib/questionnaire-merge.ts) says what changed. Pure.

import { formatClock, formatEventDate } from "./field-format";
import type { AnswerChange } from "./questionnaire-merge";
import {
  answerLabel,
  fileAnswers,
  unlistedAnswerLabel,
  type Questionnaire,
} from "./questionnaires";
import { REFERRAL_LABELS } from "./referral";
import { readSections } from "./retired-questions";

// One question that changed: its label, what it said and what it says.
export type ChangedRow = { label: string; was: string; now: string };

// How an answer that isn't there reads, by why.
const NONE = {
  // Before: nothing was given.
  was: "not answered",
  // Now: they took their answer off, or an answer they changed means the form
  // doesn't ask this any more.
  cleared: "removed",
  hidden: "no longer asked",
} as const;

// The questions that changed, in the order given (the form's), one it no longer
// asks included: a page opened before it went still sends it. `cleared` are
// the ones the visitor emptied: an answer gone from any other was hidden by a
// change to the question it follows from.
export function answerChanges(
  form: Questionnaire,
  changes: readonly AnswerChange[],
  cleared: readonly string[] = [],
): ChangedRow[] {
  const fields = new Map(readSections(form).flatMap((s) => s.fields).map((f) => [f.id, f]));
  const words = (id: string, answer: string | string[]): string => {
    // Uploaded files by name, whatever question lists them.
    const files = fileAnswers(form, { [id]: answer })[0]?.files;
    if (files) return files.map((f) => f.name).join(", ");
    const said = [answer].flat().map((v) => v.trim()).filter(Boolean);
    if (id === "referral") return said.map((v) => REFERRAL_LABELS[v] ?? v).join(", ");
    const type = fields.get(id)?.type;
    if (type === "date" || id === "eventDate") return said.map((v) => formatEventDate(v)).join(", ");
    return (type === "time" ? said.map(formatClock) : said).join(", ");
  };
  return changes.map(({ id, was, now }) => {
    const field = fields.get(id);
    return {
      label: field ? answerLabel(field) : unlistedAnswerLabel(id),
      was: was === undefined ? NONE.was : words(id, was),
      now: now !== undefined ? words(id, now) : cleared.includes(id) ? NONE.cleared : NONE.hidden,
    };
  });
}
