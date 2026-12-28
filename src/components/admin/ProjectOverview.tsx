// The project page's Overview tab: what matters at the stage the project is
// in, in two columns. At the left, first, what waits for him: answers held for
// review, and what the client's answers say otherwise than the project
// (`differs`), until the two agree. Then a lead has its inquiry with the
// assessment, the latest message, and any answers; a booked project and one
// after the shoot have the latest message, the plan, and the questionnaire with
// its prep brief, with what came earlier below, folded. At the right is always
// where it stands (`standing`, the status and the follow-up), then a lead's
// quote and call, or what's done toward the shoot or toward delivery. A closed
// project shows the stage it stopped at. While the project is in no booking,
// the bundle its package names, if any, is said above the inquiry's words.
//
// Under the large breakpoint it's one column, and the right one comes right
// after the latest message, since so many steps lead to the status and the
// follow-up. That's the page's own order too, and the grid only places the
// parts. Server-rendered.
//
// The contract, the retainer and the invoices are ticked by
// src/lib/paperwork-checks.ts, which on a session of a booking (`booking`,
// bookingStepContext in src/lib/bookings.ts) reads the booking's where the
// session has none of its own. The review reads the asks across the booking
// (the `sent` it's given), and on a session that isn't the one the review is
// asked on, says which one it comes after while it's still to do. The gallery
// and the full film each have their ticks where the project owes one
// (src/lib/deliveries.ts) or has one on it.

import type { ReactNode } from "react";
import { partTitle } from "@/components/area/AreaPage";
import ComposeLink from "@/components/admin/ComposeLink";
import Button, { buttonClass } from "@/components/ui/Button";
import { Fact, Facts } from "@/components/ui/Facts";
import Panel from "@/components/ui/Panel";
import RichText from "@/components/ui/RichText";
import HeldAnswers, { type HeldSet } from "@/components/admin/HeldAnswers";
import InquiryTriage from "@/components/admin/ai/InquiryTriage";
import PrepBrief from "@/components/admin/ai/PrepBrief";
import QuestionnaireCallout from "@/components/portal/QuestionnaireCallout";
import { SUMMARY_PARTS } from "@/lib/calls";
import { lastOpenStatus, statusRank } from "@/lib/client-status";
import type { ClientRecordFull } from "@/lib/clients";
import type { BookingStepContext } from "@/lib/bookings";
import { bundleNamed } from "@/lib/bundles";
import { DELIVERIES, emailedDeliveries, owes } from "@/lib/deliveries";
import { eventDay, formatEventDate, formatHumanDate, studioToday } from "@/lib/field-format";
import { documentTypeLabel, paymentMethodLabel } from "@/lib/labels";
import { paperworkChecks, type ChecklistItem } from "@/lib/paperwork-checks";
import { newestPlan } from "@/lib/plan-pdfs";
import { projectLink } from "@/lib/project-links";
import type { AnswerGroup } from "@/lib/questionnaire-digest";
import type { RichBlock, SiteWords } from "@/lib/rich-text";
import { fileHref } from "@/lib/uploads";
import type { AiResults } from "@/lib/ai-results";

// Held answers keep a place for their line even with none held, so what's around
// them takes no room until there are words in it.
const SAYS_SOMETHING = "not-has-[h2,p,[role=status]]:hidden";

