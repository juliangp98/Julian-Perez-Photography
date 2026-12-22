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
