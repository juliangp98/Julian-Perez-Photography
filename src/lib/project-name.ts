// Friendly project naming: a custom name when set, otherwise an auto name
// built from who + what + when, e.g. "Julian Perez's Wedding on 6/7/2026".
// Also a session's name inside its booking (what + when, without the who),
// the client's first name, the label a project's thread mail goes
// under when it has no subject of its own, and how mail to the client names
// their project.

import { services } from "./services-data";
import { titleCaseSlug } from "./labels";
import { eventDay } from "./field-format";

// Service slug → a singular, human noun for the project name.
export function serviceNoun(serviceType?: string): string | null {
  if (!serviceType) return null;
  return (
    services.find((s) => s.slug === serviceType)?.noun ||
    titleCaseSlug(serviceType)
  );
}

function possessive(name: string): string {
  return `${name.trim()}'s`;
}

// "6/7/2026" from an event date that names one day (any shape eventDay reads:
// "2026-06-07", "6/7/2026", "Jun 7, 2026"); null otherwise, so a name never
// carries a guessed day.
function shortDate(d?: string): string | null {
  const day = eventDay(d);
  if (!day) return null;
  const [y, m, dd] = day.split("-").map(Number);
  return `${m}/${dd}/${y}`;
}

export type NameableRecord = {
  projectName?: string;
  clientName?: string;
  serviceType?: string;
  eventDate?: string;
};

// The auto name, assembled from whatever fields are present.
export function autoProjectName(r: NameableRecord): string {
  const noun = serviceNoun(r.serviceType);
  const date = shortDate(r.eventDate);
  const who = r.clientName?.trim();

  let base: string;
  if (who && noun) base = `${possessive(who)} ${noun}`;
  else if (noun) base = noun;
  else if (who) base = `${possessive(who)} Project`;
  else base = "Project";

  return date ? `${base} on ${date}` : base;
}

// The display name: a custom name when set, otherwise the auto name.
export function projectDisplayName(r: NameableRecord): string {
  return r.projectName?.trim() || autoProjectName(r);
}

// A session's name inside its booking, which already says whose it is: its
// own name when set, else the service's noun with its day when it names one
// ("Engagement on 5/2/2027"), else the noun, else "Session".
export function sessionName(r: NameableRecord): string {
  const own = r.projectName?.trim();
  if (own) return own;
  const noun = serviceNoun(r.serviceType);
  if (!noun) return "Session";
  const date = shortDate(r.eventDate);
  return date ? `${noun} on ${date}` : noun;
}

// Every session's name by its id, for sessions given in session order
// (sessionOrder in src/lib/bookings.ts): a name two or more of them share is
// numbered in that order ("Newborn Session (1)", "Newborn Session (2)"), so
// the owner's switcher and the couple's sections name each session the same
// way and no two alike.
export function sessionNames(sessions: readonly (NameableRecord & { id: string })[]): Map<string, string> {
  const base = sessions.map((s) => sessionName(s));
  const total = new Map<string, number>();
  for (const name of base) total.set(name, (total.get(name) ?? 0) + 1);
  const seen = new Map<string, number>();
  const names = new Map<string, string>();
  sessions.forEach((s, i) => {
    const name = base[i];
    if ((total.get(name) ?? 0) < 2) {
      names.set(s.id, name);
      return;
    }
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    names.set(s.id, `${name} (${n})`);
  });
  return names;
}

// The client's first name: the first word of their name, or undefined when
// there's no name. Each caller keeps its own fallback.
export function firstName(clientName?: string | null): string | undefined {
  return clientName?.trim().split(/\s+/)[0] || undefined;
}

// What a project's thread mail is about when it has no subject of its own
// ("Re: <label>"): the project's own name, else the client's, else "your
// project".
export function threadLabel(project: { projectName?: string | null; clientName?: string | null }): string {
  return project.projectName?.trim() || project.clientName?.trim() || "your project";
}

// How mail to the client names their project: its own name, else "your"
// and the service's noun in lower case ("your wedding", "your family
// session"), else "your project". Never the client's name, since the client
// is the one reading.
export function clientProjectLabel(project: { projectName?: string | null; serviceType?: string | null }): string {
  const name = project.projectName?.trim();
  if (name) return name;
  const noun = serviceNoun(project.serviceType ?? undefined)?.trim();
  return noun ? `your ${noun.toLowerCase()}` : "your project";
}
