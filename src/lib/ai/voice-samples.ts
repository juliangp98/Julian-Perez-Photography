// Turns emails Julian wrote into style examples for the drafter: the ones
// closest in kind first, long enough to show how he opens and closes, short
// enough to fit the prompt, and with nothing in them that identifies another
// client or states a fact. Pure, so it can be tested alone.

import { voiceKindOf, type VoiceKind } from "@/lib/ai/voice-kinds";

const MAX_SAMPLES = 3;
// Three of these fit the draft's prompt budget (src/app/api/admin/draft-email/route.ts).
const HEAD_CHARS = 280;
const TAIL_CHARS = 120;
export const MIN_OWN_CHARS = 120;
// The longest email the Content page's form takes.
export const PASTED_MAX = 10_000;

// A sent email's text names each link by its words and puts the address
// after them (textOf in src/lib/rich-text.ts): "words (url)" inside a line,
// "words: url" on a line of its own. Those addresses go, so a sample reads
// "Here's your proposal." and never "[link]" where the words already say it.
// Any other address still becomes "[link]".
export function withoutDerivedLinks(text: string): string {
  return text.replace(/ \(https?:\/\/\S*\)/g, "").replace(/:[ \t]+https?:\/\/\S+[ \t]*$/gm, "");
}

// Months and weekdays, however they're typed. The short and the ambiguous ones
// ("may", "march", "sun") are a date only with a capital.
const LOWER_DATES =
  /^(january|february|april|june|july|august|september|october|november|december|(mon|tues|wednes|thurs|fri|satur|sun)day)s?$/;
const MONTHS_AND_DAYS =
  /^(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?|mon(day)?|tues?(day)?|wed(nesday)?|thu(rs?)?(day)?|fri(day)?|sat(urday)?|sun(day)?)s?$/i;

// Capitalised words that are never a name, wherever they stand.
const PLAIN = new Set("i i'm i'll i've i'd ok am pm ps p s pdf raw faq rsvp julian".split(" "));

// Words an email's sentences commonly open with. Any other capitalised word
// reads as a name, so an unusual opener becomes "[name]" rather than a name
// slipping through.
const OPENERS = new Set(
  `a about absolutely after again all almost also although always amazing an and another any anything anytime apologies are
  as at attached awesome based because before below best between both but by can cheers come congrats congratulations could
  business currently definitely depending did do does don't during each either enjoy even every everything excited feel finally first
  for fortunately from getting give given glad go going good guest got great had happy has have haven't having hello here
  here's hey hi hope hopefully hoping how however i if in instead is isn't it it's its just keep kindly last later
  let let's like likewise long look looking looks lovely make many maybe meanwhile more most much my nice no none
  normally not nothing now of on once one only or other otherwise our out over overall perfect please quick quickly questionnaire
  really regarding right same seasonal see seems send sent since so some someone something soon sorry sounds still such sure
  take talk thank thanks that that's the their then there there's these they they're things this those though through
  to today together tomorrow tonight too totally typically understood unfortunately until up usually very wait want
  was we we'd we'll we're we've well were what what's whatever when whenever where whether which while who why will
  wishing with within without won't wonderful would wow yes yesterday yet you you'll you're you've your`
    .split(/\s+/)
    .concat(
      `able add am ahead bring check easy everybody everyone five four full half he honestly it'll love loved might more must new next nobody
      old plan plenty plus pretty see she should super that'll there'll they'll they've three two use watch wear what'll who's`.split(/\s+/),
    ),
);

// A word as it's compared: one kind of apostrophe, no case, no accents.
const fold = (w: string) => w.normalize("NFD").replace(/\p{M}/gu, "").replace(/[‘’]/g, "'").toLowerCase();

