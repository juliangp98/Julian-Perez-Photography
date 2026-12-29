"use client";

// The Overview's "Before the shoot": the shoot plan as a PDF, then the prep brief
// that goes on it. The plan is drawn from the whole project as it stands when
// the button is pressed (/api/admin/shoot-plan), so it works before there's a
// questionnaire, a call or AI, and nothing is kept: it's saved to this computer
// or phone alone. The lines under it say what isn't on it. They come with the
// page, then with each PDF, which may have been made from something newer.

import { useState } from "react";
import PrepBrief from "@/components/admin/ai/PrepBrief";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import Panel from "@/components/ui/Panel";
import { saveFile } from "@/components/ui/save-file";
import type { SavedBrief } from "@/lib/ai-results";
import { postForFile } from "@/lib/post-json";
import { PLAN_FACTS_HEADER, planLines, readPlanFacts, type PlanFacts } from "@/lib/shoot-plan-lines";

export default function BeforeShoot({
  projectId,
  filenames,
  facts,
  brief,
}: {
  projectId: string;
  // The files' names, his own copy's and the one to hand over: the shoot's day,
  // and no client's name.
  filenames: { full: string; handed: string };
  facts: PlanFacts;
  // The prep brief, where there's one or something to write one from.
  brief?: {
    saved?: SavedBrief;
    // How many messages with the couple came after the saved one.
    newer: number;
    canRun: boolean;
  };
}) {
  const [full, setFull] = useState(true);
  const [state, setState] = useState<"idle" | "making" | "ok" | "error">("idle");
  const [error, setError] = useState("");
  // What the last PDF said of itself, and which copy it was: it holds for that
  // copy alone, and until the project changes under it.
  const [made, setMade] = useState<{ facts: PlanFacts; full: boolean }>();
  const page = JSON.stringify(facts);
  const [seen, setSeen] = useState(page);
  if (page !== seen) {
    setSeen(page);
    setMade(undefined);
  }
  const known = made?.full === full ? made.facts : facts;

  async function make() {
    setState("making");
    const answer = await postForFile(
      "/api/admin/shoot-plan",
      { projectId, full },
      { fallback: "Couldn't make the PDF. Try again.", typed: false },
    );
    if (!answer.ok) {
      setError(answer.error);
      return setState("error");
    }
    const said = readPlanFacts(answer.headers.get(PLAN_FACTS_HEADER));
    setMade(said && { facts: said, full });
    saveFile(answer.file, full ? filenames.full : filenames.handed);
    setState("ok");
  }

  return (
    <Panel>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
          <Button variant="main" onClick={make} loading={state === "making"} loadingLabel="Making the PDF…">
            Shoot plan (PDF)
          </Button>
          <label className="flex min-h-11 items-center gap-2.5">
            <input
              type="checkbox"
              checked={full}
              // The copy being made is the one that was asked for.
              disabled={state === "making"}
              onChange={(e) => {
                setFull(e.target.checked);
                setState("idle");
              }}
              className="size-4.5 accent-foreground"
            />
            Include the call and my brief
          </label>
        </div>
        <FormStatus state={state} ok="Shoot plan ready." error={error} className="block" />
        {planLines(known, full).map((line) => (
          <p key={line} className="text-sm text-muted">
            {line}
          </p>
        ))}
      </div>
      {brief && (
        <div className="mt-5 border-t border-border pt-5">
          <PrepBrief projectId={projectId} {...brief} stale={known.briefOld} />
        </div>
      )}
    </Panel>
  );
}
