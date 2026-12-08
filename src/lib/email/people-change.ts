// One change to the people on a project (the partner or the Cc list), as the
// people card's route (/api/admin/people) and Compose's "Keep on this
// project" (/api/admin/send-email) both make it. In order: whether the
// address may take that role (peopleRefusal in src/lib/project-people.ts; a
// removal is never refused, so an older row that disagrees can still be
// cleaned up), the write (changePeople in src/lib/clients.ts, which only
// writes), a fresh read when the write changed nothing (to tell an address
// already there from one that became someone else's meanwhile), the client's
// notice (sendPeopleNotice, on a new or changed partner and an added Cc,
// never on a removal), then the activity note, which says whether the notice
// went. A thrown write or re-read is the caller's failure; once a write has
// changed something nothing here throws: a failed notice or note is a Sentry
// warning tagged with the caller's route. Server-only.

import "server-only";
import * as Sentry from "@sentry/nextjs";
import { addNote, changePeople, getClientFull, peopleColumnsPresent, type ClientRecordFull, type PeopleAction } from "@/lib/clients";
import { getSiteSettings } from "@/lib/content";
import { normalizeEmail } from "@/lib/field-format";
import { peopleRefusal } from "@/lib/project-people";
import { studioMatch } from "./email-helpers";
import { sendPeopleNotice } from "./notify";
import { describeEmailFailure } from "./send";
import { clientFirst } from "./thread-mail";

// What a change answered: the people as they are now, whether this change
// wrote anything, and whether the client's notice went (with why not); or
// why nothing was written, with the status a route answers it with (422 a
// refusal, 404 a project that's gone, 503 a store without the people SQL).
export type PeopleSaved = {
  ok: true;
  changed: boolean;
  partnerEmail: string | null;
  ccEmails: string[];
  notice: "sent" | "failed" | "none";
  reason?: string;
};
export type PeopleRefused = { ok: false; status: 404 | 422 | 503; error: string };
export type PeopleOutcome = PeopleSaved | PeopleRefused;

// What a store without the people columns or functions answers.
export const PEOPLE_SQL_FIRST = "Run the people SQL first.";

const refused = (status: PeopleRefused["status"], error: string): PeopleRefused => ({ ok: false, status, error });

// The people as a record holds them.
function peopleOf(record: Pick<ClientRecordFull, "partnerEmail" | "ccEmails">) {
  return { partnerEmail: record.partnerEmail || null, ccEmails: record.ccEmails ?? [] };
}

// The activity note for a change that wrote, before the notice's part.
function changeNote(action: PeopleAction, address: string, before: string | null): string {
  if (action === "set-partner") {
    return before && before !== address
      ? `Partner email changed from ${before} to ${address}.`
      : `Partner email set to ${address}.`;
  }
  if (action === "remove-partner") return `Partner email removed (${address}).`;
  if (action === "add-cc") return `Cc added: ${address}.`;
  return `Cc removed: ${address}.`;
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

  if (adds && studio) {
    const reason = peopleRefusal(address, role, record, studio);
    if (reason) return refused(422, reason);
  }
  const before = record.partnerEmail ? normalizeEmail(record.partnerEmail) : null;
  if (change.action === "set-partner" && before === address) {
    return { ok: true, changed: false, ...peopleOf(record), notice: "none" };
  }

  const wrote = await changePeople(record.id, { action: change.action, email: address });
  if (wrote === "missing") return refused(503, PEOPLE_SQL_FIRST);
  if (!wrote.changed) {
    // Nothing was written: already there, not there to remove, or the
    // project changed since it was read. The fresh read says which.
    const fresh = await getClientFull(record.id);
    if (!fresh) return refused(404, "That project wasn't found.");
    if (adds && studio) {
      const reason = peopleRefusal(address, role, fresh, studio);
      if (reason) return refused(422, reason);
    }
    return { ok: true, changed: false, ...peopleOf(fresh), notice: "none" };
  }

  const now = {
    partnerEmail: wrote.partnerEmail !== undefined ? wrote.partnerEmail : peopleOf(record).partnerEmail,
    ccEmails: wrote.ccEmails ?? peopleOf(record).ccEmails,
  };

  let notice: PeopleSaved["notice"] = "none";
  let reason: string | undefined;
  if (adds) {
    try {
      await sendPeopleNotice({ project: record, role, address, key });
      notice = "sent";
    } catch (err) {
      Sentry.captureException(err, { tags: { route, stage: "notice" }, level: "warning" });
      notice = "failed";
      reason = describeEmailFailure(err);
    }
  }

  const first = clientFirst({ email: record.email ?? "", name: record.clientName });
  const note = changeNote(change.action, address, before);
  try {
    await addNote(record.id, notice === "failed" ? `${note} ${first} wasn't emailed about it.` : note);
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage: "note" }, level: "warning" });
  }

  return { ok: true, changed: true, ...now, notice, ...(reason ? { reason } : {}) };
}
