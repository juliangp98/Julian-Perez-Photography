"use client";

// The Today list at the top of the projects board (rows from src/lib/today.ts),
// one block per project (groupTodayRows): the project's name once, then each
// of its rows, which says why it's there, offers one thing to do, and can be
// marked handled or snoozed. A follow-up row's "Handled" clears the follow-up
// and its "Snooze" moves it, only while the stored one is still the one the
// row came from: its stored day and note go with the change, since the day
// shown can be a later one (src/lib/follow-up.ts). Any other row is marked on
// the project, so the same rule firing for something new shows again. Posts
// to /api/admin/update and refreshes the board. What was done shows at the
// top, since its row goes, and so does a follow-up that changed meanwhile,
// with the list as it is now. Any other failure shows beside the buttons it's
// about.

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { partTitle } from "@/components/area/AreaPage";
import Panel from "@/components/ui/Panel";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import { shiftDay } from "@/lib/field-format";
import { postJson } from "@/lib/post-json";
import { groupTodayRows, type TodayRow } from "@/lib/today";

const SNOOZE_DAYS = 3;

export default function TodayList({ rows, today }: { rows: TodayRow[]; today: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState("");
  // Why the last one didn't work, and its row, or "" for the list.
  const [error, setError] = useState<{ at: string; text: string } | null>(null);

  async function act(row: TodayRow, how: "handled" | "snooze") {
    const until = shiftDay(today, { days: SNOOZE_DAYS });
    const body =
      row.rule === "follow-up"
        ? {
            followUp: {
              at: how === "handled" ? null : until,
              expect: row.followUp?.at,
              expectNote: row.followUp?.note,
            },
          }
        : { dismiss: { key: row.key, ...(how === "snooze" ? { until } : {}) } };
    const at = `${row.projectId}|${row.key}`;
    setBusy(at);
    setError(null);
    setDone("");
    const sent = await postJson(
      "/api/admin/update",
      { id: row.projectId, ...body },
      { fallback: "Couldn't save that. Try again.", typed: false },
    );
    setBusy(null);
    if (sent.status === 409) {
      setError({ at: "", text: "That follow-up changed since the page loaded. Here's the list as it is now." });
      router.refresh();
      return;
    }
    if (!sent.ok) {
      setError({ at, text: sent.error });
      return;
    }
    setDone(how === "handled" ? "Marked handled." : `Snoozed for ${SNOOZE_DAYS} days.`);
    router.refresh();
  }

  return (
    <section aria-labelledby="today-heading">
      <Panel tone="next" size="roomy">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 id="today-heading" className={partTitle}>
            Today
          </h2>
          {rows.length > 0 && (
            <span className="text-[0.9375rem] text-muted">
              {rows.length} {rows.length === 1 ? "thing" : "things"}
            </span>
          )}
          <FormStatus state={error?.at === "" ? "error" : done ? "ok" : "idle"} ok={done} error={error?.text} className="basis-full" />
        </div>
        {rows.length === 0 ? (
          <p className="mt-2 text-muted">Nothing needs you right now.</p>
        ) : (
          // role="list" keeps the nesting for screen readers that drop it from
          // a list styled without bullets.
          <ul role="list" className="mt-3 divide-y divide-border border-t border-border">
            {groupTodayRows(rows).map((group) => (
              <li key={group.projectId} className="py-3.5 last:pb-0">
                <Link
                  href={`/admin/projects/${group.projectId}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {group.projectName}
                </Link>
                <ul role="list" className="space-y-3 sm:space-y-1">
                  {group.rows.map((row) => {
                    const id = `${row.projectId}|${row.key}`;
                    // Each task's buttons are described by its reason, since a
                    // project can hold several of the same buttons.
                    const reasonId = `today-${id.replace(/[^\w-]/g, "-")}`;
                    return (
                      <li key={id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1.5">
                        <p id={reasonId} className="min-w-0 grow basis-full text-pretty text-muted wrap-anywhere sm:basis-72">
                          {row.reason}
                        </p>
                        <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                          <Button href={row.action.href} variant="main" size="sm" aria-describedby={reasonId}>
                            {row.action.label}
                          </Button>
                          {/* The two that settle it go to the next line together. */}
                          <span className="flex items-center gap-x-5">
                            <Button
                              variant="text"
                              aria-describedby={reasonId}
                              disabled={busy === id}
                              onClick={() => act(row, "handled")}
                            >
                              Handled
                            </Button>
                            <Button
                              variant="text"
                              aria-describedby={reasonId}
                              disabled={busy === id}
                              onClick={() => act(row, "snooze")}
                            >
                              Snooze
                            </Button>
                          </span>
                          <FormStatus state={error?.at === id ? "error" : "idle"} error={error?.text} />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </section>
  );
}
