"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { AssistContext } from "@/components/forms/AssistedTextarea";
import SendLines from "@/components/forms/SendLines";
import ThankYouHeading from "@/components/forms/ThankYouHeading";
import { dropKept, keep, readKept, sendFor, type KeptSend } from "@/components/forms/kept";
import { openingAnswers } from "@/components/forms/opening-answers";
import ReferralField from "@/components/forms/questionnaire/ReferralField";
import FieldRenderer from "@/components/forms/questionnaire/FieldRenderer";
import EarlierNotice from "@/components/forms/questionnaire/EarlierNotice";
import {
  answersToShare,
  changesFrom,
  changesToSend,
  draftStands,
  planAnswers,
  postedAnswers,
  withBlanks,
  withChanges,
  withDraft,
  type Changes,
} from "@/components/forms/questionnaire/saved-answers";
import type { Value } from "@/components/forms/questionnaire/types";
import type { Earlier } from "@/lib/form-key";
import { scrollBehavior } from "@/lib/motion";
import {
  firstUnanswered,
  isBlankAnswer,
  offeredAnswers,
  shownSections,
  type Answers,
} from "@/lib/questionnaire-merge";
import type { SiblingForm } from "@/lib/questionnaire-bundles";
import { askedField, isAnswerEmpty, type Field, type Questionnaire } from "@/lib/questionnaire-rules";
import { BOOKING_FORM_OMITS } from "@/lib/booking-fields";
import { titleCaseSlug } from "@/lib/labels";
import { ANSWER_MAX, tooLongLine } from "@/lib/answer-limit";
import { PLAN_PDF_ROUTE, planPdfFor } from "@/lib/plan-pdfs";
import { postForFile, postForm } from "@/lib/post-json";
import { thankYouCalls } from "@/lib/project-links";
import { tooLongAnswer } from "@/lib/questionnaire-input";
import { isRecordId } from "@/lib/record-id";
import type { SiteSettings } from "@/lib/types";
import Panel from "@/components/ui/Panel";
import Button from "@/components/ui/Button";
import Label from "@/components/ui/Label";
import { halfTyped } from "@/components/ui/fields/DateField";
import { REPLY_WITHIN } from "@/lib/site-settings-data";

// Three of the four Square call URLs (post-questionnaire wrap-up needs
// everything except the top-of-funnel discovery call). Taken from
// `SiteSettings["calls"]` so the shape can't drift from the parent.
type QuestionnaireCalls = Pick<
  SiteSettings["calls"],
  "planningCall" | "weddingTimelineCall" | "venueWalkthrough"
>;

type Status = "idle" | "submitting" | "success" | "error";
// A sibling's keyed link, by service, as the route answers a trusted submit
// with it: a bundle sibling's, or on a booking's session another of its
// sessions', in the order to offer them. A session's comes with its name and
// what it carries (siblingForm), since the page knows only the bundle's.
type SiblingKeys = Record<string, { project: string; key: string } & Partial<SiblingForm>>;

// Whether two email answers are the same address, as typed in any case.
function sameEmail(a: unknown, b: unknown): boolean {
  return typeof a === "string" && typeof b === "string" && !!a.trim() && a.trim().toLowerCase() === b.trim().toLowerCase();
}

// The sibling links of a route's answer, keeping only well-formed entries. One
// without a name or what it carries still counts.
function siblingKeysOf(value: unknown): SiblingKeys {
  if (!value || typeof value !== "object") return {};
  const keys: SiblingKeys = {};
  for (const [service, link] of Object.entries(value as Record<string, unknown>)) {
    const { project, key, noun, carries } = (link ?? {}) as Record<string, unknown>;
    if (typeof project === "string" && isRecordId(project) && typeof key === "string" && key) {
      keys[service] = {
        project,
        key,
        ...(typeof noun === "string" && noun ? { noun } : {}),
        ...(Array.isArray(carries) && carries.every((id) => typeof id === "string") ? { carries } : {}),
      };
    }
  }
  return keys;
}

// How long a PDF's address lasts once it's done with, so the tab or the
// download that was given it has time to read it.
const PDF_KEPT_MS = 60_000;

const releaseLater = (url: string) => setTimeout(() => URL.revokeObjectURL(url), PDF_KEPT_MS);

