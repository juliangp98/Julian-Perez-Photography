// What a client's portal page shows, worked out for the places that draw it:
// a project's page, for the client or the partner (or a second photographer);
// a booking's page, one section per session the person owns; and the
// owner's "View as client" of either, which reads as the client. Settings,
// the origin, the portfolios and the studio's addresses are read once a page
// (portalContext); each project's own parts (sessionViewProps) are worked
// out from them. The record is the client-safe projection (or a second
// photographer's narrower one); the stage tracker's facts come from
// listStageFacts, which lets only those facts out of the owner-side columns.
// The couple's thread is read with the project's people from the thread's
// own read of the project (getThreadProject), which holds the Cc list the
// portal's projection never carries; the list is used only to choose and
// label the rows, on the server. On a booking each session's thread is read
// the same way and the rows merged (bookingThreadItems), each session's
// answers to a people notice judged against the notices of every session
// with its pair of addresses. Which links in the thread and the plan are the
// site's own (siteLinkWords) is worked out here too, from the record, the
// Studio's links and the request's origin, as the owner's page does.
// Server-only.

import "server-only";
import { headers } from "next/headers";
import {
  listStageFacts,
  type ClientRecordSafe,
  type MatchedBy,
  type OwnedProject,
  type PortalViewer,
  type PortalViewerRole,
} from "@/lib/clients";
import {
  getThreadProject,
  listProjectMessages,
  listSentEmails,
  listThreadRowsOf,
  type ClientMessage,
} from "@/lib/messages";
import { CLIENT_VISIBLE, peopleNotices, type PeopleNotices } from "@/lib/message-visibility";
import { projectPeople, type ProjectPeople } from "@/lib/project-people";
import { studioAddresses } from "@/lib/email/email-helpers";
import { shootStage, type StageProject } from "@/lib/client-status";
import { getAnyService, getSiteSettings, getVisiblePortfolios } from "@/lib/content";
import { heldUntil } from "@/lib/email/send-effects";
import { studioToday } from "@/lib/field-format";
import { planningCallFor, projectLinks, siteLinkWords, studioLinks } from "@/lib/project-links";
import { sampleGalleryFor } from "@/lib/services-data";
import { formKey } from "@/lib/form-key";
import { clientNextStep, sentTemplates, type SentEmail } from "@/lib/next-step";
import { aiEnabled } from "@/lib/ai/ai";
import type { PaymentMethod } from "@/lib/labels";
import { bookingDay, reviewSession, sameBooking, sessionOpen, type BookingRow, type SentBySession } from "@/lib/bookings";
import { sessionName, sessionNames } from "@/lib/project-name";
import { mergedThreadItems, threadEvents, type ThreadItem } from "@/lib/thread-events";

// The stage facts for the projects a person is shown in the portal, the
// project page's, the booking page's and the dashboard's: a client's read
// with the emails sent on their projects (whether the date is still being
// reserved), a second photographer's narrowed to the shoot (shootStage).
// Every project gets an entry: one the store didn't return reads from its
// own status, narrowed the same way for a second photographer. `sends`, when
// the caller has read the owned projects' emails already, saves reading them
// again.
export async function portalStageFacts(
  projects: { id: string; viewerRole: PortalViewerRole; status?: string }[],
  sends?: ReadonlyMap<string, SentEmail[]>,
): Promise<Map<string, StageProject>> {
  const owned = projects.filter((p) => p.viewerRole === "owner").map((p) => p.id);
  const facts = await listStageFacts(
    projects.map((p) => p.id),
    sends ?? (await listSentEmails(owned)),
  );
  for (const p of projects) {
    const f = facts.get(p.id) ?? { status: p.status };
    facts.set(p.id, p.viewerRole === "owner" ? f : shootStage(f));
  }
  return facts;
}

// The couple's thread on a project: its people as the thread reads them (the
// client, the partner, the Cc list and the second photographers), or, when
// that read finds no project, the record's own (the client and the partner,
// with no Cc list), and the rows the reader may see. An answer to a people
// notice stays out of the other one's view (listProjectMessages): the notices
// are `notices` when given (a booking's, bookingNotices), else the project's
// own.
async function coupleThread(
  record: ClientRecordSafe,
  as: PortalViewer["as"],
  notices?: PeopleNotices,
): Promise<{ people: ProjectPeople; messages: ClientMessage[] }> {
  const people = projectPeople((await getThreadProject(record.id)) ?? record);
  const messages = await listProjectMessages(record.id, {
    clientView: { people, viewer: as, ...(notices ? { notices } : {}) },
    html: true,
  });
  return { people, messages };
}

