// What happened on a project that isn't mail, as one-line rows among the
// messages on its thread: a document Julian shared or the couple uploaded,
// an invoice paid, the questionnaire answers coming in, and, for the owner
// alone, a move to another stage. Each reader has their own wording: the
// owner, the client, or the partner, who reads "You uploaded" for their own
// file. Notes never show, nor do documents the site files itself (the plan
// PDF, whose news is the answers coming in) or anything with no time kept.
// The client and the partner read only about what they can see: their
// documents, their payments and their answers. A booking's own contract and
// payments make events of their own (bookingEvents), on none of its sessions.
// Also the thread's items, messages and events merged by time, newest first,
// from one project or from a booking's sessions. Pure, so the admin page, the
// portal and the specs share it.

import type { BookingMoney } from "./bookings";
import type { ClientDocumentEntry, ClientRecordFull } from "./clients";
import { statusMoves } from "./client-status";
import { clientFirst, partnerFirst } from "./email/thread-mail";
import { normalizeEmail, studioDayEnd, studioDayOf } from "./field-format";
import { documentType, documentTypeLabel, statusTitle } from "./labels";
import type { ClientMessage } from "./messages";

// Who reads the thread: the owner, or one of the couple in the portal (View
// as client reads as the client).
export type ThreadReader = "owner" | "client" | "partner";

// One event row. `at` is an ISO time. A paid invoice is `dayOnly`: its time
// is the end of that studio day (STUDIO_TIME_ZONE), so it sorts after that
// day's mail, and it shows with its date alone.
export type ThreadEvent = { id: string; at: string; text: string; dayOnly?: boolean };

// A document as the events read it. Which of the couple uploaded it
// (uploadedAs) is absent on uploads from before it was kept.
type EventDocument = Pick<ClientDocumentEntry, "id" | "label" | "type" | "uploadedBy" | "uploadedAs" | "uploadedAt" | "paidAt">;

// What the events are read from: the owner's full record or the portal's
// projection (which has no activity log, so no moves). When the current
// answers came in (questionnaireAt) is absent on projects answered before it
// was kept, which then show no answers event.
export type ThreadEventsRecord = Partial<
  Pick<ClientRecordFull, "email" | "clientName" | "partnerEmail" | "partnerName" | "statusHistory">
> & {
  documents?: EventDocument[];
  questionnaireAt?: string;
};

// A moment as milliseconds, or NaN when it can't be read.
const timeOf = (iso: string | undefined) => (iso ? Date.parse(iso) : NaN);

// How a document is named on its row: its own label, else its kind's.
function labelOf(d: EventDocument): string {
  return d.label?.trim() || documentTypeLabel(d.type) || "a file";
}

// The first letter of a line in capitals, for a name that fell back to an
// address or to "the client".
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// A booking's session as the owner's thread reads its events: the couple as
// the session the thread is read from has them (`asked`), so one person reads
// one way on every row. Who is the client can differ between a booking's
// sessions; where it does, whose upload each document was is turned to match.
export function asCoupleOf<R extends ThreadEventsRecord>(session: R, asked: ThreadEventsRecord): R {
  const same = (a?: string, b?: string) => !!a && !!b && normalizeEmail(a) === normalizeEmail(b);
  const swapped = same(session.email, asked.partnerEmail) && !same(session.email, asked.email);
  const other = { client: "partner", partner: "client" } as const;
  return {
    ...session,
    email: asked.email,
    clientName: asked.clientName,
    partnerEmail: asked.partnerEmail,
    partnerName: asked.partnerName,
    ...(swapped
      ? { documents: session.documents?.map((d) => (d.uploadedAs ? { ...d, uploadedAs: other[d.uploadedAs] } : d)) }
      : {}),
  };
}

