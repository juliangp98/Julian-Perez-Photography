// What a journal post may be started from on one project: whether a draft can be
// made of it at all, the few facts it can mention, and the private things Julian
// may tick, each in its exact words. The Content page shows it and the draft's
// route builds it again from a fresh read, so the page only ever says which
// things are ticked. src/lib/journal-read.ts reads the project. Server-side: it
// loads the forms. Pure.
//
// Both lists are built from nothing, a named source at a time, and never from
// the project's facts (src/lib/ai/project-context.ts) with lines taken out: one
// added there later would come along. Every value that anyone can type freely is
// checked before it's offered:
//
//   - the kind of session is its service's own noun, never the stored text or
//     the project's name, which holds theirs;
//   - the place is the label Julian gave it, never its address, and never a
//     label that is one (placeLabel);
//   - the package is left out when it names a price, an address or one of them;
//   - a date counts only as one calendar day;
//   - the booking's name, its other sessions' names and its notes are never
//     read, and neither are files, held answers, the budget or how they found
//     him;
//   - a message is this session's own, theirs, received, and without the mail it
//     quotes.
//
// A state other than ready comes with no fact and no words of the project. A
// post about a whole booking is each session's own offer, put together
// (postOffer): every one has to be ready by itself, or there's no draft and
// nothing of any of them comes.

import { createHash } from "node:crypto";
import { isProposalSession, proposalsAmong, realPackage } from "./bundles";
import { SUMMARY_PARTS, type ProjectCalls } from "./calls";
import { lastOpenStatus, statusRank } from "./client-status";
import { owes } from "./deliveries";
import { answerKey, discoveryGuide, guideQuestions, knownService } from "./discovery-guides";
import { stripQuoted } from "./email/inbound";
import { daySpan, eventDay, eventMonthYear, formatClock, formatDateTime, formatEventDate, guestCountLabel, seasonOf, studioDayOf, studioToday, type DaySpan } from "./field-format";
import { answerPlace, callPlace, type AnswerPlace } from "./journal-answers";
import {
  POST_LINES,
  type LimitLine,
  type PostFact,
  type PostGroup,
  type PostSession,
  type PostStart,
  type PostStop,
  type PostWords,
} from "./journal-words";
import { conversation, peopleAt, type PeopleFor } from "./message-visibility";
import type { ClientMessage } from "./messages";
import { mayAnswerMoney, namesMoney } from "./money";
import { namesIn } from "./post-check";
import { namesAddress, placeLabel } from "./place-name";
import { snapshotAnswers } from "./project-files";
import { firstName, serviceNoun } from "./project-name";
import { personFor } from "./project-people";
import { wasShot } from "./project-state";
import type { ThreadPeople } from "./email/thread-mail";
import { formatVal } from "./questionnaire-digest";
import { answerLabel, fileAnswers, getQuestionnaire } from "./questionnaires";
import { hasQuestionnaire } from "./questionnaire-rules";
import { readSections, withoutReplaced } from "./retired-questions";
import { SHARING_ANSWERS, SHARING_KIDS, type SharingView } from "./sharing";
import { sharingSaid } from "./sharing-words";
import { EARLIER_QUESTION, callAnswers } from "./shoot-plan";

// What this reads of a project. Nothing else of it is named here, so nothing
// else can come along.
export type PostProject = {
  id: string;
  clientName?: string;
  partnerName?: string;
  serviceType?: string;
  package?: string;
  includedIn?: string;
  projectName?: string;
  eventDate?: string;
  secondaryDates?: { label?: string; date?: string }[];
  status?: string;
  statusHistory?: { status?: string; changedAt?: string; note?: string }[];
  createdAt?: string;
  locations?: { label?: string; address?: string }[];
  guestCount?: number;
  planSummary?: string;
  calls?: ProjectCalls;
  inquiryMessage?: string;
  questionnaireSnapshot?: string;
};

