"use client";

// Questionnaire answers held for review on the project page's Overview,
// above the project's own answers: they came without the project's link onto
// a project that already had answers, so nothing of theirs was applied. The
// panel says when they came, links their plan PDF, reads out the answers
// (with the questionnaire they answer), and offers Accept and Discard, each
// asked first (/api/admin/questionnaire/held, which echoes the set's time so
// a newer set is never acted on by mistake). After one succeeds, both stay
// off until a different set is shown. The line after an action sits below
// the panel and stays mounted with no set held, so it outlasts the refresh
// that clears the panel; a success moves focus to it.

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import Panel from "@/components/ui/Panel";
import QuestionnaireCallout from "@/components/portal/QuestionnaireCallout";
import type { AnswerGroup } from "@/lib/questionnaire-digest";

// One held set as the page reads it.
export type HeldSet = {
  // When it came, exactly as stored: the route claims the set by it.
  at: string;
  // The studio's day it came, as the page shows it.
  when: string;
  // The answers, read with the questionnaire they answer (null when they
  // can't be), and the stored answers as they came.
  groups: AnswerGroup[] | null;
  snapshot: string;
  // That questionnaire's name, when it isn't the project's own service.
  otherService?: string;
  // Their plan PDF, through the file route.
  pdf?: { name: string; href: string };
};

type Action = "accept" | "discard";

// What each action asks first; Discard names the PDF only when the set has
// one.
const ASK = {
  accept:
    "Accept these answers? They replace the project's current answers and details, and a booked project moves to planning.",
  discard: "Discard these answers? They're deleted. This can't be undone.",
  discardWithPdf: "Discard these answers? They and their PDF are deleted. This can't be undone.",
} as const;
const DONE: Record<Action, string> = {
  accept: "Accepted. These are the project's answers now.",
  discard: "Discarded. The project's answers are as they were.",
};
const FAILED = "Couldn't do that. Try again.";

export default function HeldAnswers({ projectId, held }: { projectId: string; held?: HeldSet }) {
  const router = useRouter();
  const [busy, setBusy] = useState<Action | null>(null);
  // The last action that succeeded, and the set it acted on.
  const [done, setDone] = useState<{ action: Action; at: string } | null>(null);
  const [error, setError] = useState("");
  const status = useRef<HTMLDivElement>(null);
  // A different set shown since (newer answers, after a refresh) clears an
  // error about the last one.
  const [seen, setSeen] = useState(held?.at);
  if (held?.at !== seen) {
    setSeen(held?.at);
    setError("");
  }
  // Settled: the set shown is the one the last success acted on.
  const settled = !!held && done?.at === held.at;

  useEffect(() => {
    if (done) status.current?.focus();
  }, [done]);

  async function act(action: Action) {
    if (!held || settled) return;
    const ask = action === "accept" ? ASK.accept : held.pdf ? ASK.discardWithPdf : ASK.discard;
    if (!window.confirm(ask)) return;
    setBusy(action);
    setError("");
    try {
      const res = await fetch("/api/admin/questionnaire/held", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: projectId, action, at: held.at }),
      });
      if (res.ok) {
        setDone({ action, at: held.at });
        router.refresh();
      } else {
        const answer = (await res.json().catch(() => ({}))) as { error?: string };
        setError(answer.error || FAILED);
      }
    } catch {
      setError(FAILED);
    }
    setBusy(null);
  }

  return (
    <>
      {held && (
        <div id="held-answers" className="scroll-mt-24">
          <Panel tone="accent" className="space-y-4">
            <div>
              <h3 className="font-serif text-xl">Answers held for review</h3>
              <p className="mt-1 text-sm text-muted">
                {`These came on ${held.when} without the project's link, so they're held for you to check. Nothing in them is applied until you accept them.`}
              </p>
              {held.otherService && (
                <p className="mt-1 text-sm text-muted">{`They answer the ${held.otherService} questionnaire.`}</p>
              )}
            </div>
            {held.pdf && (
              <p className="text-sm">
                <a
                  href={held.pdf.href}
                  target="_blank"
                  rel="noreferrer"
                  className="underline underline-offset-4 hover:text-accent"
                >
                  {held.pdf.name}
                </a>
              </p>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Button
                size="sm"
                onClick={() => act("accept")}
                loading={busy === "accept"}
                loadingLabel="Accepting…"
                disabled={busy !== null || settled}
              >
                Accept
              </Button>
              <Button
                size="sm"
                variant="danger"
                onClick={() => act("discard")}
                loading={busy === "discard"}
                loadingLabel="Discarding…"
                disabled={busy !== null || settled}
              >
                Discard
              </Button>
            </div>
            {held.snapshot.trim() && (
              <QuestionnaireCallout groups={held.groups} rawSnapshot={held.snapshot} title="The held answers" />
            )}
          </Panel>
        </div>
      )}
      {/* The line after an action, mounted whether or not a set is held; it
          takes no room while empty. */}
      <div id="held-answers-status" ref={status} tabIndex={-1} className="empty:hidden focus:outline-none">
        <FormStatus
          state={error ? "error" : done ? "ok" : "idle"}
          ok={done ? DONE[done.action] : undefined}
          error={error}
          className="block"
        />
      </div>
    </>
  );
}
