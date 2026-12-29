import { notFound, redirect } from "next/navigation";
import {
  contactLine,
  eventDay,
  formatDateTime,
  formatEventDate,
  formatHumanDate,
  formatOtherDates,
  formatStamp,
  guestCountLabel,
  STUDIO_TIME_ZONE,
  studioToday,
} from "@/lib/field-format";
import { owes } from "@/lib/deliveries";
import { readDateCheck } from "@/lib/date-check-store";
import { followUpState } from "@/lib/follow-up";
import { apartKey, hiddenByMark, isBooked, isClosed } from "@/lib/project-state";
import { DOCUMENT_TYPES, paymentMethodLabel, sourceLabel, statusTitle } from "@/lib/labels";
import { formatReferral } from "@/lib/referral";
import Link from "next/link";
import type { Metadata } from "next";
import * as Sentry from "@sentry/nextjs";
import { getAdminSession } from "@/lib/auth-cookies";
import {
  getClientFull,
  heldAnswerChoices,
  listBookingMembers,
  listProjectsByPair,
  listSharingNear,
  type ClientRecordFull,
  type MoveTarget,
} from "@/lib/clients";
import {
  bookingAsks,
  bookingContact,
  bookingCovered,
  bookingPair,
  bookingPaper,
  bookingStepContext,
  bookingTodayOn,
  contactOn,
  contractLeaves,
  sameBooking,
  samePair,
} from "@/lib/bookings";
import { endsOneFewer } from "@/lib/booking-money";
import { attachBookings, bookingViewFrom, bookingWithSessions, mailPeopleOf, surpriseFrom } from "@/lib/bookings-store";
import { listBookingMessages, readMoveTargets, subjectOf } from "@/lib/booking-thread";
import { blobStoreHost } from "@/lib/blob";
import AreaPage, { areaTitle } from "@/components/area/AreaPage";
import AreaPart from "@/components/area/AreaPart";
import UnderName from "@/components/area/UnderName";
import SubNav from "@/components/ui/SubNav";
import { PROJECT_TABS } from "@/lib/admin-tabs";
import AdminProjectEditForm from "@/components/admin/AdminProjectEditForm";
import type { AddService } from "@/components/admin/AddSessionForm";
import type { PanelPaper } from "@/components/admin/BookingMoney";
import BookingPanel, { type PanelBooking } from "@/components/admin/BookingPanel";
import SessionSwitcher from "@/components/admin/SessionSwitcher";
import ComposeEmail from "@/components/admin/ComposeEmail";
import ComposeLink from "@/components/admin/ComposeLink";
import ComposeBar from "@/components/admin/ComposeBar";
import InquiryTriage from "@/components/admin/ai/InquiryTriage";
import ThreadSummary from "@/components/admin/ai/ThreadSummary";
import { savedThreadSummary, shouldAutoRun, summaryBooking, summaryStatus } from "@/lib/ai/thread-summary";
import { aiEnabled } from "@/lib/ai/ai";
import { projectDisplayName, autoProjectName, sessionName, sessionNames } from "@/lib/project-name";
import { earliestMade, pricesFor } from "@/lib/price-history";
import { placeShown } from "@/lib/place-name";
import { bundleContract } from "@/lib/bundle-contract";
import { bundleOffer, canStartBundle, type BundleOffer } from "@/lib/bundle-start";
import { bundleFits, bundleNamed, givesAwaySurprise, isOwnPackage } from "@/lib/bundles";
import { buildAnswerGroups } from "@/lib/questionnaire-digest";
import { apartLines, detailsApart } from "@/lib/details-apart";
import { hasQuestionnaire } from "@/lib/questionnaire-rules";
import { emailTokens } from "@/lib/email/email-tokens";
import { EMAIL_TEMPLATES } from "@/lib/email/email-pipeline";
import { paperLinks } from "@/lib/email/money-tokens";
import { emailedDeliveries } from "@/lib/deliveries";
import { heldUntil, planSendEffects, sendEffectsBooking, type SendEffectsPlan } from "@/lib/email/send-effects";
import { getBundles } from "@/lib/bundle-catalog";
import { getAnyService, getPrices, getServices, getSiteSettings, getVisiblePortfolios } from "@/lib/content";
import { studioAddresses } from "@/lib/email/email-helpers";
import { sampleGalleryFor, serviceTitle } from "@/lib/services-data";
import { planningCallFor, projectLink, projectLinks, siteLinkWords, studioLinks } from "@/lib/project-links";
import { requestOrigin } from "@/lib/portal-view";
import { parseRich, planHtmlOf, serializeRich, textNodes, textOf, type SiteWords } from "@/lib/rich-text";
import { heldPdfName, snapshotAnswers } from "@/lib/project-files";
import { fileHref, isStoredFileLink } from "@/lib/uploads";
import { formKey, heldChangesOn } from "@/lib/form-key";
import { ownerNextStep, questionnaireOutstanding, sentTemplates, type NextStepProject } from "@/lib/next-step";
import { prepEmailFor } from "@/lib/what-to-wear";
import { sharingView } from "@/lib/sharing-words";
import DeleteProjectButton from "@/components/admin/DeleteProjectButton";
import AdminCollaborators from "@/components/admin/AdminCollaborators";
import AdminPeople from "@/components/admin/AdminPeople";
import AdminProjectLinks from "@/components/admin/AdminProjectLinks";
import AdminAddOns from "@/components/admin/AdminAddOns";
import ActivityLog from "@/components/admin/ActivityLog";
import CallTab from "@/components/admin/CallTab";
import FollowUpEditor from "@/components/admin/FollowUpEditor";
import NextStepStrip from "@/components/admin/NextStepStrip";
import ProjectOverview, { type LatestMessage } from "@/components/admin/ProjectOverview";
import type { HeldSet } from "@/components/admin/HeldAnswers";
import StatusControl from "@/components/admin/StatusControl";
import StatusLine from "@/components/admin/StatusLine";
import ThisDate from "@/components/admin/ThisDate";
import StageTracker from "@/components/ui/StageTracker";
import CopyField from "@/components/ui/CopyField";
import Button, { buttonClass } from "@/components/ui/Button";
import { Fact, Facts } from "@/components/ui/Facts";
import Panel from "@/components/ui/Panel";
import { textLink } from "@/components/ui/tab-look";
import MessageThread, { ownerSender } from "@/components/messages/MessageThread";
import ThreadFilters, { showHref, type ShowQuery } from "@/components/messages/ThreadFilters";
import { ensureReplyToken, sentEmail, type ClientMessage } from "@/lib/messages";
import {
  canMove,
  conversation,
  heldForLeftOut,
  heldFromClient,
  inShow,
  isConversation,
  messageBody,
  MOVABLE_POST_KINDS,
  snippetOf,
  summaryRow,
} from "@/lib/message-visibility";
import { SHOW_KEYS, SHOW_LABELS, type ShowKey } from "@/lib/admin-tabs";
import {
  asCoupleOf,
  bookingEvents,
  mergedThreadItems,
  threadEvents,
  threadItems,
  type ThreadPart,
} from "@/lib/thread-events";
import { hadPartner, projectPeople } from "@/lib/project-people";
import { clientFirst, partnerFirst } from "@/lib/email/thread-mail";
import { triageSteer } from "@/lib/triage";
import { fromPartner, isCurrent, replyTarget } from "@/lib/ai/project-context";
import { briefHasMaterial } from "@/lib/ai/shoot-brief";
import { projectPlanFiles, projectShootPlan } from "@/lib/shoot-plan-facts";
import { panelFiles } from "@/lib/shoot-plan-files";
import { shootPlanFilename } from "@/lib/shoot-plan-pages";
import { addressOf, logAddress } from "@/lib/email/inbound";
import { STUDIO_UNREAD } from "@/lib/studio-unread";

