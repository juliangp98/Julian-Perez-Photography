// POST /api/plan-pdf: renders a questionnaire's plan PDF for the form's Preview
// and Download buttons. It takes the submit route's body without the project,
// checks the answers the same way (src/lib/questionnaire-input.ts), stores
// nothing and sends no email.

export const runtime = "nodejs";

import { apiError, defineRoute } from "@/lib/api-route";
import { planPdfFor } from "@/lib/plan-pdfs";
import { renderPlanPdf } from "@/lib/pdf/render";
import { getQuestionnaire } from "@/lib/questionnaires";
import { answersProblem, questionnaireBody } from "@/lib/questionnaire-input";

export const POST = defineRoute({
  route: "plan-pdf",
  auth: "public",
  schema: questionnaireBody.omit({ project: true }),
  // Higher than the submit route's limit, since Preview can run several times
  // while a client edits; still low enough to stop a scraper.
  rateLimit: { max: 10, windowMs: 10 * 60 * 1000 },
  honeypot: true,
  invalid: "Please check the form and try again.",
  failure: { status: 500, error: "Couldn't make the PDF. Try again." },
  run: async (body) => {
    const plan = planPdfFor(body.service);
    const q = plan ? getQuestionnaire(plan.slug) : undefined;
    if (!plan || !q) return apiError(400, "There's no plan PDF for that service.");

    const answers = body.answers ?? {};
    const problem = answersProblem(q, answers);
    if (problem) return apiError(400, problem);

    const pdf = await renderPlanPdf(plan.slug, answers);
    return new Response(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${plan.filename}"`,
      },
    });
  },
});