// The entries a draft is kept as in the browser, under one scope: the
// answers, the values the form was prefilled with, when the visitor last
// changed one, and the last send (kept.ts).
const draftKeys = (scope: string) => ({
  draft: `questionnaire-draft-${scope}`,
  prefilled: `questionnaire-prefilled-${scope}`,
  saved: `questionnaire-saved-${scope}`,
  send: `questionnaire-send-${scope}`,
});
// The ones a form keeps that opened signed in with the project's earlier
// answers. Only such a form reads them.
const signedInKeys = (scope: string) => ({
  changes: `questionnaire-changes-${scope}`,
  send: `questionnaire-changes-send-${scope}`,
});

const NO_DETAILS: Answers = {};

export default function QuestionnaireForm({
  questionnaire,
  prefill,
  details = NO_DETAILS,
  earlier,
  calls,
  siblings: matching,
  projectId,
  formKey,
  bookingForm = false,
  aiEnabled = false,
}: {
  questionnaire: Questionnaire;
  // What the form opens with: the project's own word, and what the address
  // carries for the questions the project has no answer to.
  prefill?: Answers;
  // The project's own details, for a link with its key or its client or
  // partner signed in. None for any other form.
  details?: Answers;
  // What the project's answers let this visitor see: the answers themselves
  // when its client or partner is signed in, and from the emailed link only
  // which questions they answer and open. None without either, and on a
  // project with no answers. A form opened short (openForm) isn't told whether
  // there are any, and asks everything.
  earlier?: Earlier;
  // Call-booking CTAs shown on the success screen. Passed from the
  // parent server page so the client bundle doesn't pull siteSettings
  // (Sanity-backed and async — not awaitable from a client component).
  calls: QuestionnaireCalls;
  // The questionnaires that match this one, for the thank-you to go on to.
  // Worked out by the page (siblingForm), so the browser loads this form alone.
  siblings: ({ slug: string } & SiblingForm)[];
  // Optional project id (from a completion link's `?project=`) so the
  // submission attaches to that exact project rather than matching by email.
  projectId?: string;
  // The project's key, from the link or for its client or partner signed in,
  // posted beside the project's id: with it the answers are trusted there
  // (src/lib/form-key.ts).
  formKey?: string;
  // Opened as a booking's session's keyed form, which leaves out the package
  // and "Related sessions" (the page passes the questionnaire without them):
  // posted with the answers and the plan PDF requests, so they're checked
  // the same way.
  bookingForm?: boolean;
  // Whether to offer the "Help me write this" assist on textarea fields.
  aiEnabled?: boolean;
}) {
  // The project the form was opened for, when its link named one.
  const project = projectId && isRecordId(projectId) ? projectId : undefined;
  // Signed in as the project's client or partner, the form shows their
  // earlier answers. From the emailed link it shows none, and `kept` says
  // which questions they answer and open. An email comes with every send, so
  // it never counts as answered already.
  const signedIn = earlier?.by === "signed-in" ? earlier : undefined;
  const kept = useMemo(
    () =>
      earlier?.by === "link"
        ? { ...earlier.kept, answered: earlier.kept.answered.filter((id) => id !== "email") }
        : undefined,
    [earlier],
  );
  // What the project itself gave, which a change is told from: never what the
  // address or a draft did.
  const base = signedIn ? signedIn.answers : details;
  const short = earlier?.by === "short";
  const projectGave = !!earlier || Object.keys(details).length > 0;
  // Drafts are kept per project, so the forms of two projects of one service
  // never share answers in a browser; a form with no project keeps the
  // service's own draft. A signed-in form with earlier answers keeps only
  // what the visitor changed (saved-answers.ts), under keys of its own.
  const draftScope = project ? `${questionnaire.slug}:${project}` : questionnaire.slug;
  const keys = draftKeys(draftScope);
  const ownKeys = signedInKeys(draftScope);
  // The last send's id and answers (kept.ts), beside the draft.
  const sendKey = signedIn ? ownKeys.send : keys.send;
  const lastSend = useRef<KeptSend | null>(null);
  // The questions changed in a send that failed and may have arrived all the
  // same (changesToSend), for as long as the page is open.
  const unsure = useRef<string[]>([]);
  // The answers the form opened on, and when the draft they came from was
  // last changed: saving again what nobody touched isn't a change.
  const openedOn = useRef<Answers | null>(null);
  const changedAt = useRef<string | null>(null);
  // What the link and the project give, without a choice this form doesn't offer.
  const [given] = useState<Answers>(() => offeredAnswers(prefill ?? {}, questionnaire));
  const [state, setState] = useState<Answers>(given);
  const prefilled = useRef<Answers>(given);
  const [sectionIndex, setSectionIndex] = useState(0);
  const [status, setStatus] = useState<Status>("idle");
  // Whether the answers were applied to the project the link named.
  const [attached, setAttached] = useState(false);
  // Whether the answers came without the project's link (the route answers
  // alike whatever became of them): the thank-you then says Julian will add
  // them, rather than that they're saved.
  const [withJulian, setWithJulian] = useState(false);
  // The keyed links of the bundle siblings, by service, after a trusted
  // submit.
  const [siblingKeys, setSiblingKeys] = useState<SiblingKeys>({});
  // Whether those are a booking's other sessions (the route says so): then
  // they're the only links offered, none included.
  const [bookingSiblings, setBookingSiblings] = useState(false);
  // Whether the confirmation email went out with the plan PDF attached.
  const [planEmailed, setPlanEmailed] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // How many sends have failed (SendLines).
  const [failed, setFailed] = useState(0);
  const [hydrated, setHydrated] = useState(false);
  const [pdfDownloading, setPdfDownloading] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  // The last preview's address, and the answers it was made from: its link
  // shows only while those are the form's.
  const [preview, setPreview] = useState<{ url: string; of: Answers } | null>(null);
  // Displayed beneath the Download / Preview buttons on the success
  // screen when a PDF generation attempt fails. Separate from the form's
  // primary `errorMsg` so a post-submit PDF hiccup doesn't overwrite
  // the submission's own status.
  const [pdfErrorMsg, setPdfErrorMsg] = useState<string | null>(null);
  // Preserve submitted answers for the PDF download button after localStorage is cleared.
  const [submittedAnswers, setSubmittedAnswers] = useState<Answers | null>(
    null,
  );
  // What the thank-you's links to matching questionnaires carry.
  const [sharedAnswers, setSharedAnswers] = useState<Answers | null>(null);

  // The sections the form shows, each with only the questions it shows, by
  // the rules the submit is checked with. The index is clamped, so navigation
  // never points at a section that just disappeared.
  const visibleSections = useMemo(() => shownSections(questionnaire, state, kept), [questionnaire, state, kept]);

  // Build the assist context from the answers to the questions on the form,
  // excluding the field being drafted, file uploads, and empties, so the
  // writing assistant is grounded in what the client already told us. Labels
  // come from the schema so the model sees "Venue: The Manor", not a field id.
  function assistContext(excludeId: string): AssistContext {
    const lines: { label: string; value: string }[] = [];
    for (const f of visibleSections.flatMap((s) => s.fields)) {
      if (f.id === excludeId || f.type === "file") continue;
      const v = state[f.id];
      if (isAnswerEmpty(f.type, v)) continue;
      lines.push({
        label: askedField(f, state).label,
        value: Array.isArray(v) ? v.join(", ") : String(v),
      });
    }
    return { details: lines };
  }

  // The draft this browser kept for the form, if it still counts. A project's
  // form with no draft of its own takes the service's draft (the one a form
  // with no project keeps), once, and only when that draft's email answer is
  // the address the form opened with; the service's draft is then removed, so
  // no other project's form takes it too. One of the project's own that came
  // before its answers is removed (draftStands); the service's is left, since
  // it may be meant for another project.
  function keptDraft(): { saved: Answers; prefilled: Answers | null; at: string | null } | null {
    const own = readKept<Answers>("local", keys.draft);
    if (own) {
      const at = readKept<string>("local", keys.saved);
      if (draftStands(at, earlier)) return { saved: own, prefilled: readKept<Answers>("local", keys.prefilled), at };
      dropKept("local", ...Object.values(keys));
      return null;
    }
    if (!project) return null;
    const service = draftKeys(questionnaire.slug);
    const older = readKept<Answers>("local", service.draft);
    const at = readKept<string>("local", service.saved);
    if (!older || !sameEmail(older.email, given.email) || !draftStands(at, earlier)) return null;
    dropKept("local", ...Object.values(service));
    return { saved: older, prefilled: null, at };
  }

  // Keeps what a signed-in visitor changed, and nothing when they changed
  // nothing.
  function saveChanges(answers: Answers) {
    const changes = changesFrom(questionnaire, { base, given }, answers);
    if (Object.keys(changes).length) keep("local", ownKeys.changes, changes);
    else dropKept("local", ownKeys.changes);
  }

  // Keeps the answers in the browser. A draft's entries are always saved
  // together, so the prefilled values are the ones these answers came from.
  function saveAnswers() {
    if (signedIn) return saveChanges(state);
    if (state !== openedOn.current) changedAt.current = new Date().toISOString();
    keep("local", keys.draft, state);
    keep("local", keys.prefilled, short ? withBlanks(questionnaire, prefilled.current) : prefilled.current);
    if (changedAt.current) keep("local", keys.saved, changedAt.current);
  }

  // Restore what the browser kept, on mount. Signed out, openingAnswers says
  // which of the draft's answers stand against what the form was prefilled
  // with this time. Signed in, what the visitor had changed goes over the
  // project's answers, and a draft from the emailed link joins them; it's
  // removed once its answers are kept as changes.
  useEffect(() => {
    const draft = keptDraft();
    // A booking's session's form leaves the package and "Related sessions"
    // out, so a draft's answers to them (from the public form, or from before
    // the session joined a booking) never steer it.
    const leaveOut = bookingForm ? BOOKING_FORM_OMITS : [];
    let opened: Answers | null = null;
    if (signedIn) {
      opened = withChanges(questionnaire, { base, given }, readKept<Changes>("local", ownKeys.changes));
      if (draft) {
        opened = withDraft(questionnaire, opened, draft, { details, leaveOut });
        saveChanges(opened);
        dropKept("local", ...Object.values(keys));
      }
    } else if (draft) {
      const from = openingAnswers({
        saved: offeredAnswers(draft.saved, questionnaire),
        prefilled: draft.prefilled,
        prefill: given,
        leaveOut,
      });
      prefilled.current = from.prefilled;
      changedAt.current = draft.at;
      opened = from.answers;
    }
    openedOn.current = opened ?? given;
    // Mount-only localStorage hydration — state can't be seeded during SSR
    // without a hydration mismatch, so the one-time post-mount set is the
    // sanctioned pattern here.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (opened) setState(opened);
    setHydrated(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Debounced autosave to localStorage.
  useEffect(() => {
    // Sending clears what was kept, so a save still waiting then is dropped.
    if (!hydrated || status === "success") return;
    const t = setTimeout(saveAnswers, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, hydrated, status]);

  // Auto-default the "sunset session time" field once the date + venue are
  // known: ask /api/sun for the ideal golden-hour start at that venue (real
  // sunset in the venue's own timezone, ~25 min before). Only fills a field the
  // answers have no entry for, so a manual choice is never overwritten and a
  // cleared time stays cleared, a draft's included. Never while a send is kept
  // for this draft: the time would change its answers, and the same form sent
  // again would go as another. Never once the project has answers either: a
  // time nobody picked would join them. Gated by whether the form shows the
  // question. Deduped by date+venue so it fires once per combination.
  const asksSunset = !earlier && visibleSections.some((sec) => sec.fields.some((f) => f.id === "sunsetTime"));
  const lastSunKey = useRef<string | null>(null);
  useEffect(() => {
    if (!hydrated || !asksSunset) return;
    const date = typeof state.eventDate === "string" ? state.eventDate : "";
    const venue = [state.receptionVenue, state.venueAddress, state.venueName]
      .filter((v): v is string => typeof v === "string" && v.trim().length >= 3)
      .at(0);
    const sendKept = () => !!(lastSend.current ?? readKept<KeptSend>("local", sendKey));
    if (!date || !venue || state.sunsetTime !== undefined || sendKept()) return;

    const key = `${date}|${venue}`;
    if (lastSunKey.current === key) return; // already resolved this combination

    const controller = new AbortController();
    const t = setTimeout(async () => {
      lastSunKey.current = key; // mark attempted up front to avoid duplicate fires
      try {
        const res = await fetch("/api/sun", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ address: venue, date }),
          signal: controller.signal,
        });
        const data = await res.json().catch(() => null);
        // Sent while the request was in flight: the answers stay as they went.
        if (data?.sessionTime && !sendKept()) {
          // Functional update so we never clobber a value the client typed
          // while the request was in flight.
          setState((prev) =>
            prev.sunsetTime === undefined ? { ...prev, sunsetTime: data.sessionTime as string } : prev,
          );
        }
      } catch {
        // ignore (including aborts) — the field stays manually editable
      }
    }, 600);
    return () => {
      clearTimeout(t);
      controller.abort();
    };
  }, [
    hydrated,
    asksSunset,
    state,
    sendKey,
  ]);

  const safeIndex = Math.min(sectionIndex, Math.max(visibleSections.length - 1, 0));
  useEffect(() => {
    // Clamp after the visible-sections list shrinks (a showIf hid the current
    // section). Render already uses safeIndex, so the extra pass is a no-op
    // visually — it only re-syncs the stored index.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (safeIndex !== sectionIndex) setSectionIndex(safeIndex);
  }, [safeIndex, sectionIndex]);

  const section = visibleSections[safeIndex] ?? questionnaire.sections[0];
  const isFirst = safeIndex === 0;
  const isLast = safeIndex === visibleSections.length - 1;

  // The section's questions as they're asked now. One the project has an
  // answer to needn't be filled in on the emailed link.
  const visibleFields = useMemo(
    () =>
      section.fields.map((f) =>
        askedField(kept?.answered.includes(f.id) ? { ...f, required: false } : f, state),
      ),
    [section, state, kept],
  );

  // The form's own line under a question: signed in, an earlier answer that
  // differs from the project's own word, which the box shows; from the emailed
  // link, that a blank keeps the earlier answer, or that a file or a ticked
  // box joins the earlier ones.
  function noteFor({ id, type }: Field): string | undefined {
    const wrote = signedIn?.wrote[id];
    if (wrote) return `You wrote ${wrote.replace(/\.$/, "")}.`;
    if (!kept) return undefined;
    const blank = isBlankAnswer(state[id], type);
    if (!blank && (type === "file" || type === "checkbox")) return "Added to what you already sent.";
    return kept.answered.includes(id) && (blank || isBlankAnswer(base[id], type))
      ? "Already answered. Leave it blank to keep it."
      : undefined;
  }

  function update(id: string, value: Value) {
    setState((prev) => ({ ...prev, [id]: value }));
  }

  // A date half typed in this section: its box takes the focus and says so.
  // The box goes with its section, so no step leaves one on it.
  function stoppedByDate(): boolean {
    const stopped = visibleFields.some(
      (f) => f.type === "date" && halfTyped(document.getElementById(f.id), (state[f.id] as string) || ""),
    );
    if (stopped) setErrorMsg(null);
    return stopped;
  }

  function validateCurrentSection(): string | null {
    for (const f of visibleFields) {
      if (!f.required) continue;
      const v = state[f.id];
      if (isAnswerEmpty(f.type, v)) {
        return `Please answer: ${f.label}`;
      }
    }
    const long = visibleFields.find(({ id }) => typeof state[id] === "string" && state[id].length > ANSWER_MAX);
    return long ? tooLongLine(long.label) : null;
  }

  function stop(line: string) {
    setErrorMsg(line);
    setStatus("error");
  }

  function next() {
    if (stoppedByDate()) return;
    const err = validateCurrentSection();
    if (err) return stop(err);
    setErrorMsg(null);
    setStatus("idle");
    setSectionIndex((i) => Math.min(i + 1, visibleSections.length - 1));
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: scrollBehavior() });
  }

  function prev() {
    if (stoppedByDate()) return;
    setErrorMsg(null);
    setStatus("idle");
    setSectionIndex((i) => Math.max(i - 1, 0));
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: scrollBehavior() });
  }

  async function submit() {
    if (stoppedByDate()) return;
    const payload = postedAnswers(questionnaire, state, kept);
    const err = validateCurrentSection() ?? tooLongAnswer(questionnaire, payload);
    if (err) return stop(err);

    setStatus("submitting");
    setErrorMsg(null);
    // What the visitor changed from what the project gave. When its details
    // couldn't be read, it's told from what the form was prefilled with
    // instead, now or on the visit the draft comes from, so a value nobody
    // touched isn't taken for the visitor's own. On a form that opened short
    // it's told from both, since a draft may hold what a full one showed, but
    // for the package: the short form asks for it, so whatever is in its box
    // is what they answered. The same answers sent again say what they said
    // the first time.
    const from = short ? { ...prefilled.current, package: "", ...base } : projectGave ? base : formKey ? prefilled.current : undefined;
    const changed = from && changesToSend(questionnaire, from, state, kept, unsure.current);
    lastSend.current = sendFor(lastSend.current ?? readKept<KeptSend>("local", sendKey), payload, {
      changed,
      hidden: !!signedIn,
    });
    const said = lastSend.current.changed ?? changed;
    // The answers are kept with the id, before the post goes out: a reload
    // then sends these very answers under it, the ones typed just now
    // included.
    saveAnswers();
    keep("local", sendKey, lastSend.current);
    const sent = await postForm("/api/questionnaire", {
      service: questionnaire.slug,
      // The honeypot, under the name the route reads.
      hp_company: state["hp_company"] || "",
      answers: payload,
      project: projectId,
      key: formKey,
      sendId: lastSend.current.id,
      ...(bookingForm ? { bookingForm: true } : {}),
      ...(said ? { changed: said } : {}),
      // What a signed-in form opened with: the questions that had an answer,
      // or may have since a send that failed, so one that comes back empty was
      // cleared, and which answers they were.
      ...(signedIn
        ? {
            opened: {
              ids: [...new Set([...Object.keys(base).filter((id) => !isBlankAnswer(base[id])), ...unsure.current])],
              seen: signedIn.seen,
            },
          }
        : {}),
    });
    if (!sent.ok) {
      // One the route refused saved nothing. Any other may have.
      if (!sent.status || sent.status >= 500) unsure.current = [...new Set([...unsure.current, ...(said ?? [])])];
      stop(sent.error);
      setFailed((n) => n + 1);
      return;
    }
    const data = sent.json as {
      attachedToProject?: boolean;
      applied?: boolean;
      planEmailed?: boolean;
      siblings?: unknown;
      booking?: boolean;
    };
    setAttached(!!data.attachedToProject);
    setWithJulian(data.applied === false);
    setSiblingKeys(siblingKeysOf(data.siblings));
    setBookingSiblings(data.booking === true);
    setPlanEmailed(data.planEmailed === true);
    setSubmittedAnswers(payload);
    setSharedAnswers(signedIn ? answersToShare(base, payload, said) : payload);
    setStatus("success");
    dropKept("local", ...Object.values(signedIn ? ownKeys : keys));
  }

  // The questionnaire's plan PDF (its label and filename), when it has one.
  // The plan table in src/lib/plan-pdfs.ts lists them; PLAN_PDF_ROUTE renders
  // one for Preview and Download, from the answers, the form's link (which
  // tells a booking's session's keyed form) and whether the form is that one.
  const pdfPlan = planPdfFor(questionnaire.slug);
  const planPdfBody = (answers: Answers) => ({
    service: questionnaire.slug,
    answers: planAnswers(questionnaire, answers),
    project: projectId,
    key: formKey,
    ...(bookingForm ? { bookingForm: true } : {}),
  });

  // Cross-prefill into bundle siblings is computed in the success block below
  // (see `src/lib/questionnaire-bundles.ts`).

  useEffect(() => {
    if (preview) return () => void releaseLater(preview.url);
  }, [preview]);

  // Mid-form PDF preview. Validates required fields across every visible
  // section (not just the current one, so clients don't get a half-empty
  // plan), then shows a link to the rendered PDF: a tab opened after the wait
  // would be a pop-up the browser blocks. Read-only: no submission, and the
  // plan PDF route stores nothing and sends no email.
  async function previewPdf() {
    if (!pdfPlan || stoppedByDate()) return;
    const missing = firstUnanswered(questionnaire, state, kept);
    if (missing) {
      // Jump to the offending section and surface the message.
      const targetIdx = visibleSections.findIndex((s) => s.title === missing.section);
      if (targetIdx !== -1) setSectionIndex(targetIdx);
      stop(`Please answer: ${missing.field.label}`);
      if (typeof window !== "undefined") {
        window.scrollTo({ top: 0, behavior: scrollBehavior() });
      }
      return;
    }
    const answers = postedAnswers(questionnaire, state, kept);
    const err = tooLongAnswer(questionnaire, answers);
    if (err) return stop(err);

    setErrorMsg(null);
    setPreview(null);
    setPreviewLoading(true);
    const made = await postForFile(PLAN_PDF_ROUTE, planPdfBody(answers), {
      fallback: "Couldn't generate the preview. Try again.",
      visitorWords: true,
    });
    setPreviewLoading(false);
    if (made.ok) setPreview({ url: URL.createObjectURL(made.file), of: state });
    else stop(made.error);
  }

  async function downloadPdf() {
    if (!submittedAnswers || !pdfPlan) return;
    setPdfDownloading(true);
    // Clear any previous error message so a fresh attempt starts with a
    // clean slate. The surfaced error below replaces whatever was there.
    setPdfErrorMsg(null);
    const made = await postForFile(PLAN_PDF_ROUTE, planPdfBody(submittedAnswers), {
      fallback:
        "Couldn't generate the PDF. Please try again, or reply to the confirmation email and I'll send it over.",
      visitorWords: true,
    });
    setPdfDownloading(false);
    if (!made.ok) return setPdfErrorMsg(made.error);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(made.file);
    link.download = pdfPlan.filename;
    link.click();
    releaseLater(link.href);
  }

  if (status === "success") {
    const [firstCall, ...otherCalls] = thankYouCalls(questionnaire.slug, calls);
    // The project the form was opened for, when the answers were applied to
    // it (an email other than the project's lands them on another).
    const projectPage = attached && project ? `/portal/projects/${project}` : undefined;
    // Cross-prefill into siblings: each sibling button carries every answer
    // shared here (sharedAnswers) that sibling's form also asks for and a link
    // may hold (`carries`, from siblingForm). After a trusted submit, a sibling
    // the address has a project for links to that project's keyed form, which
    // opens with what the project knows. On a booking's session the siblings
    // are the booking's other sessions the route answered, alone; elsewhere,
    // the bundle's services. One neither the route nor the page describes is
    // named from its address and carries nothing, and its form asks.
    const answers = sharedAnswers;
    const siblings = bookingSiblings ? Object.keys(siblingKeys) : matching.map((m) => m.slug);
    const siblingLinks = answers
      ? siblings.map((sib) => {
          const keyed = siblingKeys[sib];
          const known = matching.find((m) => m.slug === sib);
          const carries = keyed?.carries ?? known?.carries ?? [];
          const params = new URLSearchParams();
          for (const [id, value] of Object.entries(answers)) {
            if (!carries.includes(id)) continue;
            if (typeof value === "string" && value) {
              params.set(id, value);
            } else if (Array.isArray(value)) {
              // Multi-select answers ride along as repeated keys.
              for (const item of value) if (item) params.append(id, item);
            }
          }
          if (keyed) {
            params.set("project", keyed.project);
            params.set("key", keyed.key);
          }
          return {
            slug: sib,
            noun: keyed?.noun ?? known?.noun ?? titleCaseSlug(sib),
            href: `/questionnaire/${sib}?${params.toString()}`,
          };
        })
      : [];
    return (
      <div className="p-10 border border-accent rounded-lg bg-white">
        <ThankYouHeading />
        <p className="mt-3 text-muted">
          Your answers are in my inbox. I&rsquo;ll review and reach out with next
          steps {REPLY_WITHIN}.
        </p>
        {/* From the emailed link, the answers this form holds aren't the whole
            plan, so it's only in the email. */}
        {pdfPlan && kept && planEmailed && (
          <Panel className="mt-6">
            <p className="text-sm font-medium">Your {pdfPlan.label}</p>
            <p className="mt-1 text-sm text-muted">Your updated plan is in your email.</p>
          </Panel>
        )}
        {pdfPlan && !kept && submittedAnswers && (
          <Panel className="mt-6">
            <p className="text-sm font-medium">Your {pdfPlan.label}</p>
            {planEmailed && (
              <p className="mt-1 text-sm text-muted">
                A PDF copy was also sent to your email.
              </p>
            )}
            <Button
              variant="main"
              onClick={downloadPdf}
              loading={pdfDownloading}
              loadingLabel="Generating PDF…"
              className="mt-3"
            >
              {`Download ${pdfPlan.label} (PDF)`}
            </Button>
            {pdfErrorMsg && (
              <p
                role="alert"
                className="mt-3 text-sm text-danger"
              >
                {pdfErrorMsg}
              </p>
            )}
          </Panel>
        )}
        <Panel className="mt-6">
          <p className="text-sm font-medium">Track your project</p>
          <p className="mt-1 text-sm text-muted">
            {/* Answers without the project's link read the same whatever
                became of them. */}
            {withJulian
              ? "I'll add these to your project."
              : "Everything you just shared is saved to your project."}{" "}
            Sign in to your client portal anytime to check your status, add
            more detail, and find your documents. Same email, no password.
          </p>
          {/* Opened from the project's own link: straight back to it (signing
              in first returns there too). */}
          <Button href={projectPage ?? "/portal"} variant="main" className="mt-3">
            {projectPage ? "Back to your project" : "Open your portal"}{" "}&rarr;
          </Button>
        </Panel>
        {siblingLinks.length > 0 && (
          <Panel className="mt-6">
            <p className="text-sm font-medium">
              {bookingSiblings ? "Your other sessions" : "Booking more than one session?"}
            </p>
            <p className="my-1 text-sm text-muted">
              Continue into a matching questionnaire. The details you just
              shared arrive prefilled, so you won&rsquo;t retype them.
            </p>
            <div className="flex flex-wrap gap-x-6 gap-y-2">
              {siblingLinks.map((s) => (
                <Button key={s.slug} href={s.href} variant="second">
                  Continue planning your {s.noun.toLowerCase()}{" "}&rarr;
                </Button>
              ))}
            </div>
          </Panel>
        )}
        {/* Call booking CTAs */}
        <Panel className="mt-6 space-y-4">
          <div>
            <p className="text-sm font-medium">Ready to hop on a call?</p>
            <p className="mt-1 text-sm text-muted">
              Now that I have your answers, a quick call lets us align on the
              details. Pick the one that fits.
            </p>
          </div>
          <Button href={firstCall.url} external variant="main">
            {firstCall.label}{" "}&rarr;
          </Button>
          {otherCalls.length > 0 && (
            <div className="flex flex-wrap gap-x-6 gap-y-2">
              {otherCalls.map((c) => (
                <Button key={c.label} href={c.url} external variant="second">
                  {c.label}{" "}&rarr;
                </Button>
              ))}
            </div>
          )}
        </Panel>
        <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2">
          <Button href={`/services/${questionnaire.slug}`} variant="second">
            Back to pricing
          </Button>
          <Button href="/" variant="second">
            Home
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div>
      {/* Progress / step indicator — counts only currently-visible sections so
          the denominator stays accurate when scope-narrowing branches drop
          sections out of the flow. */}
      <div className="flex items-center justify-between mb-6">
        <Label aria-live="polite" aria-atomic="true">
          Section {safeIndex + 1} of {visibleSections.length}
        </Label>
        <div className="text-sm text-muted">
          ~{questionnaire.estimatedMinutes} min total
        </div>
      </div>
      <div className="h-1 w-full bg-border rounded-full overflow-hidden mb-10">
        <div
          className="h-full bg-accent transition-all"
          style={{
            width: `${((safeIndex + 1) / Math.max(visibleSections.length, 1)) * 100}%`,
          }}
        />
      </div>

      {/* Honeypot — hidden from users, must stay empty */}
      <input
        type="text"
        name="hp_company"
        tabIndex={-1}
        autoComplete="off"
        className="hidden"
        aria-hidden="true"
        value={(state["hp_company"] as string) || ""}
        onChange={(e) => update("hp_company", e.target.value)}
      />

      <h2 className="font-serif text-3xl">{section.title}</h2>
      {section.description && (
        <p className="mt-2 text-muted max-w-2xl">{section.description}</p>
      )}

      {earlier && isFirst && <EarlierNotice earlier={earlier} projectId={project} />}

      <div className="mt-8 grid gap-6">
        {visibleFields.map((field) => {
          // Normalize the "How did you find me?" field into the curated
          // dropdown used across the site, whatever `type` the questionnaire
          // JSON declares for it. Options that ask which group, venue or
          // vendor reveal a companion input (`referralOther`).
          if (field.id === "referral") {
            return (
              <ReferralField
                key={field.id}
                field={field}
                note={noteFor(field)}
                value={state.referral as string | undefined}
                otherValue={state.referralOther as string | undefined}
                onChange={(v) => update("referral", v)}
                onOtherChange={(v) => update("referralOther", v)}
              />
            );
          }
          return (
            <FieldRenderer
              key={field.id}
              field={field}
              value={state[field.id]}
              onChange={(v) => update(field.id, v)}
              slug={questionnaire.slug}
              note={noteFor(field)}
              clearable={!!earlier}
              aiEnabled={aiEnabled}
              getAssistContext={() => assistContext(field.id)}
            />
          );
        })}
      </div>

      <SendLines
        error={errorMsg}
        sending={status === "submitting"}
        failed={failed}
        className="mt-6 min-h-[1.25rem]"
      />

      <div className="mt-10 flex flex-wrap gap-x-6 gap-y-2">
        {!isFirst && (
          <Button variant="second" onClick={prev}>
            ← Previous
          </Button>
        )}
        {!isLast && (
          <Button variant="main" onClick={next}>
            Next →
          </Button>
        )}
        {isLast && (
          <Button
            variant="send"
            onClick={submit}
            loading={status === "submitting"}
            loadingLabel="Sending…"
          >
            Submit questionnaire
          </Button>
        )}
        {isLast && pdfPlan && !kept && (
          <Button
            variant="second"
            onClick={previewPdf}
            disabled={status === "submitting"}
            loading={previewLoading}
            loadingLabel="Generating preview…"
          >
            Preview my plan (PDF)
          </Button>
        )}
      </div>
      {isLast && pdfPlan && !kept && (
        <p role="status" className="mt-4 text-sm">
          {preview?.of === state && (
            <>
              Your preview is ready.{" "}
              <a
                href={preview.url}
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-4 hover:text-accent"
              >
                Open the PDF
              </a>
            </>
          )}
        </p>
      )}

      {hydrated && (
        <p className="mt-6 text-sm text-muted">
          Your answers autosave in this browser. You can close the tab and come
          back.
        </p>
      )}
    </div>
  );
}
