// How a questionnaire's new answers join the ones a project already has. One
// rule for every way they come: sent by the client or partner signed in, who
// saw the earlier answers; sent from the emailed link, which never shows
// them; and held answers Julian accepts. Also what the emailed link's form
// may be told of the earlier answers, which is only which questions they
// answer and open, by id. Pure, and safe in the browser, so the form decides
// what it shows by the same rules the submit checks it with: it's given the
// form, and imports the rules alone.

import {
  conditionsOf,
  evaluateShowIf,
  inTodaysWords,
  isAnswerEmpty,
  parseFiles,
  type Field,
  type FieldType,
  type Questionnaire,
  type Section,
  type ShowIf,
  type ShowIfClause,
} from "./questionnaire-rules";

export type Answer = string | string[];
// Answers by question id.
export type Answers = Record<string, Answer>;
// The project's own word on what a form also asks: the client's name, email
// and phone, the partner's name, the date, the guest count and the package,
// under the ids the forms ask them by. Only the ones the project has.
export type Details = Answers;

type Form = Pick<Questionnaire, "sections">;

const fieldsOf = (q: Form): Field[] => q.sections.flatMap((s) => s.fields);
const typesOf = (q: Form) => new Map<string, FieldType>(fieldsOf(q).map((f) => [f.id, f.type]));

// What kind of question each id is: the form's own word, and for one it doesn't
// ask, what these answers to it are, the first that says. A page opened before
// a question went, or a set held since, still has files and ticks for it.
export function kindsOf(q: Form, ...given: readonly Answers[]): (id: string) => FieldType | undefined {
  const types = typesOf(q);
  const told = (value: unknown) => (Array.isArray(value) ? "checkbox" : parseFiles(value).length ? "file" : undefined);
  return (id) => types.get(id) ?? given.map((answers) => told(answers[id])).find((type) => type !== undefined);
}

// Whether a new answer of this kind may only add to the one there, as files and
// ticks do from anyone who wasn't shown those, and never settles the question.
export const onlyAdds = (type: FieldType | undefined): boolean => type === "file" || type === "checkbox";

// Whether an answer says nothing: none, blank text, an empty list, or a list
// of no files.
export function isBlankAnswer(value: unknown, type: FieldType = "text"): boolean {
  if (value === null || isAnswerEmpty(type, value)) return true;
  return [value].flat().every((v) => typeof v === "string" && !v.trim());
}

// What an answer says, in one form: a single choice comes as text or as a
// list of one, ticked boxes in the order they were ticked, files with their
// sizes, and an email in any case. The form keeps a fingerprint of it beside
// each change (saved-answers.ts).
export function said(id: string, value: unknown, type: FieldType | undefined): string {
  if (isBlankAnswer(value, type)) return "[]";
  if (type === "file") return JSON.stringify(parseFiles(value).map((f) => f.url).sort());
  const parts = [value].flat().map((v) => String(v).trim());
  const list = Array.isArray(value) ? parts.filter(Boolean).sort() : parts;
  return JSON.stringify(id === "email" ? list.map((v) => v.toLowerCase()) : list);
}

// Whether two answers to a question say the same.
export function sameAnswer(id: string, a: unknown, b: unknown, type?: FieldType): boolean {
  return said(id, a, type) === said(id, b, type);
}

// The answers the form can show, of those given, in the words its choices have
// now (inTodaysWords). A choice it doesn't offer (its option went, a package is
// no longer sold, or a sibling form asks the same question its own way) shows
// as nothing picked, can't be taken off, and can hide or show the questions
// that follow from it. It's left out, and the form asks again. A package
// question with no choices offers none, rather than taking any.
export function offeredAnswers(given: Answers, q: Form): Answers {
  const answers = inTodaysWords(q, given);
  for (const field of fieldsOf(q)) {
    const { id, type } = field;
    const options = type === "package" ? (field.options ?? []) : field.options;
    const value = answers[id];
    if (!options || !["radio", "select", "checkbox", "package"].includes(type) || value === undefined) continue;
    const picked = [value].flat().filter((v) => v !== "");
    const offered = picked.filter((v) => options.includes(v));
    if (offered.length === picked.length) continue;
    if (offered.length) answers[id] = offered;
    else delete answers[id];
  }
  return answers;
}

