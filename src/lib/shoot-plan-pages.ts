// What the shoot plan says: the project's facts, the questionnaire's answers and
// the call's, each in the section src/lib/shoot-plan.ts names for it. The PDF
// (src/lib/pdf/shoot-plan.tsx) draws what this answers and decides nothing, so
// what is on a plan, and what never is, can be read here without one.
//
// There are two copies. Julian's own has the call and his brief. The one he
// hands over (`full` false) is made from its own list: the homes not marked
// `his`, and never a question marked as confidential, the call, the brief, the
// package, the booking or a way to reach the couple. Both start by saying a
// surprise is one.
//
// What was said is printed as it was said, never merged or reworded: the form's
// answer first, the call's under it, with where it came from. The date, the
// guests and the package are the project's, since he has accepted those. Money
// never prints: the table leaves out every question about it, and an answer
// from the call or a line of the brief that names some is left off and counted
// (`leftOff`), for the hub to say so. For the server.

import type { ShootBrief } from "./ai-results";
import { sameBooking, type BookingSession } from "./bookings";
import { SUMMARY_PARTS, type CallNotes, type CallSummary } from "./calls";
import { familyGroupings } from "./family-groupings";
import {
  STUDIO_TIME_ZONE,
  eventDay,
  formatClock,
  formatEventDate,
  formatHumanDate,
  formatOtherDates,
  listOf,
} from "./field-format";
import { firstName } from "./first-name";
import { answersMoney, namesAmount, namesMoney, withoutAmounts } from "./money";
import { placeName, placeShown, type Place } from "./place-name";
import { snapshotAnswers } from "./project-files";
import { serviceNoun } from "./project-name";
import { formatVal } from "./questionnaire-digest";
import { conditionsOf, inTodaysWords } from "./questionnaire-rules";
import { readSections, underTodaysNames } from "./retired-questions";
import { shownSections, type Answers } from "./questionnaire-merge";
import {
  answerLabel,
  getQuestionnaire,
  hasQuestionnaire,
  parseFiles,
  type Field,
  type QuestionnaireSlug,
  type UploadedFile,
} from "./questionnaires";
import {
  DAY,
  FIRST_PLACE,
  NEVER,
  PHOTO_PARTS,
  PLAN_SECTIONS,
  callAnswers,
  formHome,
  type Home,
  type SectionId,
} from "./shoot-plan";
import { MADE_WITHOUT } from "./shoot-plan-lines";

// What the plan reads of a project. Never its notes, budget, referral, activity
// log or answers held for review, so none of them can print.
export type PlanProject = Pick<BookingSession, "id" | "serviceType" | "eventDate" | "email" | "partnerEmail" | "clientName"> & {
  phone?: string;
  partnerName?: string;
  package?: string;
  includedIn?: string;
  addOns?: { name: string }[];
  guestCount?: number | null;
  locations?: (Place & { notes?: string })[];
  secondaryDates?: { label?: string; date?: string }[];
  collaborators?: { name?: string }[];
  questionnaireSnapshot?: string;
  questionnaireAt?: string;
  calls?: { discovery?: CallNotes };
};

// The call a plan prints: the project's own, or with `from`, the name of the
// session of its booking it was typed on.
export type PlanCall = { notes: CallNotes; serviceType?: string; from?: string };

export type ShootPlanInput = {
  project: PlanProject;
  // Julian's own copy, with the call and his brief, or the one to hand over.
  full: boolean;
  // The day it's made.
  made: Date;
  // Whether its partner must not learn of it (surprisesAmong).
  surprise?: boolean;
  // The package the form's questions go by, when the project's own isn't what
  // the session is (realPackage in src/lib/bundles.ts).
  formPackage?: string;
  call?: PlanCall;
  // The prep brief, when it's up to date.
  brief?: ShootBrief;
  // The files drawn after the words, and the ones that couldn't be.
  files?: PlanFilesSaid;
  // Some were ticked, and it's made without them.
  without?: boolean;
};

// What the words say of the files: each named at the end of the section it
// belongs with, and the questions whose files that covers, by id.
export type FileSaid = { section: SectionId; label: "At the end" | "Link" | "Not added"; text: string; href?: string };
export type PlanFilesSaid = { said: FileSaid[]; questions: string[] };

