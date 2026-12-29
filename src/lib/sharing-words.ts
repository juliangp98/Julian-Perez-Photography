// What a client wrote about sharing their photos online, read off a
// questionnaire's stored answers, and how it bears on the answer Julian noted
// (src/lib/sharing.ts). The questions are the ones marked `sharing` in
// questionnaires.ts. Server-side: it loads every questionnaire. Pure.
//
// Nothing they write turns a yes on. A no or a limit holds his yes until he
// says he checked it with them, and again whenever it reads differently. So
// does a no or a limit on another session of the booking, or on another
// project of theirs the same day.

import { createHash } from "node:crypto";
import { formatHumanDate, studioDayOf } from "./field-format";
import type { DraftMade } from "./journal-words";
import { snapshotAnswers } from "./project-files";
import { firstName } from "./project-name";
import { formatVal } from "./questionnaire-digest";
import {
  answerLabel,
  conditionsOf,
  evaluateShowIf,
  inTodaysWords,
  isAnswerEmpty,
  listQuestionnaires,
  type Field,
  type Questionnaire,
} from "./questionnaires";
import { readSections } from "./retired-questions";
import {
  NOT_ASKED,
  SHARING_ANSWERS,
  SHARING_KEYS,
  type OnlineSharing,
  type SharingFields,
  type SharingLine,
  type SharingView,
} from "./sharing";

// What the rule reads of a project.
export type SharingRow = {
  id: string;
  clientName?: string;
  partnerName?: string;
  questionnaireSnapshot?: string;
  questionnairePending?: string;
  onlineSharing?: OnlineSharing | null;
  statusHistory?: readonly { changedAt?: string; journal?: string }[];
};

export type SharingSaid = { kind: "yes" | "no" | "limits"; lines: SharingLine[]; print: string };

const print = (parts: unknown) => createHash("sha256").update(JSON.stringify(parts)).digest("base64url").slice(0, 22);

// The sharing questions of every form, each once with the form it's on: the ones
// asked now, then the ones no longer asked, since a no given to one still holds.
// A project whose service changed after they answered still holds the answers
// to the form it had.
type Asked = { field: Field; form: Questionnaire };
let questions: Asked[] | undefined;
function sharingQuestions(): Asked[] {
  if (questions) return questions;
  const forms = listQuestionnaires();
  const on = (sectionsOf: (form: Questionnaire) => Questionnaire["sections"]) =>
    forms.flatMap((form) => sectionsOf(form).flatMap((s) => s.fields.filter((f) => f.sharing).map((field) => ({ field, form }))));
  const asked = new Map(on((form) => form.sections).map((q) => [q.field.id, q]));
  for (const q of on(readSections)) if (!asked.has(q.field.id)) asked.set(q.field.id, q);
  return (questions = [...asked.values()]);
}

// "None" in a box that asks for limits is no limit, however it's put. The whole
// answer has to say so: "Nothing with my ex in it" is one.
const NO_LIMIT = new RegExp(
  "^(?:(?:no|none|nope|nah|nothing|n/?a|not really|not(?= that)|all good)(?:[\\s,.!\u2013\u2014-]+(?:" +
    [
      "no|none|nothing|limits|restrictions|really|specific|in particular|at all|comes to mind",
      "(?:that )?(?:i|we) can think of|(?:is )?off[- ]limits|all good|(?:i['\u2019]m|we['\u2019]re) good|thanks|thank you",
    ].join("|") +
    "))*|-)[\\s.!]*$",
  "i",
);

// How an answer to a yes-or-no question about sharing starts, in today's
// words or an earlier form's.
const kindOf = (text: string): SharingSaid["kind"] =>
  /^no\b/i.test(text) ? "no" : /^yes\b/i.test(text) ? "yes" : "limits";

// Whether a follow-up belongs to an answer they've since changed: the question
// that opens it has a yes or a no now. One whose opener has no answer in this
// set (what's left of a set waiting for review), or has one the form has since
// reworded, still counts, as in closedIn (questionnaire-merge.ts).
function leftOver({ field, form }: Asked, answers: Record<string, unknown>): boolean {
  const now = inTodaysWords(form, answers) as Record<string, string>;
  return conditionsOf(field.showIf).some(
    (clause) => !evaluateShowIf(clause, now) && kindOf(formatVal(answers[clause.id])) !== "limits",
  );
}

