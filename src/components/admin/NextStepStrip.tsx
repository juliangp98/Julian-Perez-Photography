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
      <Panel tone="accent" className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <Label>Next step</Label>
          <p className="mt-1 font-medium">{step.title}</p>
          {step.detail && <p className="mt-1 text-sm text-muted">{step.detail}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-4">
          {/* Keyed by the project, so a confirmation outlives the step it settled. */}
          <StepSettled
            key={projectId}
            projectId={projectId}
            sent={step.once}
            handled={step.handled}
            handledOn={step.handledOn}
          />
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
        </div>
      </Panel>
    </section>
  );
}
