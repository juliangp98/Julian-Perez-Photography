// What a client's portal page shows, worked out for the places that draw it:
// a project's page, for the client or the partner (or a second photographer);
// a booking's page, one section per session the person owns; and the
// owner's "View as client" of either, which reads as the client. Settings,
// the origin, the portfolios and the studio's addresses are read once a page
// (portalContext); each project's own parts (sessionViewProps) are worked
// out from them. The record is the client-safe projection (or a second
// photographer's narrower one); the stage tracker's facts come from
// listStageFacts, which lets only those facts out of the owner-side columns.
// The mail on the couple's sessions is read once a page (readMail): every row,
// held and failed ones among them, with each project's people from the thread's
// own read of it, which holds the Cc list the portal's projection never
// carries. The emails sent are counted from it, the list chooses and labels the
// rows, and only what one of the couple may read of a session (coupleThread)
// leaves here. On a booking each session's thread is chosen on its own and the
// rows merged (bookingThreadItems), each session's answers to a people notice
// judged against the notices of every session with its pair of addresses. Which
// links in the thread and the plan are the site's own (siteLinkWords) is worked
// out here too, from the record, the Studio's links and the request's origin, as
// the owner's page does.
//
// A booking's own contract, payments and terms are for a reader who owns
// every session of it (ownsEverySession), and for no one else: its page asks
// the store for them only then, a session's step and stage read them only
// then (stageFacts), and what leaves here is the words to draw (Paperwork),
// never the row. The credit's note is never read. For anyone else the page
// reads as if the booking held none.
//
// Server-only.

import "server-only";
import { headers } from "next/headers";
import {
  listStageFacts,
  type ClientRecordSafe,
  type MatchedBy,
  type OwnedProject,
  type PaperOf,
  type StageMoves,
  type PortalViewer,
  type PortalViewerRole,
} from "@/lib/clients";
import {
  coupleRows,
  listMessagesOf,
  listSentEmails,
  listThreadProjects,
  sentEmails,
  type ClientMessage,
  type ThreadProject,
} from "@/lib/messages";
import { CLIENT_VISIBLE, peopleNotices, type PeopleNotices } from "@/lib/message-visibility";
import { projectPeople, type ProjectPeople } from "@/lib/project-people";
import { studioAddresses } from "@/lib/email/email-helpers";
import { shootStage, type StageProject } from "@/lib/client-status";
import { getAnyService, getSiteSettings, getVisiblePortfolios } from "@/lib/content";
import { heldUntil } from "@/lib/email/send-effects";
import { phoneLink, studioToday, type PhoneLink } from "@/lib/field-format";
import {
  bookingLinks,
  planningCallFor,
  projectLinks,
  siteLinkWords,
  studioLinks,
  type StudioLink,
} from "@/lib/project-links";
import { sampleGalleryFor } from "@/lib/services-data";
import { formKey } from "@/lib/form-key";
import {
  clientNextStep,
  clientPaymentsStep,
  paymentsStepAsks,
  sentTemplates,
  type ClientPaper,
  type ClientStep,
  type SentEmail,
} from "@/lib/next-step";
import { aiEnabled } from "@/lib/ai/ai";
import {
  documentLine,
  documentPress,
  invoiceState,
  LINK_WORDS,
  paymentMethodLabel,
  type DocumentPress,
  type PaymentMethod,
} from "@/lib/labels";
import { moneyParts } from "@/lib/booking-money";
import { formatDollars } from "@/lib/money";
import {
  bookingDay,
  bookingPaper,
  reviewSession,
  sameBooking,
  sessionLive,
  sessionOpen,
  sessionUnderway,
  type BookingMoney,
  type BookingPaper,
  type BookingRow,
  type SentBySession,
} from "@/lib/bookings";
import { getBooking, type BookingSessionsForEmail } from "@/lib/bookings-store";
import { sessionName, sessionNames } from "@/lib/project-name";
import { bookingEvents, mergedThreadItems, threadEvents, type ThreadItem } from "@/lib/thread-events";

// Whether a person owns every session of a booking, as its client or its
// partner: who may read its own contract, payments and terms. Fewer owned
// than it holds means a session's people were changed by hand.
export function ownsEverySession({ sessions, total }: BookingSessionsForEmail): boolean {
  return sessions.length > 0 && sessions.length === total;
}

