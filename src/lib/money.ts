// Amounts of money: the only parse of one Julian types and the only words
// for one the site shows. An amount is held as whole cents, 1 to
// 100,000,000 ($1,000,000), the range the bookings table's checks take. The
// form reads parseDollars for its error, and the route for the value it
// saves. Pure.

// The largest amount the site takes, in cents.
export const CENTS_MAX = 100_000_000;

export const AMOUNT_REFUSAL = {
  format: "Enter an amount like $1,400 or $1,400.50.",
  large: "That's over $1,000,000. Check the amount.",
} as const;

export type ParsedDollars =
  // The amount in cents, or null for an empty box.
  | { cents: number | null; error?: undefined }
  // Why it's refused, in the words to show.
  | { cents?: undefined; error: string };

// An amount as typed: "$1,400", "1400", "$ 1,400" or "1,400.50", the dollar
// sign and the thousands' commas optional. Commas out of place, more than
// two decimals, a minus, a word and an amount of nothing are refused.
export function parseDollars(text: string): ParsedDollars {
  const typed = text.trim();
  if (!typed) return { cents: null };
  const m = typed.replace(/^\$\s*/, "").match(/^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/);
  if (!m) return { error: AMOUNT_REFUSAL.format };
  const dollars = m[1].replace(/,/g, "").replace(/^0+(?=\d)/, "");
  // Checked by length first, so a long run of digits is never rounded.
  if (dollars.length > 7) return { error: AMOUNT_REFUSAL.large };
  const cents = Number(dollars) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  if (cents === 0) return { error: AMOUNT_REFUSAL.format };
  return cents > CENTS_MAX ? { error: AMOUNT_REFUSAL.large } : { cents };
}

// An amount in cents as the site shows it: "$1,400", or "$1,400.50" when it
// isn't whole dollars.
export function formatDollars(cents: number): string {
  const rest = Math.abs(cents) % 100;
  const dollars = Math.trunc(Math.abs(cents) / 100).toLocaleString("en-US");
  return `${cents < 0 ? "-" : ""}$${dollars}${rest ? `.${String(rest).padStart(2, "0")}` : ""}`;
}

// ── Money in what someone wrote ──
//
// For a page that must hold none (the shoot plan) and for what an AI is told.
// Neither reads what an amount is, so parseDollars stays the only parse of one.

// What a number counts when it isn't money: "2k people", "3,000 square feet",
// "4K video".
const COUNTED =
  "(?!\\+?[\\s-]?(?:more\\s+)?(?:people|persons?|guests?|attendees?|heads?|kids|children|students?|employees|staff|followers|subscribers|likes|photos?|pictures?|images?|shots|prints?|sq\\b|square|feet|foot|ft\\b|miles?|met(?:er|re)s?|steps|acres?|seats?|tickets?|years?|hours?|minutes?|runs?\\b|runners?|races?|resolution|videos?|footage|films?|delivery|cameras?|tvs?|screens?)\\b)";
// What "grand" describes when it isn't a thousand: "2 grand pianos", "6:00 grand
// entrance", "21 Grand Street".
const GRANDLY =
  "(?!\\s+(?:pianos?|entrances?|exits?|ballrooms?|halls?|hotels?|foyers?|stair\\w*|finales?|opening|tour|lobby|terrace|lawn|central|park|hyatt|rapids|canyon|st|street|ave|avenue|blvd|boulevard|rd|road|dr|drive|pl|place|plaza)\\b)";
const SMALL = "(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|few|couple(?:\\s+of)?)";

// ── A bare number ──
//
// "Budget is 5000", "Premium (3200)" and "can do 4500 max" are money, and "spent
// 2020 apart", "at 545", "room 412" and "ISO 3200" never are. What a number is
// comes from the words around it, so the ones that are plainly something else are
// blanked first (NEVER_MONEY), and the rest is read twice: what it surely is,
// for his own shoot plan, where a line lost is as bad as a price printed, and
// what it may be, for an AI, which is told neither.

