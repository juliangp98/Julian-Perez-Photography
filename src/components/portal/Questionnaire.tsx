// The questionnaire's place on a project's page, under the day: asking for it,
// or folded with what they answered. For a second photographer, the answers they
// plan from. A project with no kind yet has the way to set one up there instead
// (SetUpService). Server-rendered.

import PartHeading, { scoped, type Placement } from "@/components/portal/PartHeading";
import QuestionnaireCallout from "@/components/portal/QuestionnaireCallout";
import CalloutCard from "@/components/ui/CalloutCard";
import type { ClientRecordSafe } from "@/lib/clients";
import { buildAnswerGroups } from "@/lib/questionnaire-digest";
import { serviceTitle } from "@/lib/services-data";

// It asks while the project is still being prepared, or shows once the answers
// are in. The uploads in the couple's own answers are listed by name, since
// anyone can submit answers matched to the client by email.
export default function Questionnaire({
  record,
  asPartner,
  url,
  asked,
  preparing,
  preview,
  level,
}: {
  record: ClientRecordSafe;
  asPartner: boolean;
  url?: string;
  // The page's next step asks for it too.
  asked: boolean;
  preparing: boolean;
  preview: boolean;
} & Placement) {
  const groups = record.questionnaireSnapshot
    ? buildAnswerGroups(record.serviceType, record.questionnaireSnapshot, { projectId: undefined })
    : null;
  const submitted = !!groups?.length || !!record.questionnaireSnapshot?.trim();
  if (!url || !(submitted || preparing)) return null;
  return (
    <QuestionnaireCallout
      groups={groups}
      level={level}
      asked={asked}
      description={`Fill it out so I show up prepared. ${asPartner ? "The project’s details" : "Your details here"} carry over, and anything you add goes straight back to this project.`}
      action={
        preview
          ? undefined
          : {
              label: submitted ? "Change your answers →" : `Open your ${serviceTitle(record.serviceType) ?? ""} questionnaire →`,
              href: url,
            }
      }
    />
  );
}

// The client's answers as a second photographer reads them, with the files among
// them to open. Only a service with a questionnaire has answers to wait for.
export function ShootAnswers({ record, url, scope, level, name }: { record: ClientRecordSafe; url?: string } & Placement) {
  const groups = record.questionnaireSnapshot
    ? buildAnswerGroups(record.serviceType, record.questionnaireSnapshot, { projectId: record.id })
    : null;
  if (!url && !groups?.length) return null;
  const headingId = scoped("planning-heading", scope);
  return (
    <section aria-labelledby={headingId}>
      <PartHeading level={level} id={headingId} name={name}>
        Planning details
      </PartHeading>
      <div className="mt-3">
        {groups?.length ? (
          <QuestionnaireCallout groups={groups} defaultOpen title="The client's answers" />
        ) : (
          <p className="text-muted">
            The client hasn&rsquo;t sent their planning questionnaire yet. Their answers about the shoot appear here
            once they do.
          </p>
        )}
      </div>
    </section>
  );
}

export function SetUpService({ url, preview, level }: { url: string; preview: boolean } & Placement) {
  return (
    <CalloutCard
      level={level}
      tone="neutral"
      size="md"
      eyebrow="Tell me what you're planning"
      title="Set up your service"
      description="You started this project without picking a service. Send a quick note and I'll get it set up. It stays attached to this project."
      actions={preview ? [] : [{ label: "Tell me what you're thinking →", href: url }]}
    />
  );
}