// The people notices each of a booking's sessions reads its answers against
// (peopleNotices), by session id: those sent on any of the sessions with its
// pair of addresses (sameBooking), from the rows the couple may see, so an
// answer on one session to a notice sent on another stays out of the other
// one's view too. One read of the sessions' rows. Empty with fewer than two
// sessions: one alone reads its own rows' notices, as a one-off does.
async function bookingNotices(records: readonly ClientRecordSafe[]): Promise<Map<string, PeopleNotices>> {
  if (records.length < 2) return new Map();
  const rows = (await listThreadRowsOf(records.map((r) => r.id))).filter((r) => CLIENT_VISIBLE.includes(r.status));
  return new Map(
    records.map((record) => {
      const pair = new Set(sameBooking(record, records).map((s) => s.id));
      return [record.id, peopleNotices(rows.filter((r) => !!r.projectId && pair.has(r.projectId)))];
    }),
  );
}

// The address a page was asked for at ("https://host"), for the links it
// writes for outside the app and for the site paths it counts as its own
// beside SITE_URL's (siteLinkWords); undefined with no host.
export async function requestOrigin(): Promise<string | undefined> {
  const h = await headers();
  const host = h.get("host");
  return host ? `${h.get("x-forwarded-proto") ?? "https"}://${host}` : undefined;
}

// What every project on a page reads alike, read once a page: the settings,
// the request's origin, the portfolios (for the sample gallery's link), the
// studio's own addresses (studioAddresses, which the thread's To and Cc lines
// read as "Julian") and whether the writing help is on.
export type PortalContext = {
  settings: Awaited<ReturnType<typeof getSiteSettings>>;
  origin?: string;
  portfolios: Awaited<ReturnType<typeof getVisiblePortfolios>>;
  studio: string[];
  aiEnabled: boolean;
};

export async function portalContext(): Promise<PortalContext> {
  const [settings, origin, portfolios] = await Promise.all([getSiteSettings(), requestOrigin(), getVisiblePortfolios()]);
  return { settings, origin, portfolios, studio: studioAddresses(settings), aiEnabled: aiEnabled() };
}

// What a session's booking changes in its view: the booking's id (whose
// page in the portal is the session's portal too, siteLinkWords), whether
// the review is asked on this session (reviewSession; only that session's
// next step links the review page), and, for another session, the name of
// the session the booking looks forward to once this one is done.
export type SessionBooking = { id: string; review: boolean; lookingForwardTo?: string };

// One project's own parts of the view, read by `reader` (none for a second
// photographer): its words, its links with its form key, the date hold, the
// payment line and the client's next step, from the page's context and the
// project's stage facts.
export async function sessionViewProps(
  record: ClientRecordSafe,
  viewerRole: PortalViewerRole,
  reader: PortalViewer | undefined,
  context: PortalContext,
  stage: StageProject,
  booking?: SessionBooking,
) {
  const today = studioToday();
  const { settings } = context;
  const service = record.serviceType ? await getAnyService(record.serviceType) : undefined;
  // In-app links (no origin): the prefilled questionnaire, or the inquiry for
  // a project with no service yet.
  const links = projectLinks(record, "", { formKey: formKey(record.id) });
  // A hold stops showing once the date is being reserved.
  const hold = stage.reserving ? undefined : heldUntil(record, undefined, today);
  const paymentLine = record.paymentMethod
    ? settings.paymentInstructions[record.paymentMethod as PaymentMethod]
    : undefined;
  const lookingForwardTo = booking && !booking.review ? booking.lookingForwardTo : undefined;
  const next =
    viewerRole === "owner"
      ? clientNextStep({ ...record, reserving: stage.reserving, proposalSent: stage.proposalSent }, {
          today,
          holdUntil: hold?.until,
          questionnaireUrl: links.questionnaireUrl,
          discoveryCallUrl: settings.calls.discoveryCall.url,
          planningCall: planningCallFor(record.serviceType, settings.calls),
          // On a booking, the review is asked once, on its review session.
          reviewUrl: booking && !booking.review ? undefined : settings.googleProfileUrl,
          ...(lookingForwardTo ? { lookingForwardTo } : {}),
          galleryLoginUrl: settings.clientGalleryUrl,
          paymentLine,
        })
      : undefined;
  return {
    record,
    viewerRole,
    viewer: reader,
    // The site's own links, drawn by their words with no host beside them.
    words: siteLinkWords(
      record,
      context.origin ? [context.origin] : [],
      studioLinks(settings, record.serviceType, sampleGalleryFor(service, context.portfolios)),
      { booking: booking?.id },
    ),
    stage,
    next,
    holdUntil: hold?.until,
    paymentLine,
    questionnaireUrl: links.questionnaireUrl,
    inquireUrl: links.inquireUrl,
    dayOfContact: settings.contactEmail,
  };
}

