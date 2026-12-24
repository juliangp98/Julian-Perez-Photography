// The Today list's rows from the store's projects: each project's display
// name and its service's terms (turnaround days, whether it has a planning
// questionnaire), handed to the pure rules in ./today. The board and the
// morning email both build their rows here, so they always agree. Each
// booking's session carries the booking's last contact (`booking`, from
// attachBookings in ./bookings-store, which both call first with the same
// day), so the reply row shows once, on the session that holds the answer.

import type { BookingTag } from "./bookings";
import { isBundleSessionName } from "./bundles";
import type { ClientRecordFull } from "./clients";
import { projectDisplayName, type NameableRecord } from "./project-name";
import { QUESTIONNAIRES } from "./questionnaires";
import { todayRows, type TodayRow } from "./today";
import type { ServiceCategory } from "./types";

// A project's name in a list of every client's. One a bundle gave its session
// ("6-month sitter session") is the same for each client who booked it, so the
// client's name follows it here, and only here: the client reads the name
// itself in the portal and in emails.
export function listedName(r: NameableRecord): string {
  const name = projectDisplayName(r);
  const who = r.clientName?.trim();
  return who && isBundleSessionName(r.projectName) ? `${name} · ${who}` : name;
}

export function todayListFor(
  records: readonly (ClientRecordFull & BookingTag)[],
  services: Pick<ServiceCategory, "slug" | "turnaroundDays">[],
  today: string,
): TodayRow[] {
  const terms = new Map(
    services.map((svc) => [
      svc.slug as string,
      { turnaroundDays: svc.turnaroundDays, questionnaire: svc.slug in QUESTIONNAIRES },
    ]),
  );
  return todayRows(
    records.map((r) => ({ ...r, name: listedName(r) })),
    today,
    (slug) => (slug ? terms.get(slug) : undefined),
  );
}
