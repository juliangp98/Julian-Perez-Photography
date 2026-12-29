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

// A bare number beside a word about paying: "budget is 5000", "paid 1200 down",
// "Retainer 700". Never a count, a clock's time, a part of a phone number, a
// share, or a year ("the 2027 package", "a budget for 2027").
const PAID_WORD =
  "(?:budget(?:ed|ing|s)?|paid|pay(?:s|ing)?|packages?|retainers?|deposits?|quot(?:e|es|ed|ing)|down payments?|balance|invoiced?|fees?|pric(?:e|es|ed)|cost(?:s|ing)?|charg(?:e|es|ed|ing)|owes?|owed|spen[dt]|spending|rates?|payments?|installments?|refund(?:ed)?|tip(?:ped)?)";
const TO_IT =
  "(?:\\s+for\\s+(?:the\\s+|their\\s+|our\\s+|my\\s+)?[a-z]+)?(?:\\s+(?:is|was|are|were|of|at|about|around|roughly|approx|maybe|probably|like|up\\s+to|close\\s+to|only|just|them|us|me|him|her|a|the))*[\\s:=~]+";
const YEAR = "20[2-4]\\d\\b";
const BARE = `(?<![\\d.,:/#-])[1-9]\\d{2,5}(?:\\s?(?:-|\u2013|to|or)\\s?[1-9]\\d{2,5})?(?![\\d:/%]|[.,]\\d|-\\d|\\s?%|\\s?(?:am|pm|mm|ft|st|nd|rd|th|x)\\b|\\s+(?:edited|final|digital|printed|more)\\b)${COUNTED}`;
const PAID_AFTER =
  "(?:down(?!\\s+(?:the|to|on|by|in|at|there|here|from))|deposit|retainer|budget|package|up\\s?front|plus tax|before tax|after tax|cash|balance|quote|fee|payment|left to pay|still owed)";

// An amount: with a money sign or its name ("$3,000", "3000$", "USD 3000",
// "3,000 dollars"), in words ("two grand", "three thousand"), in thousands
// ("3k", "4-5k", "3,000"), or a limit ("under 500").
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
  new RegExp(`\\b(?!(?:4|5|6|8|10)k\\b)\\d+(?:\\.\\d+)?k\\b${COUNTED}`, "gi"),
  new RegExp(`(?<![\\d,])\\d{1,3}(?:,\\d{3})+(?![\\d,])${COUNTED}`, "g"),
  new RegExp(
    `\\b(?:under|below|less than|up to|at most|max(?:imum)?|no more than|cap(?:ped)?(?:\\s+(?:is|at))?|ceiling(?:\\s+(?:is|of))?|spend(?:ing)?)\\s+(?:a\\s+)?(?:\\d+(?:\\.\\d+)?k|[5-9]\\d\\d|\\d{4,5})\\b${COUNTED}`,
    "gi",
  ),
  new RegExp(`\\b(?:around|about)\\s+(?:a\\s+)?\\d+(?:\\.\\d+)?k\\b${COUNTED}`, "gi"),
  new RegExp(`(?<=\\b${PAID_WORD}${TO_IT})(?<!\\bfor\\s+(?=${YEAR}))${BARE}`, "gi"),
  new RegExp(`(?!${YEAR})${BARE}(?=\\s+${PAID_AFTER}\\b)`, "gi"),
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

// Whether text names an amount of money.
export function namesAmount(text: string): boolean {
  return AMOUNTS.some((amount) => holds(amount, text)) || (holds(RACE_OR_AMOUNT, text) && pays(text));
}

// Whether text names an amount, a price or a budget.
export function namesMoney(text: string): boolean {
  return namesAmount(text) || saysMoney(text);
}

// The same, and whether it only may: a bare "5k", in answer to a question
// nobody but its writer has read.
export const mayNameMoney = (text: string) => namesMoney(text) || holds(RACE_OR_AMOUNT, text);

// The same text with every amount in it written "[amount]", for a prompt.
export function withoutAmounts(text: string): string {
  const said = AMOUNTS.reduce((all, amount) => all.replace(amount, "[amount]"), text);
  return pays(text) ? said.replace(RACE_OR_AMOUNT, "[amount]") : said;
}
