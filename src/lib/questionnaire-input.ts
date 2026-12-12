// What a questionnaire submission or plan PDF request may carry, and the check
// its answers must pass, shared by /api/questionnaire and /api/plan-pdf so the
// two can't accept different answers.

import "server-only";
import { z } from "zod";
import { blobStoreHost } from "./blob";
import { fileAnswerProblem, missingRequired, type Questionnaire } from "./questionnaires";

// A form link's ?key= (formKey in src/lib/form-key.ts), posted beside its
// project. Read leniently, as `project` is: an empty or mangled key submits
// keyless rather than being refused. The inquiry form reads the same field.
export const formKeyField = z.string().max(64).optional();

// `project` is the completion link's ?project=. It isn't required to be an id,
// so an empty or malformed one still submits; attaching ignores it unless it is
// one. `key` is that link's key (formKeyField). `hp_company` is the honeypot,
// left to defineRoute's silent success.
export const questionnaireBody = z.object({
  service: z.string().min(1).max(100),
  hp_company: z.unknown().optional(),
  answers: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(),
  project: z.string().max(200).optional(),
  key: formKeyField,
});

// Keeps the emails and the plan PDF a sensible size.
const MAX_ANSWER_CHARS = 5000;

// Why these answers can't be accepted, or null when they can: a required
// question left unanswered, then a file answer naming anything but this form's
// own uploads in the site's store (fileAnswerProblem), then a text answer over
// the cap.
export function answersProblem(
  q: Questionnaire,
  answers: Record<string, string | string[]>,
): string | null {
  const missing = missingRequired(q, answers);
  if (missing) return `Missing required field: ${missing.field.label}`;
  const files = fileAnswerProblem(q, answers, blobStoreHost());
  if (files) return files;
  for (const [id, v] of Object.entries(answers)) {
    if (typeof v === "string" && v.length > MAX_ANSWER_CHARS) return `Field ${id} is too long.`;
  }
  return null;
}
