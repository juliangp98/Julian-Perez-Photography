"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AssistContext } from "@/components/forms/AssistedTextarea";
import ThankYouHeading from "@/components/forms/ThankYouHeading";
import ReferralField from "@/components/forms/questionnaire/ReferralField";
import FieldRenderer from "@/components/forms/questionnaire/FieldRenderer";
import { offeredAnswers, openingAnswers, type Answers } from "@/components/forms/questionnaire/saved-answers";
import type { Value } from "@/components/forms/questionnaire/types";
import type { Questionnaire } from "@/lib/questionnaires";
import {
  askedField,
  evaluateShowIf,
  isAnswerEmpty,
  missingRequired,
  visibleSectionsFor,
} from "@/lib/questionnaires";
import {
  bundleSiblings,
  prefillableFieldIds,
} from "@/lib/questionnaire-bundles";
import { serviceNoun } from "@/lib/project-name";
import { BOOKING_FORM_OMITS } from "@/lib/booking-fields";
import { PLAN_PDF_ROUTE, planPdfFor } from "@/lib/plan-pdfs";
import { thankYouCalls } from "@/lib/project-links";
import { referralDetailPrompt } from "@/lib/referral";
import { isRecordId } from "@/lib/record-id";
import type { SiteSettings } from "@/lib/types";
import Panel from "@/components/ui/Panel";
import Button from "@/components/ui/Button";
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
// sessions', in the order to offer them.
type SiblingKeys = Record<string, { project: string; key: string }>;
// The answers a sibling link never carries: the package and the date name
// this session's, not the sibling's.
const NOT_CARRIED = new Set(["package", "eventDate"]);

// Whether two email answers are the same address, as typed in any case.
function sameEmail(a: unknown, b: unknown): boolean {
  return typeof a === "string" && typeof b === "string" && !!a.trim() && a.trim().toLowerCase() === b.trim().toLowerCase();
}

// The sibling links of a route's answer, keeping only well-formed entries.
function siblingKeysOf(value: unknown): SiblingKeys {
  if (!value || typeof value !== "object") return {};
  const keys: SiblingKeys = {};
  for (const [service, link] of Object.entries(value as Record<string, unknown>)) {
    const { project, key } = (link ?? {}) as { project?: unknown; key?: unknown };
    if (typeof project === "string" && isRecordId(project) && typeof key === "string" && key) {
      keys[service] = { project, key };
    }
  }
  return keys;
}

// A preview the plan PDF route refused, with its reason when it gave one.
class PreviewProblem extends Error {
  constructor(readonly reason: string | null) {
    super(reason ?? "PDF preview failed");
  }
}