// Whether a word is a detail of one booking, not of how he writes: anything
// with a digit, a month or a weekday, and any capitalised word but a common
// opener where a sentence begins (`opens`).
export function isDetailWord(word: string, { opens }: { opens: boolean }): boolean {
  if (/\p{N}/u.test(word) || LOWER_DATES.test(word)) return true;
  if (!/^\p{Lu}/u.test(word)) return false;
  const folded = fold(word);
  if (MONTHS_AND_DAYS.test(folded)) return true;
  // Written in capitals for emphasis ("THANK YOU"), it isn't a name either.
  const shouted = word.length > 1 && word === word.toUpperCase();
  return !PLAIN.has(folded) && !((opens || shouted) && OPENERS.has(folded));
}

// What gives a way in: a password, a code, a key or a username. "Dress code"
// is about clothes, and "pin" alone is what a boutonniere needs.
const WAY_IN =
  /\b(?:pass[ -]?(?:words?|codes?|phrases?|keys?)|pass(?=[ \t]*[:=])|pwd?|pins?(?=[ \t]*(?:codes?\b|numbers?\b|is\b|[:=-]))|(?<!\bdress[ -])codes?|(?:access|entry|secret|key)[ -]?(?:keys?|words?)|user[ -]?names?|credentials|contraseñas?|log[ -]?ins?(?=[ \t]*(?:is\b|are\b|details\b|info|[:=]))|logins?)\b/i;

// Whether a text mentions one. No rule can tell a password from any other
// word, or say where in an email it stands, so an email that mentions one
// teaches the drafter nothing (ownWords, exampleOf).
export const givesWayIn = (text: string) => WAY_IN.test(text) || /\bPIN\b/.test(text);

