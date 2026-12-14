"use client";

// "Help me write this": an opt-in panel that shapes rough notes into a short
// answer through /api/assist/draft. The notes start from the field's words as
// plain text (`seedText`, read when the panel opens, never the field's own
// value), and the draft lands in a separate editable box. It goes back to the
// field, as text, only on "Use this": AssistedTextarea puts it in its
// textarea, and the portal's message box turns it into paragraphs. Shown only
// when AI is configured (`assist.enabled`).

import { useState } from "react";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import { inputClass } from "@/components/ui/fields/Field";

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

type Status = "idle" | "drafting" | "drafted" | "error";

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
  const [tip, setTip] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>("idle");

  if (!assist.enabled) return null;

  function openPanel() {
    setNotes(seedText().slice(0, NOTES_MAX));
    setDraft("");
    setTip(null);
    setStatus("idle");
    setOpen(true);
  }

  function closePanel() {
    setOpen(false);
    setStatus("idle");
  }

  async function runDraft() {
    if (status === "drafting") return;
    setStatus("drafting");
    setTip(null);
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
    try {
      const res = await fetch("/api/assist/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: assist.kind,
          question: assist.question,
          service: assist.service,
          notes,
          context,
        }),
      });
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (typeof data.draft === "string" && data.draft.trim()) {
        setDraft(data.draft);
        setTip(
          typeof data.tip === "string" && data.tip.trim() ? data.tip : null,
        );
        setStatus("drafted");
      } else {
        // No usable draft (e.g. AI unconfigured) — surface as a soft error.
        setStatus("error");
      }
    } catch {
      setStatus("error");
    }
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
          {status === "drafted" ? "Try again" : "Draft this"}
        </Button>
        <Button variant="text" onClick={closePanel}>
          Cancel, keep mine
        </Button>
        <FormStatus state={status} error="Couldn’t draft. Try again." />
      </div>

      {status === "drafted" && (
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
