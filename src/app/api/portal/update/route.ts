// POST /api/portal/update: client-portal field edits. The caller must own the
// project, as its client or its partner; the zod schema is the whitelist, so
// status, package, pricing, and internal fields are never editable here. The
// partner may edit the same fields except the client's phone: a phone in a
// partner's save is dropped before anything is written, compared or listed,
// and the rest saves (a page left open from before still posts it). The
// owner's notice lists only the fields saved and names who made the edit.

export const runtime = "nodejs";

import { z } from "zod";
import * as Sentry from "@sentry/nextjs";
import { apiError, defineRoute, originOf } from "@/lib/api-route";
import { surprisesAmong } from "@/lib/bookings-store";
import {
  clientEditableFor,
  updateClientFields,
  getProjectForEmail,
  type ClientEditableFields,
} from "@/lib/clients";
import { notifyOwnerOfPortal } from "@/lib/email/notify";
import { projectDisplayName } from "@/lib/project-name";

const schema = z.object({
  projectId: z.string().min(1),
  phone: z.string().max(50).optional(),
  partnerName: z.string().max(200).optional(),
  guestCount: z.coerce.number().int().min(0).max(100000).optional(),
  projectName: z.string().max(200).optional(),
});

// The fields a client can change here, as the owner's notice names them.
const FIELD_LABELS = {
  phone: "Phone",
  partnerName: "Partner's name",
  guestCount: "Guest count",
  projectName: "Project name",
} as const;

export const POST = defineRoute({
  route: "portal/update",
  auth: "portal",
  schema,
  rateLimit: { max: 20, windowMs: 10 * 60 * 1000 },
  invalid: "Please check the form and try again.",
  failure: { status: 500, error: "Couldn't save right now. Try again." },
  run: async ({ projectId, ...posted }, { req, session }) => {
    // Ownership gate: the project must belong to the signed-in person.
    const owned = await getProjectForEmail(projectId, session.email, surprisesAmong);
    if (!owned) return apiError(404, "That project isn't on your account.");
    const { as } = owned.viewer;

    // Only what this side of the couple may edit (the partner's phone never).
    const editable = new Set<string>(clientEditableFor(as));
    const fields = Object.fromEntries(
      Object.entries(posted).filter(([k, v]) => editable.has(k) && v !== undefined),
    ) as ClientEditableFields;
    await updateClientFields(projectId, fields, as);

    // What changed, one line each ("Phone: (703) 555-0100 → (703) 555-0199").
    // Saving without a change emails no one.
    const shown = (v: unknown) => (v == null || String(v).trim() === "" ? "none" : String(v).trim());
    const changes = (Object.keys(FIELD_LABELS) as (keyof typeof FIELD_LABELS)[])
      .filter((k) => fields[k] !== undefined && shown(fields[k]) !== shown(owned[k]))
      .map((k) => `${FIELD_LABELS[k]}: ${shown(owned[k])} → ${shown(fields[k])}`);
    if (!changes.length) return { ok: true };

    // Who made it: the client by their name, the partner by the name the
    // project now holds for them, either by their address when there's none.
    const project = projectDisplayName(owned);
    const partnerName = (fields.partnerName ?? owned.partnerName)?.trim();
    const notice =
      as === "partner"
        ? {
            subject: `Partner updated the details: ${partnerName || session.email}`,
            heading: "Partner updated the details",
            first: `${partnerName || session.email} (partner) updated the details on ${project} in the client portal:`,
          }
        : {
            subject: `Client updated their details: ${owned.clientName || session.email}`,
            heading: "Client details updated",
            first: `${owned.clientName || session.email} updated their details on ${project} in the client portal:`,
          };

    // Tell the owner (fire-and-forget) so the change gets reviewed.
    try {
      await notifyOwnerOfPortal({
        subject: notice.subject,
        heading: notice.heading,
        lines: [notice.first, ...changes],
        cta: { label: "Open its details →", href: `${originOf(req)}/admin/projects/${projectId}?tab=details` },
      });
    } catch (err) {
      Sentry.captureException(err, {
        tags: { route: "portal/update", stage: "notify" },
        level: "warning",
      });
    }

    return { ok: true };
  },
});
