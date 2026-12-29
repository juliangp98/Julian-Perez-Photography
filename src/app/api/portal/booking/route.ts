// POST /api/portal/booking: a signed-in client or partner groups their own
// projects into a booking, or takes one out, while nothing in it is booked:
// - `join`: the projects asked join one booking. Touching no booking, they
//   make a new one with the name given (two or more projects and a name, else
//   400); touching one, the rest join it and it keeps its name; touching two,
//   it's refused.
// - `leave`: one session is taken out of its booking, never its only one, so
//   a click here never ends a booking and deletes Julian's notes on it. One
//   of two leaves the other as a one-off, and the booking ends. A project of
//   theirs that's in no booking any more answers as done, since the first
//   press may have worked and only its answer was lost; nothing is noted or
//   emailed again.
// Whose projects they are is read fresh (as the client or the partner); one
// that isn't theirs now answers 404. Every project asked, and every session
// of a booking touched, must be an open lead with none of Julian's paperwork
// (groupable), a booking touched must hold no contract, payment or terms of
// its own (groupableBooking, checked again under the booking's lock by the
// write), and all must share one client and partner; else 422, in Julian's
// words (BOOKING_REFUSAL). A booking that would show a surprise to the person
// being proposed to (givesAwaySurprise in src/lib/bundles.ts) is refused in the
// words for different people, so the answer never says there's a surprise. A
// request is refused whole, writing nothing. Each
// change is noted on the sessions it moved, and Julian is emailed
// (notifyOwnerOfPortal, muted with the other portal notices); the note is the
// record even when the email doesn't go. A store without the bookings SQL
// answers 503.

export const runtime = "nodejs";

import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { apiError, defineRoute, originOf } from "@/lib/api-route";
import {
  addNote,
  getClientFull,
  getProjectForEmail,
  listBookingMembers,
  listProjectsByEmail,
  type MatchedBy,
} from "@/lib/clients";
import { BOOKING_LABEL_MAX } from "@/lib/booking-fields";
import {
  BOOKING_NOTE,
  BOOKING_REFUSAL,
  bookingPair,
  groupable,
  groupableBooking,
  samePair,
  sessionOrder,
} from "@/lib/bookings";
import {
  getBooking,
  joinBooking,
  joinBookingAsClient,
  leaveBooking,
  listBookings,
  surprisesAmong,
  type ClientJoinOutcome,
} from "@/lib/bookings-store";
import { givesAwaySurprise } from "@/lib/bundles";
import { notifyOwnerOfPortal } from "@/lib/email/notify";
import { firstName, sessionName, sessionNames } from "@/lib/project-name";

const ROUTE = "portal/booking";

const id = z.string().min(1).max(100);

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("join"),
    projectIds: z.array(id).min(1).max(20),
    // A new booking's name; joining a booking keeps its own.
    label: z.string().trim().max(BOOKING_LABEL_MAX).optional(),
  }),
  z.object({ action: z.literal("leave"), projectId: id }),
]);

const notTheirs = () => apiError(404, BOOKING_REFUSAL.notTheirs);
const notGroupable = () => apiError(422, BOOKING_REFUSAL.notGroupable);
const sqlMissing = () => apiError(503, BOOKING_REFUSAL.sqlMissing);

// What a refused join answers. A project with no client email is a
// difference in the people on them too.
function joinRefusal(out: Exclude<ClientJoinOutcome, { outcome: "joined" }>): Response {
  switch (out.outcome) {
    case "sql-missing":
      return sqlMissing();
    case "money":
      return notGroupable();
    case "other-booking":
      return apiError(422, BOOKING_REFUSAL.twoBookings);
    case "mixed":
    case "no-email":
      return apiError(422, BOOKING_REFUSAL.mixedPortal);
    default:
      return notTheirs();
  }
}

// Who did it, as a note and Julian's email name them: their first name on
// the project, in the role they have on it, else their address.
const whoOn = (row: { clientName?: string; partnerName?: string }, as: MatchedBy, email: string) =>
  firstName(as === "partner" ? row.partnerName : row.clientName) ?? email;

// An activity note on a session. The change it records stands either way.
async function note(projectId: string, text: string): Promise<void> {
  try {
    await addNote(projectId, text);
  } catch (err) {
    Sentry.captureException(err, { tags: { route: ROUTE, stage: "note" }, level: "warning" });
  }
}

// Julian's email about it, with the booking's sessions as they stand now, in
// session order, and a link to `projectId` (else to the booking's first
// session). What the client did is saved either way.
async function tell(
  bookingId: string | null,
  email: { subject: string; heading: string; lines?: string[]; projectId?: string; origin: string },
): Promise<void> {
  try {
    const sessions = bookingId ? sessionOrder(await listBookingMembers(bookingId)) : [];
    const names = sessionNames(sessions);
    const open = email.projectId ?? sessions[0]?.id;
    await notifyOwnerOfPortal({
      subject: email.subject,
      heading: email.heading,
      lines: [...(email.lines ?? []), ...sessions.map((s) => names.get(s.id) ?? sessionName(s))],
      cta: { label: "Open the project", href: `${email.origin}/admin/projects${open ? `/${open}` : ""}` },
    });
  } catch (err) {
    Sentry.captureException(err, { tags: { route: ROUTE, stage: "notify" }, level: "warning" });
  }
}

