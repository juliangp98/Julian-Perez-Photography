// Renders a questionnaire's plan PDF from its answers. Each slug in the plan
// table (src/lib/plan-pdfs.ts) maps to its document here, and the map is typed
// against the table, so a plan without a document, or a document without a
// plan, fails the type check. The renderer and the documents load on first use,
// keeping them out of every route that doesn't make a PDF.

import "server-only";
import type { ReactElement } from "react";
import type { PlanSlug } from "@/lib/plan-pdfs";

type Answers = Record<string, string | string[]>;
type PlanDocument = (props: { answers: Answers }) => ReactElement;

const DOCUMENTS = {
  weddings: async () => (await import("./wedding-day-plan")).WeddingDayPlan,
  "wedding-films": async () => (await import("./wedding-films-plan")).WeddingFilmsPlan,
} satisfies Record<PlanSlug, () => Promise<PlanDocument>>;

export async function renderPlanPdf(slug: PlanSlug, answers: Answers): Promise<Buffer> {
  const [{ renderToBuffer }, Plan] = await Promise.all([
    import("@react-pdf/renderer"),
    DOCUMENTS[slug](),
  ]);
  return renderToBuffer(<Plan answers={answers} />);
}
