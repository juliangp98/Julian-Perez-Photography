// Renders a questionnaire's plan PDF from its answers, and the shoot plan. Each slug in the plan
// table (src/lib/plan-pdfs.ts) maps to its document here, and the map is typed
// against the table, so a plan without a document, or a document without a
// plan, fails the type check. The renderer and the documents load on first use,
// keeping them out of every route that doesn't make a PDF.

import "server-only";
import type { ReactElement } from "react";
import type { PlanSlug } from "@/lib/plan-pdfs";
import { getQuestionnaire } from "@/lib/questionnaires";
import { asAskedToday } from "@/lib/retired-questions";
import type { ShootPlan } from "@/lib/shoot-plan-pages";
import type { OpenedFiles } from "./plan-files";

type Answers = Record<string, string | string[]>;
type PlanDocument = (props: { answers: Answers }) => ReactElement;

const DOCUMENTS = {
  weddings: async () => (await import("./wedding-day-plan")).WeddingDayPlan,
  "wedding-films": async () => (await import("./wedding-films-plan")).WeddingFilmsPlan,
} satisfies Record<PlanSlug, () => Promise<PlanDocument>>;

// An answer to a question that has another name now prints in its place, and a
// choice in the words the form has for it, which the plan's tick boxes go by.
// One to a question no longer asked prints where the plan still has a line for
// it.
export async function renderPlanPdf(slug: PlanSlug, given: Answers): Promise<Buffer> {
  const form = getQuestionnaire(slug);
  const answers = form ? asAskedToday(form, given) : given;
  const [{ renderToBuffer }, Plan] = await Promise.all([
    import("@react-pdf/renderer"),
    DOCUMENTS[slug](),
  ]);
  return renderToBuffer(<Plan answers={answers} />);
}

// The shoot plan, for any service: Julian's own, drawn from the whole project
// (src/lib/shoot-plan-pages.ts) and never kept.
export async function renderShootPlan(plan: ShootPlan, files?: OpenedFiles): Promise<Buffer> {
  const [{ renderToBuffer }, { ShootPlanPdf }] = await Promise.all([import("@react-pdf/renderer"), import("./shoot-plan")]);
  return renderToBuffer(<ShootPlanPdf plan={plan} sheets={files?.sheets} pictures={files?.pictures} />);
}
