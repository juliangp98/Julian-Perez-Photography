// POST /api/admin/booking: owner-only. One action on a booking per request,
// from the booking panel on a project's Details tab:
// - `create`: "Turn into a booking", a one-off made the first session of a
//   new booking with the name given. Answers the booking's id.
// - `add-session`: "Add a session", a new project in the booking copied from
//   this one (src/lib/bookings-store.ts, addBookingSession), starting where
//   the owner picked; on a one-off the booking is made first, with the name
//   given. Whether the booking covers it is read after any making. Answers
//   the new session's id and name, and whether it was covered.
// - `link`: "Add projects", other projects of the same client and partner
//   joined into the booking.
// - `unlink`: "Take out". A booking left bare ends (`dissolved`).
// - `merge`: "Join another booking", its sessions moved into this one.
// - `rename` and `notes`: the booking's name and the owner's notes.
// Every refusal writes nothing, and says why in the owner's words
// (BOOKING_REFUSAL in src/lib/bookings.ts). A store without the bookings SQL
// answers 503. Each change is noted in the activity log of the sessions it
// touched; a note that can't be written is reported at warning and never
// fails the request. Nothing here emails anyone.

export const runtime = "nodejs";

import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { apiError, defineRoute } from "@/lib/api-route";
import { addNote, getClientFull, listBookingMembers } from "@/lib/clients";
import { CLIENT_STATUS_FLOW, type ClientStatus } from "@/lib/client-status";
import { getAnyService } from "@/lib/content";
import {
  BOOKING_LABEL_MAX,
  BOOKING_NOTE,
  BOOKING_NOTES_MAX,
  BOOKING_REFUSAL,
  bookingCovered,
  sameBooking,
  sessionOrder,
} from "@/lib/bookings";
import {
  addBookingSession,
  bookingOf,
  getBooking,
  joinBooking,
  leaveBooking,
  mergeBookings,
  renameBooking,
  setBookingNotes,
  type JoinOutcome,
} from "@/lib/bookings-store";
import { sessionName, sessionNames } from "@/lib/project-name";

const ROUTE = "admin/booking";

// Where an added session may start: any status in the flow but New
// inquiry, so an added session never reads as an inquiry.
const STARTS = CLIENT_STATUS_FLOW.filter((s) => s !== "new-inquiry") as [ClientStatus, ...ClientStatus[]];

const id = z.string().min(1).max(100);
const label = z.string().trim().min(1).max(BOOKING_LABEL_MAX);
const packageName = z.string().trim().min(1).max(200);

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), projectId: id, label }),
  z.object({
    action: z.literal("add-session"),
    projectId: id,
    // The new booking's name, when the project is a one-off.
    label: z.string().trim().max(BOOKING_LABEL_MAX).optional(),
    serviceType: z.string().trim().min(1).max(100),
    // No package yet, one of the service's own, or another session's that
    // includes this one.
    pkg: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("none") }),
      z.object({ kind: z.literal("own"), name: packageName }),
      z.object({ kind: z.literal("included"), name: packageName }),
    ]),
    eventDate: z.string().trim().max(100).optional(),
    status: z.enum(STARTS),
  }),
  z.object({ action: z.literal("link"), bookingId: id, projectIds: z.array(id).min(1).max(20) }),
  z.object({ action: z.literal("unlink"), projectId: id }),
  z.object({ action: z.literal("merge"), bookingId: id, fromBookingId: id }),
  z.object({ action: z.literal("rename"), bookingId: id, label }),
  z.object({ action: z.literal("notes"), bookingId: id, notes: z.string().max(BOOKING_NOTES_MAX) }),
]);

const gone = () => apiError(404, BOOKING_REFUSAL.gone);
const sqlMissing = () => apiError(503, BOOKING_REFUSAL.sqlMissing);

// What a refused join answers. Making a booking of a project already in one
// says so; adding to a booking names the project in another.
function joinRefusal(out: Exclude<JoinOutcome, { outcome: "joined" }>, making: boolean): Response {
  switch (out.outcome) {
    case "sql-missing":
      return sqlMissing();
    case "other-booking":
      return apiError(409, making ? BOOKING_REFUSAL.inBooking : BOOKING_REFUSAL.otherBooking);
    case "no-email":
      return apiError(422, BOOKING_REFUSAL.noEmail);
    case "mixed":
      return apiError(422, BOOKING_REFUSAL.mixed);
    default:
      return gone();
  }
}

// An activity note on a session. The change it records stands either way.
async function note(projectId: string, text: string): Promise<void> {
  try {
    await addNote(projectId, text);
  } catch (err) {
    Sentry.captureException(err, { tags: { route: ROUTE, stage: "note" }, level: "warning" });
  }
}

