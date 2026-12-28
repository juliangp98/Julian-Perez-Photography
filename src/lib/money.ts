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

// An amount: with a money sign ("$3,000"), in words ("3,000 dollars", "two
// grand"), or in thousands ("3k"). "5k" and "10k" are as often a race, so they
// count only beside a word about money or a limit.
const AMOUNT =
  /[$€£]\s?\d|\b\d[\d,.]*\s?(?:dollars?|bucks|usd|grand)\b|\b(?:hundred|thousand)\s+(?:dollars|bucks)\b|\b(?:an?|one|two|three|four|five|six|seven|eight|nine|ten|few|couple(?: of)?)\s+grand\b(?!\s+[a-z])|\b(?!(?:5|10)k\b)\d+(?:\.\d+)?k\b/i;
const RACE_OR_AMOUNT = /\b(?:5|10)k\b/i;
const LIMIT = /\b(?:under|below|around|about|up to|at most|max(?:imum)?|no more than)\s+(?:a\s+)?(?:5|10)k\b/i;

// A word about what something costs. "At all costs" isn't, nor is a person
// named Price ("Morgan Price").
const MONEY_WORD =
  /\bbudget(?:s|ed|ing)?\b|(?<!\bat (?:all|any) )\bcost(?:s|ly|ing)?\b|\b(?:un)?afford(?:able|ability|ing)?\b|\bfees?\b|\bdeposits?\b|\bretainers?\b|\binvoices?\b|\bpayments?\b|\binstallments?\b|\bdiscount(?:s|ed)?\b|\bhow much\b[^.?!\n]{0,60}\b(?:spen[dt]|charge|pay)\b/i;
const PRICE = /\bpric(?:es?|ed|ey|ier|ing)\b|(?<![A-Z][\w'’.-]*\s)\bPric(?:es?|ing)\b/;

const saysMoney = (text: string) => MONEY_WORD.test(text) || PRICE.test(text);

// Whether text names an amount of money.
export function namesAmount(text: string): boolean {
  return AMOUNT.test(text) || LIMIT.test(text) || (RACE_OR_AMOUNT.test(text) && saysMoney(text));
}

// Whether text names an amount, a price or a budget.
export function namesMoney(text: string): boolean {
  return namesAmount(text) || saysMoney(text);
}

// The same text with every amount in it written "[amount]", for a prompt.
export function withoutAmounts(text: string): string {
  const all = (pattern: RegExp) => new RegExp(pattern.source, "gi");
  return text
    .replace(/[$€£]\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:k|grand|thousand|hundred|million)\b)?/gi, "[amount]")
    .replace(all(AMOUNT), "[amount]")
    .replace(all(LIMIT), "[amount]")
    .replace(all(RACE_OR_AMOUNT), (race) => (saysMoney(text) ? "[amount]" : race));
}