// ── What a plan holds ──

// Words, where they came from when it isn't the form ("on the call, Oct 3"), and
// the address they open from the screen.
export type Said = { text: string; from?: string; href?: string };
export type PlanBlock =
  // An answer beside what it's called. The next one of the same name has none.
  | { kind: "line"; label: string; said: Said }
  // An answer under its whole question.
  | { kind: "answer"; question: string; said: Said }
  | { kind: "time"; time: string; what: string; place: string }
  // Boxes to tick on the day.
  | { kind: "ticks"; name: string; items: Said[] }
  // A name over what follows it.
  | { kind: "heading"; text: string }
  | { kind: "bullets"; heading: string; items: string[] };
export type PlanSection = { id: SectionId; title: string; blocks: PlanBlock[] };

export type ShootPlan = {
  // Said before anything else, on a surprise.
  surprise?: string;
  names: string;
  // What and when: "Wedding, Saturday, June 5, 2027".
  under: string;
  glance: PlanBlock[];
  // The brief's first line.
  headline?: string;
  // Said of one made without the files that were ticked.
  without?: string;
  // Said when there's nothing more to print.
  nothing?: string;
  sections: PlanSection[];
  foot: string;
  // How many answers from the call, and lines of the brief, name money and
  // aren't on it.
  leftOff: { answers: number; brief: number };
};

export const SHOOT_PLAN = "Shoot plan";
export const NOTHING_YET = "Nothing from a call or a questionnaire yet.";
const NO_FORM_YET = "Nothing from a questionnaire yet.";

// The file's name: the shoot's day, when it has one, and never a client's. His
// own copy says so, so it isn't the one that's sent on by mistake.
export function shootPlanFilename(eventDate: string | undefined, full: boolean): string {
  return `${[eventDay(eventDate), SHOOT_PLAN].filter(Boolean).join(" ")}${full ? ", Julian's copy" : ""}.pdf`;
}

// ── The call ──

// The summary's parts that may be read out: what they told him, never the
// budget or his own list of things to do.
const summaryParts = (summary: CallSummary | undefined): { label: string; text: string }[] =>
  SUMMARY_PARTS.filter((p) => p.use === "client").flatMap((p) => {
    const text = summary?.[p.key]?.trim();
    return text ? [{ label: p.label, text }] : [];
  });

// Whether a session's call has anything to print.
const hasCall = (s: Pick<PlanProject, "calls" | "serviceType">): boolean =>
  callAnswers(s.calls?.discovery, s.serviceType).length > 0 || summaryParts(s.calls?.discovery?.summary).length > 0;

// The call a project's plan prints: its own, or on a booking's session with
// none, that of the first session, in session order, that has one. Only the
// sessions of the same couple count (sameBooking). `nameOf` names a session.
export function planCall<S extends PlanProject>(
  project: S,
  sessions: readonly S[] = [],
  nameOf: (session: S) => string = () => "another session",
): PlanCall | undefined {
  const called = hasCall(project) ? project : sameBooking(project, sessions).find((s) => s.id !== project.id && hasCall(s));
  const notes = called?.calls?.discovery;
  if (!called || !notes) return undefined;
  return { notes, serviceType: called.serviceType, ...(called.id === project.id ? {} : { from: nameOf(called) }) };
}

// ── The form ──

type FormAnswer = { field: Field; home: Home; value: string; items: string[] };

// A picked option that says there's nothing to photograph.
const NO_PICK = "None";

// An answer as the plan says it, and as the lines or picks it's made of.
function valueOf(field: Field, raw: unknown): { value: string; items: string[] } {
  if (field.type === "file") {
    const count = parseFiles(raw).length;
    const value = count ? `${count} uploaded with the questionnaire` : "";
    return { value, items: value ? [value] : [] };
  }
  if (Array.isArray(raw)) {
    const picks = raw.map((v) => formatVal(v)).filter(Boolean);
    return { value: picks.join(", "), items: picks.filter((pick) => pick !== NO_PICK) };
  }
  const text = formatVal(raw);
  const value = field.type === "date" ? formatEventDate(text) : field.type === "time" ? formatClock(text) : text;
  return { value, items: linesOf(value) };
}

const linesOf = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

