import { redirect } from "next/navigation";
import {
  contactLine,
  formatEventDate,
  formatHumanDate,
  formatOtherDates,
  formatStamp,
  guestCountLabel,
  STUDIO_TIME_ZONE,
  studioToday,
} from "@/lib/field-format";
import { DOCUMENT_TYPES, paymentMethodLabel, sourceLabel } from "@/lib/labels";
import { formatReferral } from "@/lib/referral";
import Link from "next/link";
import type { Metadata } from "next";
import * as Sentry from "@sentry/nextjs";
import { getAdminSession } from "@/lib/auth-cookies";
import { getClientFull, listClientProjectsByEmailFull, listMoveTargets, type MoveTarget } from "@/lib/clients";
import { blobStoreHost } from "@/lib/blob";
import SubNav, { ADMIN_TABS } from "@/components/ui/SubNav";
import { PROJECT_TABS } from "@/lib/admin-tabs";
import AdminProjectEditForm from "@/components/admin/AdminProjectEditForm";
import PortalBundles from "@/components/portal/PortalBundles";
import ComposeEmail from "@/components/admin/ComposeEmail";
import ComposeLink from "@/components/admin/ComposeLink";
import ComposeBar from "@/components/admin/ComposeBar";
import InquiryTriage from "@/components/admin/ai/InquiryTriage";
import ThreadSummary from "@/components/admin/ai/ThreadSummary";
import { shouldAutoRun, summaryStatus } from "@/lib/ai/thread-summary";
import { aiEnabled } from "@/lib/ai/ai";
import { projectDisplayName, autoProjectName } from "@/lib/project-name";
import { buildAnswerGroups } from "@/lib/questionnaire-digest";
import { getQuestionnaire } from "@/lib/questionnaires";
import { emailTokens } from "@/lib/email/email-tokens";
import { EMAIL_TEMPLATES } from "@/lib/email/email-pipeline";
import { heldUntil, planSendEffects, type SendEffectsPlan } from "@/lib/email/send-effects";
import { getAnyService, getSiteSettings } from "@/lib/content";
import { studioAddresses } from "@/lib/email/email-helpers";
import { serviceTitle } from "@/lib/services-data";
import { planningCallFor, projectLink, projectLinks, siteLinkWords, studioLinks } from "@/lib/project-links";
import { requestOrigin } from "@/lib/portal-view";
import { planHtmlOf, serializeRich, textNodes } from "@/lib/rich-text";
import { heldPdfName } from "@/lib/project-files";
import { fileHref } from "@/lib/uploads";
import { formKey } from "@/lib/form-key";
import { ownerNextStep, sentTemplates } from "@/lib/next-step";
import DeleteProjectButton from "@/components/admin/DeleteProjectButton";
import AdminCollaborators from "@/components/admin/AdminCollaborators";
import AdminPeople from "@/components/admin/AdminPeople";
import AdminProjectLinks from "@/components/admin/AdminProjectLinks";
import ActivityLog from "@/components/admin/ActivityLog";
import CallTab from "@/components/admin/CallTab";
import FollowUpEditor from "@/components/admin/FollowUpEditor";
import NextStepStrip from "@/components/admin/NextStepStrip";
import ProjectOverview from "@/components/admin/ProjectOverview";
import type { HeldSet } from "@/components/admin/HeldAnswers";
import StatusControl from "@/components/admin/StatusControl";
import StageTracker from "@/components/ui/StageTracker";
import CopyField from "@/components/ui/CopyField";
import Button, { buttonClass } from "@/components/ui/Button";
import { RailCard, Detail } from "@/components/ui/RailCard";
import Panel from "@/components/ui/Panel";
import MessageThread from "@/components/messages/MessageThread";
import ThreadFilters, { showHref, type ShowQuery } from "@/components/messages/ThreadFilters";
import {
  listProjectMessages,
  listThreadRows,
  ensureReplyToken,
  sentEmail,
  type ClientMessage,
} from "@/lib/messages";
import {
  canMove,
  heldFromClient,
  inShow,
  isConversation,
  MOVABLE_POST_KINDS,
  summaryRow,
} from "@/lib/message-visibility";
import { SHOW_KEYS, SHOW_LABELS, type ShowKey } from "@/lib/admin-tabs";
import { threadEvents, threadItems } from "@/lib/thread-events";
import { projectPeople } from "@/lib/project-people";
import { clientFirst, partnerFirst, threadSubject } from "@/lib/email/thread-mail";
import { triageSteer } from "@/lib/triage";
import { fromPartner, isCurrent, replyTarget } from "@/lib/ai/project-context";
import { addressOf, logAddress } from "@/lib/email/inbound";

