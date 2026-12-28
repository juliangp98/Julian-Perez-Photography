// The pieces of one project as a client sees it in the portal, in the order a
// phone shows them: the one next step, the stage tracker, the call sheet (a
// second photographer's), the prompt to set up a service when none is
// picked, the links and files by kind, the plan and details, then the
// questionnaire, the details they can edit and the upload; and the Messages
// section. A project's own page (PortalProjectView) draws them once, with
// its messages after the links; a booking's page (PortalBookingView) draws
// them once in each session's section, with the booking's messages after
// every section.
//
// Where a piece sits (Placement): `scope` ends every id it draws, empty on a
// project's own page so its ids stay as they are, the session's id on a
// booking's page; `level` is its heading's level, 2 on a project's page and
// 3 inside a booking's session, with the lists inside a piece one level
// lower; and `name`, on a booking's page, is the session's name, which
// screen readers hear after the heading's own words ("Links & files for
// Engagement on 5/2/2027"), so the visible headings read as on a project's
// page and no two of the page's regions share a name.
//
// The partner sees what the client sees, except that they can't edit the
// client's phone: their edit form has no phone field and calls the
// partner's name "Your name". The plan is drawn as Julian wrote it (its
// HTML, while that still matches its text), else its text with each address
// a named link; a link that isn't the site's own shows its host. In "View as
// client" (`preview`) nothing sends or saves: no forms, no upload, and only
// the actions that leave the site. Server-rendered.

import type { ReactNode } from "react";
import CalloutCard from "@/components/ui/CalloutCard";
import Label from "@/components/ui/Label";
import Panel from "@/components/ui/Panel";
import StageTracker from "@/components/ui/StageTracker";
import { Detail } from "@/components/ui/RailCard";
import Button from "@/components/ui/Button";
import RichText from "@/components/ui/RichText";
import QuestionnaireCallout from "@/components/portal/QuestionnaireCallout";
import PortalEditForm from "@/components/portal/PortalEditForm";
import PortalDocumentUpload from "@/components/portal/PortalDocumentUpload";
import PortalMessageBox from "@/components/messages/PortalMessageBox";
import { clientEditableFor, type ClientRecordSafe, type PortalViewer, type PortalViewerRole } from "@/lib/clients";
import { reachedStatus, statusRank, type StageProject } from "@/lib/client-status";
import {
  formatEventDate,
  formatHumanDate,
  formatOtherDates,
  guestCountLabel,
  studioToday,
  type PhoneLink,
} from "@/lib/field-format";
import { DOCUMENT_TYPES, documentTypeLabel, invoiceState, paymentMethodLabel } from "@/lib/labels";
import { buildAnswerGroups } from "@/lib/questionnaire-digest";
import { autoProjectName } from "@/lib/project-name";
import { serviceTitle } from "@/lib/services-data";
import { preparingForShoot, type ClientAction, type ClientStep } from "@/lib/next-step";
import { withNewestPlan } from "@/lib/plan-pdfs";
import { fileHref } from "@/lib/uploads";
import { addOnText } from "@/lib/add-ons";
import { parseRich, planHtmlOf, textNodes, type SiteWords } from "@/lib/rich-text";

export type Placement = { scope?: string; level?: 2 | 3; name?: string };

// An id as a piece draws it, ended with its scope when it has one.
const scoped = (id: string, scope?: string) => (scope ? `${id}-${scope}` : id);

// A piece's heading at its level, with the session's name after its words
// for screen readers alone.
function Heading({
  level = 2,
  id,
  className,
  name,
  children,
}: {
  level?: 2 | 3 | 4;
  id?: string;
  className: string;
  name?: string;
  children: ReactNode;
}) {
  const Tag = `h${level}` as "h2" | "h3" | "h4";
  return (
    <Tag id={id} className={className}>
      {children}
      {name && <span className="sr-only"> for {name}</span>}
    </Tag>
  );
}

// The level one below a piece's own, for the lists inside it.
const inner = (level: 2 | 3 = 2) => (level + 1) as 3 | 4;

// The line above a page read by someone other than its couple: the owner's
// "View as client" (`preview`), or a second photographer (`shared`).
export function ViewerBanner({ kind }: { kind: "preview" | "shared" }) {
  return (
    <div className="mt-6 rounded-lg border border-accent/40 bg-accent/[0.04] px-5 py-3 text-sm text-muted">
      {kind === "preview" ? (
        <>
          <span className="font-medium text-foreground">Viewing as the client.</span> This is their page,
          read-only. Nothing here sends or saves.
        </>
      ) : (
        <>
          <span className="font-medium text-foreground">Shared with you.</span> You have second-photographer
          access to this project. Everything here is view-only.
        </>
      )}
    </div>
  );
}

