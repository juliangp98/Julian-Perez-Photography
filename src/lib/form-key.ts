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
// On a booking's session the keyed form is the booking's (keyedToBooking):
// it leaves out the package and "Related sessions" (bookingSessionForm), and
// a trusted submit's sibling links go to the booking's other services
// (keyedBookingSessions).

import "server-only";
import { createHmac } from "node:crypto";
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import {
  getClientById,
  getClientFull,
  isRecordId,
  listBookingMembers,
  normalizeEmail,
  openProjectsByService,
  reportBookingPair,
} from "@/lib/clients";
import { getBooking, surprisesAmong } from "@/lib/bookings-store";
import { BOOKING_FORM_OMITS } from "@/lib/booking-fields";
import { answerTarget, sameBooking, sessionOrder } from "@/lib/bookings";
import { bundleNamed, packageByName, realPackage } from "@/lib/bundles";
import { studioToday } from "@/lib/field-format";
import { questionnaireBody } from "@/lib/questionnaire-input";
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

// A keyed form link's project and key, for each of `services` the address has
// an open project of, as its client or its partner (openProjectsByService):
// what a trusted submit's bundle siblings link to on a one-off (a booking's
// session links its own, keyedBookingSessions). A service with no such
// project, or no key (no AUTH_SECRET), is left out. Empty when the store
// can't be read (reported at warning).
export async function keyedOpenProjects(
  email: string,
  services: readonly string[],
  route: string,
): Promise<SiblingLinks> {
  if (!services.length) return {};
  try {
    const found = await openProjectsByService(email, services, surprisesAmong);
    const links: SiblingLinks = {};
    for (const [service, project] of Object.entries(found)) {
      const key = formKey(project);
      if (key) links[service] = { project, key };
    }
    return links;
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
// date). Empty when the sessions can't be read (reported at warning).
export async function keyedBookingSessions(
  input: { bookingId: string; sessionId: string; service: string; email: string },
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
    const links: SiblingLinks = {};
    for (const s of owned) {
      const service = s.serviceType;
      if (!service || service === input.service || Object.hasOwn(links, service) || !getQuestionnaire(service)) continue;
      const target = answerTarget(owned, service, today);
      const key = target ? formKey(target.id) : undefined;
      if (target && key) links[service] = { project: target.id, key };
    }
    return links;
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

// Whether a form's link is a booking's session's keyed link (the key is the
// project's and the project is a session of a booking), with the session's
// package. Null for any other link, and when the read fails.
export async function keyedToBooking(
  projectId: string | undefined,
  key: string | undefined,
  route: string,
): Promise<BookingForm | null> {
  const id = keyFor(projectId, key);
  if (!id) return null;
  const read = await keyedSession(id, route);
  return read?.inBooking ? { package: read.package } : null;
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
// form (bookingSessionForm, with bookingFormAnswers) when the link is a
// booking's session's (keyedToBooking), or when the form said so with a key
// good for its project. The form's own word covers a session taken out of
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

// What a form opens with for this project: the client's name, email, phone,
// partner, date and guest count, in the form's own field names, and when the
// project was created, which decides the prices the form names (formAtPrices
// in questionnaires.ts). No details for a wrong or missing key, but still
// when it was created: the link in an email with anyone in Cc carries no key,
// and the day says only which price list applies. Neither when the project
// can't be read (reported).
export async function knownDetails(
  projectId: string | undefined,
  key: string | undefined,
  route: string,
): Promise<{ details: Record<string, string>; createdAt?: string }> {
  if (!projectId || !isRecordId(projectId)) return { details: {} };
  try {
    const r = await getClientFull(projectId);
    if (!r) return { details: {} };
    if (!formKeyMatches(projectId, key)) return { details: {}, createdAt: r.createdAt };
    const known: Record<string, string | undefined> = {
      fullName: r.clientName,
      email: r.email,
      phone: r.phone,
      partnerFullName: r.partnerName,
      eventDate: r.eventDate,
      guestCount: r.guestCount != null ? String(r.guestCount) : undefined,
    };
    return {
      details: Object.fromEntries(Object.entries(known).filter((e): e is [string, string] => !!e[1]?.trim())),
      createdAt: r.createdAt,
    };
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage: "prefill" }, level: "warning" });
    return { details: {} };
  }
}
