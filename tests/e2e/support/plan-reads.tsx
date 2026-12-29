// The names of the questions each couple's plan reads, printed as JSON by plan:
// each is drawn in full, for every package its service sells, from answers that
// note what they're asked for and have one for everything. In a process of its
// own, as render-plan.tsx is. Run with node --import tsx.

import { renderToBuffer } from "@react-pdf/renderer";
import { WeddingDayPlan } from "../../../src/lib/pdf/wedding-day-plan";
import { WeddingFilmsPlan } from "../../../src/lib/pdf/wedding-films-plan";
import { resolvePackageOptions } from "../../../src/lib/questionnaires";
import type { PlanSlug } from "../../../src/lib/plan-pdfs";
import { MADE_UP } from "./made-up-plans";

const PLANS = { weddings: WeddingDayPlan, "wedding-films": WeddingFilmsPlan };

async function main() {
  const out: Partial<Record<PlanSlug, string[]>> = {};
  for (const slug of Object.keys(PLANS) as PlanSlug[]) {
    const read = new Set<string>();
    for (const one of resolvePackageOptions(slug)) {
      const answers = new Proxy({ ...MADE_UP[slug], package: one } as Record<string, string | string[]>, {
        get(given, name) {
          if (typeof name !== "string") return undefined;
          read.add(name);
          return given[name] ?? "Made up";
        },
      });
      await renderToBuffer(PLANS[slug]({ answers }));
    }
    out[slug] = [...read].sort();
  }
  process.stdout.write(`\n${JSON.stringify(out)}`);
}

void main();
