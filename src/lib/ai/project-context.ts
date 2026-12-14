// The one place a project is turned into facts for an AI prompt, in two tiers:
//
// - "client": what may end up in words a client reads (a plan summary, an
//   email draft). Never the budget, the referral, the owner's notes, or the
//   client's email and phone. What the client wrote themselves (the inquiry,
//   their messages, their answers) may be read beside it, without contact
//   details (withoutContacts), by a draft written back to them.
// - "internal": what only Julian reads (an assessment, a shoot brief). Adds
//   the budget, how they found him, where the project came from and its status.
//
// A fact that isn't known is said so ("not provided"), so a model never fills
// the gap itself.
//
// Nothing a client wrote or can edit (their names, the project's name, the
// venue, their messages and answers) can form a link marker ("[[portal]]",
// src/lib/email/link-markers.ts) in a prompt: at the client tier those facts
// pass through withoutMarkers, and so does everything withoutContacts cleans.
//
// The conversation is read with the project's people (projectPeople), so the
// partner's writing is in it and labelled as theirs, by the sender's address
// against the record and never by an address of its own: a prompt carries no
// contact details.

import "server-only";
import { createHash } from "node:crypto";
import type { ClientRecordFull } from "@/lib/clients";
import type { ClientMessage } from "@/lib/messages";
import { conversation, isConversation, type VisibilityPeople } from "@/lib/message-visibility";
import { daysUntil, formatEventDate } from "@/lib/field-format";
import { firstName, projectDisplayName, serviceNoun } from "@/lib/project-name";
import { personFor, projectPeople } from "@/lib/project-people";
import { formatReferral } from "@/lib/referral";
import { sourceLabel, statusTitle } from "@/lib/labels";
import { CLIENT_STATUS_CLIENT_LABEL, type ClientStatus } from "@/lib/client-status";
import { buildAnswerDigest } from "@/lib/questionnaire-digest";
import { withoutMarkers } from "@/lib/email/link-markers";

export type ContextTier = "client" | "internal";

export function projectFacts(
  record: ClientRecordFull,
  tier: ContextTier,
  // The plan summary already written; left out when drafting a new one.
  { withPlan = true }: { withPlan?: boolean } = {},
): string[] {
  const noun = serviceNoun(record.serviceType)?.toLowerCase();
  const days = daysUntil(record.eventDate);
  const when =
    days == null ? "" : days >= 0 ? ` (in ${days} days)` : ` (${Math.abs(days)} days ago)`;
  const venue = record.locations?.[0]?.label || record.locations?.[0]?.address;
  // What the client wrote or can edit, kept from forming a link marker where
  // the prompt may carry markers.
  const theirs = (text: string) => (tier === "client" ? withoutMarkers(text) : text);
  const facts: (string | false | undefined)[] = [
    `Project: ${theirs(projectDisplayName(record))}`,
    `Service: ${noun ?? "not specified"}`,
    `Client: ${record.clientName ? theirs(record.clientName) : "not provided"}`,
    record.partnerName && `Partner: ${theirs(record.partnerName)}`,
    record.eventDate
      ? `Event date: ${formatEventDate(record.eventDate)}${when}`
      : "Event date: not provided",
    `Venue / location: ${venue != null ? theirs(venue) : "not provided"}`,
    record.guestCount != null && `Guest count: ${record.guestCount}`,
    record.package && `Package: ${record.package}`,
    tier === "client"
      ? record.status &&
        CLIENT_STATUS_CLIENT_LABEL[record.status as ClientStatus] &&
        `Current stage: ${CLIENT_STATUS_CLIENT_LABEL[record.status as ClientStatus]}`
      : `Status: ${statusTitle(record.status) || "not set"}`,
    withPlan && record.planSummary?.trim() && `Plan summary: ${record.planSummary.trim()}`,
  ];
  if (tier === "internal") {
    facts.push(
      `Budget: ${record.budget || "not provided"}`,
      `How they found Julian: ${record.referral ? formatReferral(record.referral, undefined) : "not provided"}`,
      record.source && `Came in through: ${sourceLabel(record.source)}`,
    );
  }
  return facts.filter((f): f is string => !!f);
}

