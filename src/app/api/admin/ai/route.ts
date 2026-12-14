// POST /api/admin/ai: owner-only, on demand. One route for the AI tools that
// work on a project, chosen by `kind`:
// - "triage": assesses the project's inquiry (summary, fit, urgency, key
//   details) and saves it on the project;
// - "shoot-brief": turns the planning questionnaire into a shoot-day brief and
//   saves it on the project;
// - "plan-summary": drafts the plan summary the client sees, for the owner to
//   review in the edit form (not saved here);
// - "call-guide": fits the discovery-call guide to this client and saves it;
// - "call-summary": writes up the call from the notes typed during it, with
//   suggested field updates, for the owner to edit and save (not saved here);
// - "thread-summary": sums up the project's thread for Julian alone (where
//   things stand, what's decided, the open questions, what waits on him, the
//   key facts) and saves it with the rows it covers
//   (src/lib/ai/thread-summary.ts). Nothing else reads it.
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
import { AI_KINDS } from "@/lib/ai-results";
import {
  aiBasis,
  callGuideBasisText,
  projectFacts,
  withoutContacts,
  writerLabel,
} from "@/lib/ai/project-context";
import {
  readThreadSummary,
  summaryBasisText,
  THREAD_SUMMARY_ANSWER_TOKENS,
  threadSummaryRequest,
  type SavedThreadSummary,
} from "@/lib/ai/thread-summary";
import { listProjectMessages, type ClientMessage } from "@/lib/messages";
import { fromClient, senderLabel, summaryRow } from "@/lib/message-visibility";
import { personFor, projectPeople, type ProjectPeople } from "@/lib/project-people";
import { addressOf } from "@/lib/email/inbound";
import { threadEvents } from "@/lib/thread-events";
import { SUMMARY_PARTS } from "@/lib/calls";
import { getAnyService } from "@/lib/content";

const schema = z.object({
  projectId: z.string().min(1),
  kind: z.enum(AI_KINDS),
});

const none = { ok: true, generated: false };

// Who wrote a row the thread summary reads, as its prompt names them: Julian,
// the client or the partner (writerLabel); anyone else by their role on the
// project and the name the owner gave them or their mail gave, never by an
// address.
function summaryWriter(m: ClientMessage, people: ProjectPeople): string {
  if (m.direction === "out" || fromClient(m, people)) return writerLabel(m, people);
  const role = personFor(m.fromAddr, people);
  const given =
    role === "photographer"
      ? people.photographers.find((p) => addressOf(p.email) === addressOf(m.fromAddr ?? ""))?.name
      : undefined;
  const shown = m.fromAddr ? senderLabel(m.fromAddr) : "";
  const name = withoutContacts(given || (shown.includes("@") ? "" : shown)).trim().slice(0, 60);
  const who = role === "photographer" ? "Second photographer" : role === "cc" ? "Someone on the Cc list" : "Someone else";
  return name ? `${who} (${name})` : who;
}

// The thread summary, or null without a row to read. Every piece anyone
// wrote goes in without contact details; every part of the call summary is
// read (not only the parts a client email may use), each cut to its limit,
// since only Julian reads what comes of it. Throws AiParseError on an answer
// it can't use, an empty one included.
async function summarizeThread(record: ClientRecordFull, at: string): Promise<SavedThreadSummary | null> {
  const people = projectPeople(record);
  const rows = (await listProjectMessages(record.id)).filter((m) => summaryRow(m, people));
  if (!rows.length) return null;
  const call = record.calls?.discovery?.summary;
  const request = threadSummaryRequest({
    facts: projectFacts(record, "internal", { withPlan: false }),
    inquiry: withoutContacts(record.inquiryMessage ?? ""),
    call: SUMMARY_PARTS.flatMap((p) => {
      const text = call?.[p.key]?.trim();
      return text ? [{ label: p.label, text: withoutContacts(text) }] : [];
    }),
    events: threadEvents(record, "owner").map((e) => ({ ...e, text: withoutContacts(e.text) })),
    lines: rows.map((m) => ({
      id: m.id,
      sentAt: m.sentAt,
      writer: summaryWriter(m, people),
      text: withoutContacts(m.bodyText ?? ""),
    })),
    saved: record.aiResults?.["thread-summary"],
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
  const read = readThreadSummary(extractJsonObject(raw));
  if ("problem" in read) throw new AiParseError("Thread summary", read.problem);
  return {
    result: read.result,
    at,
    basis: aiBasis(summaryBasisText(request.through.ids)),
    through: request.through,
  };
}

export const POST = defineRoute({
  route: "admin/ai",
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
        const result = await buildShootBrief(record);
        made = result && {
          kind,
          saved: { result, at, basis: aiBasis(record.questionnaireSnapshot) },
        };
      } else if (kind === "call-guide") {
        const [messages, service] = await Promise.all([
          listProjectMessages(record.id),
          record.serviceType ? getAnyService(record.serviceType) : undefined,
        ]);
        const result = await buildCallGuide(record, messages, service);
        made = result && {
          kind,
          saved: {
            result,
            at,
            basis: aiBasis(callGuideBasisText(record, messages)),
          },
        };
      } else if (kind === "thread-summary") {
        const saved = await summarizeThread(record, at);
        made = saved && { kind, saved };
      } else if (kind === "call-summary") {
        const service = record.serviceType ? await getAnyService(record.serviceType) : undefined;
        const drafted = await summarizeCall(record, service);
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
          await saveAiResult(record.id, "thread-summary", made.saved);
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