// In "View as client", a link within the site (the questionnaire, which
// saves to the project and emails the client) is left out. Links out of the
// site stay: the client's paperwork and galleries, the call to book and the
// review page, none of which does anything until it's filled in there.
//
// A button that opens an invoice due now stands filled (`pays`, marked on the
// step). Of the others the first is outlined and the second quiet beside it,
// unless it stands alone.
export function NextStepCard({
  step,
  preview,
  level,
  name,
}: { step: ClientStep; preview: boolean } & Placement) {
  const shown = (a?: ClientAction) => (a && (!preview || a.external) ? a : undefined);
  const action = shown(step.action);
  const secondary = shown(step.secondary);
  const look = (a: ClientAction, lead: boolean) => (a.pays === "now" ? "send" : lead ? "main" : "second");
  return (
    <section aria-label={name ? `Next step for ${name}` : "Your next step"}>
      <Panel tone="accent" className="space-y-3">
        <Label>Your next step</Label>
        <Heading level={level} className="font-serif text-2xl">
          {step.title}
        </Heading>
        {step.detail && <p className="text-sm text-muted">{step.detail}</p>}
        {(action || secondary) && (
          <div className="flex flex-wrap gap-x-6 gap-y-2 pt-1">
            {action && (
              <Button href={action.href} external={action.external} variant={look(action, true)}>
                {action.label}
              </Button>
            )}
            {secondary && (
              <Button href={secondary.href} external={secondary.external} variant={look(secondary, !action)}>
                {secondary.label}
              </Button>
            )}
          </div>
        )}
      </Panel>
    </section>
  );
}

// A project's places, each with its address and notes: the client's plan and
// the call sheet show the same list.
export function LocationList({ locations }: { locations: NonNullable<ClientRecordSafe["locations"]> }) {
  return (
    <ul className="mt-2 space-y-3">
      {locations.map((l, i) => (
        <li key={i} className="text-sm">
          {l.label && <div className="font-medium">{l.label}</div>}
          {l.address && <div className="whitespace-pre-line text-muted">{l.address}</div>}
          {l.notes && <div className="text-muted">{l.notes}</div>}
        </li>
      ))}
    </ul>
  );
}

// A list of links and files, and one row of it: its label, a line under it
// when it has more to say (an invoice's state), and where it opens, in a new
// tab. A row with nothing to open yet (a booking's payment before its
// invoice) reads the same, as plain text. The project's links and a booking's
// contract and payments (BookingPaperwork) draw the same list.
export const LINK_ROWS = "mt-2 divide-y divide-border rounded-lg border border-border bg-white";

export function LinkRow({ href, label, detail }: { href?: string; label: string; detail?: string }) {
  const words = (
    <span>
      {label}
      {detail && <span className="block text-xs text-muted">{detail}</span>}
    </span>
  );
  return (
    <li>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="flex items-baseline justify-between gap-4 px-4 py-3 text-sm transition hover:text-accent"
        >
          {words}
          <span aria-hidden className="text-xs text-muted">
            &#8599;
          </span>
        </a>
      ) : (
        <div className="px-4 py-3 text-sm">{words}</div>
      )}
    </li>
  );
}

