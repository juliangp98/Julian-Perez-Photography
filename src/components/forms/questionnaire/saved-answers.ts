// What a questionnaire opens with when the browser saved its answers before,
// and what the browser may keep. Pure.
//
// A form opened signed out, or on a project with no answers, saves its draft:
// the answers, the values it was prefilled with, and when the visitor last
// changed one. The second tells an answer the client changed from one the
// project gave (openingAnswers in ../opening-answers.ts), with a form that
// opened short marking the ones it couldn't show (withBlanks), and the third
// whether the draft came after the answers the project has.
//
// A form that opened signed in, with the project's earlier answers, saves
// only what the visitor changed (Changes), since the browser may be shared:
// never an earlier answer, only its fingerprint.

import { fingerprint } from "@/components/forms/kept";
import { openingAnswers } from "@/components/forms/opening-answers";
import {
  changedAnswers,
  keptOpen,
  mergeAnswers,
  offeredAnswers,
  said,
  sameAnswer,
  shownSections,
  type Answer,
  type Answers,
  type KeptOpen,
} from "@/lib/questionnaire-merge";
import {
  inTodaysWords,
  isAnswerEmpty,
  parseFiles,
  type FieldType,
  type Questionnaire,
  type UploadedFile,
} from "@/lib/questionnaire-rules";
import { referralDetailPrompt } from "@/lib/referral";
import { QUESTIONNAIRE_UPLOAD_PREFIX, isProjectFile, storeHostOf } from "@/lib/uploads";

type Form = Pick<Questionnaire, "slug" | "sections">;

// The answers as they're posted: each question the form shows that has one,
// since the server checks the same way and won't ask for one left out here.
// `referralOther` isn't a question of the form's: it's the detail beside how
// they found Julian, shown when the chosen source asks which group, venue or
// vendor (or "Other"), and it goes along then.
export function postedAnswers(form: Form, answers: Answers, kept?: KeptOpen): Answers {
  const posted: Answers = {};
  for (const { id, type } of shownSections(form, answers, kept).flatMap((s) => s.fields)) {
    if (!isAnswerEmpty(type, answers[id])) posted[id] = answers[id];
  }
  const detail = answers.referralOther;
  if (typeof detail === "string" && detail && referralDetailPrompt([posted.referral].flat()[0])) {
    posted.referralOther = detail;
  }
  return posted;
}

// The questions a send says the visitor changed from what the form opened
// with (`from`). One changed in a send that failed and may have arrived all
// the same (`unsure`) counts when its answer is put back too, since the
// project may hold the one sent. A question that's hidden now decides
// nothing.
export function changesToSend(
  form: Form,
  from: Answers,
  answers: Answers,
  kept?: KeptOpen,
  unsure: readonly string[] = [],
): string[] {
  const shown = new Set(shownSections(form, answers, kept).flatMap((s) => s.fields.map((f) => f.id)));
  if (shown.has("referral")) shown.add("referralOther");
  return [...new Set([...changedAnswers(form, from, answers, kept), ...unsure.filter((id) => shown.has(id))])];
}

// The answers a form opened signed in hands on to another one, which would
// keep whatever its address carries as its own draft: only what the visitor
// changed (`said`, as the send said it), and never an earlier answer they put
// back.
export function answersToShare(base: Answers, posted: Answers, said: readonly string[] = []): Answers {
  return Object.fromEntries(
    Object.entries(posted).filter(([id, answer]) => said.includes(id) && !sameAnswer(id, base[id], answer)),
  );
}

// The answers as Preview and Download send them. The plan PDF's route reads
// nothing of the project's, so it takes files from this form's own upload
// folder alone: one sent from another questionnaire, before the project's
// service changed, is left out there and stays among the answers sent.
export function planAnswers(form: Form, answers: Answers): Answers {
  const folder = `${QUESTIONNAIRE_UPLOAD_PREFIX}${form.slug}/`;
  const plan = { ...answers };
  for (const { id, type } of form.sections.flatMap((s) => s.fields)) {
    if (type !== "file" || !plan[id]) continue;
    const own = parseFiles(plan[id]).filter(({ url }) => isProjectFile(url, storeHostOf(url), [folder]));
    if (own.length) plan[id] = JSON.stringify(own);
    else delete plan[id];
  }
  return plan;
}

// ── A draft ──

// Whether a saved draft still counts. Once the project has answers (`earlier`,
// with when they were sent, if that was kept), one last changed before they
// came, or at no known time, doesn't.
export function draftStands(savedAt: string | null | undefined, earlier: { at?: string } | undefined): boolean {
  if (!earlier) return true;
  const saved = Date.parse(savedAt ?? "");
  if (Number.isNaN(saved)) return false;
  const sent = Date.parse(earlier.at ?? "");
  return Number.isNaN(sent) || saved >= sent;
}

// A saved draft as the form can show it: each choice in the words it has now,
// the prefilled ones too, so what was typed over one is still told from it, and
// without a choice the form no longer offers.
export function offeredDraft(form: Form, { saved, prefilled }: { saved: Answers; prefilled: Answers | null }) {
  return { saved: offeredAnswers(saved, form), prefilled: prefilled && inTodaysWords(form, prefilled) };
}

