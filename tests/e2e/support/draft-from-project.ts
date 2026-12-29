// Posts to the drafter's own route (src/app/api/admin/draft-copy/route.ts) for a
// made-up project, with a stand-in for the sign-in, the store's read, the
// activity log and the AI provider, and prints what the AI was sent, what came
// back, and everything Sentry and the error log were given. Nothing leaves this
// computer. Run with node --import tsx.

import { registerHooks } from "node:module";
import { join } from "node:path";
import * as Sentry from "@sentry/nextjs";
import { postOffer } from "../../../src/lib/journal-offer";
import { offerOf, type PostSeed } from "./made-up-posts";

export type AskPost = {
  seed: PostSeed;
  // The other sessions of its booking, for a post about them all.
  others?: PostSeed[];
  // Sessions the page didn't show, or one it showed that has left since.
  shown?: "one fewer" | "one more";
  // What's ticked, by key: a fact or a private thing.
  facts?: string[];
  more?: string[];
  // The same, for the first session alone.
  firstMore?: string[];
  lines?: string;
  town?: string;
  // The post the AI gives back, or how it fails: "echoes" answers an error that
  // repeats the prompt, "junk" isn't JSON.
  answer?: Record<string, unknown> | "echoes" | "junk";
  // What throws, with the project's own words in the message.
  fails?: "read" | "note";
  // The page's fingerprints are of older words.
  stale?: "facts" | "more";
  // One more thing ticked, that the project doesn't offer.
  also?: string;
};
export type AskedPost = {
  status: number;
  json: Record<string, unknown>;
  sent: string[];
  noted: string[];
  reports: string[];
  logged: string[];
};

const here = (name: string) => join(process.cwd(), "tests/e2e/support", name);
const STANDS_IN: Record<string, string> = {
  "@/lib/auth-cookies": here("stand-in-admin.ts"),
  "@/lib/journal-read": here("stand-in-project.ts"),
  "@/lib/clients": here("stand-in-project.ts"),
};

async function main() {
  registerHooks({
    resolve: (name, context, next) => {
      const from = context.parentURL ?? "";
      if (STANDS_IN[name] && /\/(?:draft-copy\/route|lib\/api-route)\.ts/.test(from)) return next(STANDS_IN[name], context);
      return next(name === "server-only" ? "next/dist/compiled/server-only/empty" : name, context);
    },
  });
  for (const name of ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SANITY_PROJECT_ID", "AI_FALLBACK_MODEL"]) delete process.env[name];
  Object.assign(process.env, { AI_BASE_URL: "http://models.test", GROQ_API_KEY: "a-key", AI_MODEL: "openai/gpt-oss-120b" });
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
  const logged: string[] = [];
  for (const level of ["error", "warn", "log", "info"] as const) {
    console[level] = (...said: unknown[]) =>
      void logged.push(said.map((one) => (one instanceof Error ? `${one.stack} ${JSON.stringify(one)}` : typeof one === "string" ? one : JSON.stringify(one))).join(" "));
  }

  const { seed, facts, more = [], lines, town, answer, fails, stale, also, others, shown, firstMore = [] }: AskPost = JSON.parse(process.argv[2]);
  const sent: string[] = [];
  const noted: string[] = [];
  const all = JSON.stringify([seed, others]);
  const read = () => {
    const offers = [seed, ...(others ?? [])].map(offerOf);
    return postOffer(offers, offers[0].start, offers.length);
  };
  globalThis.fetch = async (url, init) => {
    if (String(url) !== "http://models.test/chat/completions") throw new Error(`Nothing stands in for ${String(url)}`);
    const body = String(init?.body);
    sent.push((JSON.parse(body) as { messages: { content: string }[] }).messages.map((m) => m.content).join("\n\n=====\n\n"));
    if (answer === "echoes") return Response.json({ error: { message: `Bad request: ${body}` } }, { status: 400 });
    const content = answer === "junk" ? `Not JSON: ${body}` : JSON.stringify(answer ?? { title: "A day in June", excerpt: "A teaser.", body: "One.\n\nTwo.", tags: ["weddings"] });
    return Response.json({ choices: [{ message: { content }, finish_reason: "stop" }] });
  };
  Object.assign(globalThis, {
    madeUp: {
      read: async () => {
        if (fails === "read") throw Object.assign(new Error(`Couldn't parse ${all}`), { code: "22P02", details: all });
        return read();
      },
      note: async (id: string, title: string) => {
        if (fails === "note") throw Object.assign(new Error(`Failing row contains ${all}`), { code: "23514", details: all });
        noted.push(others ? `${title} on ${id}` : title);
        return true;
      },
    },
  });

  const { start } = read();
  const tick = (of: AskPost["stale"]) => ({ key, print }: { key: string; print: string }) => ({ key, print: stale === of ? "older" : print });
  const { POST } = await import("../../../src/app/api/admin/draft-copy/route");
  const res = await POST(
    new Request("http://site.test/api/admin/draft-copy", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "project",
        project: seed.record.id,
        all: !!others,
        sessions: (start.sessions.length ? start.sessions : [{ id: seed.record.id, facts: [], more: [] }])
          .map((s, i) => ({
            id: s.id,
            facts: s.facts.filter((f) => (facts ? facts.includes(f.key) : f.on)).map(tick("facts")),
            more: s.more.flatMap((g) => g.items).filter((w) => more.includes(w.key) || (!i && firstMore.includes(w.key))).map(tick("more")).concat(also ? [{ key: also, print: "guessed" }] : []),
            town,
          }))
          .slice(shown === "one fewer" ? 1 : 0)
          .concat(shown === "one more" ? [{ id: "00000000-0000-4000-8000-0000000000ff", facts: [], more: [], town }] : []),
        lines,
      }),
    }),
  );
  const json = (await res.json()) as Record<string, unknown>;
  await Sentry.flush(2000);
  const out: AskedPost = { status: res.status, json, sent, noted, reports, logged };
  process.stdout.write(`\n${JSON.stringify(out)}`, () => process.exit(0));
}

void main();
