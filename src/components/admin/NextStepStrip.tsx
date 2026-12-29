// The one next step on a project (ownerNextStep in src/lib/next-step.ts), with
// its one button. A step that hands off to this page's Compose opens it
// through ComposeLink, so the panel comes into view; one that opens another
// project's (the session of a booking that holds the answer) is a plain
// link there, which brings that page's Compose into view as it loads. One
// that sends a stage email also offers Already sent, and one the Today list
// shows too Mark handled, for work done outside the site (StepSettled),
// marked on the project the row is on (`handledOn`).

import Panel from "@/components/ui/Panel";
import Button, { buttonClass } from "@/components/ui/Button";
import Label from "@/components/ui/Label";
import ComposeLink from "@/components/admin/ComposeLink";
import StepSettled from "@/components/admin/StepSettled";
import type { NextStep } from "@/lib/next-step";

export default function NextStepStrip({ projectId, step }: { projectId: string; step: NextStep }) {
  const { action } = step;
  // Whether an address is on this project's own page.
  const onPage = (href: string) => href.split(/[?#]/)[0] === `/admin/projects/${projectId}`;
  return (
    <section aria-label="Next step">
      <Panel tone="next" size="roomy" className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3">
        <div className="min-w-0 flex-[1_1_16rem] sm:flex-[1_1_26rem]">
          <Label>Next step</Label>
          <h2 className="mt-1 font-serif text-2xl leading-tight text-balance wrap-break-word sm:text-[27px]">{step.title}</h2>
          {step.detail && <p className="mt-1.5 text-pretty text-muted wrap-anywhere">{step.detail}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 empty:hidden">
          {action &&
            (action.href.includes("#compose") && onPage(action.href) ? (
              <ComposeLink href={action.href} className={buttonClass("main")}>
                {action.label}
              </ComposeLink>
            ) : (
              <Button href={action.href} variant="main">
                {action.label}
              </Button>
            ))}
          {/* Keyed by the project, so a confirmation outlives the step it settled. */}
          <StepSettled
            key={projectId}
            projectId={projectId}
            sent={step.once}
            handled={step.handled}
            handledOn={step.handledOn}
          />
        </div>
      </Panel>
    </section>
  );
}
