// Runs the daily job's watcher (src/lib/cron-monitor.ts), or the whole route
// behind it, under the real Sentry SDK set up as the Node server's is, and
// prints what it would have sent. The first argument, as JSON, gives the
// environment to run in and what to run, in order. Nothing leaves this
// computer: Sentry's transport only keeps what it's given, and every other
// request is answered here. Run with node --import tsx.

import { registerHooks } from "node:module";
import * as Sentry from "@sentry/nextjs";
import { keepRepeats, sharedOptions } from "../../../sentry.shared";

export type CheckInRun = {
  // A stand-in job: one that works, one that answers 500, or one that throws.
  job?: "good" | "failed" | "throws";
  // Or the route itself, asked with this Authorization header.
  route?: { authorization?: string };
  // How Sentry behaves: switched off, never answering, or throwing at every
  // call. It takes everything when not given.
  sentry?: "off" | "stuck" | "broken";
  // The environment's name for this run, in place of the one in `env`.
  vercelEnv?: string | null;
  // A private value the run happens beside: it's in each place Sentry's scope
  // has, on the trace of the request around the run, and all over the request
  // the route gets.
  secret?: string;
};
export type CheckInInput = { env: Record<string, string>; storeDown?: boolean; runs: CheckInRun[] };
export type CheckInResult = {
  // How many times the job ran.
  ran: number;
  // What the caller got back, or the words of what it threw.
  answer: { status: number; body: unknown } | null;
  threw: string | null;
  took: number;
  sent: { type: string; header: Record<string, unknown>; body: Record<string, unknown> }[];
};

type Envelope = [Record<string, unknown>, [{ type?: string }, unknown][]];

async function main() {
  // The package only Next resolves; there, it keeps a module off the client.
  registerHooks({
    resolve: (name, context, next) => next(name === "server-only" ? "next/dist/compiled/server-only/empty" : name, context),
  });
  const { env, storeDown = false, runs }: CheckInInput = JSON.parse(process.argv[2]);
  for (const name of ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "CRON_SECRET", "GROQ_API_KEY", "RESEND_API_KEY", "BLOB_READ_WRITE_TOKEN", "VERCEL_ENV"]) {
    delete process.env[name];
  }
  Object.assign(process.env, env);

  let sent: CheckInResult["sent"] = [];
  let sentry: CheckInRun["sentry"];
  const never = () => new Promise<never>(() => {});
  Sentry.init({
    ...sharedOptions,
    integrations: keepRepeats,
    dsn: "https://key@sentry.invalid/1",
    release: "a-release",
    tracesSampleRate: 1,
    transport: () => ({
      send: async (envelope: unknown) => {
        const [header, items] = JSON.parse(JSON.stringify(envelope)) as Envelope;
        for (const [{ type }, body] of items) sent.push({ type: String(type), header, body: body as Record<string, unknown> });
        return sentry === "stuck" ? never() : {};
      },
      flush: async () => (sentry === "stuck" ? never() : true),
    }),
  });
  const client = Sentry.getClient()!;
  const own = { captureCheckIn: client.captureCheckIn, flush: client.flush, captureException: client.captureException };
  const broken = () => {
    throw new Error("Sentry broke");
  };

  // The store: a count for the ping, and no rows for anything else.
  globalThis.fetch = async (_, init) => {
    if (storeDown) return new Response(JSON.stringify({ message: "The store is down" }), { status: 500 });
    if (init?.method === "HEAD") return new Response(null, { status: 200, headers: { "content-range": "*/3" } });
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  };
  const { watchDailyJob } = await import("../../../src/lib/cron-monitor");
  const route = runs.some((r) => r.route) ? await import("../../../src/app/api/cron/keepalive/route") : null;

  const results: CheckInResult[] = [];
  for (const run of runs) {
    const { secret = "nothing" } = run;
    sent = [];
    sentry = run.sentry;
    client.getOptions().enabled = sentry !== "off";
    Object.assign(client, sentry === "broken" ? { captureCheckIn: broken, flush: broken, captureException: broken } : own);
    if (run.vercelEnv === null) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = run.vercelEnv ?? env.VERCEL_ENV;

    let ran = 0;
    const job = async () => {
      ran++;
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (run.job === "throws") throw new Error("The job broke");
      return Response.json({ ok: run.job === "good" }, { status: run.job === "good" ? 200 : 500 });
    };
    const start = () => {
      if (!run.route || !route) return watchDailyJob(job);
      const { authorization } = run.route;
      return route.GET(
        new Request(`https://site.example/api/cron/keepalive?name=${secret}`, {
          headers: { "x-note": secret, cookie: `session=${secret}`, ...(authorization ? { authorization } : {}) },
        }),
      );
    };
    const visit = () =>
      Sentry.withIsolationScope((scope) => {
        scope.setUser({ id: secret, email: `${secret}@example.com` });
        scope.setTag("project", secret);
        scope.setContext("project", { name: secret });
        scope.addBreadcrumb({ message: secret });
        return Sentry.startSpan({ name: "GET /api/cron/keepalive", op: "http.server", attributes: { note: secret } }, start);
      });

    const began = Date.now();
    let answer: CheckInResult["answer"] = null;
    let threw: string | null = null;
    try {
      const res = await (run.secret ? visit() : start());
      answer = { status: res.status, body: await res.json() };
    } catch (err) {
      threw = (err as Error).message;
    }
    const took = Date.now() - began;
    // The request's own trace goes once it has ended.
    if (run.secret) await Sentry.flush(1000);
    results.push({ ran, answer, threw, took, sent: [...sent] });
  }
  process.stdout.write(JSON.stringify(results), () => process.exit(0));
}

void main();
