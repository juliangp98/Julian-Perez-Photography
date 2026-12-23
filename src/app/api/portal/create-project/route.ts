// POST /api/portal/create-project: a signed-in client or partner starts a new
// project of their own, for their email (from the session, never the body),
// so a partner's new project is theirs as its client. The session's access is
// checked again first, so a session whose access was taken away since (a
// partner taken off) can't start projects. Without `force` it answers with an
// existing duplicate the person owns as the client or the partner, for the
// same service, instead of creating one; their own comes first. Julian is
// emailed about the new project (fire-and-forget).

export const runtime = "nodejs";

import { z } from "zod";
import * as Sentry from "@sentry/nextjs";
import { apiError, defineRoute, originOf } from "@/lib/api-route";
import { surprisesAmong } from "@/lib/bookings-store";
import { createProjectManual, emailHasPortalAccess, findDuplicateProject } from "@/lib/clients";
import { notifyOwnerOfPortal } from "@/lib/email/notify";
import { serviceTitle } from "@/lib/services-data";

export const POST = defineRoute({
  route: "portal/create-project",
  auth: "portal",
  schema: z.object({
    serviceType: z.string().max(100).optional(),
    eventDate: z.string().max(100).optional(),
    force: z.boolean().optional(),
  }),
  rateLimit: { max: 15, windowMs: 10 * 60 * 1000 },
  failure: { status: 500, error: "Couldn't create. Try again." },
  run: async ({ force, serviceType, eventDate }, { req, session }) => {
    if (!(await emailHasPortalAccess(session.email, surprisesAmong))) return apiError(401, "Not signed in.");
    if (!force) {
      const dup = await findDuplicateProject(session.email, serviceType, surprisesAmong);
      if (dup) return { ok: true, duplicate: dup };
    }
    const id = await createProjectManual({
      email: session.email,
      serviceType,
      eventDate,
      source: "manual-client",
    });
    try {
      const service = serviceTitle(serviceType);
      await notifyOwnerOfPortal({
        subject: `New project in the portal: ${session.email}`,
        heading: "A client started a project",
        lines: [
          `${session.email} started a project in the client portal${service ? ` for ${service}` : ", with no service picked yet"}.`,
        ],
        cta: { label: "Open the project →", href: `${originOf(req)}/admin/projects/${id}` },
      });
    } catch (err) {
      Sentry.captureException(err, {
        tags: { route: "portal/create-project", stage: "notify" },
        level: "warning",
      });
    }
    return { ok: true, id };
  },
});
