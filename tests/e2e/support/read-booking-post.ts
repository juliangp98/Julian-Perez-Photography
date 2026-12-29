// Reads a made-up booking for a journal post as the Content page and the draft's
// route do (src/lib/journal-read.ts), with the store stood in for, and prints
// what the page would be given and what Sentry was told. Nothing leaves this
// computer. Run with node --import tsx.

import { registerHooks } from "node:module";
import { join } from "node:path";
import * as Sentry from "@sentry/nextjs";
import type { PostProjectChoice, PostStart } from "../../../src/lib/journal-words";
import type { Seed } from "./made-up-posts";

// `near` is what bears on sharing each session, by its id.
export type ReadPost = { sessions: Seed[]; answers: Record<string, unknown> | null; all: boolean; near?: Record<string, Seed[]> };
// `list` is what the list to start from holds.
export type PostRead = { start: PostStart | null; list: PostProjectChoice[]; reports: string[] };

async function main() {
  const store = join(process.cwd(), "tests/e2e/support/stand-in-store.ts");
  registerHooks({
    resolve: (name, context, next) => {
      const from = context.parentURL ?? "";
      if (["@/lib/clients", "@/lib/bookings-store", "@/lib/booking-thread"].includes(name) && from.endsWith("/lib/journal-read.ts")) return next(store, context);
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
  const { all, ...rest }: ReadPost = JSON.parse(process.argv[2]);
  Object.assign(globalThis, { madeUp: { ...rest, sessions: rest.sessions.map((s) => ({ ...s, bundleId: "00000000-0000-4000-8000-0000000000aa" })) } });
  const { listPostProjects, readPostOffer } = await import("../../../src/lib/journal-read");
  const offer = await readPostOffer(rest.sessions[0].id, "test", { all });
  await Sentry.flush(2000);
  const out: PostRead = { start: offer?.start ?? null, list: await listPostProjects("2026-12-01"), reports };
  process.stdout.write(`\n${JSON.stringify(out)}`, () => process.exit(0));
}

void main();
