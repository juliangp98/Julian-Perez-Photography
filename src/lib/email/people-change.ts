// One change to the people on a project (the partner or the Cc list), as the
// people card's route (/api/admin/people) and Compose's "Keep on this
// project" (/api/admin/send-email) both make it. In order: whether the
// address may take that role (peopleRefusal in src/lib/project-people.ts; a
// removal is never refused, so an older row that disagrees can still be
// cleaned up), whether a new partner would learn of a surprise (surpriseOn in
// src/lib/bookings-store.ts, which refuses until its day has passed), the
// write (changePeople in src/lib/clients.ts, which only
// writes), a fresh read when the write changed nothing (to tell an address
// already there from one that became someone else's meanwhile), the client's
// notice (sendPeopleNotice, on a new or changed partner and an added Cc,
// never on a removal), then the activity note, which says whether the notice
// went. A thrown write or re-read is the caller's failure; once a write has
// changed something nothing here throws: a failed notice or note is a Sentry
// warning tagged with the caller's route. Server-only.
//
// On a session of a booking the partner is every session's, since the
// sessions share one pair of addresses: the address is checked against every
// session's people (a Cc or second-photographer refusal found on another
// session names it), then changed on all of them in one SQL statement
// (replaceBookingAddress in src/lib/bookings-store.ts), or on none. The
// client's notice still goes once, on the session the change was made on,
// and every session gets the activity note. The Cc list stays each
// session's own. On a one-off the partner write is made only while the
// project is still outside a booking (the `bundle_id` read with it); one
// that joined a booking since is read again and changed the booking's way.

import "server-only";
import * as Sentry from "@sentry/nextjs";
import {
  addNote,
  changePeople,
  getClientFull,
  peopleColumnsPresent,
  type ClientRecordFull,
  type PeopleAction,
} from "@/lib/clients";
import { BOOKING_REFUSAL, type BookingView } from "@/lib/bookings";
import { bookingOf, replaceBookingAddress, surpriseOn } from "@/lib/bookings-store";
import { getSiteSettings } from "@/lib/content";
import { normalizeEmail } from "@/lib/field-format";
import { sessionName, sessionNames } from "@/lib/project-name";
import { PEOPLE_REFUSALS, partnerRemovedNote, peopleRefusal } from "@/lib/project-people";
import { studioMatch, type StudioMatch } from "./email-helpers";
import { sendPeopleNotice } from "./notify";
import { describeEmailFailure } from "./send";
import { clientFirst } from "./thread-mail";

// What a change answered: the people as they are now, whether this change
// wrote anything, and whether the client's notice went (with why not); or
// why nothing was written, with the status a route answers it with (422 a
// refusal, 404 a project that's gone, 409 a booking's people changed since
// they were read, 503 a store without the people or bookings SQL).
export type PeopleSaved = {
  ok: true;
  changed: boolean;
  partnerEmail: string | null;
  ccEmails: string[];
  notice: "sent" | "failed" | "none";
  reason?: string;
};
export type PeopleRefused = { ok: false; status: 404 | 409 | 422 | 503; error: string };
export type PeopleOutcome = PeopleSaved | PeopleRefused;

// What a store without the people columns or functions answers.
export const PEOPLE_SQL_FIRST = "Run the people SQL first.";

const GONE = "That project wasn't found.";

const refused = (status: PeopleRefused["status"], error: string): PeopleRefused => ({ ok: false, status, error });

// The people as a record holds them.
function peopleOf(record: Pick<ClientRecordFull, "partnerEmail" | "ccEmails">) {
  return { partnerEmail: record.partnerEmail || null, ccEmails: record.ccEmails ?? [] };
}

const unchanged = (record: ClientRecordFull): PeopleSaved => ({
  ok: true,
  changed: false,
  ...peopleOf(record),
  notice: "none",
});

// The activity note for a change that wrote, before the notice's part.
function changeNote(action: PeopleAction, address: string, before: string | null): string {
  if (action === "set-partner") {
    return before && before !== address
      ? `Partner email changed from ${before} to ${address}.`
      : `Partner email set to ${address}.`;
  }
  if (action === "remove-partner") return partnerRemovedNote(address);
  if (action === "add-cc") return `Cc added: ${address}.`;
  return `Cc removed: ${address}.`;
}

type Partner = "set-partner" | "remove-partner";
const partnerAction = (action: PeopleAction): action is Partner =>
  action === "set-partner" || action === "remove-partner";

// Tells the client about a new partner or Cc address, on the project the
// change was made on. Never throws: a failure is a warning, with why.
async function notice(
  record: ClientRecordFull,
  role: "partner" | "cc",
  address: string,
  { route, key }: { route: string; key: string },
): Promise<Pick<PeopleSaved, "notice" | "reason">> {
  try {
    await sendPeopleNotice({ project: record, role, address, key });
    return { notice: "sent" };
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage: "notice" }, level: "warning" });
    return { notice: "failed", reason: describeEmailFailure(err) };
  }
}

// The activity note on each project, and on `record`, the one the change was
// made on, whether the client's notice failed. Never throws.
async function noteChange(
  record: ClientRecordFull,
  ids: readonly string[],
  note: string,
  failed: boolean,
  route: string,
): Promise<void> {
  const first = clientFirst({ email: record.email ?? "", name: record.clientName });
  await Promise.all(
    ids.map(async (id) => {
      try {
        await addNote(id, failed && id === record.id ? `${note} ${first} wasn't emailed about it.` : note);
      } catch (err) {
        Sentry.captureException(err, { tags: { route, stage: "note" }, level: "warning" });
      }
    }),
  );
}