// A project's page. `viewer` is who of the couple reads it, as the portal's
// session found them on the project (the owner's View as client passes the
// client). A second photographer has none, and reads no thread. An owner with
// no viewer given reads as the client. The answer carries the viewer, the
// people and the studio's own addresses for the thread's sender names and
// its To and Cc lines.
export async function clientViewProps(record: ClientRecordSafe, viewerRole: PortalViewerRole, viewer?: PortalViewer) {
  const reader: PortalViewer | undefined =
    viewerRole === "owner" ? (viewer ?? { email: record.email ?? "", as: "client" }) : undefined;
  const [context, thread, facts] = await Promise.all([
    portalContext(),
    // A second photographer doesn't see the client's thread.
    reader ? coupleThread(record, reader.as) : Promise.resolve(undefined),
    portalStageFacts([{ id: record.id, viewerRole, status: record.status }]),
  ]);
  const stage = facts.get(record.id) ?? { status: record.status };
  return {
    ...(await sessionViewProps(record, viewerRole, reader, context, stage)),
    people: thread?.people,
    studio: context.studio,
    messages: thread?.messages ?? [],
    aiEnabled: context.aiEnabled,
  };
}

// A booking's thread as one of the couple reads it: each session's rows and
// events (coupleThread, threadEvents), each in the reader's own role on that
// session, against the notices of the sessions with its pair
// (bookingNotices), tagged with the session and, with two or more sessions,
// its name, and merged by time (mergedThreadItems). Also each session's
// people, for naming its rows.
export async function bookingThreadItems(
  sessions: readonly { record: ClientRecordSafe; as: MatchedBy; name?: string }[],
): Promise<{ items: ThreadItem[]; people: Map<string, ProjectPeople> }> {
  const notices = await bookingNotices(sessions.map((s) => s.record));
  const threads = await Promise.all(sessions.map((s) => coupleThread(s.record, s.as, notices.get(s.record.id))));
  const named = sessions.length >= 2;
  return {
    items: mergedThreadItems(
      sessions.map((s, i) => ({
        messages: threads[i].messages,
        events: threadEvents(s.record, s.as),
        projectId: s.record.id,
        ...(named && s.name ? { session: s.name } : {}),
      })),
    ),
    people: new Map(sessions.map((s, i) => [s.record.id, threads[i].people])),
  };
}

// A booking's page, from the sessions one person owns (getBookingSessionsForEmail:
// in session order, each with who they are on it) and the current session's
// id. Each session is drawn in its own row's role, named as the owner's
// pages name it (sessionNames, over the sessions in order). The review
// session is worked out as the owner's next step works it out (reviewSession,
// within the session's own pair), from the emails sent on the sessions
// (sentTemplates, one read) and a review request noted as sent (the day
// listStageFacts gives); a session other than it that's done reads that
// the booking looks forward to the current session while one is still open.
export async function bookingViewProps(
  booking: Pick<BookingRow, "id" | "label" | "createdAt">,
  owned: readonly OwnedProject[],
  currentId?: string,
) {
  const names = sessionNames(owned);
  const nameOf = (s: OwnedProject) => names.get(s.id) ?? sessionName(s);
  // A session's record, and who the person is on it.
  const split = (s: OwnedProject): { record: ClientRecordSafe; viewer: PortalViewer } => {
    const { viewer, ...record } = s;
    return { record, viewer };
  };
  const [context, sends, thread] = await Promise.all([
    portalContext(),
    listSentEmails(owned.map((s) => s.id)),
    bookingThreadItems(owned.map((s) => ({ record: split(s).record, as: s.viewer.as, name: nameOf(s) }))),
  ]);
  const facts = await portalStageFacts(
    owned.map((s) => ({ id: s.id, viewerRole: "owner" as const, status: s.status })),
    sends,
  );
  // The emails sent on each session, plus a review request noted as sent by
  // hand: the log stays on the server (listStageFacts), and only the day it
  // gives comes out, so the review session is the one the owner's page pins.
  const sent: SentBySession = new Map(
    owned.map((s) => {
      const days = sentTemplates(sends.get(s.id) ?? []);
      const asked = facts.get(s.id)?.reviewAskedOn;
      if (asked !== undefined) days.set("review-request", asked);
      return [s.id, days];
    }),
  );
  const day = bookingDay(booking);
  const current = owned.find((s) => s.id === currentId);
  const ahead = current && owned.some((s) => sessionOpen(s.status)) ? nameOf(current) : undefined;
  const sessions = await Promise.all(
    owned.map(async (s) => {
      const { record, viewer } = split(s);
      const review = reviewSession(sameBooking(s, owned), sent, day);
      const view = await sessionViewProps(record, "owner", viewer, context, facts.get(s.id) ?? { status: s.status }, {
        id: booking.id,
        review: review?.id === s.id,
        ...(ahead && current?.id !== s.id ? { lookingForwardTo: ahead } : {}),
      });
      return { ...view, viewer, name: nameOf(s), people: thread.people.get(s.id) };
    }),
  );
  return {
    booking: { id: booking.id, label: booking.label },
    sessions,
    // The session the box files on.
    currentId: current?.id ?? owned.at(-1)?.id,
    items: thread.items,
    studio: context.studio,
    aiEnabled: context.aiEnabled,
  };
}

export type BookingViewProps = Awaited<ReturnType<typeof bookingViewProps>>;
