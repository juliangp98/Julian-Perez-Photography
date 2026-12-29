// Presses the hub's booking buttons on the site's own route
// (src/app/api/admin/booking/route.ts), signed in as the owner, over projects
// given as JSON in an in-memory table, with Studio answering as each press
// says. Prints what each was answered, and every write the store was asked for.
// Run with node --import tsx.

import "./offline";
import "next/dist/server/node-environment-baseline";
import { createRequire } from "node:module";
import type { StudioKind } from "../../../src/lib/studio-unread";
import { AUTH_SECRET } from "./auth-secret";
import type { StudioDoc } from "./studio-docs";
import { keptReports, studioStandIn, type Report, type StudioAnswer } from "./studio-stand-in";
import { chosen, matches, reply, type Row } from "./store-rows";

export type Press = {
  body: Record<string, unknown>;
  // How Studio answers the kinds named; it answers the rest from its documents.
  studio?: Partial<Record<StudioKind, StudioAnswer>>;
  // The store has none of its functions, as before the bookings SQL.
  noFunctions?: boolean;
};
export type PressInput = {
  projects: Row[];
  bookings: Row[];
  docs: StudioDoc[];
  presses: Press[];
};
export type PressResult = {
  status: number;
  answer: Record<string, unknown>;
  // What the store was asked to write: a function or a table, and what with.
  wrote: { what: string; body: Row }[];
  reports: Report[];
};

const OWNER = "admin@example.com";
const NEW_BOOKING = "00000000-0000-4000-8000-0000000000b9";
const NEW_SESSION = "00000000-0000-4000-8000-0000000000a9";

async function main() {
  const { projects, bookings, docs, presses }: PressInput = JSON.parse(process.argv[2]);
  await import("./studio-env");
  Object.assign(process.env, {
    NEXT_PUBLIC_SANITY_DATASET: "production",
    SUPABASE_URL: "http://store.test",
    SUPABASE_SERVICE_ROLE_KEY: "none",
    AUTH_SECRET,
    ADMIN_EMAIL: OWNER,
  });
  const { reports, flush } = keptReports();
  let press = presses[0];
  let wrote: PressResult["wrote"] = [];

  const { ADMIN_SESSION_COOKIE, signAdminSessionToken } = await import("../../../src/lib/auth");
  const token = await signAdminSessionToken(OWNER);
  Object.assign(createRequire(__filename)("next/headers"), {
    cookies: async () => ({ get: (name: string) => (name === ADMIN_SESSION_COOKIE ? { value: token } : undefined) }),
  });

  const studio = studioStandIn(
    (kind) => press.studio?.[kind] ?? "rows",
    () => docs,
  );
  globalThis.fetch = async (input, init) => {
    const fromStudio = await studio.answer(input, init);
    if (fromStudio) return fromStudio;
    const { origin, pathname, searchParams } = new URL(String(input));
    if (origin !== process.env.SUPABASE_URL) throw new Error(`Nothing here answers ${String(input)}`);
    const what = pathname.split("/").at(-1)!;
    if (init?.method !== "GET" && init?.method !== "HEAD") {
      const body = init?.body ? (JSON.parse(String(init.body)) as Row) : {};
      wrote.push({ what, body });
      if (press.noFunctions && pathname.includes("/rpc/")) {
        return reply({ code: "PGRST202", message: `Could not find the function public.${what} in the schema cache` }, 404);
      }
      if (what === "add_booking_session") return reply(NEW_SESSION);
      if (what === "add_activity") return reply(true);
      // A booking made of the projects named.
      const ids = (body.p_ids as string[] | undefined) ?? [body.p_id];
      bookings.push({ id: NEW_BOOKING, label: body.p_label });
      for (const row of projects) if (ids.includes(row.id as string)) row.bundle_id = NEW_BOOKING;
      return reply([{ outcome: "joined", booking_id: NEW_BOOKING }]);
    }
    const table = { client_records: projects, bookings }[what] ?? [];
    const found = table.filter((row) => matches(row, searchParams)).map((row) => chosen(row, searchParams.get("select")));
    const one = String(new Headers(init?.headers).get("accept")).includes("vnd.pgrst.object");
    return reply(one ? found[0] : found);
  };

  const { POST } = await import("../../../src/app/api/admin/booking/route");
  const results: PressResult[] = [];
  for (press of presses) {
    wrote = [];
    reports.length = 0;
    const res = await POST(
      new Request("https://site.example/api/admin/booking", { method: "POST", body: JSON.stringify(press.body) }),
    );
    const answer = await res.json();
    await flush();
    results.push({ status: res.status, answer, wrote, reports: [...reports] });
  }
  process.stdout.write(`\n${JSON.stringify(results)}`, () => process.exit(0));
}

void main();
