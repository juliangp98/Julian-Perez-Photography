// The AI tools that work on a project, and the shape of what they save. No
// server imports, so the admin panels can use it.

import type { InquiryTriage } from "./triage";
import type { CallSummary } from "./calls";
import type { SavedThreadSummary } from "./ai/thread-summary";

// A skimmable shoot-day brief built from the questionnaire, the call and the
// messages (src/lib/ai/shoot-brief.ts).
export type ShootBrief = {
  headline: string;
  sections: { heading: string; bullets: string[] }[];
};

// The discovery-call guide fitted to one client: what to know going in, how
// to position, questions of their own, a note not to read aloud, and one
// opening line for each section of the guide (by section id).
export type CallGuideTailoring = {
  glance: string;
  angle: string;
  questions: string[];
  internal: string;
  openers: Record<string, string>;
};

// What the call summary suggests changing on the project. Applied only when
// the owner accepts each one.
export type CallUpdates = {
  guestCount?: number;
  eventDate?: string;
  venue?: string;
  package?: string;
};

// Every kind /api/admin/ai answers. The inquiry assessment, the shoot brief,
// the tailored call guide and the thread summary are saved on the project;
// the plan summary goes into the edit form and the call summary into the call
// panel, where the owner reviews them before saving.
export const AI_KINDS = [
  "triage",
  "shoot-brief",
  "plan-summary",
  "call-guide",
  "call-summary",
  "thread-summary",
] as const;

export type SavedAiResult<T> = {
  result: T;
  // When it was made (an ISO timestamp).
  at: string;
  // A fingerprint of what it was made from (the inquiry message, or what a
  // brief reads), so the page can tell when that has changed since.
  basis?: string;
};

// What a brief was written from, and how it says so: "the call, the
// questionnaire and your messages".
export type BriefSource = "call" | "questionnaire" | "messages";
const SOURCE_WORDS: Record<BriefSource, string> = {
  call: "the call",
  questionnaire: "the questionnaire",
  messages: "your messages",
};
// A brief as a project keeps it. One that doesn't say what it read is from
// before it read anything but the questionnaire.
export type SavedBrief = SavedAiResult<ShootBrief> & { read?: BriefSource[] };
export const briefSources = ({ read = ["questionnaire"] }: SavedBrief): string[] => read.map((source) => SOURCE_WORDS[source]);

// What a project holds (client_records.ai_results), keyed by kind. The
// thread summary is Julian's alone, and no prompt reads it
// (src/lib/ai/thread-summary.ts). The drafts are the text of the latest email
// drafts (DRAFTS_KEPT, oldest first), which an email is compared with when it
// goes (src/lib/ai/measure-sent.ts).
export type AiResults = {
  triage?: SavedAiResult<InquiryTriage>;
  "shoot-brief"?: SavedBrief;
  "call-guide"?: SavedAiResult<CallGuideTailoring>;
  "thread-summary"?: SavedThreadSummary;
  drafts?: SavedAiResult<string[]>;
};

// How many email drafts a project keeps.
export const DRAFTS_KEPT = 3;

// A call summary as the AI drafts it, for the owner to edit.
export type DraftedCallSummary = { summary: CallSummary; updates: CallUpdates };
export type SavedAiKind = keyof AiResults;
