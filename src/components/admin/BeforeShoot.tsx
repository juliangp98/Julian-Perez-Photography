"use client";

// The Overview's "Before the shoot": the shoot plan as a PDF, with its maps and
// pictures to tick, then the prep brief that goes on it. The plan is drawn from
// the whole project as it stands when the button is pressed
// (/api/admin/shoot-plan), so it works before there's a questionnaire, a call or
// AI, and nothing is kept: once it's ready the button gives way to a link that
// opens it, one that saves it by its name and a way to make it again, until
// something about it is changed, a new brief included. The lines under it say
// what isn't on it. They come with the page, then with each PDF, which may have
// been made from something newer.
//
// Each copy has its own files and its own ticks, so a picture he adds to his own
// never goes on the one he hands over. What the page shows as on and as off is
// sent, so the plan is the one he sees.

import { useEffect, useRef, useState } from "react";
import PlanFiles from "@/components/admin/PlanFiles";
import PrepBrief from "@/components/admin/ai/PrepBrief";
import Button, { buttonClass } from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import Panel from "@/components/ui/Panel";
import { releaseLater } from "@/components/ui/save-file";
import type { SavedBrief } from "@/lib/ai-results";
import { postForFile } from "@/lib/post-json";
import { PLAN_FACTS_HEADER, planLines, readPlanFacts, type PanelFile, type PlanFacts } from "@/lib/shoot-plan-lines";

type Copy = "his" | "handed";
type State = "idle" | "making" | "making-plain" | "error";

export default function BeforeShoot({
  projectId,
  filenames,
  facts,
  files,
  brief,
}: {
  projectId: string;
  // The files' names, his own copy's and the one to hand over: the shoot's day,
  // and no client's name.
  filenames: { full: string; handed: string };
  facts: PlanFacts;
  // What each copy can hold: his own, and the one to hand over.
  files: Record<Copy, PanelFile[]>;
  // The prep brief, where there's one or something to write one from.
  brief?: {
    saved?: SavedBrief;
    // How many messages with the couple came after the saved one.
    newer: number;
    canRun: boolean;
  };
}) {
  const [full, setFull] = useState(true);
  // The ticks he changed, by the first key of what each is on, for each copy.
  const [changed, setChanged] = useState<Record<Copy, Record<string, boolean>>>({ his: {}, handed: {} });
  const [state, setState] = useState<State>("idle");
  const [error, setError] = useState("");
  // The last PDF: where it opens, which copy it was, whether its files were left
  // off, and what it said of itself. It holds for that copy alone, and until the
  // project changes under it.
  const [made, setMade] = useState<{ url: string; full: boolean; plain: boolean; facts?: PlanFacts }>();
  // The link that opens it takes the focus when the button that made it had it.
  const opens = useRef<HTMLAnchorElement>(null);
  const focuses = useRef(false);
  useEffect(() => {
    if (!made) return;
    if (focuses.current) opens.current?.focus();
    focuses.current = false;
    return () => void releaseLater(made.url);
  }, [made]);
  // How many briefs were written since the page came.
  const briefs = useRef(0);
  const page = JSON.stringify([facts, files, filenames, brief?.saved?.at]);
  const [seen, setSeen] = useState(page);
  if (page !== seen) {
    setSeen(page);
    setMade(undefined);
  }
  const ready = made?.full === full ? made : undefined;
  const known = ready?.facts ?? facts;

  const copy: Copy = full ? "his" : "handed";
  const listed = files[copy];
  const isOn = (file: PanelFile) => changed[copy][file.keys[0]] ?? file.ticked;

  async function make(plain: boolean, pressed: HTMLElement) {
    const had = document.activeElement === pressed;
    setState(plain ? "making-plain" : "making");
    const keysOf = (on: boolean) => listed.filter((file) => isOn(file) === on).flatMap((file) => file.keys);
    const ask = { projectId, full, files: { on: keysOf(true), off: keysOf(false) }, ...(plain ? { plain } : {}) };
    // A brief saved while it's being made isn't on it, so it's made once more.
    let answer, asked;
    do {
      asked = briefs.current;
      answer = await postForFile("/api/admin/shoot-plan", ask, { fallback: "Couldn't make the PDF. Try again.", typed: false });
    } while (answer.ok && asked !== briefs.current);
    if (!answer.ok) {
      setError(answer.error);
      return setState("error");
    }
    const said = readPlanFacts(answer.headers.get(PLAN_FACTS_HEADER));
    // Not when he has gone on to something else meanwhile.
    focuses.current = had && [pressed, document.body].includes(document.activeElement as HTMLElement);
    setMade({ url: URL.createObjectURL(answer.file), full, plain, facts: said });
    setState("idle");
  }

  return (
    <Panel>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
          {ready ? (
            <>
              <a ref={opens} href={ready.url} target="_blank" rel="noreferrer" className={buttonClass("main")}>
                Open the shoot plan
              </a>
              <a href={ready.url} download={full ? filenames.full : filenames.handed} className={buttonClass("text")}>
                Save it
              </a>
              <Button
                variant="text"
                onClick={(e) => make(false, e.currentTarget)}
                loading={state === "making"}
                loadingLabel="Making the PDF…"
              >
                Make it again
              </Button>
            </>
          ) : (
            <Button
              variant="main"
              onClick={(e) => make(false, e.currentTarget)}
              disabled={state === "making-plain"}
              loading={state === "making"}
              loadingLabel="Making the PDF…"
            >
              Shoot plan (PDF)
            </Button>
          )}
          <label className="flex min-h-11 items-center gap-2.5">
            <input
              type="checkbox"
              checked={full}
              // The copy being made is the one that was asked for.
              disabled={state.startsWith("making")}
              onChange={(e) => {
                setFull(e.target.checked);
                setState("idle");
              }}
              className="size-4.5 accent-foreground"
            />
            Include the call and my brief
          </label>
        </div>
        <FormStatus
          state={ready && state === "idle" ? "ok" : state}
          ok="Shoot plan ready. It isn't kept here. Save it to your phone before you go."
          error={error}
          className="block"
        />
        {(state === "error" || state === "making-plain") && listed.some(isOn) && (
          <Button variant="second" onClick={(e) => make(true, e.currentTarget)} loading={state === "making-plain"} loadingLabel="Making the PDF…">
            Make it without maps and pictures
          </Button>
        )}
        <PlanFiles
          files={listed}
          isOn={isOn}
          without={ready?.plain && listed.some(isOn)}
          disabled={state.startsWith("making")}
          onChange={(file, on) => {
            setChanged({ ...changed, [copy]: { ...changed[copy], [file.keys[0]]: on } });
            // What's asked for has changed, so what's ready is no longer it.
            setMade(undefined);
            setState("idle");
          }}
        />
        {planLines(known, full).map((line) => (
          <p key={line} className="text-sm text-muted">
            {line}
          </p>
        ))}
      </div>
      {brief && (
        <div className="mt-5 border-t border-border pt-5">
          <PrepBrief
            projectId={projectId}
            {...brief}
            stale={known.briefOld}
            onSaved={() => {
              briefs.current++;
              setMade(undefined);
            }}
          />
        </div>
      )}
    </Panel>
  );
}