export const POST = defineRoute({
  route: ROUTE,
  auth: "portal",
  schema,
  rateLimit: { max: 30, windowMs: 10 * 60 * 1000 },
  failure: { status: 500, error: "Couldn't update. Try again." },
  // A failed write is reported under its action.
  tags: (data) => ({ stage: data.action }),
  run: async (data, { req, session }) => {
    if (data.action === "join") {
      // Whose they are now, read fresh.
      const owned = new Map((await listProjectsByEmail(session.email, surprisesAmong)).map((p) => [p.id, p]));
      const asked = [...new Set(data.projectIds)];
      const rows = asked.map((p) => owned.get(p));
      if (rows.some((r) => !r)) return notTheirs();
      const mine = rows.filter((r) => r !== undefined);

      const bookings = await listBookings(
        mine.map((r) => r.bundleId),
        ROUTE,
        { money: "client" },
      );
      const touched = [...new Set(mine.map((r) => r.bundleId).filter((b): b is string => !!b && bookings.has(b)))];
      if (touched.length > 1) return apiError(422, BOOKING_REFUSAL.twoBookings);
      const booking = touched[0] ? bookings.get(touched[0]) : undefined;
      const label = data.label ?? "";
      if (!booking && (asked.length < 2 || !label)) return apiError(400, "Invalid request.");

      const members = booking ? await listBookingMembers(booking.id) : [];
      if (!mine.every(groupable) || (booking && !groupableBooking(members, booking.money))) return notGroupable();
      const pairs = [...mine, ...members].map((r) => bookingPair(r.email, r.partnerEmail));
      if (pairs.some((p) => !samePair(p, pairs[0]))) return apiError(422, BOOKING_REFUSAL.mixedPortal);

      // The ones joining: those not in the booking already.
      const joining = mine.filter((r) => !booking || r.bundleId !== booking.id);
      if (booking && !joining.length) return { ok: true, bookingId: booking.id };
      const ids = joining.map((r) => r.id);
      // Read whole: the portal's own list leaves out what a surprise is told by.
      const whole = (await Promise.all(ids.map((p) => getClientFull(p)))).filter((p) => p !== null);
      if (whole.length < ids.length) return notTheirs();
      if (givesAwaySurprise([...members, ...whole], booking?.money?.packageName)) {
        return apiError(422, BOOKING_REFUSAL.mixedPortal);
      }
      const joined = booking
        ? await joinBookingAsClient(booking.id, ids)
        : await joinBooking({ bookingId: null, label, projectIds: ids });
      if (joined.outcome !== "joined") return joinRefusal(joined);

      const named = booking?.label ?? label;
      await Promise.all(
        joining.map((r) => note(r.id, BOOKING_NOTE.groupedInPortal(whoOn(r, r.matchedBy, session.email), named))),
      );
      const who = whoOn(joining[0], joining[0].matchedBy, session.email);
      const count = joining.length === 1 ? "1 project" : `${joining.length} projects`;
      await tell(joined.bookingId, {
        subject: `${who} grouped projects in the portal`,
        heading: `${who} grouped ${count} into ${named}`,
        origin: originOf(req),
      });
      return { ok: true, bookingId: joined.bookingId };
    }

    const record = await getProjectForEmail(data.projectId, session.email, surprisesAmong);
    if (!record) return notTheirs();
    // Read again, for a press that crossed another: out of its booking is done,
    // and a booking id that names no booking isn't.
    const gone = async () => {
      const now = await getProjectForEmail(data.projectId, session.email, surprisesAmong);
      return now && !now.bundleId ? { ok: true, dissolved: false } : apiError(404, BOOKING_REFUSAL.gone);
    };
    const booking = await getBooking(record.bundleId, ROUTE, { money: "client" });
    if (!booking) return gone();
    const members = sessionOrder(await listBookingMembers(booking.id));
    if (!groupable(record) || !groupableBooking(members, booking.money)) return notGroupable();
    const name = sessionNames(members).get(record.id) ?? sessionName(record);

    const left = await leaveBooking(record.id, booking.id, { keepOne: true });
    if (left.outcome === "sql-missing") return sqlMissing();
    if (left.outcome === "money") return notGroupable();
    if (left.outcome === "last") return apiError(422, BOOKING_REFUSAL.onlySession);
    if (left.outcome !== "left") return gone();

    const who = whoOn(record, record.viewer.as, session.email);
    await note(record.id, BOOKING_NOTE.takenOutInPortal(who, booking.label));
    await tell(left.dissolved ? null : booking.id, {
      subject: `${who} took ${name} out of ${booking.label}`,
      heading: `${who} took ${name} out of ${booking.label}`,
      lines: left.dissolved ? [`${booking.label} ended, since one session was left.`] : [],
      projectId: record.id,
      origin: originOf(req),
    });
    return { ok: true, dissolved: left.dissolved };
  },
});
