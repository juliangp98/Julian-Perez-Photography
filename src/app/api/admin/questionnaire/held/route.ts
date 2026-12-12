// POST /api/admin/questionnaire/held: owner-only. Acts on the questionnaire
// answers held on a project for review (they came without the project's
// link onto a project that already had answers), by `action`:
//   - accept: applies them as a trusted submit of their questionnaire would
//     (acceptHeldAnswers in src/lib/clients.ts): the snapshot, the synced
//     fields, a booked project moved to planning, and their plan PDF listed.
//   - discard: clears them (discardHeldAnswers) and deletes their plan PDF.
// `at` is the set's time exactly as the page read it
// (questionnairePendingAt). Both first claim that set: when newer answers
// replaced it, or nothing is held (it was already accepted, discarded or
// replaced by the couple's own answers), the answer is 409, saying which,
// and nothing changes. An Accept that claimed the set but found the couple's
// own answers had landed since applies nothing, deletes the set's plan PDF
// unless a project lists it, and answers 409 too. An Accept whose write
// failed answers 502; the set is put back unless newer answers came in, and
// when it isn't, its plan PDF is deleted unless a project lists it. Once its
// answers are written, an Accept answers ok, whatever else failed (reported).
// Each action notes itself in the activity log.

export const runtime = "nodejs";

import { z } from "zod";
import { apiError, defineRoute } from "@/lib/api-route";
import { discardStoredFile } from "@/lib/blob";
import { acceptHeldAnswers, discardHeldAnswers } from "@/lib/clients";

const ROUTE = "admin/questionnaire/held";
// Why nothing was done: a newer set came in, or this one was already handled.
const NOT_DONE = {
  stale: "Newer answers came in. Reload the page.",
  handled: "These answers were already handled. Reload the page.",
} as const;

// A plan PDF no held set or entry points to any more. A side effect of the
// action: discardStoredFile reports its own failure at warning and never
// throws, and the file then stays in storage.
const dropPdf = (url: string) => discardStoredFile(url, { route: ROUTE, level: "warning" });

export const POST = defineRoute({
  route: ROUTE,
  auth: "admin",
  schema: z.object({
    id: z.string().min(1).max(100),
    action: z.enum(["accept", "discard"]),
    at: z.string().min(1).max(64),
  }),
  rateLimit: { max: 30, windowMs: 60_000 },
  failure: { status: 500, error: "Couldn't do that. Try again." },
  // Only reading the project and claiming the set throw, with nothing
  // changed: the rest reports its own failures.
  tags: ({ action }) => ({ stage: "claim", action }),
  run: async ({ id, action, at }) => {
    if (action === "discard") {
      const discarded = await discardHeldAnswers(id, at);
      if (!discarded.ok) return apiError(409, NOT_DONE[discarded.reason]);
      if (discarded.pdf) await dropPdf(discarded.pdf);
      return { ok: true };
    }
    const accepted = await acceptHeldAnswers(id, at);
    if (accepted.ok) return { ok: true };
    if (accepted.reason === "handled") return apiError(409, NOT_DONE.handled);
    if (accepted.pdf) await dropPdf(accepted.pdf);
    if (accepted.reason === "stale") return apiError(409, NOT_DONE.stale);
    return apiError(
      502,
      accepted.restored ? "Couldn't accept the answers. Try again." : "Couldn't accept the answers. Reload the page.",
    );
  },
});
