"use client";

// The discovery call, on the project's Call tab. Reads from the guide for the
// project's service (src/lib/discovery-guides.ts), optionally fitted to this
// client by AI (/api/admin/ai, kind "call-guide"), with an answer box under
// each question and free notes beside them. Everything typed autosaves (see
// call-draft.ts) about a second and a half after typing stops, and when a box
// loses focus; answers the guide on screen no longer asks (an earlier
// tailoring, the guide for another service) stay listed. After the call,
// "Summarize the call" drafts the five-part summary from the notes (kind
// "call-summary") with suggested updates to the project, each applied only
// when accepted; "Save summary" marks the call held.
//
// What the tab knows without the guide (`children`, CallTab) stands at the top of
// the guide's column, with the notes across from it on a computer, following down
// the page. On a phone the notes come last, and how they're saving stays in view
// under the header the whole way down.

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { partTitle } from "@/components/area/AreaPage";
import AreaPart from "@/components/area/AreaPart";
import Fold, { Folds } from "@/components/ui/Fold";
import Panel from "@/components/ui/Panel";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import Label from "@/components/ui/Label";
import { inputClass, labelClass } from "@/components/ui/fields/Field";
import {
  answerKey,
  guideQuestions,
  tailoredKey,
  type DiscoveryGuide,
  type GuideSection,
} from "@/lib/discovery-guides";
import type { CallGuideTailoring, CallUpdates, SavedAiResult } from "@/lib/ai-results";
import {
  CALL_ANSWER_MAX,
  CALL_NOTES_MAX,
  EMPTY_SUMMARY,
  SUMMARY_PART_MAX,
  SUMMARY_PARTS,
  SUMMARY_USE_NOTE,
  type CallNotes,
  type CallSummary,
} from "@/lib/calls";
import { formatHumanDate, STUDIO_TIME_ZONE } from "@/lib/field-format";
import { placeShown } from "@/lib/place-name";
import { postJson } from "@/lib/post-json";
import { useAiAction } from "./ai/useAiAction";
import { composeDraft } from "@/components/admin/compose-draft";
import { useCallDraft, type CallSaveState } from "./call-draft";
import GuideSectionFold from "./GuideSectionFold";

type Place = { label?: string; address?: string; notes?: string };

const SAVE_ERRORS: Partial<Record<CallSaveState, string>> = {
  error: "Not saved yet. Trying again.",
  "signed-out":
    "You're signed out, so nothing new is saving. Keep this page open and sign in again in another tab. Your notes are still here, and they save by themselves once you're in.",
  rejected: "Couldn't save the last change. Typing again retries it.",
  conflict:
    "These notes were saved in another window since this page opened, so this copy has stopped saving. Copy anything new, then reload.",
  gone: "That project isn't here anymore, so these notes have nowhere to save. Copy anything you want to keep.",
};

const savedTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: STUDIO_TIME_ZONE,
  });

function Answer({
  id,
  label,
  value,
  onChange,
  onBlur,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  onBlur: () => void;
}) {
  return (
    <div>
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      <textarea
        id={id}
        rows={value.split("\n").length > 2 ? 4 : 2}
        maxLength={CALL_ANSWER_MAX}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        className={inputClass}
      />
    </div>
  );
}

