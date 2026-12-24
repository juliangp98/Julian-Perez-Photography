// What the public forms post, and the check a questionnaire's answers must
// pass, shared by /api/inquire, /api/questionnaire and /api/plan-pdf so no two
// of them accept different things.

import "server-only";
import { z } from "zod";
import { blobStoreHost } from "./blob";
import { tooLongAnswer } from "./questionnaire-input";
import { fileAnswerProblem, missingRequired, type Questionnaire } from "./questionnaires";

// A form link's ?key= (formKey in src/lib/form-key.ts), posted beside its
// project. Read leniently, as `project` is: an empty or mangled key submits
// keyless rather than being refused. The inquiry form reads the same field.
export const formKeyField = z.string().max(64).optional();

// The form's own id for one send, the same when it sends the same answers
// again: the owner's alert and the client's confirmation take their keys from
// it (formSendKeys in src/lib/form-send.ts), so neither goes twice. Anything
// but a UUID reads as none, and that form sends as if it were new.
export const sendIdField = z.uuid().optional().catch(undefined);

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
  sendId: sendIdField,
});

// Why these answers can't be accepted, or null when they can: a required
// question left unanswered, then a file answer naming anything but this form's
// own uploads in the site's store (fileAnswerProblem), then a text answer over
// the limit (tooLongAnswer).
export function answersProblem(
  q: Questionnaire,
  answers: Record<string, string | string[]>,
): string | null {
  const missing = missingRequired(q, answers);
  if (missing) return `Missing required field: ${missing.field.label}`;
  return fileAnswerProblem(q, answers, blobStoreHost()) ?? tooLongAnswer(q.slug, answers);
}
