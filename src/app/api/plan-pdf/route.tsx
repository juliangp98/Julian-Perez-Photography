// POST /api/plan-pdf: renders a questionnaire's plan PDF for the form's Preview
// and Download buttons. It takes the submit route's body (formPostBody), checks
// the answers the same way (answersProblem in src/lib/form-body.ts), stores
// nothing and sends no email. It draws the answers it's sent and nothing else:
// a project's earlier ones never come back in a PDF. Its project and key are
// read only to tell a booking's session's keyed form, which leaves out the
// package and "Related sessions" and is checked without them, with the
// session's real package deciding the sections and the PDF
// (checkedAsBookingForm, bookingFormAnswers).

export const runtime = "nodejs";

import { apiError, defineRoute } from "@/lib/api-route";
import { answersProblem } from "@/lib/form-body";
import { bookingFormAnswers, bookingSessionForm, checkedAsBookingForm, formPostBody } from "@/lib/form-key";
import { planPdfFor } from "@/lib/plan-pdfs";
import { renderPlanPdf } from "@/lib/pdf/render";
import { getQuestionnaire } from "@/lib/questionnaires";

export const POST = defineRoute({
  route: "plan-pdf",
  auth: "public",
  schema: formPostBody,
  // Higher than the submit route's limit, since Preview can run several times
  // while a client edits; still low enough to stop a scraper.
  rateLimit: { max: 10, windowMs: 10 * 60 * 1000 },
  honeypot: true,
  invalid: "Please check the form and try again.",
  failure: { status: 500, error: "Couldn't make the PDF. Try again." },
  run: async (body) => {
    const plan = planPdfFor(body.service);
    const questionnaire = plan ? getQuestionnaire(plan.slug) : undefined;
    if (!plan || !questionnaire) return apiError(400, "There's no plan PDF for that service.");
    const booking = await checkedAsBookingForm(body, "plan-pdf");
    const q = booking ? bookingSessionForm(questionnaire) : questionnaire;

    const answers = booking ? bookingFormAnswers(body.answers ?? {}, booking) : (body.answers ?? {});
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
