// The key on a project's form links (the planning questionnaire, and the
// inquiry form for a project with no service yet). With the right key, the
// form opens with what the project already knows about the client, read here
// on the server, so their email and phone never ride in the address, where
// logs and analytics would keep them. The forms post the key beside the
// project's id, and a submit whose key is that project's is trusted there
// (keyFor). The key is derived from the project id and AUTH_SECRET; without
// the secret there's no key, the form opens empty, and every submit is
// keyless. Server-only.
//
// What a questionnaire opens with is read in one place (openForm): the
// project's details with its key, and the project's earlier answers only for
// its client or partner signed in to the portal. An emailed link gets
// forwarded, so its key alone says which questions they answer, never how. On
// a surprise whose partner may hold the link, the key alone opens it short:
// with who the couple are and nothing of the date, the package or the answers.
//
// On a booking's session the keyed form is the booking's: it leaves out the
// package and "Related sessions" (bookingSessionForm), and a trusted submit's
// sibling links go to the booking's other services (keyedBookingSessions).
// Answers held for review are accepted by the same form (heldForm), and the
// held panel's list of what that changes is worked out with it
// (heldChangesOn).

import "server-only";
import { createHmac } from "node:crypto";
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import {
  answersSeen,
  getClientById,
  getClientFull,
  heldChanges,
  isRecordId,
  listBookingMembers,
  normalizeEmail,
  openProjectsByService,
  projectDetails,
  reportBookingPair,
  type ClientRecordFull,
} from "@/lib/clients";
import { getBooking, surprisesAmong } from "@/lib/bookings-store";
import { BOOKING_FORM_OMITS } from "@/lib/booking-fields";
import { answerTarget, bookingTodayOn, sameBooking, sessionOrder, type BookingView } from "@/lib/bookings";
import { bundleNamed, packageByName, realPackage } from "@/lib/bundles";
import { studioToday } from "@/lib/field-format";
import { questionnaireBody } from "@/lib/form-body";
import { detailsApart } from "@/lib/details-apart";
import { snapshotAnswers } from "@/lib/project-files";
import { hadPartner } from "@/lib/project-people";
import {
  earlierAnswers,
  isBlankAnswer,
  keptOpen,
  offeredAnswers,
  type Answers,
  type KeptOpen,
} from "@/lib/questionnaire-merge";
import { hasQuestionnaire } from "@/lib/questionnaire-rules";
import { getQuestionnaire, type Questionnaire } from "@/lib/questionnaires";
import { secretMatches } from "@/lib/secret-match";

export function formKey(projectId: string): string | undefined {
  const secret = process.env.AUTH_SECRET?.trim();
  if (!secret || !projectId) return undefined;
  return createHmac("sha256", secret).update(`form:${projectId}`).digest("hex").slice(0, 16);
}

export function formKeyMatches(projectId: string, key: string | undefined): boolean {
  const expected = formKey(projectId);
  // Anything but 16 hex characters is no key.
  if (!expected || !key || !/^[0-9a-f]{16}$/.test(key)) return false;
  return secretMatches(key, expected);
}

// The project a posted key is good for: the posted project's id when the key
// is that project's, else null. A key trusts only the project it was made
// for, so a wrong, empty or mangled key, or another project's, is null.
export function keyFor(projectId: string | undefined, key: string | undefined): string | null {
  if (!projectId || !isRecordId(projectId)) return null;
  return formKeyMatches(projectId, key) ? projectId : null;
}

// A sibling's keyed form link: its project and key, by service.
export type SiblingLinks = Record<string, { project: string; key: string }>;

// The keyed links to the projects found for a thank-you, by service. A submit
// trusted by the key alone may be a partner's, under the client's address,
// which the form fills in. So a surprise's link goes only to its client
// (`client`) signed in, and to nobody else while that can't be checked
// (surprisesAmong). One with no key (no AUTH_SECRET) is left out.
async function siblingLinks(
  found: readonly { service: string; project: string; client?: string }[],
  sessionEmail: string | undefined,
  route: string,
): Promise<SiblingLinks> {
  const visitor = sessionEmail?.trim() ? normalizeEmail(sessionEmail) : "";
  const others = found.filter(({ client }) => !visitor || !client || normalizeEmail(client) !== visitor);
  const hidden = await surprisesAmong(others.map((f) => f.project), route);
  const links: SiblingLinks = {};
  for (const { service, project } of found) {
    const key = formKey(project);
    if (key && !hidden.has(project)) links[service] = { project, key };
  }
  return links;
}

