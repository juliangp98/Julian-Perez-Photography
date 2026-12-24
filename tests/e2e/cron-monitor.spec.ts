import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import type { CheckInInput, CheckInResult, CheckInRun } from "./support/check-ins";

// How the daily job is watched from Sentry (src/lib/cron-monitor.ts): what a
// run sends when it starts and when it ends, that nothing else goes with it,
// that a run that isn't one sends nothing, and that the job's own answer never
// depends on Sentry. The real SDK in a process of its own
// (support/check-ins.ts), so an update that starts putting more in a check-in
// fails here. Run without a browser or server; what the job does is
// cron-keepalive.spec.ts's.

const LIVE = { VERCEL_ENV: "production" };
const CRON_SECRET = "a-cron-secret";
const STORE = { SUPABASE_URL: "http://store.test", SUPABASE_SERVICE_ROLE_KEY: "a-key" };

async function run(input: CheckInInput): Promise<CheckInResult[]> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "tests/e2e/support/check-ins.ts", JSON.stringify(input)],
    { timeout: 60_000 },
  );
  // The site logs beside its answer; what the script prints is the last line.
  return JSON.parse(stdout.trim().split("\n").at(-1)!) as CheckInResult[];
}
const watch = (runs: CheckInRun[], env: Record<string, string> = LIVE) => run({ env, runs });

const checkIns = (result: CheckInResult) => result.sent.filter((s) => s.type === "check_in").map((s) => s.body);
const states = (result: CheckInResult) => checkIns(result).map((c) => c.status);

test("a good run checks in at its start and its end, under one id, with how long it took", async () => {
  const [good] = await watch([{ job: "good" }]);
  expect(good.answer).toEqual({ status: 200, body: { ok: true } });
  expect(good.ran).toBe(1);
  // Check-ins and nothing else.
  expect(good.sent.map((s) => s.type)).toEqual(["check_in", "check_in"]);

  const [start, end] = checkIns(good);
  expect(start).toMatchObject({ monitor_slug: "daily-job", status: "in_progress" });
  expect(end).toMatchObject({ monitor_slug: "daily-job", status: "ok", check_in_id: start.check_in_id });
  expect(String(start.check_in_id)).toMatch(/^[0-9a-f]{32}$/);
  // In seconds: the stand-in job takes 20 thousandths of one.
  expect(end.duration).toBeGreaterThan(0.01);
  expect(end.duration).toBeLessThan(5);
  expect(start).not.toHaveProperty("duration");
});

test("a run that answers with a failure, and one that throws, are failed runs, and each comes back as it was", async () => {
  const [failed, threw] = await watch([{ job: "failed" }, { job: "throws" }]);
  expect(failed.answer).toEqual({ status: 500, body: { ok: false } });
  expect(states(failed)).toEqual(["in_progress", "error"]);
  expect(threw).toMatchObject({ answer: null, threw: "The job broke", ran: 1 });
  expect(states(threw)).toEqual(["in_progress", "error"]);
  for (const { sent } of [failed, threw]) expect(new Set(sent.map((s) => s.body.check_in_id)).size).toBe(1);
});

test("the monitor's schedule is the one in vercel.json, sent as the run starts", async () => {
  const vercel = JSON.parse(readFileSync(join(__dirname, "..", "..", "vercel.json"), "utf8")) as {
    crons: { path: string; schedule: string }[];
  };
  const cron = vercel.crons.find((c) => c.path === "/api/cron/keepalive");
  expect(cron?.schedule).toBeTruthy();
  const [start, end] = checkIns((await watch([{ job: "good" }]))[0]);
  expect(start.monitor_config).toEqual({
    schedule: { type: "crontab", value: cron!.schedule },
    timezone: "UTC",
    checkin_margin: 75,
    max_runtime: 6,
    failure_issue_threshold: 1,
    recovery_threshold: 1,
  });
  expect(end).not.toHaveProperty("monitor_config");
});

