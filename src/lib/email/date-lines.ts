// What the pipeline emails say about the date and its hold, worked out from
// the date check (src/lib/date-check.ts), so no email calls a date open that
// someone else has. Compose and the drafter fill a template's {{dateLine}}
// and {{holdLine}} from here, Compose shows its warnings from here, and the
// send route refuses a blocked email that still promises the date. Where the
// site can't say, the line is a [bracket], which stops the send until Julian
// writes it. Pure, so the browser and the specs read the same words.

import type { DateCheck } from "../date-check";
import { formatHumanDate } from "../field-format";

// What the lines read of a project.
export type EmailDate = {
  check: DateCheck;
  // The hold on the project, running or ended, and whether it had one that
  // closing it cleared (heldBefore in ../project-state), which is over whatever
  // its day was.
  holdUntil?: string;
  heldBefore?: boolean;
  // isBooked in ../project-state.
  booked: boolean;
  today: string;
};

// {{dateLine}}, in the recap and the quote: the date is open and held until
// `hold` (holdUntilFor in ./send-effects), the day the send names. A date
// that only shares its day with a short session is still open.
export function dateLine({ check }: Pick<EmailDate, "check">, hold?: string): string {
  if (check.state === "no-date") return "[Ask for their date.]";
  if (check.state === "no-day" || check.state === "unread") return "[Check the date, then say if it's open.]";
  if (check.blocks) return "[This date is taken. Say what you can offer.]";
  const until = hold ? formatHumanDate(hold) : "[holdUntil]";
  return `Your date is open, and I'm holding it for you until ${until}, so no pressure while you decide.`;
}

// {{holdLine}}, a paragraph of the quote follow-up: what's true of their hold
// today. Undefined, and so left out, when the date was never held or is
// theirs now.
export function holdLine({ check, holdUntil, heldBefore, booked, today }: EmailDate): string | undefined {
  if ((!holdUntil && !heldBefore) || booked) return undefined;
  if (holdUntil && holdUntil >= today) {
    const until = formatHumanDate(holdUntil);
    return check.blocks
      ? `[This date is held for them until ${until}, but it's taken now. Say what you can offer.]`
      : `I know choosing a photographer takes time, so your date is held for you until ${until}.`;
  }
  if (check.blocks) return "[The hold has ended and this date is taken. Say what you can offer.]";
  if (check.state !== "free" && check.state !== "taken") {
    return "[The hold has ended. Check the date, then say if it's still open.]";
  }
  return "I know choosing a photographer takes time. The hold on your date has ended, but it's still open if you'd like it.";
}

// ── What an email promises ──

// The emails that say the date is theirs to take, which the send checks
// against the date before they go.
const QUOTES = new Set(["discovery-recap", "proposal", "proposal-follow-up"]);
export const quotesDate = (templateId: string | undefined): boolean => QUOTES.has(templateId ?? "");

// A date called open, but for one offered in its place ("another date is
// open", "the Sunday date is free").
const OPEN =
  /(?<!\b(?:another|other|different|new|next|the \w+day) )\bdate(?:['\u2019]s| is) (?:still )?(?:open|free|available)\b|\bholding (?:it|(?:your|the|this) date) for you\b/i;
const STILL_OPEN = /\bit(?:['\u2019]s| is) still open\b/i;
// Held now, not a hold that's over ("your date was only held for you until
// June").
const HELD = /(?<!\b(?:was|had been|not|longer)(?: only| being)? |n['\u2019]t )\bheld for you\b/i;

// What the text of one of the three quote emails says of the date, if it
// still promises it. Free text, so a reworded promise can slip past.
type Promised = "open" | "still open" | "held";
export function promises(templateId: string | undefined, text: string): Promised | undefined {
  if (!quotesDate(templateId)) return undefined;
  const words = text.replace(/\s+/g, " ");
  if (HELD.test(words)) return "held";
  if (templateId !== "proposal-follow-up") return OPEN.test(words) ? "open" : undefined;
  return STILL_OPEN.test(words) || OPEN.test(words) ? "still open" : undefined;
}

// The refusal of a send that promises a blocked date, for the route to answer
// and Compose to show with the projects on the date. Undefined when it may go.
export function dateRefusal(check: DateCheck, templateId: string | undefined, text: string): string | undefined {
  const says = check.blocks ? promises(templateId, text) : undefined;
  return says && `This email says the date is ${says}, but it's taken. Say what you can offer. Nothing was sent.`;
}

const CONFIRMS = new Set(["contract-deposit", "booking-welcome", "next-session"]);
const ASKED_ABOUT = new Set(["inquiry-reply", "re-engagement"]);

// Compose's warning about the date for a template with this text, with
// whether the projects on it follow ("...is taken: <list>.").
export function dateWarning(
  check: DateCheck,
  templateId: string | undefined,
  text: string,
): { text: string; list: boolean } | undefined {
  const confirms = CONFIRMS.has(templateId ?? "");
  const asked = ASKED_ABOUT.has(templateId ?? "");
  const no = templateId === "not-available";
  if (!quotesDate(templateId) && !confirms && !asked && !no) return undefined;
  if (check.state === "unread") return { text: "Couldn't check whether this date is free.", list: false };
  if (check.state === "free") return no ? { text: "Nothing is booked or held on this date.", list: false } : undefined;
  if (check.state !== "taken" || no) return undefined;
  if (confirms) return { text: "This email confirms the date, but this date is taken:", list: true };
  if (asked) return { text: "Before you say the date is free:", list: true };
  const says = promises(templateId, text);
  return { text: says ? `This email says the date is ${says}, but this date is taken:` : "This date is taken:", list: true };
}

// What the drafter is told of a lead's date while it's `ahead` (today or
// later), never whose it is. Nothing where the check can't say, or where two
// short sessions share the day.
export function draftDateFact({
  check,
  booked,
  ahead,
}: Pick<EmailDate, "check" | "booked"> & { ahead: boolean }): string | undefined {
  if (booked || !ahead) return undefined;
  if (check.blocks) return "The date is already taken.";
  return check.state === "free" ? "The date is free." : undefined;
}
