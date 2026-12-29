// Stands in for src/lib/pdf/render.tsx in fail-shoot-plan.ts: a drawing that
// fails with what was on the plan in the error's own words.

export async function renderPlanPdf() {}

export async function renderShootPlan() {
  throw new RangeError("Avery's parents are divorced.\n    at the barn, separately");
}