// The booking it's a session of: what it's sold as, which says what each session
// really is, and its sessions in order. Its own name isn't asked for.
export type PostBooking = { packageName?: string | null; sessions: readonly PostProject[] };

export type PostSource = {
  record: PostProject;
  booking: PostBooking | null;
  // "Sharing online" as the project's Details show it (sharingView).
  sharing: SharingView;
  // The whole thread, and who each row is judged by (listBookingMessages).
  messages: ClientMessage[];
  people: PeopleFor<ThreadPeople>;
  // What the project is called in the hub, for Julian alone.
  name: string;
};

// What was made of the day, as a post may say it.
export type Made = "photos" | "film" | "both";
// What a post may say of the kids: nothing ("out", kept out or not spoken for),
// that they were there, with no name, age or school ("shown"), or that there were
// none.
export type KidsRule = "out" | "shown" | "none";

// What the draft and the check after it need beside what's ticked, and the page
// is never given.
export type PostInside = {
  made: Made;
  kids: KidsRule;
  // The day, for a draft that wasn't told it, and the days it can be, where only
  // its month is known.
  day: string;
  when?: DaySpan;
  // The couple's names, a word each, and anyone else's an answer gave, a child's
  // among them.
  names: string[];
  others: string[];
  addresses: string[];
};

// One session's offer: what the page may show of it, whether it's ready, its
// limits (`of` says which other session one came from), and what stays here.
type Limit = LimitLine & { of?: string };
export type SessionOffer = {
  start: PostSession & Partial<PostStop> & { ready: boolean; limits: Limit[] };
  inside: PostInside;
};
export type PostOffer = { start: PostStart; insides: PostInside[] };