export const POST = defineRoute({
  route: ROUTE,
  auth: "admin",
  schema,
  failure: { status: 500, error: "Couldn't save. Try again." },
  // A failed write is reported under its action.
  tags: (data) => ({ stage: data.action }),
  run: async (data) => {
    switch (data.action) {
      case "create": {
        const record = await getClientFull(data.projectId);
        if (!record) return gone();
        if (await getBooking(record.bundleId, ROUTE)) return apiError(409, BOOKING_REFUSAL.inBooking);
        if (!record.email?.trim()) return apiError(422, BOOKING_REFUSAL.noEmail);
        const made = await joinBooking({ bookingId: null, label: data.label, projectIds: [record.id] });
        if (made.outcome !== "joined") return joinRefusal(made, true);
        await note(record.id, BOOKING_NOTE.made(data.label));
        return { ok: true, bookingId: made.bookingId };
      }

      case "add-session": {
        const record = await getClientFull(data.projectId);
        if (!record) return gone();
        let view = await bookingOf(record, ROUTE);
        const name = data.label?.trim() ?? "";
        if (!view && !name) return apiError(400, "Invalid request.");
        const service = await getAnyService(data.serviceType);
        if (!service) return apiError(422, BOOKING_REFUSAL.pickService);
        const { pkg } = data;
        if (pkg.kind === "own" && !service.packages.some((p) => p.name === pkg.name)) {
          return apiError(422, BOOKING_REFUSAL.pickPackage);
        }
        if (!record.email?.trim()) return apiError(422, BOOKING_REFUSAL.noEmail);
        // An included package names a package another session holds: on a
        // one-off, the one-off itself, which becomes the booking's first.
        const holders = view ? view.sessions : [record];
        if (pkg.kind === "included" && !holders.some((s) => s.package === pkg.name)) {
          return apiError(422, BOOKING_REFUSAL.pickIncluded);
        }
        if (!view) {
          const made = await joinBooking({ bookingId: null, label: name, projectIds: [record.id] });
          if (made.outcome !== "joined") return joinRefusal(made, true);
          await note(record.id, BOOKING_NOTE.made(name));
          view = await bookingOf({ bundleId: made.bookingId }, ROUTE);
          if (!view) return gone();
        }
        // Covered as the booking stands now, by the sessions with this one's
        // people (a session whose addresses were changed by hand never covers it).
        const from = view.sessions.find((s) => s.id === record.id) ?? record;
        const covered = bookingCovered(null, sameBooking(from, view.sessions), view.sent);
        const added = await addBookingSession({
          bookingId: view.booking.id,
          fromId: record.id,
          label: view.booking.label,
          covered,
          serviceType: data.serviceType,
          ...(pkg.kind === "own" ? { package: pkg.name } : {}),
          ...(pkg.kind === "included" ? { includedIn: pkg.name } : {}),
          ...(data.eventDate ? { eventDate: data.eventDate } : {}),
          status: data.status,
        });
        if (added.outcome === "sql-missing") return sqlMissing();
        if (added.outcome === "invalid") return apiError(400, "Invalid request.");
        if (added.outcome !== "added") return gone();
        // Its name among the booking's sessions, as the switcher numbers them:
        // made just now, it sorts after every session made before it.
        const fresh = { id: added.id, serviceType: data.serviceType, eventDate: data.eventDate, createdAt: new Date().toISOString() };
        const sessionLabel =
          sessionNames(sessionOrder([...view.sessions, fresh])).get(added.id) ?? sessionName(fresh);
        await note(record.id, BOOKING_NOTE.sessionAdded(sessionLabel));
        return { ok: true, id: added.id, name: sessionLabel, covered };
      }

      case "link": {
        const booking = await getBooking(data.bookingId, ROUTE);
        if (!booking) return gone();
        const joined = await joinBooking({ bookingId: booking.id, projectIds: data.projectIds });
        if (joined.outcome !== "joined") return joinRefusal(joined, false);
        await Promise.all([...new Set(data.projectIds)].map((p) => note(p, BOOKING_NOTE.added(booking.label))));
        return { ok: true };
      }

      case "unlink": {
        const record = await getClientFull(data.projectId);
        const booking = record ? await getBooking(record.bundleId, ROUTE) : null;
        if (!record || !booking) return gone();
        // The sessions before it leaves: a booking it leaves bare ends, and
        // the session that releases is noted too.
        const members = await listBookingMembers(booking.id);
        const left = await leaveBooking(record.id, booking.id);
        if (left.outcome === "sql-missing") return sqlMissing();
        if (left.outcome !== "left") return gone();
        const released = left.dissolved ? members.filter((s) => s.id !== record.id) : [];
        await Promise.all([record, ...released].map((s) => note(s.id, BOOKING_NOTE.takenOut(booking.label))));
        return { ok: true, dissolved: left.dissolved };
      }

      case "merge": {
        const [into, from] = await Promise.all([
          getBooking(data.bookingId, ROUTE),
          getBooking(data.fromBookingId, ROUTE),
        ]);
        if (!into || !from || into.id === from.id) return gone();
        const moving = await listBookingMembers(from.id);
        const merged = await mergeBookings(into.id, from.id);
        switch (merged.outcome) {
          case "merged":
            await Promise.all(moving.map((s) => note(s.id, BOOKING_NOTE.joined(into.label))));
            return { ok: true };
          case "mixed":
            return apiError(422, BOOKING_REFUSAL.mixed);
          case "notes-too-long":
            return apiError(422, BOOKING_REFUSAL.notesTooLong);
          case "sql-missing":
            return sqlMissing();
          default:
            return gone();
        }
      }

      case "rename": {
        const renamed = await renameBooking(data.bookingId, data.label);
        if (renamed.outcome === "renamed") return { ok: true };
        if (renamed.outcome === "invalid") return apiError(400, "Invalid request.");
        if (renamed.outcome === "sql-missing") return sqlMissing();
        return gone();
      }

      case "notes": {
        const saved = await setBookingNotes(data.bookingId, data.notes);
        if (saved.outcome === "saved") return { ok: true };
        if (saved.outcome === "invalid") return apiError(400, "Invalid request.");
        if (saved.outcome === "sql-missing") return sqlMissing();
        return gone();
      }
    }
  },
});