// The questionnaire's answers in the form's order, each with its home, the ones
// to questions it no longer asks included. Never an answer to one it never
// asked, one another answer closes (a getting-ready address behind a "No"), or
// one the table or the form keeps off a plan; on the copy to hand over, only
// the ones for both. A question whose own decider is blank, or was answered in
// words the form no longer offers, has nothing closing it, so what was said
// there still prints. So does an answer to a question the package they picked
// asks, when the project's is another one now.
function formAnswers(
  service: QuestionnaireSlug,
  answers: Record<string, unknown>,
  { full, formPackage }: Pick<ShootPlanInput, "full" | "formPackage">,
): FormAnswer[] {
  const form = getQuestionnaire(service);
  if (!form) return [];
  const offered = new Map(form.sections.flatMap((s) => s.fields).map((f) => [f.id, f.options]));
  const says = (id: string, value: unknown) => {
    const picks = [value].flat().map(formatVal).filter(Boolean);
    return picks.length > 0 && picks.every((pick) => offered.get(id)?.includes(pick) ?? true);
  };
  const askedOf = (given: Answers) => {
    const open = <T extends { showIf?: Field["showIf"] }>(part: T): T => ({
      ...part,
      showIf: { all: conditionsOf(part.showIf).filter((clause) => says(clause.id, given[clause.id])) },
    });
    const asked = { ...form, sections: form.sections.map((s) => ({ ...open(s), fields: s.fields.map(open) })) };
    return shownSections(asked, given).flatMap((s) => s.fields.map((f) => f.id));
  };
  const theirs = inTodaysWords(form, answers) as Answers;
  const shown = new Set([...askedOf(theirs), ...(says("package", formPackage) ? askedOf({ ...theirs, package: formPackage ?? "" }) : [])]);
  return readSections(form)
    .flatMap((s) => s.fields)
    .filter((field) => shown.has(field.id) || !offered.has(field.id))
    .flatMap((field) => {
      const home = formHome(service, field.id);
      if (!home || home === NEVER || field.booking) return [];
      if (!full && (home.his || field.confidential)) return [];
      const { value, items } = valueOf(field, answers[field.id]);
      return value ? [{ field, home, value, items }] : [];
    });
}

// The questions answered with files, each with its own, for the plan's maps and
// pictures (src/lib/shoot-plan-files.ts).
export function fileQuestions(
  project: PlanProject,
  opts: Pick<ShootPlanInput, "full" | "formPackage">,
): { field: Field; home: Home; files: UploadedFile[] }[] {
  const service = project.serviceType && hasQuestionnaire(project.serviceType) ? project.serviceType : undefined;
  if (!service) return [];
  const answers = underTodaysNames(service, snapshotAnswers(project.questionnaireSnapshot));
  return formAnswers(service, answers, opts).flatMap(({ field, home }) =>
    field.type === "file" ? [{ field, home, files: parseFiles(answers[field.id]) }] : [],
  );
}

// ── Putting it together ──

// The most a timeline's third column says of a place. A longer one is in Places.
const PLACE_BESIDE = 60;

