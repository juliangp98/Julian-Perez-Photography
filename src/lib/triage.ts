// What an inquiry assessment looks like and how it reads, shared by the AI call
// (src/lib/ai/assess-inquiry.ts), the owner's inquiry email, and the admin
// triage panel. No server imports, so client components can use it.

import { STEER_MAX } from "@/lib/email/email-pipeline";
import { eventDay } from "@/lib/field-format";

export type TriageFit = "good" | "maybe" | "poor";
export type TriageUrgency = "high" | "medium" | "low";

export type InquiryTriage = {
  summary: string;
  fit: TriageFit;
  fitReason: string;
  urgency: TriageUrgency;
  urgencyReason: string;
  keyDetails: string[];
};

export const TRIAGE_FIT_LABEL: Record<TriageFit, string> = {
  good: "Good fit",
  maybe: "Possible fit",
  poor: "Likely not a fit",
};

export const TRIAGE_URGENCY_LABEL: Record<TriageUrgency, string> = {
  high: "High urgency",
  medium: "Medium urgency",
  low: "Low urgency",
};

// "Good fit, high urgency": the verdict on one line.
export function triageVerdict(t: Pick<InquiryTriage, "fit" | "urgency">): string {
  return `${TRIAGE_FIT_LABEL[t.fit]}, ${TRIAGE_URGENCY_LABEL[t.urgency].toLowerCase()}`;
}

// The project page with Compose open on the inquiry-reply template. The page
// steers the draft with the assessment saved on the project (triageSteer), so
// no client detail rides in the address. Triage writes no reply itself; the
// compose panel is the one place client email is drafted. `projectPath` is ""
// for a link on the project page itself, or an absolute project URL for an
// email. Every link to the reply is this one address, so an unsent reply
// comes back from any of them (src/components/admin/compose-draft.ts).
export function draftReplyHref(projectPath = ""): string {
  return `${projectPath}?compose=inquiry-reply#compose`;
}

// The steer an assessment gives the AI draft of the reply: its summary only.
// The key details can carry the budget or how they found Julian, and the
// draft reads the inquiry itself.
export function triageSteer(triage: InquiryTriage): string {
  return triage.summary.trim().slice(0, STEER_MAX);
}

// Words that say nothing of their own in a key detail, so "About 120 guests"
// is the "120 guests" a summary names.
const FILLER = new Set("a about an and approximately around at for in is of on roughly the with".split(" "));

// A text's words, in lower case, an amount without its commas.
const wordsOf = (text: string): string[] =>
  text.toLowerCase().replace(/(\d),(?=\d)/g, "$1").match(/[\p{L}\p{N}]+/gu) ?? [];

// The key details the owner's alert hasn't shown yet, each on one line. One is
// left out when all its words are in a single text of `shown` (a filled row
// with its label, the summary, a reason) or in a detail already kept, or when
// it's the day one of them is. Its own label and filler words don't count, so
// "Date: could move to the 16th" stays although the alert has the date; but a
// bare number says nothing without its label, so "Guests: 10" isn't told by
// the 10 in a date.
export function newKeyDetails(triage: Pick<InquiryTriage, "keyDetails">, shown: readonly (string | undefined)[]): string[] {
  const seen = shown.filter((text): text is string => !!text?.trim());
  const kept: string[] = [];
  for (const raw of triage.keyDetails) {
    const detail = raw.replace(/\s+/g, " ").replace(/^[-•*]\s*/, "").trim();
    const value = detail.replace(/^[\p{L}][\p{L} /'’-]{0,40}:\s+/u, "");
    const words = wordsOf(/\p{L}/u.test(value) ? value : detail).filter((w) => !FILLER.has(w));
    const day = eventDay(value);
    const told = [...seen, ...kept].some((text) => {
      const there = new Set(wordsOf(text));
      return words.every((w) => there.has(w)) || (!!day && eventDay(text) === day);
    });
    if (words.length && !told) kept.push(detail);
  }
  return kept;
}
