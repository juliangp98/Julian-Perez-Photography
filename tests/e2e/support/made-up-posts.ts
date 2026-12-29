// Projects to start a journal post from, made up, with a word of its own planted
// in every place a project, its booking, its people, its messages, its files and
// its held answers keep something private. A word seen where it shouldn't be says
// which place it came from. Everything here is given as JSON would hold it, so
// a script in a process of its own can be handed the same.

import { discoveryGuide, guideQuestions, answerKey, tailoredKey } from "../../../src/lib/discovery-guides";
import { journalOffer, type PostProject } from "../../../src/lib/journal-offer";
import { peopleBySession } from "../../../src/lib/message-visibility";
import type { ClientMessage } from "../../../src/lib/messages";
import { projectPeople, type PeopleRecord } from "../../../src/lib/project-people";
import { getQuestionnaire } from "../../../src/lib/questionnaires";
import { readSections } from "../../../src/lib/retired-questions";
import { NOT_ASKED, type SharingFields } from "../../../src/lib/sharing";
import { nextSharing, sharingView, type SharingRow } from "../../../src/lib/sharing-words";

export const TODAY = "2026-12-01";
export const ID = "00000000-0000-4000-8000-000000000001";
export const OTHER_ID = "00000000-0000-4000-8000-000000000002";

export type Seed = Omit<PostProject, "statusHistory" | "locations"> &
  PeopleRecord &
  Omit<SharingRow, "statusHistory"> & {
    statusHistory?: { status?: string; changedAt?: string; note?: string; kind?: "note"; journal?: string }[];
    locations?: { label?: string; address?: string; notes?: string }[];
  } & Record<string, unknown>;
export type PostSeed = {
  record: Seed;
  near?: Seed[];
  booking?: { packageName?: string; sessions: Seed[] };
  messages?: Partial<ClientMessage>[];
  today?: string;
};

// A word no text holds by chance, for a place.
export const mark = (place: string) => `zq${place.replace(/[^a-z0-9]/gi, "").toLowerCase()}qz`;
export const marksIn = (text: string): string[] => [...new Set(text.toLowerCase().match(/zq[a-z0-9]+?qz/g) ?? [])].sort();

// "Sharing online" as a save would store it, with their words checked.
export function sharingOn(record: Seed, near: Seed[] = [], over: Partial<SharingFields> = {}, checked = true) {
  const fields = { ...NOT_ASKED, answer: "yes" as const, kids: "none" as const, ...over };
  return nextSharing(record, near, fields, checked, "2026-11-20T15:00:00.000Z");
}

export const offerOf = ({ record, near = [], booking, messages = [], today = TODAY }: PostSeed) =>
  journalOffer(
    {
      record,
      booking: booking ?? null,
      sharing: sharingView(record, near, (r) => String(r.projectName ?? r.id)),
      messages: messages as ClientMessage[],
      people: peopleBySession(
        record.id,
        projectPeople(record),
        new Map((booking?.sessions ?? []).filter((s) => s.id !== record.id).map((s) => [s.id, projectPeople(s)])),
      ),
      name: record.projectName ?? "The project",
    },
    today,
  );

// A finished project with nothing private to it, OK to post about.
export function plainProject(over: Partial<Seed> = {}, sharing: Partial<SharingFields> = {}): Seed {
  const record: Seed = {
    id: ID,
    clientName: "Avery Lane",
    email: "avery@example.com",
    serviceType: "weddings",
    package: "Signature",
    eventDate: "2026-06-06",
    status: "delivered",
    ...over,
  };
  return { ...record, onlineSharing: "onlineSharing" in over ? over.onlineSharing : sharingOn(record, [], sharing) };
}

// Every answer a form can hold, each with its place's word, and two it never
// asked.
export function markedAnswers(service: string, at = ""): Record<string, unknown> {
  const form = getQuestionnaire(service);
  const fields = form ? readSections(form).flatMap((s) => s.fields) : [];
  return {
    // One whose name has changed is left to a test of its own: it would give way
    // to the one it became.
    ...Object.fromEntries(
      fields.map((f) => [f.id, f.type === "file" ? JSON.stringify([{ url: `https://files.test/${mark(`file${at}`)}.jpg`, name: `${mark(`filename${at}`)}.jpg`, size: 1 }]) : mark(`answer${at}${f.id}`)]),
    ),
    unknownQuestion: mark(`unlisted${at}`),
    strayFile: JSON.stringify([{ url: `https://files.test/${mark(`stray${at}`)}.pdf`, name: `${mark(`strayname${at}`)}.pdf`, size: 1 }]),
  };
}

export const TAILORED = "What would make it feel like home?";
export const TAILORED_MONEY = "How does the $4,800 package sit with you?";
export const TAILORED_AGE = "How old are the kids now?";
export const TAILORED_FAMILY = "Any family dynamics around the ex?";

// The call, with an answer to every question its guide asks, to three only this
// client was asked, and to one of another guide's.
function markedCall(service: string, at = "") {
  const asks = guideQuestions(discoveryGuide(service)).map((q) => answerKey(q.section, q.question));
  const own = [TAILORED, TAILORED_MONEY, TAILORED_AGE, TAILORED_FAMILY];
  return {
    discovery: {
      answers: {
        ...Object.fromEntries(asks.map((key) => [key, mark(`call${at}${key}`)])),
        ...Object.fromEntries(own.map((ask) => [tailoredKey(ask), mark(`call${at}${tailoredKey(ask)}`)])),
        "investment.old-budget": mark(`callbudget${at}`),
        "people.kids-ages": mark(`callages${at}`),
      },
      asked: {
        ...Object.fromEntries(own.map((ask) => [tailoredKey(ask), ask])),
        "people.kids-ages": "If there are kids, how old are they?",
      },
      notes: mark(`callnotes${at}`),
      summary: Object.fromEntries(
        ["background", "event", "priorities", "logistics", "actions"].map((part) => [part, mark(`summary${at}${part}`)]),
      ),
    },
  };
}

