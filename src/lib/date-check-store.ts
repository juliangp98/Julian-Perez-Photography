// Server-only: the date check (./date-check.ts) over the projects as stored.

import "server-only";
import * as Sentry from "@sentry/nextjs";
import { bookingTodayOn, sessionOrder } from "@/lib/bookings";
import { listBookings } from "@/lib/bookings-store";
import { listBookingMembers, listProjectsOn } from "@/lib/clients";
import { UNREAD, dateCheck, type DateCheck, type DatedProject } from "@/lib/date-check";
import { eventDay, studioToday } from "@/lib/field-format";
import { projectDisplayName } from "@/lib/project-name";
import { isBooked, isClosed } from "@/lib/project-state";

// Who else is on this project's date. Never throws: a failed read answers
// "unread", reported at warning, so no page, email or alert waits on it. A
// lead in a booking counts as booked by its booking's contract, which takes
// every session of that booking to say (bookingTodayOn).
export async function readDateCheck(
  project: DatedProject,
  route: string,
  today = studioToday(),
): Promise<DateCheck> {
  try {
    const day = eventDay(project.eventDate);
    const others = day ? (await listProjectsOn(day)).filter((p) => p.id !== project.id && !isClosed(p.status)) : [];
    const leads = others.filter((p) => p.bundleId && !isBooked(p));
    const bookings = await listBookings(
      leads.map((p) => p.bundleId),
      route,
      { money: "owner" },
    );
    const contractIn = new Map<string, boolean>();
    await Promise.all(
      [...bookings.values()].map(async (booking) => {
        const sessions = sessionOrder(await listBookingMembers(booking.id));
        for (const [id, on] of bookingTodayOn(booking, sessions, today)) contractIn.set(id, !!on.contractIn);
      }),
    );
    return dateCheck(
      project,
      others.map((p) => ({ ...p, booking: { contractIn: contractIn.get(p.id) } })),
      today,
      projectDisplayName,
    );
  } catch (err) {
    Sentry.captureException(err, { level: "warning", tags: { route, stage: "date-check" } });
    return UNREAD;
  }
}