// The prefilled values a form that opened short keeps: the ones it had, and a
// blank for every other question, since it can't say whether the project has an
// answer to it. What the visitor typed over a blank then stays theirs on a form
// that opens in full (openingAnswers).
export function withBlanks(form: Form, prefilled: Answers): Answers {
  return { ...Object.fromEntries(form.sections.flatMap((s) => s.fields).map((f) => [f.id, ""])), ...prefilled };
}

// ── Signed in ──

// One change to an answer the project gave: that answer's fingerprint, and
// the new one in parts (its files, its ticked boxes, or its words and the
// spaces between them). A part the earlier answer has too is its place there,
// so none of the earlier answer's own words are kept.
export type Change = { was: string; now: (number | string | UploadedFile)[] };
export type Changes = Record<string, Change>;

// What a signed-in form opened with: the project's own word (`base`), and
// the same with what the address adds (`given`).
type OpenedWith = { base: Answers; given: Answers };

// Every question a form can change, with the detail beside how they found
// Julian after the question it belongs to.
const asked = (form: Form): [string, FieldType][] => [
  ...form.sections.flatMap((s) => s.fields.map((f): [string, FieldType] => [f.id, f.type])),
  ["referralOther", "text"],
];

const printOf = (id: string, value: Answer | undefined, type: FieldType) => fingerprint(`${id} ${said(id, value, type)}`);

function partsOf(value: Answer | undefined, type: FieldType): (string | UploadedFile)[] {
  if (type === "file") return parseFiles(value);
  const list = [value ?? []].flat();
  return type === "checkbox" ? list : list.join(" ").split(/(\s+)/);
}

const nameOf = (part: string | UploadedFile) => (typeof part === "string" ? part : part.url);

// The earlier answer's parts, in the order their places count in: the same
// for every answer that says the same (`said`), whatever order its boxes or
// files came in.
function earlierParts(value: Answer | undefined, type: FieldType): (string | UploadedFile)[] {
  if (type !== "file" && type !== "checkbox") return partsOf([value ?? []].flat().join(" ").trim(), type);
  return partsOf(value, type).sort((a, b) => (nameOf(a) < nameOf(b) ? -1 : 1));
}

// What the visitor changed on a signed-in form, to keep in the browser: every
// question answered otherwise than the project has it, or cleared of what the
// address gave. A question that's hidden now counts too, so what was typed
// there comes back with it.
export function changesFrom(form: Form, { base, given }: OpenedWith, answers: Answers): Changes {
  const changes: Changes = {};
  for (const [id, type] of asked(form)) {
    if ([base, given].every((from) => sameAnswer(id, from[id], answers[id], type))) continue;
    const places = new Map(earlierParts(base[id], type).map((part, i) => [nameOf(part), i]));
    changes[id] = {
      was: printOf(id, base[id], type),
      now: partsOf(answers[id], type).map((part) => places.get(nameOf(part)) ?? part),
    };
  }
  return changes;
}

// What a signed-in form opens with: the project's answers, read fresh, with
// each kept change over the one it replaced. A change whose earlier answer is
// another by now is left out, and the newer one shows, and so is one kept from
// before that answer's choice was reworded, since its parts are places among the
// old words. So is a choice the form no longer offers. The detail beside how
// they found Julian goes with the question it belongs to.
export function withChanges(form: Form, { base, given }: OpenedWith, changes: Changes | null): Answers {
  const answers = { ...given };
  let foundAnew = false;
  for (const [id, type] of asked(form)) {
    const change = changes?.[id];
    if (!change || !Array.isArray(change.now)) continue;
    const stale = change.was !== printOf(id, base[id], type) || (id === "referralOther" && foundAnew);
    const now = stale ? undefined : offeredAnswers({ [id]: changedTo(change, base[id], type) }, form)[id];
    if (now !== undefined) answers[id] = now;
    else if (id === "referral") foundAnew = true;
  }
  return answers;
}

function changedTo({ now }: Change, was: Answer | undefined, type: FieldType): Answer {
  const earlier = earlierParts(was, type);
  const parts = now.map((part) => (typeof part === "number" ? earlier[part] : part));
  if (type === "file") return JSON.stringify(parts.filter((part) => typeof part === "object"));
  const words = parts.filter((part) => typeof part === "string");
  return type === "checkbox" ? words : words.join("");
}

// A draft started on the emailed link, joined to the answers of the form its
// visitor then opened signed in: what they had changed there adds as a send
// from the link would. `details` are the project's own, which the link's form
// opened with. A follow-up the draft hides stays among the answers, as it does
// when its question is changed by hand: hidden, it isn't posted.
export function withDraft(
  form: Form,
  answers: Answers,
  draft: { saved: Answers; prefilled: Answers | null },
  { details, leaveOut }: { details: Answers; leaveOut?: readonly string[] },
): Answers {
  const typed = openingAnswers({ ...offeredDraft(form, draft), prefill: details, leaveOut }).answers;
  const kept = keptOpen(form, answers, {});
  const { saved, counted } = mergeAnswers(form, answers, {
    answers: postedAnswers(form, typed, kept),
    changed: changedAnswers(form, details, typed, kept),
  });
  const joined = { ...answers };
  for (const id of counted) if (Object.hasOwn(saved, id)) joined[id] = saved[id];
  if (counted.includes("referral")) joined.referralOther = saved.referralOther ?? "";
  return joined;
}
