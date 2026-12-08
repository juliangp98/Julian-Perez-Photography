// POST /api/portal/messages: a signed-in client or partner writes on their
// project's thread. Only the couple may post (second photographers can read,
// not write); the message is filed on the thread under the poster's own
// address, which is how the thread, the portal and the alert tell the client's
// posts from the partner's, and forwarded to the owner's inbox, in the
// project's conversation there, with Reply-To the project's reply address.

export const runtime = "nodejs";

import { z } from "zod";
import * as Sentry from "@sentry/nextjs";
import { apiError, defineRoute, originOf } from "@/lib/api-route";
import { getProjectForViewer } from "@/lib/clients";
import { recordMessage } from "@/lib/messages";
import { forwardToOwner } from "@/lib/email/relay";

const schema = z.object({
  projectId: z.string().min(1).max(100),
  body: z.string().trim().min(1).max(5000),
  hp_company: z.string().max(0).optional().or(z.literal("")),
});

export const POST = defineRoute({
  route: "portal/messages",
  auth: "portal",
  schema,
  rateLimit: { max: 10, windowMs: 10 * 60 * 1000 },
  honeypot: true,
  invalid: "Write a message first.",
  failure: { status: 500, error: "Couldn't send. Try again." },
  run: async ({ projectId, body }, { req, session }) => {
    const viewer = await getProjectForViewer(projectId, session.email);
    if (!viewer || viewer.viewerRole !== "owner") {
      return apiError(404, "That project isn't on your account.");
    }
    const { record } = viewer;

    const rowId = await recordMessage({
      projectId: record.id,
      direction: "in",
      channel: "portal",
      kind: "portal",
      fromAddr: session.email,
      bodyText: body,
      status: "received",
    });

    try {
      // The alert joins the client conversation in Julian's Gmail, and its
      // Resend id is saved on the post's row (forwardToOwner) so its
      // Message-ID can be filled in later.
      await forwardToOwner(record, {
        audience: { to: "portal" },
        rowId,
        // The poster, whom the alert names (the client or the partner).
        from: session.email,
        body,
        origin: originOf(req),
        route: "portal/messages",
      });
    } catch (err) {
      // The message is on the thread either way; the owner sees it there.
      Sentry.captureException(err, {
        tags: { route: "portal/messages", stage: "forward" },
        level: "warning",
      });
    }
    return { ok: true };
  },
});
