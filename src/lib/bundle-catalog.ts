// The server's read of the bundles: the definitions and rules are in
// src/lib/bundles.ts.

import * as Sentry from "@sentry/nextjs";
import { bundleCatalog, missingBundleLine, type BundleCatalog } from "./bundles";
import { getPrices, getPricesToKeep } from "./content";
import { alonePricesFor } from "./price-history";

// The bundles already reported as left out, so each reason is sent once per
// server start.
const reportedBundles = new Set<string>();

/**
 * The bundles as they stand: the definitions in src/lib/bundles.ts with
 * Studio's prices and the services' packages. `offered` holds the ones the
 * site can describe; `missing` says why each of the others can't be, which
 * the hub shows and Sentry hears once.
 *
 * The prices alone are today's. For a project on the hub, pass when it was
 * created, or when the first session of its booking was
 * (`earliestMade` in src/lib/price-history.ts).
 *
 * `toKeep` is for a record that copies a price: when Studio couldn't be read
 * it throws StudioUnread rather than give the code's.
 */
export async function getBundles(createdAt?: string, { toKeep = false } = {}): Promise<BundleCatalog> {
  const { services: all, settings } = await (toKeep ? getPricesToKeep() : getPrices());
  const catalog = bundleCatalog(
    all.map((s) => alonePricesFor(s, createdAt)),
    settings.bundles,
  );
  for (const problem of catalog.missing.map(missingBundleLine)) {
    if (reportedBundles.has(problem)) continue;
    reportedBundles.add(problem);
    Sentry.captureMessage(problem, { level: "warning", tags: { route: "services", stage: "bundle" } });
  }
  return catalog;
}
