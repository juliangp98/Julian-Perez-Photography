"use client";

import { useEffect, useId, useRef, useState } from "react";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import SelectField from "@/components/ui/fields/SelectField";

// A project a message can move to, as the Move list shows it.
export type MoveOption = { id: string; label: string };

// Moves one message on Julian's view of a thread to another project, or
// starts a new project from it (/api/admin/messages/move). "Move" opens the
// list of projects it can go to (`targets`, narrowed on the server: a portal
// post's or an inquiry's holds only its writer's projects) and a Move
// button; mail someone sent here also offers "New project from this
// message" (`sender`). Each asks first, and on a row that had an alert in
// Julian's Gmail (`alerted`: a reply, a portal post, an inquiry) the
// question adds that an answer to that alert won't be sent. After it the
// line says where the message went, with a link there, and the row's
// buttons hide, focus moving to the line (the button that had it is gone),
// which reads it out; a refusal shows the server's reason. The page isn't
// refreshed, so the line stays on the row until the next load drops the
// row from this thread.
export default function MoveMessage({
  projectId,
  messageId,
  noun,
  targets,
  sender,
  writer,
  alerted,
}: {
  projectId: string;
  messageId: string;
  // What the row is called: "Email", "Portal message" or "Inquiry".
  noun: string;
  // The projects it can move to, the people's own first.
  targets: MoveOption[];
  // The sender's address, on a row that can start a project.
  sender?: string;
  // A portal post's or an inquiry's writer, named when there's nowhere to
  // move it.
  writer?: string;
  alerted: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState<"move" | "new" | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ line: string; href: string } | null>(null);
  const doneRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);

  // The question's last line on a row that had an alert.
  const alertLine = (where: string) =>
    alerted ? ` If you answer its alert in Gmail, your answer won't be sent. Write from ${where}.` : "";

  async function post(target: string, question: string, line: (label?: string) => string, kind: "move" | "new") {
    if (!window.confirm(question)) return;
    setBusy(kind);
    setError("");
    const res = await fetch("/api/admin/messages/move", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, messageId, to: target }),
    }).catch(() => null);
    const json = await res?.json().catch(() => null);
    setBusy(null);
    if (res?.ok && typeof json?.projectId === "string") {
      const label = typeof json.label === "string" ? json.label : undefined;
      setDone({ line: line(label), href: `/admin/projects/${json.projectId}?tab=messages` });
      return;
    }
    setError(typeof json?.error === "string" ? json.error : "Couldn't move it. Try again.");
  }

  function move() {
    const target = targets.find((t) => t.id === to);
    if (!target) return;
    const what = noun.charAt(0).toLowerCase() + noun.slice(1);
    void post(
      target.id,
      `Move this ${what} to ${target.label}?${alertLine(target.label)}`,
      (label) => `Moved to ${label ?? target.label}. Write from there.`,
      "move",
    );
  }

  function start() {
    if (!sender) return;
    void post(
      "new",
      `Start a new project for ${sender} with this email? It moves there and nothing is sent.${alertLine("the new project")}`,
      () => `Started a project for ${sender}. Write from there.`,
      "new",
    );
  }

  if (done) {
    return (
      <div ref={doneRef} tabIndex={-1} className="mt-3 flex flex-wrap items-center gap-3 focus:outline-none">
        <FormStatus state="ok" ok={done.line} />
        <Button href={done.href} variant="text">
          Open it
        </Button>
      </div>
    );
  }

  const panelId = `${id}-move`;
  const selectId = `${id}-to`;
  return (
    <div className="mt-3 space-y-3">
      <div className="flex flex-wrap items-center gap-4">
        <Button
          variant="text"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          disabled={busy !== null}
        >
          {open ? "Cancel" : "Move"}
        </Button>
        {sender && (
          <Button variant="text" onClick={start} loading={busy === "new"} loadingLabel="Starting…" disabled={busy !== null}>
            New project from this message
          </Button>
        )}
      </div>
      {open && (
        <div id={panelId} className="flex flex-wrap items-end gap-3">
          {targets.length ? (
            <>
              <div className="min-w-0 flex-1 sm:max-w-sm">
                <SelectField
                  id={selectId}
                  label="Move to"
                  value={to}
                  onChange={setTo}
                  options={targets.map((t) => ({ value: t.id, label: t.label }))}
                  placeholder="Choose a project"
                  disabled={busy !== null}
                />
              </div>
              <Button
                size="sm"
                variant="secondary"
                onClick={move}
                disabled={!to || busy !== null}
                loading={busy === "move"}
                loadingLabel="Moving…"
              >
                Move
              </Button>
            </>
          ) : (
            <p className="text-xs text-muted">
              {writer ? `There's no other project for ${writer}.` : "There's no other project to move it to."}
            </p>
          )}
        </div>
      )}
      <FormStatus state={error ? "error" : "idle"} error={error} className="text-xs" />
    </div>
  );
}
