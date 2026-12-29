// Runs the site's project reads and two of its saves (src/lib/clients.ts) over
// a store given as a stand-in, for what the test store can't show: a column it
// lacks, which its SQL hasn't added yet. Prints what each save asked for and
// answered, what was reported, and the columns each read asked for. Run with
// node --import tsx.

import "./offline";
import { keptReports, type Report } from "./studio-stand-in";
import { reply } from "./store-rows";

export type Columns = {
  // The plan's saves, one after another, over a store with no column for its
  // HTML: the columns each write named.
  plan: { writes: string[][]; reports: Report[] };
  // The answer about sharing over a store with no column for it, and once the
  // column is there.
  sharing: { saved: string; present: boolean; after: boolean };
  // What each read of a project selects, by who it's for.
  reads: Record<"list" | "portalList" | "photographer" | "ownerPage" | "client", string>;
};

const ID = "00000000-0000-4000-8000-000000000001";

async function main() {
  Object.assign(process.env, { SUPABASE_URL: "http://store.test", SUPABASE_SERVICE_ROLE_KEY: "none" });
  const { reports, flush } = keptReports();
  let missing: string[] = [];
  const writes: string[][] = [];
  let selects: string[] = [];
  globalThis.fetch = async (input, init) => {
    const { origin, pathname, searchParams } = new URL(String(input));
    if (origin !== process.env.SUPABASE_URL) throw new Error(`Nothing here answers ${String(input)}`);
    const select = searchParams.get("select") ?? "";
    if (init?.method === "PATCH") {
      const named = Object.keys(JSON.parse(String(init.body)) as object);
      writes.push(named);
      const lacked = named.find((column) => missing.includes(column));
      if (lacked) {
        const message = `Could not find the '${lacked}' column of 'client_records' in the schema cache`;
        return reply({ code: "PGRST204", message }, 400);
      }
      return reply([{ id: ID }]);
    }
    const lacked = missing.find((column) => select.includes(column));
    if (lacked) return reply({ code: "42703", message: `column client_records.${lacked} does not exist` }, 400);
    if (pathname.endsWith("/client_records")) selects.push(select);
    return reply([]);
  };
  const clients = await import("../../../src/lib/clients");

  missing = ["plan_summary_html"];
  const plan = { planSummary: "Portraits at four.", planSummaryHtml: "<p>Portraits at four.</p>" };
  await clients.updateClientAdmin(ID, plan);
  await clients.updateClientAdmin(ID, plan);
  await flush();
  const planned = { writes: [...writes], reports: [...reports] };

  missing = ["online_sharing"];
  const answer = { answer: "yes", names: "", kids: "none", note: "", at: "2026-01-01T00:00:00Z", saw: {} };
  const saved = await clients.saveOnlineSharing(ID, answer as never, "");
  // A project's read is what finds the column missing.
  await clients.getClientFull(ID);
  const present = await clients.sharingColumnPresent();
  missing = [];
  const after = await clients.sharingColumnPresent();

  // A store with every column again, for a process that has found none missing
  // among the plan's.
  const read = async (path: string, run: (fresh: typeof clients) => Promise<unknown>) => {
    const fresh = (await import(`../../../src/lib/clients?${path}`)) as typeof clients;
    selects = [];
    await run(fresh);
    return selects.join(" | ");
  };
  const nobody = async () => new Set<string>();
  // The owner's reads come first here, and the second photographer's own last.
  const reads: Columns["reads"] = {
    list: await read("list", (c) => c.listClients()),
    portalList: await read("portalList", (c) => c.listPortalProjects("avery@example.com", nobody as never)),
    photographer: (await read("photographer", (c) => c.getProjectForViewer(ID, "sam@example.com", nobody as never)))
      .split(" | ")
      .at(-1)!,
    ownerPage: await read("ownerPage", (c) => c.getClientFull(ID)),
    client: await read("client", (c) => c.getProjectForEmail(ID, "avery@example.com", nobody as never)),
  };
  process.stdout.write(`\n${JSON.stringify({ plan: planned, sharing: { saved, present, after }, reads } satisfies Columns)}`, () =>
    process.exit(0),
  );
}

void main();