// What these answers say about sharing, or null when they say nothing.
export function sharingSaid(snapshot: string | undefined): SharingSaid | null {
  const answers = snapshotAnswers(snapshot);
  const said = sharingQuestions()
    .filter((q) => !isAnswerEmpty(q.field.type, answers[q.field.id]) && !leftOver(q, answers))
    .map(({ field }) => ({ field, text: formatVal(answers[field.id]) }))
    .filter(({ field, text }) => text && (field.type === "radio" || !NO_LIMIT.test(text)));
  if (!said.length) return null;
  const kinds = said.map(({ field, text }) => (field.type === "radio" ? kindOf(text) : "limits"));
  return {
    kind: kinds.includes("no") ? "no" : kinds.includes("limits") ? "limits" : "yes",
    lines: said.map(({ field, text }) => ({ label: answerLabel(field), text })),
    print: print(said.map(({ field, text }) => [field.id, text])),
  };
}

// A no or a limit another project holds, in their words, his, or both; null
// when it has neither.
function otherSays(row: SharingRow): { lines: SharingLine[]; print: string } | null {
  const said = sharingSaid(row.questionnaireSnapshot);
  const theirs = said && said.kind !== "yes" ? said : null;
  const noted = row.onlineSharing;
  const his = noted?.answer === "no" || noted?.answer === "limits" ? noted : null;
  if (!theirs && !his) return null;
  const answer = SHARING_ANSWERS.find((a) => a.value === his?.answer)?.label;
  return {
    lines: [
      ...(his ? [{ label: "You noted", text: [answer, his.note].filter(Boolean).join(". ") }] : []),
      ...(theirs?.lines ?? []),
    ],
    print: print([theirs?.print ?? "", his?.answer ?? "", his?.note ?? ""]),
  };
}

const namesOn = (row: SharingRow) => ({
  client: firstName(row.clientName)?.toLowerCase() ?? "",
  partner: firstName(row.partnerName)?.toLowerCase() ?? "",
});

// His saved answer as it stands for the people on the project now. Once one of
// them has another name, or is gone, the yes, that first name and what he
// checked with them have to be asked for again; a no stays a no, and a name
// added later changes nothing.
function standing(record: SharingRow): { fields: SharingFields; saw: Record<string, string>; moved: boolean } {
  const saved = record.onlineSharing;
  if (!saved) return { fields: NOT_ASKED, saw: {}, moved: false };
  const now = namesOn(record);
  const other = (who: "client" | "partner") => !!saved.names?.[who] && saved.names[who] !== now[who];
  const [client, partner] = [other("client"), other("partner")];
  const fields: SharingFields = {
    answer: (client || partner) && saved.answer !== "no" ? "" : saved.answer,
    client: saved.client && !client,
    partner: saved.partner && !partner,
    kids: saved.kids,
    note: saved.note,
  };
  return {
    fields,
    saw: client || partner ? {} : (saved.saw ?? {}),
    moved: fields.answer !== saved.answer || fields.client !== saved.client || fields.partner !== saved.partner,
  };
}

function read(record: SharingRow, near: readonly SharingRow[]) {
  const said = sharingSaid(record.questionnaireSnapshot);
  const rows = near.filter((row) => row.id !== record.id);
  const others = rows.flatMap((row) => {
    const says = otherSays(row);
    return says ? [{ row, ...says }] : [];
  });
  // Answers waiting for review: here, anything about sharing; on another
  // project, a no or a limit, as with the answers it has.
  const held = [record, ...rows].flatMap((row) => {
    const waiting = sharingSaid(row.questionnairePending);
    return waiting && (row === record || waiting.kind !== "yes") ? [{ row, print: waiting.print, no: waiting.kind !== "yes" }] : [];
  });
  // Every no and limit there is to check with them, by its project.
  const toCheck: Record<string, string> = Object.fromEntries([
    ...(said && said.kind !== "yes" ? [[record.id, said.print]] : []),
    ...others.map((o) => [o.row.id, o.print]),
  ]);
  const inOrder = (entries: [string, string][]) => entries.sort(([a], [b]) => (a < b ? -1 : 1));
  const seen = print([
    said?.print ?? "",
    inOrder(held.map((h) => [h.row.id, h.print])),
    inOrder(Object.entries(toCheck)),
    namesOn(record),
  ]);
  return { said, held, others, toCheck, seen };
}

