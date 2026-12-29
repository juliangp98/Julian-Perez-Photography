// What to look at in a journal post drafted from a project before it's posted: a
// name nobody ticked, one that stands in the words he ticked among them, a street
// address, a price, the day, a phone number or an email, a child's age or school,
// a word about the kids where they're to be kept out, and a stretch of the
// couple's own words. It points things out and changes nothing: "Grace" may be a
// name or a word. A child's name that's only in his own lines, it can't know.
// Pure.

import { eventDay } from "./field-format";
import type { PostFlag } from "./journal-words";
import { namesAmount } from "./money";
import { streetAddresses } from "./place-name";

export type PostToCheck = { title: string; excerpt: string; body: string; tags: readonly string[] };

export type CheckFor = {
  // Names no one said yes to, or that weren't ticked, and anyone else's an
  // answer gave.
  names: readonly string[];
  // The words he ticked, whose names count too, but for `using`: the first
  // names, the places and the vendors he ticked to use, and the town he typed.
  words: readonly string[];
  using: readonly string[];
  addresses: readonly string[];
  // The days the draft wasn't told.
  days: readonly string[];
  // "out" when the post is to leave the kids alone, "shown" when it may speak of
  // them without a name, an age or a school.
  kids: "out" | "shown" | "none";
  // Their words that were ticked.
  theirs: readonly string[];
};

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const unique = (words: Iterable<string>) => [...new Set([...words].map((w) => w.replace(/\s+/g, " ").trim()).filter(Boolean))];

// A model writes a space that doesn't break, a hyphen that doesn't and curly
// apostrophes, and people type none of them. Both sides are read with the plain
// ones.
const plain = (text: string) =>
  text
    .normalize("NFC")
    .replace(/[\u00a0\u2007\u2009\u200a\u202f]/g, " ")
    .replace(/[\u2010\u2011\u2012]/g, "-")
    .replace(/[\u2018\u2019\u02bc]/g, "'");

// ── Names ──

// Words that take a capital and are no one's name, wherever they stand.
const NEVER_A_NAME = new Set(
  (
    "i i'm i'd i'll i've january february march april june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec " +
    "monday tuesday wednesday thursday friday saturday sunday spring summer fall autumn winter christmas easter thanksgiving halloween " +
    "mom mum mommy mama dad daddy papa mother father parents grandma grandpa grandmother grandfather grandparents nana aunt auntie uncle cousin cousins brother sister brothers sisters " +
    "mr mrs ms miss dr dj ok tv dc va md dmv ps am pm tbd tba vip vips linkedin instagram facebook sweet usa us english spanish hebrew french italian catholic jewish hindu muslim christian"
  ).split(" "),
);
// Words that start a sentence and are no one's name.
const STARTS = new Set(
  (
    "a an the and but or so if as at by for from in into of off on onto out over to up with without about after again all almost along also always am any anyone anything are around away back be because been before being best big both bring but call can can't come could day did do does don't done down each early either else end enough even ever every everyone everything few final finally first flower friends fun get getting give go going golden good got great guests had half happy has have haven't having he he's hello her here here's hers hi him his home hope how i if important in inside instead is isn't it it's its just keep kids last late later leaves let let's light like little long look looking lots love loved low made make many married max maybe me met more morning most much music must my near need never new next nice night no none not nothing now off old on once one only open other others our outside over own people photos pictures place plan plans please portraits possibly pretty quick quiet quietly rain really rings right same say see set she she's should short side simple since small snacks so some someone something sometimes soon sparklers special start still sunset sure take tell thank thanks that that's the their them then there there's these they they're they'll they've thing things think this those three through time today together tomorrow tonight too two under until up very vows want was wasn't we we'd we'll we're we've wedding weddings welcome well went were what what's when where which while who who's why will wish without won't would yes yesterday yet you you'd you'll you're you've your yours " +
    "age ages baby babies boy boys girl girls child children son sons daughter daughters twins twin year years month months week weeks university college school high ceremony reception dinner dancing dance dances toast toasts candids candid couple couples family families bride groom brides grooms partner engagement engaged session sessions photo photography " +
    // How a question starts.
    "describe walk talk picture imagine share name list pick choose think besides beyond aside apart during between across among through whose whom may might shall were aren't doesn't didn't hasn't hadn't shouldn't couldn't who'll who'd what'd what'll where'd how's how'd they'd given based compared afterwards due style camera-shy"
  ).split(" "),
);
const isName = (word: string) => word.length > 1 && !NEVER_A_NAME.has(word.toLowerCase());
// At the start of a sentence, where any word has a capital.
const mayBeName = (word: string) => isName(word) && !STARTS.has(word.toLowerCase()) && !/(?:ing|ed|ly|tion|ness)$/i.test(word);

