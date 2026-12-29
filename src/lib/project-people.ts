// The people on a project and what each may be: the client (the record's
// email and name), the partner (who reads, writes and signs in as the client
// does), the Cc list (addresses copied on the project's mail, with no portal
// access) and the second photographers. One address has one role on a
// project, read in this order: client, partner, second photographer, Cc
// (owner addresses are checked before any of them). Also who an email to the
// couple goes to, why an address can't be saved as the partner or on the Cc
// list, who is left once a surprise's partner is taken out, whether a project
// has or had a partner, whether an address is the studio's own, how a
// person's projects rank when their mail is filed, and an address list as a
// quoted Postgres array.
// Pure: no store, no settings, so the specs and every server path share it.
// Client components read CC_MAX from people-limits.ts instead, since this
// module reaches the mail parser.

import { CC_FULL, CC_MAX, PARTNER_LEFT_OUT, SURPRISE_REFUSAL } from "./people-limits";
import { addressOf, mailKey, plainAddress } from "./email/inbound";
import type { StudioMatch } from "./email/email-helpers";
import type { ThreadPeople, ThreadPerson } from "./email/thread-mail";

export { CC_FULL, CC_MAX, PARTNER_LEFT_OUT };

// What the people are read from: a project record (the admin's full read,
// the portal's projection or the thread's light read). Every field is
// optional, so a read from before the people columns existed reads as the
// client and the second photographers alone. The project's id and the email it
// was started from (sourceMailId, on the admin's read of one project or of a
// booking's sessions) give the founding row's key.
export type PeopleRecord = {
  id?: string | null;
  sourceMailId?: string | null;
  email?: string | null;
  clientName?: string | null;
  partnerEmail?: string | null;
  partnerName?: string | null;
  ccEmails?: readonly unknown[] | null;
  collaborators?: readonly { email?: unknown; name?: unknown }[] | null;
  collaboratorEmails?: readonly unknown[] | null;
};

// The people as projectPeople gives them: the Cc list is always a list, and
// on a project an email to julian@ started, the key that email's own row
// holds on its thread (isFoundingRow in src/lib/message-visibility.ts).
export type ProjectPeople = ThreadPeople & { cc: string[]; foundingKey?: string };

// Who an address is on a project.
export type PersonRole = "client" | "partner" | "photographer" | "cc";

// The people a visibility or naming rule reads.
type PeopleLike = Pick<ThreadPeople, "client" | "partner" | "cc"> & Partial<Pick<ThreadPeople, "photographers">>;

const bare = (value: string | null | undefined) => addressOf(value ?? "");
const isAddress = (value: string) => value.includes("@");
const unique = (list: string[]) => [...new Set(list)];

// A person as thread mail names them: their address and, when there is one,
// their name, trimmed.
function person(email: string, name?: string | null): ThreadPerson {
  const n = typeof name === "string" ? name.trim() : "";
  return n ? { email, name: n } : { email };
}

// The people on a project, from its record: the client (its email and client
// name), the partner (its partner email and partner name, only when an
// address is saved), the Cc list (its addresses, bare and once each) and the
// second photographers (each collaborator, with the name the owner gave them
// when there is one, then any address only the address list holds). With the
// record's id and the email it was started from, the founding row's key
// (mailKey: the project's own key for that email).
export function projectPeople(record: PeopleRecord): ProjectPeople {
  const photographers = new Map<string, ThreadPerson>();
  for (const c of record.collaborators ?? []) {
    const email = typeof c?.email === "string" ? c.email.trim() : "";
    if (!email || photographers.has(addressOf(email))) continue;
    photographers.set(addressOf(email), person(email, typeof c.name === "string" ? c.name : undefined));
  }
  for (const email of record.collaboratorEmails ?? []) {
    if (typeof email !== "string" || !email.trim() || photographers.has(addressOf(email))) continue;
    photographers.set(addressOf(email), { email });
  }
  const partnerEmail = record.partnerEmail?.trim();
  const cc = unique(
    (record.ccEmails ?? []).filter((a): a is string => typeof a === "string").map(bare).filter(isAddress),
  );
  return {
    client: person(record.email ?? "", record.clientName),
    ...(partnerEmail ? { partner: person(partnerEmail, record.partnerName) } : {}),
    cc,
    photographers: [...photographers.values()],
    ...(record.id && record.sourceMailId ? { foundingKey: mailKey(record.id, record.sourceMailId) } : {}),
  };
}

