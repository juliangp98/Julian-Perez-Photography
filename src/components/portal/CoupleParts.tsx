// The two halves of what a project holds for its couple: its payments and files,
// then its day with the questionnaire under it. A project's page stacks them
// beside its messages, and a booking's puts them side by side in each session's
// section. Server-rendered.

import type { Placement } from "@/components/portal/PartHeading";
import ProjectDay from "@/components/portal/ProjectDay";
import ProjectFiles from "@/components/portal/ProjectFiles";
import Questionnaire, { SetUpService } from "@/components/portal/Questionnaire";
import { studioToday } from "@/lib/field-format";
import { preparingForShoot } from "@/lib/next-step";
import { withNewestPlan } from "@/lib/plan-pdfs";
import type { SessionView } from "@/lib/portal-view";

type Props = {
  view: SessionView;
  // The owner looking at the client's page: nothing to send or save.
  preview: boolean;
  // The top of a booking's page says how they'll pay.
  payingAbove?: boolean;
} & Placement;

export function CoupleFiles({ view, preview, payingAbove, ...place }: Props) {
  return (
    <ProjectFiles
      projectId={view.record.id}
      // Of the plan PDFs, only the newest.
      documents={withNewestPlan(view.record.documents ?? [])}
      paymentLine={payingAbove ? undefined : view.paymentLine}
      shares={!preview}
      {...place}
    />
  );
}

export function CoupleDay({ view, preview, payingAbove, ...place }: Props) {
  const { record, stage, questionnaireUrl, inquireUrl } = view;
  const as = view.viewer?.as ?? "client";
  // Prompts to prepare (the questionnaire, setting up a service) stop once the
  // project closed or the shoot is behind it.
  const preparing = preparingForShoot({ ...stage, status: record.status, eventDate: record.eventDate }, studioToday());
  return (
    <div className="min-w-0 space-y-5">
      <ProjectDay
        record={record}
        as={as}
        stage={stage}
        words={view.words}
        holdUntil={view.holdUntil}
        payingAbove={payingAbove}
        preview={preview}
        {...place}
      />
      {inquireUrl && preparing && <SetUpService url={inquireUrl} preview={preview} level={place.level} />}
      <Questionnaire
        record={record}
        asPartner={as === "partner"}
        url={questionnaireUrl}
        asked={!!questionnaireUrl && view.next?.action?.href === questionnaireUrl}
        preparing={preparing}
        preview={preview}
        level={place.level}
      />
    </div>
  );
}
