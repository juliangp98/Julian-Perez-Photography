// Formatting + validation helpers for the form-field primitives in
// `src/components/ui/fields`, the form an address is stored in, a list in a
// sentence, plus the human-readable date formatters used in UI and emails.
// Pure functions, safe on client and server.

// What's typed is never rewritten under the cursor: the two masks below only
// add punctuation as the end of the value grows, and leave a deletion, or an
// edit in the middle, as it was typed (`before` is the box's value until now).
// The fields tidy the rest once the box is left, and only when it was edited.

// Whether `raw` is `before` with only something taken out.
function isDeletion(raw: string, before: string): boolean {
  if (raw.length >= before.length) return false;
  let same = 0;
  while (same < raw.length && raw[same] === before[same]) same++;
  return before.endsWith(raw.slice(same));
}

// ── Phone ──

// A US number as it's typed: "7035551234" → "(703) 555-1234", a leading
// country code 1 dropped once it's whole. A number starting with + stays as
// typed, and so does anything a US number can't be: words, an extension, a
// digit too many.
export function formatPhone(raw: string, before = ""): string {
  if (/[^\d\s().-]/.test(raw)) return raw;
  let digits = raw.replace(/\D/g, "");
  if (!digits) return "";
  // Digits alone over another number are a new one, typed or filled in whole.
  if (!raw.startsWith(before) && (raw !== digits || isDeletion(raw, before))) return raw;
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  const len = digits.length;
  if (len > 10) return raw;
  if (len < 4) return `(${digits}`;
  if (len < 7) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  const masked = `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  // A space after a whole number may be the start of an extension.
  return len === 10 && raw.startsWith(masked) ? raw : masked;
}

// Whether a phone number is whole: 10 US digits (or 11 with the leading 1),
// or, starting with +, the 8 to 15 a number anywhere has. Only words about it
// hang on this; an incomplete one is still sent and saved.
export function isCompletePhone(raw: string): boolean {
  const digits = raw.replace(/\D/g, "");
  if (raw.trim().startsWith("+")) return digits.length >= 8 && digits.length <= 15;
  return digits.length === 10 || (digits.length === 11 && digits.startsWith("1"));
}

// A number once its box is left. An edit in the middle leaves its punctuation
// as typed, so a whole US number is written out again here.
export function tidyPhone(typed: string): string {
  return (isCompletePhone(typed) ? formatPhone(typed) : typed).trim();
}

// A number as a link that calls it: how it reads ("(703) 555-1234" for a US
// one, however it was typed) and its whole address. Undefined for one that
// isn't whole, or with anything beside it, which would ring nobody.
export type PhoneLink = { text: string; href: string };
export function phoneLink(raw?: string): PhoneLink | undefined {
  const typed = raw?.trim() ?? "";
  if (/[^\d\s().+-]/.test(typed)) return undefined;
  const digits = typed.replace(/\D/g, "");
  if (typed.startsWith("+") && !digits.startsWith("1")) {
    return isCompletePhone(typed) ? { text: typed, href: `tel:+${digits}` } : undefined;
  }
  const us = digits.replace(/^1/, "");
  return us.length === 10 ? { text: formatPhone(us), href: `tel:+1${us}` } : undefined;
}

// ── Lists ──

// "a, b and c"
export function listOf(parts: string[]): string {
  return parts.length < 2
    ? (parts[0] ?? "")
    : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

// ── Email ──

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function isValidEmail(email: string): boolean {
  return EMAIL_RE.test(email.trim());
}

// An address as the store keeps it: trimmed, in lower case.
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

// Common provider domain + TLD typos → the intended value. Returns a corrected
// full email when the domain looks like a near-miss of a popular provider, else
// null. Lightweight — no network / MX lookup.
const DOMAIN_FIXES: Record<string, string> = {
  "gmail.con": "gmail.com",
  "gmail.co": "gmail.com",
  "gmail.cm": "gmail.com",
  "gmai.com": "gmail.com",
  "gmial.com": "gmail.com",
  "gmal.com": "gmail.com",
  "gnail.com": "gmail.com",
  "gmaill.com": "gmail.com",
  "yahoo.con": "yahoo.com",
  "yaho.com": "yahoo.com",
  "yahooo.com": "yahoo.com",
  "yhaoo.com": "yahoo.com",
  "hotmail.con": "hotmail.com",
  "hotmial.com": "hotmail.com",
  "hotmail.co": "hotmail.com",
  "hotmil.com": "hotmail.com",
  "outlook.con": "outlook.com",
  "outlok.com": "outlook.com",
  "icloud.con": "icloud.com",
  "iclould.com": "icloud.com",
  "icloud.co": "icloud.com",
  "aol.con": "aol.com",
};

export function suggestEmailFix(email: string): string | null {
  const trimmed = email.trim();
  const at = trimmed.lastIndexOf("@");
  if (at < 1) return null;
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1).toLowerCase();
  if (!domain) return null;
  const fixed = DOMAIN_FIXES[domain];
  if (fixed && fixed !== domain) return `${local}@${fixed}`;
  // Generic ".con" → ".com" TLD slip not covered by the table above.
  if (domain.endsWith(".con")) return `${local}@${domain.slice(0, -4)}.com`;
  return null;
}

// ── Budget ──

// A budget once its box is left: a plain number gets its "$" and commas
// ("3000" → "$3,000"). A range, words or a hedge ("2500 to 3500", "around
// 3000", "Not sure") stay as typed.
export function formatBudget(raw: string): string {
  const text = raw.trim();
  const plain = text.match(/^\$?\s*(\d[\d,]{0,14})(\.\d{1,2})?$/);
  if (!plain) return text;
  return `$${Number(plain[1].replace(/,/g, "")).toLocaleString("en-US")}${plain[2] ?? ""}`;
}

// ── Date ──

// How many of the next digits are the month or the day: two when they make a
// real one ("12", "06"), else one ("67" is a 6, then a 7).
const partSize = (digits: string, max: number) =>
  digits.startsWith("0") || Number(digits.slice(0, 2)) <= max ? 2 : 1;

// A date as it's typed: slashes typed by hand stay, and digits alone get them
// where the month and the day end ("06152027" → "06/15/2027", "672027" →
// "6/7/2027"). After a 10, 11 or 12 the day takes two digits unless a slash
// ends it sooner: "1152027" is January 15 as much as November 5, so it's left
// unreadable rather than guessed. Anything else ("2027-06-07", "June 7, 2027")
// is left alone.
export function maskDate(raw: string, before = ""): string {
  // A year typed first took slashes until its dash told it apart.
  const yearFirst = raw.match(/^2\/0(\d)\/(\d)-$/);
  if (yearFirst) return `20${yearFirst[1]}${yearFirst[2]}-`;
  if (/[^\d/]/.test(raw) || isDeletion(raw, before)) return raw;
  if (!raw.startsWith(before) && raw.includes("/")) return raw;
  const parts = raw.split("/");
  let rest = parts.pop() ?? "";
  if (parts.some((part) => part.length > 2)) return raw;
  while (parts.length < 2) {
    const size = Number(parts[0]) >= 10 ? 2 : partSize(rest, parts.length === 0 ? 12 : 31);
    if (rest.length <= size) break;
    parts.push(rest.slice(0, size));
    rest = rest.slice(size);
  }
  return [...parts, rest].join("/");
}

// What a date box holds as a calendar day, `yyyy-MM-dd`, or "" when it isn't
// one: "6/7/2027" and "06-07-2027" (month first), digits alone, and what
// eventDay reads ("2027-06-07", "June 7, 2027"). A year needs its four digits,
// so "6/7/27" is never guessed at.
export function displayToIso(display: string): string {
  const text = display.trim().replace(/^(\d{1,2}) ?[/. -] ?(\d{1,2}) ?[/. -] ?(\d{4})$/, "$1/$2/$3");
  return eventDay(text) || eventDay(maskDate(text));
}

// ISO yyyy-MM-dd → MM/DD/YYYY display, or "".
export function isoToDisplay(iso: string): string {
  const m = (iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "";
  const [, yyyy, mm, dd] = m;
  return `${mm}/${dd}/${yyyy}`;
}

// A Date as a calendar day, `yyyy-MM-dd`, in the browser's (or server's) own
// time zone. Defaults to today.
export function isoFromDate(d: Date = new Date()): string {
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

// The studio's home timezone. Server renders run in UTC on Vercel, so a full
// timestamp formatted without a pinned zone can show the wrong calendar day
// (a 9 PM Eastern record reads as tomorrow) — pass this wherever a stored
// timestamp (not a plain calendar date) is displayed.
export const STUDIO_TIME_ZONE = "America/New_York";

// The calendar day of a moment in the studio's time zone, `yyyy-MM-dd`, or ""
// when it can't be read. A server in UTC would otherwise move anything after
// 7 or 8 PM Eastern to the next day.
export function studioDayOf(input: string | Date = new Date()): string {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return "";
  // en-CA formats a date as yyyy-MM-dd.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: STUDIO_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

// The zone's offset from UTC at a moment, in milliseconds (negative west of
// Greenwich).
function zoneOffset(t: number): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: STUDIO_TIME_ZONE,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(new Date(t))
      .map((p) => [p.type, p.value]),
  );
  const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return wall - Math.floor(t / 1000) * 1000;
}

// The moment a clock in the studio's zone read `wall`, that reading given as
// if it were UTC. The offset is read twice, so it holds on a day the clocks
// change. NaN for a reading that isn't one.
export function studioMoment(wall: number): number {
  if (Number.isNaN(wall)) return NaN;
  let t = wall;
  for (let i = 0; i < 2; i++) t = wall - zoneOffset(t);
  return t;
}

// The last moment of a studio day (`yyyy-MM-dd`) as an ISO time, or "" for
// a value that isn't a day: the next day's midnight in the studio's zone,
// less a millisecond.
export function studioDayEnd(day: string): string {
  const m = day.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "";
  const t = studioMoment(Date.UTC(+m[1], +m[2] - 1, +m[3] + 1));
  return Number.isNaN(t) ? "" : new Date(t - 1).toISOString();
}

// Today in the studio's time zone, `yyyy-MM-dd`.
export function studioToday(): string {
  return studioDayOf(new Date());
}

// Whole days from one calendar day to another (`yyyy-MM-dd`), negative when
// `to` comes first.
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

const MONTH_NAMES = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

const WEEKDAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

// A month written out or cut short ("Aug", "Sept", "August"): 1 to 12, or 0.
function monthNumber(name: string): number {
  const n = name.toLowerCase().replace(/\.$/, "");
  if (n.length < 3) return 0;
  return MONTH_NAMES.findIndex((full) => full.startsWith(n)) + 1;
}

// A weekday written out or cut short ("Sat", "Thurs", "Saturday"): 0 (Sunday)
// to 6, or -1.
function weekdayNumber(name: string): number {
  const n = name.toLowerCase().replace(/\.$/, "");
  if (n === "weds") return 3;
  if (n.length < 3) return -1;
  return WEEKDAY_NAMES.findIndex((full) => full.startsWith(n));
}

// A calendar day from its parts, or "" for one that doesn't exist (Feb 30, a
// year before 1000). With a weekday, it has to be that day's.
function dayFromParts(y: number, m: number, d: number, weekday?: string): string {
  const date = new Date(y, m - 1, d);
  if (y < 1000 || m < 1 || m > 12 || date.getMonth() !== m - 1 || date.getDate() !== d) return "";
  if (weekday !== undefined && weekdayNumber(weekday) !== date.getDay()) return "";
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// Event-date text with its spacing folded, commas spaced one way and a
// closing period dropped, for the readers below.
function tidyEventText(d?: string | null): string {
  return (d ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/ ?, ?/g, ", ")
    .replace(/ ?\.$/, "")
    .trim();
}

// An event date as a calendar day, `yyyy-MM-dd`, or "" when it can't be read.
// The stored date is free text, so the whole text has to be one day in a
// known shape: "2026-12-05", "12/05/2026", "Dec 5, 2026", "Saturday,
// December 5th, 2026" or "5 December 2026" (spacing around commas and a
// closing period don't matter; a weekday has to be the date's). A range
// ("Nov 20-21, 2026"), a season, a month alone, a year alone or a hedge ("TBD
// June 6, 2027") isn't a day, and reads as no date rather than a guessed one.
export function eventDay(d?: string | null): string {
  const text = tidyEventText(d);
  let m: RegExpMatchArray | null;
  if ((m = text.match(/^(\d{4})-(\d{2})-(\d{2})$/))) return dayFromParts(+m[1], +m[2], +m[3]);
  if ((m = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) return dayFromParts(+m[3], +m[1], +m[2]);
  const ord = "(?:st|nd|rd|th)?";
  const weekday = "(?:([a-z]+\\.?),? )?";
  if ((m = text.match(new RegExp(`^${weekday}([a-z]+\\.?) (\\d{1,2})${ord},? (\\d{4})$`, "i")))) {
    const month = monthNumber(m[2]);
    return month ? dayFromParts(+m[4], month, +m[3], m[1]) : "";
  }
  if ((m = text.match(new RegExp(`^${weekday}(\\d{1,2})${ord} ([a-z]+\\.?),? (\\d{4})$`, "i")))) {
    const month = monthNumber(m[3]);
    return month ? dayFromParts(+m[4], month, +m[2], m[1]) : "";
  }
  return "";
}

// The day a date names, for telling whether two are the same: eventDay's, or
// for one it can't read as a single day ("Nov 20-21, 2028") the text itself, so
// it matches a date written the same way. "" when it names no day: "Fall 2028",
// "10/2028", "TBD".
const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
const NAMES_A_DAY = new RegExp(
  `\\b${MONTH} \\d{1,2}(?!\\d)|(?<!\\d)\\d{1,2}(?:st|nd|rd|th)?(?: of)? ${MONTH}|(?<!\\d)\\d{1,2}/\\d{1,2}(?!\\d)`,
);
export function dayWritten(d?: string | null): string {
  const text = tidyEventText(d).toLowerCase();
  return eventDay(d) || (NAMES_A_DAY.test(text) ? text : "");
}

// An event date for display: one day is written out ("June 6, 2026", or
// "Saturday, June 6, 2026" with `weekday`), and anything else shows as it was
// typed ("Fall 2027"), never as a guessed day.
export function formatEventDate(
  d?: string | null,
  { weekday = false, ...opts }: { month?: "long" | "short"; weekday?: boolean } = {},
): string {
  const day = eventDay(d);
  if (!day) return (d ?? "").trim();
  const written = formatHumanDate(day, opts);
  return weekday ? `${weekdayOf(day)}, ${written}` : written;
}

// A guest count as a phrase ("1 guest", "120 guests"), or "" with none.
export function guestCountLabel(n?: number | null): string {
  return n == null ? "" : `${n} ${n === 1 ? "guest" : "guests"}`;
}

// A project's other dates (a rehearsal dinner, an engagement session), one a
// line: "Rehearsal dinner: June 11, 2027".
export function formatOtherDates(dates: { label?: string; date?: string }[] = []): string {
  return dates.map((d) => [d.label, formatHumanDate(d.date) || d.date].filter(Boolean).join(": ")).join("\n");
}

// An event date to name as settled ("June 6, 2026 is yours"): one day
// written out, or text that is only a year, a month or season and a year
// ("Fall 2027"), or a run of days in one month ("Nov 20-21, 2026"). A hedge
// ("TBD June 6, 2027", "June or July 2027") or text with no year gives "".
export function settledEventDate(d?: string | null): string {
  const day = eventDay(d);
  if (day) return formatHumanDate(day);
  const text = tidyEventText(d);
  const ord = "(?:st|nd|rd|th)?";
  const named = (word: string) => monthNumber(word) > 0 || /^(spring|summer|fall|autumn|winter)$/i.test(word);
  const monthYear = text.match(/^([a-z]+\.?),? \d{4}$/i);
  const run = text.match(new RegExp(`^([a-z]+\\.?) \\d{1,2}${ord} ?[-–] ?\\d{1,2}${ord},? \\d{4}$`, "i"));
  const settled =
    /^\d{4}$/.test(text) || (!!monthYear && named(monthYear[1])) || (!!run && monthNumber(run[1]) > 0);
  return settled ? text.charAt(0).toUpperCase() + text.slice(1) : "";
}

// The month and year an event date names, for search: a day gives both, as
// does "June 2027"; text with one four-digit year ("Fall 2027", "Nov 20-21,
// 2026") gives the year alone. Null when no year can be told.
export function eventMonthYear(d?: string | null): { month: number | null; year: number } | null {
  const day = eventDay(d);
  if (day) return { month: +day.slice(5, 7), year: +day.slice(0, 4) };
  const text = tidyEventText(d);
  const years = [...new Set(text.match(/\b\d{4}\b/g) ?? [])];
  if (years.length !== 1) return null;
  const m = text.match(/^([a-z]+\.?),? \d{4}$/i);
  return { month: m ? monthNumber(m[1]) || null : null, year: +years[0] };
}

// The days a date can be, first and last: one, its month's, or its year's.
// Undefined for one that names none.
export type DaySpan = { from: string; to: string };
export function daySpan(d?: string | null): DaySpan | undefined {
  const day = eventDay(d);
  if (day) return { from: day, to: day };
  const named = eventMonthYear(d);
  if (!named) return undefined;
  const month = named.month ? String(named.month).padStart(2, "0") : undefined;
  return { from: `${named.year}-${month ?? "01"}-01`, to: `${named.year}-${month ?? "12"}-31` };
}

// The season and year a calendar day falls in ("Fall 2026"), or "" for a value
// that isn't one. December counts with its own year.
export function seasonOf(day: string): string {
  const m = day.match(/^(\d{4})-(\d{2})-\d{2}$/);
  if (!m) return "";
  const season = ["Winter", "Spring", "Summer", "Fall"][Math.floor((Number(m[2]) % 12) / 3)];
  return `${season} ${m[1]}`;
}

// The month and year a day was, written out ("September 2024"), from text that
// names both ("Sept 2024", "2024-09-12", "September 12, 2024"). Null for
// anything that doesn't: "3 days ago" is only true on the day it's written.
export function monthYear(value: string): string | null {
  const named = eventMonthYear(value);
  if (!named?.month) return null;
  const month = MONTH_NAMES[named.month - 1];
  return `${month[0].toUpperCase()}${month.slice(1)} ${named.year}`;
}

// A time box's value on the clock: "16:30" reads "4:30 PM". The hour needs its
// two digits, since a typed "4:30" may mean the afternoon. Anything that isn't
// a full 24-hour time ("around 4", "4:30 PM") comes back as written.
export function formatClock(value: string): string {
  const m = value.trim().match(/^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/);
  if (!m) return value;
  const hour = Number(m[1]);
  return `${hour % 12 || 12}:${m[2]} ${hour < 12 ? "AM" : "PM"}`;
}

// A calendar day moved by whole days or months, `yyyy-MM-dd` in and out.
// Returns "" for a value that isn't a calendar day. A month step that lands
// past the month's end (Jan 31 plus one month) keeps to the last day.
export function shiftDay(iso: string, by: { days?: number; months?: number }): string {
  const m = (iso || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "";
  const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
  if (by.months) {
    const last = new Date(y, mo + by.months + 1, 0).getDate();
    return isoFromDate(new Date(y, mo + by.months, Math.min(d, last) + (by.days ?? 0)));
  }
  return isoFromDate(new Date(y, mo, d + (by.days ?? 0)));
}

// The weekday a calendar day falls on, written out ("Saturday"); "" for a
// value that isn't a day.
export function weekdayOf(iso: string): string {
  const m = (iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "";
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString("en-US", { weekday: "long" });
}

// Human-readable date for UI + emails: "June 7, 2026" (or "Jun 7, 2026" with
// `month: "short"`). Accepts an ISO calendar date (anchored to local midnight so
// it never shifts a day in a negative-offset locale) or any Date-parseable
// string/Date; returns "" for empty or unparseable input so callers fall back
// cleanly. Pass `timeZone` (e.g. STUDIO_TIME_ZONE) when the input is a full
// timestamp rather than a calendar date, `withTime` to append the clock
// time ("June 7, 2026 at 3:04 PM"), and `withYear: false` for the month and
// day alone ("June 7").
export function formatHumanDate(
  input?: string | Date | null,
  opts: { month?: "long" | "short"; timeZone?: string; withTime?: boolean; withYear?: boolean } = {},
): string {
  if (!input) return "";
  let date: Date;
  if (input instanceof Date) {
    date = input;
  } else {
    const s = input.trim();
    if (!s) return "";
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    date = iso
      ? new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]))
      : new Date(s);
  }
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("en-US", {
    ...(opts.withYear === false ? {} : { year: "numeric" as const }),
    month: opts.month ?? "long",
    day: "numeric",
    ...(opts.withTime ? { hour: "numeric", minute: "2-digit" } : {}),
    ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
  });
}

// "June 7, 2026 · 3 days ago" for a stored timestamp, in the studio timezone
// (server renders run in UTC, which would shift evening records a day).
export function formatStamp(iso?: string): string | undefined {
  if (!iso) return undefined;
  const date = formatHumanDate(iso, { timeZone: STUDIO_TIME_ZONE });
  if (!date) return undefined;
  const rel = formatRelativeDays(iso);
  return rel ? `${date} · ${rel}` : date;
}

// Coarse "how long ago" for a stored timestamp: "today", "yesterday",
// "3 days ago", then weeks / months / years as the gap grows. Returns "" for
// empty, unparseable, or future input so callers can simply append it.
export function formatRelativeDays(iso?: string | null): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const days = Math.floor((Date.now() - t) / 86_400_000);
  if (days < 0) return "";
  return agoText(days);
}

// How long before `today` a calendar day was, in the same words: a day after
// today reads "today".
export function dayAgo(day: string, today: string): string {
  return agoText(Math.max(0, daysBetween(day, today)));
}

// When each side last wrote, in the studio's days as the Today list counts
// them: "Client wrote 2 days ago, you 5 days ago", or "You wrote today". Null
// when neither has.
export function contactLine(lastInAt: string | undefined, lastOutAt: string | undefined, today: string): string | null {
  const ago = (iso?: string) => {
    const day = iso ? studioDayOf(iso) : "";
    return day ? dayAgo(day, today) : "";
  };
  const client = ago(lastInAt);
  const you = ago(lastOutAt);
  if (client && you) return `Client wrote ${client}, you ${you}`;
  if (client) return `Client wrote ${client}`;
  return you ? `You wrote ${you}` : null;
}

function agoText(days: number): string {
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  if (days < 365 * 2) {
    const months = Math.floor(days / 30);
    return months === 1 ? "1 month ago" : `${months} months ago`;
  }
  return `${Math.floor(days / 365)} years ago`;
}

// A message timestamp in the studio's timezone: "Nov 17, 2026, 3:04 PM".
export function formatDateTime(iso?: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: STUDIO_TIME_ZONE,
  });
}

// Whole calendar days from the studio's today to an event date (any shape
// eventDay reads: "2026-10-10", "10/10/2026", "Aug 15, 2027"): negative when
// it's past, null when it can't be read.
export function daysUntil(d?: string | null): number | null {
  const day = eventDay(d);
  const n = day ? daysBetween(studioToday(), day) : NaN;
  return Number.isFinite(n) ? n : null;
}
