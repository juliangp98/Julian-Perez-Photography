// Turns the owner's sent emails into style examples for the drafter: long
// enough to show his voice, short enough to fit the prompt, and stripped of
// anything that identifies another client. Pure, so it can be tested alone.

const MAX_SAMPLES = 3;
// Three of these fit the draft's prompt budget (src/app/api/admin/draft-email/route.ts).
const MAX_CHARS = 400;
const MIN_CHARS = 120;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A sent email's text names each link by its words and puts the address
// after them (textOf in src/lib/rich-text.ts): "words (url)" inside a line,
// "words: url" on a line of its own. Those addresses go, so a sample reads
// "Here's your proposal." and never "[link]" where the words already say it.
// Any other address still becomes "[link]".
function withoutDerivedLinks(text: string): string {
  return text.replace(/ \(https?:\/\/\S*\)/g, "").replace(/:[ \t]+https?:\/\/\S+[ \t]*$/gm, "");
}

export function redactForStyle(text: string, names: string[] = []): string {
  let out = withoutDerivedLinks(text)
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
    .replace(/https?:\/\/\S+/g, "[link]")
    .replace(/(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g, "[phone]");
  for (const word of names.flatMap((n) => n.split(/\s+/)).filter((w) => w.length > 1)) {
    out = out.replace(new RegExp(`\\b${escape(word)}\\b`, "gi"), "[name]");
  }
  // The greeting names the client even when the record spells it differently.
  return out.replace(/^(Hi|Hello|Hey|Dear)\s+[^,\n]+,/im, "$1 [name],").trim();
}

export function pickVoiceSamples(rows: { bodyText: string; names: string[] }[]): string[] {
  return rows
    .filter((r) => r.bodyText.trim().length >= MIN_CHARS)
    .slice(0, MAX_SAMPLES)
    .map((r) => redactForStyle(r.bodyText, r.names).slice(0, MAX_CHARS));
}

// The first of the samples a request has room for: they are the one part it
// can go without, so the last goes first while `size`, the request's length
// with the ones kept, is over `max`.
export function samplesThatFit(samples: string[], size: (kept: string[]) => number, max: number): string[] {
  let kept = samples;
  while (kept.length && size(kept) > max) kept = kept.slice(0, -1);
  return kept;
}

// The prompt section, or nothing when there's no history yet.
export function voiceSection(samples: string[]): string[] {
  if (!samples.length) return [];
  return [
    "",
    "Emails Julian actually sent other clients recently. Match his voice from them: word choice, sentence length, warmth, how he opens and signs off. Take nothing else from them: no names, dates, prices, facts or offers.",
    ...samples.map((s, i) => `<example ${i + 1}>\n${s}\n</example>`),
  ];
}