// ── What a form shows ──

// What the emailed link's form is told of the answers a project has: the
// questions that must be answered and are (`answered`), and the sections, by
// title, and follow-up questions, by id, their answers open. Where a rule has
// several conditions, each one they meet is named by its place ("Album#2",
// namedConditions), since the visitor may answer one of them here. Never an
// answer.
export type KeptOpen = { answered: string[]; sections: string[]; fields: string[] };

// A rule's conditions, each with what KeptOpen calls it.
function namedConditions(name: string, rule: ShowIf | undefined): [string, ShowIfClause][] {
  const all = conditionsOf(rule);
  return all.map((clause, i) => [all.length > 1 ? `${name}#${i + 1}` : name, clause]);
}

// Whether one condition holds, by the question that decides it. While that one
// is blank here, the kept answer decides (`keptOpen`), and a ticked box adds to
// the ones ticked before.
function opens(
  clause: ShowIfClause,
  answers: Answers,
  types: Map<string, FieldType>,
  keptOpen: boolean | undefined,
): boolean {
  const here = evaluateShowIf(clause, answers);
  if (keptOpen === undefined) return here;
  const type = types.get(clause.id);
  if (isBlankAnswer(answers[clause.id], type)) return keptOpen;
  if (type !== "checkbox") return here;
  return clause.equals !== undefined || clause.equalsAny !== undefined ? here || keptOpen : here && keptOpen;
}

// The sections a form shows with these answers, each with only the questions
// it shows: the one rule for the page, the submit's check, the alert, the plans
// and the merge. A question that's hidden decides nothing, so what follows from
// it is hidden or shown as if it had no answer, again and again until nothing
// changes: a follow-up never outlives the question that opened it. `kept` is
// the emailed link's word on the answers it doesn't have.
export function shownSections(q: Form, given: Answers, kept?: KeptOpen): Section[] {
  const types = typesOf(q);
  const answers = inTodaysWords(q, given);
  let hidden = new Set<string>();
  // One pass for each question that can hide the next, and one that changes
  // nothing.
  for (let pass = 0; ; pass++) {
    const deciding = Object.fromEntries(Object.entries(answers).filter(([id]) => !hidden.has(id)));
    const open = (name: string, rule: ShowIf | undefined, met: readonly string[] | undefined) =>
      namedConditions(name, rule).every(([key, clause]) =>
        opens(clause, deciding, types, hidden.has(clause.id) ? undefined : met?.includes(key)),
      );
    const sections = q.sections
      .filter((s) => open(s.title, s.showIf, kept?.sections))
      .map((s) => ({ ...s, fields: s.fields.filter((f) => open(f.id, f.showIf, kept?.fields)) }));
    const shown = new Set(sections.flatMap((s) => s.fields.map((f) => f.id)));
    const now = new Set([...types.keys()].filter((id) => !shown.has(id)));
    if (pass > types.size || (now.size === hidden.size && [...now].every((id) => hidden.has(id)))) return sections;
    hidden = now;
  }
}

// The first question a form shows that must be answered and isn't, here or
// among the kept answers, in the order it shows them; null when every one is.
// The form's own check, the submit route and the plan PDF route all ask this.
export function firstUnanswered(
  q: Form,
  answers: Answers,
  kept?: KeptOpen,
): { section: string; field: Field } | null {
  for (const { title, fields } of shownSections(q, answers, kept)) {
    const field = fields.find(
      (f) => f.required && isAnswerEmpty(f.type, answers[f.id]) && !kept?.answered.includes(f.id),
    );
    if (field) return { section: title, field };
  }
  return null;
}

