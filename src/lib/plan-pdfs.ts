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

// A plan PDF among a project's links and files (labels.ts).
const PLAN_DOCUMENT = "questionnaire-pdf";
type Listed = { type?: string; uploadedAt?: string };

// The newest plan PDF a project lists, if any: each set of answers that
// changed something added one. One with no time kept is older than any with,
// and of two alike the later in the list is newer.
export function newestPlan<D extends Listed>(documents: readonly D[]): D | undefined {
  const time = (d: D) => Date.parse(d.uploadedAt ?? "") || 0;
  return documents
    .filter((d) => d.type === PLAN_DOCUMENT)
    .reduce<D | undefined>((newest, d) => (newest && time(newest) > time(d) ? newest : d), undefined);
}

// A project's links and files with only the newest of its plan PDFs, as the
// portal lists them. The earlier ones stay on the project's Links & files
// tab, and their links still open.
export function withNewestPlan<D extends Listed>(documents: readonly D[]): D[] {
  const newest = newestPlan(documents);
  return documents.filter((d) => d.type !== PLAN_DOCUMENT || d === newest);
}

// Stored plan PDFs live under this prefix in Blob storage.
export const PLAN_PDF_PREFIX = "client-plans/";

// Where a plan's PDF is stored: the prefix plus its filename, lower-cased
// ("client-plans/wedding-day-plan.pdf"). Blob adds a random suffix.
export function planPdfKey(slug: PlanSlug): string {
  return `${PLAN_PDF_PREFIX}${PLAN_PDFS[slug].filename.toLowerCase()}`;
}
