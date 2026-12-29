// What the shoot plan is made from, read off a project and its booking, and what
// the hub says beside its button (src/lib/shoot-plan-lines.ts). The project page
// and the route that draws the PDF both ask here, so the page never says one
// thing of a plan and the PDF another. For the server.

import { currentBrief } from "./ai/project-context";
import type { BookingView } from "./bookings";
import { realPackage } from "./bundles";
import type { ClientRecordFull } from "./clients";
import { sessionName, sessionNames } from "./project-name";
import { planCall, shootPlan, type ShootPlan } from "./shoot-plan-pages";
import type { PlanFacts } from "./shoot-plan-lines";

type View = Pick<BookingView<ClientRecordFull>, "booking" | "sessions"> | null | undefined;

// A project's plan, on Julian's own copy (`full`) or the one to hand over, with
// its facts. `view` is the booking it's a session of, for the call another of
// its sessions had and the package this one really is.
export function projectShootPlan(
  record: ClientRecordFull,
  view: View,
  { full, made, surprise }: { full: boolean; made: Date; surprise: boolean },
): { plan: ShootPlan; facts: PlanFacts } {
  const names = sessionNames(view?.sessions ?? []);
  const brief = currentBrief(record);
  const plan = shootPlan({
    project: record,
    full,
    made,
    surprise,
    formPackage: realPackage(record, view && { packageName: view.booking.money?.packageName, sessions: view.sessions }),
    call: planCall(record, view?.sessions, (s) => names.get(s.id) ?? sessionName(s)),
    brief: brief?.result,
  });
  return {
    plan,
    facts: {
      waiting: !!record.questionnairePendingAt,
      ...plan.leftOff,
      briefOld: !!record.aiResults?.["shoot-brief"] && !brief,
      notes: !!record.calls?.discovery?.notes?.trim(),
    },
  };
}
