"use client";

// The project's next follow-up: a day and what it's for, one per project.
// Emails sent from Compose set it; here it's set, moved or cleared by hand.
// The day shown is the one it's for today, which can be later than the stored
// one (src/lib/follow-up.ts), and one that's settled or waiting on an answer
// stays in sight with why, and is never due. A change names the stored
// follow-up it was made against, its day and its note, so one set meanwhile
// (by a send in another tab) is never overwritten: the change is refused and
// the page shows the new one. One being written and not saved yet is there on
// the page's other tabs (standing-draft.ts).

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Badge from "@/components/ui/Badge";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import Label from "@/components/ui/Label";
import DateField from "@/components/ui/fields/DateField";
import TextField from "@/components/ui/fields/TextField";
import { formatHumanDate } from "@/lib/field-format";
import { FOLLOW_UP_QUIET, type FollowUpState } from "@/lib/follow-up";
import { postJson } from "@/lib/post-json";
import { standingDraft } from "@/lib/standing-draft";

const CHANGED = "That follow-up changed since this page loaded. Here's the new one.";

// A follow-up as stored: what a change is made against. None is null.
type Stored = { at: string; note: string } | null;
const storedOf = (f?: FollowUpState): Stored => (f ? { at: f.stored, note: f.note } : null);
const same = (a: Stored, b: Stored) => a?.at === b?.at && a?.note === b?.note;

export default function FollowUpEditor({
  projectId,
  state: followUp,
  today,
}: {
  projectId: string;
  // The follow-up as it reads today (followUpState), none when none is set.
  state?: FollowUpState;
  // The studio's calendar day, for whether it's due.
  today: string;
}) {
  const now = storedOf(followUp);
  const router = useRouter();
  const [kept] = useState(() => standingDraft.get(projectId).followUp);
  const [editing, setEditing] = useState(!!kept);
  // The follow-up the open editor was opened on: a change is made against it,
  // even if the page has heard of a newer one since.
  const [base, setBase] = useState<Stored>(kept?.base ?? null);
  const [day, setDay] = useState(kept?.day ?? followUp?.at ?? "");
  const [text, setText] = useState(kept?.text ?? followUp?.note ?? "");
  useEffect(() => {
    standingDraft.keep(projectId, { followUp: editing ? { base, day, text } : undefined });
  }, [projectId, editing, base, day, text]);
  const [state, setState] = useState<"idle" | "saving" | "ok" | "error">("idle");
  const [error, setError] = useState("");
  // A follow-up changed by something else (a send, the Today list) clears the
  // line under this one; one this editor changed keeps its own.
  const [seen, setSeen] = useState(now);
  const [ownChange, setOwnChange] = useState(false);
  if (!same(now, seen)) {
    setSeen(now);
    if (ownChange) {
      setOwnChange(false);
    } else if (!editing) {
      setState("idle");
      setError("");
    }
  }

  function open() {
    setBase(now);
    setDay(followUp?.at ?? "");
    setText(followUp?.note ?? "");
    setState("idle");
    setEditing(true);
  }

  async function save(next: string | null, against: Stored) {
    const note = text.trim();
    setState("saving");
    setError("");
    const sent = await postJson(
      "/api/admin/update",
      {
        id: projectId,
        followUp: {
          at: next,
          ...(next ? { note } : {}),
          expect: against?.at ?? null,
          ...(against ? { expectNote: against.note } : {}),
        },
      },
      // Clearing one sends nothing typed.
      { fallback: "Couldn't save the follow-up. Try again.", typed: next !== null },
    );
    // The refresh brings a different follow-up only when this page still
    // showed the one the change was made against, or the change made one.
    if (sent.status === 409) {
      setError(CHANGED);
      setState("error");
      setEditing(false);
      setOwnChange(same(against, now));
      router.refresh();
      return;
    }
    if (!sent.ok) {
      setError(sent.error);
      setState("error");
      return;
    }
    setState("ok");
    setEditing(false);
    setOwnChange(!same(next ? { at: next, note } : null, now));
    router.refresh();
  }

  const status = (
    <FormStatus
      state={state === "ok" ? "ok" : state === "error" ? "error" : "idle"}
      error={error}
      className="block"
    />
  );

  if (editing) {
    return (
      <div className="space-y-3">
        <DateField id="follow-up-day" label="Follow up on" value={day} onChange={setDay} />
        <TextField
          id="follow-up-note"
          label="What for (optional)"
          value={text}
          onChange={setText}
          maxLength={200}
        />
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
          <Button
            variant="main"
            size="sm"
            disabled={!/^\d{4}-\d{2}-\d{2}$/.test(day)}
            loading={state === "saving"}
            loadingLabel="Saving…"
            onClick={() => save(day, base)}
          >
            Save follow-up
          </Button>
          <Button
            variant="text"
            onClick={() => {
              setEditing(false);
              setState("idle");
              setError("");
            }}
          >
            Cancel
          </Button>
        </div>
        {status}
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <Label>Next follow-up</Label>
      {followUp ? (
        <p className={`text-sm wrap-anywhere ${followUp.quiet ? "text-muted" : ""}`}>
          <span>{`${formatHumanDate(followUp.at)}${followUp.note ? `: ${followUp.note}` : ""}`}</span>
          {!followUp.quiet && followUp.at <= today && (
            <Badge tone={followUp.at < today ? "bad" : "warn"} className="ml-2 align-middle">
              {followUp.at < today ? "Overdue" : "Due today"}
            </Badge>
          )}
        </p>
      ) : (
        <p className="text-sm text-muted">None set.</p>
      )}
      {followUp?.quiet && <p className="text-sm text-muted">{FOLLOW_UP_QUIET[followUp.quiet]}</p>}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
        <Button variant="text" onClick={open}>
          {followUp ? "Change" : "Set a follow-up"}
        </Button>
        {followUp && (
          <Button
            variant="text"
            disabled={state === "saving"}
            onClick={() => save(null, now)}
          >
            Clear
          </Button>
        )}
      </div>
      {status}
    </div>
  );
}