export function shootPlan(input: ShootPlanInput): ShootPlan {
  const { project, full, made } = input;
  const service = project.serviceType && hasQuestionnaire(project.serviceType) ? project.serviceType : undefined;
  const answers = underTodaysNames(service ?? "", snapshotAnswers(project.questionnaireSnapshot));
  const form = service ? formAnswers(service, answers, { full, formPackage: input.formPackage }) : [];
  // Nothing from the call or the brief is read for the copy to hand over.
  const call = full ? input.call : undefined;
  const brief = full ? input.brief : undefined;
  const leftOff = { answers: 0, brief: 0 };

  const said = callAnswers(call?.notes, call?.serviceType).filter((a) => {
    const money = a.oneClients ? answersMoney(a.ask, a.answer) : namesAmount(a.answer);
    if (money) leftOff.answers++;
    return !money;
  });
  // The summary is drafted from everything he noted, the budget included, so
  // each of its lines is read for money.
  const summed = summaryParts(call?.notes.summary).flatMap(({ label, text }) => {
    const lines = text.split("\n");
    const kept = lines.filter((line) => !namesMoney(line));
    leftOff.answers += lines.length - kept.length;
    const words = kept.join("\n").trim();
    return words ? [{ label, text: words }] : [];
  });
  const heldOn = call?.notes.heldAt ? { timeZone: STUDIO_TIME_ZONE, withYear: false } : undefined;
  const day = (month: "long" | "short") => (heldOn ? `, ${formatHumanDate(call?.notes.heldAt, { ...heldOn, month })}` : "");
  const onTheCall = `on the call${day("short")}`;

  const formOf = (id: SectionId) => form.filter((a) => a.home.section === id);
  const saidOf = (id: SectionId) => said.filter((a) => a.home.section === id);
  // What came from another session's call stands under that session's name.
  const borrowed = call?.from ? `From the call, on ${call.from}` : undefined;
  const group = (own: PlanBlock[], theirs: PlanBlock[]): PlanBlock[] =>
    theirs.length ? [...own, { kind: "heading", text: borrowed ?? "" }, ...theirs] : own;

  // Either of them may fill in the form, so what it says of "you" and "your
  // partner" goes by the names on it, not by the project's order.
  const [sender, other] = ["fullName", "partnerFullName"].map((id) => firstName(form.find((a) => a.field.id === id)?.value));
  const byPartner = !!sender && !!project.clientName?.trim() && sender !== firstName(project.clientName);
  const labelOf = ({ field, home }: FormAnswer) => {
    if (!sender || !other) return home.label;
    if (field.id === "gettingReadyAddress") return `${home.label}, ${sender}`;
    if (field.id === "partnerGettingReadyAddress") return `Getting ready, ${other}`;
    return byPartner && field.id === "partnerPronouns" ? `${home.label}, ${sender} first` : home.label;
  };

  // Lines beside their names: the form's, with `more` after them, then the
  // call's under the same name.
  const lines = (id: SectionId, more: PlanBlock[] = []): PlanBlock[] => {
    const formLines = formOf(id)
      .filter((a) => a.home.label && !CONTACTS.includes(a.home.label) && !input.files?.questions.includes(a.field.id))
      .map((a) => ({ label: labelOf(a), said: { text: a.value } as Said }));
    const callLines = saidOf(id).map((a) => ({ label: a.home.label, said: { text: a.answer, from: onTheCall } }));
    return borrowed ? group([...named(formLines), ...more], named(callLines)) : [...named([...formLines, ...callLines]), ...more];
  };

  // ── At a glance ──
  const rows = (service && DAY[service]) || [];
  const answerTo = (id: string) => form.find((a) => a.field.id === id)?.value ?? "";
  const kept = rows.filter(({ id }) => answerTo(id));
  const times = kept.flatMap(({ id, what, place }): Extract<PlanBlock, { kind: "time" }>[] => {
    const time = answerTo(id);
    const where = place ? answerTo(place) : "";
    return time ? [{ kind: "time", time, what, place: where.length <= PLACE_BESIDE && !where.includes("\n") ? where : "" }] : [];
  });
  const guests = project.guestCount != null ? String(project.guestCount) : formOf("glance").find((a) => a.home.label === "Guests")?.value;
  const names = [project.clientName?.trim() || answerTo("fullName"), project.partnerName?.trim() || answerTo("partnerFullName")].filter(Boolean);
  const photographers = (project.collaborators ?? []).map((c) => c.name?.trim() || "someone");
  const packaged = project.package?.trim() || (project.includedIn?.trim() ? `Included in ${project.includedIn.trim()}` : "");
  // From the first to the last, where the last is when it's over. A show that
  // starts at 8 isn't.
  const [opens, closes] = [times[0], times.at(-1)];
  const span =
    !opens || !closes || opens === closes
      ? opens?.time
      : kept.at(-1)?.ends
        ? `${opens.time} to ${closes.time}`
        : `${opens.what} ${opens.time}, ${closes.what.toLowerCase()} ${closes.time}`;
  // A name typed with its price in it, without the price.
  const unpriced = (name: string) => withoutAmounts(name, "surely").replace(/[\s,(:–-]*\[amount\]\)?/g, "").trim();
  const fact = (label: string, text: string | undefined, his = false): PlanBlock[] =>
    text && (full || !his) ? [{ kind: "line", label, said: { text } }] : [];
  const glance: PlanBlock[] = [
    ...fact("Times", span),
    ...fact("First place", firstPlace(project.locations?.[0]) || FIRST_PLACE.map(answerTo).find(Boolean)),
    ...fact("Package", unpriced(packaged), true),
    ...fact("Add-ons", (project.addOns ?? []).map((a) => unpriced(a.name.trim())).filter(Boolean).join(", "), true),
    ...fact("Guests", guests),
    ...fact(
      "With me",
      photographers.length ? `${listOf(photographers)}, second ${photographers.length > 1 ? "photographers" : "photographer"}` : "",
      true,
    ),
    ...fact("Other dates", formatOtherDates(project.secondaryDates), true),
    ...fact(
      "Questionnaire",
      form.length && project.questionnaireAt ? `Sent ${formatHumanDate(project.questionnaireAt, { timeZone: STUDIO_TIME_ZONE })}` : "",
      true,
    ),
  ];

  // ── The photo list ──
  const planned = formOf("photos").find((a) => !a.home.ticks)?.value;
  const groupings = form.length ? familyGroupings(answersOf(form)) : [];
  const ticks = (from: { home: Home; items: Said[] }[]): PlanBlock[] =>
    PHOTO_PARTS.flatMap((part) => {
      const names = new Map<string, Said[]>();
      for (const { home, items } of from) {
        if (home.ticks !== part || !items.length) continue;
        names.set(home.label, [...(names.get(home.label) ?? []), ...items]);
      }
      return [...names].map(([name, items]): PlanBlock => ({ kind: "ticks", name, items }));
    });
  const isWedding = service === "weddings";
  const formTicks = form
    // A wedding's family names are listed as the groupings made from them.
    .filter((a) => a.home.ticks && !(isWedding && a.home.ticks === "family"))
    .map((a) => ({ home: a.home, items: a.items.map((text): Said => ({ text })) }));
  const family: Home = { section: "photos", label: planned && groupings.length ? `Family photos: ${planned}` : "Family photos", ticks: "family" };
  const wedding = isWedding ? [{ home: family, items: groupings.map((text): Said => ({ text })) }] : [];
  const callTicks = said.filter((a) => a.home.ticks).map((a) => ({ home: a.home, items: linesOf(a.answer).map((text): Said => ({ text, from: onTheCall })) }));
  const photos: PlanBlock[] = [
    ...(planned && !groupings.length ? named([{ label: "Family photos", said: { text: planned } }]) : []),
    ...(borrowed ? group(ticks([...formTicks, ...wedding]), ticks(callTicks)) : ticks([...formTicks, ...wedding, ...callTicks])),
  ];

  // ── The rest ──
  const printed = !!(form.length || said.length || summed.length || leftOff.answers);
  const answer = (question: string, text: string): PlanBlock => ({ kind: "answer", question, said: { text } });
  const also: PlanBlock[] = [
    ...headed(borrowed ?? `On the call${day("long")}`, [
      ...summed.map(({ label, text }) => answer(label, text)),
      ...saidOf("also").map((a) => answer(a.ask, a.answer)),
    ]),
    // The copy to hand over has the form's alone, so nothing to tell apart.
    ...headed(full ? "On the questionnaire" : "", formOf("also").map((a) => answer([a.home.label, answerLabel(a.field)].filter(Boolean).join(": "), a.value))),
  ];
  const contacts = full && printed ? contactLines(project, formOf("people"), byPartner ? sender : undefined) : [];
  const keep = (line: string) => {
    const money = namesMoney(line);
    if (money) leftOff.brief++;
    return !money;
  };
  const headline = brief?.headline.trim() && keep(brief.headline) ? brief.headline.trim() : undefined;
  const fromBrief = (brief?.sections ?? []).flatMap((s): PlanBlock[] => {
    // Under a heading about money, every line is.
    const about = namesMoney(s.heading) ? s.heading : "";
    const items = s.bullets.map((b) => b.trim()).filter((b) => b && keep(`${about}\n${b}`));
    return items.length ? [{ kind: "bullets", heading: s.heading, items }] : [];
  });

  const blocks: Record<SectionId, PlanBlock[]> = {
    glance: [],
    runs: lines("runs"),
    feel: lines("feel"),
    matters: lines("matters"),
    gently: lines("gently"),
    timeline: [...times, ...lines("timeline")],
    photos,
    looks: lines("looks"),
    people: lines("people", contacts),
    places: [...named((project.locations ?? []).flatMap(placeLines)), ...lines("places")],
    brief: fromBrief,
    also,
  };

  // Each section ends with its files. In one that says where its lines came
  // from, they stand under a heading of their own.
  for (const { id } of PLAN_SECTIONS) {
    const files = named(
      (input.files?.said ?? [])
        .filter((f) => f.section === id)
        .map(({ label, text, href }) => ({ label, said: { text, ...(href ? { href } : {}) } })),
    );
    blocks[id].push(...headed(blocks[id].some((b) => b.kind === "heading") ? "Files" : "", files));
  }

  const nothing = printed ? undefined : full ? NOTHING_YET : NO_FORM_YET;
  return {
    ...(input.surprise ? { surprise: surpriseLine(project.partnerName) } : {}),
    names: listOf(names) || SHOOT_PLAN,
    under: [serviceNoun(project.serviceType), formatEventDate(project.eventDate || answerTo("eventDate"), { weekday: true }) || "date not set"]
      .filter(Boolean)
      .join(", "),
    glance,
    ...(headline ? { headline } : {}),
    ...(input.without ? { without: MADE_WITHOUT } : {}),
    ...(nothing ? { nothing } : {}),
    sections: PLAN_SECTIONS.filter(({ id }) => blocks[id].length).map(({ id, title }) => ({ id, title, blocks: blocks[id] })),
    foot: `${SHOOT_PLAN}, made ${formatHumanDate(made, { timeZone: STUDIO_TIME_ZONE })}.${full ? " Julian's copy." : ""}`,
    leftOff,
  };
}

