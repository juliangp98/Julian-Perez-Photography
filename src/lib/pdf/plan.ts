// A questionnaire's plan PDF as a project keeps it: drawn from its answers
// (src/lib/pdf/render.tsx) and stored, for the submit and for Accept on held
// answers. Each reports its own failure under the caller's route, with nothing
// of the answers, and never throws: answers are saved with or without a PDF.
// The shoot plan is drawn here too, for its route, and never stored.
// Server-only.

import "server-only";
import * as Sentry from "@sentry/nextjs";
import { storePdf } from "@/lib/blob";
import type { PlanEntry } from "@/lib/clients";
import { PLAN_PDFS, planPdfKey, type PlanSlug } from "@/lib/plan-pdfs";
import type { Answers } from "@/lib/questionnaire-merge";
import type { ShootPlan } from "@/lib/shoot-plan-pages";
import { renderPlanPdf, renderShootPlan } from "./render";

// The plan drawn from these answers, or null when it can't be.
export async function drawPlanPdf(slug: PlanSlug, answers: Answers, route: string): Promise<Buffer | null> {
  try {
    return await renderPlanPdf(slug, answers);
  } catch (err) {
    console.error(`[${route}] PDF generation error:`, err);
    Sentry.captureException(err, { tags: { route, stage: "pdf-render" } });
    return null;
  }
}

// The shoot plan, or null when it can't be drawn. The plan holds what a client
// said on a call, so the report has the error's kind and where it happened, and
// never its own words, which could quote some.
export async function drawShootPlan(plan: ShootPlan, route: string): Promise<Buffer | null> {
  try {
    return await renderShootPlan(plan);
  } catch (err) {
    const safe = new Error(`The shoot plan couldn't be drawn (${err instanceof Error ? err.name : typeof err})`);
    const where = err instanceof Error ? err.stack?.split("\n").filter((line) => /^\s+at .*(?::\d+:\d+|<anonymous>)\)?$/.test(line)) : undefined;
    if (where?.length) safe.stack = [`${safe.name}: ${safe.message}`, ...where].join("\n");
    console.error(`[${route}] shoot plan error:`, safe);
    Sentry.captureException(safe, { tags: { route, stage: "pdf-render" } });
    return null;
  }
}

// A drawn plan, stored, as its project lists it. Undefined when it can't be,
// or storage isn't set up.
export async function storePlanPdf(slug: PlanSlug, data: Buffer, route: string): Promise<PlanEntry | undefined> {
  try {
    const url = await storePdf({ key: planPdfKey(slug), data });
    return url ? { label: PLAN_PDFS[slug].label, url } : undefined;
  } catch (err) {
    console.error(`[${route}] plan PDF store error:`, err);
    Sentry.captureException(err, { tags: { route, stage: "store-pdf" }, level: "warning" });
    return undefined;
  }
}
