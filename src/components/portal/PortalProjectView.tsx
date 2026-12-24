// One project as a client sees it, in the order a phone shows it: the stage,
// the one next step, the stage tracker, the prompt to set up a service when
// none is picked, the links and files by kind, the messages, the plan and
// details, then the questionnaire, the details they can edit and the upload
// (the pieces are ProjectSections'). The portal page draws it for the client
// or the partner, each reading the project in their own role (and, narrower,
// for a second photographer, who gets a call sheet instead of the next step),
// and the admin draws it read-only for "View as client", read as the client.
// A booking's sessions are drawn by the booking's page instead
// (PortalBookingView), where its owners are sent; this page names no booking
// for anyone, since a project here is a one-off or a second photographer's.
// The thread is the owner's, read as the couple read it: newest first, with
// the box to write to Julian above it, the project's events among the
// messages in the reader's own words (threadEvents), and the newest message
// open; no badges, filters, summary, Reply or actions. It names its rows from
// the project's people as they are now ("You" on the reader's own rows).
// Server-rendered.

import MessageThread from "@/components/messages/MessageThread";
import ProjectSections, { MessagesSection, ViewerBanner } from "@/components/portal/ProjectSections";
import type { ClientRecordSafe, PortalViewer, PortalViewerRole } from "@/lib/clients";
import type { ClientMessage } from "@/lib/messages";
import type { ProjectPeople } from "@/lib/project-people";
import { shownLabel, type StageProject } from "@/lib/client-status";
import type { PhoneLink } from "@/lib/field-format";
import { projectDisplayName } from "@/lib/project-name";
import type { ClientStep } from "@/lib/next-step";
import { threadEvents, threadItems } from "@/lib/thread-events";
import type { SiteWords } from "@/lib/rich-text";

type Props = {
  record: ClientRecordSafe;
  viewerRole: PortalViewerRole;
  // Who of the couple reads it (none for a second photographer).
  viewer?: PortalViewer;
  // The project's people, for the thread's sender names and To and Cc lines
  // (none for a second photographer).
  people?: ProjectPeople;
  // The studio's own addresses, which the thread's To and Cc lines read as
  // "Julian".
  studio: string[];
  // The reader's messages, oldest first (listProjectMessages).
  messages: ClientMessage[];
  // The site's own links on this project and their words (siteLinkWords),
  // for the thread and the plan.
  words?: SiteWords;
  // What the stage tracker and the status read (portalStageFacts).
  stage: StageProject;
  // The client's next step (none for a second photographer or a closed project).
  next?: ClientStep;
  // The date hold running, if any.
  holdUntil?: string;
  // The how-to-pay line for the method chosen.
  paymentLine?: string;
  // The questionnaire (prefilled) or, with no service yet, the inquiry.
  questionnaireUrl?: string;
  inquireUrl?: string;
  // Where a second photographer reaches Julian on the day: his email, and his
  // number, which only their own page is ever given.
  dayOfContact: string;
  dayOfPhone?: PhoneLink;
  aiEnabled: boolean;
  // The owner looking at the client's page: read-only, with a banner.
  preview?: boolean;
};

export default function PortalProjectView({
  record,
  viewerRole,
  viewer,
  people,
  studio,
  messages,
  words,
  stage,
  next,
  holdUntil,
  paymentLine,
  questionnaireUrl,
  inquireUrl,
  dayOfContact,
  dayOfPhone,
  aiEnabled,
  preview = false,
}: Props) {
  const isCollaborator = viewerRole === "collaborator";
  const clientLabel = shownLabel(stage, record.status);

  return (
    // One column, header and banner included, so their edges line up.
    <div className="max-w-4xl">
      <h1 className="mt-4 font-serif text-4xl">{projectDisplayName(record)}</h1>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className="inline-block rounded-full bg-accent/10 px-3 py-1 text-xs uppercase tracking-[0.18em] text-accent">
          {clientLabel}
        </span>
      </div>

      {(isCollaborator || preview) && <ViewerBanner kind={preview ? "preview" : "shared"} />}

      <div className="mt-8 space-y-10">
        <ProjectSections
          record={record}
          viewerRole={viewerRole}
          viewer={viewer}
          words={words}
          stage={stage}
          next={next}
          holdUntil={holdUntil}
          paymentLine={paymentLine}
          questionnaireUrl={questionnaireUrl}
          inquireUrl={inquireUrl}
          dayOfContact={dayOfContact}
          dayOfPhone={dayOfPhone}
          preview={preview}
          messages={
            !isCollaborator && (
              <MessagesSection
                about="project"
                box={preview ? undefined : { record, as: viewer?.as ?? "client", status: clientLabel }}
                aiEnabled={aiEnabled}
              >
                <MessageThread
                  items={threadItems(messages, threadEvents(record, viewer?.as ?? "client"))}
                  viewer="client"
                  clientLabel={record.clientName || "You"}
                  people={people}
                  viewerEmail={viewer?.email}
                  studio={studio}
                  words={words}
                />
              </MessagesSection>
            )
          }
        />
      </div>
    </div>
  );
}