// A project with a word in every column the store has for it. `at` tells one
// project's words from another's.
export function markedProject(service: string, { id = ID, at = "", sharing = {} }: { id?: string; at?: string; sharing?: Partial<SharingFields> } = {}): Seed {
  const word = (place: string) => mark(`${place}${at}`);
  const record: Seed = {
    id,
    clientName: `Zqfirst${at}qz Zqlast${at}qz`,
    email: `${word("email")}@example.com`,
    phone: "202-555-0101",
    partnerName: `Zqpartner${at}qz Zqpartnerlast${at}qz`,
    partnerEmail: `${word("partneremail")}@example.com`,
    ccEmails: [`${word("cc")}@example.com`],
    collaborators: [{ email: `${word("second")}@example.com`, name: word("secondname") }],
    status: "delivered",
    serviceType: service,
    package: word("package"),
    includedIn: word("included"),
    eventDate: "2026-06-06",
    secondaryDates: [{ label: word("otherdate"), date: "2026-06-05" }],
    locations: [
      { label: word("place"), address: `12 ${word("street")} Street, Arlington, VA 22201`, notes: word("placenotes") },
      { label: "Venue / location", address: word("typedplace") },
    ],
    guestCount: 137,
    planSummary: word("plan"),
    planSummaryHtml: `<p>${word("planhtml")}</p>`,
    documents: [{ id: "d1", label: word("link"), type: "gallery", url: `https://files.test/${word("linkurl")}` }],
    bundleId: "00000000-0000-4000-8000-0000000000aa",
    bundleLabel: word("bundlelabel"),
    addOns: [{ id: "a1", name: word("addon"), price: "$400" }],
    projectName: word("projectname"),
    paymentMethod: word("payment"),
    holdUntil: word("hold"),
    budget: word("budget"),
    source: word("source"),
    referral: word("referral"),
    inquiryMessage: word("inquiry"),
    followUpNote: word("followup"),
    todayDismissed: { [word("today")]: "handled" },
    aiResults: {
      triage: { result: { summary: word("triage") } },
      "shoot-brief": { result: { headline: word("brief") } },
      drafts: { result: [word("draft")] },
    },
    statusHistory: [
      { status: "delivered", changedAt: "2026-07-01T12:00:00Z", note: word("history") },
      { status: "delivered", kind: "note", changedAt: "2026-07-02T12:00:00Z", note: word("lognote"), journal: word("olddraft") },
    ],
    calls: markedCall(service, at) as never,
    questionnaireSnapshot: JSON.stringify(markedAnswers(service, at)),
    questionnairePendingService: service,
    questionnairePendingPdf: `https://files.test/${word("heldpdf")}.pdf`,
  };
  const saved = sharingOn(record, [], { note: word("sharingnote"), ...sharing });
  // Answers held for review say nothing about sharing, or the draft would wait.
  return { ...record, onlineSharing: saved, questionnairePending: JSON.stringify({ vibe: word("held"), babyName: word("heldname") }) };
}

// One message from each kind of sender on a thread, on this session and on
// another, each with its own word.
export function markedMessages(record: Seed, other: Seed): Partial<ClientMessage>[] {
  const from = (place: string, over: Partial<ClientMessage>): Partial<ClientMessage> => ({
    id: `m-${place}`,
    projectId: record.id,
    direction: "in",
    channel: "email",
    kind: "reply",
    status: "received",
    subject: mark(`subject${place}`),
    toAddr: "julian@example.com",
    bodyText: mark(`msg${place}`),
    attachments: [{ filename: `${mark(`attachment${place}`)}.pdf` }],
    sentAt: "2026-06-10T15:00:00Z",
    ...over,
  });
  const client = String(record.email);
  return [
    from("client", { fromAddr: client }),
    from("partner", { fromAddr: String(record.partnerEmail), sentAt: "2026-06-11T15:00:00Z" }),
    from("quoting", {
      fromAddr: client,
      sentAt: "2026-06-12T15:00:00Z",
      bodyText: `${mark("msgquoting")}\n\nOn Fri, Jun 5, 2026 at 3:00 PM Julian <julian@example.com> wrote:\n> ${mark("quotedmail")}\n> about the other session`,
    }),
    from("marked", { fromAddr: client, sentAt: "2026-06-13T15:00:00Z", bodyText: `> ${mark("quotedline")}\n${mark("msgmarked")}` }),
    from("held", { fromAddr: client, status: "unverified" }),
    from("cc", { fromAddr: `${mark("cc")}@example.com` }),
    from("second", { fromAddr: `${mark("second")}@example.com` }),
    from("stranger", { fromAddr: "someone@else.test" }),
    from("julian", { direction: "out", kind: "compose", status: "sent", fromAddr: "julian@example.com", toAddr: client }),
    from("othersession", { fromAddr: String(other.email), projectId: other.id }),
  ];
}

// A wedding in a booking with another session, every place marked in both.
export function markedBooking(service = "weddings", sharing: Partial<SharingFields> = {}): PostSeed {
  const record = markedProject(service, { sharing });
  const other = { ...markedProject("engagements-couples", { id: OTHER_ID, at: "sess2", sharing: { ...sharing, answer: "limits" } }), questionnairePending: undefined };
  // What the other session noted and wrote bears on this one, and he checked it.
  record.onlineSharing = sharingOn(record, [other], { note: mark("sharingnote"), ...sharing });
  return {
    record,
    near: [other],
    booking: { packageName: mark("bookingpackage"), sessions: [other, record] },
    messages: markedMessages(record, other),
  };
}

