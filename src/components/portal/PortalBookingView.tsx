// A booking as one of its couple sees it in the portal: its name, a list of
// its sessions and its messages to jump to, then one section per session in
// session order, then the booking's messages. When the booking has a contract
// or payments of its own, they come first, in the list and on the page
// (BookingPaperwork), and what they ask for is asked there once: a session's
// section only points to it. Only a reader who owns every session has them
// (`paperwork`); for anyone else the page reads as if there were none.
//
// Each section (`session-<id>`, named by its heading) holds the session's
// name, its date or "Date to be set", the package that includes it, its
// tracker and next step, then its files beside its day, read in the role the
// person has on it: the client on one session can be the partner on another.
// Every piece's id carries the session, its heading sits one level below the
// session's, and its region's name ends with the session's name, so no two of
// the page's regions share a name.
//
// One step on the page has the gold edge: the contract and payments' while they
// ask for something (`asks`), else the current session's.
//
// One thread for the booking (bookingThreadItems): every session's rows,
// each named after its time by its session when there are two or more, with
// one box to write to Julian, filed on the booking's current session (the
// route works out which when it's sent). It stands after every section and not
// beside them, since the sessions are far taller than it. The owner's "View as
// client" draws the page read-only (`preview`): no box, no forms, no upload, and
// only the actions that leave the site. Server-rendered.

import type { ReactNode } from "react";
import { areaTitle } from "@/components/area/AreaPage";
import UnderName from "@/components/area/UnderName";
import MessageThread from "@/components/messages/MessageThread";
import BookingPaperwork, { PAPERWORK_TITLE } from "@/components/portal/BookingPaperwork";
import { CoupleDay, CoupleFiles } from "@/components/portal/CoupleParts";
import MessagesSection from "@/components/portal/MessagesSection";
import ProjectProgress, { sessionTitle, ViewerBanner } from "@/components/portal/ProjectTop";
import { buttonClass } from "@/components/ui/Button";
import InPageLink from "@/components/ui/InPageLink";
import { shownLabel, statusBesideTracker } from "@/lib/client-status";
import { formatEventDate } from "@/lib/field-format";
import type { BookingViewProps } from "@/lib/portal-view";

const part = "border-t border-rule pt-7 sm:pt-9";

function Jump({ to, children }: { to: `#${string}`; children: ReactNode }) {
  return (
    <li>
      <InPageLink href={to} className={buttonClass("text")}>
        {children}
      </InPageLink>
    </li>
  );
}

export default function PortalBookingView({
  booking,
  paperwork,
  sessions,
  currentId,
  items,
  studio,
  aiEnabled,
  preview = false,
}: BookingViewProps & {
  // The owner looking at the client's page: read-only, with a banner.
  preview?: boolean;
}) {
  const byId = new Map(sessions.map((s) => [s.record.id, s]));
  const current = (currentId && byId.get(currentId)) || sessions.at(-1);
  const leading = paperwork?.asks ? undefined : current?.record.id;
  return (
    <>
      {preview && <ViewerBanner kind="preview" />}
      <h1 className={areaTitle}>{booking.label}</h1>

      <nav aria-label="On this page" className="mt-2 print:hidden">
        <ul className="flex flex-wrap gap-x-6">
          {paperwork && <Jump to="#payments">{PAPERWORK_TITLE}</Jump>}
          {sessions.map((s) => (
            <Jump key={s.record.id} to={`#session-${s.record.id}`}>
              {s.name}
            </Jump>
          ))}
          <Jump to="#messages">Messages</Jump>
        </ul>
      </nav>

      {paperwork && <BookingPaperwork paperwork={paperwork} writes={!preview} preview={preview} />}

      {sessions.map((view) => {
        const { record, name } = view;
        const { id } = record;
        const place = { scope: id, level: 3 as const, name };
        const payingAbove = !!paperwork?.payingBy;
        return (
          <section
            key={id}
            id={`session-${id}`}
            tabIndex={-1}
            aria-labelledby={`session-heading-${id}`}
            className={`mt-11 scroll-mt-(--menu) outline-none sm:mt-15 ${part}`}
          >
            <h2 id={`session-heading-${id}`} className={sessionTitle}>
              {name}
            </h2>
            <UnderName
              parts={[
                formatEventDate(record.eventDate, { weekday: true }) || "Date to be set",
                record.includedIn?.trim() && `Included in ${record.includedIn.trim()}`,
                statusBesideTracker(view.stage, record.status),
              ]}
            />
            <ProjectProgress
              stage={view.stage}
              next={view.next}
              leads={id === leading}
              writes={id === leading && !preview}
              preview={preview}
              {...place}
            />
            <div className="mt-8 grid items-start gap-x-18 gap-y-9 *:min-w-0 sm:mt-9 lg:grid-cols-2">
              <CoupleFiles view={view} preview={preview} payingAbove={payingAbove} {...place} />
              {/* At the right with or without files beside it. */}
              <div className="lg:col-start-2">
                <CoupleDay view={view} preview={preview} payingAbove={payingAbove} {...place} />
              </div>
            </div>
          </section>
        );
      })}

      <div className={`mt-11 sm:mt-15 ${part}`}>
        <MessagesSection
          wide
          box={
            preview || !current
              ? undefined
              : {
                  record: current.record,
                  as: current.viewer.as,
                  status: shownLabel(current.stage, current.record.status),
                  bookingId: booking.id,
                }
          }
          aiEnabled={aiEnabled}
        >
          <MessageThread
            items={items}
            viewer="client"
            clientLabel={current?.record.clientName || "You"}
            peopleOf={(projectId) => byId.get(projectId)?.people}
            viewerEmail={current?.viewer.email}
            studio={studio}
            wordsOf={(projectId) => byId.get(projectId)?.words}
          />
        </MessagesSection>
      </div>
    </>
  );
}
