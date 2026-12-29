import { stageLine, stagesFor, type StageProject } from "@/lib/client-status";

// Where a project is on its path, as a row of steps: the ones reached filled in,
// the rest still to come, and all of them gray once it's closed. A step the
// project passed over isn't shown. Server-safe; the admin project page's header
// and the client's portal page draw it.
// Below the large breakpoint the step's line stands under the bars and the step
// names are read out to screen readers. Above it the names stand under their own
// bars, a long one wrapping, and the line is read out instead, but for a closed
// project's, which says where it stopped, and where the colors are the reader's
// own, which leaves the bars blank.
export default function StageTracker({ project }: { project: StageProject }) {
  const { stages, closed } = stagesFor(project);
  return (
    <div>
      <ol aria-label="Stages" className="flex gap-1.5">
        {stages.map((s) => (
          <li
            key={s.key}
            aria-current={s.state === "current" && !closed ? "step" : undefined}
            className="min-w-0 flex-1"
          >
            <span
              aria-hidden
              className={`block h-[5px] rounded-full ${s.state === "upcoming" ? "bg-rule" : closed ? "bg-muted" : "bg-accent"}`}
            />
            <span
              className={`sr-only lg:not-sr-only lg:mt-2 lg:block lg:text-sm lg:leading-tight ${
                s.state === "current" ? "font-medium text-foreground" : "text-muted"
              }`}
            >
              {s.label}
              <span className="sr-only">
                {s.state === "done"
                  ? ", done"
                  : s.state === "current"
                    ? closed
                      ? ", closed here"
                      : ", now"
                    : ""}
              </span>
            </span>
          </li>
        ))}
      </ol>
      <p className={`mt-2.5 text-[0.9375rem] text-muted ${closed ? "" : "lg:not-forced-colors:sr-only"}`.trim()}>{stageLine(project)}</p>
    </div>
  );
}
