"use client";

// Permanently delete a project, and the files stored with it, from the admin
// detail page. Two-step with a type-to-confirm gate so it can't fire by
// accident. On success it returns to the projects list; on a failure it stays
// on the project and shows the route's message (a file that couldn't be
// deleted keeps the project, so deleting again retries). On a session of a
// booking (`booking`) the warning says it leaves the booking, or, when that
// leaves the booking bare, that the booking ends with it and what goes too:
// its notes, contract, payments and terms. A warning that named any but the
// notes is posted (`money`), so the route can refuse one that didn't.

import { useState } from "react";
import Button from "@/components/ui/Button";
import Panel from "@/components/ui/Panel";
import FormStatus from "@/components/ui/FormStatus";
import { bookingEndsLine, holdsMoney } from "@/lib/booking-money";
import type { BookingMoney } from "@/lib/bookings";

const FAILED = "Couldn't delete. Try again.";

export default function DeleteProjectButton({
  projectId,
  projectName,
  booking,
}: {
  projectId: string;
  projectName: string;
  // The booking it's a session of: its name, whether deleting this session
  // ends it, whether it has notes, and its contract, payments and terms.
  booking?: { label: string; ends: boolean; notes: boolean; money?: BookingMoney };
}) {
  const [confirming, setConfirming] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The warning names a contract, payments or terms that go with the booking.
  const money = !!booking?.ends && holdsMoney(booking.money);

  async function remove() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/admin/delete-project", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, ...(money ? { money: true } : {}) }),
      });
      if (res.ok) {
        // A full load: a push with a refresh right behind it can be dropped,
        // which leaves the deleted project's page up.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.assign("/admin/projects");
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
      ? ` ${bookingEndsLine(booking.label, booking)}`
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
