"use client";

import { useEffect, useId, useRef, useState } from "react";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import SelectField from "@/components/ui/fields/SelectField";
import { postJson } from "@/lib/post-json";
import { useRowLeft } from "./RowActions";
import { useThreadStatus } from "./ThreadStatus";

// A project a message can move to, as the Move list shows it, and whether
// it's another session of the booking the message is on (`inBooking`).
export type MoveOption = { id: string; label: string; inBooking?: boolean };

const FAILED = {
  move: "Couldn't move it. Try again.",
  new: "Couldn't start the project. Try again.",
};

// Moves one message on Julian's view of a thread to another project, or
// starts a new project from it (/api/admin/messages/move). "Move" opens the
// list of projects it can go to (`targets`, narrowed on the server: a portal
// post's or an inquiry's holds only its writer's projects) and a Move
// button; mail someone sent here also offers "New project from this
// message" (`sender`). Each asks first, and on a row that had an alert in
// Julian's Gmail (`alerted`: a reply, a portal post, an inquiry) the
// question adds that an answer to that alert won't be sent, unless it moves
// to another session of its booking (`inBooking`), where an answer still
// goes. `projectId` is the session the message is on. After it the
// line says where the message went, with a link there ("Open it"), and the
// row's buttons hide, Move's and the others (RowActions). On a thread with a status line (ThreadStatus) the
// line goes there, which takes focus and reads it out; elsewhere it shows in
// the buttons' place and takes focus itself (the button that had it is
// gone). A failure shows its line beside the buttons; pressed again after no
// answer, the route answers as moved and moves nothing twice. The page
// isn't refreshed, so the row stays on this thread until the next load.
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
  const status = useThreadStatus();
  const leave = useRowLeft();
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState<"move" | "new" | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ line: string; href: string } | null>(null);
  const doneRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (done && !status) doneRef.current?.focus();
  }, [done, status]);

  // The question's last line on a row that had an alert, when it leaves its
  // booking.
  const alertLine = (where: string, inBooking = false) =>
    alerted && !inBooking ? ` If you answer its alert in Gmail, your answer won't be sent. Write from ${where}.` : "";

  async function post(target: string, question: string, line: (label?: string) => string, kind: "move" | "new") {
    if (!window.confirm(question)) return;
    setBusy(kind);
    setError("");
    const sent = await postJson(
      "/api/admin/messages/move",
      { projectId, messageId, to: target },
      { fallback: FAILED[kind], typed: false },
    );
    setBusy(null);
    const { json } = sent;
    if (sent.ok && typeof json.projectId === "string") {
      const label = typeof json.label === "string" ? json.label : undefined;
      const result = { line: line(label), href: `/admin/projects/${json.projectId}?tab=messages` };
      setDone(result);
      leave?.();
      status?.report(result);
      return;
    }
    setError(sent.ok ? FAILED[kind] : sent.error);
  }

  function move() {
    const target = targets.find((t) => t.id === to);
    if (!target) return;
    const what = noun.charAt(0).toLowerCase() + noun.slice(1);
    void post(
      target.id,
      `Move this ${what} to ${target.label}?${alertLine(target.label, target.inBooking)}`,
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
    if (status) return null;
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
                variant="main"
                size="sm"
                onClick={move}
                disabled={!to || busy !== null}
                loading={busy === "move"}
                loadingLabel="Moving…"
              >
                Move
              </Button>
            </>
          ) : (
            <p className="text-sm text-muted">
              {writer ? `There's no other project for ${writer}.` : "There's no other project to move it to."}
            </p>
          )}
        </div>
      )}
      <FormStatus state={error ? "error" : "idle"} error={error} />
    </div>
  );
}
