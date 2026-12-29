// POST /api/admin/ai: owner-only, on demand. One route for the AI tools that
// work on a project, chosen by `kind`:
// - "triage": assesses the project's inquiry (summary, fit, urgency, key
//   details) and saves it on the project;
// - "shoot-brief": turns the questionnaire, the call and the newest messages
//   with the couple into a shoot-day brief, and saves it on the project with
//   what it was written from (src/lib/ai/shoot-brief.ts). On a booking's
//   session the messages are the booking's, and a failed read of it is a 502
//   that saves nothing;
// - "plan-summary": drafts the plan summary the client sees, for the owner to
//   review in the edit form (not saved here);
// - "call-guide": fits the discovery-call guide to this client and saves it;
// - "call-summary": writes up the call from the notes typed during it, with
//   suggested field updates, for the owner to edit and save (not saved here);
// - "thread-summary": sums up the project's thread for Julian alone (where
//   things stand, what's decided, the open questions, what waits on him, the
//   key facts) and saves it with the rows it covers
//   (src/lib/ai/thread-summary.ts). Nothing else reads it. On a booking's
//   session it sums up the booking's one conversation and saves it on the
//   booking; a failed read of the booking is a 502 that saves nothing.
// None of them writes client email: Compose is the one place that's drafted.
// Answers `generated: false` when AI is off or there's nothing to work from.
// An answer that can't be used, one cut off before it began, and a request
// every model found too large (a 413) are a 502, and whatever was saved
// before stays.

export const runtime = "nodejs";

import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { apiError, defineRoute } from "@/lib/api-route";
import { getClientFull, saveAiResult, type ClientRecordFull } from "@/lib/clients";
import { bookingOf, saveBookingAiResult } from "@/lib/bookings-store";
import { listBookingMessages } from "@/lib/booking-thread";
import { currentSession, type BookingMoney, type BookingView } from "@/lib/bookings";
import { AnswerCutOff, TooLarge, aiEnabled, aiModel, extractJsonObject, generateText } from "@/lib/ai/ai";
import { TriageParseError } from "@/lib/ai/assess-inquiry";
import {
  AiParseError,
  assessProjectInquiry,
  buildCallGuide,
  buildShootBrief,
  draftPlanSummary,
  summarizeCall,
} from "@/lib/ai/project-ai";
import { briefBasisText, briefHasMaterial } from "@/lib/ai/shoot-brief";
import { AI_KINDS } from "@/lib/ai-results";
import {
  aiBasis,
  callGuideBasisText,
  projectFacts,
  promptBooking,
  withoutContacts,
  writerLabel,
  type PromptBooking,
} from "@/lib/ai/project-context";
import {
  readThreadSummary,
  savedThreadSummary,
  summaryBooking,
  summaryBasisText,
  THREAD_SUMMARY_ANSWER_TOKENS,
  threadSummaryRequest,
  type SavedThreadSummary,
} from "@/lib/ai/thread-summary";
import { listMessagesOf, type ClientMessage } from "@/lib/messages";
import { fromClient, peopleAt, senderLabel, summaryRow, type PeopleFor } from "@/lib/message-visibility";
import { personFor, projectPeople, type ProjectPeople } from "@/lib/project-people";
import { addressOf } from "@/lib/email/inbound";
import { asCoupleOf, bookingEvents, threadEvents, type ThreadEvent } from "@/lib/thread-events";
import { SUMMARY_PARTS } from "@/lib/calls";
import { getBundles } from "@/lib/bundle-catalog";
import { getAnyService } from "@/lib/content";
import { bundlesBeside } from "@/lib/bundles";

const schema = z.object({
  projectId: z.string().min(1),
  kind: z.enum(AI_KINDS),
});

const ROUTE = "admin/ai";

const none = { ok: true, generated: false };

