// POST /api/portal/bundle: a signed-in client or partner links or unlinks
// their own projects into a bundle. The helpers drop any id the session's
// email doesn't own (as the client or the partner), so nobody can bundle
// someone else's projects, and a bundle never spans two clients. Nothing is
// written on a refusal: projects under two different clients answer 422, and
// projects that aren't the person's now (a partner taken off since the page
// loaded) answer 404, as does an unlink that changed nothing.

export const runtime = "nodejs";

import { z } from "zod";
import { apiError, defineRoute } from "@/lib/api-route";
import { setBundleForEmail, clearBundleForEmail } from "@/lib/clients";

const NOT_THEIRS = "That project isn't on your account any more. Reload the page.";

export const POST = defineRoute({
  route: "portal/bundle",
  auth: "portal",
  schema: z.discriminatedUnion("action", [
    z.object({
      action: z.literal("link"),
      projectIds: z.array(z.string().min(1)).min(2).max(20),
      label: z.string().min(1).max(100),
    }),
    z.object({ action: z.literal("unlink"), projectId: z.string().min(1) }),
  ]),
  rateLimit: { max: 30, windowMs: 10 * 60 * 1000 },
  failure: { status: 500, error: "Couldn't update. Try again." },
  run: async (data, { session }) => {
    if (data.action === "link") {
      const linked = await setBundleForEmail(session.email, data.projectIds, data.label);
      if (linked === "two-clients") {
        return apiError(422, "These projects are under two different clients, so they can't be linked.");
      }
      if (linked === "not-theirs") return apiError(404, NOT_THEIRS);
    } else if (!(await clearBundleForEmail(session.email, data.projectId))) {
      return apiError(404, NOT_THEIRS);
    }
    return { ok: true };
  },
});
