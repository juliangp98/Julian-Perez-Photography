// What every questionnaire shares, apart from the questions themselves: the
// shape of a form, which services have one, and the few rules a form follows in
// the browser. A page loads this and the one form it shows, so nothing here may
// import the forms (src/lib/questionnaires.ts) or a price.

import { firstName } from "./first-name";
import type { ServiceSlug } from "./types";

// The services with a questionnaire, in the order they're listed. The forms are
// QUESTIONNAIRES in questionnaires.ts, which can't miss one of these or add one.
export const QUESTIONNAIRE_SLUGS = [
  "weddings",
  "wedding-films",
  "engagements-couples",
  "cultural-milestones",
  "family-portraits",
  "family-celebrations",
  "corporate-community-events",
  "brand-commercial",
  "concerts-performances",
  "maternity",
  "newborn",
  "portraiture",
  "graduation",
  "corporate-headshots",
] as const satisfies readonly ServiceSlug[];

export type QuestionnaireSlug = (typeof QUESTIONNAIRE_SLUGS)[number];

// Whether a service has a questionnaire, for a link to one.
export function hasQuestionnaire(slug: string): slug is QuestionnaireSlug {
  return (QUESTIONNAIRE_SLUGS as readonly string[]).includes(slug);
}

export type FieldType =
  | "text"
  | "textarea"
  | "email"
  | "tel"
  | "date"
  | "time"
  | "number"
  | "location" // address / venue field with Google-Places autocomplete (free text retained)
  | "select"
  | "radio"
  | "checkbox"
  | "package" // one of the service's packages, or "Still deciding"
  | "file"; // uploads to Vercel Blob; value is a JSON-encoded { url, name, size }[]

// One condition of a rule that shows or hides a question or a whole section by
// the answer to another question, most often the booked package, so the form
// can scale to scope (e.g. hide the Reception section when an elopement Mini is
// selected).
//
//   equals       — show when parent value === this string
//   equalsAny    — show when parent value matches any of these strings
//   notEquals    — show when parent has been answered AND value !== this
//   notEqualsAny — show when parent has been answered AND value ∉ list
//
// `equals`/`equalsAny` default to HIDDEN until the parent is answered.
// `notEquals`/`notEqualsAny` default to VISIBLE when the parent is unset, so
// scope-narrowing rules don't accidentally hide everything before the user
// picks a package.
export type ShowIfClause = {
  id: string;
  equals?: string;
  equalsAny?: string[];
  notEquals?: string;
  notEqualsAny?: string[];
};

// A question's or a section's rule: one condition, or several that must all
// hold. How a form follows them, and hides what a hidden question opened, is
// shownSections in questionnaire-merge.ts, the one rule for the page, the
// submit's check and every read-out that goes by them.
export type ShowIf = ShowIfClause | { all: readonly ShowIfClause[] };

// The two names a couple's form asks for: whoever fills it in, then their
// partner.
type CoupleName = "fullName" | "partnerFullName";

export type Field = {
  id: string;
  label: string;
  // A question about one of a couple goes by the first name typed for them,
  // `what` after it ("Alex's parents' names"); `label` asks it before there's
  // a name (askedField).
  named?: { by: CoupleName; what: string };
  // What the answer is called wherever it's read back, when how it's asked
  // depends on who fills in the form (answerLabel).
  readAs?: string;
  type: FieldType;
  required?: boolean;
  placeholder?: string;
  help?: string;
  // The help line for a project that keeps the prices before the catalog's,
  // when it names a price (pricedHelp) or what one covered. formAtPrices puts
  // it in place of `help`, or takes it off.
  earlierHelp?: string;
  options?: string[]; // for select / radio / checkbox / package
  // Choices whose words changed: the words an answer may have been saved in,
  // and the choice they are now (inTodaysWords). Rules name today's words.
  // Never a package's name: those are the service's own, and an old one is
  // asked again rather than taken for another.
  reworded?: Readonly<Record<string, string>>;
  showIf?: ShowIf;
  // About the booking itself (the tier, an add-on, a bundle) rather than the
  // shoot. A second photographer's read of the answers leaves these out.
  booking?: boolean;
  // Asked with a promise that the answer goes no further. A second
  // photographer's read of the answers leaves it out too.
  confidential?: boolean;
  // Asks what may be shared online, or what to leave out. A no or a limit
  // written here holds the answer noted on the project
  // (src/lib/sharing-words.ts).
  sharing?: boolean;
  // File-field-only options:
  // How what's sent prints on Julian's shoot plan: small pictures to go by, six
  // to a page, or a full page each for something to be read (a floor plan, a
  // timeline). A PDF is always full pages. Every file field says which.
  prints?: "pictures" | "pages";
  accept?: string; // passed to <input accept="…">, defaults to images + PDFs
  maxFiles?: number; // defaults to 10
  maxFileSizeMb?: number; // defaults to 10
};