// A keyed form link's project and key, for each of `services` the trusting
// address has an open project of, as its client or its partner
// (openProjectsByService, which leaves out a surprise whose partner it is):
// what a trusted submit's bundle siblings link to on a one-off (a booking's
// session links its own, keyedBookingSessions). `sessionEmail` is the portal
// sign-in it came with, if any (siblingLinks). A service with no such project
// is left out. Empty when the store can't be read (reported at warning).
export async function keyedOpenProjects(
  { email, sessionEmail, services }: { email: string; sessionEmail?: string; services: readonly string[] },
  route: string,
): Promise<SiblingLinks> {
  if (!services.length) return {};
  try {
    const open = Object.entries(await openProjectsByService(email, services, surprisesAmong));
    const found = open.map(([service, project]) => ({ service, project, client: email }));
    return await siblingLinks(found, sessionEmail, route);
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage: "siblings" }, level: "warning" });
    return {};
  }
}

// What a trusted submit on a booking's session links to next: each of the
// booking's other services with a questionnaire, keyed to its first open
// session with no answers (answerTarget, the order the answers go in), in
// session order. Only sessions with the answering session's pair
// (sameBooking; one left out is reported) and owned by the trusting address
// count. A service whose sessions all have answers gets no link, and the
// form's own service none (a second session's answers come nearer its
// date). In a surprise's booking only the client signed in (`sessionEmail`)
// gets any (siblingLinks). Empty when the sessions can't be read (reported at
// warning).
export async function keyedBookingSessions(
  input: { bookingId: string; sessionId: string; service: string; email: string; sessionEmail?: string },
  route: string,
): Promise<SiblingLinks> {
  try {
    const sessions = sessionOrder(await listBookingMembers(input.bookingId));
    const self = sessions.find((s) => s.id === input.sessionId);
    if (!self) return {};
    const same = sameBooking(self, sessions);
    if (same.length < sessions.length) reportBookingPair(route);
    const email = normalizeEmail(input.email);
    const owned = same.filter((s) => [s.email, s.partnerEmail].some((a) => !!a && normalizeEmail(a) === email));
    const today = studioToday();
    const services = new Set(owned.map((s) => s.serviceType).filter((s): s is string => !!s && s !== input.service));
    const found = [...services].filter(hasQuestionnaire).flatMap((service) => {
      const target = answerTarget(owned, service, today);
      return target ? [{ service, project: target.id, client: target.email }] : [];
    });
    return await siblingLinks(found, input.sessionEmail, route);
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage: "siblings" }, level: "warning" });
    return {};
  }
}

// A booking's session's keyed form, as its page and its checks read it: the
// session's package, if any, which in a bundle's booking is what the session
// really is (realPackage), since its own names the whole bundle or nothing.
// The form never asks for it (BOOKING_FORM_OMITS), yet sections and plan PDFs
// show or hide by it, so the page, the submit and the plan PDF all go by this
// value when the answers carry no package (bookingFormAnswers).
export type BookingForm = { package?: string };

// The keyed project as the booking form reads it: whether it is a session of
// a booking, and its package; in none, also the package its name alone gives
// it (`named`). Null when the read fails (reported at warning as
// `booking-form`).
async function keyedSession(
  id: string,
  route: string,
): Promise<{ inBooking: boolean; package?: string; named?: string } | null> {
  try {
    const project = await getClientById(id);
    if (!project) return { inBooking: false };
    const booking = project.bundleId ? await getBooking(project.bundleId, route, { money: "client" }) : null;
    const packageName = booking?.money?.packageName;
    // The other sessions say which of the bundle's this one is.
    const sessions = booking && bundleNamed(packageName) ? sessionOrder(await listBookingMembers(booking.id)) : [];
    return {
      inBooking: !!booking,
      package: realPackage(project, { packageName, sessions }),
      ...(booking ? {} : { named: packageByName(project) }),
    };
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage: "booking-form" }, level: "warning" });
    return null;
  }
}

