// What the shoot plan is made from, read off a project and its booking, and what
// the hub says beside its button (src/lib/shoot-plan-lines.ts). The project page
// and the route that draws the PDF both ask here, so the page never says one
// thing of a plan and the PDF another. For the server.

import { currentBrief } from "./ai/project-context";
import type { BookingView } from "./bookings";
import { realPackage } from "./bundles";
import type { ClientRecordFull } from "./clients";
import { sessionName, sessionNames } from "./project-name";
import { planFiles, type PlanFile } from "./shoot-plan-files";
import { planCall, shootPlan, type PlanFilesSaid, type ShootPlan } from "./shoot-plan-pages";
import type { PlanFacts } from "./shoot-plan-lines";

type View = Pick<BookingView<ClientRecordFull>, "booking" | "sessions"> | null | undefined;

// The package a session's form goes by, and what each session is called.
const formPackage = (record: ClientRecordFull, view: View) =>
  realPackage(record, view && { packageName: view.booking.money?.packageName, sessions: view.sessions });
function namesOf(view: View): (session: ClientRecordFull) => string {
  const names = sessionNames(view?.sessions ?? []);
  return (s) => names.get(s.id) ?? sessionName(s);
}

// The files one copy of a project's plan can hold, for the panel and for the
// route, which looks every tick up here (src/lib/shoot-plan-files.ts).
export function projectPlanFiles(record: ClientRecordFull, view: View, full: boolean, storeHost: string | null): PlanFile[] {
  return planFiles({ project: record, full, storeHost, formPackage: formPackage(record, view), sessions: view?.sessions, nameOf: namesOf(view) });
}

// A project's plan, on Julian's own copy (`full`) or the one to hand over, with
// its facts. `view` is the booking it's a session of, for the call another of
// its sessions had and the package this one really is.
export function projectShootPlan(
  record: ClientRecordFull,
  view: View,
  { full, made, surprise, files, without }: { full: boolean; made: Date; surprise: boolean; files?: PlanFilesSaid; without?: boolean },
): { plan: ShootPlan; facts: PlanFacts } {
  const brief = currentBrief(record);
  const plan = shootPlan({
    project: record,
    full,
    made,
    surprise,
    formPackage: formPackage(record, view),
    call: planCall(record, view?.sessions, namesOf(view)),
    brief: brief?.result,
    files,
    without,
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