const print = (parts: readonly string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("base64url").slice(0, 22);

// ── Whether there's a draft to be had ──

// The kinds of session that may have kids in them, which wait for his answer,
// and the ones that are about a child.
const ASKS_KIDS = new Set(["newborn", "maternity", "family-portraits", "family-celebrations", "cultural-milestones", "graduation"]);
const ABOUT_KIDS = new Set(["newborn", "cultural-milestones"]);

// What a post may say of them. A baby or a guest of honor is the session, so
// "No kids" there says nothing of a sibling and no less of the child.
const kidsRule = (service: string, kids: SharingView["saved"]["kids"]): KidsRule =>
  kids === "show" || (kids === "none" && (ABOUT_KIDS.has(service) || service === "maternity")) ? "shown" : kids === "none" ? "none" : "out";

const SHOT = statusRank("shot");
const reached = (p: PostProject) => statusRank(lastOpenStatus({ status: p.status, statusHistory: p.statusHistory }));

// Whether a date is still to come. One that names no single day goes by its
// month, else its year.
function ahead(date: string | undefined, today: string): boolean {
  const day = eventDay(date);
  if (day) return day > today;
  const named = eventMonthYear(date);
  if (!named) return false;
  const [year, month] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  return named.year > year || (named.year === year && !!named.month && named.month > month);
}

const comesLater = (record: Pick<PostProject, "eventDate" | "secondaryDates">, today: string) =>
  [record.eventDate, ...(record.secondaryDates ?? []).map((d) => d.date)].some((d) => ahead(d, today));

// Whether a project is over, for the list to start from: Shot or later, with no
// date still to come.
export const isFinished = (p: Pick<PostProject, "status" | "statusHistory" | "eventDate" | "secondaryDates">, today: string): boolean =>
  wasShot(p) && !comesLater(p, today);

// Why no draft can be made, and where to put it right; null when one can.
function stopped({ record, booking, sharing }: PostSource, today: string): PostStop | null {
  const page = `/admin/projects/${record.id}`;
  const status = { href: page, label: "Open the project" };
  const details = { href: `${page}?tab=details`, label: "Open its details" };
  const asked = { href: `${page}?tab=details#sharing-online`, label: "Open Sharing online" };
  const { saved, held } = sharing;

  const booked = reached(record) >= statusRank("booked");
  if (record.status === "lost" || record.status === "declined" || !booked) return { line: POST_LINES.never };
  if (record.status === "archived" && !wasShot(record)) return { line: POST_LINES.never };
  if (saved.answer === "no") return { line: POST_LINES.no, fix: asked };

  // A surprise waits for its own day and for Shot, both, and so does every
  // other session of its booking.
  for (const proposal of proposalsAmong(record, booking)) {
    const own = proposal.id === record.id;
    const day = eventDay(proposal.eventDate);
    const fix = own ? details : { href: `/admin/projects/${proposal.id}`, label: "Open the proposal" };
    if (!day) return { line: own ? POST_LINES.noDay : POST_LINES.noDayProposal, fix };
    if (day >= today) return { line: own ? POST_LINES.ahead : POST_LINES.aheadProposal };
    if (reached(proposal) < SHOT) return { line: own ? POST_LINES.shot : POST_LINES.shotProposal, fix };
  }
  if (comesLater(record, today)) return { line: POST_LINES.ahead };
  if (reached(record) < SHOT) return { line: POST_LINES.shot, fix: status };

  if (held.length) return { line: POST_LINES.waiting(held[0]), fix: held[0] ? asked : { ...status, href: `${page}#held-answers` } };
  if (!saved.answer) {
    return { line: sharing.moved ? POST_LINES.moved : sharing.saidNo ? POST_LINES.theirNo : POST_LINES.notAsked, fix: asked };
  }
  if (sharing.check === "waiting") return { line: POST_LINES.check, fix: asked };

  const service = record.serviceType ?? "";
  if (ASKS_KIDS.has(service) && !saved.kids) return { line: POST_LINES.kids, fix: asked };
  if (ABOUT_KIDS.has(service) && saved.kids === "hide") return { line: POST_LINES.kidsOut, fix: asked };
  return null;
}

// What they, and he, said a post must keep to: his own note, a no or a limit of
// theirs he has checked, and the same from another session.
function limitsOf({ record, sharing }: PostSource): Limit[] {
  const { saved, said, others } = sharing;
  const theirs = sharingSaid(record.questionnaireSnapshot)?.kind;
  const answer = saved.answer === "limits" ? SHARING_ANSWERS.find((a) => a.value === "limits")?.label : undefined;
  const noted = [answer, saved.note.trim()].filter(Boolean).join(". ");
  const kids = saved.kids === "hide" ? SHARING_KIDS.find((k) => k.value === "hide")?.label : undefined;
  return [
    ...(noted ? [{ label: "You noted", text: noted }] : []),
    ...(kids ? [{ label: "Kids in the photos", text: kids }] : []),
    ...(theirs && theirs !== "yes" ? said : []),
    ...others.flatMap((o) => o.lines.map((l) => ({ label: `${l.label} (${o.name})`, text: l.text, of: o.id }))),
  ];
}

// ── The facts ──

const MADE: Record<Made, string> = { photos: "Photos", film: "Wedding film", both: "Photos and wedding film" };

// A first name as it can be printed, or nothing for what isn't one: an address
// typed as the name, a title, a surname before its comma.
function nameOf(full: string | undefined): string | undefined {
  const first = firstName(full);
  // "Smith Family" gives a surname.
  if (/\bfamily\b/i.test(full ?? "")) return undefined;
  if (!first || first.length > 40 || !/^\p{L}[\p{L}'’-]*$/u.test(first)) return undefined;
  return /^(?:mr|mrs|ms|miss|dr|the)$/i.test(first) ? undefined : first;
}

function factsOf(source: PostSource, made: Made, day: string, pkg: string | undefined): { facts: PostFact[]; placeNote?: string } {
  const { record, booking, sharing } = source;
  const service = knownService(record.serviceType);
  const surprise = isProposalSession(record, booking);
  const kind = surprise ? "Surprise proposal" : service && serviceNoun(service);
  // At their home, so where it was isn't a fact to offer.
  const atHome = service === "newborn" || /\bin[- ]?home\b/i.test([pkg, record.package, record.includedIn].filter(Boolean).join(" "));
  const places = atHome ? [] : [...new Set((record.locations ?? []).flatMap((l) => placeLabel(l) ?? []))];
  const fact = (key: string, label: string, value: string | null | undefined, on: boolean): PostFact[] =>
    value ? [{ key, print: print([record.id, key, value]), label, value, on }] : [];
  return {
    facts: [
      ...fact("kind", "Kind of session", kind, true),
      ...fact("season", "Season and year", seasonOf(day), true),
      ...fact("made", "What you made", MADE[made], true),
      ...places.flatMap((place, i) => fact(`place:${i}`, "The place", place, false)),
      ...fact("name:client", "First name", sharing.saved.client ? nameOf(record.clientName) : undefined, false),
      ...fact("name:partner", "Partner's first name", sharing.saved.partner ? nameOf(record.partnerName) : undefined, false),
    ],
    ...(atHome || places.length ? {} : { placeNote: POST_LINES.nameThePlace }),
  };
}

// ── More he can include ──

// A price typed bare as a package's name ("Custom 4800"), or none at all.
const BARE_PRICE = /(?<!\d)\d{3,5}(?!\d)|\bfree\b/i;

// A message as its writer put it, without the mail it quotes. One that's all
// quote has no words of theirs.
const ownWords = (text: string | undefined) =>
  stripQuoted((text ?? "").replace(/\r\n/g, "\n"))
    .split("\n")
    .filter((line) => !/^\s*>/.test(line))
    .join("\n")
    .trim();

function moreOf(source: PostSource, day: string, pkg: string | undefined, names: readonly string[]): PostGroup[] {
  const { record, messages, people, sharing } = source;
  const groups = { day: [] as PostWords[], notes: [] as PostWords[], answers: [] as PostWords[], wrote: [] as PostWords[], careful: [] as PostWords[] };
  const add = (group: keyof typeof groups, key: string, label: string, text: string | undefined, also: Pick<PostWords, "ask" | "sent"> = {}) => {
    const words = text?.trim();
    if (!words) return;
    groups[group].push({ key, print: print([record.id, key, label, words]), label, text: words, says: group !== "day", ...also });
  };
  const rule = kidsRule(record.serviceType ?? "", sharing.saved.kids);
  // Where a question's answer is listed, by its place, or undefined for nowhere.
  const goesTo: Record<AnswerPlace, keyof typeof groups | undefined> = {
    offer: "answers",
    careful: "careful",
    brings: rule === "out" ? undefined : "careful",
    vendors: "day",
    kids: rule === "shown" ? "answers" : undefined,
    never: undefined,
  };

  add("day", "day:date", "The exact date", day && formatEventDate(day));
  const named = names.some((name) => new RegExp(`(?<!\\p{L})${escaped(name)}(?!\\p{L})`, "iu").test(pkg ?? ""));
  add("day", "day:package", "The package", pkg && !named && !namesMoney(pkg) && !BARE_PRICE.test(pkg) && !namesAddress(pkg) ? pkg : undefined);
  add("day", "day:guests", "Guests", record.guestCount ? guestCountLabel(record.guestCount) : undefined);

  // His call: each answer by its question's place, never one about money, and
  // for a question only this client was asked, never one that may name any.
  const call = record.calls?.discovery;
  const asks = new Set(guideQuestions(discoveryGuide(record.serviceType)).map((q) => answerKey(q.section, q.question)));
  for (const { key, ask, answer, oneClients } of callAnswers(call, record.serviceType)) {
    if (oneClients && mayAnswerMoney(ask, answer)) continue;
    const place = callPlace(key, ask === EARLIER_QUESTION ? undefined : ask, record.serviceType, asks.has(key) && !oneClients, names);
    const group = place === "offer" ? "notes" : goesTo[place];
    if (group) add(group, `call:${key}`, ask, answer);
  }
  add("notes", "call-notes", "Your notes from the call", call?.notes);
  // The part about the budget stays his (SUMMARY_PARTS), and his to-do list
  // says nothing of the day.
  for (const part of SUMMARY_PARTS) {
    if (part.use === "client") add("notes", `summary:${part.key}`, `Call summary: ${part.label}`, call?.summary?.[part.key]);
  }
  add("notes", "plan", "The plan", record.planSummary);

  // Their answers, by the form of the service it has now: one left from another
  // form is on no list, so it isn't offered.
  const service = record.serviceType ?? "";
  const form = hasQuestionnaire(service) ? getQuestionnaire(service) : undefined;
  if (form && hasQuestionnaire(service)) {
    const answers = withoutReplaced(service, snapshotAnswers(record.questionnaireSnapshot));
    // An answer that lists files is never words, whatever its question.
    const files = new Set(fileAnswers(form, answers).map((a) => a.key));
    for (const field of readSections(form).flatMap((s) => s.fields)) {
      const place = answerPlace(service, field.id);
      const group = place && goesTo[place];
      if (!group || files.has(field.id) || !Object.hasOwn(answers, field.id)) continue;
      const words = formatVal(answers[field.id]);
      const key = `${place === "vendors" ? "vendor" : "answer"}:${field.id}`;
      add(group, key, answerLabel(field), field.type === "time" ? formatClock(words) : words, field.confidential ? { ask: POST_LINES.promised } : {});
    }
  }

  // What they wrote: the inquiry, then this session's own messages from the two
  // of them, the newest first. Never one that's held, his own, or anyone
  // else's.
  add("wrote", "inquiry", `The inquiry, from ${nameOf(record.clientName) ?? "the client"}`, record.inquiryMessage);
  const theirs = conversation(messages, people, { clientView: true }).filter((m) => m.projectId === record.id && m.direction === "in");
  for (const m of theirs.reverse()) {
    const partner = personFor(m.fromAddr, peopleAt(people, m)) === "partner";
    const who = partner ? (nameOf(record.partnerName) ?? "the partner") : (nameOf(record.clientName) ?? "the client");
    add("wrote", `message:${m.id}`, `From ${who}, ${formatDateTime(m.sentAt)}`, ownWords(m.bodyText), { sent: studioDayOf(m.sentAt) });
  }

  return [
    { title: "The day", items: groups.day },
    { title: "Your notes", items: groups.notes },
    { title: "Their answers", items: groups.answers },
    { title: "What they wrote", items: groups.wrote },
    // The ones asked with a promise come after the rest, under its line.
    { title: "Think twice about these", items: groups.careful.sort((a, b) => Number(!!a.ask) - Number(!!b.ask)) },
  ].filter((g) => g.items.length);
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ── What the check looks for ──

// The answers that name someone who hasn't said yes: a child, their family, or
// a partner the project has no name for.
const NAMES_SOMEONE = new Set([
  "fullName", "partnerFullName", "partnerName", "babyName", "honoreeName", "guestOfHonor", "graduateName", "siblingDetails", "squadNames",
  "familyMembers", "brideParentsNames", "groomParentsNames", "brideSiblingsNames", "groomSiblingsNames", "grandparentsNames",
]);
// The answers that hold a street address: never a venue's name alone, asked on
// its own.
const HOLDS_ADDRESS = /address|^venue$|(?:reception|ceremony|class)Venue$|location|campus/i;

function insideOf({ record, booking, sharing }: PostSource, made: Made, day: string): PostInside {
  const parts = (full: string | undefined) =>
    (full ?? "")
      .split(/[\s,&/]+/)
      .filter((word) => /^\p{L}[\p{L}'’.-]+$/u.test(word) && !/^(?:and|mr|mrs|ms|dr|the|de|la|van|von|family)\.?$/i.test(word));
  const couple = [...parts(record.clientName), ...parts(record.partnerName)];
  const all = [record, ...(booking?.sessions ?? []).filter((s) => s.id !== record.id)];
  const answers = all.map((s) => snapshotAnswers(s.questionnaireSnapshot));
  const value = (test: (id: string) => boolean) =>
    answers.flatMap((a) => Object.entries(a).filter(([id]) => test(id)).map(([, v]) => formatVal(v))).filter(Boolean);
  return {
    made,
    kids: kidsRule(record.serviceType ?? "", sharing.saved.kids),
    day,
    when: daySpan(record.eventDate),
    names: couple,
    // The couple's own are above, with their facts.
    others: [...new Set(value((id) => NAMES_SOMEONE.has(id)).flatMap(namesIn))].filter((name) => !couple.includes(name)),
    addresses: [
      ...all.flatMap((s) => (s.locations ?? []).map((l) => l.address?.trim() ?? "")),
      ...value((id) => HOLDS_ADDRESS.test(id)),
    ].filter(Boolean),
  };
}

// ── The whole of it ──

export function journalOffer(source: PostSource, today: string = studioToday()): SessionOffer {
  const { record, booking, name } = source;
  const day = eventDay(record.eventDate);
  const pkg = realPackage(record, booking);
  const owed = owes({ serviceType: record.serviceType, package: pkg });
  const made: Made = owed.length > 1 ? "both" : owed[0] === "film" ? "film" : "photos";
  const inside = insideOf(source, made, day);
  const about = { id: record.id, name, href: `/admin/projects/${record.id}` };
  const stop = stopped(source, today);
  if (stop) {
    // Their words about sharing are what he has to check, so they come along.
    const limits = stop.line === POST_LINES.check ? limitsOf(source) : [];
    return { start: { ...about, ready: false, ...stop, limits, facts: [], more: [] }, inside };
  }
  return {
    start: {
      ...about,
      ready: true,
      limits: limitsOf(source),
      ...factsOf(source, made, day, pkg),
      more: moreOf(source, day, pkg, inside.names),
    },
    inside,
  };
}

// The offers of the sessions a post is about, as one: the project's own, or
// every session's of its booking, the earliest first, by its month where only
// that is known. `count` is how many the booking has. One that isn't ready stops
// them all, and then none of them shows anything but what he has to check. A
// first name is offered only where it may be used on every one of them, and a
// limit shows once, under the session it was given on.
export function postOffer(given: readonly SessionOffer[], opened: Pick<PostSession, "id" | "name" | "href">, count: number): PostOffer {
  const all = given.length > 1;
  const from = (o: SessionOffer) => o.inside.when?.from ?? "9999";
  const offers = [...given].sort((a, b) => (from(a) < from(b) ? -1 : from(a) > from(b) ? 1 : 0));
  const starts = offers.map((o) => o.start);
  const ready = starts.every((s) => s.ready);
  const named = (fact: PostFact) =>
    !fact.key.startsWith("name:") || starts.every((s) => s.facts.some((f) => f.key.startsWith("name:") && f.value === fact.value));
  const listed = starts.filter((s) => ready || !s.ready);
  const limits = listed.flatMap((s) =>
    s.limits
      .filter(({ of }) => !of || !listed.some((other) => other.id === of))
      .map(({ label, text, of }) => ({ label: all && !of ? `${s.name}: ${label}` : label, text })),
  );
  return {
    start: {
      id: opened.id,
      name: opened.name,
      href: opened.href,
      ready,
      stops: starts.flatMap(({ name, line, fix }) => (line ? [{ line, ...(fix ? { fix } : {}), ...(all ? { session: name } : {}) }] : [])),
      limits: limits.filter((l, i) => limits.findIndex((o) => o.label === l.label && o.text === l.text) === i),
      sessions: ready
        ? starts.map(({ id, name, href, facts, placeNote, more }) => ({ id, name, href, facts: facts.filter(named), ...(placeNote ? { placeNote } : {}), more }))
        : [],
      ...(count > 1 ? { booking: { count, all } } : {}),
    },
    insides: offers.map((o) => o.inside),
  };
}
