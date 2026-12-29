// POST /api/admin/shoot-plan: the shoot plan's PDF, for Julian alone, drawn from
// the whole project when he asks and kept nowhere: not stored, emailed or
// listed, and its answer says "no-store". `full` is his own copy, with the call
// and his brief; without it, the copy to hand over, which holds only its own
// list (src/lib/shoot-plan-pages.ts). Anyone else, a client, a partner and a
// second photographer signed in to the portal included, gets a 401 and nothing
// more (defineRoute).
//
// Its maps and pictures are the ones the page showed as on (`files`), with any
// that came since going by their own tick, and none at all with `plain`, which
// the plan then says. A tick names a file by its key in the file links, and is
// looked up in the project's own list (src/lib/shoot-plan-files.ts), so nothing
// in a request is ever opened as an address and a key that isn't listed for this
// copy is passed over. The files are read, opened and drawn here and kept
// nowhere (src/lib/pdf/plan-files.ts), well inside the 300 seconds the host
// gives a function, so no maxDuration is set.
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
import { blobStoreHost, readStoredFile } from "@/lib/blob";
import { bookingOf, surprisesAmong } from "@/lib/bookings-store";
import { mayBeSurprise } from "@/lib/bundles";
import { getClientFull, type ClientRecordFull } from "@/lib/clients";
import { drawShootPlan } from "@/lib/pdf/plan";
import { openPlanFiles } from "@/lib/pdf/plan-files";
import { projectPlanFiles, projectShootPlan } from "@/lib/shoot-plan-facts";
import { chosenFiles } from "@/lib/shoot-plan-files";
import { PLAN_FACTS_HEADER, type PlanFacts } from "@/lib/shoot-plan-lines";
import { shootPlanFilename } from "@/lib/shoot-plan-pages";
import { FILE_KEY_PATTERN } from "@/lib/uploads";

const ROUTE = "admin/shoot-plan";
const FAILED = "Couldn't make the PDF. Try again.";

// A file as a stream: the host caps an answer sent whole at 4.5 MB, which a plan
// with a few photos on it passes.
const PIECE = 256 * 1024;
function inPieces(file: Uint8Array): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream({
    pull(controller) {
      if (sent >= file.byteLength) return controller.close();
      controller.enqueue(file.slice(sent, (sent += PIECE)));
    },
  });
}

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

const keys = z.array(z.string().regex(new RegExp(`^${FILE_KEY_PATTERN}$`))).max(500);

export const POST = defineRoute({
  route: ROUTE,
  auth: "admin",
  schema: z.object({
    projectId: z.string().min(1),
    full: z.boolean(),
    files: z.object({ on: keys, off: keys }).optional(),
    plain: z.boolean().optional(),
  }),
  rateLimit: { max: 30, windowMs: 60_000 },
  failure: { status: 500, error: FAILED },
  run: async ({ projectId, full, files, plain }) => {
    const record = await getClientFull(projectId);
    if (!record) return apiError(404, "That project wasn't found.");
    const [read, surprises] = await Promise.all([bookingFor(record), surprisesAmong([record.id], ROUTE)]);
    const found = surprises.get(record.id);
    const view = read === "unread" ? null : read;
    const { chosen, gone } = chosenFiles(projectPlanFiles(record, view, full, blobStoreHost()), files);
    const without = !!plain && chosen.length > 0;
    const opened = chosen.length && !plain ? await openPlanFiles(chosen, { read: readStoredFile, route: ROUTE }) : undefined;
    const { plan, facts } = projectShootPlan(record, view, {
      full,
      files: opened?.words,
      without,
      made: new Date(),
      // Not known for sure when it couldn't be read, but its own row may say.
      surprise: found === "surprise" || (found === "unread" && mayBeSurprise(record)),
    });
    const pdf = await drawShootPlan(plan, ROUTE, opened);
    if (!pdf) return apiError(500, FAILED);
    const said: PlanFacts = { ...facts, bookingUnread: read === "unread" || found === "unread", gone: plain ? 0 : gone };
    return new Response(inPieces(pdf), {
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
