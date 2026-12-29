"use client";

// Where a project stands, on every tab but the Overview, which has a panel for
// it: its status and its follow-up in one quiet line under the tracker, with
// Overdue and Due today in red. Change opens the same two controls right there
// (`children`), and they stay on the page while they're shut, so a pick or a
// note that isn't saved is kept, as it is from one tab to another
// (standing-draft.ts).

import { useId, useState, type ReactNode } from "react";
import Button from "@/components/ui/Button";
import Panel from "@/components/ui/Panel";
import { formatHumanDate } from "@/lib/field-format";
import { FOLLOW_UP_QUIET, type FollowUpState } from "@/lib/follow-up";

export default function StatusLine({
  status,
  followUp,
  today,
  children,
}: {
  status: string;
  followUp?: FollowUpState;
  today: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const due = followUp && !followUp.quiet && followUp.at <= today;
  return (
    <div className="mt-2 text-[0.9375rem]">
      <div className="flex flex-wrap items-center gap-x-2.5">
        <p className="min-w-0 wrap-anywhere">
          Status: <span className="font-medium">{status}</span>.{" "}
          {followUp ? (
            <>
              <span className={followUp.quiet ? "text-muted" : ""}>
                {`Follow-up ${formatHumanDate(followUp.at)}${followUp.note ? `: ${followUp.note.replace(/[.\s]+$/, "")}` : ""}.`}
              </span>
              {due && <span className="text-danger">{followUp.at < today ? " Overdue." : " Due today."}</span>}
              {followUp.quiet && <span className="text-muted"> {FOLLOW_UP_QUIET[followUp.quiet]}</span>}
            </>
          ) : (
            <span className="text-muted">No follow-up.</span>
          )}
        </p>
        <Button variant="text" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          {open ? "Close" : "Change"}
          <span className="sr-only"> status and follow-up</span>
        </Button>
      </div>
      <div id={id} hidden={!open} className="mt-2 max-w-xl">
        <Panel>{children}</Panel>
      </div>
    </div>
  );
}