export default function QuestionnaireForm({
  questionnaire,
  prefill,
  calls,
  projectId,
  formKey,
  bookingForm = false,
  aiEnabled = false,
}: {
  questionnaire: Questionnaire;
  prefill?: Record<string, string | string[]>;
  // Call-booking CTAs shown on the success screen. Passed from the
  // parent server page so the client bundle doesn't pull siteSettings
  // (Sanity-backed and async — not awaitable from a client component).
  calls: QuestionnaireCalls;
  // Optional project id (from a completion link's `?project=`) so the
  // submission attaches to that exact project rather than matching by email.
  projectId?: string;
  // That link's `?key=`, posted beside the project's id: with the project's
  // own key the answers are trusted there (src/lib/form-key.ts).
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
  // Drafts are kept per project, so the forms of two projects of one service
  // never share answers in a browser; a form with no project keeps the
  // service's own draft. The values the form was prefilled with are saved
  // beside the answers, under their own key (openingAnswers).
  const draftScope = project ? `${questionnaire.slug}:${project}` : questionnaire.slug;
  const draftKey = `questionnaire-draft-${draftScope}`;
  const prefilledKey = `questionnaire-prefilled-${draftScope}`;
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
  const [hydrated, setHydrated] = useState(false);
  const [pdfDownloading, setPdfDownloading] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  // Displayed beneath the Download / Preview buttons on the success
  // screen when a PDF generation attempt fails. Separate from the form's
  // primary `errorMsg` so a post-submit PDF hiccup doesn't overwrite
  // the submission's own status.
  const [pdfErrorMsg, setPdfErrorMsg] = useState<string | null>(null);
  // Preserve submitted answers for the PDF download button after localStorage is cleared.
  const [submittedAnswers, setSubmittedAnswers] = useState<Answers | null>(
    null,
  );

  // Build the assist context from answers given so far — excluding the field
  // being drafted, file uploads, and empties — so the writing assistant is
  // grounded in what the client already told us. Labels come from the schema so
  // the model sees "Venue: The Manor", not a field id.
  function assistContext(excludeId: string): AssistContext {
    const details: { label: string; value: string }[] = [];
    for (const section of questionnaire.sections) {
      for (const f of section.fields) {
        if (f.id === excludeId || f.type === "file") continue;
        const v = state[f.id];
        if (isAnswerEmpty(f.type, v)) continue;
        details.push({
          label: askedField(f, state).label,
          value: Array.isArray(v) ? v.join(", ") : String(v),
        });
      }
    }
    return { details };
  }

  // Restore the draft on mount: openingAnswers says which of its answers
  // stand against what the form was prefilled with this time. A project's
  // form with no draft of its own takes the service's draft (the one a form
  // with no project keeps), once, and only when that draft's email answer is
  // the address the form opened with, and the prefilled values win over it;
  // the service's draft is then removed, so no other project's form takes it
  // too.
  useEffect(() => {
    try {
      const read = (key: string) => JSON.parse(window.localStorage.getItem(key) || "null") as Answers | null;
      let draft = read(draftKey);
      const before = draft && read(prefilledKey);
      if (!draft && project) {
        const older = read(`questionnaire-draft-${questionnaire.slug}`);
        if (older && sameEmail(older.email, given.email)) {
          draft = older;
          window.localStorage.removeItem(`questionnaire-draft-${questionnaire.slug}`);
          window.localStorage.removeItem(`questionnaire-prefilled-${questionnaire.slug}`);
        }
      }
      if (draft) {
        // A booking's session's form leaves the package and "Related
        // sessions" out, so a draft's answers to them (from the public form,
        // or from before the session joined a booking) never steer it.
        const opened = openingAnswers({
          saved: offeredAnswers(draft, questionnaire),
          prefilled: before,
          prefill: given,
          leaveOut: bookingForm ? BOOKING_FORM_OMITS : [],
        });
        prefilled.current = opened.prefilled;
        // Mount-only localStorage hydration — state can't be seeded during SSR
        // without a hydration mismatch, so the one-time post-mount set is the
        // sanctioned pattern here.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setState(opened.answers);
      }
    } catch {
      // ignore
    }
    setHydrated(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Debounced autosave to localStorage. The two entries are always saved
  // together, so the prefilled values are the ones these answers came from.
  useEffect(() => {
    if (!hydrated) return;
    const t = setTimeout(() => {
      try {
        window.localStorage.setItem(draftKey, JSON.stringify(state));
        window.localStorage.setItem(prefilledKey, JSON.stringify(prefilled.current));
      } catch {
        // ignore quota errors
      }
    }, 400);
    return () => clearTimeout(t);
  }, [state, draftKey, prefilledKey, hydrated]);

  // Auto-default the "sunset session time" field once the date + venue are
  // known: ask /api/sun for the ideal golden-hour start at that venue (real
  // sunset in the venue's own timezone, ~25 min before). Only fills an empty
  // field while the field is actually shown, so a manual choice is never
  // overwritten. Gated by the field's own showIf so it matches exactly when the
  // question appears. Deduped by date+venue so it fires once per combination.
  const sunsetField = useMemo(
    () =>
      questionnaire.sections
        .flatMap((s) => s.fields)
        .find((f) => f.id === "sunsetTime"),
    [questionnaire],
  );
  const lastSunKey = useRef<string | null>(null);
  useEffect(() => {
    if (!hydrated || !sunsetField) return;
    if (!evaluateShowIf(sunsetField.showIf, state)) return;
    const date = typeof state.eventDate === "string" ? state.eventDate : "";
    const venue = [state.receptionVenue, state.venueAddress, state.venueName]
      .filter((v): v is string => typeof v === "string" && v.trim().length >= 3)
      .at(0);
    const current = state.sunsetTime;
    if (!date || !venue || (typeof current === "string" && current.trim()))
      return;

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
        if (data?.sessionTime) {
          // Functional update so we never clobber a value the client typed
          // while the request was in flight.
          setState((prev) =>
            typeof prev.sunsetTime === "string" && prev.sunsetTime.trim()
              ? prev
              : { ...prev, sunsetTime: data.sessionTime as string },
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
    sunsetField,
    state,
  ]);

  // Sections can be hidden by their own showIf clause (e.g. "Reception"
  // hides when the wedding Mini package is selected). The visible list
  // is computed reactively, then the section index is clamped so
  // navigation never points at a section that just disappeared.
  const visibleSections = useMemo(
    () => visibleSectionsFor(questionnaire, state),
    [questionnaire, state],
  );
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

  // Resolve which fields in the current section are visible (showIf logic).
  const visibleFields = useMemo(
    () => section.fields.filter((f) => evaluateShowIf(f.showIf, state)).map((f) => askedField(f, state)),
    [section, state],
  );

  function update(id: string, value: Value) {
    setState((prev) => ({ ...prev, [id]: value }));
  }

  function validateCurrentSection(): string | null {
    for (const f of visibleFields) {
      if (!f.required) continue;
      const v = state[f.id];
      if (isAnswerEmpty(f.type, v)) {
        return `Please answer: ${f.label}`;
      }
    }
    return null;
  }

  function next() {
    const err = validateCurrentSection();
    if (err) {
      setErrorMsg(err);
      setStatus("error");
      return;
    }
    setErrorMsg(null);
    setStatus("idle");
    setSectionIndex((i) => Math.min(i + 1, visibleSections.length - 1));
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function prev() {
    setErrorMsg(null);
    setStatus("idle");
    setSectionIndex((i) => Math.max(i - 1, 0));
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function submit() {
    const err = validateCurrentSection();
    if (err) {
      setErrorMsg(err);
      setStatus("error");
      return;
    }

    // Strip hidden fields (and fields from hidden sections) from the
    // payload before sending — the server validates the same way, so
    // anything omitted here won't be required there either.
    const payload: Record<string, Value> = {};
    for (const sec of visibleSections) {
      for (const f of sec.fields) {
        if (!evaluateShowIf(f.showIf, state)) continue;
        const v = state[f.id];
        if (isAnswerEmpty(f.type, v)) continue;
        payload[f.id] = v as Value;
      }
    }
    // `referralOther` isn't declared in the questionnaire schema: it's the
    // companion input shown when the chosen source asks which group, venue or
    // vendor (or "Other"). It goes in the payload when present so the owner
    // email names the specific source.
    if (
      referralDetailPrompt(payload.referral as string | undefined) &&
      typeof state.referralOther === "string" &&
      state.referralOther
    ) {
      payload.referralOther = state.referralOther;
    }

    setStatus("submitting");
    setErrorMsg(null);
    try {
      const res = await fetch("/api/questionnaire", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          service: questionnaire.slug,
          // Honeypot — keyed `hp_company` to match the route + the inquiry
          // convention (previously sent as `company`, which the route ignored).
          hp_company: state["hp_company"] || "",
          answers: payload,
          project: projectId,
          key: formKey,
          ...(bookingForm ? { bookingForm: true } : {}),
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Something went wrong. Please try again.");
      }
      const data = (await res.json().catch(() => ({}))) as {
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
      setStatus("success");
      try {
        window.localStorage.removeItem(draftKey);
        window.localStorage.removeItem(prefilledKey);
      } catch {
        // ignore
      }
    } catch (err) {
      setStatus("error");
      setErrorMsg(err instanceof Error ? err.message : "Unknown error");
    }
  }

  // The questionnaire's plan PDF (its label and filename), when it has one.
  // The plan table in src/lib/plan-pdfs.ts lists them; PLAN_PDF_ROUTE renders
  // one for Preview and Download, from the answers, the form's link (which
  // tells a booking's session's keyed form) and whether the form is that one.
  const pdfPlan = planPdfFor(questionnaire.slug);
  const planPdfBody = useCallback(
    (answers: Record<string, Value>) => ({
      service: questionnaire.slug,
      answers,
      project: projectId,
      key: formKey,
      ...(bookingForm ? { bookingForm: true } : {}),
    }),
    [questionnaire.slug, projectId, formKey, bookingForm],
  );

  // Cross-prefill into bundle siblings is computed in the success block below
  // (see `src/lib/questionnaire-bundles.ts`).

  // Mid-form PDF preview. Validates required fields across every visible
  // section (not just the current one, so clients don't get a half-empty
  // plan), then opens the rendered PDF in a new tab. Read-only: no state
  // change, no submission, and the plan PDF route stores nothing and sends
  // no email.
  const previewPdf = useCallback(async () => {
    if (!pdfPlan) return;
    const missing = missingRequired(questionnaire, state);
    if (missing) {
      // Jump to the offending section and surface the message.
      const targetIdx = visibleSections.indexOf(missing.section);
      if (targetIdx !== -1) setSectionIndex(targetIdx);
      setErrorMsg(`Please answer: ${missing.field.label}`);
      setStatus("error");
      if (typeof window !== "undefined") {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
      return;
    }
    // Build the same payload submit() would, but without side effects.
    const payload: Record<string, Value> = {};
    for (const sec of visibleSections) {
      for (const f of sec.fields) {
        if (!evaluateShowIf(f.showIf, state)) continue;
        const v = state[f.id];
        if (isAnswerEmpty(f.type, v)) continue;
        payload[f.id] = v as Value;
      }
    }

    setPreviewLoading(true);
    try {
      const res = await fetch(PLAN_PDF_ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(planPdfBody(payload)),
      });
      if (!res.ok) {
        // The route's own reason (an answer that's too long, say), when it
        // gives one; otherwise the general message below.
        const problem = (await res.json().catch(() => null)) as { error?: unknown } | null;
        throw new PreviewProblem(typeof problem?.error === "string" ? problem.error : null);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener,noreferrer");
      // Keep the blob alive briefly so the new tab has time to load it.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      console.error("PDF preview error:", err);
      setErrorMsg(
        err instanceof PreviewProblem && err.reason ? err.reason : "Couldn't generate the preview. Try again.",
      );
      setStatus("error");
    } finally {
      setPreviewLoading(false);
    }
  }, [visibleSections, state, pdfPlan, questionnaire, planPdfBody]);

  const downloadPdf = useCallback(async () => {
    if (!submittedAnswers || !pdfPlan) return;
    setPdfDownloading(true);
    // Clear any previous error message so a fresh attempt starts with a
    // clean slate. The surfaced error below replaces whatever was there.
    setPdfErrorMsg(null);
    try {
      const res = await fetch(PLAN_PDF_ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(planPdfBody(submittedAnswers)),
      });
      if (!res.ok) {
        // Attempt to parse the JSON envelope (`{ error }`) for a
        // server-supplied message; fall back to a generic line if the
        // body isn't JSON or the key is missing.
        const payload = await res.json().catch(() => null);
        throw new Error(payload?.error ?? "PDF generation failed");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = pdfPlan.filename;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error("PDF download error:", err);
      setPdfErrorMsg(
        err instanceof Error && err.message
          ? err.message
          : "Couldn't generate the PDF. Please try again, or reply to the confirmation email and I'll send it over.",
      );
    } finally {
      setPdfDownloading(false);
    }
  }, [pdfPlan, planPdfBody, submittedAnswers]);

  if (status === "success") {
    const [firstCall, ...otherCalls] = thankYouCalls(questionnaire.slug, calls);
    // The project the form was opened for, when the answers were applied to
    // it (an email other than the project's lands them on another).
    const projectPage = attached && project ? `/portal/projects/${project}` : undefined;
    // Cross-prefill into siblings: each sibling button carries every answer
    // that sibling's form also asks for \u2014 the intersection of what was
    // answered and what the target asks, matched by canonical field id. No
    // per-pair field list; the harmonized IDs across questionnaires make it work
    // (file uploads are excluded since they can't ride a query string). The
    // package and the date are never carried (NOT_CARRIED). After a trusted
    // submit, a sibling the address has a project for links to that
    // project's keyed form, which opens with what the project knows. On a
    // booking's session the siblings are the booking's other sessions the
    // route answered, alone; elsewhere, the bundle's services.
    const answers = submittedAnswers;
    const siblings = bookingSiblings ? Object.keys(siblingKeys) : bundleSiblings(questionnaire.slug);
    const siblingLinks = answers
      ? siblings.map((sib) => {
          const fields = prefillableFieldIds(sib);
          const keyed = siblingKeys[sib];
          const params = new URLSearchParams();
          for (const [id, value] of Object.entries(answers)) {
            // Contact details never ride in an address, where logs keep them.
            if (!fields.has(id) || /email|phone/i.test(id)) continue;
            if (NOT_CARRIED.has(id)) continue;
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
            noun: serviceNoun(sib) ?? sib,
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
        {pdfPlan && submittedAnswers && (
          <Panel className="mt-6">
            <p className="text-sm font-medium">Your {pdfPlan.label}</p>
            {planEmailed && (
              <p className="mt-1 text-xs text-muted">
                A PDF copy was also sent to your email.
              </p>
            )}
            <Button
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
          <p className="mt-1 text-xs text-muted">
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
          <Button href={projectPage ?? "/portal"} className="mt-3">
            {projectPage ? "Back to your project" : "Open your portal"}{" "}&rarr;
          </Button>
        </Panel>
        {siblingLinks.length > 0 && (
          <Panel className="mt-6">
            <p className="text-sm font-medium">
              {bookingSiblings ? "Your other sessions" : "Booking more than one session?"}
            </p>
            <p className="mt-1 mb-3 text-xs text-muted">
              Continue into a matching questionnaire. The details you just
              shared arrive prefilled, so you won&rsquo;t retype them.
            </p>
            <div className="flex flex-wrap gap-3">
              {siblingLinks.map((s) => (
                <Button key={s.slug} href={s.href} variant="secondary">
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
            <p className="mt-1 text-xs text-muted">
              Now that I have your answers, a quick call lets us align on the
              details. Pick the one that fits.
            </p>
          </div>
          <Button href={firstCall.url} external>
            {firstCall.label}{" "}&rarr;
          </Button>
          {otherCalls.length > 0 && (
            <div className="flex gap-3 flex-wrap">
              {otherCalls.map((c) => (
                <Button key={c.label} href={c.url} external variant="secondary">
                  {c.label}{" "}&rarr;
                </Button>
              ))}
            </div>
          )}
        </Panel>
        <div className="mt-6 flex gap-3 flex-wrap">
          <Button href={`/services/${questionnaire.slug}`} variant="secondary">
            Back to pricing
          </Button>
          <Button href="/" variant="secondary">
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
        <div
          className="text-xs uppercase tracking-[0.2em] text-muted"
          aria-live="polite"
          aria-atomic="true"
        >
          Section {safeIndex + 1} of {visibleSections.length}
        </div>
        <div className="text-xs text-muted">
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
              aiEnabled={aiEnabled}
              getAssistContext={() => assistContext(field.id)}
            />
          );
        })}
      </div>

      {/* aria-live so the error announces when it changes — the user
          doesn't need to tab back to find out why submit was blocked. */}
      <div
        role="alert"
        aria-live="polite"
        className="mt-6 text-sm text-danger min-h-[1.25rem]"
      >
        {errorMsg || null}
      </div>

      <div className="mt-10 flex gap-3 flex-wrap">
        {!isFirst && (
          <Button variant="secondary" size="lg" onClick={prev}>
            ← Previous
          </Button>
        )}
        {!isLast && (
          <Button size="lg" onClick={next}>
            Next →
          </Button>
        )}
        {isLast && (
          <Button
            size="lg"
            onClick={submit}
            loading={status === "submitting"}
            loadingLabel="Sending…"
          >
            Submit questionnaire
          </Button>
        )}
        {isLast && pdfPlan && (
          <Button
            variant="secondary"
            size="lg"
            onClick={previewPdf}
            disabled={status === "submitting"}
            loading={previewLoading}
            loadingLabel="Generating preview…"
            title={`Open a PDF preview of your ${pdfPlan.label} in a new tab`}
          >
            Preview my plan (PDF)
          </Button>
        )}
      </div>

      {hydrated && (
        <p className="mt-6 text-xs text-muted">
          Your answers autosave in this browser. You can close the tab and come
          back.
        </p>
      )}
    </div>
  );
}