export const metadata: Metadata = {
  title: "Project · Admin",
  robots: { index: false, follow: false },
};

type TabKey = (typeof PROJECT_TABS)[number]["key"];

export default async function AdminProjectDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  // ?tab= picks the tab (the Overview without one). ?compose=<template id>
  // opens Compose, on the Messages tab, on a template: the assessment, the
  // next step and the links hand off this way. A link's "Tell the client"
  // adds &doc=<entry id>, which only tells one hand-off from the next. No
  // client detail rides in the address: the inquiry reply is steered from the
  // saved assessment. ?show= filters the Messages tab's thread (SHOW_KEYS);
  // none, or one that isn't a key, shows it all.
  searchParams: Promise<{ compose?: string; doc?: string; tab?: string; show?: string }>;
}) {
  if (!(await getAdminSession())) redirect("/admin");
  const { id } = await params;
  const { compose, doc, tab: tabParam, show: showParam } = await searchParams;
  const tab: TabKey =
    PROJECT_TABS.find((t) => t.key && t.key === tabParam)?.key ?? (compose ? "messages" : "");
  const record = await getClientFull(id);
  // Siblings (same person), offered as bundle-link choices.
  const siblings = record?.email
    ? await listClientProjectsByEmailFull(record.email)
    : [];

  // Absolute origin for links inside prefilled emails (the client opens them
  // outside the app), and the fill context for the compose templates.
  const origin = (await requestOrigin()) ?? "";
  // Two token sets: the keyed one for an email to the couple alone, and the
  // unkeyed one Compose fills from while anyone is in Cc.
  const [emailContext, unkeyedContext] = record
    ? await Promise.all([emailTokens(record, origin), emailTokens(record, origin, { keyed: false })])
    : [{}, {}];
  // What sending each template would do to this project today, for Compose to
  // say before sending and to name the hold a proposal starts.
  const today = studioToday();
  const service = record?.serviceType ? await getAnyService(record.serviceType) : undefined;
  const sendPlans: Record<string, SendEffectsPlan> = record
    ? Object.fromEntries(
        EMAIL_TEMPLATES.map((t) => [
          t.id,
          planSendEffects(t, record, { today, holdDays: service?.holdDays }),
        ]),
      )
    : {};
  const runningHold = record ? heldUntil(record, undefined, today) : undefined;
  // The saved AI results, and whether each was made from what the project
  // holds now (the inquiry it assessed, the answers it briefed).
  const savedTriage = record?.aiResults?.triage;
  const triageCurrent = isCurrent(savedTriage, record?.inquiryMessage);
  const savedBrief = record?.aiResults?.["shoot-brief"];
  const briefCurrent = isCurrent(savedBrief, record?.questionnaireSnapshot);
  const ai = aiEnabled();
  // The thread in full, with what was written as HTML, its light read
  // (listThreadRows) for the conversation's subject, which Compose sends
  // under, read as a send reads it, and the studio's own addresses, which
  // the thread's To and Cc lines name as "You".
  const [messages, replyToken, thread, settings] = record
    ? await Promise.all([
        listProjectMessages(record.id, { html: true }),
        ensureReplyToken(record.id),
        listThreadRows(record.id),
        getSiteSettings(),
      ])
    : [[], null, null, null];
  const studio = settings ? studioAddresses(settings) : [];
  // Which links on the thread and in the plan are the site's own, named by
  // their words with no host beside them, as the portal names them: this
  // project's links, on SITE_URL's host or this request's, and the Studio's
  // links Compose fills in.
  const siteWords = record
    ? siteLinkWords(
        record,
        origin ? [origin] : [],
        settings ? studioLinks(settings, record.serviceType, emailContext.sampleGalleryUrl) : [],
      )
    : undefined;
  // The plan summary's editor starts from the plan the portal draws: its
  // HTML while that still matches its text, else the text with each address
  // a named link, the same call the portal makes.
  const planSummaryHtml = record
    ? (planHtmlOf(record.planSummaryHtml, record.planSummary) ??
      serializeRich(textNodes(record.planSummary, { words: siteWords })))
    : "";
  const filingAddress = replyToken ? logAddress(replyToken) : undefined;
  // On the Messages tab, the projects a message can move to, read only when
  // the thread has a row that can move: first those of this project's client
  // and partner and of the thread's portal and inquiry writers, then the
  // newest others. Move stays hidden when the read fails.
  let moveTargets: MoveTarget[] | undefined;
  if (record && tab === "messages" && messages.some(canMove)) {
    const writers = messages
      .filter((m) => m.direction === "in" && MOVABLE_POST_KINDS.includes(m.kind))
      .map((m) => addressOf(m.fromAddr ?? ""));
    try {
      moveTargets = await listMoveTargets(
        [record.email ?? "", record.partnerEmail ?? "", ...writers].filter(Boolean),
        record.id,
      );
    } catch (err) {
      Sentry.captureException(err, { tags: { route: "admin/projects/[id]", stage: "move-targets" }, level: "warning" });
    }
  }
  // The project's people (the client, the partner, the Cc list and the
  // second photographers), for the thread's names and buttons, Compose and
  // the people card. The conversation as the board counts it: when each side
  // last wrote, when the couple's newest held email came (as
  // client_last_contact reads it), and the templates that have gone out (one
  // whose email bounced or failed doesn't count).
  const people = projectPeople(record ?? {});
  const first = clientFirst(people.client);
  const conversation = messages.filter((m) => isConversation(m, people));
  const lastInAt = conversation.filter((m) => m.direction === "in").at(-1)?.sentAt;
  const lastOutAt = conversation.filter((m) => m.direction === "out").at(-1)?.sentAt;
  const held = messages.filter((m) => heldFromClient(m, people)).at(-1);
  const lastHeldAt = held?.sentAt;
  // Who of the couple sent it, when it was the partner, named as the drafter
  // names a held reply: the next step's detail says so.
  const heldFrom = held && people.partner && fromPartner(held, people) ? partnerFirst(people.partner) : undefined;
  const sent = sentTemplates(messages.map(sentEmail), record?.statusHistory);
  const hasQuestionnaire = !!record?.serviceType && !!getQuestionnaire(record.serviceType);
  const currentSubject = thread ? threadSubject(thread.rows, thread.people) : undefined;
  // When the page was drawn, for the Release button's 30 days. A server
  // component renders once per request, so this is stable for the page.
  // eslint-disable-next-line react-hooks/purity
  const drawnAt = Date.now();
  // The Messages tab's thread, read oldest first as above and drawn newest
  // first (threadItems): the messages under the ?show= filter, with the
  // project's events under All only. Each filter's count is over every
  // message, and the filters overlap, so a row can count under two. Reply
  // goes on the message a reply answers, whatever the filter.
  const show = SHOW_KEYS.find((k) => k === showParam);
  const shows = (key: ShowKey) => (m: ClientMessage) => inShow(m, key, people, drawnAt, record?.id ?? "");
  const items = record
    ? threadItems(show ? messages.filter(shows(show)) : messages, show ? [] : threadEvents(record, "owner"))
    : [];
  const counts = Object.fromEntries(
    SHOW_KEYS.map((key) => [key, messages.filter(shows(key)).length]),
  ) as Record<ShowKey, number>;
  const replyId = replyTarget(messages, people)?.id;
  // The saved thread summary, read against the rows it reads now: how many
  // are newer than it, and whether one it covered has gone. It makes itself
  // after the page draws when there's none and AI is set up.
  const savedSummary = record?.aiResults?.["thread-summary"];
  const readable = messages.filter((m) => summaryRow(m, people));
  const summary = summaryStatus(savedSummary, readable.map((m) => m.id));
  const autoRun = shouldAutoRun({ aiEnabled: ai, saved: savedSummary, readable: readable.length });
  const next = record
    ? ownerNextStep(
        { ...record, lastInAt, lastOutAt, lastHeldAt, heldFrom },
        { today, sent, questionnaire: hasQuestionnaire, turnaroundDays: service?.turnaroundDays },
      )
    : undefined;
  // Render the stored questionnaire JSON as readable grouped answers (falls
  // back to the raw snapshot only when it can't be parsed), each uploaded file
  // linked through the file route.
  const answerGroups = record?.questionnaireSnapshot
    ? buildAnswerGroups(record.serviceType, record.questionnaireSnapshot, { projectId: record.id })
    : null;
  // Answers held for review, read the same way with the questionnaire they
  // answer, and their plan PDF, both opened through the file route (the
  // studio's alone). Their time goes back exactly as read, for Accept and
  // Discard to claim the set by.
  const heldService = record?.questionnairePendingService || undefined;
  const heldPdf = record?.questionnairePendingPdf;
  const heldAnswers: HeldSet | undefined = record?.questionnairePendingAt
    ? {
        at: record.questionnairePendingAt,
        when: formatHumanDate(record.questionnairePendingAt, { timeZone: STUDIO_TIME_ZONE }),
        groups: buildAnswerGroups(heldService, record.questionnairePending ?? "", { projectId: record.id }),
        snapshot: record.questionnairePending ?? "",
        ...(heldService && heldService !== record.serviceType ? { otherService: serviceTitle(heldService) } : {}),
        ...(heldPdf ? { pdf: { name: heldPdfName(heldService), href: fileHref(record.id, heldPdf) } } : {}),
      }
    : undefined;

  // A link to send the client so their questionnaire/inquiry attaches to THIS
  // project, prefilled with what's known. Service known → its questionnaire;
  // undecided → the inquiry (which sets the service on submit). A service with
  // no questionnaire has neither.
  const links = record ? projectLinks(record, origin, { formKey: formKey(record.id) }) : null;
  const completionUrl = links?.questionnaireUrl ?? links?.inquireUrl;
  // The link a Compose template would carry for each kind that has a template:
  // the entries that offer "Tell the client".
  const announceIds = record
    ? DOCUMENT_TYPES.filter((t) => t.template)
        .map((t) => projectLink(record, t.value)?.id)
        .filter((id): id is string => !!id)
    : [];

  const page = record ? `/admin/projects/${record.id}` : "";
  // Each hand-off opens Compose afresh; the same address opens the same one.
  // With none ("|", NO_HANDOFF), it shows the email being written, as does a
  // hand-off to the template that email was started on (compose-draft.ts).
  const composeKey = `${compose ?? ""}|${doc ?? ""}`;
  // What the thread's filter links keep of the address: the tab (when the
  // address names it) and the hand-off, so Compose stays as it is.
  const showKeep: ShowQuery = { tab: tabParam ? tab : undefined, compose, doc };
  const venue = record?.locations?.[0]?.label || record?.locations?.[0]?.address;
  const facts = record
    ? [
        service?.title ?? serviceTitle(record.serviceType),
        formatEventDate(record.eventDate),
        venue,
        guestCountLabel(record.guestCount),
        record.paymentMethod ? `Pays by ${paymentMethodLabel(record.paymentMethod)}` : undefined,
        contactLine(lastInAt, lastOutAt, today) ?? undefined,
      ].filter(Boolean)
    : [];

  return (
    <section className="max-w-7xl mx-auto px-6 lg:px-10 py-20">
      <SubNav items={ADMIN_TABS} logoutAction="/admin/logout" />
      <Link
        href="/admin/projects"
        className="mt-6 inline-block text-xs uppercase tracking-[0.2em] text-muted hover:text-foreground"
      >
        ← All projects
      </Link>

      {!record || !next ? (
        <div className="mt-8 p-8 border border-dashed border-border rounded-lg text-muted">
          That project couldn&rsquo;t be found.
        </div>
      ) : (
        <>
          {/* ---- Header: who, the facts, where it stands, what's next ---- */}
          <div className="mt-4">
            <h1 className="font-serif text-4xl">{projectDisplayName(record)}</h1>
            {(record.clientName || record.email || record.phone) && (
              <p className="mt-1 text-sm text-muted">
                {[record.clientName, record.email, record.phone].filter(Boolean).join(" · ")}
              </p>
            )}
            {facts.length > 0 && <p className="mt-2 text-sm">{facts.join(" · ")}</p>}
          </div>

          <div className="mt-6">
            <StageTracker project={record} />
          </div>

          <div className="mt-6 grid lg:grid-cols-[1.7fr_1fr] gap-6 items-start">
            <NextStepStrip projectId={record.id} step={next} />
            <Panel className="space-y-4">
              <StatusControl
                projectId={record.id}
                status={record.status}
                clears={!!record.followUpAt || !!record.holdUntil}
              />
              <FollowUpEditor
                projectId={record.id}
                at={record.followUpAt}
                note={record.followUpNote}
                today={today}
              />
              <div className="flex flex-wrap gap-3">
                <ComposeLink href={`${page}?tab=messages#compose`} className={buttonClass("ghost", "sm")}>
                  Write email
                </ComposeLink>
                <Button href={`${page}/client`} variant="ghost" size="sm">
                  View as client
                </Button>
              </div>
            </Panel>
          </div>

          <div className="mt-8">
            <SubNav
              label="Project"
              items={PROJECT_TABS.map((t) => ({ label: t.label, href: t.key ? `${page}?tab=${t.key}` : page }))}
              activeHref={tab ? `${page}?tab=${tab}` : page}
            />
          </div>

          {tab === "" && (
            <ProjectOverview
              record={record}
              ai={ai}
              sent={sent}
              questionnaire={hasQuestionnaire}
              holdUntil={runningHold?.until}
              triage={{ saved: savedTriage, current: triageCurrent }}
              brief={{ saved: savedBrief, current: briefCurrent }}
              answerGroups={answerGroups}
              held={heldAnswers}
            />
          )}

          {tab === "call" && <CallTab record={record} messages={messages} ai={ai} />}

          {/* The rail's cards come before and after the thread's column, and
              nothing reorders them, so a narrow screen reads the summary,
              Compose, the thread, then the filing address, and the tab order
              is what's seen. */}
          {tab === "messages" && (
            <div className="mt-8 grid lg:grid-cols-[1.7fr_1fr] lg:grid-rows-[auto_1fr] gap-x-12 gap-y-10 items-start">
              <div className="min-w-0 lg:col-start-2 lg:row-start-1">
                <ThreadSummary
                  projectId={record.id}
                  saved={savedSummary}
                  newer={summary.newer}
                  changed={summary.changed}
                  autoRun={autoRun}
                  aiEnabled={ai}
                />
              </div>

              <div className="min-w-0 lg:col-start-1 lg:row-start-1 lg:row-span-2">
                <h2 className="font-serif text-2xl">Messages</h2>
                <p className="mt-2 text-sm text-muted">
                  Every email to and from this client, with delivery status.
                  Replies, this client&rsquo;s mail to julian@ and your emails
                  from Gmail as julian@ land here. Only you see the ones from
                  Gmail.
                </p>

                {/* Compose a pipeline email; it prefills from this project. */}
                <div className="mt-6">
                  <ComposeBar key={composeKey} projectId={record.id} initiallyOpen={!!compose}>
                    <p className="mt-2 mb-4 text-sm text-muted">
                      Pick a template for where this client is in the pipeline.
                      It prefills from the project. Edit, then send or copy.
                    </p>
                    {/* Replying to the inquiry: what they wrote, and how it was assessed. */}
                    {compose === "inquiry-reply" && record.inquiryMessage?.trim() && (
                      <Panel className="mb-6 space-y-4">
                        <h4 className="font-serif text-lg">Their inquiry</h4>
                        <p className="text-sm whitespace-pre-line leading-relaxed">{record.inquiryMessage}</p>
                        {savedTriage && (
                          <InquiryTriage
                            projectId={record.id}
                            saved={savedTriage}
                            stale={!triageCurrent}
                            canRun={false}
                            draftLink={false}
                          />
                        )}
                      </Panel>
                    )}
                    <ComposeEmail
                      key={composeKey}
                      handoff={composeKey}
                      initialTemplateId={compose}
                      initialSteer={
                        compose === "inquiry-reply" && savedTriage && triageCurrent
                          ? triageSteer(savedTriage.result)
                          : undefined
                      }
                      projectId={record.id}
                      hasEmail={!!record.email}
                      context={emailContext}
                      unkeyedContext={unkeyedContext}
                      planningCall={
                        settings ? planningCallFor(record.serviceType, settings.calls).kind : undefined
                      }
                      toNames={
                        record.email ? [first, ...(people.partner ? [partnerFirst(people.partner)] : [])] : []
                      }
                      savedCc={people.cc}
                      photographers={people.photographers.map((p) => p.email)}
                      sendPlans={sendPlans}
                      aiEnabled={ai}
                      threadSubject={currentSubject}
                      clientFirst={first}
                    />
                  </ComposeBar>
                </div>

                {messages.length > 0 && (
                  <div className="mt-10">
                    <ThreadFilters page={page} keep={showKeep} show={show} counts={counts} />
                  </div>
                )}
                <div className="mt-6">
                  <MessageThread
                    items={items}
                    replyId={replyId}
                    empty={
                      show ? (
                        <p className="text-sm text-muted">
                          Nothing under {SHOW_LABELS[show]}.{" "}
                          <Link
                            href={showHref(page, showKeep)}
                            scroll={false}
                            className="underline underline-offset-4 hover:text-foreground"
                          >
                            Show all
                          </Link>
                        </p>
                      ) : undefined
                    }
                    viewer="owner"
                    clientLabel={record.clientName || record.email || "Client"}
                    clientEmail={record.email}
                    studio={studio}
                    words={siteWords}
                    owner={{ projectId: record.id, people, now: drawnAt, targets: moveTargets }}
                  />
                </div>
              </div>

              {filingAddress && (
                <div className="min-w-0 lg:col-start-2 lg:row-start-2">
                  <RailCard title="Filing address">
                    <CopyField
                      label="To file an email from your personal Gmail here, forward it or CC it to"
                      value={filingAddress}
                      what="filing address"
                    />
                  </RailCard>
                </div>
              )}
            </div>
          )}

          {tab === "links" && (
            <div className="mt-8 grid lg:grid-cols-[1.7fr_1fr] gap-x-12 gap-y-10 items-start">
              <div id="links" className="min-w-0">
                <h2 className="font-serif text-2xl">Links &amp; files</h2>
                <p className="mt-2 mb-4 text-sm text-muted">
                  What you and the client share on this project. The client
                  sees every entry in their portal. Adding one emails no one.
                </p>
                <AdminProjectLinks
                  projectId={record.id}
                  documents={record.documents ?? []}
                  announceIds={announceIds}
                  storeHost={blobStoreHost()}
                />
              </div>
              {completionUrl && (
                <RailCard title="Client completion link">
                  <p className="mb-3 text-sm text-muted">
                    Send this so the client{" "}
                    {record.serviceType
                      ? "fills the planning questionnaire"
                      : "sends an inquiry that sets the service"}.
                    It attaches to this project, so there is no duplicate.
                  </p>
                  <CopyField
                    label={record.serviceType ? "Open the questionnaire link" : "Open the inquiry link"}
                    value={completionUrl}
                    href={completionUrl}
                    what={record.serviceType ? "questionnaire link" : "inquiry link"}
                  />
                </RailCard>
              )}
            </div>
          )}

          {tab === "details" && (
            <div className="mt-8 grid lg:grid-cols-[1.7fr_1fr] gap-x-12 gap-y-10 items-start">
              <div className="min-w-0">
                <AdminProjectEditForm
                  id={record.id}
                  aiEnabled={ai}
                  namePlaceholder={autoProjectName(record)}
                  initial={{
                    projectName: record.projectName,
                    clientName: record.clientName,
                    email: record.email,
                    phone: record.phone,
                    partnerName: record.partnerName,
                    serviceType: record.serviceType,
                    package: record.package,
                    eventDate: record.eventDate,
                    guestCount: record.guestCount,
                    budget: record.budget,
                    paymentMethod: record.paymentMethod,
                    locations: record.locations,
                  }}
                  planSummaryHtml={planSummaryHtml}
                />
              </div>

              <aside className="min-w-0 space-y-8">
                <RailCard title="Activity">
                  <ActivityLog projectId={record.id} history={record.statusHistory ?? []} />
                </RailCard>

                <RailCard title="About this project">
                  <div className="divide-y divide-border">
                    <Detail label="Source" value={sourceLabel(record.source)} className="py-2" />
                    <Detail
                      label="Referral"
                      value={record.referral ? formatReferral(record.referral, undefined) : undefined}
                      className="py-2"
                    />
                    {record.secondaryDates && record.secondaryDates.length > 0 && (
                      <Detail
                        label="Other dates"
                        value={formatOtherDates(record.secondaryDates)}
                        className="py-2"
                        preLine
                      />
                    )}
                    <Detail label="Created" value={formatStamp(record.createdAt)} className="py-2" />
                    <Detail label="Last updated" value={formatStamp(record.updatedAt)} className="py-2" />
                  </div>
                </RailCard>

                {siblings.length >= 2 && (
                  <RailCard title="Bundle">
                    <p className="mb-3 text-sm text-muted">
                      Link related projects (e.g. wedding + engagement) so they show
                      grouped in the portal and here.
                    </p>
                    <PortalBundles
                      endpoint="/api/admin/bundle"
                      projects={siblings.map((s) => ({
                        id: s.id,
                        title: projectDisplayName(s),
                        bundleLabel: s.bundleLabel,
                      }))}
                    />
                  </RailCard>
                )}

                <RailCard title="Who gets the emails">
                  <AdminPeople
                    projectId={record.id}
                    clientFirst={first}
                    partnerEmail={record.partnerEmail}
                    partnerName={record.partnerName}
                    ccEmails={record.ccEmails ?? []}
                  />
                </RailCard>

                <RailCard title="Second photographer access">
                  <p className="mb-4 text-sm text-muted">
                    Grant a second photographer read-only portal access to this
                    project: details, dates, the timeline and shared files, and
                    the planning answers about the shoot. Never the budget, the
                    package they chose, how they&rsquo;re paying, or the proposal,
                    contract and invoices. Per project; remove anytime.
                  </p>
                  <AdminCollaborators
                    projectId={record.id}
                    collaborators={record.collaborators ?? []}
                  />
                </RailCard>

                <RailCard title="Danger zone" tone="danger">
                  <p className="mb-4 text-sm text-muted">
                    Permanently remove this project, its record and the files
                    stored with it. This can&rsquo;t be undone.
                  </p>
                  <DeleteProjectButton
                    projectId={record.id}
                    projectName={projectDisplayName(record)}
                  />
                </RailCard>
              </aside>
            </div>
          )}
        </>
      )}
    </section>
  );
}
