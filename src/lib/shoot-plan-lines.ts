// What the hub says beside the shoot plan's button: what isn't on the PDF, and
// to read it before printing it. The page works the facts out as it's drawn and
// the route as the PDF is made, which answers them in a header, so the lines
// are of the plan just made. No imports, so the browser can have it.

export type PlanFacts = {
  // Answers held for his review.
  waiting: boolean;
  // The answers from the call, and the lines of the brief, that name money.
  answers: number;
  brief: number;
  // The saved brief was made from what has changed since.
  briefOld: boolean;
  // Whether he typed free notes on the call.
  notes: boolean;
  // The booking couldn't be read.
  bookingUnread?: boolean;
  // How many files the page showed as on are no longer the project's to print.
  gone?: number;
};

// The header the route answers them in, as JSON.
export const PLAN_FACTS_HEADER = "X-Shoot-Plan";

// The route's facts, or undefined for an answer without them.
export function readPlanFacts(header: string | null): PlanFacts | undefined {
  try {
    const facts: unknown = JSON.parse(header ?? "");
    return facts && typeof facts === "object" ? (facts as PlanFacts) : undefined;
  } catch {
    return undefined;
  }
}

// The lines for one copy: his own (`full`), or the one to hand over, which has
// nothing of the call or the brief to say anything about.
export function planLines(facts: PlanFacts, full: boolean): string[] {
  const lines = [
    facts.bookingUnread &&
      "Couldn't read the booking, so its other sessions aren't on it, and it may not say if this is a surprise. Try again.",
    facts.waiting && "New answers are waiting, so they aren't on it yet.",
    full &&
      facts.answers > 0 &&
      (facts.answers === 1
        ? "1 answer about money isn't on it. It's on the Call tab."
        : `${facts.answers} answers about money aren't on it. They're on the Call tab.`),
    full &&
      facts.brief > 0 &&
      (facts.brief === 1 ? "1 line of your brief about money isn't on it." : `${facts.brief} lines of your brief about money aren't on it.`),
    !!facts.gone &&
      (facts.gone === 1 ? "1 file you ticked is no longer on the project." : `${facts.gone} files you ticked are no longer on the project.`),
    full
      ? `${facts.notes ? "Your free notes from the call aren't on it. " : ""}Skim it before you print it.`
      : "To hand over: no call, brief, package, or way to reach your client. Skim it before you print it.",
  ];
  return lines.filter((line): line is string => !!line);
}

// ── Maps and pictures ──

// One thing to tick, as the panel shows it: a file, a link, or every file sent
// for one question.
export type PanelFile = {
  // Its keys in the file links, which a changed tick names it by.
  keys: string[];
  name: string;
  // Where the name opens it.
  href?: string;
  // What it is, who sent it and the day.
  detail: string;
  ticked: boolean;
  // The other session of the booking it's on.
  session?: string;
  // How many small pictures it has, as far as their names say.
  pictures: number;
};

// Said in place of the count, and on the PDF, of a plan made without the files
// that were ticked.
export const MADE_WITHOUT = "Made without maps and pictures.";

export const NO_FILES = "No maps or pictures on this project yet. Add one in Files.";

// The most small pictures a plan holds, six to a page.
export const PICTURES_FIT = 12;

// What's on it and what isn't: "5 of 6. Not on it: Venue handbook.pdf".
export function filesLine(files: readonly PanelFile[], isOn: (file: PanelFile) => boolean): string {
  const off = files.filter((file) => !isOn(file));
  const names = off.map((file) => file.name).join(", ");
  return `${files.length - off.length} of ${files.length}${off.length ? `. Not on it: ${names}` : ""}`;
}

// Said before he prints, when more pictures are ticked than fit.
export function roomLine(files: readonly PanelFile[], isOn: (file: PanelFile) => boolean): string | undefined {
  const over = files.filter(isOn).reduce((sum, file) => sum + file.pictures, 0) - PICTURES_FIT;
  if (over <= 0) return undefined;
  return `${PICTURES_FIT} pictures fit. The last ${over === 1 ? "one" : over} will only be named.`;
}
