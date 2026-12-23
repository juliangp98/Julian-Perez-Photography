// POST /api/admin/delete-project: owner-only. Permanently deletes one project:
// first the files the site stored for it (its uploads and plan PDFs in the
// site's own Blob store, src/lib/uploads.ts, the plan PDF of answers held for
// review among them, as documentsOf lists it), one after another, then its
// row.
// A file another project still lists, or one storage knows by another address,
// stays without holding the delete up. A file that couldn't be deleted keeps
// the project (502), so deleting again picks up where this one stopped. With
// stored files and no Blob token nothing is deleted (503). The store no-ops
// when it isn't configured.
// A session of a booking leaves it as it goes, and a booking that leaves bare
// (no sessions, or one session with no notes and no contract, payments or
// terms) ends with it (dissolveBooking). The last session of a booking that
// holds any of those takes them with it, so the request says the page warned
// of it (`money`); without that it answers 409, and nothing is deleted.
// The project is gone either way: a booking that couldn't be ended is
// reported at warning, and the next take-out or delete ends it.
// The uploads its questionnaire answers list, held ones included, go last
// (deleteAnswerUploads), each only when no other project or booking holds it.
// Anyone can send answers, so nothing in them, and no failure over them, keeps
// a project: what's left is reported at warning and is the file cleanup's.

export const runtime = "nodejs";

import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { apiError, defineRoute } from "@/lib/api-route";
import { blobStoreHost, discardStoredFile } from "@/lib/blob";
import { countBookingMembers, deleteClient, documentsOf, getClientById, getClientFull } from "@/lib/clients";
import { holdsMoney } from "@/lib/booking-money";
import { BOOKING_REFUSAL } from "@/lib/bookings";
import { dissolveBooking, getBooking } from "@/lib/bookings-store";
import { deleteAnswerUploads } from "@/lib/file-sweep-store";
import { answerUploads } from "@/lib/project-files";
import { isProjectFile, storeHostOf } from "@/lib/uploads";

const ROUTE = "admin/delete-project";

export const POST = defineRoute({
  route: ROUTE,
  auth: "admin",
  schema: z.object({
    projectId: z.string().min(1).max(100),
    // The warning said the booking's contract, payments or terms go too.
    money: z.literal(true).optional(),
  }),
  rateLimit: { max: 20, windowMs: 60_000 },
  failure: { status: 500, error: "Couldn't delete. Try again." },
  run: async ({ projectId, money }) => {
    // The booking it's a session of, read before anything is deleted.
    const booking = await getBooking((await getClientById(projectId))?.bundleId, ROUTE, { money: "owner" });
    if (booking && !money && holdsMoney(booking.money) && (await countBookingMembers(booking.id)) === 1) {
      return apiError(409, BOOKING_REFUSAL.bookingChanged(booking.label));
    }
    const storeHost = blobStoreHost();
    // Each stored file once, however many entries list it. With no token the
    // site's store can't be pinned, so such a file in any private Blob store counts:
    // the project is kept rather than leaving its files with nothing listing
    // them.
    const files = [
      ...new Set(
        (await documentsOf(projectId))
          .map((d) => d.url)
          .filter((url) => isProjectFile(url, storeHost ?? storeHostOf(url))),
      ),
    ];
    if (files.length > 0 && !storeHost) {
      return apiError(503, "File storage isn't set up here, so the project's files can't be deleted.");
    }
    for (const url of files) {
      const outcome = await discardStoredFile(url, {
        route: ROUTE,
        level: "error",
        exceptProject: projectId,
      });
      if (outcome === "failed") {
        return apiError(502, "Couldn't delete the project's files, so the project is kept. Try again.");
      }
    }
    // Read while there's still a row to read them from.
    let uploads: string[] = [];
    try {
      const record = await getClientFull(projectId);
      if (record) uploads = answerUploads(record, storeHost);
    } catch (err) {
      Sentry.captureException(err, { tags: { route: ROUTE, stage: "answer-files" }, level: "warning" });
    }
    await deleteClient(projectId);
    if (booking) {
      try {
        const out = await dissolveBooking(booking.id);
        if (out.outcome === "sql-missing") throw new Error("dissolve_booking is missing from the store");
      } catch (err) {
        Sentry.captureException(err, { tags: { route: ROUTE, stage: "dissolve" }, level: "warning" });
      }
    }
    await deleteAnswerUploads(uploads, ROUTE);
    return { ok: true };
  },
});