// Who wrote a row the thread summary reads, as its prompt names them: Julian,
// the client or the partner (writerLabel, by `couple`, the people of the
// session the summary's facts are of, so the client in the facts is the
// client on every line, whichever session it was asked from); anyone else by
// their role on the row's own session and the name the owner gave them or
// their mail gave, never by an address.
function summaryWriter(m: ClientMessage, people: PeopleFor<ProjectPeople>, couple: ProjectPeople): string {
  if (m.direction === "out" || fromClient(m, people)) return writerLabel(m, couple);
  const own = peopleAt(people, m);
  const role = personFor(m.fromAddr, own);
  const given =
    role === "photographer"
      ? own.photographers.find((p) => addressOf(p.email) === addressOf(m.fromAddr ?? ""))?.name
      : undefined;
  const shown = m.fromAddr ? senderLabel(m.fromAddr) : "";
  const name = withoutContacts(given || (shown.includes("@") ? "" : shown)).trim().slice(0, 60);
  const who = role === "photographer" ? "Second photographer" : role === "cc" ? "Someone on the Cc list" : "Someone else";
  return name ? `${who} (${name})` : who;
}

// The prep brief, from the project and its conversation: a booking's own on one
// of its sessions, each line naming its session.
async function briefFrom(record: ClientRecordFull) {
  const [view, read] = await Promise.all([
    record.bundleId ? bookingOf(record, ROUTE) : null,
    listBookingMessages(record, { route: ROUTE }),
  ]);
  return buildShootBrief(record, {
    messages: read.messages,
    people: read.rowPeople,
    booking: promptBooking(view, read.sessions),
    session: !!view,
  });
}

// Every part of a project's discovery-call summary, without contact details
// (not only the parts a client email may use: only Julian reads what comes
// of it).
function callParts(record: ClientRecordFull | undefined): { label: string; text: string }[] {
  const call = record?.calls?.discovery?.summary;
  return SUMMARY_PARTS.flatMap((p) => {
    const text = call?.[p.key]?.trim();
    return text ? [{ label: p.label, text: withoutContacts(text) }] : [];
  });
}

// The sessions a booking's summary reads, in session order: the booking's
// sessions whose rows the thread read took in (the pair-checked ones), with
// the project's own record standing for its session.
function readSessions(
  record: ClientRecordFull,
  view: BookingView<ClientRecordFull>,
  read: readonly string[],
): ClientRecordFull[] {
  const sessions = view.sessions.filter((s) => read.includes(s.id)).map((s) => (s.id === record.id ? record : s));
  return sessions.some((s) => s.id === record.id) ? sessions : [...sessions, record];
}