// The events on a project's thread for one reader, oldest first.
//   - A document with its upload time (uploadedAt): Julian's (uploadedBy
//     anything but "client") reads "Shared: <label>" to the owner and "I
//     shared <label>" to the couple; the couple's reads "<first> uploaded
//     <label>", "<first> (partner) uploaded" to the owner for the partner's,
//     and "You uploaded <label>" to whoever uploaded it; one from before
//     uploadedAs reads "Uploaded <label>" to everyone. A kind the site files
//     (addedBy "system": the plan PDF) makes none.
//   - An invoice paid (paidAt, a day): "Invoice paid: <label>", dayOnly.
//   - The answers coming in (questionnaireAt): one event, at the newest time.
//   - For the owner, each move in the activity log after the status the
//     project was created at (statusMoves, less its first entry): "Moved to
//     <stage>". Notes are never moves.
export function threadEvents(record: ThreadEventsRecord, reader: ThreadReader): ThreadEvent[] {
  const owner = reader === "owner";
  const clientName = sentence(clientFirst({ email: record.email ?? "", name: record.clientName }));
  const partnerName = sentence(partnerFirst({ email: record.partnerEmail ?? "", name: record.partnerName }));
  const events: ThreadEvent[] = [];

  (record.documents ?? []).forEach((d, i) => {
    const key = d.id ?? `at-${i}`;
    const label = labelOf(d);
    if (documentType(d.type)?.addedBy !== "system" && !Number.isNaN(timeOf(d.uploadedAt))) {
      let text: string;
      if (d.uploadedBy !== "client") text = owner ? `Shared: ${label}` : `I shared ${label}`;
      else if (!d.uploadedAs) text = `Uploaded ${label}`;
      else if (d.uploadedAs === reader) text = `You uploaded ${label}`;
      else if (d.uploadedAs === "partner") text = `${partnerName}${owner ? " (partner)" : ""} uploaded ${label}`;
      else text = `${clientName} uploaded ${label}`;
      events.push({ id: `doc-${key}`, at: new Date(timeOf(d.uploadedAt)).toISOString(), text });
    }
    if (d.type === "invoice" && d.paidAt) {
      const day = /^\d{4}-\d{2}-\d{2}$/.test(d.paidAt) ? d.paidAt : studioDayOf(d.paidAt);
      const at = day ? studioDayEnd(day) : "";
      if (at) events.push({ id: `paid-${key}`, at, text: `Invoice paid: ${label}`, dayOnly: true });
    }
  });

  if (!Number.isNaN(timeOf(record.questionnaireAt))) {
    events.push({
      id: "answers",
      at: new Date(timeOf(record.questionnaireAt)).toISOString(),
      text: owner ? "Questionnaire answers came in" : "Your questionnaire answers came in",
    });
  }

  if (owner) {
    statusMoves([...(record.statusHistory ?? [])])
      .slice(1)
      .forEach((e, i) => {
        if (!e.status || Number.isNaN(timeOf(e.changedAt))) return;
        events.push({
          id: `move-${i}`,
          at: new Date(timeOf(e.changedAt)).toISOString(),
          text: `Moved to ${statusTitle(e.status)}`,
        });
      });
  }

  return events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

// The events of a booking's own contract and payments for one reader (who may
// see them), worded as a session's are: the contract's link when it was added,
// and each payment paid. They belong to the booking, so the thread takes them
// as a part of their own with no session (ThreadPart).
export function bookingEvents(
  money: Pick<BookingMoney, "contractUrl" | "contractAddedAt" | "payments"> | undefined,
  reader: ThreadReader,
): ThreadEvent[] {
  if (!money) return [];
  const contract: EventDocument[] = money.contractUrl
    ? [{ id: "booking-contract", type: "contract", label: "", uploadedBy: "julian", uploadedAt: money.contractAddedAt }]
    : [];
  const payments = money.payments.map(
    (p): EventDocument => ({ id: p.id, type: "invoice", label: p.label, uploadedBy: "julian", paidAt: p.paidAt }),
  );
  return threadEvents({ documents: [...contract, ...payments] }, reader);
}

// One row of the thread: a message, or an event. On a booking's thread each
// row also names the session it's on (`projectId`, and `session`, its name,
// when the booking has two or more), so rows from several sessions keep
// apart.
export type ThreadItem = ({ type: "message"; message: ClientMessage } | { type: "event"; event: ThreadEvent }) & {
  projectId?: string;
  session?: string;
};

// One project's messages (oldest first, as the thread is read) and events,
// and on a booking the session they're on (none for the booking's own events,
// bookingEvents).
export type ThreadPart = {
  messages: ClientMessage[];
  events: ThreadEvent[];
  projectId?: string;
  session?: string;
};

// The thread's rows, messages and events merged by time, newest first. The
// messages come oldest first, as the thread is read. At the same moment an
// event shows above the message, as if it came just after it. A time that
// can't be read sorts as the oldest.
export function threadItems(messages: ClientMessage[], events: ThreadEvent[]): ThreadItem[] {
  return mergedThreadItems([{ messages, events }]);
}

// A thread read from several projects (a booking's sessions), each part's
// rows tagged with its session, merged by time as threadItems merges one
// project's.
export function mergedThreadItems(parts: readonly ThreadPart[]): ThreadItem[] {
  const tag = (p: ThreadPart) => ({
    ...(p.projectId ? { projectId: p.projectId } : {}),
    ...(p.session ? { session: p.session } : {}),
  });
  const items: ThreadItem[] = [
    ...parts.flatMap((p) => p.messages.map((message): ThreadItem => ({ type: "message", message, ...tag(p) }))),
    ...parts.flatMap((p) => p.events.map((event): ThreadItem => ({ type: "event", event, ...tag(p) }))),
  ];
  const time = (item: ThreadItem) => {
    const t = Date.parse(item.type === "message" ? item.message.sentAt : item.event.at);
    return Number.isNaN(t) ? -Infinity : t;
  };
  return items
    .map((item, order) => ({ item, order, t: time(item) }))
    .sort((a, b) => (a.t === b.t ? b.order - a.order : b.t > a.t ? 1 : -1))
    .map((x) => x.item);
}