test("a check-in carries only its own fields, whatever the request and Sentry's scope hold", async () => {
  const secret = "secret-of-a-client";
  const env = { ...LIVE, ...STORE, CRON_SECRET };
  const visits = await run({
    env,
    runs: [
      { job: "good", secret },
      { route: { authorization: `Bearer ${CRON_SECRET}` }, secret },
    ],
  });
  // The request's own trace holds the value, so it was there to be taken.
  for (const { sent } of visits) expect(JSON.stringify(sent.filter((s) => s.type === "transaction"))).toContain(secret);
  const kept = visits.flatMap((v) => v.sent.filter((s) => s.type === "check_in"));
  expect(kept).toHaveLength(4);
  const fields = ["check_in_id", "contexts", "duration", "environment", "monitor_config", "monitor_slug", "release", "status"];
  const trace = ["parent_span_id", "span_id", "trace_id"];
  // The envelope around it: when it was sent, by which SDK, and the trace.
  const around = ["sdk", "sent_at", "trace"];
  const traceHeader = ["environment", "org_id", "public_key", "release", "sample_rand", "sample_rate", "sampled", "trace_id", "transaction"];
  const extra = (value: unknown, allowed: string[]) => Object.keys(value as object).filter((k) => !allowed.includes(k));
  for (const { header, body } of kept) {
    expect(extra(body, fields)).toEqual([]);
    expect(extra(body.contexts, ["trace"])).toEqual([]);
    expect(extra((body.contexts as { trace: object }).trace, trace)).toEqual([]);
    expect(extra(header, around)).toEqual([]);
    expect(extra(header.trace, traceHeader)).toEqual([]);
    expect(JSON.stringify([header, body])).not.toContain(secret);
  }
});

test("outside production nothing is sent, and the job runs the same", async () => {
  const results = await watch([
    { job: "good", vercelEnv: "preview" },
    { job: "good", vercelEnv: "development" },
    { job: "good", vercelEnv: null },
    { job: "throws", vercelEnv: "preview" },
  ]);
  for (const result of results) expect(result).toMatchObject({ ran: 1, sent: [] });
  for (const result of results.slice(0, 3)) expect(result.answer).toEqual({ status: 200, body: { ok: true } });
  expect(results[3].threw).toBe("The job broke");
});

test("a Sentry that's off, never answers or throws changes nothing but the wait, which has a limit", async () => {
  const [off, stuck, broken, failed, threw] = await watch([
    { job: "good", sentry: "off" },
    { job: "good", sentry: "stuck" },
    { job: "good", sentry: "broken" },
    { job: "failed", sentry: "broken" },
    { job: "throws", sentry: "broken" },
  ]);
  for (const result of [off, stuck, broken]) {
    expect(result).toMatchObject({ ran: 1, threw: null, answer: { status: 200, body: { ok: true } } });
  }
  expect(failed).toMatchObject({ ran: 1, threw: null, answer: { status: 500, body: { ok: false } } });
  expect(threw).toMatchObject({ ran: 1, threw: "The job broke" });
  expect(off.sent).toEqual([]);
  // Two seconds in all, not two for the queue and two more for the network.
  expect(stuck.took).toBeGreaterThan(1500);
  expect(stuck.took).toBeLessThan(3500);
  for (const result of [off, broken, failed, threw]) expect(result.took).toBeLessThan(1500);
});

test("the route: a call it turns away, and a site with no store, send nothing", async () => {
  const [none, wrong] = await run({
    env: { ...LIVE, ...STORE, CRON_SECRET },
    runs: [{ route: {} }, { route: { authorization: "Bearer another" } }],
  });
  for (const refused of [none, wrong]) {
    expect(refused.answer?.status).toBe(401);
    expect(refused.sent).toEqual([]);
  }
  const [unset] = await run({ env: { ...LIVE, ...STORE, NODE_ENV: "production" }, runs: [{ route: {} }] });
  expect(unset.answer?.status).toBe(503);
  expect(unset.sent).toEqual([]);
  const [noStore] = await run({
    env: { ...LIVE, CRON_SECRET },
    runs: [{ route: { authorization: `Bearer ${CRON_SECRET}` } }],
  });
  expect(noStore.answer).toEqual({ status: 200, body: { ok: true, skipped: "store-unconfigured" } });
  expect(noStore.sent).toEqual([]);
});

test("the route: the daily run checks in as good, and one that can't reach the store as failed", async () => {
  const input = { env: { ...LIVE, ...STORE, CRON_SECRET }, runs: [{ route: { authorization: `Bearer ${CRON_SECRET}` } }] };
  const [good] = await run(input);
  expect(good.answer?.status).toBe(200);
  expect(good.answer?.body).toMatchObject({ ok: true, count: 3 });
  expect(states(good)).toEqual(["in_progress", "ok"]);

  const [down] = await run({ ...input, storeDown: true });
  expect(down.answer).toEqual({ status: 500, body: { ok: false } });
  expect(states(down)).toEqual(["in_progress", "error"]);
  // The ping's own report goes out as before, beside the check-ins.
  expect(down.sent.filter((s) => s.type === "event")).toHaveLength(1);
});