// The package a project's session really is, on a booking: what the answers
// joining it are read with (attachQuestionnaire and acceptHeldAnswers in
// src/lib/clients.ts). Undefined for none, and when the read fails.
export async function sessionPackage(projectId: string, route: string): Promise<string | undefined> {
  return (await keyedSession(projectId, route))?.package;
}

// The fields BOOKING_FORM_OMITS names, as a set.
const OMITTED = new Set(BOOKING_FORM_OMITS);

// A questionnaire as a booking's session's keyed form shows it, and as its
// submit and plan PDF are checked: without the fields BOOKING_FORM_OMITS
// names, and without a section they leave empty.
export function bookingSessionForm(q: Questionnaire): Questionnaire {
  const sections = q.sections
    .map((section) => ({ ...section, fields: section.fields.filter((f) => !OMITTED.has(f.id)) }))
    .filter((section) => section.fields.length > 0);
  return { ...q, sections };
}

// The questionnaire a held set answers, as the project taking it asks it: the
// booking's form on a booking's session (`onBooking`). None for a service with
// no questionnaire.
export function heldForm(service: string | null | undefined, onBooking: boolean): Questionnaire | undefined {
  const form = service ? getQuestionnaire(service) : undefined;
  return form && onBooking ? bookingSessionForm(form) : form;
}

// What accepting the set held on `holder` changes on each project it may go
// to, a line for each of that project's own details (heldChanges in
// src/lib/clients.ts), as the owner's page has read them: `view` is the
// holder's booking, whose bundle says what package a session really is
// (keyedSession). Reads nothing.
export function heldChangesOn(
  holder: ClientRecordFull,
  view: Pick<BookingView<ClientRecordFull>, "booking" | "sessions"> | null,
): (onto: ClientRecordFull) => string[] {
  const form = heldForm(holder.questionnairePendingService, !!view);
  const packageName = view?.booking.money?.packageName;
  return (onto) =>
    heldChanges(holder, onto, {
      form,
      booking: !!view,
      ...(view ? { sessionPackage: realPackage(onto, { packageName, sessions: view.sessions }) } : {}),
    });
}

// Whether the contract on a lead's booking books it (bookingTodayOn, as Today
// counts it), for attachQuestionnaire. Throws when the booking can't be read.
export async function bookingContractIn(project: { id: string; bundleId: string }, route: string): Promise<boolean> {
  const booking = await getBooking(project.bundleId, route, { money: "owner" });
  if (!booking) return false;
  const sessions = sessionOrder(await listBookingMembers(booking.id));
  return !!bookingTodayOn(booking, sessions, studioToday()).get(project.id)?.contractIn;
}

// The answers a booking's session's keyed form is checked and its plan PDF
// drawn with: the client's own, with the session's package when they carry
// none, so the sections a package shows or hides are the ones the
// client saw. A page from before the session joined its booking still asked
// for the package, and the client's pick decided what it showed, so a posted
// package stands. Neither is saved with the answers or synced onto a
// booking's session (syncedAnswers).
export function bookingFormAnswers(
  answers: Record<string, string | string[]>,
  form: BookingForm,
): Record<string, string | string[]> {
  const posted = answers.package;
  if ((typeof posted === "string" && posted.trim()) || !form.package) return answers;
  return { ...answers, package: form.package };
}

// What a questionnaire submit or plan PDF request posts (questionnaireBody),
// with `bookingForm`: true when the form opened as a booking's session's
// keyed form and left out what bookingSessionForm leaves out.
export const formPostBody = questionnaireBody.extend({ bookingForm: z.boolean().optional() });

// How a submit or plan PDF request is checked: as a booking's session's keyed
// form (bookingSessionForm, with bookingFormAnswers) when the key is a
// booking's session's, or when the form said so with a key good for its
// project. The form's own word covers a session taken out of
// its booking since the page loaded, and a failed read; the package isn't
// synced on a booking's session anyway. One taken out of a bundle's booking
// goes by the name the bundle gave it, so a surprise proposal's answers are
// still checked as a proposal's. Null for any other request.
export async function checkedAsBookingForm(
  post: { project?: string; key?: string; bookingForm?: boolean },
  route: string,
): Promise<BookingForm | null> {
  const id = keyFor(post.project, post.key);
  if (!id) return null;
  const read = await keyedSession(id, route);
  if (read?.inBooking || post.bookingForm === true) return { package: read?.named ?? read?.package };
  return null;
}