// A fingerprint of everything of theirs the form shows, and of the names on the
// project, which a save names.
export const sharingSeen = (record: SharingRow, near: readonly SharingRow[]): string => read(record, near).seen;

// The journal posts drafted from a project, the newest first, each by its title
// and the studio's day it was made. The same title drafted twice in a day is one.
function draftsMade(row: SharingRow, from?: string): DraftMade[] {
  const made = (row.statusHistory ?? []).flatMap(({ journal, changedAt }) =>
    journal ? [{ title: journal, day: formatHumanDate(studioDayOf(changedAt ?? "")), ...(from ? { from } : {}) }] : [],
  );
  return made.filter((d, i) => made.findIndex((o) => o.title === d.title && o.day === d.day) === i).reverse();
}

// What the project's form shows. `nameOf` names another project.
export function sharingView<R extends SharingRow>(record: SharingRow, near: readonly R[], nameOf: (row: R) => string): SharingView {
  const { said, held, others, toCheck, seen } = read(record, near);
  const { fields, saw, moved } = standing(record);
  const checks = Object.entries(toCheck);
  // One about several sessions is noted on each, and named once here, as this
  // project's own when it's on it.
  const drafts = [...draftsMade(record), ...near.filter((row) => row.id !== record.id).flatMap((row) => draftsMade(row, nameOf(row)))];
  return {
    saved: fields,
    moved,
    at: record.onlineSharing?.at ?? "",
    seen,
    said: said?.lines ?? [],
    saidNo: said?.kind === "no",
    others: others.map((o) => ({ id: o.row.id, name: nameOf(o.row as R), lines: o.lines })),
    held: held.map((h) => (h.row.id === record.id ? "" : nameOf(h.row as R))),
    heldNo: held.some((h) => h.no),
    check: !checks.length ? "none" : checks.every(([id, p]) => saw[id] === p) ? "checked" : "waiting",
    drafts: drafts.filter((d, i) => drafts.findIndex((o) => o.title === d.title && o.day === d.day) === i),
  };
}

// The saved answer, when a save says what it says already: the same choices and
// note and, with `checked`, nothing of theirs he hasn't checked. The same save
// sent twice does, so one whose first answer was lost isn't told that he
// changed it himself. Null when it would change something, and when the answer
// no longer stands for the people on the project now (standing): the same words
// are then a new answer, for someone else.
export function sharingStored(
  record: SharingRow,
  near: readonly SharingRow[],
  fields: SharingFields,
  checked: boolean,
): OnlineSharing | null {
  const saved = record.onlineSharing;
  if (!saved || SHARING_KEYS.some((k) => (k === "note" ? fields.note.trim() !== saved.note : fields[k] !== saved[k]))) {
    return null;
  }
  const { saw, moved } = standing(record);
  const unread = checked && Object.entries(read(record, near).toCheck).some(([id, print]) => saw[id] !== print);
  return moved || unread ? null : saved;
}

// What a save stores. Only `checked`, his word that he asked them, takes their
// words as read; any other save keeps what he had checked before, so editing the
// note never confirms a no he hasn't read. The answer is stored for the people
// on the project before the save, the ones it was picked beside: one renamed in
// the same save (`after`) is asked again. A name that save fills in counts.
export function nextSharing(
  record: SharingRow,
  near: readonly SharingRow[],
  fields: SharingFields,
  checked: boolean,
  at: string,
  after: Pick<SharingRow, "clientName" | "partnerName"> = {},
): OnlineSharing {
  const { toCheck } = read(record, near);
  const before = standing(record).saw;
  const saw = checked ? toCheck : Object.fromEntries(Object.entries(before).filter(([id]) => id in toCheck));
  const [was, now] = [namesOn(record), namesOn({ ...record, ...after })];
  const names = { client: was.client || now.client, partner: was.partner || now.partner };
  return { ...fields, note: fields.note.trim(), saw, at, names };
}
