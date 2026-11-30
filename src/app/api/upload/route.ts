// POST /api/upload: a short-lived Vercel Blob upload token, for every kind of
// upload (src/lib/uploads.ts). The browser asks here, then sends the file
// straight to Blob, so the store's key never reaches it. The path decides the
// kind, and the kind decides the rest: its rate-limit bucket, who may upload
// (anyone for a questionnaire's file field; a signed-in client or the owner for
// a project's file), its file types and its size cap.
//
// The store is private: the upload controls ask for private access, and a
// stored file opens only through the file route (/files/<projectId>/<key>).
// The store's token is passed explicitly, as on every other Blob call.
//
// Tokens go only to this site's own pages: the Origin must be the address this
// request reached. A token carries no payload and asks for no upload-completed
// callback, so Vercel never calls back here. A project's file is linked
// afterwards: a client's by /api/portal/attach-document, which checks
// ownership, the owner's by /api/admin/update.

export const runtime = "nodejs";

import { handleUpload } from "@vercel/blob/client";
import { z } from "zod";
import { apiError, defineRoute, originOf } from "@/lib/api-route";
import { getAdminSession, getSession } from "@/lib/auth-cookies";
import { blobToken } from "@/lib/blob";
import { rateLimitResponse } from "@/lib/request-guard";
import { uploadKindFor } from "@/lib/uploads";

export const POST = defineRoute({
  route: "upload",
  auth: "public",
  // A token request only. Vercel's upload-completed callback is refused too,
  // since no token asks for one.
  schema: z.object({
    type: z.literal("blob.generate-client-token"),
    payload: z.looseObject({
      pathname: z.string().min(1).max(400),
      clientPayload: z.string().nullable().optional(),
      multipart: z.boolean().optional(),
    }),
  }),
  invalid: "Invalid upload request.",
  failure: { status: 500, error: "Couldn't start the upload. Try again." },
  tags: ({ payload }) => ({ kind: uploadKindFor(payload.pathname)?.name ?? "none" }),
  run: async ({ type, payload }, { req }) => {
    const kind = uploadKindFor(payload.pathname);
    if (!kind) return apiError(400, "That file path isn't allowed.");

    const limited = rateLimitResponse(req, kind.rateLimit);
    if (limited) return limited;

    if (req.headers.get("origin") !== originOf(req)) return apiError(403, "Forbidden");

    if (kind.who === "signed-in" && !((await getSession()) ?? (await getAdminSession()))) {
      return apiError(401, "Not signed in.");
    }

    const token = blobToken();
    if (!token) return apiError(503, "Uploads aren't set up.");

    return handleUpload({
      token,
      body: {
        type,
        payload: {
          pathname: payload.pathname,
          clientPayload: payload.clientPayload ?? null,
          multipart: payload.multipart ?? false,
        },
      },
      request: req,
      onBeforeGenerateToken: async () => ({
        allowedContentTypes: kind.contentTypes,
        maximumSizeInBytes: kind.maxBytes,
        addRandomSuffix: true,
      }),
    });
  },
});