// Every session's owner events, oldest first, each named by its session on a
// booking of two or more ("Engagement: Moved to Booked"), the couple named as
// the session the facts are of has them (`current`), without contact details.
// The booking's own contract and payments (`money`) are among them, on no
// session.
function sessionEvents(
  sessions: readonly ClientRecordFull[],
  current: ClientRecordFull,
  named: PromptBooking | undefined,
  money: BookingMoney | undefined,
): ThreadEvent[] {
  const names = new Map(named?.sessions.map((s) => [s.id, s.name]));
  const own = sessions.flatMap((s) =>
    threadEvents(asCoupleOf(s, current), "owner").map((e) => {
      const name = names.get(s.id);
      return {
        ...e,
        id: sessions.length > 1 ? `${s.id}:${e.id}` : e.id,
        text: withoutContacts(name ? `${name}: ${e.text}` : e.text),
      };
    }),
  );
  const ofBooking = bookingEvents(money, "owner").map((e) => ({ ...e, text: withoutContacts(e.text) }));
  return [...own, ...ofBooking].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

// When a session was made, for "first made" (one with no time sorts first).
const madeAt = (s: Pick<ClientRecordFull, "createdAt">) => Date.parse(s.createdAt ?? "") || 0;

// The thread summary, or null without a row to read, with the booking it's
// for on a booking's session. On a booking it reads every session's rows
// (each judged by its own session's people), the current session's facts
// with a line naming each session and the booking's own terms and payments,
// the inquiry and the call summary of the first-made session that has each,
// and every session's events and the booking's; a one-off reads its own.
// Every piece anyone wrote goes in without contact details, each cut to its
// limit. A failed read of the booking throws, so nothing is summed up or
// saved from part of it. Throws AiParseError on an answer it can't use, an
// empty one included.
async function summarizeThread(
  record: ClientRecordFull,
  at: string,
): Promise<{ saved: SavedThreadSummary; bookingId?: string } | null> {
  const [view, read] = await Promise.all([
    record.bundleId ? bookingOf(record, ROUTE) : null,
    listBookingMessages(record, { route: ROUTE }),
  ]);
  const bookingId = read.booking?.id;
  // The booking changed between the two reads (a session joined or left):
  // nothing is summed up from a mix of them.
  if (bookingId && view?.booking.id !== bookingId) {
    throw new Error("The booking changed while its thread was read");
  }
  const rows = read.messages.filter((m) => summaryRow(m, read.rowPeople));
  if (!rows.length) return null;
  const booked = bookingId ? summaryBooking(view, read.sessions) : null;
  const sessions = booked ? readSessions(record, booked, read.sessions) : [record];
  const named = promptBooking(booked, read.sessions);
  // The facts of where the booking stands now; the inquiry and the call of
  // the first-made session that has each (a session added later can sort
  // earlier by its date).
  const current = booked ? (currentSession(sessions) ?? record) : record;
  const couple = projectPeople(current);
  const byMade = [...sessions].sort((a, b) => madeAt(a) - madeAt(b));
  const asked = byMade.find((s) => s.inquiryMessage?.trim());
  const called = byMade.find((s) => callParts(s).length);
  const request = threadSummaryRequest({
    facts: projectFacts(current, "internal", {
      withPlan: false,
      booking: named,
      money: booked?.booking.money,
      session: !!view,
    }),
    inquiry: withoutContacts(asked?.inquiryMessage ?? ""),
    call: callParts(called),
    events: sessionEvents(sessions, current, named, booked?.booking.money),
    lines: rows.map((m) => ({
      id: m.id,
      sentAt: m.sentAt,
      writer: summaryWriter(m, read.rowPeople, couple),
      text: withoutContacts(m.bodyText ?? ""),
    })),
    saved: savedThreadSummary(record, booked?.booking),
    ...(booked ? { sessions: read.sessions } : {}),
  });
  const raw = await generateText({
    system: request.system,
    prompt: request.prompt,
    maxTokens: THREAD_SUMMARY_ANSWER_TOKENS,
    roomToReason: true,
    temperature: 0.3,
  });
  // An empty answer is a failed one, not a thread with nothing to sum up.
  if (!raw) throw new AiParseError("Thread summary", { reason: "unreadable", fields: [] });
  const answer = readThreadSummary(extractJsonObject(raw));
  if ("problem" in answer) throw new AiParseError("Thread summary", answer.problem);
  return {
    saved: {
      result: answer.result,
      at,
      basis: aiBasis(summaryBasisText(request.through.ids)),
      through: request.through,
    },
    ...(booked ? { bookingId: booked.booking.id } : {}),
  };
}

// Saves a thread summary where the panel reads it: on the booking for a
// booking's session, else on the project. A store without the booking's
// place for it (a deploy ahead of its SQL) saves it on the session, as
// before bookings, and says so at warning. Throws when it can't be saved.
async function saveThreadSummary(projectId: string, bookingId: string | undefined, saved: SavedThreadSummary) {
  if (!bookingId) return saveAiResult(projectId, "thread-summary", saved);
  const { outcome } = await saveBookingAiResult(bookingId, "thread-summary", saved);
  if (outcome === "saved") return;
  if (outcome === "missing") throw new Error("No booking to save the summary on");
  Sentry.captureMessage("A booking's thread summary was saved on its session: the store can't keep it on the booking yet", {
    level: "warning",
    tags: { route: ROUTE, stage: "booking-summary" },
  });
  await saveAiResult(projectId, "thread-summary", saved);
}

export const POST = defineRoute({
  route: ROUTE,
  auth: "admin",
  schema,
  rateLimit: { max: 20, windowMs: 60_000 },
  failure: { status: 502, error: "Couldn't do that right now. Try again." },
  tags: ({ kind }) => ({ model: aiModel(), kind }),
  run: async ({ projectId, kind }) => {
    if (!aiEnabled()) return none;
    const record = await getClientFull(projectId);
    if (!record) return none;

    let made;
    try {
      const at = new Date().toISOString();
      if (kind === "triage") {
        const result = await assessProjectInquiry(record);
        made = result && {
          kind,
          saved: { result, at, basis: aiBasis(record.inquiryMessage) },
        };
      } else if (kind === "shoot-brief") {
        const built = briefHasMaterial(record) ? await briefFrom(record) : null;
        made = built && { kind, saved: { ...built, at, basis: aiBasis(briefBasisText(record)) } };
      } else if (kind === "call-guide") {
        const [messages, service, bundles] = await Promise.all([
          listMessagesOf([record.id]),
          record.serviceType ? getAnyService(record.serviceType) : undefined,
          getBundles(),
        ]);
        const result = await buildCallGuide(record, messages, service, bundlesBeside(bundles.offered, record.serviceType));
        made = result && {
          kind,
          saved: {
            result,
            at,
            basis: aiBasis(callGuideBasisText(record, messages)),
          },
        };
      } else if (kind === "thread-summary") {
        const summary = await summarizeThread(record, at);
        made = summary && { kind, ...summary };
      } else if (kind === "call-summary") {
        const [service, bundles] = await Promise.all([
          record.serviceType ? getAnyService(record.serviceType) : undefined,
          getBundles(),
        ]);
        // A bundle's name is offered only outside a booking, as in Details.
        const beside = record.bundleId ? [] : bundlesBeside(bundles.offered, record.serviceType);
        const drafted = await summarizeCall(record, service, beside);
        return drafted ? { ok: true, generated: true, ...drafted } : none;
      } else {
        const summary = await draftPlanSummary(record);
        return summary ? { ok: true, generated: true, summary } : none;
      }
    } catch (err) {
      const unusable = err instanceof TriageParseError || err instanceof AiParseError;
      const tooLarge = err instanceof TooLarge;
      if (!unusable && !tooLarge && !(err instanceof AnswerCutOff)) throw err;
      // The model returned something unusable, ran out of room before it
      // wrote anything, or every model found the request too large for its
      // per-minute limit: a soft failure, reported as a warning. The report
      // says why (no JSON, most often a reply cut off at its limit; the wrong
      // shape; cut off before it began; or too large) and which fields, never
      // the text. Nothing is saved, so what was saved before stays.
      Sentry.captureException(err, {
        tags: {
          route: "admin/ai",
          stage: "parse",
          kind,
          model: aiModel(),
          reason: unusable ? err.problem?.reason : tooLarge ? "too-large" : "cut-off",
        },
        extra: { fields: unusable ? err.problem?.fields : [] },
        level: "warning",
      });
      return apiError(502, "Couldn't read the AI's answer. Try again.");
    }
    if (!made) return none;

    // Saving is half this kind's job: a failure is reported on its own, and
    // the answer isn't shown as saved when it wasn't. Each kind saves under
    // its own key.
    try {
      switch (made.kind) {
        case "triage":
          await saveAiResult(record.id, "triage", made.saved);
          break;
        case "shoot-brief":
          await saveAiResult(record.id, "shoot-brief", made.saved);
          break;
        case "call-guide":
          await saveAiResult(record.id, "call-guide", made.saved);
          break;
        case "thread-summary":
          await saveThreadSummary(record.id, made.bookingId, made.saved);
          break;
        default: {
          // A kind with no case here fails to compile.
          const unsaved: never = made;
          void unsaved;
          throw new Error("No saved place for this kind");
        }
      }
    } catch (err) {
      Sentry.captureException(err, { tags: { route: "admin/ai", stage: "save", kind } });
      return apiError(502, "Couldn't save it. Try again.");
    }
    return { ok: true, generated: true, saved: made.saved };
  },
});
