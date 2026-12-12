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

export const runtime = "nodejs";

import { z } from "zod";
import { apiError, defineRoute } from "@/lib/api-route";
import { blobStoreHost, discardStoredFile } from "@/lib/blob";
import { deleteClient, documentsOf } from "@/lib/clients";
import { isProjectFile, storeHostOf } from "@/lib/uploads";

export const POST = defineRoute({
  route: "admin/delete-project",
  auth: "admin",
  schema: z.object({ projectId: z.string().min(1).max(100) }),
  rateLimit: { max: 20, windowMs: 60_000 },
  failure: { status: 500, error: "Couldn't delete. Try again." },
  run: async ({ projectId }) => {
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
        route: "admin/delete-project",
        level: "error",
        exceptProject: projectId,
      });
      if (outcome === "failed") {
        return apiError(502, "Couldn't delete the project's files, so the project is kept. Try again.");
      }
    }
    await deleteClient(projectId);
    return { ok: true };
  },
});
