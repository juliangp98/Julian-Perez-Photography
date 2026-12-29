"use client";

// The prep brief: a headline and sections of bullets, copyable as text, written
// from the call, the questionnaire and the newest messages. Shows the one saved
// on the project, and writes it (again) through /api/admin/ai, kind
// "shoot-brief". One that's out of date stays to read, and says it isn't on the
// shoot plan. New messages alone don't make it so: they're only counted.

import Button from "@/components/ui/Button";
import CopyButton from "@/components/ui/CopyButton";
import FormStatus from "@/components/ui/FormStatus";
import Label from "@/components/ui/Label";
import { briefSources, type SavedBrief, type ShootBrief as Brief } from "@/lib/ai-results";
import { formatHumanDate, listOf, STUDIO_TIME_ZONE } from "@/lib/field-format";
import { useAiAction } from "./useAiAction";

function briefToText(brief: Brief): string {
  const parts: string[] = [];
  if (brief.headline) parts.push(brief.headline);
  for (const s of brief.sections) {
    parts.push([s.heading, ...s.bullets.map((b) => `- ${b}`)].join("\n"));
  }
  return parts.join("\n\n");
}

export default function PrepBrief({
  projectId,
  saved,
  stale,
  newer,
  canRun,
  onSaved,
}: {
  projectId: string;
  saved?: SavedBrief;
  // What the saved brief was written from has changed since.
  stale: boolean;
  // How many messages with the couple came after it.
  newer: number;
  // False when AI isn't set up, or there's nothing left to write one from: the
  // saved brief shows, without the button.
  canRun: boolean;
  // A new one is saved, so a plan made before it lacks it.
  onSaved?: () => void;
}) {
  const { run, status, line, result } = useAiAction<SavedBrief>(
    "/api/admin/ai",
    (json) => (json.generated ? (json.saved as SavedBrief) : null),
    { initial: saved ?? null },
  );
  const brief = result?.result;
  // A fresh one replaces the saved one, and all that was said of it.
  const same = result?.at === saved?.at;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-x-6">
        <h3 className="font-serif text-xl">Prep brief</h3>
        <div className="flex flex-wrap items-center gap-x-5">
          {brief && <CopyButton text={briefToText(brief)} what="the brief" />}
          {canRun && (
            <Button
              variant="text"
              onClick={async () => {
                if (await run({ projectId, kind: "shoot-brief" })) onSaved?.();
              }}
              loading={status === "loading"}
              loadingLabel="Reading everything…"
            >
              {brief ? "Write it again" : "Write the brief"}
            </Button>
          )}
        </div>
      </div>
      <FormStatus {...line} ok="Brief ready." className="block" />

      {result && brief && (
        <div className="space-y-4">
          {stale && same && <p className="text-sm text-danger">Your brief is out of date, so it isn&rsquo;t on the PDF.</p>}
          {brief.headline && <p className="font-medium wrap-anywhere">{brief.headline}</p>}
          {brief.sections.map((s, i) => (
            <div key={i}>
              <Label>{s.heading}</Label>
              <ul className="mt-1.5 list-disc space-y-1 pl-5 wrap-anywhere">
                {s.bullets.map((b, j) => (
                  <li key={j}>{b}</li>
                ))}
              </ul>
            </div>
          ))}
          {newer > 0 && same && (
            <p className="text-sm text-muted">
              {newer === 1 ? "1 newer message since this brief." : `${newer} newer messages since this brief.`}
            </p>
          )}
          <p className="text-sm text-muted">
            {`Written by AI on ${formatHumanDate(result.at, { timeZone: STUDIO_TIME_ZONE, withYear: false })} from ${listOf(briefSources(result))}.`}
          </p>
        </div>
      )}
    </div>
  );
}
