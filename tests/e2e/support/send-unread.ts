// What an email leaves behind on a project (applySendEffects), and whether its
// tokens say their prices are the code's (emailTokens), with Studio answering
// as each send says. The projects are given as JSON and the store is in
// memory, taking every write. Run with node --import tsx.

import "./offline";
import "next/dist/server/node-environment-baseline";
import type { StudioKind } from "../../../src/lib/studio-unread";
import type { StudioDoc } from "./studio-docs";
import { keptReports, studioStandIn, type StudioAnswer } from "./studio-stand-in";
import { chosen, matches, reply, type Row } from "./store-rows";

export type SendInput = {
  docs: StudioDoc[];
  // `others` are more projects in the store, beside the one sent from.
  sends: {
    project: Row;
    others?: Row[];
    template: string;
    studio?: Partial<Record<StudioKind, StudioAnswer>>;
  }[];
};
export type SendResult = {
  // How many times a date hold was written.
  holds: number;
  notMoved: string[];
  // No hold was started because the date is someone else's.
  noHold?: true;
  oldPrices: boolean;
};

async function main() {
  const { docs, sends }: SendInput = JSON.parse(process.argv[2]);
  await import("./studio-env");
  Object.assign(process.env, {
    NEXT_PUBLIC_SANITY_DATASET: "production",
    SUPABASE_URL: "http://store.test",
    SUPABASE_SERVICE_ROLE_KEY: "none",
  });
  keptReports();
  let sending = sends[0];
  let holds = 0;
  const studio = studioStandIn(
    (kind) => sending.studio?.[kind] ?? "rows",
    () => docs,
  );
  globalThis.fetch = async (input, init) => {
    const fromStudio = await studio.answer(input, init);
    if (fromStudio) return fromStudio;
    const { origin, pathname, searchParams } = new URL(String(input));
    if (origin !== process.env.SUPABASE_URL) throw new Error(`Nothing here answers ${String(input)}`);
    const rows = pathname.endsWith("/client_records") ? [sending.project, ...(sending.others ?? [])] : [];
    if (init?.method !== "GET" && init?.method !== "HEAD") {
      const body = init?.body ? (JSON.parse(String(init.body)) as Row) : {};
      if (body.hold_until) holds++;
      return reply(rows);
    }
    const found = rows.filter((row) => matches(row, searchParams)).map((row) => chosen(row, searchParams.get("select")));
    const one = String(new Headers(init?.headers).get("accept")).includes("vnd.pgrst.object");
    return reply(one ? found[0] : found);
  };

  const { getClientById } = await import("../../../src/lib/clients");
  const { applySendEffects } = await import("../../../src/lib/email/apply-send");
  const { EMAIL_TEMPLATES } = await import("../../../src/lib/email/email-pipeline");
  const { emailTokens } = await import("../../../src/lib/email/email-tokens");
  const { UNREAD } = await import("../../../src/lib/date-check");
  const results: SendResult[] = [];
  for (sending of sends) {
    holds = 0;
    const record = await getClientById(String(sending.project.id));
    const template = EMAIL_TEMPLATES.find((t) => t.id === sending.template);
    if (!record || !template) throw new Error("No such project or template");
    const { notMoved, noHold } = await applySendEffects(record, template, { note: "Sent", route: "a-test" });
    let oldPrices = false;
    await emailTokens(record, "https://site.example", {
      sent: new Map(),
      date: UNREAD,
      onOldPrices: () => (oldPrices = true),
    });
    results.push({ holds, notMoved, ...(noHold ? { noHold } : {}), oldPrices });
  }
  process.stdout.write(`\n${JSON.stringify(results)}`, () => process.exit(0));
}

void main();
