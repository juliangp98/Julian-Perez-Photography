// The top of a project in the portal: the line for someone who isn't its
// couple, the line under its name, how far it has come and the one thing to do
// next. A booking's page draws the last two in each session's section, and the
// step alone over its contract and payments. Server-rendered.

import type { ReactNode } from "react";
import type { Placement } from "@/components/portal/PartHeading";
import Button, { buttonClass } from "@/components/ui/Button";
import InPageLink from "@/components/ui/InPageLink";
import Label from "@/components/ui/Label";
import Panel from "@/components/ui/Panel";
import StageTracker from "@/components/ui/StageTracker";
import type { ClientRecordSafe } from "@/lib/clients";
import type { StageProject } from "@/lib/client-status";
import { formatEventDate } from "@/lib/field-format";
import type { ClientAction, ClientStep } from "@/lib/next-step";
import { placeShown } from "@/lib/place-name";
import { serviceNoun } from "@/lib/project-name";

// Over a page read by someone other than its couple: the owner's "View as
// client" (`preview`), or a second photographer's (`shared`).
export function ViewerBanner({ kind }: { kind: "preview" | "shared" }) {
  return (
    <p className="mt-1 mb-5 rounded-md bg-border/50 px-4.5 py-3 text-[15px]">
      {kind === "preview" ? (
        <>
          <span className="font-medium">Viewing as the client.</span> This is their page, read-only. Nothing here
          sends or saves.
        </>
      ) : (
        <>
          <span className="font-medium">Shared with you.</span> You have second-photographer access to this project.
          Everything here is view-only.
        </>
      )}
    </p>
  );
}

// The line under a name, its parts apart from one another and on lines of their
// own where they don't fit.
export function UnderName({ parts }: { parts: ReactNode[] }) {
  const shown = parts.filter(Boolean);
  if (!shown.length) return null;
  return (
    <p className="mt-2 flex flex-wrap gap-x-7 gap-y-0.5 text-muted sm:text-[17px]">
      {shown.map((part, i) => (
        <span key={i} className="min-w-0 wrap-anywhere">
          {part}
        </span>
      ))}
    </p>
  );
}

// What a project is, its day and its first place, and its status where the
// tracker leaves something unsaid (statusBesideTracker).
export const projectLine = (record: ClientRecordSafe, status?: string) => [
  serviceNoun(record.serviceType),
  formatEventDate(record.eventDate, { weekday: true }),
  placeShown(record.locations?.[0]),
  status,
];

// The one next step: its title, a line, and no button, one or two, the main one
// first. `leads` puts the gold edge on it, which one step on a page has.
//
// A button that opens an invoice due now stands filled (`pays`, marked on the
// step). Of the others the first is outlined and the second quiet beside it,
// unless it stands alone.
//
// In "View as client", a link within the site (the questionnaire, which saves to
// the project and emails the client) is left out. Links out of the site stay:
// the client's paperwork and galleries, the call to book and the review page,
// none of which does anything until it's filled in there.
export function NextStepCard({
  step,
  preview,
  leads,
  level = 2,
  name,
}: { step: ClientStep; preview: boolean; leads: boolean } & Omit<Placement, "scope">) {
  const shown = (a?: ClientAction) => (a && (!preview || a.external) ? a : undefined);
  const action = shown(step.action);
  const secondary = shown(step.secondary);
  const press = (a: ClientAction, first: boolean) => {
    const look = a.pays === "now" ? "send" : first ? "main" : "second";
    return a.href.startsWith("#") ? (
      <InPageLink href={a.href as `#${string}`} className={buttonClass(look)}>
        {a.label}
      </InPageLink>
    ) : (
      <Button href={a.href} external={a.external} variant={look}>
        {a.label}
      </Button>
    );
  };
  const Title = level === 3 ? "h3" : "h2";
  return (
    <section aria-label={name ? `Next step for ${name}` : "Your next step"}>
      <Panel tone={leads ? "next" : "default"} size="roomy" className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3">
        <div className="min-w-0 flex-[1_1_16rem] sm:flex-[1_1_26rem]">
          <Label>Your next step</Label>
          <Title className="mt-1 font-serif text-2xl leading-tight text-balance wrap-break-word sm:text-[27px]">{step.title}</Title>
          {step.detail && <p className="mt-1.5 text-pretty text-muted">{step.detail}</p>}
        </div>
        {(action || secondary) && (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            {action && press(action, true)}
            {secondary && press(secondary, !action)}
          </div>
        )}
      </Panel>
    </section>
  );
}

// The way down to the box that writes to Julian, for a screen where the messages
// come last. A page with that box has one, under its leading step.
export function WriteLink() {
  return (
    <p className="mt-2 lg:hidden print:hidden">
      <InPageLink href="#messages" className={buttonClass("text")}>
        Write to Julian
      </InPageLink>
    </p>
  );
}

// Where a project stands: its tracker, then its next step, with the way to write
// to Julian under them (`writes`).
export default function ProjectProgress({
  stage,
  next,
  leads = true,
  writes = false,
  preview,
  ...place
}: {
  stage: StageProject;
  next?: ClientStep;
  leads?: boolean;
  writes?: boolean;
  preview: boolean;
} & Placement) {
  // A second photographer's project before its booking has no stage to show.
  if (!stage.status && !next && !writes) return null;
  return (
    <div className="mt-6 sm:mt-7.5">
      {stage.status && <StageTracker project={stage} />}
      {next && (
        <div className={stage.status ? "mt-6 sm:mt-7" : ""}>
          <NextStepCard step={next} preview={preview} leads={leads} level={place.level} name={place.name} />
        </div>
      )}
      {writes && <WriteLink />}
    </div>
  );
}

// The title of a session's section on a booking's page: 34px, and 28 on a phone.
export const sessionTitle = "font-serif text-[28px] leading-tight text-balance wrap-break-word sm:text-[34px]";