// The planning questionnaire's answers as "Label: value" lines under their
// sections, without the client's contact details, or null before one is
// submitted. Both tiers may read it: the client wrote it for Julian to plan
// from. At the client tier, how they found Julian stays out as well.
export function projectAnswers(
  record: ClientRecordFull,
  { tier = "internal" }: { tier?: ContextTier } = {},
): string | null {
  return record.questionnaireSnapshot?.trim()
    ? buildAnswerDigest(record.serviceType, record.questionnaireSnapshot, { forClient: tier === "client" })
    : null;
}

// Facts as a bulleted block for a prompt.
export function factLines(facts: string[]): string {
  return facts.map((f) => `- ${f}`).join("\n");
}

// A short fingerprint of the text an AI result was made from: what the
// assessment read (the inquiry message) or the brief (the questionnaire
// answers). A saved result whose fingerprint no longer matches the project is
// out of date.
export function aiBasis(text: string | undefined): string {
  return createHash("sha256").update((text ?? "").trim()).digest("hex").slice(0, 16);
}

// Whether a saved result was made from what the project holds now. One saved
// without a fingerprint counts as current.
export function isCurrent(
  saved: { basis?: string } | undefined,
  text: string | undefined,
): boolean {
  return !!saved && (!saved.basis || saved.basis === aiBasis(text));
}

// Text a client wrote, with email addresses, links and phone numbers taken out
// (a model never needs them), and no run of brackets left to form a link
// marker (withoutMarkers).
export function withoutContacts(text: string): string {
  return withoutMarkers(
    text
      .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
      .replace(/https?:\/\/\S+/g, "[link]")
      .replace(/(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g, "[phone]"),
  );
}

// The conversation with the couple, and the message a reply answers, are
// read in src/lib/message-visibility.ts, which is pure, so the thread's Reply
// and the specs share them with the prompts.
export { conversation, replyTarget } from "@/lib/message-visibility";

// Whether a message of the couple's was written by the partner.
export function fromPartner(m: Pick<ClientMessage, "direction" | "fromAddr">, people: VisibilityPeople): boolean {
  return m.direction === "in" && personFor(m.fromAddr, people) === "partner";
}

// How a prompt labels a line of the conversation: "Julian" for his, the
// partner's as "Partner (<first name>)" ("Partner" with no name saved), and
// the client's, or anything else, as "Client". The partner's name can't form
// a link marker.
export function writerLabel(m: Pick<ClientMessage, "direction" | "fromAddr">, people: VisibilityPeople): string {
  if (m.direction === "out") return "Julian";
  if (!fromPartner(m, people)) return "Client";
  const first = firstName(people.partner?.name);
  return first ? `Partner (${withoutMarkers(first)})` : "Partner";
}

// The newest `count` messages of the conversation, oldest first, as
// "Client: …" / "Partner (Sam): …" / "Julian: …" lines without contact
// details, each cut to `each` characters.
export function conversationLines(
  messages: ClientMessage[],
  people: VisibilityPeople,
  { count = 6, each = 600, clientView = false }: { count?: number; each?: number; clientView?: boolean } = {},
): string {
  const recent = conversation(messages, people, { clientView }).slice(-count);
  if (!recent.length) return "(No messages yet.)";
  return recent
    .map((m) => `${writerLabel(m, people)}: ${withoutContacts(m.bodyText ?? "").trim().slice(0, each)}`)
    .join("\n\n");
}

// What the tailored call guide was made from: the inquiry, the newest message
// of the conversation (see isConversation) and the questionnaire. Any of them
// changing makes it out of date.
export function callGuideBasisText(record: ClientRecordFull, messages: ClientMessage[]): string {
  const people = projectPeople(record);
  const newest = messages.filter((m) => isConversation(m, people)).at(-1)?.id;
  return [record.inquiryMessage ?? "", newest ?? "", record.questionnaireSnapshot ?? ""].join("\u0000");
}
