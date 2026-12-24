// POST /api/admin/questionnaire/held: owner-only. Acts on the questionnaire
// answers held on a project for review (they came without the project's
// link onto a project that already had answers, or onto a booking's
// session), by `action`:
//   - accept: joins them to the project's own answers, as a trusted submit
//     of their questionnaire would (acceptHeldAnswers in src/lib/clients.ts):
//     each one that differs takes its place, the rest stay, and the synced
//     fields follow (never the package on a booking's session). A booked
//     project moves to planning. On a project with no answers the set's plan
//     PDF is listed; on one with some a new one is drawn from them all and
//     listed, and the set's own is deleted. When that can't be made or listed
//     the answers are accepted all the same, no PDF is listed, and the answer
//     says so (`withoutPlan`). With a `target` other than the holding
//     project, onto that session instead: one of the booking's other open
//     sessions of the answers' service, with the same people, else 422 with
//     nothing claimed. When the target's answers aren't the ones the page
//     showed (`seen`), the answer is 409 with nothing claimed; when they
//     change after the claim, the set goes back on the holder and the answer
//     is 409 too.
//   - discard: clears them (discardHeldAnswers) and deletes their plan PDF.
// `at` is the set's time exactly as the page read it
// (questionnairePendingAt). Both first claim that set: when newer answers
// replaced it, or nothing is held (it was already accepted, discarded or
// replaced by the couple's own answers), the answer is 409, saying which,
// and nothing changes. An Accept that claimed the set but found the couple's
// own answers had landed since applies nothing, puts back what those left of
// the set to be read again, and answers 409 too. An Accept whose write failed
// answers 502, and the set is put back. When nothing goes back (newer answers
// are held, or the couple's own settled all of it), the set's plan PDF is
// deleted unless a project lists it. Once its answers are written, an
// Accept answers ok, whatever else failed (reported). Each action notes itself
// in the activity log.

export const runtime = "nodejs";

import { z } from "zod";
import { apiError, defineRoute } from "@/lib/api-route";
import { discardStoredFile } from "@/lib/blob";
import { getBooking } from "@/lib/bookings-store";
import { acceptHeldAnswers, discardHeldAnswers, type AcceptWith } from "@/lib/clients";
import { bookingSessionForm, sessionPackage } from "@/lib/form-key";
import { drawPlanPdf, storePlanPdf } from "@/lib/pdf/plan";
import { planPdfFor } from "@/lib/plan-pdfs";
import { serviceNoun } from "@/lib/project-name";
import { getQuestionnaire } from "@/lib/questionnaires";

const ROUTE = "admin/questionnaire/held";
// Why nothing was done: a newer set came in, or this one was already handled.
const NOT_DONE = {
  stale: "Newer answers came in. Reload the page.",
  handled: "These answers were already handled. Reload the page.",
} as const;

// Why a target was refused: it isn't one of the booking's open sessions of
// the answers' service with the same people. The service reads as a plain
// noun ("newborn", not "newborn session"), since the sentence says sessions.
function pickTarget(service?: string): string {
  const noun = serviceNoun(service)
    ?.replace(/\s+session$/i, "")
    .toLowerCase();
  return noun
    ? `Pick one of this booking's open ${noun} sessions.`
    : "Pick one of this booking's open sessions.";
}

// The target's own answers changed between the page's read and the write.
const targetChanged = (name: string) => `${name} has new answers. Reload the page.`;

// A plan PDF no held set or entry points to any more. A side effect of the
// action: discardStoredFile reports its own failure at warning and never
// throws, and the file then stays in storage.
const dropPdf = (url: string) => discardStoredFile(url, { route: ROUTE, level: "warning" });

// What Accept joins the answers with.
const ACCEPT_WITH: AcceptWith = {
  findBooking: (bundleId) => getBooking(bundleId, ROUTE),
  formFor: (service, onBooking) => {
    const form = service ? getQuestionnaire(service) : undefined;
    return form && onBooking ? bookingSessionForm(form) : form;
  },
  sessionPackage: (id) => sessionPackage(id, ROUTE),
  drawPlan: async (service, read) => {
    const plan = planPdfFor(service);
    const file = plan && (await drawPlanPdf(plan.slug, read, ROUTE));
    return plan && file ? storePlanPdf(plan.slug, file, ROUTE) : undefined;
  },
};

export const POST = defineRoute({
  route: ROUTE,
  auth: "admin",
  schema: z.object({
    id: z.string().min(1).max(100),
    action: z.enum(["accept", "discard"]),
    at: z.string().min(1).max(64),
    // The session Accept puts the answers on, when it isn't the holder.
    target: z.string().min(1).max(100).optional(),
    // The target's answers as the page showed them (HeldChoice.seen).
    seen: z.string().max(64).optional(),
  }),
  rateLimit: { max: 30, windowMs: 60_000 },
  failure: { status: 500, error: "Couldn't do that. Try again." },
  // Only reading the projects or the booking and claiming the set throw,
  // with nothing changed: the rest reports its own failures.
  tags: ({ action }) => ({ stage: "claim", action }),
  run: async ({ id, action, at, target, seen }) => {
    if (action === "discard") {
      const discarded = await discardHeldAnswers(id, at);
      if (!discarded.ok) return apiError(409, NOT_DONE[discarded.reason]);
      if (discarded.pdf) await dropPdf(discarded.pdf);
      return { ok: true };
    }
    const accepted = await acceptHeldAnswers(id, at, { target, seen, ...ACCEPT_WITH });
    if (accepted.ok) {
      await Promise.all((accepted.drop ?? []).map(dropPdf));
      return accepted.withoutPlan ? { ok: true, withoutPlan: true } : { ok: true };
    }
    switch (accepted.reason) {
      case "handled":
        return apiError(409, NOT_DONE.handled);
      case "target":
        return apiError(422, pickTarget(accepted.service));
      case "target-changed":
        if (accepted.pdf) await dropPdf(accepted.pdf);
        return apiError(409, targetChanged(accepted.name));
      case "stale":
        if (accepted.pdf) await dropPdf(accepted.pdf);
        return apiError(409, NOT_DONE.stale);
      case "failed":
        if (accepted.pdf) await dropPdf(accepted.pdf);
        return apiError(
          502,
          accepted.restored ? "Couldn't accept the answers. Try again." : "Couldn't accept the answers. Reload the page.",
        );
    }
  },
});
