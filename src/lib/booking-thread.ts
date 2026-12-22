// Server-only: a thread read across a booking's sessions, so a booking has
// one conversation. A session is in a booking while a `bookings` row has its
// `bundle_id` (src/lib/bookings-store.ts says which); its thread is then every
// session's rows, oldest first, each judged by its own session's people (a
// RowPeople, src/lib/message-visibility.ts). Only the sessions whose pair of
// addresses (bookingPair) is the asked session's are read: one whose pair was
// changed by hand is left out, and reported at warning, so one couple's ids
// and subjects never reach another's mail. A one-off, or a `bundle_id` no
// booking names, reads its own rows alone.
//
// A failed read throws, and never falls back to the session's own rows: that
// would start a second conversation in both mailboxes. A send builds no
// headers or subject from it, a relay and an alert fail so the webhook's
// retry runs them again, and nothing is saved from it.
//
// This module reads both the bookings store and the messages store, and
// neither imports it: bookings-store.ts imports messages.ts, which could not
// ask the store back. The couple's booking page reads each session's thread on
// its own (bookingThreadItems in src/lib/portal-view.ts), so these reads are
// the owner's and the mail's.

import "server-only";
import * as Sentry from "@sentry/nextjs";
import { bookingPair, samePair, type BookingRow } from "@/lib/bookings";
import { getBooking, listBookings } from "@/lib/bookings-store";
import { listMoveTargets, type MoveTarget } from "@/lib/clients";
import {
  getThreadProject,
  listMessagesOf,
  listProjectMessages,
  listThreadRowsOf,
  listThreadSessions,
  NO_PEOPLE,
  type ClientMessage,
  type ThreadProject,
  type ThreadRead,
} from "@/lib/messages";
import { peopleBySession, type RowPeople } from "@/lib/message-visibility";
import { projectPeople, type PeopleRecord, type ProjectPeople } from "@/lib/project-people";

// What a read across a booking answers beside its rows: the asked session's
// people (`people`), each row's session's people (`rowPeople`, whose `asked`
// and `session` are the asked session's), the sessions read (`sessions`: the
// asked one first, then the others in no particular order; the asked one
// alone on a one-off, none for a project that isn't there), and the booking
// when there is one.
export type BookingReadParts = {
  people: ProjectPeople;
  rowPeople: RowPeople<ProjectPeople>;
  sessions: string[];
  booking: BookingRow | null;
};

export type BookingThreadRead = ThreadRead & BookingReadParts;

export type BookingMessages = { messages: ClientMessage[] } & BookingReadParts;

type Pairable = { id: string; email?: string | null; partnerEmail?: string | null };

// The booking a project is a session of, with its other sessions whose pair
// is the project's, as the thread reads them; null for a one-off (no
// `bundle_id`, one no booking names, or a session that left the booking since
// it was read). A session whose pair differs is left out and reported at
// warning (`stage: "pair"`).
async function bookingSessions(
  asked: Pairable & { bundleId?: string | null },
  { route, founding = false }: { route: string; founding?: boolean },
): Promise<{ booking: BookingRow; others: ThreadProject[] } | null> {
  if (!asked.bundleId) return null;
  const [booking, members] = await Promise.all([
    getBooking(asked.bundleId, route),
    listThreadSessions(asked.bundleId, { founding }),
  ]);
  if (!booking || !members.some((m) => m.id === asked.id)) return null;
  const pair = bookingPair(asked.email, asked.partnerEmail);
  const others = members.filter((m) => m.id !== asked.id);
  const kept = others.filter((m) => samePair(bookingPair(m.email, m.partnerEmail), pair));
  if (kept.length < others.length) {
    const left = others.filter((m) => !kept.includes(m)).map((m) => m.id);
    Sentry.captureMessage("A booking's session has another pair of addresses, so its thread was left out.", {
      level: "warning",
      tags: { route, stage: "pair" },
      extra: { booking: booking.id, session: asked.id, left },
    });
  }
  return { booking, others: kept };
}

// The sessions' rows (each list oldest first) as one list, oldest first.
function bySent<R extends { sentAt: string }>(lists: readonly R[][]): R[] {
  const time = (r: R) => Date.parse(r.sentAt) || 0;
  return lists.flat().sort((a, b) => time(a) - time(b));
}

// The light read of a session's thread, once per send, alert or filing (its
// rows and people, with rowPeople, the sessions read and the booking): on a
// booking's session, every pair-checked session's rows; on a
// one-off, its own. A project that isn't there reads as an empty thread with
// no people. `route` tags the reports.
export async function readThreadRows(projectId: string, { route }: { route: string }): Promise<BookingThreadRead> {
  const [project, own] = await Promise.all([getThreadProject(projectId), listThreadRowsOf([projectId])]);
  if (!project) {
    return { rows: [], people: NO_PEOPLE, rowPeople: peopleBySession(projectId, NO_PEOPLE), sessions: [], booking: null };
  }
  const people = projectPeople(project);
  const found = await bookingSessions(project, { route });
  if (!found?.others.length) {
    return {
      rows: own,
      people,
      rowPeople: peopleBySession(project.id, people),
      sessions: [project.id],
      booking: found?.booking ?? null,
    };
  }
  const { booking, others } = found;
  const rest = await listThreadRowsOf(others.map((s) => s.id));
  return {
    rows: bySent([own, rest]),
    people,
    rowPeople: peopleBySession(project.id, people, new Map(others.map((s) => [s.id, projectPeople(s)]))),
    sessions: [project.id, ...others.map((s) => s.id)],
    booking,
  };
}

// A session's full rows (listProjectMessages), across its booking: on a
// booking's session, every pair-checked session's rows, oldest first, with
// each session's people from its own record (the asked one's from `record`,
// the page's read, so its founding row is named as the page names it); on a
// one-off, its own rows alone. `html` as listProjectMessages.
export async function listBookingMessages(
  record: PeopleRecord & { id: string; bundleId?: string | null },
  { html = false, route }: { html?: boolean; route: string },
): Promise<BookingMessages> {
  const people = projectPeople(record);
  const found = await bookingSessions(record, { route, founding: true });
  if (!found?.others.length) {
    return {
      messages: await listProjectMessages(record.id, { html }),
      people,
      rowPeople: peopleBySession(record.id, people),
      sessions: [record.id],
      booking: found?.booking ?? null,
    };
  }
  const { booking, others } = found;
  const sessions = [record.id, ...others.map((s) => s.id)];
  return {
    messages: await listMessagesOf(sessions, { html }),
    people,
    rowPeople: peopleBySession(record.id, people, new Map(others.map((s) => [s.id, projectPeople(s)]))),
    sessions,
    booking,
  };
}

// The projects a message on a thread can move to (listMoveTargets), each
// carrying the booking it's a session of when a `bookings` row has its
// `bundle_id` (`bookingId`).
export async function readMoveTargets(
  addresses: readonly string[],
  { route }: { route: string },
): Promise<MoveTarget[]> {
  const targets = await listMoveTargets(addresses);
  const bookings = await listBookings(
    targets.map((t) => t.bundleId),
    route,
  );
  return targets.map(({ bundleId, ...target }) =>
    bundleId && bookings.has(bundleId) ? { ...target, bookingId: bundleId } : target,
  );
}