type Word = { text: string; capital: boolean; starts: boolean };
function wordsOf(text: string): Word[] {
  const said = plain(text);
  let last = 0;
  return [...said.matchAll(/\p{L}[\p{L}'-]*/gu)].map((m) => {
    // What stands between the word before and this one.
    const between = said.slice(last, m.index);
    const starts = !last || /\n|[.!?\u2026"\u201c\u201d(\u2022*]\s*$/.test(between);
    last = m.index + m[0].length;
    return { text: m[0].replace(/'s?$/i, ""), capital: /^\p{Lu}/u.test(m[0]), starts };
  });
}

// A name typed in small letters right after a word for a child: "our two kids,
// leo and mia".
const AFTER_CHILD =
  /\b(?:kids?|child(?:ren)?|sons?|daughters?|bab(?:y|ies)|brothers?|sisters?|siblings?|twins?|named|called|name(?:s)? (?:is|are))\b[,:]?\s+(\p{Ll}[\p{L}'-]+)(?:(?:\s*,\s*|\s+and\s+|\s*&\s*)(\p{Ll}[\p{L}'-]+))?/gu;
const capital = (word: string) => word.charAt(0).toLocaleUpperCase() + word.slice(1);

// The names a text holds, as far as its capitals tell: every word with one
// inside a sentence, and one that starts a sentence unless it's a word that
// often does.
export function namesIn(text: string): string[] {
  const small = [...plain(text).matchAll(AFTER_CHILD)].flatMap((m) => [m[1], m[2]].filter((w) => w && mayBeName(w)).map(capital));
  return unique([...wordsOf(text).filter((w) => w.capital && (w.starts ? mayBeName(w.text) : isName(w.text))).map((w) => w.text), ...small]);
}

// A name with its capital, wherever it stands: "grace" is a word, "Grace" may be
// one. One typed all in small letters or capitals is looked for both ways.
const asWritten = (name: string) => name.charAt(0).toLocaleUpperCase() + name.slice(1).toLocaleLowerCase();
function namesFound(text: string, names: readonly string[]): string[] {
  return unique(
    names.flatMap((name) =>
      unique([plain(name), asWritten(plain(name))])
        .filter((n) => /^\p{Lu}/u.test(n) && n.length > 1)
        .flatMap((n) => text.match(new RegExp(`(?<![\\p{L}\\d])${escaped(n)}(?![\\p{L}\\d])`, "u"))?.[0] ?? []),
    ),
  );
}

// The names in a draft that came from the words he ticked: any those words hold,
// and any the draft gives a capital inside a sentence that they have in small
// letters. Never one he ticked to use.
function namesFrom(post: PostToCheck, { words, using }: CheckFor): string[] {
  const used = new Set(using.flatMap((text) => wordsOf(text).map((w) => w.text.toLowerCase())));
  const said = words.join("\n");
  const there = new Set(wordsOf(said).map((w) => w.text.toLowerCase()));
  const drafted = wordsOf([post.excerpt, post.body].join("\n")).filter((w) => w.capital && !w.starts && mayBeName(w.text) && there.has(w.text.toLowerCase()));
  return [...namesIn(said), ...drafted.map((w) => w.text)].filter((name) => !used.has(name.toLowerCase()));
}

// ── The day ──

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ONES = ["", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth"];
const inWords = (date: number) =>
  date < 20 ? ONES[date] : date % 10 ? `${date < 30 ? "twenty" : "thirty"}[- ]${ONES[date % 10]}` : date === 20 ? "twentieth" : "thirtieth";

// Every way the day is usually written: "June 6", "June the 6th", "the sixth of
// June", "6/6", the stored form.
function dayFound(text: string, day: string): string[] {
  const m = eventDay(day).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return [];
  const [month, date] = [Number(m[2]), Number(m[3])];
  const name = `(?:${MONTHS[month - 1]}|${MONTHS[month - 1].slice(0, 3)}\\.?${month === 9 ? "|Sept\\.?" : ""})`;
  const nth = `(?:${date}(?:st|nd|rd|th)?(?!\\d)|${inWords(date)}\\b)`;
  const written = new RegExp(
    `\\b${name} (?:the )?${nth}|(?<![\\d-])\\b${nth}(?: of)? ${name}\\b|(?<![\\d/])0?${month}/0?${date}(?![\\d])|${m[1]}-${m[2]}-${m[3]}`,
    "gi",
  );
  return unique(text.match(written) ?? []);
}

// ── The rest ──

const KIDS =
  /\b(?:kid(?:do)?s?|child(?:ren)?|(?:grand|step|god)?(?:sons?|daughters?)|(?:grand|step|god)(?:kids?|child(?:ren)?)|bab(?:y|ies)|toddlers?|newborns?|infants?|little ones?|(?:little |flower )?(?:boys?|girls?)|nieces?|nephews?|siblings?|twins?|triplets|teens?|teenagers?|ring[- ]bearers?)\b/gi;
const NUMBER = "(?:\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)";
const AGE = new RegExp(`\\b${NUMBER}[- ](?:year|month|week|day)s?[- ]olds?\\b|\\b(?:turn(?:s|ed|ing)|aged?) ${NUMBER}\\b`, "gi");
const SCHOOL = /\b(?:\p{Lu}[\p{L}'.-]+ ){1,4}(?:Elementary|Middle School|High School|Preschool|Daycare|Academy|Hospital|Medical Center|Birth Center)\b/gu;
const REACH = /[\w.+-]+@[\w-]+\.[\w.-]+|(?<![\w@])@[A-Za-z0-9_.]{3,30}|(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]?\d{4}/g;

// How many words in a row are more than a turn of phrase two people share.
const IN_A_ROW = 7;
const bare = (text: string) => plain(text).toLowerCase().replace(/'/g, "").match(/[\p{L}\d]+/gu) ?? [];

// The first stretch of each of their texts that the draft repeats word for word.
function repeated(text: string, theirs: readonly string[]): string[] {
  const drafted = bare(text);
  const runs = new Set(drafted.slice(0, Math.max(0, drafted.length - IN_A_ROW + 1)).map((_, i) => drafted.slice(i, i + IN_A_ROW).join(" ")));
  return unique(
    theirs.flatMap((said) => {
      const words = bare(said);
      const at = words.findIndex((_, i) => i + IN_A_ROW <= words.length && runs.has(words.slice(i, i + IN_A_ROW).join(" ")));
      return at < 0 ? [] : [words.slice(at, at + IN_A_ROW).join(" ")];
    }),
  );
}

export function checkPost(post: PostToCheck, look: CheckFor): PostFlag[] {
  const text = plain([post.title, post.excerpt, post.body, post.tags.join(", ")].join("\n"));
  const flag = (says: string, found: readonly string[]): PostFlag[] => (found.length ? [{ says, found: unique(found) }] : []);
  // Its sentences that name an amount, for one that reads like a price.
  const priced = text.split(/(?<=[.!?])\s+|\n+/).filter(namesAmount);
  const ages = text.match(AGE) ?? [];
  return [
    ...flag("it uses a name", namesFound(text, [...look.names, ...namesFrom(post, look)])),
    ...flag("it gives an address", streetAddresses(text, look.addresses)),
    ...flag("it names a price", priced),
    ...flag("it gives the day", look.days.flatMap((day) => dayFound(text, day))),
    ...flag("it says how to reach someone", text.match(REACH) ?? []),
    ...(look.kids === "out" ? flag("it mentions the kids", [...(text.match(KIDS) ?? []).map((w) => w.toLowerCase()), ...ages]) : []),
    ...(look.kids === "shown" ? flag("it gives a child's age", ages) : []),
    ...flag("it names a school or a hospital", text.match(SCHOOL) ?? []),
    ...flag("it repeats their own words", repeated(text, look.theirs)),
  ];
}
