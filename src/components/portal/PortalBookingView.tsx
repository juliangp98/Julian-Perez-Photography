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
// status, and every piece of a project's page (ProjectSections) for that
// session, read in the role the person has on it: the client on one session
// can be the partner on another. Every piece's id carries the session, its
// heading sits one level below the session's, and its region's name ends
// with the session's name, so no two of the page's regions share a name.
//
// One thread for the booking (bookingThreadItems): every session's rows,
// each named after its time by its session when there are two or more, with
// one box to write to Julian, filed on the booking's current session (the
// route works out which when it's sent). The owner's "View as client" draws
// it read-only (`preview`): no box, no forms, no upload, and only the
// actions that leave the site. Server-rendered.

import MessageThread from "@/components/messages/MessageThread";
import BookingPaperwork, { PAPERWORK_TITLE } from "@/components/portal/BookingPaperwork";
import ProjectSections, { MessagesSection, ViewerBanner } from "@/components/portal/ProjectSections";
import { shownLabel } from "@/lib/client-status";
import { formatEventDate } from "@/lib/field-format";
import type { BookingViewProps } from "@/lib/portal-view";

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
  return (
    // One column, header and banner included, so their edges line up.
    <div className="max-w-4xl">
      <h1 className="mt-4 font-serif text-4xl">{booking.label}</h1>

      {preview && <ViewerBanner kind="preview" />}

      <nav aria-label="On this page" className="mt-6">
        <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          {paperwork && (
            <li>
              <a href="#payments" className="underline underline-offset-4 hover:text-accent">
                {PAPERWORK_TITLE}
              </a>
            </li>
          )}
          {sessions.map((s) => (
            <li key={s.record.id}>
              <a href={`#session-${s.record.id}`} className="underline underline-offset-4 hover:text-accent">
                {s.name}
              </a>
            </li>
          ))}
          <li>
            <a href="#messages" className="underline underline-offset-4 hover:text-accent">
              Messages
            </a>
          </li>
        </ul>
      </nav>

      <div className="mt-10 space-y-16">
        {paperwork && <BookingPaperwork paperwork={paperwork} preview={preview} />}

        {sessions.map((s) => {
          const id = s.record.id;
          const includedIn = s.record.includedIn?.trim();
          return (
            <section
              key={id}
              id={`session-${id}`}
              aria-labelledby={`session-heading-${id}`}
              className="scroll-mt-8 space-y-10 border-t border-border pt-10"
            >
              <div>
                <h2 id={`session-heading-${id}`} className="font-serif text-3xl">
                  {s.name}
                </h2>
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted">
                  <span>{formatEventDate(s.record.eventDate) || "Date to be set"}</span>
                  {includedIn && <span>Included in {includedIn}</span>}
                  <span className="inline-block rounded-full bg-accent/10 px-3 py-1 text-xs uppercase tracking-[0.18em] text-accent">
                    {shownLabel(s.stage, s.record.status)}
                  </span>
                </div>
              </div>
              <ProjectSections
                record={s.record}
                viewerRole="owner"
                viewer={s.viewer}
                words={s.words}
                stage={s.stage}
                next={s.next}
                holdUntil={s.holdUntil}
                paymentLine={s.paymentLine}
                payingAbove={!!paperwork?.payingBy}
                questionnaireUrl={s.questionnaireUrl}
                inquireUrl={s.inquireUrl}
                dayOfContact={s.dayOfContact}
                preview={preview}
                session={{ id, name: s.name }}
              />
            </section>
          );
        })}

        <MessagesSection
          about="booking"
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
    </div>
  );
}
