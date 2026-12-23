// Which sentences of a sent email are Julian's own. An email often starts
// from a template or an AI draft, and the drafter learns only from what he
// wrote himself, so the sent text is compared with what it could have
// started from and the sentences that are mostly his are kept. Pure, so it
// can be tested alone.

import { stripQuoted } from "@/lib/email/inbound";
import { givesWayIn, isDetailWord, withoutDerivedLinks } from "@/lib/ai/voice-samples";

// How many words in a row count as copied.
const RUN = 3;
// How much of a template or a draft must still be in an email for it to have
// started there, when the send doesn't say so (a copy sent from Gmail).
const STARTED_SHARE = 0.4;

export type Starts = {
  // The template Compose started from, when it did.
  template?: string;
  // Every template, for a copy sent from somewhere else.
  templates?: readonly string[];
  // The project's latest AI drafts, and whether Compose says one was used.
  drafts?: readonly string[];
  aiDrafted?: boolean;
  // Lines the site writes into any template (the questionnaire line, how to
  // pay), and the words its links read as ("your invoice").
  lines?: readonly string[];
  linkWords?: readonly string[];
};

export type OwnWords = {
  // His sentences, or the whole email when all of them are his. Empty when
  // none is, and when the email mentions a password or a code.
  ownText: string;
  // How much of the closest AI draft is still there, as a whole percent. Only
  // when one was used.
  keptShare?: number;
};

// `gap` says a blank the template leaves to fill in stands beside the word.
type Word = { folded: string; detail: boolean; gap: boolean };

// A template's brackets, as text: one kept with only the brackets taken off
// ("[Optional: tag me if you post them.]") is still the template's sentence.
const bracketed = (template: string) =>
  [...template.matchAll(/\[([^\]\n]+)\]/g)].map((m) => m[1].replace(/^Optional:\s*/i, ""));

const fold = (s: string) => s.normalize("NFC").replace(/[‘’]/g, "'").toLowerCase();

// The words of a text, without links, tokens, markers or brackets. A detail
// (a name, a date, a number) is what a template leaves to fill in, so it
// never counts for or against a sentence.
function wordsIn(text: string): Word[] {
  const plain = withoutDerivedLinks(text)
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\{\{[^}]*\}\}|\[\[[^\]]*\]\]|\[[^\]]*\]/g, " \u0000 ");
  const out: Word[] = [];
  for (const m of plain.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu)) {
    const before = plain.slice(Math.max(0, m.index - 40), m.index).trimEnd();
    out.push({
      folded: fold(m[0]),
      detail: isDetailWord(m[0], { opens: !before || /[.!?:\n\u0000]$/.test(before) }),
      gap: before.endsWith("\u0000") || /^[^\p{L}\p{N}]*\u0000/u.test(plain.slice(m.index + m[0].length, m.index + m[0].length + 40)),
    });
  }
  return out;
}

// Every run of RUN words, and the pairs beside a blank, whose third word is
// whatever filled it.
function runsOf(words: readonly Word[]): Set<string> {
  const runs = new Set<string>();
  for (let i = 0; i + 1 < words.length; i++) {
    if (words[i].gap || words[i + 1].gap) runs.add(`${words[i].folded} ${words[i + 1].folded}`);
  }
  for (let i = 0; i + RUN <= words.length; i++) runs.add(words.slice(i, i + RUN).map((w) => w.folded).join(" "));
  return runs;
}

// The words of `words` that also stand in `runs`, by their place.
function copiedIn(words: readonly Word[], runs: ReadonlySet<string>): Set<number> {
  const copied = new Set<number>();
  for (const size of [RUN - 1, RUN]) {
    for (let i = 0; i + size <= words.length; i++) {
      if (!runs.has(words.slice(i, i + size).map((w) => w.folded).join(" "))) continue;
      for (let j = i; j < i + size; j++) copied.add(j);
    }
  }
  return copied;
}

// How much of `words` also stands in `runs`, from 0 to 1.
function copiedShare(words: readonly Word[], runs: ReadonlySet<string>): number {
  const copied = copiedIn(words, runs);
  const counted = words.flatMap((w, i) => (w.detail ? [] : [i]));
  return counted.length ? counted.filter((i) => copied.has(i)).length / counted.length : 0;
}

const GREETING = /^(hi|hey|hello|dear|good (morning|afternoon|evening))\b[^.?]{0,80}$/i;
const CLOSER = /^(thanks|thank you|many thanks|best|warmly|cheers|talk soon|see you soon|sincerely|all the best)\b[^.?]{0,30}$/i;
const NAME = /^julian(\s+\p{L}+)?[.!]?$/iu;
// A line that is only a named link: "Your gallery: https://…", or as Gmail
// copies it, "Your gallery (https://…)".
const LINK_LINE = /^[^.!?]{1,80}(?::[ \t]+https?:\/\/\S+|[ \t]\(https?:\/\/\S+\))$/;
const ADDRESS = /\(?https?:\/\/\S+/g;

// A mail app wraps a long line, so a line that ran on joins the next. An
// address says nothing of how long a line was: it's left out of the count,
// and a line that ends with one ended there.
function unwrapped(text: string): string[] {
  const out: string[] = [];
  let ran = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (ran && line && !/^[-•*]\s/.test(line)) out[out.length - 1] += ` ${line}`;
    else out.push(line);
    ran = line.replace(ADDRESS, "").trim().length >= 60 && !/(?:[.!?:]|https?:\/\/\S+)$/.test(line);
  }
  return out;
}