// The questions a form shows whose answers differ from what it opened with
// (`base`), one left empty included: what the visitor changed. The detail
// beside how they found Julian goes by the question it belongs to.
export function changedAnswers(q: Form, base: Answers, answers: Answers, kept?: KeptOpen): string[] {
  const ids = shownSections(q, answers, kept).flatMap((s) => s.fields.map((f) => [f.id, f.type] as const));
  if (ids.some(([id]) => id === "referral")) ids.push([REFERRAL_DETAIL, "text"]);
  return ids.filter(([id, type]) => !sameAnswer(id, base[id], answers[id], type)).map(([id]) => id);
}

// ── What a project has ──

// A project's answers as a form reads them: the project's own word on a
// detail before the answer to it, except the details in `but`, and only
// choices the form offers. A package the form doesn't offer (a bundle's name)
// leaves the answer.
function asRead(q: Form, saved: Answers, details: Details, but?: ReadonlySet<string>): Answers {
  const own = Object.entries(offeredAnswers(details, q)).filter(([id, v]) => !isBlankAnswer(v) && !but?.has(id));
  return offeredAnswers({ ...saved, ...Object.fromEntries(own) }, q);
}

// What a signed-in client's or partner's form opens with: their earlier
// answers, the project's own details over them.
export function earlierAnswers(q: Form, saved: Answers, details: Details): Answers {
  return asRead(q, saved, details);
}

// What the emailed link's form is told of a project's answers (KeptOpen).
export function keptOpen(q: Form, saved: Answers, details: Details): KeptOpen {
  const read = asRead(q, saved, details);
  const met = (name: string, rule: ShowIf | undefined) =>
    namedConditions(name, rule).flatMap(([key, clause]) => (evaluateShowIf(clause, read) ? [key] : []));
  return {
    answered: fieldsOf(q)
      .filter((f) => f.required && !isBlankAnswer(read[f.id], f.type))
      .map((f) => f.id),
    sections: q.sections.flatMap((s) => met(s.title, s.showIf)),
    fields: fieldsOf(q).flatMap((f) => met(f.id, f.showIf)),
  };
}

// ── The merge ──

// What came. `changed` are the questions the visitor changed from what the
// form opened with, or none said (a page from before the form said), when
// every one posted counts. `opened` are the questions a signed-in form opened
// with an answer to, and only the route may pass it, once the sign-in is the
// project's client or partner: without it the answers only add. `keepsHidden`
// is for answers Julian accepts, which take nothing away: one they hide stays
// saved, and is only left out of what a form reads. `standing` are the
// details the project keeps though these give another (a booked project's date
// and package, and a surprise's): what they gave is saved, and the project's
// own word is what a form reads, so an answer only their package would hide
// stays.
export type Sent = {
  answers: Answers;
  changed?: readonly string[];
  opened?: readonly string[];
  keepsHidden?: boolean;
  standing?: readonly string[];
};

// One answer the merge changed: what it was and what it is now, either absent
// for none.
export type AnswerChange = { id: string; was?: Answer; now?: Answer };

export type Merged = {
  // The answers to save.
  saved: Answers;
  // The same as a form reads them, the project's own word on each detail the
  // visitor left alone, without the ones another answer closes (closedIn):
  // what the required questions are checked on, and what the plan PDF is drawn
  // with.
  read: Answers;
  // What changed, in the form's order. An unchanged detail saved for the
  // first time isn't a change.
  changes: AnswerChange[];
  // The posted answers that count as the visitor's own word, which alone
  // reach the project's date, package, partner's name and guest count, but for
  // a guest count carried onto a surprise's short form (joinAnswers in
  // clients.ts).
  counted: string[];
  // The questions these answers settled, whatever was there before: each one
  // answered anew, cleared or hidden. Not one whose files or ticks were only
  // added to.
  settled: string[];
};