// An hour and its minutes with no colon, on either clock.
const CLOCK = "(?:(?:0?[1-9]|1\\d|2[0-3])[0-5]\\d)(?!\\d)";
// One that hardly reads as a price: "430", never "800" or "450".
const ODD_CLOCK = "(?:(?:0?[1-9]|1\\d|2[0-3])(?:[0-5]5|[1-4]0))(?!\\d)";
const N = "\\d[\\d,]*";
const MONEY_PLURAL =
  "(?:dollars|bucks|euros|pounds|cents|taxes|fees|deposits|retainers|payments|installments|extras|is|was|has|does|as|this|plus|less|minus|its|his|hers|us|yes|vs|versus|always|across|towards|upwards|perhaps|besides|gross)";
const PAYING = "(?:budget|packages?|pric(?:e|es|ed|ing)|cost(?:s|ing)?|rates?|quot(?:e|es|ed)|paid|pay(?:s|ing|ments?)?|deposits?|retainers?|balance|fees?|cap(?:ped)?|spen[dt]|spending)";
const NEVER_MONEY: readonly RegExp[] = [
  // A year. 2000 is a round price, so it takes "in" or "since", as an old one does.
  /(?<![\d.,])20(?:0[1-9]|[1-4]\d)(?![\d,]|\.\d)/g,
  /(?<=\b(?:in|since|circa|class of|year)\s+)(?:1[89]\d\d|2000)(?!\d)/gi,
  // What's numbered: a room, a table, a road, the code to a gate.
  /(?<=\b(?:room|rm|suite|ste|unit|apt|table|flight|gate|terminal|route|rt|exit|hwy|highway|interstate|building|bldg|hall|floor|level|lot|booth|bus|track|lens|page|seat|row|section|locker|code|pin|combo|ext|extension|confirmation|number|no\.)(?:\s+(?:is|no\.?|number))?[\s:]+#?)\d[\d,]*/gi,
  // A state's zip code.
  /(?<=\b[A-Z]{2}\.?,?\s+)\d{5}(?!\d)/g,
  // A camera's setting, before its number or after it.
  /(?<=\b(?:iso|shutter(?:\s+speed)?|white balance|wb|kelvin|frame rate|aperture|flash|strobe|sync(?:\s+speed)?|bit ?rate|focal length|fps)\b(?:\s+(?:at|of|is|was|to|up|around|about|max|under|over|below|above|no|more|less|than|set|and|or|between|\d+))*[\s:=~(/-]+)\d[\d,]*/gi,
  /\d[\d,]*(?=\s?(?:iso|kelvin|mm|fps|px|mp|megapixels?|watts?|ws|lux|hz|khz|ms|gb|tb|mb)\b|\s?-?\s?(?:shutter|flash|strobe)\b)/gi,
  /\b\d{4,5}\s?k\b/gi,
  // A count: of a thing in the plural, or beside a word for a crowd.
  new RegExp(`${N}(?=\\s+(?:(?:extra|more|other|total|big|small|long|white|paper|old|new|little|tall|invited|different|folding|handwritten|local|out-of-town)\\s+)?(?!${MONEY_PLURAL}\\b)[a-z]{2,}s\\b)`, "gi"),
  new RegExp(`${N}(?=\\s+(?:(?:max|total)\\s+)?(?:capacity|invited|attending|attended|rsvp(?:'?d)?|in attendance|expected|seated|standing|strong|came|coming|showed)\\b)`, "gi"),
  /(?<=\b(?:guests?|guest (?:list|count)|head ?count|attendance|attendees|capacity|crowd|people|invit(?:e|ed|ing)|expect(?:ed|ing|s)?|seats?|seating|holds?|fits?|sleeps?|rsvps?|audience)\b(?:\s+(?:is|are|was|were|of|at|about|around|up|to|max|maybe|roughly|only|just|for|now|over|under|limit|a|the))*[\s:=(~-]+)\d[\d,]*/gi,
  // A time, by what happens then.
  new RegExp(`(?<![\\d.,:])${CLOCK}(?=\\s+(?:is when|start|call time|call\\b|arrival|sharp|on the dot|ceremony|first look|reception|dinner|toasts?|cake|portraits?|family|prep|getting ready|sunset|golden|cocktails?|exit|send-?off|doors|hard stop|to ${CLOCK}|(?:-|\u2013)\\s?${CLOCK}))`, "gi"),
  // Or by "at" or "until" before it, unless that's what something costs.
  new RegExp(`(?<=(?<!\\b${PAYING}\\s+(?:[a-z]+\\s+)?)\\b(?:at|by|until|till|til|before|after|from)\\s+(?:about\\s+|around\\s+|like\\s+)?)${CLOCK}`, "gi"),
  new RegExp(`(?<=(?<!\\b${PAYING}\\s+(?:[a-z]+\\s+)?)(?:\\b(?:about|around)\\s+|~\\s?))${ODD_CLOCK}`, "gi"),
  new RegExp(`(?<=\\bat\\s+)${ODD_CLOCK}`, "gi"),
];
// What may be a time and may be a price ("the package at 1200", "up to 930"), so
// it isn't surely money.
const NOT_SURELY: readonly RegExp[] = [
  new RegExp(`(?<=\\bat\\s+(?:about\\s+|around\\s+|like\\s+)?)${CLOCK}`, "gi"),
  new RegExp(`(?<=\\b(?:max(?:imum)?|up to|under|below|at most)\\s+)${ODD_CLOCK}`, "gi"),
];
// The text with each of those numbers blanked, its length and every place in it
// the same.
const blanked = (text: string, never: readonly RegExp[]) => never.reduce((all, one) => all.replace(one, (n) => n.replace(/\d/g, "\u00b7")), text);

const PAID_WORD =
  "(?:budget(?:ed|ing|s)?|paid|pay(?:s|ing)?|packages?|retainers?|deposits?|quot(?:e|es|ed|ing)|down payments?|balance|invoiced|invoice(?=:|\\s+(?:is|was|of|for|at)\\b)|fees?|pric(?:e|es|ed)|cost(?:s|ing)?|charg(?:e|es|ed|ing)|owes?|owed|spen[dt]|spending|(?<!\\b(?:frame|heart|pulse|bit|refresh|success)\\s)(?<!-)rates?|payments?|installments?|refund(?:ed)?|tipped)";
const TO_IT =
  "(?:\\s+for\\s+(?:the\\s+|their\\s+|our\\s+|my\\s+)?[a-z]+)?(?:\\s+(?:is|was|are|were|of|at|due|starts?\\s+at|about|around|roughly|approx|maybe|probably|like|up\\s+to|close\\s+to|only|just|them|us|me|him|her|a|the))*[\\s:=~(\u2013-]+";
// Three digits to six, or two of them, with nothing on either side that makes it
// part of a time, a date, a phone number or a share.
const EDGE = "(?<![\\d.,:/#\u00b7-])";
const TAIL = `(?![\\d:/%\u00b7]|[.,]\\d|-(?!ish)\\w|\\s?%|\\s?(?:am|pm|mm|ft|st|nd|rd|th|x)\\b|\\s+(?:edited|final|digital|printed|more)\\b)${COUNTED}`;
const bare = (digits: string) => `${EDGE}${digits}(?:\\s?(?:-|\u2013|to|or)\\s?[1-9]\\d{2,5})?${TAIL}`;
const BARE = bare("[1-9]\\d{2,5}");
// One that no clock shows, so a price sooner than a time.
const NO_CLOCK = bare(`(?!${CLOCK})[1-9]\\d{3,4}`);
const ROUND = bare(`(?!${CLOCK}|1[89]\\d\\d(?!\\d))(?:[1-9]\\d{3}|[1-9]\\d\\d00)(?!\\d)`);
const PAID_AFTER =
  "(?:down(?!\\s+(?:the|to|on|by|in|at|there|here|from))|deposit|retainer|budget|package|up\\s?front|plus tax|before tax|after tax|cash(?!\\s+bar)|balance|quote|fee|payment|left to pay|still owed)";
// The names packages are sold by, which stand beside a price more than anything.
const TIER =
  "(?:platinum|premium|silver|essentials|mini|signature|cinematic|documentary|story film|solo hybrid|milestone|professional|editorial)(?:\\s+(?:session|package|collection|coverage|option|tier|film|one))?";
const LIMIT = "(?:under|below|less than|up to|at most|max(?:imum)?|no more than|cap(?:ped)?(?:\\s+(?:is|at))?|ceiling(?:\\s+(?:is|of))?|spend(?:ing)?)";
const CAN = "(?:can|could|we'd|they'd|would|will)\\s+(?:do|go(?:\\s+(?:to|up to|as high as))?|stretch\\s+to|manage|pay)";

// A bare number that's surely an amount.
const SURELY: readonly RegExp[] = [
  new RegExp(`(?<=\\b${PAID_WORD}${TO_IT})${BARE}`, "gi"),
  new RegExp(`${BARE}(?=\\s+${PAID_AFTER}\\b)`, "gi"),
  new RegExp(`(?<=\\b${LIMIT}\\s+(?:a\\s+)?)${EDGE}(?:[5-9]\\d\\d|\\d{4,5})\\b${COUNTED}`, "gi"),
  new RegExp(`(?<![\\d,\u00b7])\\d{1,3}(?:,\\d{3})+(?![\\d,])${COUNTED}`, "g"),
  // "Premium (3200)", "Mini session is 250", "Premium, 3200".
  new RegExp(`(?<=\\b${TIER}(?:\\s+(?:is|was|at|for|runs|costs|would be))*[\\s:=~(\u2013-]+)(?!${ODD_CLOCK})${BARE}`, "gi"),
  new RegExp(`(?<=\\b${TIER},\\s+)${NO_CLOCK}`, "gi"),
  // "Can do 4500 max", "4500 all in".
  new RegExp(`(?<=\\b${CAN}\\s+(?:about\\s+|around\\s+|maybe\\s+)?)${bare("(?:[5-9]\\d\\d|[1-9]\\d{3,4})")}(?=\\s+(?:max|tops|at most|all[- ]in|total)\\b)`, "gi"),
  new RegExp(`${NO_CLOCK}(?=\\s+(?:max|tops|at most|all[- ]in)\\b)`, "gi"),
  // "They have 5000 for photo and video".
  new RegExp(`${NO_CLOCK}(?=\\s+for\\s+(?:the\\s+|their\\s+|our\\s+|your\\s+)?(?:photos?|photography|photographer|pictures|videos?|videography|films?|coverage|everything)\\b)`, "gi"),
  // "Album is 800 extra", "took 300 off for the referral".
  new RegExp(`(?<=\\b(?:is|was|costs?|adds?|plus|another)\\s+)${BARE}(?=\\s+extra\\b)`, "gi"),
  new RegExp(`(?<=\\b(?:took|take|taking|knock(?:ed)?|gave|give|giving)\\s+(?:them\\s+|her\\s+|him\\s+)?)${BARE}(?=\\s+off\\b(?!\\s+(?:the|of|to|from)\\s+(?!(?:total|price|package|balance|album|bill|top)\\b)))`, "gi"),
  // "Paid 50", and "their budget is tight, 2500".
  /(?<=\bpaid\s+(?:me\s+|them\s+|us\s+|about\s+)?)[1-9]\d(?=\s*(?:[.,;)\n]|$)|\s+(?:down|cash|each|already|toward|deposit|extra|now)\b)/gi,
  new RegExp(`(?<=\\bbudget\\b[^.!?\\n\\d\u00b7]{0,30}[\\s,:(~-])(?!${ODD_CLOCK})${bare("[1-9]\\d{3,4}")}`, "gi"),
];
// One that may be, and may be a time, a count or a number of anything.
const MAYBE: readonly RegExp[] = [
  new RegExp(`${ROUND}(?!\\s+(?:[NSEW]\\.?\\s+)?[A-Z])`, "g"),
  new RegExp(`(?<=\\(|\\b${PAID_WORD},\\s)(?!${ODD_CLOCK})${BARE}`, "gi"),
  new RegExp(`${BARE}(?=\\s+(?:max|maximum|tops|total|at most|all[- ]in|extra|off|or so)\\b)`, "gi"),
  new RegExp(`(?<=\\b(?:balance|invoice|cash|tips?|total|venmo(?:ed)?|zelled?|gift card|credit)[\\s:#=(-]+)${BARE.replace("#", "")}`, "gi"),
  new RegExp(`(?<=(?:\\b(?:${CAN}|have|has|had|got|saved|stretch to|comfortable (?:with|at|around)|thinking|mentioned|said|maybe|about|around|roughly|approx(?:imately)?)\\s+|~\\s?))(?!${ODD_CLOCK})${bare("(?:[3-9]\\d0|[1-9]\\d{3,4})")}`, "gi"),
];

// An amount that says so: with a money sign or its name ("$3,000", "3000$", "USD
// 3000", "3,000 dollars"), in words ("two grand", "three thousand") or in
// thousands ("3k", "4-5k").
const AMOUNTS: readonly RegExp[] = [
  /[$€£]\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:k|grand|thousand|hundred|million)\b)?/gi,
  /\b\d[\d,]*(?:\.\d+)?\s?[$€£]/g,
  /\b(?:usd|us\$|eur|gbp)\s?\d[\d,]*(?:\.\d+)?k?\b/gi,
  /\b\d[\d,]*(?:\.\d+)?\s?(?:dollars?|bucks|usd|euros?)\b/gi,
  /\b(?:hundred|thousand)\s+(?:dollars|bucks|euros)\b/gi,
  // A clock's time or a list isn't one ("6:00 grand entrance", "at 5, Grand
  // Ballroom at 6"), nor is a name ("21 Grand Street", "5 Grand Central").
  new RegExp(`(?<![:\\d.,])\\d{1,3}(?:[.,]\\d+)?\\s?(?:grand${GRANDLY}|GRAND${GRANDLY}|Grand${GRANDLY}(?!\\s+[A-Z]))\\b`, "g"),
  new RegExp(`\\b${SMALL}\\s+grand\\b${GRANDLY}`, "gi"),
  // "A grand old barn" is a barn.
  /\b(?:an?|one)\s+grand\b(?!\s+(?!(?:max|maximum|total|tops|or|and|for|at|is|all|to|if|on|but|in|each|more|less)\b)[a-z])/gi,
  new RegExp(`\\b(?:one|${SMALL}|\\d{1,3})\\s+thousand\\b${COUNTED}`, "gi"),
  new RegExp(`\\b[1-9]\\d\\s+hundred\\b${COUNTED}`, "gi"),
  new RegExp(`\\b\\d+(?:\\.\\d+)?\\s?(?:-|\u2013|to|or|and)\\s?\\d+(?:\\.\\d+)?k\\b${COUNTED}`, "gi"),
  // "5600K" is a light's color.
  new RegExp(`\\b(?!(?:4|5|6|8|10)k\\b)\\d{1,3}(?:\\.\\d+)?k\\b${COUNTED}`, "gi"),
  new RegExp(`\\b${LIMIT}\\s+(?:a\\s+)?\\d{1,3}(?:\\.\\d+)?k\\b${COUNTED}`, "gi"),
  new RegExp(`\\b(?:around|about)\\s+(?:a\\s+)?\\d+(?:\\.\\d+)?k\\b${COUNTED}`, "gi"),
];
// As often a race (5k, 10k) or a kind of video (4K, 6K, 8K), so these count
// only beside a word about money, or about paying it.
const PAYS = /\b(?:pay|paying|paid|spen[dt]|spending|quoted?|stretch|set aside)\b/i;
const RACE_OR_AMOUNT = new RegExp(`\\b(?:4|5|6|8|10)k\\b${COUNTED}`, "gi");

