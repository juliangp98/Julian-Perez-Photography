// One project as a client sees it: its name and what it is, its tracker, the one
// next step, then its messages beside its payments, files and day. A phone shows
// the same in one column with the messages last, which is the page's own order;
// the columns are only where the grid puts them.
//
// The portal page draws it for the client or the partner, each reading the
// project in their own role, and the hub draws it read-only for "View as client"
// (`preview`), read as the client: nothing sends or saves, so it has no forms, no
// upload, and only the buttons that leave the site. A second photographer gets a
// call sheet, the files of theirs and the client's answers, with no step, no
// messages and no amounts. A booking's sessions are drawn by the booking's page
// instead (PortalBookingView), where its owners are sent; this page names no
// booking for anyone, since a project here is a one-off or a second
// photographer's.
//
// The thread is the owner's, read as the couple read it: newest first, the
// project's events among the messages in the reader's own words (threadEvents),
// and the newest message open; no badges, filters, summary, Reply or actions. It
// names its rows from the project's people as they are now ("You" on the
// reader's own rows). Server-rendered.

import { areaTitle } from "@/components/area/AreaPage";
import UnderName from "@/components/area/UnderName";
import MessageThread from "@/components/messages/MessageThread";
import CallSheet from "@/components/portal/CallSheet";
import { CoupleDay, CoupleFiles } from "@/components/portal/CoupleParts";
import MessagesSection from "@/components/portal/MessagesSection";
import ProjectFiles from "@/components/portal/ProjectFiles";
import ProjectProgress, { projectLine, ViewerBanner } from "@/components/portal/ProjectTop";
import { ShootAnswers } from "@/components/portal/Questionnaire";
import { shownLabel, statusBesideTracker } from "@/lib/client-status";
import { withNewestPlan } from "@/lib/plan-pdfs";
import type { ProjectViewProps } from "@/lib/portal-view";
import { projectDisplayName } from "@/lib/project-name";
import { threadEvents, threadItems } from "@/lib/thread-events";

export default function PortalProjectView({ preview = false, ...view }: ProjectViewProps & { preview?: boolean }) {
  const { record, viewerRole, viewer, stage } = view;
  const shared = viewerRole === "collaborator";
  const writes = !shared && !preview;

  return (
    <>
      {(shared || preview) && <ViewerBanner kind={preview ? "preview" : "shared"} />}
      <h1 className={areaTitle}>{projectDisplayName(record)}</h1>
      <UnderName parts={projectLine(record, statusBesideTracker(stage, record.status))} />
      <ProjectProgress stage={stage} next={shared ? undefined : view.next} writes={writes} preview={preview} />

      {shared ? (
        <div className="mt-9 sm:mt-10">
          <CallSheet record={record} dayOfContact={view.dayOfContact} dayOfPhone={view.dayOfPhone} />
          <div className="mt-9 grid items-start gap-x-18 gap-y-9 *:min-w-0 empty:hidden sm:mt-10 lg:grid-cols-2">
            <ProjectFiles
              projectId={record.id}
              // Julian's timeline is on the call sheet already.
              documents={withNewestPlan(record.documents ?? []).filter((d) => d.type !== "timeline" || d.uploadedBy === "client")}
              shares={false}
            />
            <ShootAnswers record={record} url={view.questionnaireUrl} />
          </div>
        </div>
      ) : (
        <div className={`${writes ? "mt-6 lg:mt-12" : "mt-9 lg:mt-12"} grid items-start gap-x-18 gap-y-9 lg:grid-cols-2`}>
          <div className="min-w-0 space-y-9 sm:space-y-11 lg:col-start-2">
            <CoupleFiles view={view} preview={preview} />
            <CoupleDay view={view} preview={preview} />
          </div>
          <MessagesSection
            className="lg:col-start-1 lg:row-start-1"
            box={writes ? { record, as: viewer?.as ?? "client", status: shownLabel(stage, record.status) } : undefined}
            aiEnabled={view.aiEnabled}
          >
            <MessageThread
              items={threadItems(view.messages, threadEvents(record, viewer?.as ?? "client"))}
              viewer="client"
              clientLabel={record.clientName || "You"}
              people={view.people}
              viewerEmail={viewer?.email}
              studio={view.studio}
              words={view.words}
            />
          </MessagesSection>
        </div>
      )}
    </>
  );
}
