"use client";

// Permanently delete a project, and the files stored with it, from the admin
// detail page. Two-step with a type-to-confirm gate so it can't fire by
// accident. On success it returns to the projects list; on a failure it stays
// on the project and shows the route's message (a file that couldn't be
// deleted keeps the project, so deleting again retries). On a session of a
// booking (`booking`) the warning says it leaves the booking, or, when that
// leaves the booking bare, that the booking ends with it and, with notes on
// it, that they go too.

import { useState } from "react";
import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";
import Panel from "@/components/ui/Panel";
import FormStatus from "@/components/ui/FormStatus";

const FAILED = "Couldn't delete. Try again.";

export default function DeleteProjectButton({
  projectId,
  projectName,
  booking,
}: {
  projectId: string;
  projectName: string;
  // The booking it's a session of: its name, whether deleting this session
  // ends it, and whether it has notes.
  booking?: { label: string; ends: boolean; notes: boolean };
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function remove() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/admin/delete-project", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      if (res.ok) {
        router.push("/admin/projects");
        router.refresh();
        return;
      }
      const answer = (await res.json().catch(() => ({}))) as { error?: string };
      setError(answer.error || FAILED);
    } catch {
      setError(FAILED);
    }
    setBusy(false);
  }

  if (!confirming) {
    return (
      <Button variant="danger" onClick={() => setConfirming(true)}>
        Delete project
      </Button>
    );
  }

  const leaves = !booking
    ? ""
    : booking.ends
      ? ` ${booking.label} ends with it.${booking.notes ? " Its notes are deleted." : ""}`
      : ` It leaves ${booking.label}.`;

  return (
    <Panel tone="danger">
      <p className="text-sm">
        This permanently deletes <strong>{projectName}</strong>
        {` and the files stored with it. It can’t be undone.${leaves} Type `}
        <code className="font-mono">DELETE</code>
        {" to confirm."}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <label htmlFor="del-confirm" className="sr-only">
          Type DELETE to confirm
        </label>
        <input
          id="del-confirm"
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="DELETE"
          className="px-4 py-2 rounded border border-border bg-white text-sm focus:outline-none focus:border-danger/60"
        />
        <Button
          variant="danger"
          disabled={text !== "DELETE"}
          loading={busy}
          loadingLabel="Deleting…"
          onClick={remove}
        >
          Delete permanently
        </Button>
        <Button
          variant="text"
          onClick={() => {
            setConfirming(false);
            setText("");
          }}
        >
          Cancel
        </Button>
      </div>
      {error && <FormStatus state="error" error={error} className="mt-3 block" />}
    </Panel>
  );
}
