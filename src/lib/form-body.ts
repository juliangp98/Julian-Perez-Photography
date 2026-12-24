// What the public forms post, and the check a questionnaire's answers must
// pass, shared by /api/inquire, /api/questionnaire and /api/plan-pdf so no two
// of them accept different things.

import "server-only";
import { z } from "zod";
import { blobStoreHost } from "./blob";
import { tooLongAnswer } from "./questionnaire-input";
import { firstUnanswered, type Answers } from "./questionnaire-merge";
import { fileAnswerProblem, missingRequired, parseFiles, type Questionnaire } from "./questionnaires";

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
//
// A form that opened with what the project knows also says what the visitor
// changed (`changed`, changedAnswers in src/lib/questionnaire-merge.ts), and
// one that opened with the project's earlier answers, signed in, which
// questions had one (`ids`) and which answers it saw (`seen`, answersSeen in
// src/lib/clients.ts). Ids alone, never an answer. Anything malformed reads as
// not said, and the answers then join the project's by the careful rule.
const questionIds = z.array(z.string().max(200)).max(1000);
export const questionnaireBody = z.object({
  service: z.string().min(1).max(100),
  hp_company: z.unknown().optional(),
  answers: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(),
  project: z.string().max(200).optional(),
  key: formKeyField,
  sendId: sendIdField,
  changed: questionIds.optional().catch(undefined),
  opened: z.object({ ids: questionIds, seen: z.string().max(64) }).optional().catch(undefined),
});

// The answers without the files a project's answers list for the same question
// already (`stored`): the same address, name and size. A list of nothing else
// is left out whole.
function withoutListed(answers: Answers, stored: Answers): Answers {
  const rest = { ...answers };
  for (const id of Object.keys(answers)) {
    const listed = parseFiles(stored[id]);
    if (!listed.length || !parseFiles(answers[id]).length) continue;
    const added = (JSON.parse(String(answers[id])) as unknown[]).filter((entry) => {
      const file = entry as Partial<(typeof listed)[number]> | null;
      return !listed.some((f) => f.url === file?.url && f.name === file.name && f.size === file.size);
    });
    if (added.length) rest[id] = JSON.stringify(added);
    else delete rest[id];
  }
  return rest;
}

// Why the files or the text posted can't be accepted: a file answer naming
// anything but this form's own uploads in the site's store
// (fileAnswerProblem), or a file the project's answers list already, for a
// form that opened with those (`stored`); then a text answer over the limit
// (tooLongAnswer).
export function postedProblem(q: Questionnaire, answers: Answers, stored?: Answers): string | null {
  const added = stored ? withoutListed(answers, stored) : answers;
  return fileAnswerProblem(q, added, blobStoreHost()) ?? tooLongAnswer(q.slug, answers);
}

// Why these answers can't be accepted, or null when they can: a required
// question left unanswered, then postedProblem. For answers that join a
// project's (`joined`, what a form reads of both), a required question may be
// answered by either. `stored` is for a form that opened with the project's
// own answers, whose earlier files may have come from another questionnaire's
// folder: those it lists already pass, and only the ones added are held to
// this form's.
export function answersProblem(
  q: Questionnaire,
  answers: Answers,
  joined?: Answers,
  stored?: Answers,
): string | null {
  const missing = joined ? firstUnanswered(q, joined) : missingRequired(q, answers);
  if (missing) return `Missing required field: ${missing.field.label}`;
  return postedProblem(q, answers, stored);
}
