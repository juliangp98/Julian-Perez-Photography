// Server-only: a project read for a journal post, and what may be started from it
// (src/lib/journal-offer.ts). The Content page and the draft's route both read
// here, so what he's shown and what a draft is made of are worked out one way,
// the second time from a fresh read. It reads the project whole, its booking,
// what bears on sharing it, and the thread; only the offer leaves here. For a
// post about the whole booking it does the same for every session, whose answers
// about sharing come from a small read of their own (withSessionSharing).

import "server-only";
import * as Sentry from "@sentry/nextjs";
import { bookingWithSessions } from "@/lib/bookings-store";
import { listBookingMessages } from "@/lib/booking-thread";
import {
  getClientFull,
  listBookingMembers,
  listSharingNear,
  listShotProjects,
  withSessionSharing,
  type ClientRecordFull,
} from "@/lib/clients";
import { eventDay, studioToday } from "@/lib/field-format";
import { isFinished, journalOffer, postOffer, type PostOffer } from "@/lib/journal-offer";
import type { PostProjectChoice } from "@/lib/journal-words";
import { plainError } from "@/lib/plain-error";
import { sessionName, sessionNames } from "@/lib/project-name";
import { sharingView } from "@/lib/sharing-words";
import { listedName } from "@/lib/today-list";

// What a post may be started from on a project, or, with `all`, on every session
// of its booking. Null for a project that isn't there. Throws when any of it
// can't be read: a booking or a thread that didn't load is never none.
export async function readPostOffer(id: string, route: string, { all = false }: { all?: boolean } = {}): Promise<PostOffer | null> {
  const record = await getClientFull(id);
  if (!record) return null;
  const known = record.bundleId ? await bookingWithSessions(record, route) : null;
  // A `bundle_id` no booking names still ties the projects that hold it, for the
  // surprise rule: one of them may be the proposal.
  const grouped = record.bundleId && !known ? await listBookingMembers(record.bundleId) : [];
  const booking = known
    ? { packageName: known.booking.money?.packageName, sessions: known.sessions }
    : grouped.length > 1
      ? { sessions: grouped }
      : null;
  const whole = all && !!known && known.sessions.length > 1;
  const sessions = whole ? await sessionsOf(record, known.sessions, known.booking.id, route) : [record];
  const [near, thread] = await Promise.all([
    Promise.all(sessions.map((s) => listSharingNear(s, known?.booking.id ?? record.bundleId))),
    listBookingMessages(record, { route, known }),
  ]);
  const names = known ? sessionNames(known.sessions) : new Map<string, string>();
  const offers = sessions.map((session, i) =>
    journalOffer({
      record: session,
      booking,
      sharing: sharingView(session, near[i], (row) => names.get(row.id) ?? sessionName(row)),
      messages: thread.messages,
      people: thread.rowPeople,
      name: whole ? (names.get(session.id) ?? sessionName(session)) : listedName(record),
    }),
  );
  const opened = { id: record.id, name: listedName(record), href: `/admin/projects/${record.id}` };
  return postOffer(offers, opened, known?.sessions.length ?? 1);
}

// A booking's sessions, each with its own answer about sharing: the opened one as
// it was read whole. Any that can't be read count as not asked, which stops the
// draft.
async function sessionsOf(record: ClientRecordFull, sessions: ClientRecordFull[], bookingId: string, route: string) {
  const read = await withSessionSharing(sessions, bookingId).catch((err) => {
    const plain = plainError("Reading a booking's answers about sharing failed", err);
    Sentry.captureException(plain, { tags: { route, stage: "session-sharing" }, level: "warning" });
    return sessions;
  });
  return read.map((s) => (s.id === record.id ? record : s));
}

// The projects a post can be started from, the newest shoot first, each named as
// the hub's own lists name it, with whose it is where a bundle named it: the ones
// that are over. Whether a draft can be made of one yet, it says itself.
export async function listPostProjects(today: string = studioToday()): Promise<PostProjectChoice[]> {
  const day = (r: { eventDate?: string }) => eventDay(r.eventDate);
  return (await listShotProjects())
    .filter((r) => isFinished(r, today))
    .sort((a, b) => (day(a) < day(b) ? 1 : day(a) > day(b) ? -1 : 0))
    .map((r) => ({ id: r.id, name: listedName(r) }));
}