export default function DiscoveryCall({
  projectId,
  guide,
  tailoring,
  tailoringStale = false,
  call,
  canRun,
  locations,
  children,
}: {
  projectId: string;
  guide: DiscoveryGuide;
  tailoring?: SavedAiResult<CallGuideTailoring>;
  // The tailoring was made before the latest messages or answers.
  tailoringStale?: boolean;
  call?: CallNotes;
  // False when AI isn't set up: the guide works without the AI parts.
  canRun: boolean;
  // The project's locations, for an accepted venue update.
  locations?: Place[];
  // The project's facts, the date check and the service's collections.
  children?: ReactNode;
}) {
  const router = useRouter();
  const { draft, answers, asked, notes, listed, state, lastSaved } = useCallDraft(projectId, call);

  const tailor = useAiAction<SavedAiResult<CallGuideTailoring>>(
    "/api/admin/ai",
    (json) => (json.generated ? (json.saved as SavedAiResult<CallGuideTailoring>) : null),
    { initial: tailoring ?? null },
  );
  const fitted = tailor.result?.result;
  // One box per question, even if a tailoring repeats one.
  const fittedQuestions = [...new Map((fitted?.questions ?? []).map((q) => [tailoredKey(q), q])).entries()];
  const outOfDate = tailoringStale && tailor.result?.at === tailoring?.at;

  // Saved with the question on screen, so the answer reads right later.
  const answerBox = (key: string, label: string, ask: string | undefined = label) => (
    <Answer
      key={key}
      id={`call-${key}`}
      label={label}
      value={answers[key] ?? ""}
      onChange={(v) => draft.setAnswer(key, v, ask)}
      onBlur={() => void draft.flush()}
    />
  );

  const noted = !!notes.trim() || Object.values(answers).some((a) => a.trim());

  // Answers to questions no longer on screen, so nothing typed is hidden. One
  // emptied here stays listed until the page is next opened.
  const shown = new Set([...guideQuestions(guide).map((q) => q.key), ...fittedQuestions.map(([key]) => key)]);
  const earlier = Object.keys(answers).filter((key) => !shown.has(key) && (answers[key]?.trim() || listed[key]));

  const renderSection = (section: GuideSection) => (
    <GuideSectionFold key={section.id} section={section} lead={fitted?.openers[section.id]}>
      {section.questions?.map((q) => answerBox(answerKey(section, q), q.ask))}
    </GuideSectionFold>
  );

  const saveStatus =
    state === "idle" ? null : (
      <>
        <FormStatus
          state={state === "saved" ? "ok" : SAVE_ERRORS[state] ? "error" : "idle"}
          ok={lastSaved ? `Saved ${savedTime(lastSaved)}` : "Saved."}
          error={SAVE_ERRORS[state]}
          className="block"
        />
        {state === "saving" && <p className="text-sm text-muted">Saving…</p>}
      </>
    );

  return (
    <div className="mt-7 grid items-start gap-x-14 gap-y-9 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
      {/* Under the large breakpoint the notes sit at the bottom: the save status
          stays in view the whole way down, the notes included. */}
      {saveStatus && (
        <div className="sticky top-(--menu) z-30 col-span-full -mx-6 enlarged:-mx-3 border-b border-border bg-background px-6 enlarged:px-3 py-2 lg:hidden">
          {saveStatus}
        </div>
      )}
      <div className="min-w-0 space-y-9">
        {children}

        {/* Fitted to this client by AI, when run. */}
        <AreaPart
          title="For this client"
          aside={
            canRun && (
              <Button
                variant={fitted ? "text" : "main"}
                size="sm"
                className={fitted ? "-my-1.5" : undefined}
                onClick={() => tailor.run({ projectId, kind: "call-guide" })}
                loading={tailor.status === "loading"}
                loadingLabel="Reading everything…"
              >
                {fitted ? "Tailor again" : "Tailor to this client"}
              </Button>
            )
          }
        >
          <Panel size="roomy" className="space-y-4">
            <FormStatus {...tailor.line} ok="Tailored." className="block" />
            {!fitted ? (
              <p className="text-muted">
                {canRun
                  ? "Reads the inquiry, the messages and any questionnaire, and adds what to know going in, how to position yourself, and questions of their own."
                  : "AI isn't set up, so the general guide below is the whole guide."}
              </p>
            ) : (
              <>
                {outOfDate && (
                  <p className="text-danger">
                    New messages or answers have come in since this was made. Tailor it again to include them.
                  </p>
                )}
                <div>
                  <Label>At a glance</Label>
                  <p className="mt-0.5 leading-relaxed">{fitted.glance}</p>
                </div>
                <div>
                  <Label>Your angle</Label>
                  <p className="mt-0.5 leading-relaxed">{fitted.angle}</p>
                </div>
                {fitted.internal && (
                  <Panel tone="danger" surface="background">
                    <Label tone="danger" className="font-medium">
                      Internal, don&rsquo;t read aloud
                    </Label>
                    <p className="mt-0.5 leading-relaxed">{fitted.internal}</p>
                  </Panel>
                )}
                <div className="space-y-4">
                  <Label>Their questions</Label>
                  {fittedQuestions.map(([key, q]) => answerBox(key, q))}
                </div>
                <p className="text-sm text-muted">
                  Made {formatHumanDate(tailor.result!.at, { timeZone: STUDIO_TIME_ZONE, withTime: true })}
                </p>
              </>
            )}
          </Panel>
        </AreaPart>

        <Folds>
          {guide.sections.map(renderSection)}
          {earlier.length > 0 && (
            <Fold key="earlier" title="Answered under another guide" open>
              <p className="text-[0.9375rem] text-muted">
                From an earlier tailoring, or the guide for another service. They&rsquo;re kept, and the
                summary reads them.
              </p>
              <div className="mt-4 space-y-4">
                {earlier.map((key) => answerBox(key, asked[key] ?? "An earlier question", asked[key]))}
              </div>
            </Fold>
          )}
        </Folds>

        <CallSummaryPanel
          projectId={projectId}
          call={call}
          canRun={canRun}
          locations={locations}
          onSaved={() => router.refresh()}
          noted={noted}
          flush={() => draft.flush()}
          saveState={state}
          allSaved={state === "saved" && !draft.hasPending()}
        />
      </div>

      {/* Free notes, in reach the whole call. */}
      <div className="min-w-0 lg:sticky lg:top-[calc(var(--menu)+1.5rem)]">
        <h2 className={`mb-2 ${partTitle}`}>
          <label htmlFor="call-notes">My notes</label>
        </h2>
        <textarea
          id="call-notes"
          rows={14}
          maxLength={CALL_NOTES_MAX}
          value={notes}
          onChange={(e) => draft.setNotes(e.target.value)}
          onBlur={() => void draft.flush()}
          placeholder="Anything that doesn't fit a question."
          className={inputClass}
        />
        {saveStatus && <div className="mt-2 hidden lg:block">{saveStatus}</div>}
      </div>
    </div>
  );
}

