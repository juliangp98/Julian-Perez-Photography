"use client";

// Permanently delete a project, and the files stored with it, from the red box
// at the end of the Details tab. The button stands at the box's right, and what
// it opens takes the box's width under its words. Two-step with a
// type-to-confirm gate so it can't fire by accident, and the focus goes to that
// box, then back to the button on Cancel, since each takes the other's place.
// On success it returns to the projects list; on a failure it stays
// on the project and shows why (a file that couldn't be deleted keeps the
// project, so deleting again retries), and deleting one that's gone already
// leaves the page too. On a session of a booking (`booking`) the warning says
// it leaves the booking, or, when that leaves the booking bare, that the
// booking ends with it and what goes too: its notes, contract, payments and
// terms. A warning that named any but the notes is posted (`money`), so the
// route can refuse one that didn't.

import { useEffect, useRef, useState } from "react";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import { compactInputClass } from "@/components/ui/fields/Field";
import { bookingEndsLine, holdsMoney } from "@/lib/booking-money";
import type { BookingMoney } from "@/lib/bookings";
import { postJson } from "@/lib/post-json";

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
  const here = useRef<HTMLDivElement>(null);
  const was = useRef(false);
  useEffect(() => {
    if (confirming !== was.current) here.current?.querySelector<HTMLElement>(confirming ? "input" : "button")?.focus();
    was.current = confirming;
  }, [confirming]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The warning names a contract, payments or terms that go with the booking.
  const money = !!booking?.ends && holdsMoney(booking.money);

  async function remove() {
    setBusy(true);
    setError("");
    const sent = await postJson(
      "/api/admin/delete-project",
      { projectId, ...(money ? { money: true } : {}) },
      { fallback: FAILED, typed: false },
    );
    if (sent.ok) {
      // A full load: a push with a refresh right behind it can be dropped,
      // which leaves the deleted project's page up.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/admin/projects");
      return;
    }
    setError(sent.error);
    setBusy(false);
  }

  if (!confirming) {
    return (
      <div ref={here} className="contents">
        <Button variant="delete" onClick={() => setConfirming(true)}>
          Delete project
        </Button>
      </div>
    );
  }

  const leaves = !booking
    ? ""
    : booking.ends
      ? ` ${bookingEndsLine(booking.label, booking)}`
      : ` It leaves ${booking.label}.`;

  return (
    <div ref={here} className="basis-full border-t border-border pt-4">
      <p>
        This permanently deletes <strong>{projectName}</strong>
        {` and the files stored with it. It can’t be undone.${leaves} Type `}
        <code className="font-mono">DELETE</code>
        {" to confirm."}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
        <label htmlFor="del-confirm" className="sr-only">
          Type DELETE to confirm
        </label>
        <input
          id="del-confirm"
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          className={compactInputClass}
        />
        <Button
          variant="delete"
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
            setError("");
          }}
        >
          Cancel
        </Button>
      </div>
      {error && <FormStatus state="error" error={error} className="mt-3 block" />}
    </div>
  );
}