// A word about what something costs. "At all costs" isn't, nor is a person
// named Price ("Morgan Price").
const MONEY_WORD =
  /\bbudget(?:s|ed|ing)?\b|(?<!\bat (?:all|any) )\bcost(?:s|ly|ing)?\b|\b(?:un)?afford(?:able|ability|ing)?\b|\bfees?\b|\bdeposits?\b|\bretainers?\b|\binvoices?\b|\bpayments?\b|\binstallments?\b|\bdiscount(?:s|ed)?\b|\bhow much\b[^.?!\n]{0,60}\b(?:spen[dt]|charge|pay)\b/i;
const PRICE = /\bpric(?:es?|ed|ey|ier|ing)\b|(?<![A-Z][\w'’.-]*\s)\bPric(?:es?|ing)\b/;

const saysMoney = (text: string) => MONEY_WORD.test(text) || PRICE.test(text);

const holds = (pattern: RegExp, text: string) => text.search(pattern) >= 0;
const pays = (text: string) => saysMoney(text) || PAYS.test(text);
const surely = (text: string) => blanked(text, [...NEVER_MONEY, ...NOT_SURELY]);
const maybe = (text: string) => blanked(text, NEVER_MONEY);

// Whether text names an amount of money, as surely as its words can say.
export function namesAmount(text: string): boolean {
  const said = surely(text);
  return AMOUNTS.some((amount) => holds(amount, text)) || SURELY.some((amount) => holds(amount, said)) || (holds(RACE_OR_AMOUNT, text) && pays(text));
}

// Whether text names an amount, a price or a budget.
export function namesMoney(text: string): boolean {
  return namesAmount(text) || saysMoney(text);
}

// A question about what they'd spend, and one about how they'd spend a day.
const SPENDS = /\b(?:spend(?:ing)?|invest(?:ing|ments?)?|ballpark|set(?:ting)? aside|(?:number|figure|amount) in mind|top of (?:the|your) range)\b/i;
const SPENDS_TIME =
  /\b(?:where|who)\b[^.?!\n]*\bspend\b|\bspend(?:ing)?\b[^.?!\n]*\b(?:20\d\d|summers?|winters?|time|days?|mornings?|afternoons?|evenings?|nights?|hours?|minutes?|weekends?|weeks?|months?|years?|honeymoon|holidays?|anniversary|birthdays?|together|alone|outside|outdoors)\b/i;
const NUMBER = new RegExp(`${bare("[1-9]\\d{1,5}")}`, "gi");

// Whether a question asked of one client alone, or its answer, is about money: a
// question about a budget is, whatever it was answered, and a bare number that
// answers one about spending is too.
export function answersMoney(ask: string, answer: string): boolean {
  if (namesMoney(`${ask}\n${answer}`)) return true;
  return SPENDS.test(ask) && (!SPENDS_TIME.test(ask) || holds(NUMBER, surely(answer)));
}

// The same, and whether it only may be: a bare "5k" in either, or a number in the
// question that could be a price.
export const mayAnswerMoney = (ask: string, answer: string): boolean =>
  answersMoney(ask, answer) || holds(RACE_OR_AMOUNT, `${ask}\n${answer}`) || [...SURELY, ...MAYBE].some((amount) => holds(amount, maybe(ask)));

// The same text with every amount in it written "[amount]": for a prompt, what
// only may be one as well.
export function withoutAmounts(text: string, reads: "maybe" | "surely" = "maybe"): string {
  const said = AMOUNTS.reduce((all, amount) => all.replace(amount, "[amount]"), text);
  const paid = pays(text) ? said.replace(RACE_OR_AMOUNT, "[amount]") : said;
  const all = reads === "maybe";
  const read = all ? maybe(paid) : surely(paid);
  // Where each one stands, in the text itself: blanking moved nothing.
  const spans = (all ? [...SURELY, ...MAYBE] : SURELY)
    .flatMap((amount) => [...read.matchAll(amount)].map((m) => [m.index, m.index + m[0].length]))
    .sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let out = "";
  let at = 0;
  for (const [start, end] of spans) {
    if (start >= at) out += `${paid.slice(at, start)}[amount]`;
    at = Math.max(at, end);
  }
  return out + paid.slice(at);
}