const surpriseLine = (partnerName: string | undefined) =>
  `This is a surprise. ${firstName(partnerName) ?? "Their partner"} doesn't know.`;

// Lines of the same name together, where the first of them stands, and the name
// on the first alone.
function named(given: { label: string; said: Said }[]): PlanBlock[] {
  const groups = new Map<string, Said[]>();
  for (const { label, said } of given) groups.set(label, [...(groups.get(label) ?? []), said]);
  return [...groups].flatMap(([label, all]) => all.map((said, i): PlanBlock => ({ kind: "line", label: i ? "" : label, said })));
}

const headed = (text: string, blocks: PlanBlock[]): PlanBlock[] =>
  blocks.length && text ? [{ kind: "heading", text }, ...blocks] : blocks;

const answersOf = (form: FormAnswer[]) => Object.fromEntries(form.map((a) => [a.field.id, a.value]));

// A place on the project: where it is, beside what it's called, and his notes
// on it under that.
function placeLines(place: Place & { notes?: string }): { label: string; said: Said }[] {
  const address = place.address?.trim();
  const name = placeName(place);
  const label = address && name && name !== address ? name : "Place";
  return [address || name, place.notes?.trim()].flatMap((text) => (text ? [{ label, said: { text } }] : []));
}

// The same on one line, at a glance: "The Mill House, 4 Mill Lane".
function firstPlace(place: Place | undefined): string {
  const [name, address] = [placeShown(place), place?.address?.trim()];
  return [name, address && name && !address.includes(name) && !name.includes(address) ? address : ""].filter(Boolean).join(", ");
}

// ── How to reach them, on his copy alone ──

const CONTACTS = ["Email", "Phone", "Instagram"];

// The project's own, then the form's where it gives another, with whose it is
// when the partner filled it in.
function contactLines(project: PlanProject, people: FormAnswer[], from: string | undefined): PlanBlock[] {
  const plain = (text: string) => text.toLowerCase().replace(/[^\w@.]/g, "");
  const known: Record<string, (string | undefined)[]> = {
    Email: [project.email, project.partnerEmail],
    Phone: [project.phone],
    Instagram: [],
  };
  return named(
    CONTACTS.flatMap((label) => {
      const typed = people.filter((a) => a.home.label === label).map((a) => a.value);
      const all = [...known[label], ...typed].map((v) => v?.trim() ?? "").filter(Boolean);
      const once = all.filter((v, i) => all.findIndex((other) => plain(other) === plain(v)) === i);
      const own = known[label].map((v) => plain(v ?? ""));
      return once.map((text) => ({ label, said: { text, ...(from && !own.includes(plain(text)) ? { from } : {}) } }));
    }),
  );
}
