// What mail on a booking's session carries because of its booking: a send
// with anyone in Cc goes without any of the booking's sessions' form keys,
// and an alert to Julian names the session it's about. A one-off reads as it
// always did: its own form key, and no session line. Server-only (the form
// keys and the sessions are read on the server).

import "server-only";
import * as Sentry from "@sentry/nextjs";
import { sessionOrder, type BookingRow } from "@/lib/bookings";
import { formKey } from "@/lib/form-key";
import { listThreadSessions } from "@/lib/messages";
import { sessionNames } from "@/lib/project-name";
import { withoutFormKey } from "@/lib/project-links";

// Text or HTML with each of these sessions' form keys taken off every link
// that carries it (withoutFormKey, once per session's key), for a send with
// anyone in Cc: on a booking's session a keyed link of another session can
// sit in the conversation too, so the sessions are every one the thread read
// (readThreadRows' `sessions`). A one-off passes its own id alone. An id
// given twice counts once.
export function withoutSessionKeys(text: string, sessionIds: readonly string[]): string {
  return [...new Set(sessionIds)].reduce((out, id) => withoutFormKey(out, formKey(id)), text);
}

// The line an alert on a booking's session carries above its first, naming
// the session as the booking names it (sessionNames over every session, in
// session order) and the booking by its name: "Session: <name>, in
// <label>.". Undefined on a one-off (no booking), on a booking of one
// session, for a project no longer in the booking, and when the sessions
// can't be read, which is reported at warning under `route`: the alert goes
// without it.
export async function sessionLine(
  projectId: string,
  booking: Pick<BookingRow, "id" | "label"> | null | undefined,
  route: string,
): Promise<string | undefined> {
  if (!booking) return undefined;
  try {
    const sessions = sessionOrder(await listThreadSessions(booking.id));
    if (sessions.length < 2) return undefined;
    const name = sessionNames(sessions).get(projectId);
    return name ? `Session: ${name}, in ${booking.label}.` : undefined;
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage: "session-line" }, level: "warning" });
    return undefined;
  }
}
