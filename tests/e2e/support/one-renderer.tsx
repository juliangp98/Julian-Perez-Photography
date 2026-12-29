// Stands in for src/lib/pdf/render.tsx in a script. That file loads the PDF
// library on first use, which plain Node gives it as a second copy, with none of
// the fonts the documents registered in the first. Here both are the same one.

import { renderToBuffer } from "@react-pdf/renderer";
import { ShootPlanPdf } from "../../../src/lib/pdf/shoot-plan";
import type { OpenedFiles } from "../../../src/lib/pdf/plan-files";
import type { ShootPlan } from "../../../src/lib/shoot-plan-pages";

export async function renderPlanPdf() {}

export async function renderShootPlan(plan: ShootPlan, files?: OpenedFiles): Promise<Buffer> {
  return renderToBuffer(<ShootPlanPdf plan={plan} sheets={files?.sheets} pictures={files?.pictures} />);
}