// The text with every name as "[name]" and every date, time, price or number
// as "[detail]". `names` are the ones on the project's record, which are
// taken out in any case, even where they read as a common word ("Hope, how
// are you?"), though never where they are one ("Hope you're well"). Running it
// again changes nothing.
export function redactForStyle(text: string, names: string[] = []): string {
  const greeted = whoIsGreeted(text);
  const onFile = new Set(
    [...names, ...(greeted.length <= 5 ? greeted : [])]
      .flatMap((n) => n.split(/[\s-]+/))
      .map(fold)
      .filter((w) => /^\p{L}[\p{L}']+$/u.test(w) && w !== "julian" && !JOINING.has(w)),
  );
  // The name on file a word is or holds: with an ending ("avery'll", "the
  // smiths"), or run together with others ("averyandsam").
  const named = (word: string) => {
    if (onFile.has(word)) return word;
    if (onFile.has(word.replace(/s$/, ""))) return word.replace(/s$/, "");
    return word.length >= 10 ? [...onFile].find((n) => n.length >= 5 && word.includes(n)) : undefined;
  };
  const masked = withoutDerivedLinks(text.normalize("NFC"))
    .replace(/[ \t]*<(?:https?:|mailto:)[^>\s]*>/g, "")
    .replace(/\[(?:image|cid):[^\]]*\]/gi, "")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
    // A social handle, or a hashtag.
    .replace(/(?<![\p{L}\p{N}_@#])[@#][\p{L}\p{N}_.]*[\p{L}\p{N}_]/gu, "[name]")
    // Any "word.word", not a list of endings: a couple's own site can have any.
    .replace(/https?:\/\/\S+|(?<![\p{L}\p{N}_.])(?:[\p{L}\p{N}_-]+\.)+\p{Ll}{2,}(?![\p{L}\p{N}_-])(?:\/\S*)?/gu, "[link]")
    .replace(/(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g, "[phone]")
    .replace(GREETED, (whole, hello: string) => (greeted.length ? `${hello}[name]` : whole));
  // Where a sentence, a list item or an aside begins.
  const OPENING = /(?:[.!?:\n•*\u2013\u2014-]|\p{Extended_Pictographic}\uFE0F?)["'“(\s]*$/u;
  const redacted = masked.replace(
    // The markers stay as they are; what any other bracket holds is read.
    /\[(?:name|detail|link|email|phone)\]|[$£€]?\p{N}[\p{N}\p{L}.,:/'’%-]*(?<![.,:])|\p{L}[\p{L}\p{N}'’]*/gu,
    (word, at: number) => {
      if (word.startsWith("[")) return word;
      if (/\p{N}/u.test(word)) return "[detail]";
      const before = masked.slice(Math.max(0, at - 40), at);
      const opens = !before.trimEnd() || OPENING.test(before);
      const bare = word.replace(/['’](?:s|ll|d|re|ve)$/i, "");
      const possessive = word.slice(bare.length);
      const folded = fold(bare);
      const name = named(folded);
      if (name && !(OPENERS.has(name) && readsAsAWord(bare, opens, masked.slice(at + word.length, at + word.length + 20)))) {
        return `[name]${possessive}`;
      }
      if (!isDetailWord(word, { opens }) || !isDetailWord(bare, { opens })) return word;
      return MONTHS_AND_DAYS.test(folded) ? "[detail]" : `[name]${possessive}`;
    },
  );
  return redacted
    // His own surname, as he signs.
    .replace(/\bJulian \[name\]/g, "Julian")
    .replace(/\[name\](?:(?:[ \t]+|[ \t]*&[ \t]*|[ \t]*-[ \t]*)\[name\])+/g, "[name]")
    .replace(/\[detail\](?:(?:[ \t]*,?[ \t]*(?:(?:at|of|to|and|the|from)[ \t]+)?|[ \t]*[-–][ \t]*)\[detail\])+(?:[ \t]?[ap]m\b)?/gi, "[detail]")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Who a greeting names: up to a comma, "!", a dash or the end of the line,
// or the one word after it where the sentence runs on.
const GREETED =
  /^((?:Hi|Hello|Hey|Dear|Good (?:morning|afternoon|evening))[ \t]+)([^,\n!.?\u2013\u2014]{1,40}(?=[,!]|[ \t]*$|[ \t]+[\u2013\u2014])|\p{L}[\p{L}'’]*)/imu;
const EVERYONE = new Set("folks friends guys ladies team y'all".split(" "));
// Words between names, and never one.
const JOINING = new Set("and the of or with".split(" "));

// The words of the greeting that name someone, on file or not. None when it
// greets nobody by name ("Hi there", "Hey you two").
function whoIsGreeted(text: string): string[] {
  const who: string[] = GREETED.exec(text)?.[2].match(/\p{L}[\p{L}'’-]*/gu) ?? [];
  const common = (w: string) => OPENERS.has(fold(w)) || EVERYONE.has(fold(w));
  return !who.length || common(who[0]) ? [] : who.filter((w) => !common(w));
}

// Whether a name on file that is also a common word stands as the word here:
// in lower case, or, for the two that open his sentences most, before what
// such a sentence goes on with ("Hope you're well", "Will that work?").
const GOES_ON: Record<string, RegExp> = {
  hope: /^ (you|your|you're|you've|you'll|that|all|this|to|it|it's|we|we'll|the|i|i'll|everyone|everything|there|there's|things)\b/,
  will: /^ (you|your|we|it|that|this|these|they|there|the|be|do|send|get|have|i|he|she|any|anyone|everyone)\b/,
};
function readsAsAWord(word: string, opens: boolean, next: string): boolean {
  if (!/^\p{Lu}/u.test(word)) return true;
  return opens && !!GOES_ON[fold(word)]?.test(next.replace(/[‘’]/g, "'"));
}

const count = (text: string, words: RegExp) => (text.match(words) ?? []).length;

// Whether a text reads as English, by its smallest words. The site's emails
// are in English, so one in Spanish is no example for them.
export function readsAsEnglish(text: string): boolean {
  const spanish = count(text, /(?<!\p{L})(que|los|las|para|con|una|por|está|muchas|gracias|del|más|usted|ustedes)(?!\p{L})/giu);
  return spanish <= count(text, /(?<!\p{L})(the|and|you|to|for|is|your|of|with|have|it)(?!\p{L})/giu);
}

// An email Julian wrote: his own sentences from one he sent, or one he
// added himself, which is stored redacted. `names` are those on its project.
export type VoiceRow = {
  id: string;
  source: "sent" | "added";
  text: string;
  names: string[];
  template?: string;
  kind?: VoiceKind;
  // When it went, or was added.
  at?: string;
};

// An email as an example: with its names and details out. Null when what is
// left, not counting what marks a word taken out, is too short to learn from
// or isn't in English, and when it mentions a password or a code.
export function exampleOf({ text, names }: Pick<VoiceRow, "text" | "names">): string | null {
  if (givesWayIn(text)) return null;
  const example = redactForStyle(text, names);
  const left = example.replace(/\[(?:name|detail|link|email|phone)\]/g, "").replace(/\s+/g, " ").trim();
  return left.length >= MIN_OWN_CHARS && readsAsEnglish(left) ? example : null;
}

// How an example shows in the prompt: its opening and its close, with "…"
// where something was left out. Each is cut at a sentence when one ends near
// enough, else between words.
export function shortened(text: string, head = HEAD_CHARS, tail = TAIL_CHARS): string {
  if (text.length <= head + tail) return text;
  const opening = text.slice(0, head - 2);
  const stop = Math.max(...[...opening.matchAll(/[.!?](?=\s)/g)].map((m) => m.index + 1), 0);
  const start = stop >= head / 2 ? opening.slice(0, stop) : opening.replace(/\s+\S*$/, "");
  const closing = tail ? text.slice(-(tail - 1)) : "";
  const next = /[.!?]\s+(?=\S)/.exec(closing);
  const end = next && next.index <= tail * 0.7 ? closing.slice(next.index + next[0].length) : closing.replace(/^\S*\s+/, "");
  return end ? `${start} …\n${end}` : `${start} …`;
}

// The examples for one draft, from rows newest first: emails that started
// from the same template, then ones of the same kind, then his newest others.
export function pickVoiceSamples(rows: readonly VoiceRow[], templateId?: string): string[] {
  const kind = voiceKindOf(templateId);
  const rank = (r: VoiceRow) => {
    if (templateId && r.template === templateId) return 0;
    return kind && (r.kind ?? voiceKindOf(r.template)) === kind ? 1 : 2;
  };
  return rows
    .map((r) => ({ rank: rank(r), example: exampleOf(r) }))
    .filter((r): r is { rank: number; example: string } => r.example !== null)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, MAX_SAMPLES)
    .map((r) => shortened(r.example));
}

// What a draft's request carries besides what it can't go without: the
// examples, and the portfolio pages past the client's own service's.
export type RequestExtras = { samples: string[]; morePages: boolean };

// The extras a request goes with, so that its `size` comes to at most `max`:
// all of them when they fit. Otherwise it gives up the third example, then the
// second, then the extra pages, then shortens the last example, and at the
// end goes without one.
export function fitExtras(samples: readonly string[], size: (extras: RequestExtras) => number, max: number): RequestExtras {
  const [first] = samples;
  const steps: RequestExtras[] = [
    ...samples.map((_, i) => ({ samples: samples.slice(0, samples.length - i), morePages: true })),
    ...(first
      ? [
          { samples: [first], morePages: false },
          { samples: [shortened(first, HEAD_CHARS / 2, TAIL_CHARS / 2)], morePages: false },
        ]
      : [{ samples: [], morePages: true }]),
  ];
  return steps.find((extras) => size(extras) <= max) ?? { samples: [], morePages: false };
}

// The prompt section, or nothing when there's no history yet.
export function voiceSection(samples: string[]): string[] {
  if (!samples.length) return [];
  return [
    "",
    "Emails Julian actually sent other clients, closest in kind first. Match his voice from them: word choice, sentence length, warmth, how he opens and signs off. Take nothing else from them: no names, dates, prices, facts or offers. [name] and [detail] mark what was removed: never copy a bracket from an example, and never fill one in.",
    ...samples.map((s, i) => `<example ${i + 1}>\n${s}\n</example>`),
  ];
}