// The people an email may reach while the project is a surprise its partner
// must not learn of (isSurprise in src/lib/bundles.ts): the same, without the
// partner, whose address is left off the Cc list too. mailPeople in
// src/lib/bookings-store.ts says when; the full list still names the partner
// for the owner and keeps their address out of every other role.
export function withoutPartner<P extends PeopleLike>(people: P): P {
  const { partner, ...rest } = people;
  const theirs = bare(partner?.email);
  if (!isAddress(theirs)) return rest as P;
  return { ...rest, cc: (people.cc ?? []).filter((a) => bare(a) !== theirs) } as P;
}

// The activity note a partner taken off a project leaves, whether its log has
// one, and whether a project has a partner or had one taken off: either may
// hold a link to its form (openForm in src/lib/form-key.ts).
const PARTNER_REMOVED = "Partner email removed (";
export const partnerRemovedNote = (address: string) => `${PARTNER_REMOVED}${address}).`;
export const partnerTakenOff = (history: readonly { note?: string }[] | null | undefined): boolean =>
  (history ?? []).some((h) => !!h.note?.startsWith(PARTNER_REMOVED));
export const hadPartner = (project: {
  partnerEmail?: string | null;
  statusHistory?: readonly { note?: string }[] | null;
}): boolean => !!project.partnerEmail?.trim() || partnerTakenOff(project.statusHistory);

// Who an address is on the project: the client, the partner, a second
// photographer or someone on the Cc list, in that order, or undefined.
// Compared bare and in lower case; a blank address is nobody.
export function personFor(address: string | null | undefined, people: PeopleLike): PersonRole | undefined {
  const a = bare(address);
  if (!isAddress(a)) return undefined;
  if (a === bare(people.client.email)) return "client";
  if (people.partner && a === bare(people.partner.email)) return "partner";
  if (people.photographers?.some((p) => bare(p.email) === a)) return "photographer";
  if (people.cc?.some((c) => bare(c) === a)) return "cc";
  return undefined;
}

// Whether an address is the client's or the partner's.
export function isCouple(address: string | null | undefined, people: Pick<ThreadPeople, "client" | "partner">): boolean {
  const a = bare(address);
  if (!isAddress(a)) return false;
  return a === bare(people.client.email) || (!!people.partner && a === bare(people.partner.email));
}

// Who an email to the couple goes to, as bare addresses. To: the client,
// then the partner (a partner saved with the client's own address is one
// To). Cc: `cc` when given (a send's own list), else the saved list, less
// anyone in To, once each and at most CC_MAX. Everyone in `reached` (people
// who already had it) is left out of both. When To would be empty, both
// lists are: nobody gets a copy addressed only to them.
export function threadRecipients(
  people: Pick<ThreadPeople, "client" | "partner" | "cc">,
  { reached = [], cc }: { reached?: readonly string[]; cc?: readonly string[] } = {},
): { to: string[]; cc: string[] } {
  const gone = new Set(reached.map(bare));
  const couple = unique([bare(people.client.email), bare(people.partner?.email)].filter(isAddress));
  const to = couple.filter((a) => !gone.has(a));
  if (!to.length) return { to: [], cc: [] };
  const copied = unique([...(cc ?? people.cc ?? [])].map(bare).filter(isAddress))
    .filter((a) => !couple.includes(a) && !gone.has(a))
    .slice(0, CC_MAX);
  return { to, cc: copied };
}

// Why an address can't be the partner or join the Cc list. The people
// card's route, Compose's Keep and Compose's Cc show these as they are. On a
// booking, where the partner and the client's email are every session's, the
// Cc and second-photographer refusals found on another session name it.
export const PEOPLE_REFUSALS = {
  notPlain: "Enter one email address, like name@example.com.",
  noClient: "Add the client's email first.",
  client: "That's the client's own address.",
  partner: "That's the partner's address. Take it off there first.",
  cc: "That address is on the Cc list. Take it off there first.",
  photographer: "They have access as a second photographer. Take them off there first.",
  studio: "That's one of the studio's own addresses.",
  full: CC_FULL,
  ccOn: (session: string) => `That address is on the Cc list of ${session}. Take it off there first.`,
  photographerOn: (session: string) =>
    `They have access as a second photographer on ${session}. Take them off there first.`,
  surprise: SURPRISE_REFUSAL,
} as const;

