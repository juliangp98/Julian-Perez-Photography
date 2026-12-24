"use client";

// "Help me write this": an opt-in panel that shapes rough notes into a short
// answer through /api/assist/draft. The notes start from the field's words as
// plain text (`seedText`, read when the panel opens, never the field's own
// value), and the draft lands in a separate editable box. It goes back to the
// field, as text, only on "Use this": AssistedTextarea puts it in its
// textarea, and the portal's message box turns it into paragraphs. A try that
// brings nothing leaves the notes, and a draft from an earlier one, as they
// were. Shown only when AI is configured (`assist.enabled`).

import { useRef, useState } from "react";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import { inputClass } from "@/components/ui/fields/Field";
import { postJson } from "@/lib/post-json";

export type AssistContext = {
  clientName?: string;
  details?: { label: string; value: string }[];
};

export type AssistConfig = {
  kind: "inquiry" | "questionnaire" | "portal-note";
  question: string;
  service?: string;
  enabled: boolean;
  // Called at draft time so the snapshot of sibling answers / project details
  // is current.
  getContext?: () => AssistContext;
};

// The longest notes /api/assist/draft accepts.
const NOTES_MAX = 2000;

type Status = "idle" | "drafting" | "error";

export default function WritingAssist({
  id,
  assist,
  seedText,
  onUse,
}: {
  // The field's id: the panel's own boxes are named from it.
  id: string;
  assist: AssistConfig;
  // The field's words as plain text, read when the panel opens.
  seedText: () => string;
  // The draft as text, handed back on "Use this".
  onUse: (draft: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState("");
  const [draft, setDraft] = useState("");
  // Whether a draft has come, so its box stays when a later try fails or the
  // draft is emptied by hand.
  const [drafted, setDrafted] = useState(false);
  const [tip, setTip] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState("");

  // Which request is current: the answer to one that was cancelled is dropped,
  // never put over a newer draft being edited.
  const latest = useRef(0);

  if (!assist.enabled) return null;

  function openPanel() {
    setNotes(seedText().slice(0, NOTES_MAX));
    setDraft("");
    setDrafted(false);
    setTip(null);
    setStatus("idle");
    setOpen(true);
  }

  function closePanel() {
    latest.current++;
    setOpen(false);
    setStatus("idle");
  }

  async function runDraft() {
    if (status === "drafting") return;
    const request = ++latest.current;
    setStatus("drafting");
    // Snapshot + bound the context to what the endpoint accepts (≤20 rows,
    // ≤300 chars each) so a long questionnaire never trips the schema.
    const rawCtx = assist.getContext?.();
    const context = rawCtx
      ? {
          clientName: rawCtx.clientName?.slice(0, 120),
          details: (rawCtx.details ?? [])
            .filter((d) => d.value?.trim())
            .slice(0, 20)
            .map((d) => ({
              label: d.label.slice(0, 120),
              value: d.value.trim().slice(0, 300),
            })),
        }
      : undefined;
    const answer = await postJson(
      "/api/assist/draft",
      { kind: assist.kind, question: assist.question, service: assist.service, notes, context },
      { fallback: "Couldn't draft. Try again.", typed: !!notes.trim() },
    );
    if (request !== latest.current) return;
    const { draft: words, tip: hint } = answer.json;
    if (answer.ok && typeof words === "string" && words.trim()) {
      setDraft(words);
      setDrafted(true);
      setTip(typeof hint === "string" && hint.trim() ? hint : null);
      setStatus("idle");
      return;
    }
    setError(answer.ok ? "Nothing came back. Try again." : answer.error);
    setStatus("error");
  }

  function applyDraft() {
    onUse(draft);
    closePanel();
  }

  if (!open) {
    return (
      <div className="mt-2">
        <Button variant="secondary" size="sm" onClick={openPanel}>
          Help me write this
        </Button>
      </div>
    );
  }

  return (
    <div className="mt-3 rounded-lg border border-accent/40 bg-accent/[0.04] p-4 space-y-3">
      <div>
        <label
          htmlFor={`${id}-assist-notes`}
          className="block text-xs font-medium uppercase tracking-[0.15em] text-muted mb-1.5"
        >
          Your rough notes
        </label>
        <textarea
          id={`${id}-assist-notes`}
          rows={2}
          maxLength={NOTES_MAX}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="A few rough notes, or even keywords. I'll shape them into a clear answer."
          className={inputClass}
        />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="secondary"
          size="sm"
          onClick={runDraft}
          loading={status === "drafting"}
          loadingLabel="Drafting…"
        >
          {drafted ? "Try again" : "Draft this"}
        </Button>
        <Button variant="text" onClick={closePanel}>
          Cancel, keep mine
        </Button>
        <FormStatus state={status} error={error} />
      </div>

      {drafted && status !== "drafting" && (
        <div className="space-y-2 border-t border-accent/20 pt-3">
          <label
            htmlFor={`${id}-assist-draft`}
            className="block text-xs font-medium uppercase tracking-[0.15em] text-muted"
          >
            Suggested draft: edit it, then use it
          </label>
          <textarea
            id={`${id}-assist-draft`}
            rows={5}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className={inputClass}
          />
          {tip && (
            <p className="text-xs text-muted">
              <span className="text-accent">Tip:</span> {tip}
            </p>
          )}
          <Button size="sm" onClick={applyDraft}>
            Use this
          </Button>
        </div>
      )}
    </div>
  );
}
