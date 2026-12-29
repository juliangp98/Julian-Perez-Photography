// Asks for a project's prep brief (buildShootBrief in src/lib/ai/project-ai.ts)
// against a stand-in for the AI provider, and prints what was sent and what came
// back. The project, its messages and the booking are given as JSON. Nothing
// leaves this computer. Run with node --import tsx.

import { registerHooks } from "node:module";
import type { PromptBooking } from "../../../src/lib/ai/project-context";
import type { BriefSource, ShootBrief } from "../../../src/lib/ai-results";
import type { ClientRecordFull } from "../../../src/lib/clients";
import type { ClientMessage } from "../../../src/lib/messages";

export type BriefAsk = { record: unknown; messages?: Partial<ClientMessage>[]; booking?: PromptBooking };
export type BriefAsked = {
  // The system prompt and the message, or null when nothing was asked.
  sent: { system: string; prompt: string } | null;
  maxTokens?: number;
  built: { result: ShootBrief; read: BriefSource[] } | null;
};

const ANSWER: ShootBrief = { headline: "A made-up wedding", sections: [{ heading: "Timeline", bullets: ["Ceremony at 4"] }] };

async function main() {
  // The package only Next resolves; there, it keeps a module off the client.
  registerHooks({
    resolve: (name, context, next) => next(name === "server-only" ? "next/dist/compiled/server-only/empty" : name, context),
  });
  for (const name of ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SANITY_PROJECT_ID", "AI_FALLBACK_MODEL"]) delete process.env[name];
  Object.assign(process.env, { AI_BASE_URL: "http://models.test", GROQ_API_KEY: "a-key", AI_MODEL: "openai/gpt-oss-120b" });
  let asked: { messages: { content: string }[]; max_tokens: number } | null = null;
  globalThis.fetch = async (url, init) => {
    if (String(url) !== "http://models.test/chat/completions") throw new Error(`Nothing stands in for ${String(url)}`);
    asked = JSON.parse(String(init?.body));
    return Response.json({ choices: [{ message: { content: JSON.stringify(ANSWER) }, finish_reason: "stop" }] });
  };
  const { buildShootBrief } = await import("../../../src/lib/ai/project-ai");
  const { projectPeople } = await import("../../../src/lib/project-people");
  const { record, messages = [], booking }: BriefAsk = JSON.parse(process.argv[2]);
  const project = record as ClientRecordFull;
  const built = await buildShootBrief(project, { messages: messages as ClientMessage[], people: projectPeople(project), booking, session: !!booking });
  const sent = asked as { messages: { content: string }[]; max_tokens: number } | null;
  const answer: BriefAsked = {
    sent: sent && { system: sent.messages[0].content, prompt: sent.messages[1].content },
    ...(sent ? { maxTokens: sent.max_tokens } : {}),
    built,
  };
  process.stdout.write(`\n${JSON.stringify(answer)}`);
}

void main();