// The project's links and files, grouped by kind in the order the kinds are
// listed (proposal, contract, invoices, timeline, highlights, gallery, ...). A
// stored file opens through the file route, which checks who is signed in.
export function LinksByKind({
  projectId,
  documents,
  scope,
  level,
  name,
}: {
  projectId: string;
  documents: NonNullable<ClientRecordSafe["documents"]>;
} & Placement) {
  const kinds = [
    ...DOCUMENT_TYPES.map((t) => t.value),
    ...new Set(documents.map((d) => d.type ?? "other").filter((t) => !DOCUMENT_TYPES.some((k) => k.value === t))),
  ];
  const groups = kinds
    .map((kind) => ({ kind, items: documents.filter((d) => (d.type ?? "other") === kind) }))
    .filter((g) => g.items.length);
  const headingId = scoped("links-heading", scope);
  return (
    <section aria-labelledby={headingId}>
      <Heading level={level} id={headingId} name={name} className="font-serif text-2xl">
        Links &amp; files
      </Heading>
      <div className="mt-4 space-y-5">
        {groups.map((g) => (
          <div key={g.kind}>
            <Heading level={inner(level)} className="text-sm text-muted">
              {documentTypeLabel(g.kind) || "Files"}
            </Heading>
            <ul className={LINK_ROWS}>
              {g.items.map((doc, i) => (
                <LinkRow
                  key={doc.id ?? i}
                  href={fileHref(projectId, doc.url)}
                  label={doc.label}
                  detail={doc.type === "invoice" ? invoiceState(doc) : undefined}
                />
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

// Who a second photographer reaches on the day: Julian's number to call with
// his email under it, or, with no number, the email alone. Each is a link.
function DayOfContact({ email, phone }: { email: string; phone?: PhoneLink }) {
  const link = "underline underline-offset-4 hover:text-accent";
  const write = (
    <a href={`mailto:${email}`} className={`${link} break-words`}>
      {email}
    </a>
  );
  if (!phone) return <>Julian, {write}</>;
  return (
    <>
      Julian,{" "}
      <a href={phone.href} className={`${link} whitespace-nowrap`}>
        {phone.text}
      </a>
      <span className="mt-1 block">{write}</span>
    </>
  );
}

// What a second photographer needs on the day, in one place.
export function CallSheet({
  record,
  dayOfContact,
  dayOfPhone,
  scope,
  level,
  name,
}: { record: ClientRecordSafe; dayOfContact: string; dayOfPhone?: PhoneLink } & Placement) {
  const when = formatEventDate(record.eventDate);
  const people = [record.clientName, record.partnerName].filter(Boolean).join(" and ");
  // Julian's timeline for the day (a client's draft stays under their files).
  const timelines = (record.documents ?? []).filter((d) => d.type === "timeline" && d.uploadedBy !== "client");
  const headingId = scoped("call-sheet-heading", scope);
  return (
    <section aria-labelledby={headingId}>
      <Panel className="space-y-5">
        <Heading level={level} id={headingId} name={name} className="font-serif text-2xl">
          Call sheet
        </Heading>
        <div className="grid gap-4 sm:grid-cols-2">
          <Detail label="When" value={when || "Date to be set"} />
          <Detail
            label="Who"
            value={[people, guestCountLabel(record.guestCount)].filter(Boolean).join(", ")}
          />
          <Detail label="Day-of contact" value={<DayOfContact email={dayOfContact} phone={dayOfPhone} />} />
          {record.secondaryDates && record.secondaryDates.length > 0 && (
            <Detail label="Other dates" value={formatOtherDates(record.secondaryDates)} preLine />
          )}
        </div>
        {record.locations && record.locations.length > 0 && (
          <div>
            <Label>Where</Label>
            <LocationList locations={record.locations} />
          </div>
        )}
        <div>
          <Label>Timeline</Label>
          {timelines.length ? (
            <ul className="mt-2 space-y-1 text-sm">
              {timelines.map((t, i) => (
                <li key={t.id ?? i}>
                  <a
                    href={fileHref(record.id, t.url)}
                    target="_blank"
                    rel="noreferrer"
                    className="underline underline-offset-4 hover:text-accent"
                  >
                    {t.label}
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-muted">Not shared yet.</p>
          )}
        </div>
      </Panel>
    </section>
  );
}

// The package line of the plan's facts: the project's own package, else the
// package of the booking's session that includes it.
function packageLine(record: ClientRecordSafe): string | undefined {
  if (record.package?.trim()) return record.package;
  return record.includedIn?.trim() ? `Included in ${record.includedIn.trim()}` : undefined;
}

// The plan and the project's facts at a glance. Before a quote the plan
// isn't settled yet, so only the facts show; it goes by how far the project
// has come, as the tracker does (a closed one by the last stage it reached).
// How they'll pay is left out when the top of a booking's page says it for
// every session (`payingAbove`). Nothing at all when there's nothing to show.
export function PlanPanel({
  record,
  asPartner,
  stage,
  words,
  holdUntil,
  paymentLine,
  payingAbove,
  scope,
  level,
  name,
}: {
  record: ClientRecordSafe;
  asPartner: boolean;
  stage: StageProject;
  words?: SiteWords;
  holdUntil?: string;
  paymentLine?: string;
  payingAbove?: boolean;
} & Placement) {
  const proposed = statusRank(reachedStatus(stage)) >= statusRank("proposal-sent");
  const plan = proposed ? record.planSummary?.trim() : undefined;
  // The plan as Julian wrote it, while its HTML still matches its text
  // (planHtmlOf), else its text with each address a named link.
  const planHtml = plan ? planHtmlOf(record.planSummaryHtml, record.planSummary) : undefined;
  const planNodes = plan ? (planHtml ? parseRich(planHtml) : textNodes(plan, { words })) : [];
  const hasDates = !!record.secondaryDates?.length;
  const hasLocations = !!record.locations?.length;
  const addOns = record.addOns ?? [];
  // The partner reads the client as their partner, as the note assistant does.
  const other = asPartner ? record.clientName : record.partnerName;
  const facts = [
    record.serviceType && { label: "Service", value: serviceTitle(record.serviceType) ?? "" },
    { label: "Package", value: packageLine(record) ?? "" },
    formatEventDate(record.eventDate) && { label: "Event date", value: formatEventDate(record.eventDate) },
    record.guestCount != null && { label: "Guest count", value: String(record.guestCount) },
    other && { label: "Partner", value: other },
    holdUntil && { label: "Date held until", value: formatHumanDate(holdUntil) },
    !payingAbove && record.paymentMethod && { label: "Paying by", value: paymentMethodLabel(record.paymentMethod) },
  ].filter((f): f is { label: string; value: string } => !!f && !!f.value);
  if (!facts.length && !plan && !hasDates && !hasLocations && !addOns.length) return null;
  const headingId = scoped("plan-heading", scope);
  return (
    <section aria-labelledby={headingId}>
      <Heading level={level} id={headingId} name={name} className="font-serif text-2xl">
        {plan ? "Your plan" : "At a glance"}
      </Heading>
      {plan && <RichText nodes={planNodes} words={words} className="mt-3 text-sm leading-relaxed text-foreground/90" />}
      {(facts.length > 0 || hasDates) && (
        <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3">
          {facts.map((f) => (
            <Detail key={f.label} label={f.label} value={f.value} />
          ))}
          {hasDates && <Detail label="Other dates" value={formatOtherDates(record.secondaryDates)} preLine />}
        </div>
      )}
      {addOns.length > 0 && (
        <div className="mt-5">
          <Label>Add-ons</Label>
          <ul className="mt-1 space-y-1 text-sm">
            {addOns.map((a) => (
              <li key={a.id}>{addOnText(a)}</li>
            ))}
          </ul>
        </div>
      )}
      {paymentLine && !payingAbove && <p className="mt-4 text-sm text-muted">{paymentLine}</p>}
      {hasLocations && record.locations && (
        <div className="mt-5">
          <Label>Locations</Label>
          <LocationList locations={record.locations} />
        </div>
      )}
    </section>
  );
}

// The questionnaire: for a second photographer, the shoot answers they plan
// from (only a service with a questionnaire has answers to wait for); for
// the couple, the callout to fill it out or read back their answers, while
// the project is still being prepared or once they're in. The uploads in the
// answers open for a second photographer; the couple's own view (and View as
// client) lists them by name, since anyone can submit answers matched to the
// client by email.
export function QuestionnairePanel({
  record,
  collaborator,
  asPartner,
  questionnaireUrl,
  preparing,
  preview,
  scope,
  level,
  name,
}: {
  record: ClientRecordSafe;
  collaborator: boolean;
  asPartner: boolean;
  questionnaireUrl?: string;
  preparing: boolean;
  preview: boolean;
} & Placement) {
  const answerGroups = record.questionnaireSnapshot
    ? buildAnswerGroups(record.serviceType, record.questionnaireSnapshot, {
        projectId: collaborator ? record.id : undefined,
      })
    : null;
  const submitted = (!!answerGroups && answerGroups.length > 0) || !!record.questionnaireSnapshot?.trim();
  if (collaborator) {
    if (!questionnaireUrl && !(answerGroups && answerGroups.length > 0)) return null;
    const headingId = scoped("planning-heading", scope);
    return (
      <section aria-labelledby={headingId}>
        <Heading level={level} id={headingId} name={name} className="font-serif text-2xl">
          Planning details
        </Heading>
        <div className="mt-4">
          {answerGroups && answerGroups.length > 0 ? (
            <QuestionnaireCallout groups={answerGroups} defaultOpen title="The client's answers" />
          ) : (
            <p className="text-sm text-muted">
              The client hasn&rsquo;t sent their planning questionnaire yet. Their answers about the shoot appear
              here once they do.
            </p>
          )}
        </div>
      </section>
    );
  }
  if (!questionnaireUrl || !(submitted || preparing)) return null;
  return (
    <QuestionnaireCallout
      groups={answerGroups}
      level={level}
      description={`Fill it out so I show up prepared. ${asPartner ? "The project’s details" : "Your details here"} carry over, and anything you add goes straight back to this project.`}
      action={
        preview
          ? undefined
          : {
              label: submitted ? "Change your answers →" : `Open your ${serviceTitle(record.serviceType) ?? ""} questionnaire →`,
              href: questionnaireUrl,
            }
      }
    />
  );
}

// The details the reader may edit (clientEditableFor), in their own role on
// the project. Folded shut inside a booking's session (`folded`), where
// every session has its own.
export function DetailsPanel({
  record,
  as,
  folded,
  scope,
  level,
  name,
}: { record: ClientRecordSafe; as: PortalViewer["as"]; folded?: boolean } & Placement) {
  const asPartner = as === "partner";
  const headingId = scoped("details-heading", scope);
  const title = folded ? "Details" : asPartner ? "Update the project’s details" : "Update your details";
  const heading = (
    <Heading level={level} id={headingId} name={name} className="font-serif text-2xl">
      {title}
    </Heading>
  );
  const body = (
    <>
      <p className="mt-2 mb-5 text-sm text-muted">
        {asPartner
          ? "I’ll see any changes you make here."
          : "Keep your contact info current. I’ll see any changes you make here."}
      </p>
      {/* The partner's form has no phone field, and never holds the
          client's phone. */}
      <PortalEditForm
        projectId={record.id}
        namePlaceholder={autoProjectName(record)}
        fields={clientEditableFor(as)}
        as={as}
        scope={scope}
        initial={{
          phone: asPartner ? undefined : record.phone,
          partnerName: record.partnerName,
          guestCount: record.guestCount,
          projectName: record.projectName,
        }}
      />
    </>
  );
  return (
    <section className="print:hidden" aria-labelledby={headingId}>
      {folded ? (
        <details className="group rounded-lg border border-border bg-white p-6">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 [&::-webkit-details-marker]:hidden">
            {heading}
            <span
              aria-hidden
              className="shrink-0 text-2xl leading-none text-accent transition-transform duration-200 group-open:rotate-45"
            >
              +
            </span>
          </summary>
          <div className="mt-4">{body}</div>
        </details>
      ) : (
        <>
          {heading}
          {body}
        </>
      )}
    </section>
  );
}

// The upload: a file the couple shares lands on this project.
export function UploadPanel({ projectId, scope, level, name }: { projectId: string } & Placement) {
  const headingId = scoped("upload-heading", scope);
  return (
    <section className="print:hidden" aria-labelledby={headingId}>
      <Heading level={level} id={headingId} name={name} className="font-serif text-2xl">
        Upload a document
      </Heading>
      <p className="mt-2 mb-4 text-sm text-muted">
        Share anything useful: a venue floor plan, a timeline, an inspiration PDF. I&rsquo;ll see it attached to
        this project.
      </p>
      <PortalDocumentUpload projectId={projectId} />
    </section>
  );
}

// The Messages section: what it's for, the box to write to Julian (none in
// "View as client") and the thread (`children`). The box files on
// `box.record`, a booking's current session on a booking's page (with its
// booking's id, so the route can file on the session that's current when
// it's sent), and its writing help writes as the reader on that project:
// for the partner, their own name, with the client as their partner.
export function MessagesSection({
  about,
  box,
  aiEnabled,
  children,
}: {
  about: "project" | "booking";
  box?: { record: ClientRecordSafe; as: PortalViewer["as"]; status: string; bookingId?: string };
  aiEnabled: boolean;
  children: ReactNode;
}) {
  const asPartner = box?.as === "partner";
  return (
    <section id={about === "booking" ? "messages" : undefined} aria-labelledby="messages-heading" className="lands">
      <h2 id="messages-heading" className="font-serif text-2xl">
        Messages
      </h2>
      <p className="mt-2 text-sm text-muted print:hidden">
        Everything we&rsquo;ve written each other about this {about}. Write here, or just reply to any of my
        emails.
      </p>
      {box && (
        <PortalMessageBox
          projectId={box.record.id}
          bookingId={box.bookingId}
          aiEnabled={aiEnabled}
          service={serviceTitle(box.record.serviceType)}
          assistContext={{
            clientName: (asPartner ? box.record.partnerName : box.record.clientName) || undefined,
            details: [
              { label: "Event date", value: box.record.eventDate ?? "" },
              { label: "Project status", value: box.status },
              { label: "Project name", value: box.record.projectName ?? "" },
              { label: "Partner name", value: (asPartner ? box.record.clientName : box.record.partnerName) ?? "" },
            ].filter((d) => d.value),
          }}
        />
      )}
      <div className="mt-8">{children}</div>
    </section>
  );
}

// Every piece of one project, in order, for a project's own page or one
// session of a booking (`session`: its id and name, which scope its ids and
// name its regions, step its headings down to h3 and fold its details). A
// project's own page puts its messages after the links (`messages`).
export default function ProjectSections({
  record,
  viewerRole,
  viewer,
  words,
  stage,
  next,
  holdUntil,
  paymentLine,
  payingAbove,
  questionnaireUrl,
  inquireUrl,
  dayOfContact,
  dayOfPhone,
  preview = false,
  session,
  messages,
}: {
  record: ClientRecordSafe;
  viewerRole: PortalViewerRole;
  // Who of the couple reads it (none for a second photographer).
  viewer?: PortalViewer;
  // The site's own links on this project and their words (siteLinkWords).
  words?: SiteWords;
  // What the stage tracker reads (portalStageFacts).
  stage: StageProject;
  // The client's next step (none for a second photographer or a closed project).
  next?: ClientStep;
  holdUntil?: string;
  paymentLine?: string;
  // The top of a booking's page already says how they'll pay.
  payingAbove?: boolean;
  // The questionnaire (prefilled) or, with no service yet, the inquiry.
  questionnaireUrl?: string;
  inquireUrl?: string;
  // Where a second photographer reaches Julian on the day: his email, and his
  // number, which only their own page is ever given.
  dayOfContact: string;
  dayOfPhone?: PhoneLink;
  preview?: boolean;
  session?: { id: string; name: string };
  messages?: ReactNode;
}) {
  const collaborator = viewerRole === "collaborator";
  const as = viewer?.as ?? "client";
  const asPartner = as === "partner";
  const place: Placement = session ? { scope: session.id, level: 3, name: session.name } : {};
  // Prompts to prepare (the questionnaire, setting up a service) stop once the
  // project closed or the shoot is behind it.
  const preparing = preparingForShoot({ ...stage, status: record.status, eventDate: record.eventDate }, studioToday());
  // Of the plan PDFs, only the newest. A second photographer has Julian's
  // timeline on the call sheet already.
  const shown = withNewestPlan(record.documents ?? []).filter(
    (d) => !(collaborator && d.type === "timeline" && d.uploadedBy !== "client"),
  );
  return (
    <>
      {!collaborator && next && <NextStepCard step={next} preview={preview} {...place} />}

      {/* A second photographer's project before its booking has no stage to show. */}
      {stage.status && <StageTracker project={stage} />}

      {collaborator && <CallSheet record={record} dayOfContact={dayOfContact} dayOfPhone={dayOfPhone} {...place} />}

      {!collaborator && inquireUrl && preparing && (
        <CalloutCard
          level={session ? 3 : 2}
          eyebrow="Tell me what you're planning"
          title="Set up your service"
          description="You started this project without picking a service. Send a quick note and I'll get it set up. It stays attached to this project."
          actions={preview ? [] : [{ label: "Tell me what you're thinking →", href: inquireUrl }]}
        />
      )}

      {shown.length > 0 && <LinksByKind projectId={record.id} documents={shown} {...place} />}

      {messages}

      {!collaborator && (
        <PlanPanel
          record={record}
          asPartner={asPartner}
          stage={stage}
          words={words}
          holdUntil={holdUntil}
          paymentLine={paymentLine}
          payingAbove={payingAbove}
          {...place}
        />
      )}

      <QuestionnairePanel
        record={record}
        collaborator={collaborator}
        asPartner={asPartner}
        questionnaireUrl={questionnaireUrl}
        preparing={preparing}
        preview={preview}
        {...place}
      />

      {!collaborator && !preview && (
        <>
          <DetailsPanel record={record} as={as} folded={!!session} {...place} />
          <UploadPanel projectId={record.id} {...place} />
        </>
      )}
    </>
  );
}
