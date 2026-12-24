"use client";

// Questionnaire answers held for review on the project page's Overview,
// above the project's own answers: they came without the project's link onto
// a project that already had answers, so nothing of theirs was applied. The
// panel says when they came, lists which of the project's own details an
// Accept changes, links their plan PDF, reads out the answers (with the
// questionnaire they answer), and offers Accept and Discard, each asked first
// (/api/admin/questionnaire/held, which echoes the set's time so a newer set
// is never acted on by mistake). On a booking's session, "Answers for" picks
// the session Accept puts them on: the holder, or another of the booking's
// open sessions of their service (heldAnswerChoices in src/lib/clients.ts),
// and the list is that session's. After one succeeds, both stay off until a
// different set is shown. The line after an action sits below the panel and
// stays mounted with no set held, so it outlasts the refresh that clears the
// panel; a success moves focus to it.

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import Panel from "@/components/ui/Panel";
import SelectField from "@/components/ui/fields/SelectField";
import QuestionnaireCallout from "@/components/portal/QuestionnaireCallout";
import type { HeldChoice, HeldChoices } from "@/lib/clients";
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
  // A line for each of the project's own details an Accept here changes, none
  // when it changes nothing (heldChangesOn in src/lib/form-key.ts). Each of
  // `choices` has its own.
  changes?: string[];
  // On a booking's session, where Accept may put them: the holder first,
  // then the booking's other open sessions of their service, and the one
  // picked to begin with (heldAnswerChoices). Absent when only the holder
  // qualifies.
  choices?: HeldChoices;
};

type Action = "accept" | "discard";

// What each action asks first; Discard names the PDF only when the set has
// one, and Accept names the session when "Answers for" offers a choice.
const ASK = {
  accept:
    "Accept these answers? They're added to the project's answers and details, replacing any that differ, and a booked project moves to planning.",
  acceptFor: (name: string) =>
    `Accept these answers for ${name}? They're added to its answers and details, replacing any that differ, and a booked session moves to planning.`,
  discard: "Discard these answers? They're deleted. This can't be undone.",
  discardWithPdf: "Discard these answers? They and their PDF are deleted. This can't be undone.",
} as const;
const DONE = {
  accept: "Accepted. They're in the project's answers now.",
  acceptFor: (name: string) => `Accepted. They're in ${name}'s answers now.`,
  discard: "Discarded. The project's answers are as they were.",
} as const;
// After an accepted line, when the plan PDF of the joined answers couldn't be
// made, so the one the project lists, if any, is of the answers before.
const WITHOUT_PLAN = "A new plan PDF couldn't be made.";
const FAILED = "Couldn't do that. Try again.";

// What heads the list of the project's own details an Accept changes.
const CHANGES = "Accept also changes:";

// A session as "Answers for" lists it.
const choiceLabel = (c: HeldChoice) => (c.answered ? `${c.name} (has answers)` : c.name);

export default function HeldAnswers({ projectId, held }: { projectId: string; held?: HeldSet }) {
  const router = useRouter();
  const [busy, setBusy] = useState<Action | null>(null);
  // The last action that succeeded, the set it acted on, and its line.
  const [done, setDone] = useState<{ action: Action; at: string; line: string } | null>(null);
  const [error, setError] = useState("");
  const status = useRef<HTMLDivElement>(null);
  // The session Accept puts the answers on, when "Answers for" offers one.
  const choices = held?.choices;
  const [target, setTarget] = useState(choices?.preselect ?? projectId);
  // A different set shown since (newer answers, after a refresh) clears an
  // error about the last one and picks its own session to begin with.
  const [seen, setSeen] = useState(held?.at);
  if (held?.at !== seen) {
    setSeen(held?.at);
    setError("");
    setTarget(choices?.preselect ?? projectId);
  }
  const picked = choices?.choices.find((c) => c.id === target);
  const changes = (picked ? picked.changes : held?.changes) ?? [];
  // Settled: the set shown is the one the last success acted on.
  const settled = !!held && done?.at === held.at;

  useEffect(() => {
    if (done) status.current?.focus();
  }, [done]);

  async function act(action: Action) {
    if (!held || settled) return;
    const ask =
      action === "accept"
        ? picked
          ? ASK.acceptFor(picked.name)
          : ASK.accept
        : held.pdf
          ? ASK.discardWithPdf
          : ASK.discard;
    if (!window.confirm(ask)) return;
    const line = action === "accept" ? (picked ? DONE.acceptFor(picked.name) : DONE.accept) : DONE.discard;
    // Onto another session only when one is picked; the holder is today's
    // Accept.
    const onto = action === "accept" && picked && picked.id !== projectId ? { target: picked.id, seen: picked.seen } : {};
    setBusy(action);
    setError("");
    try {
      const res = await fetch("/api/admin/questionnaire/held", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: projectId, action, at: held.at, ...onto }),
      });
      const answer = (await res.json().catch(() => ({}))) as { error?: string; withoutPlan?: boolean };
      if (res.ok) {
        setDone({ action, at: held.at, line: answer.withoutPlan ? `${line} ${WITHOUT_PLAN}` : line });
        router.refresh();
      } else {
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
            {choices && (
              <SelectField
                id="held-answers-for"
                label="Answers for"
                value={target}
                onChange={setTarget}
                options={choices.choices.map((c) => ({ value: c.id, label: choiceLabel(c) }))}
                disabled={busy !== null || settled}
              />
            )}
            {changes.length > 0 && (
              <div className="text-sm">
                <p>{CHANGES}</p>
                <ul className="mt-1 space-y-1 text-muted">
                  {changes.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
            )}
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
          ok={done?.line}
          error={error}
          className="block"
        />
      </div>
    </>
  );
}
