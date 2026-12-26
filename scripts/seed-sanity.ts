/**
 * Seed (or re-seed) the Sanity dataset with hard-coded content.
 *
 * Prereqs:
 *   - NEXT_PUBLIC_SANITY_PROJECT_ID + NEXT_PUBLIC_SANITY_DATASET in .env.local
 *   - SANITY_API_WRITE_TOKEN in .env.local. Create one at
 *     https://sanity.io/manage → your project → API → Tokens → +Add
 *     with the "Editor" role. Paste into .env.local, run this script,
 *     then delete the token from sanity.io (it's a write credential —
 *     leaving it in a long-lived env file is a foot-gun).
 *
 * Usage:
 *   npm run seed:sanity
 *
 * What it does:
 *   Upserts the full code-owned content graph, the documents listed in
 *   scripts/studio-documents.ts, at stable `_id`s so every run is idempotent.
 *   Uses `createOrReplace`, so any existing doc at those ids is REPLACED —
 *   editor-made changes in Studio are overwritten. Run only when you
 *   want the dataset to reflect the hard-coded defaults in the pure-data
 *   modules under `src/lib/`.
 *
 *   Portfolios store metadata only — `coverImage` is a placeholder path
 *   overridden at runtime by src/lib/portfolio-manifest.ts (Lightroom
 *   workflow). Image binaries stay in /public and never
 *   round-trip through Sanity.
 *
 * Why a standalone script and not a Studio "New document" action:
 *   The Studio config hides create/delete for singletons and locked-set
 *   types so editors can't fork or nuke the seeded docs. Seeding is a
 *   developer action — hence `npm run seed:sanity` rather than a button
 *   in Studio.
 */
import { createClient } from "next-sanity";
import { studioDocuments } from "./studio-documents";

const projectId = process.env.NEXT_PUBLIC_SANITY_PROJECT_ID;
const dataset = process.env.NEXT_PUBLIC_SANITY_DATASET || "production";
const token = process.env.SANITY_API_WRITE_TOKEN;

if (!projectId) {
  console.error("✖ NEXT_PUBLIC_SANITY_PROJECT_ID is not set.");
  console.error("  Add it to .env.local and re-run.");
  process.exit(1);
}
if (!token) {
  console.error("✖ SANITY_API_WRITE_TOKEN is not set.");
  console.error(
    "  Create an Editor token at https://sanity.io/manage → your project →",
  );
  console.error(
    "  API → Tokens → +Add, paste into .env.local, re-run, then delete",
  );
  console.error("  the token from sanity.io.");
  process.exit(1);
}

const client = createClient({
  projectId,
  dataset,
  token,
  apiVersion: "2024-05-01",
  // CDN is read-only; writes go to the origin regardless, but being
  // explicit here makes it obvious this client is for mutations.
  useCdn: false,
});

async function seed() {
  console.log(`→ Seeding to ${projectId}/${dataset}…`);
  const docs = studioDocuments();
  const kinds = [...new Set(docs.map((doc) => doc._type))];
  const ofKind = (kind: string) => docs.filter((doc) => doc._type === kind);
  for (const kind of kinds) {
    console.log("");
    console.log(`  ${kind} (${ofKind(kind).length}):`);
    for (const doc of ofKind(kind)) {
      const result = await client.createOrReplace(doc);
      console.log(`  ✔ ${doc._id} (rev: ${result._rev})`);
    }
  }
  console.log("");
  console.log(
    `✔ Seed complete — ${kinds.map((kind) => `${ofKind(kind).length} ${kind}`).join(" + ")}.`,
  );
  console.log("  Studio now reflects the seed.");
  console.log(
    "  Reminder: delete SANITY_API_WRITE_TOKEN from .env.local + sanity.io.",
  );
}

seed().catch((err) => {
  console.error("✖ Seed failed:", err);
  process.exit(1);
});
