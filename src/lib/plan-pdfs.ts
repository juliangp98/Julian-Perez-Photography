// The questionnaires whose answers become a printable plan PDF. The submit
// route renders, stores and emails it; /api/plan-pdf renders it for the form's
// Preview and Download buttons; the renderer (src/lib/pdf/render.tsx) maps each
// slug here to its document. Pure, so the form reads the same table.

export const PLAN_PDF_ROUTE = "/api/plan-pdf";

export type PlanPdf = { label: string; filename: string };

export const PLAN_PDFS = {
  weddings: { label: "Wedding Day Plan", filename: "Wedding-Day-Plan.pdf" },
  "wedding-films": { label: "Wedding Films Plan", filename: "Wedding-Films-Plan.pdf" },
} as const satisfies Record<string, PlanPdf>;

export type PlanSlug = keyof typeof PLAN_PDFS;

// The plan for a questionnaire slug, or null when it has none. Only the
// table's own keys count, so "__proto__" or "constructor" get nothing.
export function planPdfFor(slug: string): (PlanPdf & { slug: PlanSlug }) | null {
  if (!Object.hasOwn(PLAN_PDFS, slug)) return null;
  const key = slug as PlanSlug;
  return { slug: key, ...PLAN_PDFS[key] };
}

// Stored plan PDFs live under this prefix in Blob storage.
export const PLAN_PDF_PREFIX = "client-plans/";

// Where a plan's PDF is stored: the prefix plus its filename, lower-cased
// ("client-plans/wedding-day-plan.pdf"). Blob adds a random suffix.
export function planPdfKey(slug: PlanSlug): string {
  return `${PLAN_PDF_PREFIX}${PLAN_PDFS[slug].filename.toLowerCase()}`;
}
