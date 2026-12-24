// Runs the forms' captures (src/lib/clients.ts) and the surprise check
// (src/lib/bookings-store.ts) over projects given as JSON, with an in-memory
// table answering what they ask of the store: what each submit wrote, where
// the surprise check can't be read, can't be tried on the test store, and the
// same answers sent twice are quicker to try here. Prints each submit's
// answer, how many projects each check was asked about, and the table as it
// ends. Run with node --import tsx.

import { registerHooks } from "node:module";
import type { attachQuestionnaire, upsertClientFromInquiry } from "../../../src/lib/clients";

type InquiryInput = Parameters<typeof upsertClientFromInquiry>[0];
type AnswersInput = Parameters<typeof attachQuestionnaire>[0];

type Row = Record<string, unknown>;
export type LandForms = {
  rows: Row[];
  // The store's first reads of the surprise check that fail.
  failing?: number;
  // The bookings there are: a session's bundle_id names one.
  bookings?: { id: string; label: string }[];
  submits: { form: "inquiry" | "questionnaire"; input: Row; bundle?: string }[];
};

// The parts of a read's filters these captures use.
function matches(row: Row, params: URLSearchParams): boolean {
  for (const [column, filter] of params) {
    const value = row[column] ?? null;
    if (filter.startsWith("eq.") && String(value) !== filter.slice(3)) return false;
    if (filter.startsWith("in.(") && !filter.slice(4, -1).split(",").includes(String(value))) return false;
  }
  return true;
}

// A row under the names its `select` gives the columns.
function chosen(row: Row, select: string | null): Row {
  if (!select) return row;
  return Object.fromEntries(
    select.split(",").map((part) => {
      const [name, column = name] = part.trim().split(":");
      return [name, row[column] ?? null];
    }),
  );
}

async function main() {
  // The package only Next resolves; there, it keeps a module off the client.
  registerHooks({
    resolve: (name, context, next) => next(name === "server-only" ? "next/dist/compiled/server-only/empty" : name, context),
  });
  process.env.SUPABASE_URL = "http://store.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "none";
  const { rows, failing = 0, bookings = [], submits }: LandForms = JSON.parse(process.argv[2]);
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  let left = failing;
  globalThis.fetch = async (input, init) => {
    const { pathname, searchParams } = new URL(String(input));
    const table = pathname.split("/").at(-1);
    const body = init?.body ? (JSON.parse(String(init.body)) as Row) : {};
    const one = String(new Headers(init?.headers).get("accept")).includes("vnd.pgrst.object");
    if (table === "hold_answers") {
      const row = rows.find((r) => r.id === body.p_id)!;
      const replaced = row.questionnaire_pending_pdf ?? null;
      Object.assign(row, {
        questionnaire_pending: body.p_snapshot,
        questionnaire_pending_at: new Date().toISOString(),
        questionnaire_pending_service: body.p_service,
        questionnaire_pending_pdf: body.p_pdf,
      });
      return reply([{ replaced_pdf: replaced }]);
    }
    if (table === "add_document") {
      const row = rows.find((r) => r.id === body.p_id)!;
      row.documents = [...((row.documents as Row[] | undefined) ?? []), body.p_doc];
      return reply(null);
    }
    // Nothing held to claim, and no other table.
    if (table !== "client_records") return reply([]);
    if (init?.method === "POST") rows.push({ id: `00000000-0000-4000-8000-0000000000${90 + rows.length}`, ...body });
    // What the surprise check reads, and nothing else does.
    const select = searchParams.get("select");
    const checking = select?.includes("statusHistory:status_history") && !select.includes("email");
    if (checking && left-- > 0) return reply({ code: "XX000", message: "down" }, 500);
    const found = init?.method === "POST" ? rows.slice(-1) : rows.filter((r) => matches(r, searchParams));
    if (init?.method === "PATCH") for (const row of found) Object.assign(row, body);
    const out = found.map((r) => chosen(r, select));
    return reply(one ? out[0] : out);
  };

  const clients = await import("../../../src/lib/clients");
  const { surprisesAmong } = await import("../../../src/lib/bookings-store");
  const { bundleById } = await import("../../../src/lib/bundles");
  const answers: unknown[] = [];
  const asked: number[] = [];
  for (const { form, input, bundle } of submits) {
    const shared = {
      ...input,
      findBooking: async (id: string) => bookings.find((b) => b.id === id) ?? null,
      surprises: (ids: readonly string[]) => {
        if (ids.length) asked.push(ids.length);
        return surprisesAmong(ids, "test");
      },
    };
    answers.push(
      form === "inquiry"
        ? await clients.upsertClientFromInquiry({ ...shared, bundle: bundleById(bundle) } as unknown as InquiryInput)
        : await clients.attachQuestionnaire(shared as unknown as AnswersInput),
    );
  }
  process.stdout.write(JSON.stringify({ answers, asked, rows }));
}

void main();
