// Which of a questionnaire's answers is too long, for the form to say before
// sending and for the submit and plan PDF routes to refuse (answersProblem in
// src/lib/form-body.ts), so both read the same words. Safe in the browser,
// though it loads every questionnaire: the inquiry form takes its message's
// check from src/lib/answer-limit.ts.

import { ANSWER_MAX, tooLongLine } from "./answer-limit";
import { askedField, getQuestionnaire } from "./questionnaires";

// The line for the first text answer over the limit, naming its question as
// the form asks it, or null when none is.
export function tooLongAnswer(service: string, answers: Record<string, string | string[]>): string | null {
  const long = Object.entries(answers).find(([, v]) => typeof v === "string" && v.length > ANSWER_MAX);
  if (!long) return null;
  const field = getQuestionnaire(service)
    ?.sections.flatMap((section) => section.fields)
    .find((f) => f.id === long[0]);
  return tooLongLine(field && askedField(field, answers).label);
}