// How an accepted update went, with the line for one that didn't save.
type Accepted = { state: "ok" | "error"; error?: string };

const UPDATE_LABEL: Record<keyof CallUpdates, string> = {
  guestCount: "Guest count",
  eventDate: "Event date",
  venue: "Venue",
  package: "Package",
};

function CallSummaryPanel({
  projectId,
  call,
  canRun,
  locations = [],
  onSaved,
  noted,
  flush,
  saveState: notesState,
  allSaved,
}: {
  projectId: string;
  call?: CallNotes;
  canRun: boolean;
  locations?: Place[];
  onSaved: () => void;
  // Whether there's an answer or a note for the summary to read.
  noted: boolean;
  // Saves the notes typed so far; false when they couldn't be saved.
  flush: () => Promise<boolean>;
  // How the notes' autosave stands, for why they couldn't be read.
  saveState: CallSaveState;
  // Everything typed has been saved.
  allSaved: boolean;
}) {
  const router = useRouter();
  const [summary, setSummary] = useState<CallSummary>(call?.summary ?? EMPTY_SUMMARY);
  // The summary as last saved, to tell when the one on screen has changed.
  const [savedSummary, setSavedSummary] = useState<CallSummary>(call?.summary ?? EMPTY_SUMMARY);
  const [updates, setUpdates] = useState<CallUpdates>({});
  const [accepted, setAccepted] = useState<Partial<Record<keyof CallUpdates, Accepted>>>({});
  const [saveState, setSaveState] = useState<"idle" | "saving" | "ok" | "error">("idle");
  const [saveError, setSaveError] = useState("");
  // What the save did: marked the call held, and set the follow-up.
  const [saved, setSaved] = useState({ held: false, followUp: false });
  // Why Summarize didn't draft: the notes hadn't saved, or there was nothing.
  const [summarizeNote, setSummarizeNote] = useState<"" | "unsaved" | "empty">("");
  const draft = useAiAction<{ summary: CallSummary; updates: CallUpdates }>(
    "/api/admin/ai",
    (json) =>
      json.generated
        ? { summary: json.summary as CallSummary, updates: (json.updates as CallUpdates) ?? {} }
        : null,
  );

  const hasText = Object.values(summary).some((v) => v.trim());
  const dirty = SUMMARY_PARTS.some((p) => summary[p.key] !== savedSummary[p.key]);
  const venueNow = placeShown(locations[0]);

  async function summarize() {
    setSummarizeNote("");
    // The notes on screen are saved first, so the summary reads them.
    if (!(await flush())) {
      setSummarizeNote("unsaved");
      return;
    }
    const drafted = await draft.run({ projectId, kind: "call-summary" });
    if (drafted) {
      // Not over a part written while the draft was on its way.
      setSummary((now) => {
        const next = { ...now };
        for (const { key } of SUMMARY_PARTS) if (now[key] === summary[key]) next[key] = drafted.summary[key];
        return next;
      });
      setUpdates(drafted.updates);
      setAccepted({});
    } else if (!noted) {
      setSummarizeNote("empty");
    }
  }

  async function accept(field: keyof CallUpdates) {
    const value = updates[field];
    // A venue names the first location when it has only an address; any other
    // venue goes first as a new place, keeping the old one below it to edit.
    const first = locations[0];
    const fields =
      field === "venue"
        ? {
          locations:
            first && !first.label?.trim()
              ? [{ ...first, label: String(value) }, ...locations.slice(1)]
              : [{ label: String(value) }, ...locations],
        }
        : { [field]: value };
    setAccepted((prev) => ({ ...prev, [field]: undefined }));
    const sent = await postJson(
      "/api/admin/update",
      { id: projectId, fields },
      { fallback: "Couldn't save. Try again.", typed: false },
    );
    // A recap left unsent was written from the old details.
    if (sent.ok) composeDraft.dropTemplate(projectId, "discovery-recap");
    setAccepted((prev) => ({ ...prev, [field]: sent.ok ? { state: "ok" } : { state: "error", error: sent.error } }));
  }

  async function save(): Promise<boolean> {
    setSaveState("saving");
    const sent = await postJson(
      "/api/admin/update",
      { id: projectId, callSummary: summary },
      { fallback: "Couldn't save the summary. Try again." },
    );
    if (!sent.ok) {
      setSaveError(sent.error);
      setSaveState("error");
      return false;
    }
    // A recap left unsent was written from the old summary.
    composeDraft.dropTemplate(projectId, "discovery-recap");
    setSavedSummary(summary);
    setSaved({ held: !!sent.json.held, followUp: !!sent.json.followUp });
    setSaveState("ok");
    return true;
  }

  // The recap draft reads the saved summary: an edited one is saved first, and
  // the page refreshed, so Back finds the saved summary rather than the copy
  // the browser kept from before.
  async function writeRecap() {
    if (dirty && hasText) {
      if (!(await save())) return;
      onSaved();
    }
    router.push(`/admin/projects/${projectId}?compose=discovery-recap#compose`);
  }

  const unsaved =
    notesState === "signed-out"
      ? "You're signed out, so your latest notes haven't saved and the summary can't read them. Sign in again in another tab, then try again."
      : notesState === "gone"
        ? "That project isn't here anymore, so there's nothing for the summary to read."
        : notesState === "conflict"
          ? "These notes stopped saving because they changed in another window, so the summary can't read them. Copy anything new, then reload."
          : notesState === "rejected"
            ? "Your latest change couldn't save, so the summary can't read it. Edit it and try again."
            : "Your latest notes haven't saved, so the summary can't read them yet. Try again in a moment.";

  const suggested = (Object.keys(updates) as (keyof CallUpdates)[]).filter(
    (k) => updates[k] !== undefined && updates[k] !== null,
  );

  return (
    <AreaPart
      title="After the call"
      aside={
        canRun && (
          <Button
            variant="main"
            size="sm"
            onClick={summarize}
            loading={draft.status === "loading"}
            loadingLabel="Writing it up…"
          >
            Summarize the call
          </Button>
        )
      }
    >
      <Panel size="roomy" className="space-y-4">
        {/* This click's outcome first: a skipped run leaves the last one's status.
          Notes that hadn't saved and since have leave nothing to say. */}
        <FormStatus
          state={summarizeNote === "unsaved" && allSaved ? "idle" : summarizeNote ? "error" : draft.line.state}
          ok="Drafted from your notes. Edit, then save."
          error={
            summarizeNote === "unsaved"
              ? unsaved
              : summarizeNote === "empty" && draft.status === "empty"
                ? "Nothing to summarize yet. Add answers or notes first."
                : draft.line.error
          }
          className="block"
        />
        {call?.heldAt && (
          <p className="text-[0.9375rem] text-muted">
            Call held {formatHumanDate(call.heldAt, { timeZone: STUDIO_TIME_ZONE })}.
          </p>
        )}

        {SUMMARY_PARTS.map((part) => (
          <div key={part.key}>
            <label htmlFor={`summary-${part.key}`} className={labelClass}>
              {part.label}{" "}
              <span className="font-normal text-muted">
                {SUMMARY_USE_NOTE[part.use]}
              </span>
            </label>
            <textarea
              id={`summary-${part.key}`}
              rows={3}
              maxLength={SUMMARY_PART_MAX}
              value={summary[part.key]}
              onChange={(e) => setSummary((prev) => ({ ...prev, [part.key]: e.target.value }))}
              className={inputClass}
            />
          </div>
        ))}

        {suggested.length > 0 && (
          <div>
            <Label>Suggested updates</Label>
            <ul>
              {suggested.map((field) => (
                <li key={field} className="flex flex-wrap items-center gap-x-4">
                  <span>
                    {UPDATE_LABEL[field]}:{" "}
                    <strong>
                      {field === "eventDate" ? formatHumanDate(String(updates[field])) : String(updates[field])}
                    </strong>
                    {field === "venue" && venueNow && accepted.venue?.state !== "ok" && (
                      <span className="text-muted"> (now {venueNow})</span>
                    )}
                  </span>
                  {accepted[field]?.state !== "ok" && (
                    <Button variant="text" onClick={() => accept(field)}>
                      Accept
                    </Button>
                  )}
                  <FormStatus state={accepted[field]?.state ?? "idle"} error={accepted[field]?.error} />
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
          <Button
            variant="main"
            onClick={async () => {
              if (await save()) onSaved();
            }}
            disabled={!hasText}
            loading={saveState === "saving"}
            loadingLabel="Saving…"
          >
            Save summary
          </Button>
          <Button variant="text" onClick={writeRecap} disabled={saveState === "saving"}>
            Write the recap
          </Button>
        </div>
        <FormStatus
          state={saveState === "saving" ? "idle" : saveState}
          ok={
            saved.held
              ? saved.followUp
                ? "Saved. The call is marked held, and a follow-up is set to send the recap, or the contract and invoice."
                : "Saved. The call is marked held."
              : "Saved."
          }
          error={saveError}
          className="block"
        />
      </Panel>
    </AreaPart>
  );
}
