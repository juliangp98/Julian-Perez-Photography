"use client";

// Beside the project's next step, for work done outside the site: Already
// sent (a stage email written from Gmail, say), which notes it in the log and
// moves the project on as sending it would, or Mark handled (a step the Today
// list shows too: a client's message answered another way, a date hold that
// ran out), which marks the row they share, on the project it's on
// (`handledOn`: on a booking's session, the session that holds the answer).
// It lives as long as the project's page, so its confirmation stays on screen
// when the next step it brings in has no such button. A review request noted
// on a booking's session says which other sessions' anniversary emails it
// cleared, and a booking welcome which others it moved, as Compose does. A
// quote noted on a date someone else has says it started no hold. Noted twice,
// an email is in the log twice, so with no answer Already sent says to look
// first (`once`); marking a row handled again changes nothing.

import { useState } from "react";
import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import { composeDraft } from "@/components/admin/compose-draft";
import type { SendMoved } from "@/lib/email/apply-send";
import { alsoMovedLine, anniversaryClearedLine, noHoldLine, notMovedLine } from "@/lib/email/send-effects";
import { postJson } from "@/lib/post-json";

// What the route answers for an email noted as sent.
type Noted = { moved?: SendMoved; notMoved?: string[]; noHold?: boolean };

export default function StepSettled({
  projectId,
  sent,
  handled,
  handledOn,
}: {
  projectId: string;
  // The template sent another way.
  sent?: string;
  // The Today row key the step shares.
  handled?: string;
  // The project that row is on, when it isn't this one.
  handledOn?: string;
}) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "saving" | "ok" | "error">("idle");
  // What was settled last, and what this step offers to settle.
  const [settled, setSettled] = useState<{ key: string; text: string } | null>(null);
  const key = sent ? `sent:${sent}` : handled ? `handled:${handled}` : "";
  // What a noted send couldn't move (the status, the hold, the follow-up).
  const [notMoved, setNotMoved] = useState("");
  const [error, setError] = useState("");
  // A failure belongs to the step it was for: a new step clears it.
  const [seenKey, setSeenKey] = useState(key);
  if (key !== seenKey) {
    setSeenKey(key);
    if (state === "error") setState("idle");
  }

  async function settle() {
    setState("saving");
    setNotMoved("");
    setError("");
    const answer = await postJson(
      "/api/admin/update",
      sent ? { id: projectId, sent } : { id: handledOn ?? projectId, dismiss: { key: handled } },
      { fallback: "Couldn't save. Try again.", typed: false, ...(sent ? { once: "hub" as const } : {}) },
    );
    if (!answer.ok) {
      setError(answer.error);
      setState("error");
      return;
    }
    const { moved, notMoved: left, noHold } = answer.json as Noted;
    setNotMoved(notMovedLine("Noted", left));
    // An email left unsent on that template has gone another way.
    if (sent) composeDraft.dropTemplate(projectId, sent);
    setSettled({
      key,
      text: sent
        ? [
            "Noted as sent.",
            moved?.followUpCleared ? "Follow-up cleared." : "",
            anniversaryClearedLine(moved?.anniversaryCleared),
            alsoMovedLine(moved?.alsoMoved),
            noHoldLine(noHold),
          ]
            .filter(Boolean)
            .join(" ")
        : "Marked handled.",
    });
    setState("ok");
    router.refresh();
  }

  const offer = !!key && settled?.key !== key;
  if (!offer && state !== "ok" && state !== "error") return null;
  return (
    <span className="inline-flex items-center gap-3">
      {offer && (
        <Button variant="text" loading={state === "saving"} loadingLabel="Saving…" onClick={settle}>
          {sent ? "Already sent" : "Mark handled"}
        </Button>
      )}
      <FormStatus state={state} ok={settled?.text ?? "Saved."} error={error} />
      {state === "ok" && notMoved && <FormStatus state="error" error={notMoved} />}
    </span>
  );
}