export const metadata: Metadata = {
  title: "Project · Admin",
  robots: { index: false, follow: false },
};

type TabKey = (typeof PROJECT_TABS)[number]["key"];

const ROUTE = "admin/projects/[id]";

// The two columns every tab stands in, the wider at the left. Under the large
// breakpoint they're one, in the page's own order.
const COLUMNS = "mt-7 grid items-start gap-x-14 gap-y-9 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]";

// As much of the latest message as four lines can hold.
const LATEST_CHARS = 420;

// The services the project's form lists: every one, and the project's own by its
// title when Studio no longer has it.
const listedServices = (services: AddService[], own?: string): AddService[] =>
  !own || services.some((s) => s.slug === own)
    ? services
    : [...services, { slug: own, title: serviceTitle(own) ?? own, packages: [] }];

export default async function AdminProjectDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  // ?tab= picks the tab (the Overview without one). ?compose=<template id>
  // opens Compose, on the Messages tab, on a template: the assessment, the
  // next step and the links hand off this way. A link's "Tell the client"
  // adds &doc=<entry id>, which only tells one hand-off from the next. A
  // payment's reminder adds &pay=<id>, the invoice's or the booking's
  // payment the emails then name while it's unpaid (emailTokens). No client
  // detail rides in the address: the inquiry reply is steered from the saved
  // assessment. ?show= filters the Messages tab's thread (SHOW_KEYS);
  // none, or one that isn't a key, shows it all.
  searchParams: Promise<{ compose?: string; doc?: string; pay?: string; tab?: string; show?: string }>;
}) {
  if (!(await getAdminSession())) redirect("/admin");
  const { id } = await params;
  const { compose, doc, pay: payParam, tab: tabParam, show: showParam } = await searchParams;
  const pay = typeof payParam === "string" && payParam ? payParam : undefined;
  const tab: TabKey =
    PROJECT_TABS.find((t) => t.key && t.key === tabParam)?.key ?? (compose ? "messages" : "");
  const record = await getClientFull(id);
  if (!record) notFound();
  // The booking it's a session of: its row and every session in session order.
  // None for a one-off.
  const known = record.bundleId ? await bookingWithSessions(record, ROUTE) : null;

  // Absolute origin for links inside prefilled emails (the client opens them
  // outside the app), and the fill context for the compose templates.
  const origin = (await requestOrigin()) ?? "";
  // The thread in full, with what was written as HTML and when each row was
  // made: on a booking's session, every session's rows whose pair is this
  // one's, each judged by its own session's people (listBookingMessages); on a
  // one-off, its own. It's the page's one read of them: what each session was
  // sent and the conversation's subject are worked out from it. Then the
  // studio's own addresses, which the thread's To and Cc lines name as "You",
  // the portfolios, for the sample gallery's link, and who else is on the
  // project's date (readDateCheck, which never throws): one check for the
  // header, the Call tab, the emails and the next step.
  const [read, replyToken, settings, portfolios, date] = await Promise.all([
    listBookingMessages(record, { html: true, made: true, route: ROUTE, known }),
    ensureReplyToken(record.id),
    getSiteSettings(),
    getVisiblePortfolios(),
    readDateCheck(record, ROUTE),
  ]);
  const { messages } = read;
  // The booking with what each session has been sent, and, from it, what the
  // next step and the checklist read of it, and the sessions' names as the
  // switcher and the panel give them.
  const view = known && (await bookingViewFrom(known, read));
  const step = view ? bookingStepContext(record, view) : undefined;
  const names = view ? sessionNames(view.sessions) : new Map<string, string>();
  const nameOf = (s: ClientRecordFull) => names.get(s.id) ?? sessionName(s);
  // This session's own rows, and the templates that have gone out on it (one
  // whose email bounced or failed doesn't count), which the templates below
  // are filled by and the next step reads.
  const own = messages.filter((m) => m.projectId === record.id);
  const ownSent = sentTemplates(own.map(sentEmail), record.statusHistory);
  // Whether it's a surprise, and one a partner it has or had must not learn of.
  const isSurprise = await surpriseFrom(record, known, ROUTE);
  const surprise = hadPartner(record) && isSurprise;
  const today = studioToday();
  const hasForm = !!record.serviceType && hasQuestionnaire(record.serviceType);
  // Studio couldn't be read, so any price below is the code's: said where one
  // is shown to be sent, and none is offered to copy.
  const oldPrices = !!(await getPrices()).unread;
  // The project's service, at the prices the project began under.
  const catalogService = record.serviceType ? await getAnyService(record.serviceType) : undefined;
  const service = catalogService && pricesFor(catalogService, record.createdAt);
  const runningHold = heldUntil(record, undefined, today);
  // The saved assessment, and whether it was made from the inquiry the project
  // holds now.
  const savedTriage = record.aiResults?.triage;
  const triageCurrent = isCurrent(savedTriage, record.inquiryMessage);
  const ai = aiEnabled();
  // The sessions the thread holds: this one, then, on a booking, the others
  // it read, in session order.
  const threadIds = [
    record.id,
    ...(view?.sessions.map((s) => s.id) ?? []).filter((id) => id !== record.id && read.sessions.includes(id)),
    ...read.sessions.filter((id) => id !== record.id && !view?.sessions.some((s) => s.id === id)),
  ];
  const sessionOf = new Map<string, ClientRecordFull>(view?.sessions.map((s) => [s.id, s]) ?? []);
  sessionOf.set(record.id, record);
  const studio = studioAddresses(settings);
  // Which links on the thread and in the plan are the site's own, named by
  // their words with no host beside them, as the portal names them: this
  // project's links (and its booking's page, contract and invoices), on
  // SITE_URL's host or this request's, and the Studio's links Compose fills in.
  const bookingWords = view ? { booking: view.booking.id, bookingLinks: paperLinks(view) } : {};
  const siteWords = siteLinkWords(
    record,
    origin ? [origin] : [],
    studioLinks(settings, record.serviceType, sampleGalleryFor(catalogService, portfolios)),
    bookingWords,
  );
  // On a booking's thread, each session's own links read by their words, as
  // its own page names them (with its service's sample gallery).
  const sessionWords = new Map<string, SiteWords>([[record.id, siteWords]]);
  if (view && tab === "messages" && threadIds.length > 1) {
    const others = threadIds.slice(1).flatMap((id) => sessionOf.get(id) ?? []);
    const services = await Promise.all(others.map((s) => (s.serviceType ? getAnyService(s.serviceType) : undefined)));
    others.forEach((s, i) =>
      sessionWords.set(
        s.id,
        siteLinkWords(
          s,
          origin ? [origin] : [],
          studioLinks(settings, s.serviceType, sampleGalleryFor(services[i], portfolios)),
          bookingWords,
        ),
      ),
    );
  }
  // The plan summary's editor starts from the plan the portal draws: its
  // HTML while that still matches its text, else the text with each address
  // a named link, the same call the portal makes.
  const savedPlan = planHtmlOf(record.planSummaryHtml, record.planSummary);
  const planNodes = savedPlan ? parseRich(savedPlan) : textNodes(record.planSummary, { words: siteWords });
  const planSummaryHtml = savedPlan ?? serializeRich(planNodes);
  const filingAddress = replyToken ? logAddress(replyToken) : undefined;
  // On the Messages tab, the projects a message can move to, read only when
  // the thread has a row that can move: first those of this project's client
  // and partner and of the thread's portal and inquiry writers, then the
  // newest others, each with the booking it's a session of. This project is
  // among them: each row leaves out its own session (MessageThread). Move
  // stays hidden when the read fails.
  let moveTargets: MoveTarget[] | undefined;
  if (tab === "messages" && messages.some(canMove)) {
    const writers = messages
      .filter((m) => m.direction === "in" && MOVABLE_POST_KINDS.includes(m.kind))
      .map((m) => addressOf(m.fromAddr ?? ""));
    try {
      moveTargets = await readMoveTargets(
        [record.email ?? "", record.partnerEmail ?? "", ...writers].filter(Boolean),
        { route: ROUTE },
      );
    } catch (err) {
      Sentry.captureException(err, { tags: { route: ROUTE, stage: "move-targets" }, level: "warning" });
    }
  }
  // The project's people (the client, the partner, the Cc list and the
  // second photographers), for the thread's names and buttons, Compose and
  // the people card, and each row's own session's people (on a one-off,
  // this project's for every row). The conversation as the board counts it,
  // per session (each row by its session's people): when each side last
  // wrote. This session's own rows alone give when the couple's newest held
  // email came (as client_last_contact reads it), since held mail stays on
  // its session.
  const people = projectPeople(record);
  // Who an email can reach: the same, without the partner of a surprise,
  // whom Compose, Release and the people card then say is left out.
  const reach = await mailPeopleOf(record.id, people, ROUTE, { surprise });
  const partnerLeftOut = !!people.partner && !reach.partner;
  // On a booking whose sessions name the couple both ways round, the person
  // left out of one session is the client on another and can see it there.
  const surpriseSeen = !!view && givesAwaySurprise(view.sessions, view.booking.money?.packageName, today);
  const { rowPeople } = read;
  const first = clientFirst(people.client);
  const lastContact = (sessionId: string) => {
    const conversation = messages.filter((m) => m.projectId === sessionId && isConversation(m, rowPeople));
    return {
      lastInAt: conversation.filter((m) => m.direction === "in").at(-1)?.sentAt,
      lastOutAt: conversation.filter((m) => m.direction === "out").at(-1)?.sentAt,
    };
  };
  const { lastInAt, lastOutAt } = lastContact(record.id);
  const held = own.filter((m) => heldFromClient(m, people)).at(-1);
  const lastHeldAt = held?.sentAt;
  // On a booking, its last contact across the sessions the thread reads, as
  // the board works it out from the view's values (bookingContact, with the
  // marks of each session), as this session reads it: the newest either side
  // wrote, and the session that holds the answer, which the next step,
  // Today's reply row and Reply open. With it, as the board has it too,
  // whether the booking's contract stands in for this session's own
  // (bookingTodayOn).
  let contact: NextStepProject["booking"];
  if (view) {
    const members = view.sessions.filter((s) => threadIds.includes(s.id)).map((s) => sessionOf.get(s.id) ?? s);
    const across = members.some((s) => s.id === record.id)
      ? bookingContact(
        members.map((s) => ({
          id: s.id,
          status: s.status,
          statusHistory: s.statusHistory,
          todayDismissed: s.todayDismissed,
          ...lastContact(s.id),
        })),
        today,
      )
      : undefined;
    if (across) {
      contact = {
        ...contactOn(record.id, across, names.get(across.holderId) ?? ""),
        ...bookingTodayOn(view.booking, view.sessions, today).get(record.id),
      };
    }
  }
  const last = contact ?? { lastInAt, lastOutAt };
  // The project as its rules read it, with when each side last wrote.
  const standing = { ...record, lastInAt, lastOutAt, ...(contact ? { booking: contact } : {}) };
  // Whether the header may say who else is on the date: on an open project
  // whose day hasn't passed. This project's own running hold is named beside
  // them, since its portal shows it, but not once the date is theirs.
  const showsDate = !isClosed(record.status) && eventDay(record.eventDate) >= today;
  const theirHold = !isBooked(standing) ? runningHold?.until : undefined;
  // Who of the couple sent it, when it was the partner, named as the drafter
  // names a held reply: the next step's detail says so.
  const heldFrom = held && people.partner && fromPartner(held, people) ? partnerFirst(people.partner) : undefined;
  const heldLeftOut = heldForLeftOut(held?.statusDetail);
  // On a booking the review and referral asks are the booking's (bookingAsks);
  // every other template is this session's own.
  const sent = view ? bookingAsks(record, view) : ownSent;
  // When the page was drawn, for the Release button's 30 days. A server
  // component renders once per request, so this is stable for the page.
  // eslint-disable-next-line react-hooks/purity
  const drawnAt = Date.now();
  // The Messages tab's thread, read oldest first as above and drawn newest
  // first (threadItems): the messages under the ?show= filter, with the
  // events under All only. On a booking's thread, every session's rows and
  // events merged (mergedThreadItems), each keyed by its session and, with
  // two or more sessions, showing the session's name after its time, as
  // the couple's booking page shows them, and the booking's own contract and
  // payments among the events, on no session. Each filter runs across the
  // thread, and its count is over every message; the filters overlap, so a
  // row can count under two. Reply goes on the message a reply answers,
  // whatever the filter.
  const show = SHOW_KEYS.find((k) => k === showParam);
  const shows = (key: ShowKey) => (m: ClientMessage) => inShow(m, key, rowPeople, drawnAt);
  const shown = show ? messages.filter(shows(show)) : messages;
  const parts: ThreadPart[] = threadIds.map((id) => {
    const session = sessionOf.get(id);
    return {
      messages: shown.filter((m) => m.projectId === id),
      events: show || !session ? [] : threadEvents(asCoupleOf(session, record), "owner"),
      projectId: id,
      ...(session ? { session: nameOf(session) } : {}),
    };
  });
  const ofBooking = show ? [] : bookingEvents(view?.booking.money, "owner");
  const items =
    parts.length > 1
      ? mergedThreadItems([...parts, { messages: [], events: ofBooking }])
      : threadItems(shown, show ? [] : [...threadEvents(record, "owner"), ...ofBooking]);
  const counts = Object.fromEntries(
    SHOW_KEYS.map((key) => [key, messages.filter(shows(key)).length]),
  ) as Record<ShowKey, number>;
  const replyId = replyTarget(messages, rowPeople)?.id;
  // The saved thread summary, read against the rows it reads now: how many
  // are newer than it, and whether one it covered has gone (on a booking,
  // or the sessions it read changed). On a booking's session it's the
  // booking's, never the session's own from before it, unless the session
  // reads alone (summaryBooking). It makes itself after the page draws when
  // there's none and AI is set up.
  const summaryView = summaryBooking(view, threadIds);
  const savedSummary = savedThreadSummary(record, summaryView?.booking);
  const readable = messages.filter((m) => summaryRow(m, rowPeople));
  const summary = summaryStatus(
    savedSummary,
    readable.map((m) => m.id),
    summaryView ? threadIds : undefined,
  );
  const autoRun = shouldAutoRun({ aiEnabled: ai, saved: savedSummary, readable: readable.length });
  // What Compose alone needs, worked out on its tab. Two token sets: the keyed
  // one for an email to the couple alone, and the unkeyed one it fills from
  // while anyone is in Cc. On a booking, both read its own contract, payments
  // and terms. What sending each template would do to this project today, for it
  // to say before sending and to name the hold a quote starts, which none does
  // on a date someone else has: a delivery's email counts the deliveries
  // emailed before it, and no follow-up waits for a questionnaire that isn't
  // still to come. On a booking, an anniversary is planned from the booking's
  // last date, and says which other session's it clears, and the booking
  // welcome says which sessions move with this one. Why there's nobody to
  // remind of the questionnaire, to say beside the reminder: with no service
  // chosen, there may yet be one. And the conversation's subject, which an
  // email goes under.
  const composing = async () => {
    const tokens = { sent: ownSent, booking: view, pay, date, surprise };
    const [context, unkeyedContext] = await Promise.all([
      emailTokens(record, origin, tokens),
      emailTokens(record, origin, { ...tokens, keyed: false }),
    ]);
    const plan = {
      today,
      holdDays: service?.holdDays,
      emailed: emailedDeliveries(ownSent),
      date,
      asksQuestionnaire: questionnaireOutstanding(record, { today, hasQuestionnaire: hasForm }),
      ...(view ? { booking: sendEffectsBooking(record, view) } : {}),
    };
    const sendPlans: Record<string, SendEffectsPlan> = Object.fromEntries(
      EMAIL_TEMPLATES.map((t) => [t.id, planSendEffects(t, record, plan)]),
    );
    const reminderNote = record.questionnaireSnapshot?.trim()
      ? "Their answers are already in."
      : record.serviceType && !hasForm
        ? "This service has no questionnaire."
        : undefined;
    return { context, unkeyedContext, sendPlans, reminderNote, threadSubject: subjectOf(read) };
  };
  const forCompose = tab === "messages" ? await composing() : undefined;
  const next = ownerNextStep(
    { ...standing, lastHeldAt, heldFrom, heldLeftOut },
    {
      today,
      sent,
      questionnaire: hasForm,
      turnaroundDays: service?.turnaroundDays,
      date,
      prep: prepEmailFor(standing, view),
      ...(step ? { booking: step } : {}),
    },
  );
  // Whether they're OK with a journal post, on the Details tab alone, beside
  // what they wrote about it here, on the booking's other sessions and on
  // another project of theirs the same day.
  const sharing =
    tab === "details"
      ? sharingView(
        record,
        await listSharingNear(record, view?.booking.id),
        (r) => names.get(r.id) ?? sessionName(r),
      )
      : undefined;
  // The booking panel's reads, on the Details tab alone: the services a
  // session can be added for; on a booking, the client's other projects (by
  // either address of its pair), each with the booking it's in, for "Add
  // projects" and "Join another booking"; on a one-off, the projects older
  // code grouped it with, which have other people on them, and the bundles it
  // could start. The bundles' prices alone are those of the day the project,
  // or the booking's first session, was made.
  const packagesOf = (list: ClientRecordFull[]) => [
    ...new Set(list.map((s) => s.package?.trim()).filter((p): p is string => !!p)),
  ];
  let panel:
    | {
      services: AddService[];
      addCovered: boolean;
      included: string[];
      booking?: PanelBooking;
      grouped?: { id: string; name: string }[];
      bundles?: BundleOffer;
    }
    | undefined;
  // What the Package list offers after a service's own packages, outside a
  // booking.
  let bundlePackages: { name: string; services: string[] }[] = [];
  const pricedFrom = view ? earliestMade(view.sessions) : record.createdAt;
  if (tab === "details") {
    const [catalog, bundles] = await Promise.all([getServices(), getBundles(pricedFrom)]);
    const services = catalog.map((s) => ({
      slug: s.slug,
      title: s.title,
      packages: s.packages.map((p) => p.name),
    }));
    if (view) {
      const inBooking = new Set(view.sessions.map((s) => s.id));
      const pair = bookingPair(record.email, record.partnerEmail);
      const samePeople = (r: ClientRecordFull) => samePair(bookingPair(r.email, r.partnerEmail), pair);
      const related = await attachBookings(
        (await listProjectsByPair(pair)).filter((r) => !inBooking.has(r.id)),
        ROUTE,
      );
      const others = new Map<string, string>();
      for (const r of related) if (r.booking && samePeople(r)) others.set(r.booking.id, r.booking.label);
      // Whether a session other than `except` holds the package.
      const holds = (pkg: string, except: string) => view.sessions.some((o) => o.id !== except && o.package === pkg);
      const named = (name?: string, email?: string) => [name, email].filter(Boolean).join(" · ");
      // The bundle the booking is for, whose name a session holds until it's
      // swapped or taken out; else any the sessions are, to offer its name.
      const money = view.booking.money;
      const bundle = bundleNamed(money?.packageName);
      const isBundle = (pkg?: string) => !!bundle && bundleNamed(pkg)?.id === bundle.id;
      const fitting = bundle ? [] : bundles.offered.filter((b) => bundleFits(b, view.sessions, money?.packageName));
      const contract = bundleContract({ money, sessions: view.sessions, services: catalog });
      // The booking's own paper, whichever session this page is on, and
      // Julian's contracts and invoices still on the sessions.
      const paper = bookingPaper(null, view);
      const papers = view.sessions.flatMap((s) =>
        (s.documents ?? []).flatMap((d) =>
          d.uploadedBy !== "client" && (d.type === "contract" || d.type === "invoice")
            ? [
              {
                id: d.id,
                projectId: s.id,
                session: nameOf(s),
                type: d.type,
                label: d.label,
                href: fileHref(s.id, d.url),
                stored: isStoredFileLink(d.url),
                dueAt: d.dueAt,
                paidAt: d.paidAt,
              } satisfies PanelPaper,
            ]
            : [],
        ),
      );
      panel = {
        services,
        // A session added now is covered by the sessions with this one's
        // people (bookingCovered over sameBooking).
        addCovered: bookingCovered(null, sameBooking(record, view.sessions), view.sent, view.booking),
        included: packagesOf(view.sessions),
        booking: {
          id: view.booking.id,
          label: view.booking.label,
          notes: view.booking.notes,
          bundled: !!bundle,
          sessions: view.sessions.map((s) => ({
            id: s.id,
            name: nameOf(s),
            date: formatEventDate(s.eventDate) || undefined,
            status: statusTitle(s.status),
            package: s.package || undefined,
            ...(s.includedIn
              ? { includedIn: s.includedIn, includedGone: !holds(s.includedIn, s.id) && !isBundle(s.includedIn) }
              : {}),
            holdsBundle: isBundle(s.package),
            contractLeaves: contractLeaves(s, view),
          })),
          paperwork: {
            money: money ?? { payments: [] },
            // The contract copies what each session costs and includes.
            ...(contract ? { contract: oldPrices ? { line: STUDIO_UNREAD.noContract } : contract } : {}),
            welcomeNext: !!paper?.contract && !paper.confirmed,
            packages: [...new Set([...packagesOf(view.sessions), ...fitting.map((b) => b.name)])],
            method: record.paymentMethod ?? "",
            methods: view.sessions.map((s) => s.paymentMethod ?? ""),
            papers,
          },
          people: {
            client: named(record.clientName, record.email),
            ...(record.partnerEmail ? { partner: named(record.partnerName, record.partnerEmail) } : {}),
            cc: view.sessions
              .filter((s) => s.ccEmails?.length)
              .map((s) => ({ session: nameOf(s), addresses: s.ccEmails ?? [] })),
          },
          candidates: related.map((r) => {
            const why = r.booking ? `In ${r.booking.label}` : samePeople(r) ? undefined : "Different client or partner";
            return { id: r.id, name: projectDisplayName(r), ...(why ? { why } : {}) };
          }),
          others: [...others].map(([id, label]) => ({ id, label })),
        },
      };
    } else {
      // A `bundle_id` no booking names, which other projects hold too.
      const group = record.bundleId
        ? (await listBookingMembers(record.bundleId)).filter((r) => r.id !== record.id)
        : [];
      // The client's projects in no booking, which "Start a bundle" names.
      const theirs = canStartBundle(record)
        ? (
          await attachBookings(await listProjectsByPair(bookingPair(record.email, record.partnerEmail)), ROUTE)
        ).filter((r) => !r.booking)
        : [];
      const offer = bundleOffer(record, bundles, theirs);
      bundlePackages = bundles.offered.map((b) => ({
        name: b.name,
        services: b.services.filter((s) => !isOwnPackage(b, s)),
      }));
      panel = {
        services,
        // On a one-off, the one-off itself is the session that covers one
        // added now (a booked wedding adding its included engagement).
        addCovered: bookingCovered(null, [record], new Map([[record.id, ownSent]])),
        included: packagesOf([record]),
        ...(group.length ? { grouped: group.map((r) => ({ id: r.id, name: projectDisplayName(r) })) } : {}),
        ...(offer ? { bundles: offer } : {}),
      };
    }
  }

  // Render the stored questionnaire JSON as readable grouped answers (falls
  // back to the raw snapshot only when it can't be parsed), each uploaded file
  // linked through the file route.
  const answerGroups = record.questionnaireSnapshot
    ? buildAnswerGroups(record.serviceType, record.questionnaireSnapshot, { projectId: record.id })
    : null;
  // The date and the package, where those answers and the project name
  // different ones, until the two agree, he dismisses it or the project closes.
  const differs =
    record.questionnaireSnapshot && !isClosed(record.status)
      ? detailsApart(snapshotAnswers(record.questionnaireSnapshot), { ...record, session: !!view })
          .map((apart) => ({ key: apartKey(apart), text: apartLines([apart])[0] }))
          .filter(({ key }) => !hiddenByMark(record.todayDismissed?.[key], today))
      : undefined;
  // Answers held for review, read the same way with the questionnaire they
  // answer, and their plan PDF, both opened through the file route (the
  // studio's alone). Their time goes back exactly as read, for Accept and
  // Discard to claim the set by. On a booking's session, Accept may put them
  // on another of its open sessions of their service ("Answers for"). Each
  // project they may go to says which of its details an Accept changes.
  const heldService = record.questionnairePendingService || undefined;
  const heldPdf = record.questionnairePendingPdf;
  const changesOn = record.questionnairePendingAt ? heldChangesOn(record, view) : undefined;
  const heldChoices =
    view && changesOn ? heldAnswerChoices(record, view.sessions, heldService, changesOn) : null;
  const heldAnswers: HeldSet | undefined = record.questionnairePendingAt
    ? {
      at: record.questionnairePendingAt,
      when: formatHumanDate(record.questionnairePendingAt, { timeZone: STUDIO_TIME_ZONE }),
      groups: buildAnswerGroups(heldService, record.questionnairePending ?? "", { projectId: record.id }),
      snapshot: record.questionnairePending ?? "",
      ...(heldService && heldService !== record.serviceType ? { otherService: serviceTitle(heldService) } : {}),
      ...(heldPdf ? { pdf: { name: heldPdfName(heldService), href: fileHref(record.id, heldPdf) } } : {}),
      ...(changesOn ? { changes: changesOn(record) } : {}),
      ...(heldChoices ? { choices: heldChoices } : {}),
    }
    : undefined;

  // A link to send the client so their questionnaire/inquiry attaches to THIS
  // project, prefilled with what's known. Service known → its questionnaire;
  // undecided → the inquiry (which sets the service on submit). A service with
  // no questionnaire has neither.
  const links = projectLinks(record, origin, { formKey: formKey(record.id) });
  const completionUrl = links.questionnaireUrl ?? links.inquireUrl;
  // The link a Compose template would carry for each kind that has a template:
  // the entries that offer "Tell the client".
  const announceIds = DOCUMENT_TYPES.filter((t) => t.template)
    .map((t) => projectLink(record, t.value)?.id)
    .filter((id): id is string => !!id);

  const page = `/admin/projects/${record.id}`;
  // Each hand-off opens Compose afresh; the same address opens the same one.
  // With none ("|", NO_HANDOFF), it shows the email being written, as does a
  // hand-off to the template that email was started on (compose-draft.ts).
  const composeKey = `${compose ?? ""}|${doc ?? ""}${pay ? `|${pay}` : ""}`;
  // What the thread's filter links keep of the address: the tab (when the
  // address names it) and the hand-off, so Compose stays as it is.
  const showKeep: ShowQuery = { tab: tabParam ? tab : undefined, compose, doc, pay };
  const facts = [
    service?.title ?? serviceTitle(record.serviceType),
    formatEventDate(record.eventDate, { weekday: true }),
    placeShown(record.locations?.[0]),
    guestCountLabel(record.guestCount),
    record.includedIn && `Included in ${record.includedIn}`,
    record.paymentMethod && `Pays by ${paymentMethodLabel(record.paymentMethod)}`,
  ];
  const contacts = [record.clientName, record.email, record.phone, contactLine(last.lastInAt, last.lastOutAt, today)];
  const followUp = standing ? followUpState(standing, today) : undefined;
  // The two controls over where it stands: in the Overview's own panel, and
  // behind the line under the tracker on every other tab.
  const standingControls = (
    <div className="space-y-4">
      <StatusControl
        projectId={record.id}
        status={record.status}
        clears={!!record.followUpAt || !!record.holdUntil}
      />
      <FollowUpEditor projectId={record.id} state={followUp} today={today} />
    </div>
  );
  // The newest message of the conversation that isn't the inquiry itself, for
  // the Overview: never one that's held, nor an automatic one (conversation).
  const spoken = tab === "" ? conversation(messages, rowPeople) : [];
  const newest = spoken.at(-1);
  const latest: LatestMessage | undefined =
    newest && newest.bodyText?.trim() !== record.inquiryMessage?.trim()
      ? {
        who: newest.direction === "out" ? "You" : ownerSender(newest, people, record.clientName || "Client"),
        when: [
          formatDateTime(newest.sentAt),
          threadIds.length > 1 && newest.projectId ? names.get(newest.projectId) : undefined,
        ]
          .filter(Boolean)
          .join(" · "),
        text: snippetOf(textOf(messageBody(newest, siteWords).nodes, "words"), LATEST_CHARS),
        reply:
          contact && !contact.holder
            ? `/admin/projects/${contact.holderId}?tab=messages#compose`
            : `${page}?tab=messages#compose`,
        all: `${page}?tab=messages`,
      }
      : undefined;

  // The Details tab's booking part, on every project. Its place among the others
  // goes by whether there's a booking, and its key keeps it as it is meanwhile.
  const booking = panel && (
    <div
      key="booking"
      id="booking"
      className={`lands ${view ? "lg:col-span-2 lg:row-start-3" : "lg:col-start-2 lg:row-start-3"}`}
    >
      <AreaPart title="Booking">
        <BookingPanel
          projectId={record.id}
          projectName={projectDisplayName(record)}
          services={panel.services}
          addCovered={panel.addCovered}
          included={panel.included}
          {...(panel.booking ? { booking: panel.booking } : {})}
          {...(panel.grouped ? { grouped: panel.grouped } : {})}
          {...(panel.bundles ? { bundles: panel.bundles } : {})}
        />
      </AreaPart>
    </div>
  );

  // The Overview's "Before the shoot": what the shoot plan's PDF would leave out
  // if it were made now, and the prep brief, once there's one or something to
  // write one from, with how many messages came after it.
  const savedBrief = record.aiResults?.["shoot-brief"];
  const writesBrief = ai && briefHasMaterial(record);
  const shoot =
    tab === ""
      ? {
          filenames: { full: shootPlanFilename(record.eventDate, true), handed: shootPlanFilename(record.eventDate, false) },
          facts: projectShootPlan(record, view, { full: true, made: new Date(drawnAt), surprise: false }).facts,
          files: {
            his: panelFiles(projectPlanFiles(record, view, true, blobStoreHost())),
            handed: panelFiles(projectPlanFiles(record, view, false, blobStoreHost())),
          },
          ...(savedBrief || writesBrief
            ? {
                brief: {
                  saved: savedBrief,
                  newer: savedBrief ? spoken.filter((m) => Date.parse(m.sentAt) > Date.parse(savedBrief.at)).length : 0,
                  canRun: writesBrief,
                },
              }
            : {}),
        }
      : undefined;

  return (
    <AreaPage back={{ href: "/admin/projects", label: "All projects" }}>
      {/* ---- The top: who, the facts, where it stands, what's next ---- */}
      <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-3">
        <div className="min-w-0 flex-[1_1_24rem]">
          <h1 className={areaTitle}>{projectDisplayName(record)}</h1>
          {view && (
            <div className="mt-1 flex flex-wrap items-center gap-x-6">
              <Link href={`${page}?tab=details#booking`} className={buttonClass("text")}>
                Booking: {view.booking.label}
              </Link>
              <SessionSwitcher
                label={view.booking.label}
                sessions={view.sessions.map((s) => ({ id: s.id, name: nameOf(s), status: statusTitle(s.status) }))}
                currentId={record.id}
                tab={tab || undefined}
              />
            </div>
          )}
          <UnderName parts={facts} strong />
          <UnderName parts={contacts} className="mt-0.5" />
          {showsDate && <ThisDate check={date} heldUntil={theirHold} />}
        </div>
        <div className="flex flex-wrap items-center gap-x-6">
          <Button href={view ? `${page}/client#session-${record.id}` : `${page}/client`} variant="text">
            View as client
          </Button>
          <ComposeLink href={`${page}?tab=messages#compose`} className={buttonClass("main", "sm")}>
            Write email
          </ComposeLink>
        </div>
      </div>

      <div className="mt-5 sm:mt-6.5">
        <StageTracker project={record} />
        {tab !== "" && (
          <StatusLine status={statusTitle(record.status) || "New inquiry"} followUp={followUp} today={today}>
            {standingControls}
          </StatusLine>
        )}
      </div>

      <div className="mt-5">
        <NextStepStrip projectId={record.id} step={next} />
      </div>

      <div className="mt-6.5 sm:mt-8.5">
        <SubNav
          oneRow
          label="Project"
          items={PROJECT_TABS.map((t) => ({ label: t.label, href: t.key ? `${page}?tab=${t.key}` : page }))}
          activeHref={tab ? `${page}?tab=${tab}` : page}
        />
      </div>

      {shoot && (
        <ProjectOverview
          record={record}
          ai={ai}
          sent={sent}
          questionnaire={hasForm}
          holdUntil={runningHold?.until}
          triage={{ saved: savedTriage, current: triageCurrent }}
          shoot={shoot}
          answerGroups={answerGroups}
          held={heldAnswers}
          differs={differs}
          booking={step}
          standing={standingControls}
          latest={latest}
          plan={record.planSummary?.trim() ? planNodes : undefined}
          words={siteWords}
        />
      )}

      {tab === "call" && <CallTab record={record} date={date} messages={own} ai={ai} pricedFrom={pricedFrom} />}

      {/* The right column's two parts come before and after the thread's column,
          and nothing reorders them, so a narrow screen reads the summary,
          Compose, the thread, then the filing address, and the tab order
          is what's seen. */}
      {forCompose && (
        <div className={`${COLUMNS} lg:grid-rows-[auto_1fr]`}>
          <div className="min-w-0 lg:col-start-2 lg:row-start-1">
            <ThreadSummary
              projectId={record.id}
              {...(view ? { bookingId: view.booking.id } : {})}
              saved={savedSummary}
              newer={summary.newer}
              changed={summary.changed}
              autoRun={autoRun}
              aiEnabled={ai}
            />
          </div>

          <div className="min-w-0 lg:col-start-1 lg:row-start-1 lg:row-span-2">
            <AreaPart
              title="Messages"
              note={
                <>
                  Every email to and from this client, with delivery status.
                  Replies, this client&rsquo;s mail to julian@ and your emails
                  from Gmail as julian@ land here. Only you see the ones from
                  Gmail.
                </>
              }
            >
              {/* A pipeline email; it prefills from this project. */}
              <ComposeBar key={composeKey} projectId={record.id} initiallyOpen={!!compose}>
                <p className="mt-1 mb-5 text-[0.9375rem] text-muted">
                  Pick a template for where this client is in the pipeline.
                  It prefills from the project. Edit, then send or copy.
                </p>
                {/* Replying to the inquiry: what they wrote, and how it was assessed. */}
                {compose === "inquiry-reply" && record.inquiryMessage?.trim() && (
                  <div className="mb-5 space-y-4 border-y border-border py-5">
                    <h4 className="text-base font-medium">Their inquiry</h4>
                    <p className="leading-relaxed whitespace-pre-line wrap-anywhere">{record.inquiryMessage}</p>
                    {savedTriage && (
                      <InquiryTriage
                        projectId={record.id}
                        saved={savedTriage}
                        stale={!triageCurrent}
                        canRun={false}
                        draftLink={false}
                      />
                    )}
                  </div>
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
                  booking={!!view}
                  hasEmail={!!record.email}
                  {...forCompose}
                  planningCall={
                    settings ? planningCallFor(record.serviceType, settings.calls).kind : undefined
                  }
                  toNames={
                    record.email ? [first, ...(reach.partner ? [partnerFirst(reach.partner)] : [])] : []
                  }
                  partnerLeftOut={partnerLeftOut}
                  surpriseSeen={surpriseSeen}
                  savedCc={people.cc}
                  photographers={people.photographers.map((p) => p.email)}
                  date={date}
                  oldPrices={oldPrices}
                  aiEnabled={ai}
                  clientFirst={first}
                />
              </ComposeBar>

              {messages.length > 0 && (
                <div className="mt-6">
                  <ThreadFilters page={page} keep={showKeep} show={show} counts={counts} />
                </div>
              )}
              <div className={messages.length > 0 ? "mt-3" : "mt-7"}>
                <MessageThread
                  items={items}
                  replyId={replyId}
                  empty={
                    show ? (
                      <p className="text-muted">
                        Nothing under {SHOW_LABELS[show]}.{" "}
                        <Link href={showHref(page, showKeep)} scroll={false} className={textLink}>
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
                  {...(parts.length > 1 ? { wordsOf: (id: string) => sessionWords.get(id) } : {})}
                  owner={{
                    projectId: record.id,
                    people: rowPeople,
                    partnerLeftOut,
                    now: drawnAt,
                    targets: moveTargets,
                    ...(view ? { bookingId: view.booking.id } : {}),
                    // Reply opens Compose on the session that holds the
                    // answer, when it's another session of the booking.
                    ...(contact && !contact.holder
                      ? { replyHref: `/admin/projects/${contact.holderId}?tab=messages#compose` }
                      : {}),
                  }}
                />
              </div>
            </AreaPart>
          </div>

          {filingAddress && (
            <div className="min-w-0 lg:col-start-2 lg:row-start-2">
              <AreaPart title="Filing address">
                <CopyField
                  label="To file an email from your personal Gmail here, forward it or CC it to"
                  value={filingAddress}
                  what="filing address"
                />
              </AreaPart>
            </div>
          )}
        </div>
      )}

      {tab === "links" && (
        <div className={COLUMNS}>
          <div id="links" className="min-w-0">
            <AreaPart
              title="Files"
              note="What you and the client share on this project. The client sees every entry in their portal. Adding one emails no one."
            >
              <AdminProjectLinks
                projectId={record.id}
                documents={record.documents ?? []}
                announceIds={announceIds}
                owes={owes(record)}
                storeHost={blobStoreHost()}
                {...(view ? { booking: { label: view.booking.label } } : {})}
              />
            </AreaPart>
          </div>
          {completionUrl && (
            <div className="min-w-0">
              <AreaPart title="Client completion link">
                <Panel>
                  <p className="mb-2 text-[0.9375rem] text-muted">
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
                </Panel>
              </AreaPart>
            </div>
          )}
        </div>
      )}

      {/* The form at the left and what else is known of the project at the right.
          A booking comes right after the form in the page's own order, and so on
          a phone, and has the page's width under both on a computer. With none,
          its card is among the others: after the add-ons on a phone, and at the
          end of the column on a computer. The keyboard follows the order on
          screen there, in browsers that know reading-flow. The keys keep what's
          typed in each part when a booking is made or ended here. */}
      {tab === "details" && sharing && (
        <div
          className={`${COLUMNS} lg:[reading-flow:grid-rows] ${view ? "lg:grid-rows-[auto_1fr]" : "lg:grid-rows-[auto_auto_1fr]"} *:min-w-0`}
        >
          {[
            <div key="form" className={`lg:col-start-1 lg:row-start-1 ${view ? "lg:row-span-2" : "lg:row-span-3"}`}>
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
                  includedIn: record.includedIn,
                  eventDate: record.eventDate,
                  guestCount: record.guestCount,
                  budget: record.budget,
                  paymentMethod: record.paymentMethod,
                  locations: record.locations,
                }}
                planSummaryHtml={planSummaryHtml}
                services={listedServices(panel?.services ?? [], record.serviceType)}
                sharing={sharing}
                hasPartner={!!record.partnerEmail}
                {...(view
                  ? {
                    booking: {
                      label: view.booking.label,
                      included: packagesOf(view.sessions.filter((s) => s.id !== record.id)),
                    },
                  }
                  : { bundles: bundlePackages })}
              />
            </div>,

            view && booking,

            <div key="about" className="space-y-9 lg:col-start-2 lg:row-start-1">
              <AreaPart title="Activity">
                <Panel>
                  <ActivityLog projectId={record.id} history={record.statusHistory ?? []} />
                </Panel>
              </AreaPart>

              <AreaPart title="About this project">
                <Panel>
                  <Facts>
                    <Fact label="Source">{sourceLabel(record.source)}</Fact>
                    <Fact label="Referral">{record.referral && formatReferral(record.referral, undefined)}</Fact>
                    <Fact label="Other dates" lines>
                      {!!record.secondaryDates?.length && formatOtherDates(record.secondaryDates)}
                    </Fact>
                    <Fact label="Created">{formatStamp(record.createdAt)}</Fact>
                    <Fact label="Last updated">{formatStamp(record.updatedAt)}</Fact>
                  </Facts>
                </Panel>
              </AreaPart>

              {/* The form to add one stays off paper, so with none there's
                  nothing to print. */}
              <div className={record.addOns?.length ? undefined : "print:hidden"}>
                <AreaPart title="Add-ons">
                  <Panel>
                    {/* One picked from the list is copied with its price, so
                        only Studio's own are offered. */}
                    {oldPrices && <p className="mb-3 text-[0.9375rem] text-muted">{STUDIO_UNREAD.noAddOns}</p>}
                    <AdminAddOns
                      projectId={record.id}
                      addOns={record.addOns ?? []}
                      offered={(oldPrices ? [] : (service?.addOns ?? [])).map((a) => ({
                        name: a.name,
                        price: a.price,
                        priceYear: a.priceYear,
                      }))}
                    />
                  </Panel>
                </AreaPart>
              </div>
            </div>,

            !view && booking,

            <div key="people" className="space-y-9 lg:col-start-2 lg:row-start-2">
              <AreaPart title="Who gets the emails">
                <Panel>
                  <AdminPeople
                    projectId={record.id}
                    clientFirst={first}
                    partnerEmail={record.partnerEmail}
                    partnerName={record.partnerName}
                    ccEmails={record.ccEmails ?? []}
                    surprise={isSurprise}
                    surpriseSeen={surpriseSeen}
                    {...(view ? { booking: { label: view.booking.label } } : {})}
                  />
                </Panel>
              </AreaPart>

              <AreaPart title="Second photographer access">
                <Panel>
                  <p className="mb-4 text-[0.9375rem] text-muted">
                    Grant a second photographer read-only portal access to this
                    project: details, dates, the timeline and shared files, and
                    the planning answers about the shoot. Never the budget, the
                    package and add-ons they chose, how they&rsquo;re paying, or the quote,
                    contract and invoices. Per project; remove anytime.
                  </p>
                  <AdminCollaborators
                    projectId={record.id}
                    collaborators={record.collaborators ?? []}
                  />
                </Panel>
              </AreaPart>
            </div>,

            <div key="danger" className="lg:col-span-2 print:hidden">
              <Panel tone="danger" size="roomy" className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4">
                <div className="min-w-0 grow basis-72">
                  <h2 className="font-serif text-xl leading-snug text-danger">Danger zone</h2>
                  <p className="mt-1 max-w-[44em] text-[0.9375rem] text-muted">
                    Permanently remove this project, its record and the files
                    stored with it. This can&rsquo;t be undone.
                  </p>
                </div>
                <DeleteProjectButton
                  projectId={record.id}
                  projectName={projectDisplayName(record)}
                  {...(view
                    ? {
                      booking: {
                        label: view.booking.label,
                        ends: endsOneFewer(view.sessions.length, view.booking),
                        notes: !!view.booking.notes.trim(),
                        money: view.booking.money,
                      },
                    }
                    : {})}
                />
              </Panel>
            </div>,
          ]}
        </div>
      )}
    </AreaPage>
  );
}
