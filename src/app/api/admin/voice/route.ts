// POST /api/admin/voice: owner-only. What the email drafter learns from, as
// the Content page's Emails tab shows it (src/lib/ai/voice-store.ts). One
// action per request:
// - `preview`: a pasted email as the drafter would see it, with the names and
//   details out. Saves nothing.
// - `add`: the same, saved under the kind picked. The text as pasted is never
//   stored.
// - `remove`: one example taken out: an added one is deleted, a sent email
//   stays on its thread and is never learned from again.
// - `learning`: whether drafts learn from his emails at all.
// A store without the table or the columns answers 503. Nothing here emails
// anyone or asks the AI anything.

export const runtime = "nodejs";

import { z } from "zod";
import { apiError, defineRoute } from "@/lib/api-route";
import { VOICE_KIND_KEYS } from "@/lib/ai/voice-kinds";
import { withoutQuotes } from "@/lib/ai/own-words";
import { givesWayIn, PASTED_MAX, shortened } from "@/lib/ai/voice-samples";
import { addVoiceExample, exampleFrom, removeVoiceExample, setVoiceLearning } from "@/lib/ai/voice-store";

const pasted = z.string().trim().min(1).max(PASTED_MAX);

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("preview"), text: pasted }),
  z.object({ action: z.literal("add"), kind: z.enum(VOICE_KIND_KEYS), text: pasted }),
  z.object({ action: z.literal("remove"), source: z.enum(["sent", "added"]), id: z.uuid() }),
  z.object({ action: z.literal("learning"), on: z.boolean() }),
]);

const SQL_FIRST = "Run the drafts SQL first.";
const WAY_IN = "This email mentions a password or a code. Take that part out, then check it again.";
const TOO_LITTLE = "There's too little to learn from. Paste a longer email, in English.";

export const POST = defineRoute({
  route: "admin/voice",
  auth: "admin",
  schema,
  rateLimit: { max: 60, windowMs: 60_000 },
  failure: { status: 500, error: "Couldn't save. Try again." },
  tags: (data) => ({ action: data.action }),
  run: async (data) => {
    if (data.action === "learning") {
      await setVoiceLearning(data.on);
      return { ok: true, on: data.on };
    }
    if (data.action === "remove") {
      const removed = await removeVoiceExample(data.source, data.id);
      if (removed === null) return apiError(503, SQL_FIRST);
      return removed ? { ok: true } : apiError(404, "That email isn't in the list any more. Refresh the page.");
    }
    if (givesWayIn(withoutQuotes(data.text))) return apiError(422, WAY_IN);
    const example = exampleFrom(data.text);
    if (!example) return apiError(422, TOO_LITTLE);
    if (data.action === "preview") return { ok: true, example: shortened(example) };
    return (await addVoiceExample(data.kind, example)) ? { ok: true } : apiError(503, SQL_FIRST);
  },
});