// One part of the tab: its title, with a way on across from it, and what's in it.
function Part({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-6">
        <h2 className={`min-w-0 ${partTitle}`}>{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

// What's done toward the next milestone, as a list of ticks.
function Checklist({ items }: { items: ChecklistItem[] }) {
  return (
    <Panel>
      <ul className="space-y-2.5">
        {items.map((it) => (
          <li key={it.label} className="flex items-start gap-3">
            <svg viewBox="0 0 18 18" aria-hidden className="mt-0.75 size-4.5 shrink-0">
              {it.done ? (
                <>
                  <circle cx="9" cy="9" r="9" className="fill-accent" />
                  <path d="M5 9.2l2.7 2.7L13 6.6" className="fill-none stroke-white" strokeWidth="1.8" />
                </>
              ) : (
                <circle cx="9" cy="9" r="8" className="fill-none stroke-field" strokeWidth="1.5" />
              )}
            </svg>
            <span className={`min-w-0 wrap-anywhere ${it.done ? "" : "text-muted"}`.trim()}>
              {it.label}
              <span className="sr-only">{it.done ? ": done" : ": not yet"}</span>
              {it.detail && <span className="text-muted">. {it.detail}</span>}
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

// The newest message between him and the couple, cut to four lines, with where
// to answer it and where the rest are.
export type LatestMessage = { who: string; when: string; text: string; reply: string; all: string };

function Latest({ message }: { message: LatestMessage }) {
  return (
    <Part title="Latest message">
      <div className="border-t border-border pt-3.5">
        <p className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
          <span className="min-w-0 font-medium wrap-anywhere">{message.who}</span>
          <span className="text-sm text-muted">{message.when}</span>
        </p>
        <p className="mt-1.5 line-clamp-4 max-w-[40em] wrap-anywhere">{message.text}</p>
        <div className="mt-1 flex flex-wrap gap-x-6">
          <ComposeLink href={message.reply} className={buttonClass("text")}>
            Reply
          </ComposeLink>
          <Button href={message.all} variant="text">
            All messages
          </Button>
        </div>
      </div>
    </Part>
  );
}

export default function ProjectOverview({
  record,
  ai,
  sent,
  questionnaire,
  holdUntil,
  triage,
  brief,
  answerGroups,
  held,
  differs = [],
  booking,
  standing,
  latest,
  plan,
  words,
}: {
  record: ClientRecordFull;
  ai: boolean;
  // The templates already sent on this project (with the day each went out);
  // on a booking's session, the review and referral asks are the booking's.
  sent: ReadonlyMap<string, string>;
  // Whether the service has a planning questionnaire.
  questionnaire: boolean;
  // The date hold running, if any.
  holdUntil?: string;
  triage: { saved?: AiResults["triage"]; current: boolean };
  brief: { saved?: AiResults["shoot-brief"]; current: boolean };
  answerGroups: AnswerGroup[] | null;
  // Questionnaire answers held for review, when there are.
  held?: HeldSet;
  // A line for the date and the package where their answers and the project
  // name different ones (apartLines in src/lib/details-apart.ts).
  differs?: string[];
  // The booking, on one of its sessions.
  booking?: BookingStepContext;
  // The status and the follow-up, as controls.
  standing: ReactNode;
  latest?: LatestMessage;
  // The plan as the client reads it, when there's one.
  plan?: RichBlock[];
  words?: SiteWords;
}) {
  const page = `/admin/projects/${record.id}`;
  // A closed project shows the stage it stopped at.
  const stage = lastOpenStatus(record);
  const rank = statusRank(stage);
  const phase = rank < statusRank("booked") ? "lead" : rank < statusRank("shot") ? "booked" : "after";

  const docs = record.documents ?? [];
  const own = (type: string) => docs.some((d) => d.type === type && d.uploadedBy !== "client");
  const proposal = projectLink(record, "proposal");
  const summary = record.calls?.discovery?.summary;
  const hasSummary = !!summary && SUMMARY_PARTS.some((p) => summary[p.key]?.trim());

  const bundle = booking ? undefined : bundleNamed(record.package);
  const bundleLine = bundle && <p>{`Bundle: ${bundle.name}`}</p>;

  const inquiry = record.inquiryMessage?.trim() ? (
    <Part title="Inquiry">
      <div className="space-y-4">
        {bundleLine}
        <p className="max-w-[40em] whitespace-pre-line leading-relaxed wrap-anywhere">{record.inquiryMessage}</p>
        {(ai || triage.saved) && (
          <Panel>
            <h3 className="font-serif text-xl">Assessment</h3>
            <p className="mt-1 mb-4 text-[15px] text-muted">
              Fit, urgency and key details from the inquiry, with a link to draft the reply in Compose.
            </p>
            <InquiryTriage
              projectId={record.id}
              saved={triage.saved}
              stale={!!triage.saved && !triage.current}
              canRun={ai}
            />
          </Panel>
        )}
      </div>
    </Part>
  ) : null;

  const call = (
    <Part
      title="Discovery call"
      aside={
        <Button href={`${page}?tab=call`} variant="text" className="-my-1.5">
          {hasSummary ? "Open the call" : "Open the call guide"}
        </Button>
      }
    >
      {hasSummary && summary ? (
        <Panel>
          <Facts>
            {SUMMARY_PARTS.map((p) => (
              <Fact key={p.key} label={p.label} lines>
                {summary[p.key]?.trim()}
              </Fact>
            ))}
          </Facts>
        </Panel>
      ) : (
        <p className="text-muted">No summary yet.</p>
      )}
    </Part>
  );

  // Held answers and what the answers say otherwise, over everything else. Held
  // answers' line after Accept or Discard outlives the set it was about, so the
  // part is there with or without one.
  const waiting = (
    <div className={`space-y-4 ${SAYS_SOMETHING}`}>
      <HeldAnswers projectId={record.id} held={held} />
      {record.questionnaireSnapshot && differs.length > 0 && (
        <div className="space-y-1">
          {differs.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      )}
    </div>
  );

  // The newest plan PDF made from the answers. Earlier ones are on the Files tab.
  const planPdf = newestPlan(docs);
  const answers = record.questionnaireSnapshot ? (
    <Part title="Questionnaire">
      <div className="space-y-4">
        {planPdf && (
          <p>
            <a
              href={fileHref(record.id, planPdf.url)}
              target="_blank"
              rel="noreferrer"
              className="underline decoration-rule underline-offset-4 hover:text-accent-text hover:decoration-accent"
            >
              {planPdf.label}
            </a>
          </p>
        )}
        <QuestionnaireCallout groups={answerGroups} rawSnapshot={record.questionnaireSnapshot} />
        {(ai || brief.saved) && record.questionnaireSnapshot.trim() && (
          <Panel>
            <h3 className="font-serif text-xl">Shoot prep brief</h3>
            <p className="mt-1 mb-4 text-[15px] text-muted">
              Turn this questionnaire into a skimmable prep brief: timeline, key people, must-have shots, logistics.
            </p>
            <PrepBrief
              projectId={record.id}
              saved={brief.saved}
              stale={!!brief.saved && !brief.current}
              canRun={ai}
            />
          </Panel>
        )}
      </div>
    </Part>
  ) : null;

  const where = (
    <Part title="Status and follow-up">
      <Panel>{standing}</Panel>
    </Part>
  );

  // The tab's grid: the left column's first part, the right column, then the
  // left's second, which a computer puts under the first. The space between those
  // two is the first's own there, so it goes when nothing waits.
  const columns = (first: ReactNode, right: ReactNode, second: ReactNode) => (
    <div className="mt-7 grid items-start gap-x-14 gap-y-9 lg:gap-y-0 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] lg:grid-rows-[auto_1fr]">
      <div className={`min-w-0 space-y-9 lg:col-start-1 lg:row-start-1 lg:pb-9 ${SAYS_SOMETHING}`}>{first}</div>
      <div className="min-w-0 space-y-9 lg:col-start-2 lg:row-span-2 lg:row-start-1">{right}</div>
      {second && <div className="min-w-0 space-y-9 lg:col-start-1 lg:row-start-2">{second}</div>}
    </div>
  );

  if (phase === "lead") {
    return columns(
      <>
        {waiting}
        {inquiry ?? (
          <div className="space-y-3">
            {bundleLine}
            <p className="text-muted">No inquiry message on this project.</p>
          </div>
        )}
        {latest && <Latest message={latest} />}
      </>,
      <>
        {where}
        <Part title="Quote">
          <Panel>
            <Facts>
              {proposal && (
                <Fact label="Proposal link">
                  <a
                    href={fileHref(record.id, proposal.url)}
                    target="_blank"
                    rel="noreferrer"
                    className="underline decoration-rule underline-offset-4 hover:text-accent-text hover:decoration-accent"
                  >
                    {proposal.label}
                  </a>
                </Fact>
              )}
              <Fact label="Date held until">
                {holdUntil ? formatHumanDate(holdUntil) : <span className="text-muted">No hold running</span>}
              </Fact>
            </Facts>
          </Panel>
        </Part>
        {call}
      </>,
      answers,
    );
  }

  const earlier = (inquiry || bundleLine || hasSummary) && (
    <details>
      <summary className="cursor-pointer py-3 text-[15px] text-muted hover:text-foreground">
        Earlier: the inquiry and the call
      </summary>
      <div className="mt-4 space-y-9">
        {inquiry ?? bundleLine}
        {hasSummary && call}
      </div>
    </details>
  );

  const paperwork = paperworkChecks(record, { status: stage, today: studioToday(), booking });
  // The session the review comes after, when it isn't this one.
  const reviewAfter = booking && !booking.review.session ? booking.review.waitingOn : undefined;
  const reviewAsked = sent.has("review-request");
  // What the project hands over, and which of it was emailed.
  const owed = owes(record);
  const emailed = emailedDeliveries(sent);
  const items: ChecklistItem[] =
    phase === "booked"
      ? [
          paperwork.contract,
          paperwork.retainer,
          {
            label: "How they'll pay",
            done: !!record.paymentMethod,
            detail: paymentMethodLabel(record.paymentMethod) || "Not chosen yet",
          },
          ...(questionnaire ? [{ label: "Questionnaire back", done: !!record.questionnaireSnapshot?.trim() }] : []),
          {
            label: "Shoot date set",
            done: !!eventDay(record.eventDate),
            detail: formatEventDate(record.eventDate) || undefined,
          },
          { label: "Timeline details sent", done: sent.has("timeline-details") },
        ]
      : [
          ...(owed.includes("gallery") || own("gallery") ? [{ label: "Highlights added", done: own("highlights") }] : []),
          ...(owed.includes("film") || own("film") || own("highlight-film")
            ? [{ label: "Highlight film added", done: own("highlight-film") }]
            : []),
          ...DELIVERIES.filter((kind) => owed.includes(kind) || own(kind)).flatMap((kind) => [
            { label: `${documentTypeLabel(kind)} added`, done: own(kind) },
            { label: `${documentTypeLabel(kind)} email sent`, done: emailed.includes(kind) },
          ]),
          paperwork.invoices,
          {
            label: "Review asked for",
            done: reviewAsked,
            detail: !reviewAsked && reviewAfter ? `After ${reviewAfter}` : undefined,
          },
        ];

  return columns(
    <>
      {waiting}
      {latest && <Latest message={latest} />}
    </>,
    <>
      {where}
      <Part title={phase === "booked" ? "Toward the shoot" : "Toward delivery"}>
        <Checklist items={items} />
      </Part>
    </>,
    <>
      <Part
        title="The plan"
        aside={
          <Button href={`${page}?tab=details#plan-summary`} variant="text" className="-my-1.5">
            Edit<span className="sr-only"> the plan</span>
          </Button>
        }
      >
        {plan ? (
          <RichText nodes={plan} words={words} className="max-w-[40em] leading-relaxed" />
        ) : (
          <p className="text-muted">No plan yet.</p>
        )}
      </Part>
      {/* Answers held for review have come back, so nothing says they haven't. */}
      {answers ??
        (questionnaire && phase === "booked" && !held ? (
          <Part title="Questionnaire">
            <p className="text-muted">The questionnaire hasn&rsquo;t come back yet.</p>
          </Part>
        ) : null)}
      {earlier}
    </>,
  );
}