export type Section = {
  title: string;
  description?: string;
  fields: Field[];
  showIf?: ShowIf;
};

export type Questionnaire = {
  slug: ServiceSlug;
  title: string;
  intro: string;
  estimatedMinutes: number;
  sections: Section[];
};

// A question as the form asks it: one about one of the couple goes by their
// first name once it's typed, unless the two share it.
export function askedField(field: Field, answers: Record<string, unknown>): Field {
  if (!field.named) return field;
  const typed = (id: CoupleName) => firstName(typeof answers[id] === "string" ? (answers[id] as string) : undefined);
  const [name, other] =
    field.named.by === "fullName"
      ? [typed("fullName"), typed("partnerFullName")]
      : [typed("partnerFullName"), typed("fullName")];
  if (!name || name.toLowerCase() === other?.toLowerCase()) return field;
  return { ...field, label: `${name}'s ${field.named.what}` };
}

// A rule's conditions: none for no rule, which always shows.
export function conditionsOf(rule: ShowIf | undefined): readonly ShowIfClause[] {
  if (!rule) return [];
  return "all" in rule ? rule.all : [rule];
}

// Whether a rule holds for these answers, each read as it stands. What a form
// shows also depends on whether the deciding question shows itself, so ask
// shownSections (questionnaire-merge.ts) for that.
export function evaluateShowIf(
  rule: ShowIf | undefined,
  state: Record<string, string | string[] | undefined>,
): boolean {
  return conditionsOf(rule).every((clause) => holds(clause, state[clause.id]));
}

function holds(clause: ShowIfClause, v: string | string[] | undefined): boolean {
  const matches = (target: string): boolean => {
    if (v === undefined) return false;
    return Array.isArray(v) ? v.includes(target) : v === target;
  };
  if (clause.equals !== undefined) return matches(clause.equals);
  if (clause.equalsAny !== undefined) return clause.equalsAny.some(matches);
  if (clause.notEquals !== undefined) {
    if (v === undefined || v === "") return true;
    return !matches(clause.notEquals);
  }
  if (clause.notEqualsAny !== undefined) {
    if (v === undefined || v === "") return true;
    return !clause.notEqualsAny.some(matches);
  }
  return true;
}

// The answers with each choice in the words its form has for it now. An answer
// is saved as its choice's own words, so one from before they changed is read
// through this wherever it has to match the form: to tick its choice, to be
// told apart from another answer, and to satisfy a rule. Where an answer is
// only read back it stays as it was saved, since those are the words they
// picked, and today's may say more (a studio that has since become an add-on).
export function inTodaysWords<A extends Record<string, unknown>>(form: Pick<Questionnaire, "sections">, answers: A): A {
  const now: Record<string, unknown> = { ...answers };
  for (const { id, reworded } of form.sections.flatMap((s) => s.fields)) {
    if (!reworded || !Object.hasOwn(answers, id)) continue;
    const word = (v: unknown) => (typeof v === "string" && Object.hasOwn(reworded, v) ? reworded[v] : v);
    const said = answers[id];
    now[id] = Array.isArray(said) ? [...new Set(said.map(word))] : word(said);
  }
  return now as A;
}

// One uploaded file in a file field's answer. The field's value is these as a
// JSON-encoded string, so it fits the string | string[] answer type.
export type UploadedFile = { url: string; name: string; size?: number };

// The files in a file field's value: [] for anything that isn't a JSON array,
// and entries without a string url and name are dropped.
export function parseFiles(v: unknown): UploadedFile[] {
  if (typeof v !== "string" || !v) return [];
  try {
    const parsed: unknown = JSON.parse(v);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (f): f is UploadedFile =>
        !!f && typeof f.url === "string" && typeof f.name === "string",
    );
  } catch {
    return [];
  }
}

// Whether an answer counts as unanswered: missing, "", an empty multi-select,
// or a file field with no files (its value can be the string "[]").
export function isAnswerEmpty(type: FieldType, v: unknown): boolean {
  if (v === undefined || v === "") return true;
  if (Array.isArray(v) && v.length === 0) return true;
  if (type === "file") return parseFiles(v).length === 0;
  return false;
}