// The reason an address can't be saved as the project's partner (`role`
// "partner") or added to its Cc list ("cc"), or null when it can. Checked in
// this order: not one plain address; the project has no client email; the
// client's own; the partner's (for the Cc list); on the Cc list (for the
// partner); a second photographer on this project; a studio address, or any
// address on a studio domain or the inbound domain (`studio`, from
// studioMatch); a sixth on the Cc list. The address already in that role
// (the same partner, or an address already on the list) is no refusal: saving
// it again changes nothing. `count: false` skips the full-list row and
// `photographer: false` the second-photographer row (Compose's own Cc list,
// which the send's body caps, and which may copy a photographer once).
// `session` names the project when it's another session of a booking than
// the one being changed, so its Cc and second-photographer refusals say
// where the address is.
export function peopleRefusal(
  address: string,
  role: "partner" | "cc",
  project: PeopleRecord,
  studio: StudioMatch,
  {
    count = true,
    photographer = true,
    session,
  }: { count?: boolean; photographer?: boolean; session?: string } = {},
): string | null {
  if (!plainAddress(address)) return PEOPLE_REFUSALS.notPlain;
  const a = bare(address);
  if (!project.email?.trim()) return PEOPLE_REFUSALS.noClient;
  const people = projectPeople(project);
  if (a === bare(people.client.email)) return PEOPLE_REFUSALS.client;
  const partner = people.partner ? bare(people.partner.email) : "";
  if (role === "cc" && a === partner) return PEOPLE_REFUSALS.partner;
  const listed = people.cc.includes(a);
  if (role === "partner" && listed) return session ? PEOPLE_REFUSALS.ccOn(session) : PEOPLE_REFUSALS.cc;
  if (photographer && people.photographers.some((p) => bare(p.email) === a)) {
    return session ? PEOPLE_REFUSALS.photographerOn(session) : PEOPLE_REFUSALS.photographer;
  }
  if (isStudioAddress(a, studio)) return PEOPLE_REFUSALS.studio;
  if (role === "cc" && count && !listed && people.cc.length >= CC_MAX) return PEOPLE_REFUSALS.full;
  return null;
}

// Whether an address is the studio's own: one of its addresses, or any
// address on one of its domains (`studio`, from studioMatch, which includes
// the inbound domain). Compared bare and in lower case, and by the whole
// domain, so a subdomain of a studio domain is not the studio's. A blank
// address is no one's.
export function isStudioAddress(address: string | null | undefined, studio: StudioMatch): boolean {
  const a = bare(address);
  if (!isAddress(a)) return false;
  const domain = a.split("@").pop() ?? "";
  return studio.addresses.some((s) => bare(s) === a) || studio.domains.some((d) => d.trim().toLowerCase() === domain);
}

// A person's projects in the order their mail is filed: their own open
// projects, then those they're the partner on, then their own lost leads,
// then the partner's. Each group keeps the order it came in (newest first,
// as the store reads them).
export function rankOwned<T extends { matchedBy: "client" | "partner"; status?: string | null }>(rows: readonly T[]): T[] {
  const rank = (r: T) => (r.status === "lost" ? 2 : 0) + (r.matchedBy === "partner" ? 1 : 0);
  return rows
    .map((r, i) => ({ r, i }))
    .sort((x, y) => rank(x.r) - rank(y.r) || x.i - y.i)
    .map(({ r }) => r);
}

// A list of addresses as a Postgres array literal with every element quoted
// ('{"a@x.com","b@y.com"}', '{}' for none), for an array filter that must
// not read an address as its own syntax. Each element is a plain address
// (plainAddress), so none holds a '"' or a '\'.
export function pgTextArray(list: readonly string[]): string {
  return "{" + list.map((a) => JSON.stringify(a)).join(",") + "}";
}