// The detail beside how they found Julian: no form lists it as a question.
const REFERRAL_DETAIL = "referralOther";

// An answer added to the one there: files and ticked boxes join it, once
// each, and anything else takes its place. `word` is a choice in today's words,
// so one ticked before they changed isn't there twice.
function addedTo(was: Answer | undefined, now: Answer, type: FieldType | undefined, word = (v: string) => v): Answer {
  if (isBlankAnswer(was, type)) return now;
  if (type === "checkbox") {
    const picks = [was!, now].flat().filter((v) => v.trim());
    return picks.filter((v, i) => picks.findIndex((other) => word(other) === word(v)) === i);
  }
  if (type !== "file") return now;
  const files = parseFiles(was);
  const more = parseFiles(now).filter((f) => !files.some((g) => g.url === f.url));
  return more.length ? JSON.stringify([...files, ...more]) : was!;
}

// The questions the answers close: one that decides each has another answer,
// or is closed itself and so counts as having none. One whose opener has no
// answer, or one the form no longer offers, isn't closed: nobody has said no.
function closedIn(q: Form, answers: Answers): Set<string> {
  const types = typesOf(q);
  const closed = new Set<string>();
  const shuts = (rule: ShowIf | undefined) =>
    conditionsOf(rule).some((clause) => {
      if (closed.has(clause.id)) return !evaluateShowIf(clause, {});
      return !isBlankAnswer(answers[clause.id], types.get(clause.id)) && !evaluateShowIf(clause, answers);
    });
  for (let size = -1; size !== closed.size; ) {
    size = closed.size;
    for (const s of q.sections) {
      for (const f of s.fields) if (shuts(s.showIf) || shuts(f.showIf)) closed.add(f.id);
    }
  }
  return closed;
}

// Joins what came to what a project has (`stored`).
// - Only an answer the visitor changed replaces one that's there. One left as
//   the form showed it changes nothing, and is saved where there was none.
// - With `opened`, a changed answer that came back empty is cleared, and a
//   list of files or ticks is taken as it came. Without, a blank one changes
//   nothing, and files and ticks are added to what's there.
// - An answer that a change hides goes with it, again and again until none is
//   hidden, since a hidden question can hide another. One whose question the
//   project hid already (Julian changed its package, say) stays, one sent from
//   a form opened before that included, as does an answer to a question this
//   form doesn't ask, and any one hidden with `keepsHidden`.
// - A choice in the words it had before is the same choice (inTodaysWords), so
//   picking it again is no change. Each is saved in the words it was picked in.
export function mergeAnswers(q: Form, stored: Answers, sent: Sent, details: Details = {}): Merged {
  const types = typesOf(q);
  const typeOf = kindsOf(q, stored, sent.answers);
  const has = (answers: Answers, id: string) => !isBlankAnswer(answers[id], types.get(id));
  const wordOn = (id: string) => (v: string) => inTodaysWords(q, { [id]: v })[id];
  const mine = (id: string) => !sent.changed || sent.changed.includes(id);
  const saved: Answers = { ...stored };
  const posted = Object.keys(sent.answers).filter((id) => has(sent.answers, id));
  const counted = posted.filter(mine);
  const cleared = new Set<string>();

  for (const id of posted) {
    if (has(stored, id) && !mine(id)) continue;
    saved[id] = sent.opened ? sent.answers[id] : addedTo(stored[id], sent.answers[id], typeOf(id), wordOn(id));
  }
  if (sent.opened && sent.changed) {
    for (const id of sent.changed) {
      if (!has(sent.answers, id) && sent.opened.includes(id)) cleared.add(id);
    }
  }
  // Another answer to how they found Julian leaves the last one's detail
  // behind.
  const found = counted.includes("referral") && !sameAnswer("referral", stored.referral, saved.referral);
  if (found && !has(sent.answers, REFERRAL_DETAIL)) cleared.add(REFERRAL_DETAIL);
  for (const id of cleared) delete saved[id];

  const theirs = new Set([...counted, ...cleared].filter((id) => !sent.standing?.includes(id)));
  const shownBy = (answers: Answers) => new Set(shownSections(q, answers).flatMap((s) => s.fields.map((f) => f.id)));
  const before = shownBy(asRead(q, stored, details));
  const showing = sent.keepsHidden ? { ...saved } : saved;
  // A detail the project keeps reads as its own word, or as the answer it had
  // where the form no longer offers that (an earlier package's name).
  const kept = Object.fromEntries((sent.standing ?? []).filter((id) => has(stored, id)).map((id) => [id, stored[id]]));
  const readNow = () => asRead(q, { ...showing, ...kept }, details, theirs);
  let read = readNow();
  for (;;) {
    const shown = shownBy(read);
    const hidden = [...before].filter((id) => Object.hasOwn(showing, id) && !shown.has(id));
    if (!hidden.length) break;
    for (const id of hidden) delete showing[id];
    read = readNow();
  }
  // One saved behind an answer that closes it is never read back, whenever it
  // was hidden: a plan would print it beside the answer that says otherwise.
  const closed = closedIn(q, read);
  read = Object.fromEntries(Object.entries(read).filter(([id]) => !closed.has(id)));

  const order = [...new Set([...types.keys(), ...Object.keys(stored), ...Object.keys(saved)])];
  const adds = (id: string) => !sent.opened && onlyAdds(typeOf(id));
  const settled = order.filter(
    (id) => cleared.has(id) || (counted.includes(id) && !adds(id)) || (has(stored, id) && !has(saved, id)),
  );
  const [then, since] = [stored, saved].map((answers) => inTodaysWords(q, answers));
  const changes = order.flatMap((id): AnswerChange[] => {
    const [was, now] = [stored, saved].map((from) => (has(from, id) ? from[id] : undefined));
    if (sameAnswer(id, then[id], since[id], typeOf(id)) || (was === undefined && !mine(id))) return [];
    return [{ id, ...(was === undefined ? {} : { was }), ...(now === undefined ? {} : { now }) }];
  });
  return { saved, read, changes, counted, settled };
}