// A booking one person reads in the portal: its row, with its money when it
// was asked for, and the sessions of it they own
// (getBookingSessionsForEmail).
export type ReaderBooking = { booking: BookingRow; owned: BookingSessionsForEmail };

type StageOf = { id: string; viewerRole: PortalViewerRole; status?: string };

// portalStageFacts, with each session's paper beside its facts: the
// booking's own contract and retainer as that session reads them
// (bookingPaper), worked out where the sessions' logs are read
// (listStageFacts' `paperOf`) and kept for the page's steps, as are the
// moves in those logs. A booking whose reader doesn't own every session gives
// neither.
async function stageFacts(
  projects: readonly StageOf[],
  sends: ReadonlyMap<string, SentEmail[]>,
  bookings: readonly ReaderBooking[] = [],
): Promise<{ facts: Map<string, StageProject>; papers: Map<string, BookingPaper>; moves: StageMoves }> {
  const papers = new Map<string, BookingPaper>();
  let log: StageMoves = new Map();
  const bySession = new Map(
    bookings.filter((b) => ownsEverySession(b.owned)).flatMap((b) => b.owned.sessions.map((s) => [s.id, b] as const)),
  );
  const paperOf: PaperOf = (id, sent, moves) => {
    const held = bySession.get(id);
    if (held) log = moves;
    const sessions = held?.owned.sessions.map((s) => ({ ...s, statusHistory: moves.get(s.id) ?? [] })) ?? [];
    const session = sessions.find((s) => s.id === id);
    const paper = held && session ? bookingPaper(session, { booking: held.booking, sessions, sent }) : undefined;
    if (paper) papers.set(id, paper);
    return paper;
  };
  const facts = await listStageFacts(
    projects.map((p) => p.id),
    sends,
    { paperOf },
  );
  for (const p of projects) {
    const f = facts.get(p.id) ?? { status: p.status };
    facts.set(p.id, p.viewerRole === "owner" ? f : shootStage(f));
  }
  return { facts, papers, moves: log };
}

// The stage facts for the projects the dashboard lists, as the project's and the
// booking's pages work them out from their own reads: a client's read with the
// emails sent on their projects (whether the date is still being reserved), a
// second photographer's narrowed to the shoot (shootStage).
// Every project gets an entry: one the store didn't return reads from its
// own status, narrowed the same way for a second photographer. `bookings`
// are the bookings among them with their money, so a session that shares its
// booking's own contract and retainer reads the same stage here as on the
// booking's page.
export async function portalStageFacts(
  projects: readonly StageOf[],
  bookings: readonly ReaderBooking[] = [],
): Promise<Map<string, StageProject>> {
  const owned = projects.filter((p) => p.viewerRole === "owner").map((p) => p.id);
  return (await stageFacts(projects, await listSentEmails(owned), bookings)).facts;
}

// The mail on the couple's sessions as the store holds it, read once a page:
// every row, whoever may see it, and each project as the thread reads it. The
// rows go no further than this file: sentEmails counts the ones that were sent,
// and coupleThread gives the ones a reader may see.
type Mail = { rows: ClientMessage[]; projects: Map<string, ThreadProject> };

async function readMail(records: readonly ClientRecordSafe[]): Promise<Mail> {
  const ids = records.map((r) => r.id);
  const [rows, projects] = await Promise.all([listMessagesOf(ids, { html: true }), listThreadProjects(ids)]);
  return { rows, projects };
}

// The couple's thread on a project: its people as the thread reads them (the
// client, the partner, the Cc list and the second photographers), or, when
// that read found no project, the record's own (the client and the partner,
// with no Cc list), and, of this project's rows, those the reader may see. An
// answer to a people notice stays out of the other one's view (coupleRows): the
// notices are `notices` when given (a booking's, bookingNotices), else the
// project's own.
function coupleThread(
  record: ClientRecordSafe,
  as: PortalViewer["as"],
  { rows, projects }: Mail,
  notices?: PeopleNotices,
): { people: ProjectPeople; messages: ClientMessage[] } {
  const people = projectPeople(projects.get(record.id) ?? record);
  const own = rows.filter((r) => r.projectId === record.id);
  return { people, messages: coupleRows(own, { people, viewer: as, notices }) };
}

