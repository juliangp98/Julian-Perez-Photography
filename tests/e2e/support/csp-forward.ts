// Posts violation reports to the site's own route
// (src/app/api/csp-report/route.ts) with Sentry on, as it is outside local dev
// and this suite, and a stand-in in place of Sentry's security endpoint. For
// each way the endpoint can answer, prints what reached it, what the route
// answered and what was reported to Sentry. The route's wait is cut short.
// Run with node --import tsx.

import "./offline";
import { keptReports, type Report } from "./studio-stand-in";

export type Receiver = "takes it" | "refuses it" | "never answers";
export type Forwarded = {
  url: string;
  headers: Record<string, string>;
  body: string;
  // How long the route said it would wait.
  waits: number[];
  status: number;
  reports: Report[];
};

async function main() {
  const { report, receivers } = JSON.parse(process.argv[2]) as { report: unknown; receivers: Receiver[] };
  delete process.env.NEXT_PUBLIC_SENTRY_OFF;
  const { reports, flush } = keptReports();

  let receiver: Receiver = receivers[0];
  let sent: Pick<Forwarded, "url" | "headers" | "body"> = { url: "", headers: {}, body: "" };
  let waits: number[] = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  AbortSignal.timeout = (ms: number) => {
    waits.push(ms);
    return timeout(50);
  };
  globalThis.fetch = async (input, init) => {
    sent = { url: String(input), headers: init?.headers as Record<string, string>, body: String(init?.body) };
    if (receiver === "takes it") return new Response(null, { status: 201 });
    if (receiver === "refuses it") return new Response("no", { status: 403 });
    // Nothing comes back until the route gives up. The timer keeps this
    // process alive meanwhile.
    return new Promise<Response>((_, reject) => {
      const alive = setTimeout(() => reject(new Error("The route never gave up.")), 5_000);
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(alive);
        reject(init.signal!.reason);
      });
    });
  };

  const { POST } = await import("../../../src/app/api/csp-report/route");
  const results: Forwarded[] = [];
  for (receiver of receivers) {
    sent = { url: "", headers: {}, body: "" };
    waits = [];
    reports.length = 0;
    const res = await POST(
      new Request("https://site.example/api/csp-report", {
        method: "POST",
        headers: { "content-type": "application/csp-report", "user-agent": "A visitor's browser" },
        body: JSON.stringify(report),
      }),
    );
    await flush();
    results.push({ ...sent, waits, status: res.status, reports: [...reports] });
  }
  process.stdout.write(`\n${JSON.stringify(results)}`, () => process.exit(0));
}

void main();
