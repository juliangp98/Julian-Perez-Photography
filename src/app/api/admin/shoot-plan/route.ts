// POST /api/admin/shoot-plan: the shoot plan's PDF, for Julian alone, drawn from
// the whole project when he asks and kept nowhere: not stored, emailed or
// listed, and its answer says "no-store". `full` is his own copy, with the call
// and his brief; without it, the copy to hand over, which holds only its own
// list (src/lib/shoot-plan-pages.ts). Anyone else, a client, a partner and a
// second photographer signed in to the portal included, gets a 401 and nothing
// more (defineRoute).
//
// A surprise is said first on every session of its booking (surprisesAmong). A
// booking that can't be read leaves out what its other sessions hold: the plan
// is still drawn, and X-Shoot-Plan, which gives the hub its lines about this
// very plan (src/lib/shoot-plan-lines.ts), says so. The file is named for the
// shoot's day, with no one's name.

export const runtime = "nodejs";

import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { apiError, defineRoute } from "@/lib/api-route";
import { bookingOf, surprisesAmong } from "@/lib/bookings-store";
import { isSurprise, namesSurprise } from "@/lib/bundles";
import { getClientFull, type ClientRecordFull } from "@/lib/clients";
import { drawShootPlan } from "@/lib/pdf/plan";
import { projectShootPlan } from "@/lib/shoot-plan-facts";
import { PLAN_FACTS_HEADER, type PlanFacts } from "@/lib/shoot-plan-lines";
import { shootPlanFilename } from "@/lib/shoot-plan-pages";

const ROUTE = "admin/shoot-plan";
const FAILED = "Couldn't make the PDF. Try again.";

// The project's booking, or "unread" when it couldn't be read: reported, with
// nothing of the project, and the plan goes on without it.
async function bookingFor(record: ClientRecordFull) {
  if (!record.bundleId) return null;
  try {
    return await bookingOf(record, ROUTE);
  } catch (err) {
    Sentry.captureException(err, { tags: { route: ROUTE, stage: "booking" }, level: "warning" });
    return "unread" as const;
  }
}

export const POST = defineRoute({
  route: ROUTE,
  auth: "admin",
  schema: z.object({ projectId: z.string().min(1), full: z.boolean() }),
  rateLimit: { max: 30, windowMs: 60_000 },
  failure: { status: 500, error: FAILED },
  run: async ({ projectId, full }) => {
    const record = await getClientFull(projectId);
    if (!record) return apiError(404, "That project wasn't found.");
    const [read, surprises] = await Promise.all([bookingFor(record), surprisesAmong([record.id], ROUTE)]);
    const found = surprises.get(record.id);
    const { plan, facts } = projectShootPlan(record, read === "unread" ? null : read, {
      full,
      made: new Date(),
      // Not known for sure when it couldn't be read, but its own row may say.
      surprise:
        found === "surprise" ||
        (found === "unread" && (isSurprise(record, null) || namesSurprise(record.package) || namesSurprise(record.includedIn))),
    });
    const pdf = await drawShootPlan(plan, ROUTE);
    if (!pdf) return apiError(500, FAILED);
    const said: PlanFacts = { ...facts, bookingUnread: read === "unread" || found === "unread" };
    return new Response(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${shootPlanFilename(record.eventDate, full)}"`,
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex, nofollow",
        [PLAN_FACTS_HEADER]: JSON.stringify(said),
      },
    });
  },
});
