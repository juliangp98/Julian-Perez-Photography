// The kinds of email the drafter's examples are sorted by: the pipeline's
// stages, grouped, and replies, which start from no template. Pure, so the
// Content page's form can use it.

import type { ClientStatus } from "@/lib/client-status";
import { EMAIL_TEMPLATES } from "@/lib/email/email-pipeline";

export const VOICE_KINDS = [
  { key: "first-contact", label: "First contact", stages: ["new-inquiry", "responded", "in-conversation"] },
  { key: "quote", label: "Quotes and proposals", stages: ["proposal-sent"] },
  { key: "booking", label: "Booking", stages: ["booked", "contract-signed"] },
  { key: "planning", label: "Planning", stages: ["planning", "scheduled"] },
  { key: "delivery", label: "Photos and films", stages: ["shot", "editing", "delivered"] },
  { key: "after", label: "Afterwards", stages: ["complete", "lost", "declined"] },
  { key: "reply", label: "Replies", stages: [] },
] as const satisfies readonly { key: string; label: string; stages: readonly ClientStatus[] }[];

export type VoiceKind = (typeof VOICE_KINDS)[number]["key"];
export const VOICE_KIND_KEYS = VOICE_KINDS.map((k) => k.key) as [VoiceKind, ...VoiceKind[]];

// The kind of an email by the template it started from: a reply with none,
// and undefined for a template the code no longer has.
export function voiceKindOf(templateId: string | null | undefined): VoiceKind | undefined {
  if (!templateId) return "reply";
  const stage = EMAIL_TEMPLATES.find((t) => t.id === templateId)?.stage;
  return VOICE_KINDS.find((k) => (k.stages as readonly string[]).includes(stage ?? ""))?.key;
}