// The new text of an email: without what it quotes, wherever the quote is.
export function withoutQuotes(text: string): string {
  const lines = (stripQuoted(text) || text).split("\n");
  return lines.filter((l) => !/^\s*>/.test(l) && !/^On .{5,200}wrote:\s*$/.test(l.trim())).join("\n").trim();
}

export function ownWords(sent: string, starts: Starts = {}): OwnWords {
  // Gmail writes a link as "words <url>", and wraps the address onto a line of
  // its own: it goes back to its words, as the site writes it.
  const whole = withoutQuotes(sent)
    .replace(/<(https?:\/\/[^>\s]+)>/g, "($1)")
    .replace(/[ \t]*\n[ \t]*(?=\(https?:\/\/)/g, " ");
  const text = unwrapped(whole).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  // The words of the site's own links stand where a template has a blank.
  const linkWords = (starts.linkWords ?? []).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const siteLink = linkWords.length ? new RegExp(`\\b(?:${linkWords.join("|")}) \\(https?:\\/\\/\\S*\\)`, "gi") : null;
  const sentWords = wordsIn(text);
  const sentRuns = runsOf(sentWords);
  const shareOf = (start: string) => copiedShare(wordsIn(start), sentRuns);

  const drafts = (starts.drafts ?? []).map((d) => ({ text: d, share: shareOf(d) }));
  const closest = Math.max(0, ...drafts.map((d) => d.share));
  const draftUsed = drafts.length > 0 && (!!starts.aiDrafted || closest >= STARTED_SHARE);
  const keptShare = draftUsed ? Math.round(closest * 100) : undefined;

  const from = [
    ...(starts.template ? [starts.template] : []),
    ...(starts.templates ?? []).filter((t) => shareOf(t) >= STARTED_SHARE),
    ...drafts.filter((d) => starts.aiDrafted || d.share >= STARTED_SHARE).map((d) => d.text),
  ];
  // Marked an AI draft whose text wasn't kept: nothing says which words are
  // his, so none count. Nor do any of an email that lets someone in.
  if ((starts.aiDrafted && !drafts.length) || givesWayIn(text)) {
    return { ownText: "", ...(keptShare === undefined ? {} : { keptShare }) };
  }
  if (!from.length) return { ownText: text, ...(keptShare === undefined ? {} : { keptShare }) };

  const known = [...from, ...from.flatMap(bracketed), ...(starts.lines ?? [])].map(wordsIn);
  const runs = new Set(known.flatMap((w) => [...runsOf(w)]));
  const joined = known.map((w) => ` ${w.map((x) => x.folded).join(" ")} `);
  const his = (sentence: string) => {
    const words = wordsIn(siteLink ? sentence.replace(siteLink, "[link]") : sentence);
    const plain = words.filter((w) => !w.detail).length;
    // Too little beside its details to be more than a blank filled in.
    if (plain < RUN && plain < words.length) return false;
    if (words.length < RUN) return !!plain && !joined.some((k) => k.includes(` ${words.map((w) => w.folded).join(" ")} `));
    return copiedShare(words, runs) < 0.5;
  };

  const lines = text.split("\n");
  let first = lines.findIndex(Boolean);
  if (first >= 0 && GREETING.test(lines[first])) first++;
  let end = lines.length;
  while (end > first && (!lines[end - 1] || NAME.test(lines[end - 1]) || CLOSER.test(lines[end - 1]))) end--;

  let all = true;
  const kept: string[] = [];
  for (const paragraph of lines.slice(Math.max(first, 0), end).join("\n").split(/\n{2,}/)) {
    const ownLines = paragraph
      .split("\n")
      // A list or a link on its own line is the site's, not a sentence.
      .filter((l) => l && !/^[-•*]\s/.test(l) && !LINK_LINE.test(l))
      .map((l) => {
        // An address alone has no words.
        const sentences = l.split(/(?<=[.!?])\s+/).filter((x) => wordsIn(x).length);
        const own = sentences.filter(his);
        if (own.length < sentences.length) all = false;
        return own.join(" ");
      })
      .filter(Boolean);
    if (ownLines.length) kept.push(ownLines.join("\n"));
  }
  return {
    ownText: all && kept.length ? text : kept.join("\n\n"),
    ...(keptShare === undefined ? {} : { keptShare }),
  };
}