// What the inquiry form opens with for this project: the client's name, email
// and phone, in the forms' own field names. Never its date or anything else it
// has, which the form doesn't show: a surprise's partner may hold the link.
// Nothing for a wrong or missing key, or when the project can't be read
// (reported).
export async function knownDetails(
  projectId: string | undefined,
  key: string | undefined,
  route: string,
): Promise<Record<string, string>> {
  const id = keyFor(projectId, key);
  if (!id) return {};
  try {
    const project = await getClientFull(id);
    if (!project) return {};
    const { clientName, email, phone } = project;
    return projectDetails({ clientName, email, phone });
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage: "prefill" }, level: "warning" });
    return {};
  }
}

// ── What a questionnaire opens with ──

// The answers a project has, as the visitor may know of them.
export type Earlier =
  // The project's client or partner, signed in to the portal: the answers
  // themselves, with the project's own details over them, a fingerprint of the
  // stored ones (answersSeen), and `wrote`, what they gave for each detail the
  // project now says otherwise, ready to show ("June 14, 2027").
  | { by: "signed-in"; at?: string; seen: string; answers: Answers; wrote: Record<string, string> }
  // The emailed link, with its key: that there are answers, and which
  // questions they answer and open, by id.
  | { by: "link"; at?: string; kept: KeptOpen }
  // A form that opened short: nothing, not even whether there are any, so
  // every one reads the same.
  | { by: "short"; at?: undefined };

export type FormOpening = {
  // The project's own details (projectDetails), for a link with its key or
  // its client or partner signed in. Opened short, only who the couple are.
  details: Answers;
  // When the project was created, which decides the prices the form names
  // (formAtPrices in questionnaires.ts). Told without a key too, since the
  // link in an email with anyone in Cc carries none: the day says only which
  // price list applies.
  createdAt?: string;
  // The booking form's session, when the project is one (BookingForm). None
  // on a form opened short or a project that can't be read, which ask for the
  // package themselves.
  booking: BookingForm | null;
  // The project's key, when the link had it or the visitor is signed in as
  // its client or partner: what the form posts.
  key?: string;
  // The answers the project has, if any. Answers held for review never count.
  earlier?: Earlier;
  // Every question the project has an answer to, by id, so the page doesn't
  // fill one in from the address. For the page alone: on the emailed link the
  // form is told only of the required ones. None on a form opened short.
  answered: string[];
};

// The other details a different earlier answer is shown under.
const WROTE = ["fullName", "partnerFullName", "guestCount"];

// What the visitor wrote for each detail the project now says otherwise, as
// their form shows it: the date and the package as everything else tells them
// apart (detailsApart), where the form asks for them. Not the two names when
// the answers came from the partner's address: theirs are read from the other
// side.
function wroteFor(form: Questionnaire, saved: Answers, details: Answers, fromPartner: boolean): Record<string, string> {
  const asked = new Set(form.sections.flatMap((s) => s.fields.map((f) => f.id)));
  const own = offeredAnswers(details, form);
  const words = (id: string, answers: Answers) =>
    isBlankAnswer(answers[id]) ? "" : [answers[id]].flat().join(", ").trim();
  const text = (id: string) => words(id, own) || undefined;
  const apart = detailsApart(saved, {
    eventDate: text("eventDate"),
    package: text("package"),
    serviceType: form.slug,
  });
  return Object.fromEntries([
    ...apart.filter((d) => asked.has(d.id)).map((d) => [d.id, d.wrote]),
    ...WROTE.flatMap((id) => {
      if (!asked.has(id) || (fromPartner && /fullname$/i.test(id))) return [];
      const [was, now] = [words(id, saved), words(id, own)];
      return was && now && was.toLowerCase() !== now.toLowerCase() ? [[id, was]] : [];
    }),
  ]);
}

