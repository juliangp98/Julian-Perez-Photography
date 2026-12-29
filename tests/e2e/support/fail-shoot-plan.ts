// Asks for a shoot plan whose drawing fails with an answer's words in the error,
// as drawShootPlan (src/lib/pdf/plan.ts) does for its route, and prints whether
// one came back and what was reported to Sentry. The drawing itself is stood in
// for (broken-render.ts). Nothing leaves this computer. Run with node --import tsx.

import { registerHooks } from "node:module";
import { join } from "node:path";
import * as Sentry from "@sentry/nextjs";
import type { ShootPlan } from "../../../src/lib/shoot-plan-pages";

async function main() {
  registerHooks({
    resolve: (name, context, next) => {
      if (name === "./render" && context.parentURL?.includes("/lib/pdf/plan.ts")) {
        return next(join(process.cwd(), "tests/e2e/support/broken-render.ts"), context);
      }
      // The package only Next resolves; there, it keeps a module off the client.
      return next(name === "server-only" ? "next/dist/compiled/server-only/empty" : name, context);
    },
  });
  const reports: string[] = [];
  Sentry.init({
    dsn: "https://key@sentry.test/1",
    defaultIntegrations: false,
    sendClientReports: false,
    beforeSend: (event) => {
      reports.push(JSON.stringify(event));
      return null;
    },
  });
  const logged: string[] = [];
  console.error = (...said) => logged.push(said.map((one) => (one instanceof Error ? one.stack : String(one))).join(" "));
  const { drawShootPlan } = await import("../../../src/lib/pdf/plan");
  const pdf = await drawShootPlan({ names: "Avery Lane" } as ShootPlan, "admin/shoot-plan");
  await Sentry.flush(2000);
  process.stdout.write(`\n${JSON.stringify({ drawn: !!pdf, reports, logged })}`);
}

void main();
