// The morning email as the daily job sends it (sendMorningEmail), with no
// project in the store and Studio holding the documents given as JSON. Prints
// what the job made of it and the email's subject and text. Run with node
// --import tsx.

import "./offline";
import "next/dist/server/node-environment-baseline";
import type { StudioDoc } from "./studio-docs";
import { keptReports, studioStandIn } from "./studio-stand-in";
import { reply } from "./store-rows";

export type MorningInput = { docs: StudioDoc[] };
export type MorningSent = { result: string; emails: { subject: string; text: string }[] };

async function main() {
  const { docs }: MorningInput = JSON.parse(process.argv[2]);
  await import("./studio-env");
  Object.assign(process.env, {
    NEXT_PUBLIC_SANITY_DATASET: "production",
    SUPABASE_URL: "http://store.test",
    SUPABASE_SERVICE_ROLE_KEY: "none",
    RESEND_API_KEY: "re_none",
    RESEND_BASE_URL: "http://resend.test",
    INQUIRY_TO: "owner@example.com",
  });
  keptReports();
  const studio = studioStandIn(() => "rows", () => docs);
  const emails: MorningSent["emails"] = [];
  globalThis.fetch = async (input, init) => {
    const fromStudio = await studio.answer(input, init);
    if (fromStudio) return fromStudio;
    const { origin } = new URL(input instanceof Request ? input.url : String(input));
    if (origin === "http://store.test") return reply([]);
    if (origin !== "http://resend.test") throw new Error(`Nothing here answers ${String(input)}`);
    const { subject, text } = JSON.parse(String(init?.body)) as { subject: string; text: string };
    emails.push({ subject, text });
    return Response.json({ id: "sent" });
  };
  const { sendMorningEmail } = await import("../../../src/lib/morning-email");
  const result = await sendMorningEmail();
  process.stdout.write(`\n${JSON.stringify({ result, emails } satisfies MorningSent)}`, () => process.exit(0));
}

void main();