// What a questionnaire opens with for this link and this visitor. With the
// project's key, or for its client or partner signed in, the project's details
// and its booking's form. Of the answers it has, a signed-in client or partner
// gets the answers, and the key alone only which questions they answer and
// open (Earlier). Anyone else, a studio or second photographer's sign-in
// included, gets the day the project was created and nothing that says there
// are answers. A project that can't be read opens the form empty (reported at
// warning), as any other form asks, so nothing tells what the session is.
//
// A partner is nobody on a surprise, signed in or not, and they may hold its
// link from before it was one, as may one taken off since. So on a surprise
// that has or had a partner, the key alone opens the form short for everyone
// but its client signed in: the couple's names, the client's email and phone,
// the created day and the key. A surprise check that can't be read counts as
// one (surprisesAmong, which tries twice and reports it).
export async function openForm({
  questionnaire,
  projectId,
  key: linkKey,
  sessionEmail,
}: {
  questionnaire: Questionnaire;
  projectId?: string;
  key?: string;
  sessionEmail?: string;
}): Promise<FormOpening> {
  const route = "questionnaire";
  if (!projectId || !isRecordId(projectId)) return { details: {}, booking: null, answered: [] };
  const keyed = formKeyMatches(projectId, linkKey);
  const visitor = sessionEmail?.trim() ? normalizeEmail(sessionEmail) : "";
  // Read beside the project; it never throws.
  const reading = keyed || visitor ? keyedSession(projectId, route) : null;
  let project: ClientRecordFull | null = null;
  try {
    project = await getClientFull(projectId);
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage: "prefill" }, level: "warning" });
  }
  const isVisitor = (address: string | undefined) => !!visitor && !!address && normalizeEmail(address) === visitor;
  const client = isVisitor(project?.email);
  const partner = !client && isVisitor(project?.partnerEmail);
  // Asked only where the answer changes what opens.
  const mayTell = !!project && !client && (partner || (keyed && hadPartner(project)));
  const hidden = mayTell && (await surprisesAmong([projectId], route)).has(projectId);
  const signedIn = client || (partner && !hidden);
  if (!keyed && !signedIn) return { details: {}, createdAt: project?.createdAt, booking: null, answered: [] };

  const key = formKey(projectId);
  if (!project) return { details: {}, booking: null, key, answered: [] };
  if (hidden) {
    const { clientName, email, phone, partnerName, createdAt } = project;
    const couple = projectDetails({ clientName, email, phone, partnerName });
    return { details: couple, createdAt, booking: null, key, earlier: { by: "short" }, answered: [] };
  }

  const session = await reading;
  const booking: BookingForm | null = session?.inBooking ? { package: session.package } : null;
  const opening = { booking, key };
  const details = projectDetails(project);
  const saved = snapshotAnswers(project.questionnaireSnapshot) as Answers;
  if (Object.values(saved).every((v) => isBlankAnswer(v))) {
    return { details, createdAt: project.createdAt, ...opening, answered: [] };
  }

  const form = booking ? bookingSessionForm(questionnaire) : questionnaire;
  const withPackage = projectDetails(project, session ? session.package : project.package);
  const read = earlierAnswers(form, saved, withPackage);
  const fields = form.sections.flatMap((s) => s.fields);
  const asked = [...fields.map((f) => [f.id, f.type] as const), ["referralOther", "text"] as const];
  const answered = asked.filter(([id, type]) => !isBlankAnswer(read[id], type)).map(([id]) => id);
  const at = project.questionnaireAt || undefined;
  if (!signedIn) {
    const earlier: Earlier = { by: "link", at, kept: keptOpen(form, saved, withPackage) };
    return { details, createdAt: project.createdAt, ...opening, earlier, answered };
  }
  const from = typeof saved.email === "string" ? normalizeEmail(saved.email) : "";
  const fromPartner =
    !!from && !!project.partnerEmail && from === normalizeEmail(project.partnerEmail) && from !== normalizeEmail(project.email ?? "");
  // The booking form never asks for the package. When the session has none of
  // its own, one they gave before it joined the booking still decides which
  // sections it shows, as it will when their answers join these.
  const said = typeof read.package === "string" ? read.package : undefined;
  return {
    details,
    createdAt: project.createdAt,
    ...opening,
    ...(booking && !booking.package && said ? { booking: { package: said } } : {}),
    earlier: {
      by: "signed-in",
      at,
      seen: answersSeen(project.questionnaireSnapshot),
      answers: Object.fromEntries(answered.map((id) => [id, read[id]])),
      wrote: wroteFor(form, saved, withPackage, fromPartner),
    },
    answered,
  };
}
