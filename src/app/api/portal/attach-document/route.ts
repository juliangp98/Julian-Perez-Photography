// POST /api/portal/attach-document: links a just-uploaded Blob file to one of
// the signed-in person's own projects, as its client or its partner
// (getProjectForEmail). Only an address in the project's own upload folder in
// the site's own Blob store (projectUploadFolder in src/lib/uploads.ts) is
// accepted, so they can only attach a real upload, made for that project; it's
// stored by its canonical address, the one Blob knows the file by. An address
// another project already lists (the owner may link one project's file on
// another) is refused, so a leaked address can neither open that file through
// the file route on the client's own project nor keep it from being deleted
// with its entry. The entry records which of the couple
// uploaded it (uploadedAs). Julian is emailed about the file
// (fire-and-forget), with the partner named as the partner.

export const runtime = "nodejs";

import { z } from "zod";
import * as Sentry from "@sentry/nextjs";
import { apiError, defineRoute, originOf } from "@/lib/api-route";
import { blobStoreHost } from "@/lib/blob";
import { surprisesAmong } from "@/lib/bookings-store";
import { addDocument, fileListed, getProjectForEmail } from "@/lib/clients";
import { isProjectFile, normalFileUrl, projectUploadFolder } from "@/lib/uploads";
import { CLIENT_DOCUMENT_TYPES, documentTypeLabel } from "@/lib/labels";
import { notifyOwnerOfPortal } from "@/lib/email/notify";
import { projectDisplayName } from "@/lib/project-name";

// The kinds a client can label an upload with (a timeline, a moodboard, or a
// general file). Proposals, contracts, invoices and galleries are Julian's to
// add, so a client can't file something under those names. "other" is the
// default when none is chosen.
const CLIENT_KINDS = CLIENT_DOCUMENT_TYPES.map((t) => t.value) as [string, ...string[]];

export const POST = defineRoute({
  route: "portal/attach-document",
  auth: "portal",
  schema: z.object({
    projectId: z.string().min(1),
    url: z.string().url(),
    label: z.string().min(1).max(200),
    type: z.enum(CLIENT_KINDS).optional(),
  }),
  rateLimit: { max: 20, windowMs: 10 * 60 * 1000 },
  invalid: "Invalid document.",
  failure: { status: 500, error: "Couldn't save the document." },
  run: async ({ projectId, url, label, type }, { req, session }) => {
    // Only a file a client could just have uploaded here: an address in this
    // project's folder in the site's own store, with no query or fragment. That
    // keeps out other links, other stores, other projects' uploads and the
    // site's plan PDFs, and with no store there were no uploads. No Blob call,
    // so a slow Blob can't fail a finished upload.
    if (!isProjectFile(url, blobStoreHost(), [projectUploadFolder(projectId)])) {
      return apiError(400, "Unsupported file URL.");
    }

    const owned = await getProjectForEmail(projectId, session.email, surprisesAmong);
    if (!owned) return apiError(404, "That project isn't on your account.");

    // A fresh upload is listed nowhere, since Blob's random suffix makes each
    // address unique; the project's own entries don't count, so attaching an
    // address it already lists still works.
    const stored = normalFileUrl(url);
    if (await fileListed(stored, projectId)) return apiError(400, "Unsupported file URL.");

    await addDocument(projectId, {
      label,
      type: type ?? "other",
      url: stored,
      uploadedBy: "client",
      uploadedAs: owned.viewer.as,
    });
    // The partner is named as such, as the details notice names them.
    const partner = owned.viewer.as === "partner";
    try {
      await notifyOwnerOfPortal({
        subject: `New file on ${projectDisplayName(owned)}: ${label}`,
        heading: partner ? "The partner uploaded a file" : "A client uploaded a file",
        lines: [
          `${session.email}${partner ? " (partner)" : ""} added "${label}" (${documentTypeLabel(type ?? "other")}) to ${projectDisplayName(owned)} in the client portal.`,
        ],
        cta: { label: "Open its links and files →", href: `${originOf(req)}/admin/projects/${projectId}?tab=links` },
      });
    } catch (err) {
      Sentry.captureException(err, {
        tags: { route: "portal/attach-document", stage: "notify" },
        level: "warning",
      });
    }
    return { ok: true };
  },
});
