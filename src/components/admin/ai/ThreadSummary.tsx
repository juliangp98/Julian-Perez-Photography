"use client";

// The AI summary of the project's thread, in the Messages tab's rail: where
// things stand, what's decided, the open questions, what waits on Julian and
// the key facts, with what it covers ("Through Dec 3, 4:12 PM, 12
// messages.") and whether the thread has moved on since (`newer` and
// `changed`, read on the server against the saved summary). Update makes it
// again through /api/admin/ai (kind "thread-summary") and refreshes the page.
//
// The first one makes itself after the page draws when `autoRun` says so
// (shouldAutoRun in src/lib/ai/thread-summary.ts), once per browser tab: the
// sessionStorage key is written before the call, and while it's there the
// panel never runs itself. So a tab switched mid-run makes no second call,
// and a failed run shows its error and waits for Update. One that finds
// nothing to sum up says nothing, since nobody asked. A ref keeps a double
// mount to one run. Julian's alone: never in the portal or View as client.
//
// On a booking's session (`bookingId`) the summary is the booking's, the same
// on every session's tab: `saved` is the booking's (savedThreadSummary, never
// the session's own from before the booking), and the first run is claimed
// once per tab for the whole booking, so opening each session makes one run.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { RailCard } from "@/components/ui/RailCard";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import type { SavedThreadSummary } from "@/lib/ai/thread-summary";
import { formatHumanDate, STUDIO_TIME_ZONE } from "@/lib/field-format";
import { useAiAction } from "./useAiAction";

// The browser tab's note that the first summary was asked for: the
// booking's on a booking's session, else the project's.
const autoKey = (projectId: string, bookingId?: string) =>
  `thread-summary-auto:${bookingId ? `booking-${bookingId}` : projectId}`;

// Claims the first run for this browser tab: false when it was claimed
// before, or when the tab can't keep the note (the run would then repeat on
// every visit, so it waits for Update instead).
function claimFirstRun(key: string): boolean {
  try {
    if (window.sessionStorage.getItem(key)) return false;
    window.sessionStorage.setItem(key, "1");
    return true;
  } catch {
    return false;
  }
}

// What the summary covers: "Through Dec 3, 4:12 PM, 12 messages.", then how
// the thread has moved on since, when that's known, and the rows it couldn't
// read.
function coveredParts(s: SavedThreadSummary, moved?: { newer: number; changed: boolean }) {
  const { count = 0, left = 0, sentAt = "" } = s.through ?? {};
  const when = formatHumanDate(sentAt, { timeZone: STUDIO_TIME_ZONE, month: "short", withYear: false, withTime: true });
  return {
    through: `${when ? `Through ${when}, ` : ""}${count} ${count === 1 ? "message" : "messages"}.`,
    newer: !moved?.changed && moved?.newer ? `${moved.newer} newer.` : "",
    changed: !!moved?.changed,
    left: left === 1 ? "The oldest one was left out for length." : left > 1 ? `The oldest ${left} were left out for length.` : "",
  };
}

function Section({ title, items }: { title: string; items: ReactNode[] }) {
  if (!items.length) return null;
  return (
    <div>
      <h3 className="text-xs uppercase tracking-[0.18em] text-muted">{title}</h3>
      <ul className="mt-1.5 list-disc pl-5 text-sm space-y-1">
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

export default function ThreadSummary({
  projectId,
  bookingId,
  saved,
  newer,
  changed,
  autoRun,
  aiEnabled,
}: {
  projectId: string;
  // The booking this project is a session of, when it is one.
  bookingId?: string;
  // The saved summary: the booking's on a booking's session.
  saved?: SavedThreadSummary;
  // Rows the summary reads that the saved one doesn't cover.
  newer: number;
  // A row the saved one covered is no longer read.
  changed: boolean;
  // Make the first summary after the page draws (shouldAutoRun).
  autoRun: boolean;
  // False when AI isn't set up: a saved summary shows, without the button.
  aiEnabled: boolean;
}) {
  const router = useRouter();
  const { run, status, result, error } = useAiAction<SavedThreadSummary>(
    "/api/admin/ai",
    (json) => (json.generated ? (json.saved as SavedThreadSummary) : null),
    { initial: saved ?? null },
  );
  // How the last run ended, for the line under the button.
  const [outcome, setOutcome] = useState<"" | "made" | "updated" | "empty">("");
  const started = useRef(false);

  // The saved summary, or one this panel just made, whichever is newer.
  const shown = result && (!saved || result.at > saved.at) ? result : saved;
  // `newer` and `changed` are read against the saved one: a summary just
  // made waits for the refresh to say.
  const current = !!shown && shown.at === saved?.at;

  async function summarize(had: boolean) {
    const made = await run({ projectId, kind: "thread-summary" });
    setOutcome(made ? (had ? "updated" : "made") : "empty");
    if (made) router.refresh();
  }

  // The first summary, once, after the page draws.
  useEffect(() => {
    if (!autoRun || !aiEnabled || started.current) return;
    started.current = true;
    if (!claimFirstRun(autoKey(projectId, bookingId))) return;
    run({ projectId, kind: "thread-summary" }).then((made) => {
      if (!made) return;
      setOutcome("made");
      router.refresh();
    });
  }, [autoRun, aiEnabled, projectId, bookingId, run, router]);

  const r = shown?.result;
  const covered = shown && coveredParts(shown, current ? { newer, changed } : undefined);
  // An empty answer beside a summary isn't an empty thread: it was cut off.
  const failed = status === "error" || (outcome === "empty" && !!shown);
  const statusState = status === "loading" ? "idle" : failed ? "error" : outcome ? "ok" : "idle";
  const okText =
    outcome === "empty"
      ? "There's nothing on the thread to sum up yet."
      : outcome === "made"
        ? "Summary ready."
        : "Summary updated.";

  return (
    <RailCard title="Thread summary">
      <div className="space-y-4">
        {r ? (
          <>
            <p className="text-sm leading-relaxed">{r.standing}</p>
            <Section title="Decided" items={r.decided ?? []} />
            <Section title="Open questions" items={r.openQuestions ?? []} />
            <Section title="Waiting on Julian" items={r.waitingOnJulian ?? []} />
            <Section
              title="Key facts"
              items={(r.keyFacts ?? []).map((k, i) => (
                <span key={i}>
                  {k.fact}
                  {k.date && <span className="text-muted"> ({k.date})</span>}
                </span>
              ))}
            />
          </>
        ) : !aiEnabled ? (
          <p className="text-sm text-muted">The summary needs AI set up.</p>
        ) : (
          status !== "loading" && <p className="text-sm text-muted">No summary yet.</p>
        )}

        {covered && (
          <p role="status" className="text-xs text-muted">
            {covered.through}
            {covered.newer && ` ${covered.newer}`}
            {covered.changed && <span className="text-danger"> Changed since this summary.</span>}
            {covered.left && ` ${covered.left}`}
          </p>
        )}

        {aiEnabled ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => summarize(!!shown)}
              loading={status === "loading"}
              loadingLabel="Reading the thread…"
            >
              Update
            </Button>
            <FormStatus state={statusState} ok={okText} error={error} />
          </div>
        ) : (
          r && <p className="text-xs text-muted">Updating it needs AI set up.</p>
        )}
      </div>
    </RailCard>
  );
}
