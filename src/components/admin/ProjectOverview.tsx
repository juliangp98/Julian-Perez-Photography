// The project page's Overview tab: what matters at the stage the project is
// in. A lead shows the inquiry with its assessment, the call summary, and the
// quote: the date hold, and the proposal's link when there is one. While the
// project is in no booking, the bundle its package names, if any, is said above
// the inquiry's words. A booked
// project shows what's done toward the shoot, then the questionnaire with its
// prep brief. After the shoot, what's done toward delivery. What came earlier
// stays below, folded. Answers held for review head the questionnaire at any
// stage, then what the client's answers say otherwise than the project
// (`differs`), until the two agree. Server-rendered.
//
// The contract, the retainer and the invoices are ticked by
// src/lib/paperwork-checks.ts, which on a session of a booking (`booking`,
// bookingStepContext in src/lib/bookings.ts) reads the booking's where the
// session has none of its own. The review reads the asks across the booking
// (the `sent` it's given), and on a session that isn't the one the review is
// asked on, says which one it comes after while it's still to do. The gallery
// and the full film each have their ticks where the project owes one
// (src/lib/deliveries.ts) or has one on it.

import Link from "next/link";
import Panel from "@/components/ui/Panel";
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
import { fileHref } from "@/lib/uploads";
import type { AiResults } from "@/lib/ai-results";

// What's done toward the next milestone, as a list of ticks.
function Checklist({ title, items }: { title: string; items: ChecklistItem[] }) {
  return (
    <Panel>
      <h2 className="font-serif text-xl">{title}</h2>
      <ul className="mt-4 space-y-2">
        {items.map((it) => (
          <li key={it.label} className="flex items-baseline gap-3 text-sm">
            <span aria-hidden className={it.done ? "text-accent" : "text-muted"}>
              {it.done ? "✓" : "○"}
            </span>
            <span className={it.done ? "" : "text-muted"}>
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
  // name different ones (apartLines in src/lib/questionnaire-merge.ts).
  differs?: string[];
  // The booking, on one of its sessions.
  booking?: BookingStepContext;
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
  const bundleLine = bundle && <p className="text-sm">{`Bundle: ${bundle.name}`}</p>;

  const inquiry = record.inquiryMessage?.trim() ? (
    <section className="space-y-4">
      <h2 className="font-serif text-2xl">Inquiry</h2>
      {bundleLine}
      <p className="text-sm whitespace-pre-line leading-relaxed">{record.inquiryMessage}</p>
      {(ai || triage.saved) && (
        <Panel>
          <h3 className="font-serif text-lg">Assessment</h3>
          <p className="mt-1 mb-4 text-sm text-muted">
            Fit, urgency and key details from the inquiry, with a link to draft
            the reply in Compose.
          </p>
          <InquiryTriage
            projectId={record.id}
            saved={triage.saved}
            stale={!!triage.saved && !triage.current}
            canRun={ai}
          />
        </Panel>
      )}
    </section>
  ) : null;

  const call = (
    <Panel>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="font-serif text-xl">Discovery call</h2>
        <Link href={`${page}?tab=call`} className="text-sm underline underline-offset-4 hover:text-accent">
          {hasSummary ? "Open the call" : "Open the call guide"}
        </Link>
      </div>
      {hasSummary && summary ? (
        <dl className="mt-4 space-y-3">
          {SUMMARY_PARTS.filter((p) => summary[p.key]?.trim()).map((p) => (
            <div key={p.key}>
              <dt className="text-xs uppercase tracking-[0.18em] text-muted">{p.label}</dt>
              <dd className="mt-1 text-sm whitespace-pre-line">{summary[p.key]}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="mt-3 text-sm text-muted">No summary yet.</p>
      )}
    </Panel>
  );

  // The newest plan PDF made from the answers. Earlier ones are on the Links &
  // files tab.
  const plan = newestPlan(docs);
  const questionnaireSection = record.questionnaireSnapshot || held ? (
    <section className="space-y-4">
      <h2 className="font-serif text-2xl">Questionnaire</h2>
      <HeldAnswers projectId={record.id} held={held} />
      {record.questionnaireSnapshot && differs.length > 0 && (
        <div className="space-y-1 text-sm text-muted">
          {differs.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      )}
      {plan && (
        <p className="text-sm">
          <a
            href={fileHref(record.id, plan.url)}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-4 hover:text-accent"
          >
            {plan.label}
          </a>
        </p>
      )}
      {record.questionnaireSnapshot && (
        <QuestionnaireCallout groups={answerGroups} rawSnapshot={record.questionnaireSnapshot} />
      )}
      {(ai || brief.saved) && record.questionnaireSnapshot?.trim() && (
        <Panel>
          <h3 className="font-serif text-lg">Shoot prep brief</h3>
          <p className="mt-1 mb-4 text-sm text-muted">
            Turn this questionnaire into a skimmable prep brief: timeline, key
            people, must-have shots, logistics.
          </p>
          <PrepBrief
            projectId={record.id}
            saved={brief.saved}
            stale={!!brief.saved && !brief.current}
            canRun={ai}
          />
        </Panel>
      )}
    </section>
  ) : null;

  if (phase === "lead") {
    return (
      <div className="mt-8 grid lg:grid-cols-[1.7fr_1fr] gap-x-12 gap-y-10 items-start">
        <div className="min-w-0 space-y-10">
          {inquiry ?? (
            <div className="space-y-4">
              {bundleLine}
              <p className="text-sm text-muted">No inquiry message on this project.</p>
            </div>
          )}
          {questionnaireSection}
        </div>
        <div className="min-w-0 space-y-6">
          {call}
          <Panel>
            <h2 className="font-serif text-xl">Quote</h2>
            <dl className="mt-4 space-y-3 text-sm">
              {proposal && (
                <div>
                  <dt className="text-xs uppercase tracking-[0.18em] text-muted">Proposal link</dt>
                  <dd className="mt-1">
                    <a
                      href={fileHref(record.id, proposal.url)}
                      target="_blank"
                      rel="noreferrer"
                      className="underline underline-offset-4 hover:text-accent"
                    >
                      {proposal.label}
                    </a>
                  </dd>
                </div>
              )}
              <div>
                <dt className="text-xs uppercase tracking-[0.18em] text-muted">Date held until</dt>
                <dd className="mt-1">{holdUntil ? formatHumanDate(holdUntil) : <span className="text-muted">No hold running</span>}</dd>
              </div>
            </dl>
          </Panel>
        </div>
      </div>
    );
  }

  const earlier = (inquiry || bundleLine || hasSummary) && (
    <details className="group">
      <summary className="cursor-pointer text-xs uppercase tracking-[0.2em] text-muted hover:text-foreground">
        Earlier: the inquiry and the call
      </summary>
      <div className="mt-6 grid lg:grid-cols-[1.7fr_1fr] gap-x-12 gap-y-8 items-start">
        <div className="min-w-0">{inquiry ?? bundleLine}</div>
        {hasSummary && <div className="min-w-0">{call}</div>}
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

  return (
    <div className="mt-8 space-y-10">
      <div className="grid lg:grid-cols-[1.7fr_1fr] gap-x-12 gap-y-10 items-start">
        <div className="min-w-0 space-y-10">
          {questionnaireSection ??
            (questionnaire && phase === "booked" ? (
              <p className="text-sm text-muted">The questionnaire hasn&rsquo;t come back yet.</p>
            ) : null)}
        </div>
        <div className="min-w-0">
          <Checklist title={phase === "booked" ? "Toward the shoot" : "Toward delivery"} items={items} />
        </div>
      </div>
      {earlier}
    </div>
  );
}