// The partner of a booking's session, set, changed or taken off on every
// session of the booking together. `record` is the session the change was
// made on, read with the booking (`view`).
async function saveBookingPartner(
  record: ClientRecordFull,
  view: BookingView<ClientRecordFull>,
  action: Partner,
  address: string,
  { route, key, studio }: { route: string; key: string; studio?: StudioMatch },
): Promise<PeopleOutcome> {
  const names = sessionNames(view.sessions);
  const nameOf = (s: ClientRecordFull) => names.get(s.id) ?? sessionName(s);
  const before = record.partnerEmail ? normalizeEmail(record.partnerEmail) : null;
  if (action === "set-partner") {
    // Saving the partner this session already has changes nothing, even where
    // another session (swapped roles) has that address as its client.
    if (before === address) return unchanged(record);
    // This session's people first, then each other session's, in order.
    if (studio) {
      for (const s of [record, ...view.sessions.filter((s) => s.id !== record.id)]) {
        const reason = peopleRefusal(address, "partner", s, studio, s.id === record.id ? {} : { session: nameOf(s) });
        if (reason) return refused(422, reason);
      }
    }
    if (await surpriseOn(record.id, route)) return refused(422, PEOPLE_REFUSALS.surprise);
  }

  const out =
    action === "set-partner"
      ? await replaceBookingAddress(view.booking.id, before, address)
      : await replaceBookingAddress(view.booking.id, address, null);
  switch (out.outcome) {
    case "done":
      break;
    case "sql-missing":
      return refused(503, BOOKING_REFUSAL.sqlMissing);
    case "changed":
      return refused(409, BOOKING_REFUSAL.changed);
    case "cc":
      return refused(422, BOOKING_REFUSAL.ccInBooking);
    case "taken":
      return refused(422, BOOKING_REFUSAL.taken);
    case "client-elsewhere": {
      const there = view.sessions.find((s) => normalizeEmail(s.email ?? "") === address);
      return refused(422, BOOKING_REFUSAL.clientElsewhere(address, there ? nameOf(there) : view.booking.label));
    }
    default:
      return refused(404, GONE);
  }

  const told = action === "set-partner" ? await notice(record, "partner", address, { route, key }) : { notice: "none" as const };
  await noteChange(
    record,
    view.sessions.map((s) => s.id),
    changeNote(action, address, before),
    told.notice === "failed",
    route,
  );
  return {
    ok: true,
    changed: true,
    partnerEmail: action === "set-partner" ? address : null,
    ccEmails: record.ccEmails ?? [],
    ...told,
  };
}

// Make one change. `record` is the caller's own read of the project
// (getClientFull), `route` its Sentry tag, and `key` names the client's
// notice (people-<key>), so a retried change never sends it twice.
export async function savePeople(
  record: ClientRecordFull,
  change: { action: PeopleAction; email: string },
  { route, key }: { route: string; key: string },
): Promise<PeopleOutcome> {
  // Before the people SQL the record lacks the columns, so no refusal could
  // be checked against them.
  if (!peopleColumnsPresent()) return refused(503, PEOPLE_SQL_FIRST);
  const address = normalizeEmail(change.email);
  const adds = change.action === "set-partner" || change.action === "add-cc";
  const role = change.action === "set-partner" ? "partner" : "cc";
  const studio = adds ? studioMatch(await getSiteSettings()) : undefined;
  const action = change.action;

  if (partnerAction(action)) {
    const view = await bookingOf(record, route);
    if (view) return saveBookingPartner(record, view, action, address, { route, key, studio });
  }

  if (adds && studio) {
    const reason = peopleRefusal(address, role, record, studio);
    if (reason) return refused(422, reason);
  }
  const before = record.partnerEmail ? normalizeEmail(record.partnerEmail) : null;
  if (action === "set-partner") {
    if (before === address) return unchanged(record);
    if (await surpriseOn(record.id, route)) return refused(422, PEOPLE_REFUSALS.surprise);
  }

  const wrote = await changePeople(
    record.id,
    { action, email: address },
    partnerAction(action) ? { bundleId: record.bundleId ?? null } : undefined,
  );
  if (wrote === "missing") return refused(503, PEOPLE_SQL_FIRST);
  if (!wrote.changed) {
    // Nothing was written: already there, not there to remove, the project
    // changed since it was read, or it joined a booking since. The fresh
    // read says which.
    const fresh = await getClientFull(record.id);
    if (!fresh) return refused(404, GONE);
    if (wrote.joined && partnerAction(action)) {
      const view = await bookingOf(fresh, route);
      if (!view) return refused(409, BOOKING_REFUSAL.changed);
      return saveBookingPartner(fresh, view, action, address, { route, key, studio });
    }
    if (adds && studio) {
      const reason = peopleRefusal(address, role, fresh, studio);
      if (reason) return refused(422, reason);
    }
    return unchanged(fresh);
  }

  const now = {
    partnerEmail: wrote.partnerEmail !== undefined ? wrote.partnerEmail : peopleOf(record).partnerEmail,
    ccEmails: wrote.ccEmails ?? peopleOf(record).ccEmails,
  };

  const told = adds ? await notice(record, role, address, { route, key }) : { notice: "none" as const };
  await noteChange(record, [record.id], changeNote(action, address, before), told.notice === "failed", route);

  return { ok: true, changed: true, ...now, ...told };
}