// The people notices each of a booking's sessions reads its answers against
// (peopleNotices), by session id: those sent on any of the sessions with its
// pair of addresses (sameBooking), from the rows the couple may see, so an
// answer on one session to a notice sent on another stays out of the other
// one's view too. Empty with fewer than two sessions: one alone reads its own
// rows' notices, as a one-off does.
function bookingNotices(records: readonly ClientRecordSafe[], { rows }: Mail): Map<string, PeopleNotices> {
  if (records.length < 2) return new Map();
  const seen = rows.filter((r) => CLIENT_VISIBLE.includes(r.status));
  return new Map(
    records.map((record) => {
      const pair = new Set(sameBooking(record, records).map((s) => s.id));
      return [record.id, peopleNotices(seen.filter((r) => pair.has(r.projectId)))];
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
// next step links the review page), for another session the name of the
// session the booking looks forward to once this one is done, and, when the
// top of the page shows the booking's own contract and payments, those as
// this session reads them and their links (bookingLinks), which its mail may
// carry.
export type SessionBooking = {
  id: string;
  review: boolean;
  lookingForwardTo?: string;
  paper?: ClientPaper;
  links?: readonly StudioLink[];
};

// Julian's own number for the day (DAY_OF_PHONE), as its own part of the view:
// asked for only while a second photographer's page is built, so no other
// page's view ever holds it. None when it isn't set, or isn't a whole number.
function dayOfPhone(): { dayOfPhone?: PhoneLink } {
  const phone = phoneLink(process.env.DAY_OF_PHONE);
  return phone ? { dayOfPhone: phone } : {};
}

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
  const { reserving, proposalSent, deliveriesEmailed } = stage;
  // A hold stops showing once the date is being reserved.
  const hold = reserving ? undefined : heldUntil(record, undefined, today);
  const paymentLine = record.paymentMethod
    ? settings.paymentInstructions[record.paymentMethod as PaymentMethod]
    : undefined;
  const lookingForwardTo = booking && !booking.review ? booking.lookingForwardTo : undefined;
  const next =
    viewerRole === "owner"
      ? clientNextStep({ ...record, reserving, proposalSent, deliveriesEmailed }, {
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
          ...(booking?.paper ? { paper: booking.paper } : {}),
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
      { booking: booking?.id, bookingLinks: booking?.links },
    ),
    stage,
    next,
    holdUntil: hold?.until,
    paymentLine,
    questionnaireUrl: links.questionnaireUrl,
    inquireUrl: links.inquireUrl,
    dayOfContact: settings.contactEmail,
    ...(viewerRole === "collaborator" ? dayOfPhone() : {}),
  };
}

// One project's own parts, as sessionViewProps works them out.
export type SessionView = Awaited<ReturnType<typeof sessionViewProps>>;

// A project's page. `viewer` is who of the couple reads it, as the portal's
// session found them on the project (the owner's View as client passes the
// client). A second photographer has none, and reads no thread. An owner with
// no viewer given reads as the client. The answer carries the viewer, the
// people and the studio's own addresses for the thread's sender names and
// its To and Cc lines.
export async function clientViewProps(record: ClientRecordSafe, viewerRole: PortalViewerRole, viewer?: PortalViewer) {
  const reader: PortalViewer | undefined =
    viewerRole === "owner" ? (viewer ?? { email: record.email ?? "", as: "client" }) : undefined;
  const [context, mail] = await Promise.all([
    portalContext(),
    // A second photographer doesn't see the client's thread, so none is read.
    reader ? readMail([record]) : undefined,
  ]);
  const thread = reader && mail && coupleThread(record, reader.as, mail);
  const { facts } = await stageFacts([{ id: record.id, viewerRole, status: record.status }], sentEmails(mail?.rows ?? []));
  const stage = facts.get(record.id) ?? { status: record.status };
  return {
    ...(await sessionViewProps(record, viewerRole, reader, context, stage)),
    people: thread?.people,
    studio: context.studio,
    messages: thread?.messages ?? [],
    aiEnabled: context.aiEnabled,
  };
}

export type ProjectViewProps = Awaited<ReturnType<typeof clientViewProps>>;

// A booking's thread as one of the couple reads it, from the page's read of the
// sessions' mail: each session's rows and events (coupleThread, threadEvents),
// each in the reader's own role on that session, against the notices of the
// sessions with its pair (bookingNotices), tagged with the session and, with two
// or more sessions, its name, and merged by time (mergedThreadItems). `money`,
// the booking's own contract and payments, given only for a reader who owns every
// session, adds their events on no session (bookingEvents). Also each session's
// people, for naming its rows.
function bookingThreadItems(
  sessions: readonly { record: ClientRecordSafe; as: MatchedBy; name?: string }[],
  mail: Mail,
  money?: BookingMoney,
): { items: ThreadItem[]; people: Map<string, ProjectPeople> } {
  const notices = bookingNotices(sessions.map((s) => s.record), mail);
  const threads = sessions.map((s) => coupleThread(s.record, s.as, mail, notices.get(s.record.id)));
  const named = sessions.length >= 2;
  return {
    items: mergedThreadItems([
      ...sessions.map((s, i) => ({
        messages: threads[i].messages,
        events: threadEvents(s.record, s.as),
        projectId: s.record.id,
        ...(named && s.name ? { session: s.name } : {}),
      })),
      { messages: [], events: bookingEvents(money, sessions[0]?.as ?? "client") },
    ]),
    people: new Map(sessions.map((s, i) => [s.record.id, threads[i].people])),
  };
}

// The booking's own contract and payments as the top of its page draws them
// (BookingPaperwork): what they ask for next, the facts in the words to show,
// where the contract and each payment opens, and the line on how to pay.
// `payingBy` is there when every session that has a payment method has the
// same one; the sessions' own plans then leave it out.
export type Paperwork = {
  next?: ClientStep;
  // The step wants something of them, so it leads the page.
  asks: boolean;
  packageName?: string;
  total?: string;
  credit?: string;
  payingBy?: string;
  contractHref?: string;
  // The day it was added, where that's known: "Added November 28, 2026".
  contractState?: string;
  // Each payment by its name, with its amount and state ("$980 · Due June 1,
  // 2027") and what pressing it does.
  payments: { id: string; label: string; state: string; press: DocumentPress; href?: string }[];
  // Each session has an invoice of its own too.
  perSession: boolean;
  paymentLine?: string;
};

// The paperwork a booking's page shows a reader who owns every session, or
// none when the booking holds no contract, payment, package, total or credit
// (how it's paid, alone, says nothing to a client). `paper` is the booking's
// contract and retainer as its live sessions read them (the one bookingViewProps
// picks), `moves` the sessions' logs, and `links` the booking's own
// (bookingLinks): the contract opens where its link there does, on the session
// that puts it in too.
function paperworkOf(
  money: BookingMoney | undefined,
  sessions: readonly OwnedProject[],
  paper: BookingPaper | undefined,
  moves: StageMoves,
  links: readonly StudioLink[],
  settings: PortalContext["settings"],
): Paperwork | undefined {
  if (!money || !moneyParts(money).some((part) => part !== "plan")) return undefined;
  const contractHref = links.find((link) => link.words === LINK_WORDS.contract)?.href;
  const methods = [...new Set(sessions.flatMap((s) => s.paymentMethod || []))];
  const method = methods.length === 1 ? methods[0] : undefined;
  const paymentLine = method ? settings.paymentInstructions[method as PaymentMethod] : undefined;
  const sharing = sessions.filter((s) => sessionLive(s.status) && paper?.sharing.includes(s.id));
  const next = clientPaymentsStep(
    {
      statuses: sessions.map((s) => s.status),
      paper,
      sharing: sharing.map((s) => ({ ...s, statusHistory: moves.get(s.id) })),
      contractHref,
      underway: sharing.filter((s) => sessionUnderway(s.status)).length,
      payments: money.payments,
    },
    { today: studioToday(), paymentLine },
  );
  const dollars = (cents?: number) => (cents === undefined ? undefined : formatDollars(cents));
  return {
    next,
    asks: paymentsStepAsks(next, !!paper?.retainer?.paidAt),
    packageName: money.packageName,
    total: dollars(money.totalCents),
    credit: dollars(money.creditCents),
    payingBy: method && paymentMethodLabel(method),
    contractHref,
    // The day is the booking's own link's, so a contract read from a session
    // goes without one.
    contractState: money.contractUrl
      ? documentLine({ type: "contract", label: "Your contract", uploadedAt: money.contractAddedAt }) || undefined
      : undefined,
    payments: money.payments.map((p) => ({
      id: p.id,
      label: p.label,
      press: documentPress({ type: "invoice", paidAt: p.paidAt }),
      state: [dollars(p.amountCents), invoiceState(p)].filter(Boolean).join(" · "),
      href: p.url,
    })),
    perSession: money.plan === "per-session",
    paymentLine,
  };
}

// A booking's page, from the sessions of it one person owns
// (getBookingSessionsForEmail: in session order, each with who they are on
// it, the current session's id and how many the booking holds). A reader who
// owns every one also gets the booking's own contract and payments
// (`paperwork`), which are read here, under `route`, and only then. Each
// session is drawn in its own row's role, named as the owner's pages name it
// (sessionNames, over the sessions in order). The review session is worked
// out as the owner's next step works it out (reviewSession, within the
// session's own pair), from the emails sent on the sessions (sentTemplates)
// and a review request noted as sent (the day listStageFacts
// gives); a session other than it that's done reads that the booking looks
// forward to the current session while one is still open.
export async function bookingViewProps(
  booking: Pick<BookingRow, "id" | "label" | "createdAt">,
  read: BookingSessionsForEmail,
  route: string,
) {
  const { sessions: owned, currentId } = read;
  const names = sessionNames(owned);
  const nameOf = (s: OwnedProject) => names.get(s.id) ?? sessionName(s);
  // A session's record, and who the person is on it.
  const split = (s: OwnedProject): { record: ClientRecordSafe; viewer: PortalViewer } => {
    const { viewer, ...record } = s;
    return { record, viewer };
  };
  const [context, mail, row] = await Promise.all([
    portalContext(),
    readMail(owned),
    ownsEverySession(read) ? getBooking(booking.id, route, { money: "client" }) : null,
  ]);
  const sends = sentEmails(mail.rows);
  const { facts, papers, moves } = await stageFacts(
    owned.map((s) => ({ id: s.id, viewerRole: "owner" as const, status: s.status })),
    sends,
    row ? [{ booking: row, owned: read }] : [],
  );
  const thread = bookingThreadItems(
    owned.map((s) => ({ record: split(s).record, as: s.viewer.as, name: nameOf(s) })),
    mail,
    row?.money,
  );
  // One paper for the top of the page. Sessions with the same people read the
  // same one; where a pair was changed by hand, the one that's confirmed, else
  // the one with the contract, so the top never contradicts that session.
  const live = owned.filter((s) => sessionLive(s.status)).flatMap((s) => papers.get(s.id) ?? []);
  const shared = live.find((p) => p.confirmed) ?? live.find((p) => p.contract) ?? live[0];
  const links = bookingLinks(
    row?.money,
    owned.find((s) => s.id === shared?.holderId),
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
      const paper = papers.get(s.id);
      const view = await sessionViewProps(record, "owner", viewer, context, facts.get(s.id) ?? { status: s.status }, {
        id: booking.id,
        review: review?.id === s.id,
        ...(ahead && current?.id !== s.id ? { lookingForwardTo: ahead } : {}),
        ...(paper ? { paper } : {}),
        links,
      });
      return { ...view, viewer, name: nameOf(s), people: thread.people.get(s.id) };
    }),
  );
  return {
    booking: { id: booking.id, label: booking.label },
    paperwork: paperworkOf(row?.money, owned, shared, moves, links, context.settings),
    sessions,
    // The session the box files on.
    currentId: current?.id ?? owned.at(-1)?.id,
    items: thread.items,
    studio: context.studio,
    aiEnabled: context.aiEnabled,
  };
}

export type BookingViewProps = Awaited<ReturnType<typeof bookingViewProps>>;