// The questions a set answers otherwise than the project does: what counts as
// changed when Julian accepts answers held for review.
export function differingAnswers(q: Form, stored: Answers, set: Answers): string[] {
  const types = typesOf(q);
  const [had, given] = [stored, set].map((answers) => inTodaysWords(q, answers));
  return Object.keys(set).filter((id) => !sameAnswer(id, had[id], given[id], types.get(id)));
}

// ── Answers held for review ──

// Who a held set came from: Accept reads the names from their side by these,
// so they stay with whatever is left of it.
const SENDER = ["fullName", "email"];

// What's left of a set held for review once the client's or partner's own
// answers were saved (`merged`): it loses each question they settled, and each
// whose answer the project now has. While the project's answers are from
// another address, the partner's name stays with who sent the set, since the
// two names are each other's from their side. Null when nothing is left but
// who sent it.
export function leftOfHeld(q: Form, held: Answers, merged: Pick<Merged, "saved" | "settled">): Answers | null {
  const types = typesOf(q);
  const typeOf = kindsOf(q, held);
  const [saved, set] = [merged.saved, held].map((answers) => inTodaysWords(q, answers));
  const waiting = ([id]: [string, Answer]) => {
    const type = typeOf(id);
    return !merged.settled.includes(id) && !sameAnswer(id, saved[id], addedTo(saved[id], set[id], type), type);
  };
  const names = sameAnswer("email", merged.saved.email, held.email) ? SENDER : [...SENDER, "partnerFullName"];
  const given = Object.entries(held).filter(([id, answer]) => !isBlankAnswer(answer, types.get(id)));
  if (!given.some((one) => !SENDER.includes(one[0]) && waiting(one))) return null;
  return Object.fromEntries(given.filter((one) => names.includes(one[0]) || waiting(one)));
}
