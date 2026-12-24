// Re-chooses the AI models (src/lib/ai/models.ts) once for each step given as
// JSON, against stand-ins for the provider's catalogue, app_settings and
// Resend, and prints what the owner was sent, what app_settings holds and what
// was reported to Sentry. Every model answers its test call. Nothing leaves
// this computer. Run with node --import tsx.

import { registerHooks } from "node:module";
import * as Sentry from "@sentry/nextjs";

export type NoticeStep = {
  // The models the provider serves, in no order.
  served: string[];
  // What Resend does with the step's emails: takes them, refuses to answer
  // (three tries), or takes one and loses the answer every time.
  resend?: "takes" | "down" | "loses-answer";
  // How many of the step's writes of the notice's record fail.
  recordFails?: number;
  // How many checks run at once.
  checks?: number;
  // Hours since the step before. Resend forgets a send's key after 24.
  hoursLater?: number;
  // The deploy it runs on; production when not given.
  vercelEnv?: string;
  reason?: string;
};
export type NoticeInput = {
  // The notice's record as it stands before the first step.
  heard?: unknown;
  steps: NoticeStep[];
};
export type NoticeResult = {
  // Each step's emails that Resend took, and how many times it was asked.
  steps: { emails: { to: unknown; subject: string; text: string }[]; asked: number; heard: unknown }[];
  reports: { message: string; tags: unknown }[];
};

const NOTICE = "notice:ai-models";
const HOUR = 3_600_000;

async function main() {
  // The package only Next resolves; there, it keeps a module off the client.
  registerHooks({
    resolve: (name, context, next) => next(name === "server-only" ? "next/dist/compiled/server-only/empty" : name, context),
  });
  const { heard, steps }: NoticeInput = JSON.parse(process.argv[2]);
  for (const name of ["AI_MODEL", "AI_FALLBACK_MODEL", "AI_VISION_MODEL", "APP_SETTINGS_PREFIX", "NEXT_PUBLIC_SANITY_PROJECT_ID", "RESEND_BASE_URL"]) {
    delete process.env[name];
  }
  Object.assign(process.env, {
    SUPABASE_URL: "http://store.test",
    SUPABASE_SERVICE_ROLE_KEY: "a-key",
    AI_BASE_URL: "http://models.test",
    GROQ_API_KEY: "a-key",
    RESEND_API_KEY: "re_none",
    INQUIRY_TO: "owner@example.com",
    DEV_EMAIL_TO: "preview@example.com",
  });

  const settings = new Map<string, unknown>(heard === undefined ? [] : [[NOTICE, heard]]);
  const kept = new Map<string, { id: string; body: string; at: number }>();
  let step: NoticeStep = { served: [] };
  let recordFails = 0;
  let clock = 0;
  let asked = 0;
  let emails: NoticeResult["steps"][number]["emails"] = [];

  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const answer = (url: URL, init: RequestInit | undefined): Response => {
    if (url.hostname === "models.test") return reply(200, { data: step.served.map((id) => ({ id, context_window: 131072 })) });
    if (url.hostname === "store.test") {
      if (!url.pathname.endsWith("/app_settings")) return reply(200, []);
      if (init?.method === "POST") {
        const row = JSON.parse(String(init.body)) as { key: string; value: unknown };
        if (row.key === NOTICE && recordFails-- > 0) return reply(500, { message: "The store is down" });
        settings.set(row.key, row.value);
        return new Response(null, { status: 201 });
      }
      const key = url.searchParams.get("key")?.replace(/^eq\./, "") ?? "";
      return reply(200, settings.has(key) ? [{ value: settings.get(key) }] : []);
    }
    // Resend. A key's first send is kept a day: the same body again gets its
    // id, and another body is refused.
    asked++;
    if (step.resend === "down") return reply(503, { statusCode: 503, name: "internal_server_error", message: "Down" });
    const body = String(init?.body);
    const key = new Headers(init?.headers).get("idempotency-key");
    const before = key ? kept.get(key) : undefined;
    const known = before && clock - before.at < 24 * HOUR ? before : undefined;
    if (known && known.body !== body) {
      return reply(409, { statusCode: 409, name: "invalid_idempotent_request", message: "Same key, another payload." });
    }
    const id = known?.id ?? `email-${asked}`;
    if (!known) {
      const { to, subject, text } = JSON.parse(body);
      emails.push({ to, subject, text });
      if (key) kept.set(key, { id, body, at: clock });
    }
    if (step.resend === "loses-answer") throw new TypeError("fetch failed");
    return reply(200, { id });
  };
  globalThis.fetch = async (input, init) => answer(new URL(input instanceof Request ? input.url : String(input)), init);

  const reports: NoticeResult["reports"] = [];
  Sentry.getCurrentScope().setClient({
    captureException: (err: Error, hint: { captureContext?: { tags?: unknown } }) => {
      reports.push({ message: err.message, tags: hint.captureContext?.tags });
      return "id";
    },
  } as unknown as Sentry.NodeClient);

  const { refreshModels } = await import("../../../src/lib/ai/models");
  const results: NoticeResult["steps"] = [];
  for (step of steps) {
    process.env.VERCEL_ENV = step.vercelEnv ?? "production";
    recordFails = step.recordFails ?? 0;
    clock += (step.hoursLater ?? 0) * HOUR;
    asked = 0;
    emails = [];
    // Each check says why it ran, as the daily job and a visitor's request do.
    await Promise.all(
      Array.from({ length: step.checks ?? 1 }, (_, i) =>
        refreshModels(step.reason ?? (i ? "a model was retired" : "daily check"), async () => true),
      ),
    );
    results.push({ emails, asked, heard: settings.get(NOTICE) ?? null });
  }
  process.stdout.write(JSON.stringify({ steps: results, reports } satisfies NoticeResult), () => process.exit(0));
}

void main();
