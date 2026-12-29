// Server-only helpers for the private client store (Supabase Postgres).
//
// One row = one PROJECT (a single service engagement); the email is the
// PERSON. A person can have several projects (e.g. engagement + wedding, or
// maternity + newborn), and projects can be the SESSIONS of one BOOKING: each
// session's `bundle_id` is the id of its `bookings` row, and `bundle_label` a
// copy of the booking's name. The bookings table and its SQL functions are
// read and written only by src/lib/bookings-store.ts, which imports this
// module and never the reverse; this module keeps every read of the projects
// themselves, the booking's sessions included (listBookingMembers,
// ownedBookingRows, listProjectsByPair). A `bundle_id` no booking names is a
// one-off. Lead capture matches by email + service so distinct services
// become distinct projects.
//
// PII is reached only through the service-role key — never the browser. Every
// function gates on `isClientsStoreConfigured()` and no-ops when the store
// isn't wired up, so capture + the portal degrade gracefully without env.
//
// Privacy boundary: the safe projection (`safeSelect()`) is what the portal
// lists — it omits `budget`, `status_history` (the activity log, with the
// owner's notes), inquiry context, and meta timestamps, so those never reach a
// client. The statuses in the log (no notes or timestamps) reach portal pages
// only through listStageFacts, with the other stage facts it lists. The
// questionnaire snapshot is held out of the list and layered onto the
// single-project reads: the client's own answers in full, with when they came
// in, and for a second photographer only the answers about the shoot, without
// that time. Portal reads are additionally
// scoped to the signed-in person's email (ownership): a project is theirs when
// they are its client (`email`) or its partner (`partner_email`), each matched
// by its own equality query (ownedRows), never an `.or()` on an address. A
// second photographer reads a narrower projection still
// (`collaboratorSelect()`), and the admin dashboard sees the full row
// (`fullSelect()`), the Cc list included, and when answers held for review
// came; the held answers themselves are read by the owner's one-project read
// (`detailSelect()`) alone. Whether they're OK with a journal post
// (`online_sharing`, with the owner's note) is read there and by
// listSharingNear, the projects whose answers sit beside it, and nowhere else.
// The Cc list never owns a project:
// it is read only by the admin, the thread and the Email Worker's lookup
// (ccProjectsFor), and an array is only ever searched through arrayHas's
// quoted filter.

import "server-only";
import { createHash, randomUUID } from "node:crypto";
import * as Sentry from "@sentry/nextjs";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  CLIENT_STATUS_TERMINAL,
  statusRank,
  type ClientStatus,
  type StageProject,
} from "@/lib/client-status";
import { emailedDeliveries, stageAfter, type DeliveryProject } from "@/lib/deliveries";
import { documentType, documentTypeLabel } from "@/lib/labels";
import { missingColumn, missingFunction } from "@/lib/missing-column";
import { INQUIRY_PLACE } from "@/lib/place-name";
import { shootAnswers } from "@/lib/questionnaire-digest";
import { DRAFTS_KEPT, type AiResults, type SavedAiKind, type SavedAiResult } from "@/lib/ai-results";
import type { CallKind, CallNotes, ProjectCalls } from "@/lib/calls";
import {
  STUDIO_TIME_ZONE,
  dayWritten,
  eventDay,
  formatEventDate,
  formatHumanDate,
  normalizeEmail,
  studioToday,
} from "@/lib/field-format";
import type { OnlineSharing } from "@/lib/sharing";
import type { SharingRow } from "@/lib/sharing-words";
import { sentTemplates, stillReserving, type SentEmail } from "@/lib/next-step";
import { hadPartner, pgTextArray, rankOwned } from "@/lib/project-people";
import { plainAddress } from "@/lib/email/inbound";
import { clientFirst } from "@/lib/email/thread-mail";
import { planPdfFor } from "@/lib/plan-pdfs";
import { answersWithin, collaboratorDocuments, heldPdfName, sameAnswers, snapshotAnswers } from "@/lib/project-files";
import { projectDisplayName, sessionName, sessionNames, type NameableRecord } from "@/lib/project-name";
import { holdKey, isBooked, isClosed } from "@/lib/project-state";
import { apartLines, detailsApart, type DetailApart } from "@/lib/details-apart";
import {
  differingAnswers,
  isBlankAnswer,
  kindsOf,
  leftOfHeld,
  mergeAnswers,
  onlyAdds,
  type AnswerChange,
  type Answers,
  type Merged,
  type Sent,
} from "@/lib/questionnaire-merge";
import type { Questionnaire } from "@/lib/questionnaires";
import {
  answerTarget,
  holdTarget,
  openLead,
  sameBooking,
  sessionOpen,
  sessionOrder,
  type BookingPaper,
  type SentBySession,
} from "@/lib/bookings";
import {
  bundleHasService,
  bundleNamed,
  isOwnPackage,
  namesSurprise,
  type BundleDefinition,
  type SurpriseSession,
} from "@/lib/bundles";
import { isRecordId } from "@/lib/record-id";
import { shootPassed } from "@/lib/shoot-passed";
import type { ProjectAddOn } from "@/lib/add-ons";
import type { ServiceSlug } from "@/lib/types";
import { SERVED_PREFIXES, canonicalFileUrl, isProjectFile, normalFileUrl } from "@/lib/uploads";

const TABLE = "client_records";

const url = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

let cached: SupabaseClient | null = null;
// Shared with the other store modules (messages.ts, settings.ts).
export function db(): SupabaseClient {
  if (!cached) {
    cached = createClient(url as string, serviceKey as string, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return cached;
}

export function isClientsStoreConfigured(): boolean {
  return (
    typeof url === "string" &&
    url.length > 0 &&
    typeof serviceKey === "string" &&
    serviceKey.length > 0
  );
}

// Lightweight liveness query for the keep-alive cron. A `head: true` count
// touches Postgres without transferring any rows — the cheapest real database
// hit, enough to reset Supabase's free-tier idle timer (projects auto-pause
// after ~7 days without activity). Returns the row count; throws on error so
// the caller can surface it to Sentry rather than silently no-op.
export async function pingClientsStore(): Promise<number> {
  const { count, error } = await db()
    .from(TABLE)
    .select("id", { count: "exact", head: true });
  if (error) throw error;
  return count ?? 0;
}

// One link or file on a project. `type` is a value from DOCUMENT_TYPES
// (src/lib/labels.ts). Every entry carries an id, which is how it is removed or
// changed; `dueAt` and `paidAt` (calendar dates) are used by invoices.
export type ClientDocumentEntry = {
  id?: string;
  label: string;
  type?: string;
  url: string;
  uploadedBy?: "julian" | "client";
  // Which of the couple uploaded it, beside uploadedBy "client". uploadedBy
  // keeps its two values because the reads that take anything not "client"
  // as Julian's would otherwise change. Absent on uploads from before it was
  // stored.
  uploadedAs?: "client" | "partner";
  uploadedAt?: string;
  dueAt?: string;
  paidAt?: string;
};
export type ClientLocationEntry = {
  label?: string;
  address?: string;
  notes?: string;
};
export type ClientDateEntry = { label?: string; date?: string };
// A second photographer (or other helper) granted per-project READ access to
// the portal. Stored as a JSONB array on the row; the parallel
// `collaborator_emails text[]` (normalized, GIN-indexed) is what the reverse
// "which projects can this email see" lookups filter on.
export type CollaboratorEntry = {
  email: string;
  name?: string;
  addedAt?: string;
};

// Portal-safe shape — what `getClientById` returns and the portal renders.
export type ClientRecordSafe = {
  id: string;
  clientName?: string;
  email?: string;
  phone?: string;
  partnerName?: string;
  // The partner's address (normalized), who reads, writes and signs in as the
  // client does. Absent before the people columns exist.
  partnerEmail?: string;
  status?: ClientStatus;
  serviceType?: string;
  package?: string;
  eventDate?: string;
  secondaryDates?: ClientDateEntry[];
  locations?: ClientLocationEntry[];
  guestCount?: number;
  planSummary?: string;
  // The plan summary as written in the editor (cleaned HTML), shown only
  // while its text is `planSummary` (planHtmlOf in src/lib/rich-text.ts).
  // Selected ONLY by the client's own project read and one project's page,
  // never in the list projection or by a second photographer.
  planSummaryHtml?: string;
  documents?: ClientDocumentEntry[];
  // The id of the booking the project is a session of, and a copy of its
  // name. A project is in a booking only while a `bookings` row has this id
  // (bookingOf, getBooking in src/lib/bookings-store.ts); otherwise it's a
  // one-off, whatever these hold. A second photographer reads neither.
  bundleId?: string;
  bundleLabel?: string;
  // On a booking's session, the package of another session that includes
  // it ("Included in <package>"), named as written. Never in `package`, which
  // stays the session's own. Read by the owner and the client's one-project
  // reads, never in the list projection or by a second photographer.
  includedIn?: string;
  // What was agreed on beside the package, each with its price in words. Read
  // by the owner and the client's one-project reads, never in the list
  // projection or by a second photographer.
  addOns?: ProjectAddOn[];
  projectName?: string;
  // How the client will pay (a PAYMENT_METHODS value). Shown to the client,
  // not to a second photographer.
  paymentMethod?: string;
  // The day a held date opens again (`yyyy-MM-dd`), while a quote is out.
  // Shown to the client, not to a second photographer.
  holdUntil?: string;
  // The questionnaire answers (JSON keyed by field id). Selected ONLY by the
  // single-project reads, never in the list projection: the client's own in
  // full (getProjectForEmail), so they can review and resubmit them, and for a
  // second photographer the answers about the shoot (getProjectForViewer, via
  // shootAnswers).
  questionnaireSnapshot?: string;
  // When the current answers came in (ISO): for an accepted held set, when it
  // was held. Read by the client's own project read and the owner's page,
  // never in the list projection; a second photographer never reads it.
  // Absent on projects answered before it was stored.
  questionnaireAt?: string;
};

// Column projections. Columns are aliased snake_case → camelCase.
//
// What any portal viewer may read: the client, or a second photographer with
// read access. budget / status_history (the activity log, with the owner's
// notes) / inquiry_message / referral / source / created_at / updated_at are
// deliberately NOT selected — this is the privacy boundary, enforced at the
// query.
const VIEWER_SELECT_BASE =
  "id, clientName:client_name, email, phone, partnerName:partner_name, status, serviceType:service_type, eventDate:event_date, secondaryDates:secondary_dates, locations, guestCount:guest_count, planSummary:plan_summary, documents";
// What the client also reads about their own booking. A second photographer
// gets none of it.
const CLIENT_SELECT_EXTRA = ", package";
// Admin-only columns, layered onto the safe projection for the full read.
const FULL_SELECT_EXTRA =
  ", budget, source, questionnaireSnapshot:questionnaire_snapshot, inquiryMessage:inquiry_message, referral, statusHistory:status_history, createdAt:created_at, updatedAt:updated_at";

// Schema-drift guard. A deploy can land before a migration's columns are added
// to the table; the first read that asks for them then fails with PostgREST's
// undefined-column error (SQLSTATE 42703). Rather than surface a 500 on every
// portal + admin page, the reader notes their absence once, drops that group of
// columns for the rest of the process, and retries — so everything keeps working
// (minus those fields) until the migration is applied (a restart re-enables
// them). Each migration's columns are a group of their own, so one missing group
// never takes an established one down with it. Writes aren't covered: a write to
// a missing column fails, so a migration is applied before the code that writes.
// The one exception is the plan summary's HTML, which a Details save leaves out
// when its column is missing (updateClientAdmin).
// A caller's own optional columns (messages.ts's thread people) are a flag of
// the same kind, passed to the reads that select them.
export type ColumnFlag = { present: boolean; match: RegExp };
type ColumnGroup = ColumnFlag & { select: string };
// The booking a project is a session of (its id and a copy of its name). A
// second photographer's projection leaves it out.
const bundleGroup: ColumnGroup = {
  present: true,
  select: ", bundleId:bundle_id, bundleLabel:bundle_label",
  match: /\b(bundle_id|bundle_label)\b/,
};
// The project's own name.
const projectNameGroup: ColumnGroup = {
  present: true,
  select: ", projectName:project_name",
  match: /\bproject_name\b/,
};
// The package of another session that includes this one: the owner's reads
// and the client's one-project read, never the list or a second
// photographer's.
const includedGroup: ColumnGroup = {
  present: true,
  select: ", includedIn:included_in",
  match: /\bincluded_in\b/,
};
// The project's add-ons with their prices: the owner's reads and the
// client's one-project read, never the list or a second photographer's.
const addOnsGroup: ColumnGroup = {
  present: true,
  select: ", addOns:add_ons",
  match: /\badd_ons\b/,
};
// How the client will pay and the date hold: what the client sees of their
// booking terms.
const termsGroup: ColumnGroup = {
  present: true,
  select: ", paymentMethod:payment_method, holdUntil:hold_until",
  match: /payment_method|hold_until/,
};
// Second-photographer access (collaborators jsonb + collaborator_emails text[]).
const collaboratorGroup: ColumnGroup = {
  present: true,
  select: ", collaborators",
  match: /collaborator/,
};
// The owner's next follow-up on a project, and the Today rows handled or
// snoozed on it.
const followUpGroup: ColumnGroup = {
  present: true,
  select: ", followUpAt:follow_up_at, followUpNote:follow_up_note",
  match: /follow_up/,
};
const todayGroup: ColumnGroup = {
  present: true,
  select: ", todayDismissed:today_dismissed",
  match: /today_dismissed/,
};
// What the AI tools saved: read for one project's page only.
const aiGroup: ColumnGroup = {
  present: true,
  select: ", aiResults:ai_results",
  match: /ai_results/,
};
// Notes from calls with the client: read for one project's page only.
const callsGroup: ColumnGroup = {
  present: true,
  select: ", calls",
  match: /\bcalls\b/,
};
// The people beside the client: the partner's address, in the client's
// projection and the admin's, and the Cc list, in the admin's alone (never a
// portal viewer's). The ownership filter's partner query, the forms' by-id
// reads, the Cc lookup and the people writes read the same flag.
const peopleGroup: ColumnGroup = {
  present: true,
  select: ", partnerEmail:partner_email",
  match: /\b(partner_email|cc_emails)\b/,
};
const CC_SELECT = ", ccEmails:cc_emails";
// The email to julian@ a project was started from: read for one project's
// page and a booking's sessions, where it names the founding row
// (projectPeople's foundingKey).
const sourceMailGroup: ColumnGroup = {
  present: true,
  select: ", sourceMailId:source_mail_id",
  match: /\bsource_mail_id\b/,
};
// Questionnaire answers held for the owner's review (Accept or Discard), which
// the studio alone reads: when they came, wherever the owner's projects are
// listed (Today's review row), and the answers themselves, the questionnaire
// they answer and their plan PDF, for one project's page only. The four
// columns arrive in one SQL block, so any one missing turns both groups off.
const PENDING_COLUMNS = /\bquestionnaire_pending/;
const pendingAtGroup: ColumnGroup = {
  present: true,
  select: ", questionnairePendingAt:questionnaire_pending_at",
  match: PENDING_COLUMNS,
};
const pendingGroup: ColumnGroup = {
  present: true,
  select:
    ", questionnairePending:questionnaire_pending, questionnairePendingService:questionnaire_pending_service, questionnairePendingPdf:questionnaire_pending_pdf",
  match: PENDING_COLUMNS,
};
// When the current questionnaire answers came in: read by the client's own
// project read and one project's page. Matched on its own name, so the
// pending columns being missing never turns it off.
const questionnaireAtGroup: ColumnGroup = {
  present: true,
  select: ", questionnaireAt:questionnaire_at",
  match: /\bquestionnaire_at\b/,
};
// The plan summary's HTML: read by the client's own project read and one
// project's page only. Saving the plan writes it, so a write that finds it
// missing goes again without it (updateClientAdmin).
const planHtmlGroup: ColumnGroup = {
  present: true,
  select: ", planSummaryHtml:plan_summary_html",
  match: /\bplan_summary_html\b/,
};
// Whether they're OK with a journal post about it, as the owner noted it
// (src/lib/sharing.ts): read for one project's page, and off the projects
// that bear on it (listSharingNear), alone. No list, portal read or second
// photographer's projection may ask for it.
const sharingGroup: ColumnGroup = {
  present: true,
  select: ", onlineSharing:online_sharing",
  match: /\bonline_sharing\b/,
};
const COLUMN_GROUPS = [
  bundleGroup,
  projectNameGroup,
  includedGroup,
  addOnsGroup,
  termsGroup,
  collaboratorGroup,
  followUpGroup,
  todayGroup,
  aiGroup,
  callsGroup,
  peopleGroup,
  sourceMailGroup,
  pendingAtGroup,
  pendingGroup,
  questionnaireAtGroup,
  planHtmlGroup,
  sharingGroup,
];
const cols = (group: ColumnGroup) => (group.present ? group.select : "");

// Whether the people columns (partner_email, cc_emails) are there to read
// and write. Off once a read or write found them missing, for the rest of
// the process: the people's own route then answers that the SQL comes first.
export function peopleColumnsPresent(): boolean {
  return peopleGroup.present;
}

type DbResult = { data: unknown; error: { code?: string; message?: string } | null };

// Match a group's own columns specifically so an unrelated schema error is
// never swallowed by the fallback.
function isMissing(group: ColumnFlag, error: DbResult["error"]): boolean {
  return !!error && error.code === "42703" && group.match.test(error.message ?? "");
}

// The client's own projects, as the portal lists them.
function safeSelect(): string {
  return (
    VIEWER_SELECT_BASE +
    CLIENT_SELECT_EXTRA +
    cols(bundleGroup) +
    cols(projectNameGroup) +
    cols(termsGroup) +
    cols(peopleGroup)
  );
}
function fullSelect(): string {
  return (
    safeSelect() +
    cols(includedGroup) +
    cols(addOnsGroup) +
    FULL_SELECT_EXTRA +
    cols(collaboratorGroup) +
    cols(followUpGroup) +
    cols(todayGroup) +
    (peopleGroup.present ? CC_SELECT : "") +
    cols(pendingAtGroup)
  );
}
// One project's full read, with what the AI tools saved, the call notes, the
// email it was started from, any answers held for review, when the current
// answers came in, the plan summary's HTML and the answer about sharing.
function detailSelect(): string {
  return (
    fullSelect() +
    cols(aiGroup) +
    cols(callsGroup) +
    cols(sourceMailGroup) +
    cols(pendingGroup) +
    cols(questionnaireAtGroup) +
    cols(planHtmlGroup) +
    cols(sharingGroup)
  );
}
// The single-project owner read — the safe projection plus the questionnaire
// snapshot, so a signed-in client can review (and resubmit) their own answers,
// when those answers came in, the plan summary's HTML, the package that
// includes a booking's session, and the project's add-ons. Owner-gated by
// id + email at the call site; never used for the list.
function projectForOwnerSelect(): string {
  return (
    safeSelect() +
    cols(includedGroup) +
    cols(addOnsGroup) +
    ", questionnaireSnapshot:questionnaire_snapshot" +
    cols(questionnaireAtGroup) +
    cols(planHtmlGroup)
  );
}
// A second photographer's read: no package, add-ons or payment terms, and
// nothing of a booking (its id, its name or what it includes). The documents
// column is narrowed afterwards to the kinds they may see
// (collaboratorDocuments), since it is one JSON array.
function collaboratorSelect(): string {
  return VIEWER_SELECT_BASE + cols(projectNameGroup);
}

// Run a projected read; on a missing-column error from any group (or from a
// caller's own `extra` flags, which its projection reads), remember it and
// retry once with the reduced projection. A read built before another read
// noticed retries too, so two reads running together both recover.
async function readWithOptionalColumns(
  projection: () => string,
  build: (select: string) => PromiseLike<DbResult>,
  extra: readonly ColumnFlag[] = [],
): Promise<DbResult> {
  const res = await build(projection());
  let retry = false;
  for (const group of [...COLUMN_GROUPS, ...extra]) {
    if (isMissing(group, res.error)) {
      group.present = false;
      retry = true;
    }
  }
  return retry ? build(projection()) : res;
}

// ── Who owns a project ──
//
// A person owns a project as its client (`email`) or its partner
// (`partner_email`). Each is its own equality query, so an address is always
// sent as a value and never read as filter syntax. The Cc list never owns a
// project.

export type MatchedBy = "client" | "partner";
export type Owned<T> = T & { matchedBy: MatchedBy };
type OwnerColumn = "email" | "partner_email";

// Who a portal viewer is on a project they own: their address and whether
// they're its client or its partner. The same address can be the client on
// one project and the partner on another; each is read in its own role.
export type PortalViewer = { email: string; as: MatchedBy };

const rowsOf = <T>(data: unknown): T[] => (Array.isArray(data) ? (data as T[]) : data ? [data as T] : []);

// Which of these projects are a surprise their partner must not learn of:
// the booking store's to say (surprisesAmong in src/lib/bookings-store.ts),
// since it takes the project's booking, which this module never reads. Every
// read made for a person asks for it, so none of them can answer a partner
// with a surprise. A project that couldn't be read is named too, as `unread`,
// and every read leaves it out the same way; only a form that came through the
// project's own link tells the two apart (landFormProject).
export type Surprises = ReadonlyMap<string, "surprise" | "unread">;
export type SurpriseCheck = (projectIds: readonly string[]) => Promise<Surprises>;

// The rows a person owns: `build(column)` runs the caller's query filtered by
// `.eq(column, <their address>)`, once on `email` and, unless `partner` is
// off and while the people columns are present, once on `partner_email`. The
// client's rows come first, each list in its own order, once each by id
// (owning a row as its client wins). `partner` says which of the partner's
// rows count: all of them, for the studio's own reads (its lists, and where
// their mail is filed), or those the surprise check doesn't name, for
// anything the person themselves reads or sends. An error from the client's
// query is thrown; from the partner's, only a missing `partner_email` (a
// store before the people SQL) is forgiven, which turns the people columns
// off and answers the client's rows alone.
async function ownedRows<T extends { id: string }>(
  build: (column: OwnerColumn) => PromiseLike<DbResult>,
  { partner }: { partner: "all" | false | SurpriseCheck },
): Promise<Owned<T>[]> {
  const [own, theirs] = await Promise.all([
    build("email"),
    partner && peopleGroup.present ? build("partner_email") : Promise.resolve(null),
  ]);
  if (own.error) throw own.error;
  let partnerRows: T[] = [];
  if (theirs && missingColumn(theirs.error, /\bpartner_email\b/)) peopleGroup.present = false;
  else if (theirs?.error) throw theirs.error;
  else if (theirs) partnerRows = rowsOf<T>(theirs.data);
  if (typeof partner === "function" && partnerRows.length) {
    const hidden = await partner(partnerRows.map((r) => r.id));
    partnerRows = partnerRows.filter((r) => !hidden.has(r.id));
  }
  const seen = new Set<string>();
  const rows: Owned<T>[] = [];
  const add = (list: T[], matchedBy: MatchedBy) => {
    for (const r of list) {
      if (!r?.id || seen.has(r.id)) continue;
      seen.add(r.id);
      rows.push({ ...r, matchedBy });
    }
  };
  add(rowsOf<T>(own.data), "client");
  add(partnerRows, "partner");
  return rows;
}

// A row without its ownership tag.
function untagged<T>(row: Owned<T>): T {
  const { matchedBy: _drop, ...rest } = row;
  void _drop;
  return rest as T;
}

// An array column holds this address: a containment filter with the address
// quoted as a Postgres array element (pgTextArray), so an address can never be
// read as the array's own syntax. Every array lookup by address goes through
// here, and only with a plain address (plainAddress); a caller skips the
// lookup for anything else.
function arrayHas<Q extends { filter(column: string, operator: string, value: unknown): Q }>(
  q: Q,
  column: string,
  address: string,
): Q {
  return q.filter(column, "cs", pgTextArray([normalizeEmail(address)]));
}

// The store's address rule lives in field-format.ts, beside the other field
// rules; it's re-exported here for the store's callers.
export { normalizeEmail };
function nowIso(): string {
  return new Date().toISOString();
}

// Project ids are UUIDs (record-id.ts). The helpers treat anything else as a
// missing row up front: lookups answer "not found" and writes do nothing.
// The rule is re-exported here for the store's callers.
export { isRecordId };

// ── Reads ──

export async function getClientById(
  id: string,
): Promise<ClientRecordSafe | null> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return null;
  const { data, error } = await readWithOptionalColumns(safeSelect, (sel) =>
    db().from(TABLE).select(sel).eq("id", id).maybeSingle(),
  );
  if (error) throw error;
  return (data as ClientRecordSafe | null) ?? null;
}

// Existence check for the portal magic link — does this email have ANY
// project, as its client or its partner? One of the client's rows is enough;
// the partner's are all read, since the first may be a surprise.
export async function findClientIdByEmail(
  email: string,
  surprises: SurpriseCheck,
): Promise<string | null> {
  if (!isClientsStoreConfigured()) return null;
  const e = normalizeEmail(email);
  const rows = await ownedRows<{ id: string }>(
    (column) => {
      const q = db().from(TABLE).select("id").eq(column, e);
      return column === "email" ? q.limit(1) : q;
    },
    { partner: surprises },
  );
  return rows[0]?.id ?? null;
}

// All projects a person owns, as the client or the partner, each tagged with
// which: their own first, then the ones they're the partner on, each newest
// first. A surprise is never among a partner's. The portal menu lists these.
export async function listProjectsByEmail(
  email: string,
  surprises: SurpriseCheck,
): Promise<Owned<ClientRecordSafe>[]> {
  if (!isClientsStoreConfigured()) return [];
  const e = normalizeEmail(email);
  return ownedRows<ClientRecordSafe>(
    (column) =>
      readWithOptionalColumns(safeSelect, (sel) =>
        db().from(TABLE).select(sel).eq(column, e).order("updated_at", { ascending: false }),
      ),
    { partner: surprises },
  );
}

// A project as its owner reads it in the portal, with who they are on it.
export type OwnedProject = ClientRecordSafe & { viewer: PortalViewer };

// A single project, but ONLY if this email is its client or its partner —
// the ownership gate for every portal project page + mutation (prevents IDOR
// across people). Uses the owner projection so the couple see their own
// questionnaire snapshot. `viewer` says which of the couple is reading; an
// address that is both (an older row) reads as the client. A surprise is no
// project of its partner's.
export async function getProjectForEmail(
  id: string,
  email: string,
  surprises: SurpriseCheck,
): Promise<OwnedProject | null> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return null;
  const e = normalizeEmail(email);
  const rows = await ownedRows<ClientRecordSafe>(
    (column) =>
      readWithOptionalColumns(projectForOwnerSelect, (sel) =>
        db().from(TABLE).select(sel).eq("id", id).eq(column, e).maybeSingle(),
      ),
    { partner: surprises },
  );
  const row = rows[0];
  if (!row) return null;
  return { ...untagged(row), viewer: { email: e, as: row.matchedBy } };
}

// ── Collaborator (second-photographer) read access ──
//
// A collaborator is a non-owner email granted per-project READ access via the
// `collaborator_emails` array. These power the portal's broadened READ paths;
// every WRITE path keeps using `getProjectForEmail` (owner-only), so collaborator
// access can never reach a mutation.

export type PortalViewerRole = "owner" | "collaborator";

// A project in a portal viewer's list: their role, and for a project they own
// (the client's or the partner's), which of the couple they are on it.
export type PortalProject = ClientRecordSafe & { viewerRole: PortalViewerRole; viewer?: PortalViewer };

// Does this email own (as the client or the partner) OR collaborate on any
// project? The magic-link gate (request-link + verify). Never the Cc list: a
// Cc'd address gets no portal access. Degrades to the client alone before the
// people columns exist, and to owners alone before the collaborator column.
export async function emailHasPortalAccess(email: string, surprises: SurpriseCheck): Promise<boolean> {
  if (!isClientsStoreConfigured()) return false;
  if (await findClientIdByEmail(normalizeEmail(email), surprises)) return true;
  return isCollaborator(email);
}

// Is any project shared with this email (collaborator_emails), whatever it
// owns? False for an address that isn't plain, and before the collaborator
// column exists.
export async function isCollaborator(email: string): Promise<boolean> {
  if (!isClientsStoreConfigured()) return false;
  const e = normalizeEmail(email);
  if (!collaboratorGroup.present || !plainAddress(e)) return false;
  const { data, error } = await arrayHas(db().from(TABLE).select("id"), "collaborator_emails", e).limit(1);
  if (isMissing(collaboratorGroup, error)) {
    collaboratorGroup.present = false;
    return false;
  }
  if (error) throw error;
  return (data?.length ?? 0) > 0;
}

// All projects a portal viewer can see: their own, as the client or the
// partner (owner), plus any shared with them (collaborator), each tagged with
// the viewer's role, and an owned one with which of the couple they are.
// Owner wins on overlap. Shared projects come through the narrower
// collaborator projection.
export async function listPortalProjects(email: string, surprises: SurpriseCheck): Promise<PortalProject[]> {
  if (!isClientsStoreConfigured()) return [];
  const e = normalizeEmail(email);
  const owned = await listProjectsByEmail(e, surprises);
  const byId = new Map<string, PortalProject>();
  for (const p of owned) {
    byId.set(p.id, { ...untagged(p), viewerRole: "owner", viewer: { email: e, as: p.matchedBy } });
  }

  if (collaboratorGroup.present && plainAddress(e)) {
    const { data, error } = await readWithOptionalColumns(collaboratorSelect, (sel) =>
      arrayHas(db().from(TABLE).select(sel), "collaborator_emails", e).order("updated_at", {
        ascending: false,
      }),
    );
    if (isMissing(collaboratorGroup, error)) {
      collaboratorGroup.present = false;
    } else if (error) {
      throw error;
    } else {
      for (const p of (data as ClientRecordSafe[] | null) ?? []) {
        if (byId.has(p.id)) continue; // owner role wins
        byId.set(p.id, {
          ...p,
          documents: collaboratorDocuments(p.documents),
          viewerRole: "collaborator",
        });
      }
    }
  }
  return [...byId.values()];
}

// The single-project READ gate for the portal page: returns the record if this
// email is an owner (the client or the partner) OR a collaborator, with the
// viewer's role, and for an owner which of the couple they are (`viewer`). A
// collaborator gets the narrower projection: no package, payment terms,
// booking or message thread, and only the links and files meant for them,
// plus the planning answers they shoot from (without the booking ones).
// Distinct from getProjectForEmail so WRITES (which use that) stay strictly
// owner-only.
export async function getProjectForViewer(
  id: string,
  email: string,
  surprises: SurpriseCheck,
): Promise<{ record: ClientRecordSafe; viewerRole: PortalViewerRole; viewer?: PortalViewer } | null> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return null;
  const e = normalizeEmail(email);

  // Owner path first — also covers the pre-migration window with no extra query.
  const owned = await getProjectForEmail(id, e, surprises);
  if (owned) {
    const { viewer, ...record } = owned;
    return { record, viewerRole: "owner", viewer };
  }
  if (!collaboratorGroup.present) return null;

  // Collaborator path: read the row by id, then authorize against its
  // collaborator list (the projection carries email + collaborator_emails so the
  // check is in-process, never trusting the caller).
  const collabSelect = () =>
    collaboratorSelect() +
    ", questionnaireSnapshot:questionnaire_snapshot, collaborator_emails";
  const { data, error } = await readWithOptionalColumns(collabSelect, (sel) =>
    db().from(TABLE).select(sel).eq("id", id).maybeSingle(),
  );
  if (isMissing(collaboratorGroup, error)) {
    collaboratorGroup.present = false;
    return null;
  }
  if (error) throw error;
  const row = data as
    | (ClientRecordSafe & { collaborator_emails?: string[] })
    | null;
  if (!row) return null;
  const emails = Array.isArray(row.collaborator_emails)
    ? row.collaborator_emails
    : [];
  if (!emails.includes(e)) return null;
  // Strip the internal index column before returning.
  const { collaborator_emails: _drop, ...rest } = row;
  void _drop;
  return {
    record: {
      ...rest,
      documents: collaboratorDocuments(rest.documents),
      // The planning answers they shoot from, without the ones about the
      // booking (the package chosen, add-ons, booked or still deciding) and
      // the ones the form promised to keep between the couple and Julian.
      questionnaireSnapshot: shootAnswers(rest.serviceType, rest.questionnaireSnapshot),
    },
    viewerRole: "collaborator",
  };
}

// Answers a booking's own contract and retainer as one of its sessions reads
// them (bookingPaper), or undefined for a project that reads its own. Called
// once for each project listStageFacts reads, after all their logs are read,
// with the templates sent on each and the moves in each log (`statusHistory`
// as the booking's rules take it: the statuses, without notes or times),
// which the caller's own read of the sessions leaves out. The caller reads the
// booking; this module never does.
export type StageMoves = ReadonlyMap<string, { status?: string; kind?: string; from?: string }[]>;
export type PaperOf = (id: string, sent: SentBySession, moves: StageMoves) => BookingPaper | undefined;

// What a project's stage tracker reads, for the projects a client is shown:
// the status, the statuses in its log, whether its call was held, the kinds of
// its links (stagesFor in client-status.ts), whether the date is still being
// reserved (stillReserving), whether the quote went out by email, which
// deliveries did (emailedDeliveries), whether the shoot is past (shootPassed)
// and the day the review request went out (a booking's review session reads
// it). The reserving test and the emails' facts read the templates sent on the
// project, from its emails (`sends`, by project id, as messages.ts lists them)
// and its log. The log, the call notes and the emails are owner-side, so only
// these facts leave this function.
// Where `paperOf` answers for a project, the reserving test reads that paper
// and `confirmed` says whether its booking is confirmed.
export async function listStageFacts(
  ids: string[],
  sends: ReadonlyMap<string, SentEmail[]> = new Map(),
  { paperOf }: { paperOf?: PaperOf } = {},
): Promise<Map<string, StageProject>> {
  const facts = new Map<string, StageProject>();
  const wanted = ids.filter(isRecordId);
  if (!isClientsStoreConfigured() || !wanted.length) return facts;
  const { data, error } = await readWithOptionalColumns(
    () => "id, status, eventDate:event_date, statusHistory:status_history, documents" + cols(callsGroup),
    (sel) => db().from(TABLE).select(sel).in("id", wanted),
  );
  if (error) throw error;
  type Row = {
    id: string;
    status?: string;
    eventDate?: string;
    statusHistory?: { status?: string; note?: string; kind?: string; from?: string }[];
    documents?: { type?: string; uploadedBy?: string; paidAt?: string }[];
    calls?: ProjectCalls;
  };
  const today = studioToday();
  const rows = (data as Row[] | null) ?? [];
  const sentOn = new Map(rows.map((r) => [r.id, sentTemplates(sends.get(r.id) ?? [], r.statusHistory ?? [])]));
  const moves: StageMoves = new Map(
    rows.map((r) => [r.id, (r.statusHistory ?? []).map(({ status, kind, from }) => ({ status, kind, from }))]),
  );
  for (const r of rows) {
    const sent = sentOn.get(r.id) ?? new Map<string, string>();
    const paper = paperOf?.(r.id, sentOn, moves);
    const reserving = stillReserving(r, sent.has("booking-welcome"), today, paper);
    facts.set(r.id, {
      status: r.status,
      statusHistory: (r.statusHistory ?? []).map((h) => ({ status: h.status })),
      calls: { discovery: { heldAt: r.calls?.discovery?.heldAt } },
      documents: (r.documents ?? []).map((d) => ({ type: d.type })),
      // Both are set as they are; a date still being reserved reads first
      // (shownStatus), and a second photographer, who isn't told how the
      // booking stands, goes by the shoot date alone.
      reserving,
      ...(paper ? { confirmed: paper.confirmed } : {}),
      shot: shootPassed(r, today),
      proposalSent: sent.has("proposal") || sent.has("discovery-recap"),
      deliveriesEmailed: emailedDeliveries(sent),
      ...(sent.has("review-request") ? { reviewAskedOn: sent.get("review-request") } : {}),
    });
  }
  return facts;
}

// ── Writes ──

// How a caller's own read of a person's projects is built: its projection
// (a getter when it changes with optional columns) and those columns' flags.
type OwnedSelect = { select: string | (() => string); columns?: ColumnFlag | readonly ColumnFlag[] };
const projectionOf = (select: OwnedSelect["select"]) => (typeof select === "string" ? () => select : select);
const flagsOf = (columns: OwnedSelect["columns"]): readonly ColumnFlag[] =>
  !columns ? [] : "present" in columns ? [columns] : columns;

// The projects an address counts as open, for its mail and its forms: lost
// leads included, never archived, declined or complete.
const OPEN_PROJECTS = "status.is.null,status.not.in.(archived,declined,complete)";

// The project mail from this email belongs to: one still open, the newest
// first, a lost lead's after any other (the check-in worked). The forms rank
// their own way (formCandidates).
// Archived, declined and completed projects are left out, so a client coming
// back starts a new one rather than writing over the last. `service` narrows
// it to that service, `null` to projects with none, and undefined leaves the
// service open; `source` narrows it to projects started that way. `select`
// must name the id and the status. Matched by the client's address alone,
// unless `partner` is on (the thread's lookup for mail): then the projects
// the address is the partner on count too, ranked by rankOwned (their own
// open ones, the partner's open ones, their own lost leads, the partner's).
// `columns` are the flags of optional columns in `select`, each turned off
// and read again without them when the store lacks them.
export async function openProjectFor<T extends { id: string; status?: string }>(
  select: string | (() => string),
  email: string,
  service: string | null | undefined,
  { source, partner = false, columns }: { source?: string; partner?: boolean; columns?: OwnedSelect["columns"] } = {},
): Promise<T | undefined> {
  const e = normalizeEmail(email);
  const projection = projectionOf(select);
  const rows = await ownedRows<T>(
    (column) =>
      readWithOptionalColumns(
        projection,
        (sel) => {
          let match = db()
            .from(TABLE)
            .select(sel)
            .eq(column, e)
            .or(OPEN_PROJECTS);
          if (service) match = match.eq("service_type", service);
          else if (service === null) match = match.is("service_type", null);
          if (source) match = match.eq("source", source);
          return match.order("updated_at", { ascending: false }).limit(10);
        },
        flagsOf(columns),
      ),
    { partner: partner && "all" },
  );
  const first = rankOwned(rows)[0];
  return first ? untagged(first) : undefined;
}

// A person's newest project of any status, their own before one they're the
// partner on, so a past client's note still lands on their own thread.
export async function newestProjectFor<T extends { id: string }>(
  email: string,
  { select, columns }: OwnedSelect,
): Promise<T | undefined> {
  const e = normalizeEmail(email);
  const projection = projectionOf(select);
  const rows = await ownedRows<T>(
    (column) =>
      readWithOptionalColumns(
        projection,
        (sel) => db().from(TABLE).select(sel).eq(column, e).order("updated_at", { ascending: false }).limit(1),
        flagsOf(columns),
      ),
    { partner: "all" },
  );
  return rows[0] ? untagged(rows[0]) : undefined;
}

// Every project a person is on as its client or its partner, any status:
// the newest `limit` (10) of each, newest updated first, the client's first
// and each tagged by which (ownedRows). Gmail filing ranks them itself.
export async function ownedProjectsFor<T extends { id: string }>(
  email: string,
  { select, columns, limit = 10 }: OwnedSelect & { limit?: number },
): Promise<Owned<T>[]> {
  const e = normalizeEmail(email);
  const projection = projectionOf(select);
  return ownedRows<T>(
    (column) =>
      readWithOptionalColumns(
        projection,
        (sel) => db().from(TABLE).select(sel).eq(column, e).order("updated_at", { ascending: false }).limit(limit),
        flagsOf(columns),
      ),
    { partner: "all" },
  );
}

// The projects whose Cc list holds this address, by how they stand, each list
// newest first: `open` (not archived, declined, complete or lost), `lost`, and
// `closed` (archived, declined or complete). The Email Worker files mail from
// a Cc'd person by these. Nothing for an address that isn't a plain one, and
// nothing before the people columns exist (a missing `cc_emails` turns them
// off for the process).
export type CcProjects = { open: string[]; lost: string[]; closed: string[] };
export async function ccProjectsFor(address: string): Promise<CcProjects> {
  const found: CcProjects = { open: [], lost: [], closed: [] };
  if (!isClientsStoreConfigured() || !peopleGroup.present || !plainAddress(address)) return found;
  const { data, error } = await arrayHas(db().from(TABLE).select("id, status"), "cc_emails", address)
    .order("updated_at", { ascending: false })
    .limit(50);
  if (missingColumn(error, /\bcc_emails\b/)) {
    peopleGroup.present = false;
    return found;
  }
  if (error) throw error;
  for (const r of (data as { id: string; status?: string | null }[] | null) ?? []) {
    if (r.status === "lost") found.lost.push(r.id);
    else if (r.status === "archived" || r.status === "declined" || r.status === "complete") found.closed.push(r.id);
    else found.open.push(r.id);
  }
  return found;
}

// ── The forms' captures ──
//
// The inquiry form and the planning questionnaire each land on one project:
// by the id their link posted, when the form's email is that project's
// client's or partner's (or it has no client yet), else by the form's own
// address (formCandidates). While a project is a surprise (SurpriseCheck),
// its partner's address and sign-in don't match it either way, so what they
// send starts a project of their own. When that can't be checked, what the
// partner sends through the project's own link is held there for the owner,
// since an ordinary project's partner shouldn't end up with a second one, and
// their answers aren't lost either way. Who sent a submit is then judged on
// the project it landed on (trustOn): one trusted there is applied as it
// always was; a keyless questionnaire onto a project with answers is held for
// the owner's review, and one onto a project without fills only what's empty.

// What a form route knows about who sent a submit: the project its posted
// key is good for (keyFor in src/lib/form-key.ts), and the poster's portal
// session email (getSession), when they're signed in.
export type FormTrust = { keyFor?: string | null; sessionEmail?: string | null };

// The form routes that capture into the store, as their failures are tagged.
type FormRoute = "inquire" | "questionnaire";

// How a submit was trusted on the project it landed on: by the project's own
// key, posted with its id (`email` is the form's address), or by the
// poster's sign-in as the project's client or partner (`email` is the
// session's). That address finds a trusted questionnaire's bundle siblings.
export type TrustedBy = { by: "key" | "session"; email: string };

// Another open project a form's address could have landed on, as the owner's
// alert names it (projectDisplayName).
export type OtherProject = { id: string; label: string };

// How many of a person's projects, in each role, a form reads to rank.
const FORM_CANDIDATES_MAX = 50;

// What a form's read of a project carries: who is on it (the partner's
// address only while the people columns exist), its status and service,
// and what the fallback ranks it by and an alert names it by.
type FormRow = {
  id: string;
  email?: string | null;
  client_name?: string | null;
  partner_email?: string | null;
  partner_name?: string | null;
  status?: string | null;
  service_type?: string | null;
  event_date?: string | null;
  source?: string | null;
  created_at?: string | null;
  project_name?: string | null;
  // The booking it may be a session of: a session only while a `bookings`
  // row has this id (src/lib/bookings-store.ts says).
  bundle_id?: string | null;
};
const FORM_BASE = "id, email, client_name, partner_name, status, service_type, event_date, source, created_at";
// A form's projection: FORM_BASE, the caller's own columns (`extra`), and the
// optional columns while they exist.
const formProjection = (extra: string) => () =>
  FORM_BASE +
  extra +
  (bundleGroup.present ? ", bundle_id" : "") +
  (projectNameGroup.present ? ", project_name" : "") +
  (peopleGroup.present ? ", partner_email" : "");

// One project by its id, through a projection; null when there's none.
// Throws when the store can't be read.
async function readProjectRow<T>(id: string, projection: () => string): Promise<T | null> {
  const { data, error } = await readWithOptionalColumns(projection, (sel) =>
    db().from(TABLE).select(sel).eq("id", id).maybeSingle(),
  );
  if (error) throw error;
  return (data as T | null) ?? null;
}

// A form's by-id read. Any error reads as no project (`failed`), so the form
// falls back to matching by its email, as the read always has; it's reported
// at warning under the form's route.
function readFormProject<T>(
  id: string,
  projection: () => string,
  route: FormRoute,
): Promise<{ row: T | null; failed?: true }> {
  return readProjectRow<T>(id, projection).then(
    (row) => ({ row }),
    (err: unknown) => {
      Sentry.captureException(err, { tags: { route, stage: "by-id-read" }, level: "warning" });
      return { row: null, failed: true };
    },
  );
}

// Whether a stored address is this (normalized) one.
const sameAddress = (stored: string | null | undefined, email: string) =>
  !!stored && normalizeEmail(stored) === email;

// Whether an address is one of the project's people: its client's or its
// partner's.
const ownsProject = (row: Pick<FormRow, "email" | "partner_email">, email: string) =>
  sameAddress(row.email, email) || sameAddress(row.partner_email, email);

// Whether a submit is the partner's: the project's partner's address and not
// its client's. Its names are read from their side, and it never fills the
// client's own name, email or phone.
const partnerSubmitOf = (row: Pick<FormRow, "email" | "partner_email">, email: string) =>
  sameAddress(row.partner_email, email) && !sameAddress(row.email, email);

// How the forms rank a person's projects when a link didn't name one: not
// lost before lost, their own (`matchedBy` client) before those they're the
// partner on, Booked or later before earlier, then the newest created. The
// julian@ mail lookups keep openProjectFor's order (rankOwned);
// findDuplicateProject reads this one.
function rankFormProjects<T extends { matchedBy: MatchedBy; status?: string | null; created_at?: string | null }>(
  rows: readonly T[],
): T[] {
  const booked = statusRank("booked");
  const rank = (r: T) =>
    (r.status === "lost" ? 4 : 0) +
    (r.matchedBy === "partner" ? 2 : 0) +
    (statusRank(r.status ?? undefined) >= booked ? 0 : 1);
  const created = (r: T) => Date.parse(r.created_at ?? "") || 0;
  return rows
    .map((r, i) => ({ r, i }))
    .sort((x, y) => rank(x.r) - rank(y.r) || created(y.r) - created(x.r) || x.i - y.i)
    .map(({ r }) => r);
}

// The projects a form from this address may land on when its link didn't
// take it, best first: the address's open projects of the form's service
// (with no service, those with none), as its client or its partner, in the
// forms' order (rankFormProjects); then, for a form with a service, its open
// projects started by email with no service yet, in the same order.
async function formCandidates<T extends FormRow>(
  projection: () => string,
  email: string,
  service: string | null,
  surprises: SurpriseCheck,
): Promise<Owned<T>[]> {
  const rows = await ownedRows<T>(
    (column) =>
      readWithOptionalColumns(projection, (sel) =>
        db()
          .from(TABLE)
          .select(sel)
          .eq(column, email)
          .or(OPEN_PROJECTS)
          .order("created_at", { ascending: false })
          .limit(FORM_CANDIDATES_MAX),
      ),
    { partner: surprises },
  );
  const ranked = rankFormProjects(rows);
  const ofService = ranked.filter((r) => (service ? r.service_type === service : !r.service_type));
  const emailed = service ? ranked.filter((r) => !r.service_type && r.source === "email") : [];
  return [...ofService, ...emailed];
}

const otherProject = (r: FormRow): OtherProject => ({
  id: r.id,
  label: projectDisplayName({
    projectName: r.project_name ?? undefined,
    clientName: r.client_name ?? undefined,
    serviceType: r.service_type ?? undefined,
    eventDate: r.event_date ?? undefined,
  }),
});

// What a project knows of the client, under the ids the forms ask it by: the
// client's name, email and phone, the partner's name, the date and the guest
// count, and with `packageName` the package. Only the ones it has. A form
// opens with these, and answers joining the project's are read with them
// (Details in src/lib/questionnaire-merge.ts).
export function projectDetails(
  project: {
    clientName?: string | null;
    email?: string | null;
    phone?: string | null;
    partnerName?: string | null;
    eventDate?: string | null;
    guestCount?: number | null;
  },
  packageName?: string | null,
): Record<string, string> {
  const known: Record<string, string | null | undefined> = {
    fullName: project.clientName,
    email: project.email,
    phone: project.phone,
    partnerFullName: project.partnerName,
    eventDate: project.eventDate,
    guestCount: project.guestCount != null ? String(project.guestCount) : undefined,
    package: packageName,
  };
  return Object.fromEntries(Object.entries(known).filter((e): e is [string, string] => !!e[1]?.trim()));
}

// Where a form lands: by the posted id when the project is unclaimed or
// already this address's, as its client or its partner, so a leaked link
// can't write into someone else's record (`byId`); else the address's best
// candidate (formCandidates), with the others it could have landed on. None
// when the address has no candidate. A surprise comes without its partner's
// address, so nothing after this takes them for one of its people. `unread`
// is set when the link named a project its partner sent this to, and whether
// it's a surprise couldn't be read: the submit isn't trusted, and is held.
// `failed` is set when the project the link named couldn't be read. When it's
// among the address's candidates all the same, it's landed on as if it had
// been. `named` is the project the link named, as it was read, landed on or
// passed over, a surprise without its partner's address too. A form that names
// a surprise gives `becomes`, whether a project becomes one by it. It lands
// only on a project that is a surprise already, or on one with no partner that
// becomes one now, and else passes over it, so the project that holds it
// always says what it is. `route` is the form's, as its failures are tagged.
async function landFormProject<T extends FormRow>(
  projection: () => string,
  email: string,
  service: string | null,
  projectId: string | undefined,
  route: FormRoute,
  surprises: SurpriseCheck,
  becomes?: (row: T, byId: boolean) => Promise<boolean>,
): Promise<{ row?: T; byId: boolean; unread?: true; failed?: true; named?: T; others: OtherProject[] }> {
  const takes = async (row: T, byId: boolean, found: Surprises) =>
    !becomes || found.get(row.id) === "surprise" || (!row.partner_email && (await becomes(row, byId)));
  const landed = (row: T, found: Surprises): T => (found.has(row.id) ? { ...row, partner_email: null } : row);
  let read: { failed?: true; named?: T } = {};
  if (projectId && isRecordId(projectId)) {
    const { row, failed } = await readFormProject<T>(projectId, projection, route);
    if (failed) read = { failed };
    if (row) {
      const found: Surprises = row.partner_email || becomes ? await surprises([row.id]) : new Map();
      const named = landed(row, found);
      const theirs = partnerSubmitOf(row, email) ? found.get(row.id) : undefined;
      const fits = !row.email || ownsProject(row, email);
      if (fits && theirs !== "surprise" && (await takes(row, true, found))) {
        return theirs
          ? { row, byId: true, unread: true, named, others: [] }
          : { row: named, byId: true, named, others: [] };
      }
      read = { named };
    }
  }
  const ranked = await formCandidates<T>(projection, email, service, surprises);
  const isNamed = (c: { id: string }) => !!read.failed && c.id === projectId;
  const candidates = [...ranked.filter(isNamed), ...ranked.filter((c) => !isNamed(c))];
  // Asked once, of the projects it may land on. One of its partner's was
  // checked as it was read.
  const asked = (becomes ? candidates : candidates.slice(0, 1)).filter(
    (c) => c.matchedBy === "client" && (becomes || c.partner_email),
  );
  const found = await surprises(asked.map((c) => c.id));
  for (const candidate of candidates) {
    const byId = isNamed(candidate);
    const row = untagged(candidate);
    if (!(await takes(row, byId, found))) continue;
    const lands = landed(row, found);
    if (byId) return { row: lands, byId, named: lands, others: [] };
    const others = candidates.filter((c) => c.id !== row.id).map(otherProject);
    return { row: lands, byId, ...read, others };
  }
  return { byId: false, ...read, others: candidates.map(otherProject) };
}

// Whether a submit is trusted on the project it landed on: the posted key is
// that project's and the form attached there by its id, or the poster is
// signed in to the portal as that project's client or partner. Anything
// else is keyless: no key, a wrong one, another project's, or a sign-in
// that isn't the couple's on this project.
function trustOn(
  project: Pick<FormRow, "id" | "email" | "partner_email">,
  byId: boolean,
  email: string,
  trust: FormTrust | undefined,
): TrustedBy | undefined {
  if (byId && !!trust?.keyFor && trust.keyFor === project.id) return { by: "key", email };
  const session = signedInOn(project, trust);
  return session ? { by: "session", email: session } : undefined;
}

// The portal session's address, when it's this project's client's or
// partner's: who may see the answers it has.
function signedInOn(
  project: Pick<FormRow, "email" | "partner_email">,
  trust: FormTrust | undefined,
): string | undefined {
  const session = trust?.sessionEmail?.trim() ? normalizeEmail(trust.sessionEmail) : "";
  return session && ownsProject(project, session) ? session : undefined;
}

// The booking a `bundle_id` names, or null when it names none: the booking
// store's to say (getBooking in src/lib/bookings-store.ts), passed in by the
// form routes and the held answers' route, since this module never reads
// the bookings table.
export type FindBooking = (bundleId: string) => Promise<{ id: string; label: string } | null>;

// Whether the contract on a lead's booking stands in for its own, which books
// it (`contractIn`, bookingTodayOn in src/lib/bookings.ts): the booking
// store's to say too (bookingContractIn in src/lib/form-key.ts). Throws when
// the booking can't be read.
export type ContractIn = (project: { id: string; bundleId: string }) => Promise<boolean>;

// What a form's project is, as the booking rules read it: a one-off
// (`none`), a booking's session, or `unread` when the booking couldn't be
// read (reported at warning under the form's route and `stage`). Unread
// counts as a session: answers are held rather than filled, and the package
// isn't synced.
type LandingBooking =
  | { kind: "none" }
  | { kind: "booking"; booking: { id: string; label: string } }
  | { kind: "unread" };

async function landingBooking(
  bundleId: string | null | undefined,
  findBooking: FindBooking,
  route: string,
  stage: string,
): Promise<LandingBooking> {
  if (!bundleId) return { kind: "none" };
  try {
    const booking = await findBooking(bundleId);
    return booking ? { kind: "booking", booking: { id: booking.id, label: booking.label } } : { kind: "none" };
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage }, level: "warning" });
    return { kind: "unread" };
  }
}

// A booking's session whose people differ from the rest (an address changed
// by hand) was left out of a choice made for another session: reported at
// warning under the caller's route, with no name or address in the event.
export function reportBookingPair(route: string): void {
  Sentry.captureMessage("A booking's session with other people was left out", {
    level: "warning",
    tags: { route, stage: "pair" },
  });
}

// What an inquiry's capture answers: which project, whether it now holds this
// message, whether it existed, how the submit was trusted there (`trusted`;
// a repeat inquiry without it is the caller's to hold for the owner), and the
// other open projects it could have landed on.
export type InquiryCapture = {
  id: string;
  messageStored: boolean;
  existed: boolean;
  trusted?: TrustedBy;
  others: OtherProject[];
};

// What an inquiry reads of the project it lands on: what it fills while it's
// blank, and what says whether a bundle may be its package.
type InquiryRow = FormRow & {
  phone?: string | null;
  budget?: string | null;
  referral?: string | null;
  inquiry_message?: string | null;
  package?: string | null;
  included_in?: string | null;
};
const inquiryProjection = () =>
  formProjection(", phone, budget, referral, inquiry_message, package")() + (includedGroup.present ? ", included_in" : "");

// Whether the bundle a trusted inquiry asked about becomes the package of the
// project it landed on, `service` being the project's: only a project of one
// of the bundle's services, before Booked, with no package of its own or of
// another session's that includes it, and in no booking (one that can't be
// read counts as a booking). A bundle that names a surprise lands on an open
// project only where this allows it and the project has no partner, or where
// the project is a surprise already (landFormProject).
async function takesBundle(
  row: InquiryRow,
  service: string | null | undefined,
  bundle: BundleDefinition,
  findBooking: FindBooking,
): Promise<boolean> {
  if (!bundleHasService(bundle, service) || !openLead(row.status ?? undefined)) return false;
  if (row.package?.trim() || row.included_in?.trim()) return false;
  return (await landingBooking(row.bundle_id, findBooking, "inquire", "booking")).kind === "none";
}

// Create or update a project from an inquiry. Lands where landFormProject
// says, so a new service for an existing person becomes a separate project
// while a repeat inquiry for the same service updates the existing one. One
// about a bundle that names a surprise updates a project only when that
// project is one already, or takes the bundle as its package now and has no
// partner; otherwise it starts its own, named by the bundle. So a project that
// holds such an inquiry is always known for a surprise, before a partner is
// added and after. On a match it only fills blank fields and bumps the
// timestamp (never clobbers a curated field or an advanced status), whether or
// not the submit is trusted. On a booking's session (`findBooking` says) an
// inquiry without trust writes nothing and doesn't hold its message
// (`messageStored` false), so the caller keeps it as a repeat for the owner
// alone and saves no assessment, and so does one landFormProject couldn't
// check (`unread`). The bundle it asked about (`bundle`) is a new project's
// package, and an open one's only where takesBundle allows, for a trusted
// submit. New projects start at `new-inquiry`.
export async function upsertClientFromInquiry(input: {
  name: string;
  email: string;
  phone?: string;
  service?: string;
  eventDate?: string;
  location?: string;
  budget?: string;
  referral?: string;
  message?: string;
  // The bundle it asked about, one of whose sessions is of `service`.
  bundle?: BundleDefinition;
  // The id the form's link posted (a created project's completion link):
  // attached there when the email is the project's client's or partner's.
  projectId?: string;
  trust?: FormTrust;
  // Whether the project it lands on is a booking's session, and whether it's
  // a surprise its partner must not reach.
  findBooking: FindBooking;
  surprises: SurpriseCheck;
}): Promise<InquiryCapture | null> {
  if (!isClientsStoreConfigured()) return null;
  const email = normalizeEmail(input.email);
  const ts = nowIso();

  const { bundle } = input;
  const takesIt = (row: InquiryRow, trusted: TrustedBy | undefined) =>
    !!bundle && !!trusted && takesBundle(row, row.service_type || input.service, bundle, input.findBooking);

  const { row: existing, byId, unread, others } = await landFormProject<InquiryRow>(
    inquiryProjection,
    email,
    input.service || null,
    input.projectId,
    "inquire",
    input.surprises,
    bundle?.surprise ? async (row, linked) => takesIt(row, trustOn(row, linked, email, input.trust)) : undefined,
  );

  if (existing?.id) {
    if (unread) return { id: existing.id, messageStored: false, existed: true, others };
    const trusted = trustOn(existing, byId, email, input.trust);
    // Without trust, a booking's session is never filled in (a failed read
    // of its booking counts as one).
    if (!trusted) {
      const booking = await landingBooking(existing.bundle_id, input.findBooking, "inquire", "booking");
      if (booking.kind !== "none") return { id: existing.id, messageStored: false, existed: true, others };
    }
    const patch: Record<string, unknown> = { updated_at: ts };
    // The partner's submit never fills the client's own name, email or
    // phone. Its name is the partner's, saved when none is yet, as the
    // questionnaire does, unless it's the client's (a keyed link prefills
    // the client's name).
    if (!partnerSubmitOf(existing, email)) {
      if (!existing.email) patch.email = email;
      if (!existing.client_name && input.name) patch.client_name = input.name;
      if (!existing.phone && input.phone) patch.phone = input.phone;
    } else {
      const name = input.name?.trim();
      const clientName = existing.client_name?.trim().toLowerCase();
      if (name && !existing.partner_name?.trim() && name.toLowerCase() !== clientName) patch.partner_name = name;
    }
    if (!existing.service_type && input.service) patch.service_type = input.service;
    if (!existing.event_date && input.eventDate) patch.event_date = input.eventDate;
    if (!existing.budget && input.budget) patch.budget = input.budget;
    if (!existing.referral && input.referral) patch.referral = input.referral;
    if (!existing.inquiry_message && input.message)
      patch.inquiry_message = input.message;
    if (bundle && (await takesIt(existing, trusted))) patch.package = bundle.name;
    // Whether the project now holds this message (a repeat inquiry keeps the
    // first one), so what's said about it is saved only when it matches. The
    // same words are a new message when they're about a bundle the project
    // takes now, or about one other than the bundle it names. On a project
    // that names none and takes none, they're the form sent twice.
    const held = bundleNamed(existing.package);
    const newBundle = !!bundle && (!!patch.package || (!!held && held.id !== bundle.id));
    const messageStored =
      !!input.message &&
      (!existing.inquiry_message ||
        (existing.inquiry_message.trim() === input.message.trim() && !newBundle));
    const { error } = await db().from(TABLE).update(patch).eq("id", existing.id);
    if (error) throw error;
    return { id: existing.id, messageStored, existed: true, ...(trusted ? { trusted } : {}), others };
  }

  const locations = input.location
    ? [{ label: INQUIRY_PLACE, address: input.location }]
    : [];
  const id = await insertInquiry(
    {
      client_name: input.name,
      email,
      phone: input.phone || null,
      service_type: input.service || null,
      package: bundle?.name ?? null,
      source: "inquiry-form",
      event_date: input.eventDate || null,
      locations,
      budget: input.budget || null,
      inquiry_message: input.message || null,
      referral: input.referral || null,
    },
    "Inquiry received",
  );
  const trusted = trustOn({ id, email }, false, email, input.trust);
  return { id, messageStored: !!input.message, existed: false, ...(trusted ? { trusted } : {}), others };
}

// A new inquiry's row: at new-inquiry, with its first history entry.
async function insertInquiry(columns: Record<string, unknown>, note: string): Promise<string> {
  const ts = nowIso();
  const { data, error } = await db()
    .from(TABLE)
    .insert({
      status: "new-inquiry",
      status_history: [{ status: "new-inquiry", changedAt: ts, note }],
      created_at: ts,
      updated_at: ts,
      ...columns,
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

// ── Inquiries by email to julian@ (src/lib/email/direct.ts) ──

// The project started from this email (the hash of its Message-ID, else of
// the message), if one was. A store without the column yet has none.
export async function projectMadeFromMail(hash: string): Promise<string | undefined> {
  if (!isClientsStoreConfigured()) return undefined;
  const { data, error } = await db().from(TABLE).select("id").eq("source_mail_id", hash).maybeSingle();
  if (missingColumn(error, /\bsource_mail_id\b/)) return undefined;
  if (error) throw error;
  return (data?.id as string | undefined) ?? undefined;
}

// How many projects mail to julian@ started since `iso`.
export async function emailInquiriesSince(iso: string): Promise<number> {
  if (!isClientsStoreConfigured()) return 0;
  const { count, error } = await db()
    .from(TABLE)
    .select("id", { count: "exact", head: true })
    .eq("source", "email")
    .gte("created_at", iso);
  if (error) throw error;
  return count ?? 0;
}

// A new inquiry from an email to julian@: no service yet, the message on the
// record (as the form's is), and the email it came from, so the same email
// handed over twice starts one project. The day's cap is checked and the row
// inserted in one locked step (create_email_inquiry in supabase/schema.sql),
// so emails arriving together can't all pass it.
export async function createEmailInquiry(input: {
  email: string;
  name: string | null;
  message: string;
  sourceMailId: string;
  cap: number;
}): Promise<{ id: string } | "duplicate" | "inquiry-cap"> {
  const { data, error } = await db().rpc("create_email_inquiry", {
    p_email: normalizeEmail(input.email),
    p_name: input.name,
    p_message: input.message,
    p_source_mail_id: input.sourceMailId,
    p_cap: input.cap,
  });
  if (error) throw error;
  if (data === "duplicate" || data === "inquiry-cap") return data;
  return { id: data as string };
}

// A new project for the sender of a message on another project ("New
// project from this message"): one insert, at new-inquiry, source `email`
// (so a later inquiry form fills its service, as for an emailed inquiry),
// the sender's address and name, the message as its inquiry (at most 5,000
// characters) and `sourceMailId`, the email it came from, so a second press
// or a retry makes no second project. `note` is the first history entry.
// Not create_email_inquiry: Julian starts it, so the day's cap isn't checked,
// though it counts toward it. Answers the project and whether this call made
// it (`made` false: the email had made it already).
export async function createProjectFromMessage(input: {
  email: string;
  name: string | null;
  message: string;
  sourceMailId: string;
  note: string;
}): Promise<{ id: string; made: boolean } | null> {
  if (!isClientsStoreConfigured()) return null;
  try {
    const id = await insertInquiry(
      {
        client_name: input.name || null,
        email: normalizeEmail(input.email),
        source: "email",
        inquiry_message: input.message.slice(0, 5000) || null,
        source_mail_id: input.sourceMailId,
      },
      input.note,
    );
    return { id, made: true };
  } catch (err) {
    if ((err as { code?: string } | null)?.code === "23505") {
      const id = await projectMadeFromMail(input.sourceMailId);
      if (id) return { id, made: false };
    }
    throw err;
  }
}

// A project a message can move to, as the Move list shows it: its label
// (projectDisplayName), its client's and partner's addresses (movesTo reads
// them), its status, and the booking it's a session of, when a `bookings`
// row has its `bundle_id` (set by readMoveTargets in
// src/lib/booking-thread.ts, which asks the store; never by listMoveTargets).
export type MoveTarget = {
  id: string;
  label: string;
  email?: string;
  partnerEmail?: string;
  status?: string;
  bookingId?: string;
};

// How many projects the Move list offers: those of the people the thread's
// rows name, then the newest others.
const MOVE_PEOPLE_MAX = 50;
const MOVE_OTHERS_MAX = 200;

// The projects a message on this thread can move to: first those where any
// of `addresses` (the project's client and partner, the thread's portal and
// inquiry writers) is the client or the partner, any status, newest updated
// first, at most 50; then the newest 200 others. Each once, the project the
// thread is read from included: on a booking a row may be on another of its
// sessions, so each row's list leaves out its own project (MessageThread).
// Each carries the `bundle_id` it holds as read (`bundleId`), which names a
// booking only when the store says so (readMoveTargets). Addresses that
// aren't plain are skipped.
export async function listMoveTargets(addresses: readonly string[]): Promise<(MoveTarget & { bundleId?: string })[]> {
  if (!isClientsStoreConfigured()) return [];
  const plain = [...new Set(addresses.filter((a) => plainAddress(a)).map(normalizeEmail))];
  type Row = {
    id: string;
    email?: string | null;
    partnerEmail?: string | null;
    status?: string | null;
    clientName?: string;
    projectName?: string;
    serviceType?: string;
    eventDate?: string;
    updatedAt?: string;
    bundleId?: string | null;
  };
  const projection = () =>
    "id, email, status, clientName:client_name, serviceType:service_type, eventDate:event_date, updatedAt:updated_at" +
    cols(projectNameGroup) +
    cols(peopleGroup) +
    cols(bundleGroup);
  const theirs = plain.length
    ? await ownedRows<Row>(
        (column) =>
          readWithOptionalColumns(projection, (sel) =>
            db().from(TABLE).select(sel).in(column, plain).order("updated_at", { ascending: false }).limit(MOVE_PEOPLE_MAX),
          ),
        { partner: "all" },
      )
    : [];
  const first = theirs
    .sort((a, b) => (Date.parse(b.updatedAt ?? "") || 0) - (Date.parse(a.updatedAt ?? "") || 0))
    .slice(0, MOVE_PEOPLE_MAX);
  const seen = new Set(first.map((r) => r.id));
  const { data, error } = await readWithOptionalColumns(projection, (sel) =>
    db().from(TABLE).select(sel).order("updated_at", { ascending: false }).limit(MOVE_OTHERS_MAX + seen.size),
  );
  if (error) throw error;
  const others = rowsOf<Row>(data)
    .filter((r) => !seen.has(r.id))
    .slice(0, MOVE_OTHERS_MAX);
  return [...first, ...others].map((r) => ({
    id: r.id,
    label: projectDisplayName(r),
    email: r.email || undefined,
    partnerEmail: r.partnerEmail || undefined,
    status: r.status || undefined,
    ...(r.bundleId ? { bundleId: r.bundleId } : {}),
  }));
}

// Manually create a project stub (admin or client portal). No dedup here — the
// caller decides "warn but allow"; the project starts at new-inquiry.
export async function createProjectManual(input: {
  email: string;
  clientName?: string;
  phone?: string;
  serviceType?: string;
  eventDate?: string;
  package?: string;
  source: "manual-admin" | "manual-client";
}): Promise<string | null> {
  if (!isClientsStoreConfigured()) return null;
  const ts = nowIso();
  const note =
    input.source === "manual-admin" ? "Created by admin" : "Created by client";
  const { data, error } = await db()
    .from(TABLE)
    .insert({
      client_name: input.clientName || null,
      email: normalizeEmail(input.email),
      phone: input.phone || null,
      status: "new-inquiry",
      service_type: input.serviceType || null,
      package: input.package || null,
      event_date: input.eventDate || null,
      source: input.source,
      status_history: [{ status: "new-inquiry", changedAt: ts, note }],
      created_at: ts,
      updated_at: ts,
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

// An existing project for this email + service — drives the "you already have a
// … project" warning on manual creation (the user can still create a second).
// With `surprises` (the portal's create-project), a project this address is the
// partner on counts too, unless it's a surprise. Of several, the first in the
// forms' order (rankFormProjects: not lost before lost, their own before the
// partner's, Booked or later before earlier, the newest created). `as` says
// which of the couple the address is on it, and `clientFirst` names the
// project's client.
export type DuplicateProject = {
  id: string;
  clientName?: string;
  serviceType?: string;
  as: MatchedBy;
  clientFirst: string;
};
export async function findDuplicateProject(
  email: string,
  serviceType?: string,
  surprises: SurpriseCheck | false = false,
): Promise<DuplicateProject | null> {
  if (!isClientsStoreConfigured()) return null;
  const e = normalizeEmail(email);
  type Row = {
    id: string;
    email?: string | null;
    client_name?: string | null;
    service_type?: string | null;
    status?: string | null;
    created_at?: string | null;
  };
  const rows = await ownedRows<Row>(
    (column) => {
      const q = db().from(TABLE).select("id, email, client_name, service_type, status, created_at").eq(column, e);
      return (serviceType ? q.eq("service_type", serviceType) : q.is("service_type", null))
        .order("created_at", { ascending: false })
        .limit(FORM_CANDIDATES_MAX);
    },
    { partner: surprises },
  );
  const row = rankFormProjects(rows)[0];
  if (!row) return null;
  return {
    id: row.id,
    clientName: row.client_name || undefined,
    serviceType: row.service_type || undefined,
    as: row.matchedBy,
    clientFirst: clientFirst({ email: row.email ?? "", name: row.client_name ?? undefined }),
  };
}

// What became of a questionnaire's answers on the project they landed on:
// - applied: trusted there (or a new project made for them): saved as they
//   came on a project with no answers, joined to the ones it has otherwise
//   (mergeAnswers), the synced fields written, Booked or later moved to
//   planning, the plan PDF listed;
// - filled: keyless onto a project with no answers: the snapshot written,
//   the synced fields only where they were empty, the status left, the plan
//   PDF listed;
// - held: keyless onto a project with answers, or onto any session of a
//   booking: held for the owner's review, the project unchanged but for
//   `updated_at`, the plan PDF stored with the held answers and not listed;
// - already: sent without the link's say, and every one of them is on the
//   project, or on a session of its booking, word for word (sameAnswersOn):
//   nothing written.
export type FormOutcome = "applied" | "filled" | "held" | "already";

// What a questionnaire's capture answers: the project and what became of the
// answers there (FormOutcome), whether the project was made for them, how
// the submit was trusted (`trusted`; never on a held set), and the other
// open projects it could have landed on. Applied, the project's answers as
// they now stand (`joined`), a line for each of its details they replaced
// (`replaced`, from replacedLines), or for each they left as it is, coming
// late with no answer to change (`unapplied`, from unappliedLines; the activity
// log says both already too),
// and what became of a set held there: cleared, with nothing of it left
// (`clearedHeld`: when it came, as stored, and its plan PDF, for the caller to
// delete), or still waiting, less what these answered (`stillHeld`: when it
// came); the activity log says either already. On a booked project, whatever
// became of them, and on a surprise they were applied to, a line for the date
// and the package they give otherwise than it does and that it keeps (`kept`,
// from apartLines; the activity log says it of applied ones already). The date
// they gave a project that had none, or another (`dateSet`, as sent), and again
// when the same answers come twice: the first send's alert, which said who else
// is on that date, may never have gone. Held, the
// plan PDF of the held set these replaced (`replacedPdf`, for the caller to delete), or that the
// same answers were waiting there already (`waiting`), that set left as it
// came. That they make it a surprise its partner, who's on the project, would
// learn of from an answer sent before they're accepted (`tellsSurprise`).
// There already, that a different set still waits for review there
// (`otherWaiting`), left as it came too. The plan PDF these came with, when no
// project lists or holds it, because one is there already or it couldn't be
// listed (`unlistedPdf`, for the caller to delete). On a booking's session,
// the booking (`booking`), and that whoever sent them may be the person a
// surprise is for, who isn't told of it (`mayTell`, from applyTrusted); when
// the answers went to another of its sessions than the one they landed on, the
// project is that session, `others` are worked out again from it, and a hold
// there names it (`session`, by its name in the booking). Answers that were
// there already always name their session.
export type QuestionnaireCapture = {
  id: string;
  outcome: FormOutcome;
  created: boolean;
  trusted?: TrustedBy;
  others: OtherProject[];
  joined?: JoinedAnswers;
  clearedHeld?: { at: string; pdf?: string };
  stillHeld?: { at: string };
  replaced?: string[];
  unapplied?: string[];
  kept?: string[];
  dateSet?: string;
  replacedPdf?: string;
  waiting?: true;
  otherWaiting?: true;
  tellsSurprise?: true;
  unlistedPdf?: string;
  booking?: { id: string; label: string };
  mayTell?: true;
  session?: { id: string; name: string };
};

// A project's answers once trusted ones joined them, for the owner's alert
// and their plan PDF. They hold answers the sender may not know of: nothing
// here goes back in the reply, and by email only to `theirs`.
export type JoinedAnswers = {
  // The answers the project has now, and the same as a form reads them
  // (Merged).
  saved: Answers;
  read: Answers;
  // Set when the project had answers: when they came (absent on a project
  // answered before that was stored), what changed, in the form's order, the
  // questions the visitor cleared, whether any of the project's own details
  // changed with them (`details`), and whether they changed something that was
  // all there already, as a form sent twice does (`repeat`).
  had?: { at?: string; changes: AnswerChange[]; cleared: string[]; details: boolean; repeat: boolean };
  // Whether the address the answers name was the project's client's or
  // partner's before they came.
  theirs: boolean;
};

// Why a questionnaire wasn't saved, with nothing changed: a question is
// missing, or a file or a text can't be taken (`problem`, in the visitor's
// words); the project's answers aren't the ones the form opened with any more
// (`changed`); the form opened signed in, and the sign-in it came with isn't
// the project's client's or partner's now (`signed-out`); or it left blank
// what the project its link named has, under an address that isn't one of its
// people's (`email`).
export type AnswersRefused =
  | { refused: "problem"; problem: string }
  | { refused: "changed" | "signed-out" | "email" };

// A questionnaire's read of a project: the form's columns, the synced fields
// and snapshot it writes, and its links and files, a contract among them.
type QRow = FormRow & {
  phone?: string | null;
  package?: string | null;
  guest_count?: number | null;
  questionnaire_snapshot?: string | null;
  documents?: unknown;
};
const questionnaireProjection = formProjection(", phone, package, guest_count, questionnaire_snapshot, documents");
const rowDocuments = (row: QRow): ClientDocumentEntry[] =>
  Array.isArray(row.documents) ? (row.documents as ClientDocumentEntry[]) : [];

// The project as answers join the ones it has: when those came, a set held
// for review beside them, its activity log, which says whether a partner was
// taken off it, and the row's updated_at for the write to be made against.
type JoinRow = QRow & {
  status_history?: { note?: string }[] | null;
  updated_at?: string | null;
  questionnaire_at?: string | null;
  questionnaire_pending?: string | null;
  questionnaire_pending_service?: string | null;
  questionnaire_pending_at?: string | null;
  questionnaire_pending_pdf?: string | null;
};
const joinProjection = () =>
  questionnaireProjection() +
  ", status_history, updated_at" +
  (questionnaireAtGroup.present ? ", questionnaire_at" : "") +
  (pendingGroup.present && pendingAtGroup.present
    ? ", questionnaire_pending, questionnaire_pending_service, questionnaire_pending_at, questionnaire_pending_pdf"
    : "");
// How many times a write that lands only while the project is as it was read
// is tried, each on a fresh read.
const WRITE_TRIES = 5;
// Whether such a write has a try left, after a pause that lets whatever changed
// the project finish: about 60 ms before the second and twice as long before
// each one after, give or take half, so two writers don't keep meeting.
async function anotherTry(tried: number): Promise<boolean> {
  if (tried >= WRITE_TRIES) return false;
  if (tried) {
    const pause = 60 * 2 ** (tried - 1) * (0.5 + Math.random());
    await new Promise((resolve) => setTimeout(resolve, pause));
  }
  return true;
}

// A stored plan PDF, as the project lists it.
export type PlanEntry = { label: string; url: string };

// Answers as a capture applies them: who sent them (the form's email and
// full name), the questionnaire they answer, the snapshot, and the plan PDF
// to list.
type AnswersIn = {
  email: string;
  name?: string;
  service?: string | null;
  answersJson: string;
  pdf?: PlanEntry;
};

// The part of a questionnaire its answers are joined by.
type AnswersForm = Pick<Questionnaire, "slug" | "sections">;

// A questionnaire as it was sent.
export type SentQuestionnaire = {
  // The form as it was shown, and its answers.
  form: AnswersForm;
  answers: Answers;
  // The answers its sections were shown by: with the session's package when
  // the form was a booking's and they carry none (bookingFormAnswers).
  shownBy: Answers;
  // That session's package, when the form was a booking's (BookingForm).
  booking?: { package?: string } | null;
  // What the visitor changed from what the form opened with, and the earlier
  // answers a signed-in form opened with (questionnaireBody).
  changed?: string[];
  opened?: { ids: string[]; seen: string };
};

// Whether a form opened signed in, with the answers of the project its link
// names: it may have cleared some, so it's taken only from that project's
// client or partner, signed in.
export function openedSignedIn(opened: SentQuestionnaire["opened"], projectId: string | undefined): boolean {
  return !!opened && !!projectId && isRecordId(projectId);
}

// What a capture asks of the route, which holds the checks and the PDF
// renderer.
export type QuestionnaireChecks = {
  // Why the answers can't be accepted: by themselves, by their files and text
  // alone, and joined to a project's, as a form reads both. `stored` is what
  // the project had, given only when the form opened with it, signed in.
  own: string | null;
  posted: string | null;
  joined: (read: Answers, stored?: Answers) => string | null;
};
// Draws the plan PDF of these answers and stores it, for a questionnaire that
// has one. Asked again, it draws anew and deletes the one before, unless the
// answers are the same.
export type DrawPlan = (read: Answers) => Promise<PlanEntry | undefined>;
// The package a booking's session really is (sessionPackage in
// src/lib/form-key.ts).
export type SessionPackage = (projectId: string) => Promise<string | undefined>;

// The structured answers synced onto the record so the portal and the admin
// reflect them without re-entry, one canonical value per field (the bare
// package name, etc.): the package, the date, the partner's name and the
// guest count. On a booking's session (`booking`) the package is left out:
// the owner sets a session's package, or the package that includes it, and
// answers never do. So is it on a project whose package is a bundle, unless
// that bundle is one of its own service's packages, as the First Year Bundle
// is of newborn. With `counted`, only those answers are synced: a detail the
// visitor left as the form showed it says nothing new. A snapshot that isn't
// a JSON object syncs nothing.
function syncedAnswers(
  answersJson: string,
  row: QRow | undefined,
  partnerSubmit: boolean,
  opts: { booking?: boolean; counted?: readonly string[] } = {},
): Record<string, unknown> {
  const a = snapshotAnswers(answersJson);
  const given = (k: string) => (typeof a[k] === "string" ? (a[k] as string).trim() : "");
  const str = (k: string) => (!opts.counted || opts.counted.includes(k) ? given(k) : "");
  const synced: Record<string, unknown> = {};
  const pkg = str("package");
  const bundle = bundleNamed(row?.package);
  const keepsBundle = !!bundle && !isOwnPackage(bundle, row?.service_type);
  if (pkg && pkg !== "Still deciding" && !opts.booking && !keepsBundle) synced.package = pkg;
  const ed = str("eventDate");
  if (ed) synced.event_date = ed;
  const pn = str("partnerFullName");
  // A partner who kept the client's name (the keyed link prefilled it)
  // filled the form in as the client, so its partner's name is theirs.
  // Otherwise their own name is the form's full name, and the partner's name
  // field names the client: the partner's name is filled from the full name,
  // only when it's empty.
  const fullName = given("fullName");
  const keptClientName =
    !!fullName && !!row?.client_name && fullName.toLowerCase() === row.client_name.trim().toLowerCase();
  if (!partnerSubmit || keptClientName) {
    if (pn) synced.partner_name = pn;
  } else if (str("fullName") && !row?.partner_name?.trim()) {
    synced.partner_name = fullName;
  }
  const gc = str("guestCount");
  if (gc && !Number.isNaN(Number(gc))) synced.guest_count = Number(gc);
  return synced;
}

// The synced details whose change is told, as the lines name them.
const TOLD_DETAILS = [
  ["Date", "event_date"],
  ["Partner's name", "partner_name"],
  ["Guest count", "guest_count"],
  ["Package", "package"],
] as const;

// A synced detail in words, so the same day or name written another way isn't
// a different one.
const detailWords = (column: string, value: unknown) =>
  column === "event_date" ? formatEventDate(String(value ?? "")) : String(value ?? "").trim();
const sameDetail = (row: QRow, column: string, value: unknown) =>
  detailWords(column, row[column as keyof QRow]).toLowerCase() === detailWords(column, value).toLowerCase();

// What the activity log and the owner's alert say of each detail on the
// project that applied answers replace with a different one (`synced`, from
// syncedAnswers): "Date was June 12, 2027 on the project, now June 14, 2027."
// A detail the project had none of isn't replaced. The activity log keeps the
// line whatever becomes of the alert: a form sent again after a failed alert
// finds its own values on the project, so the second alert has no line.
function replacedLines(row: QRow, synced: Record<string, unknown>): string[] {
  return TOLD_DETAILS.flatMap(([label, column]) => {
    const was = detailWords(column, row[column]);
    const now = detailWords(column, synced[column]);
    return !was || !now || sameDetail(row, column, synced[column])
      ? []
      : [`${label} was ${was} on the project, now ${now}.`];
  });
}

// What they say instead of each detail that applied answers left as it is,
// though they gave another: "Package stays Premium on the project. They sent
// Essentials." Answers that come after someone else's, with nothing of their
// own to change, write nothing (applyTrusted).
function unappliedLines(row: QRow, synced: Record<string, unknown>): string[] {
  return TOLD_DETAILS.flatMap(([label, column]) => {
    const was = detailWords(column, row[column]);
    const sent = detailWords(column, synced[column]);
    return !sent || sameDetail(row, column, synced[column])
      ? []
      : [`${label} stays ${was || "blank"} on the project. They sent ${sent}.`];
  });
}

// Each detail a write changes on the project, a blank one filled included, as
// the held panel lists it before an Accept: "Date: from June 12, 2027 to June
// 14, 2027".
function detailChanges(row: QRow, patch: Record<string, unknown>): string[] {
  return TOLD_DETAILS.flatMap(([label, column]) => {
    const now = detailWords(column, patch[column]);
    return !now || sameDetail(row, column, patch[column])
      ? []
      : [`${label}: from ${detailWords(column, row[column]) || "blank"} to ${now}`];
  });
}

// Whether a project is booked (isBooked), as a submit read it: by its status
// and its own contract, and a lead in a booking by the booking's too
// (`contractIn`), asked once each however often its row is read again. When
// that can't be read the project counts as booked, so what's agreed is never
// changed by a failed read (reported at warning).
function bookedCheck(contractIn: ContractIn): (row: QRow) => Promise<boolean> {
  const asked = new Map<string, Promise<boolean>>();
  return async (row) => {
    const own = { status: row.status ?? undefined, documents: rowDocuments(row) };
    if (isBooked(own)) return true;
    if (!row.bundle_id || !openLead(own.status)) return false;
    const known = asked.get(row.id);
    if (known) return known;
    const answer = contractIn({ id: row.id, bundleId: row.bundle_id }).catch((err: unknown) => {
      Sentry.captureException(err, { tags: { route: "questionnaire", stage: "booked" }, level: "warning" });
      return true;
    });
    asked.set(row.id, answer);
    return answer;
  };
}

// What the owner's alert says of answers that didn't change a booked project's
// own details, being held, there already or only filling blanks: a line for
// the date and the package they give otherwise (detailsApart), and on a closed
// one for the date. `session` is whether it's a booking's, where the package is
// never theirs to say.
async function keptBeside(row: QRow, coming: Coming, session: boolean): Promise<{ kept?: string[] }> {
  const project = { eventDate: row.event_date, package: row.package, serviceType: row.service_type, session };
  const closed = isClosed(row.status ?? undefined);
  const apart = detailsApart(snapshotAnswers(coming.answers.answersJson), project, { justCame: true });
  const kept = apartLines(closed ? apart.filter((d) => d.id === "eventDate") : apart);
  return kept.length && (closed || (await coming.booked(row))) ? { kept } : {};
}

// Whether a project's answers say anything.
const hasAnswers = (answers: Answers) => Object.values(answers).some((v) => !isBlankAnswer(v));

const isBlank = (v: unknown) => v === null || v === undefined || (typeof v === "string" && !v.trim());

// The fields a project takes from answers only while it has none: its
// service, and (not from the partner) the client's email and name.
function blankFields(row: QRow, a: AnswersIn, partnerSubmit: boolean): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (!row.service_type && a.service) patch.service_type = a.service;
  if (!partnerSubmit) {
    if (!row.email && a.email) patch.email = a.email;
    if (!row.client_name && a.name) patch.client_name = a.name;
  }
  return patch;
}

// Lists a questionnaire's plan PDF on its project.
function listPlanPdf(id: string, pdf: AnswersIn["pdf"]): Promise<void> {
  if (!pdf) return Promise.resolve();
  return addDocument(id, { label: pdf.label, type: "questionnaire-pdf", url: pdf.url, uploadedBy: "julian" });
}

// What answers trusted on a project, or accepted onto it, make of it.
type Join = {
  // Whether the project had answers, and the merge with them.
  had: boolean;
  merged: Merged;
  // The project's answers after it.
  saved: Answers;
  // Whether that says anything new, there or in the project's own details
  // (`details`), with a line for each detail it replaces (replacedLines), and
  // one for each it leaves when none of it is written (unappliedLines).
  changes: boolean;
  details: boolean;
  replaced: string[];
  unapplied: string[];
  // A line for each one a booked project or a surprise keeps either way
  // (apartLines), and the project's own word on it, by question id, which is
  // what a plan PDF drawn from these answers says.
  kept: string[];
  keeps: Answers;
  // The answers as the sender's own form read them, by the package they gave:
  // what the required questions are checked on.
  asked: Answers;
  // The date it gives a project that had none, or another.
  dateSet?: string;
  // The columns to write, none when nothing is new.
  patch: Record<string, unknown>;
};

// Joins answers to a project as it was read. On one with no answers they're
// saved as they came. On one with some they go through the merge
// (mergeAnswers), and when that changes nothing the answers and the time they
// came stay as they are. The answers that count as the sender's own word
// (Merged.counted) are synced onto the project, whatever was there, and its
// blank fields filled. The partner's are read from their side
// (partnerSubmitOf). `at` is when they came. `packageName` is the session's
// real package on a booking, where the package is never synced. On a booked
// project whose answers came by themselves (`keepsBooked`), its date, when it
// names a day (dayWritten, a range among them), and its package stay what was
// agreed: the answers are saved whole, and the project says its own. A closed
// one (`keepsDate`) keeps whatever date it has. Except a package that makes it
// a surprise,
// which is written with the answers that tell of it, so its partner is kept
// out from that same write (isSurprise in src/lib/bundles.ts). Answers the
// owner accepts are never kept from it.
//
// On a surprise already, sent by anyone but its client signed in
// (`keepsSurprise`), whoever sent them may be the person being proposed to,
// who picks another package in good faith and would end it. So its package is
// never written, nor is a date over one that names a day, booked or not, and the answers
// it had are read by its own package, so none goes with the one they picked. A
// session's package is told apart from what the session really is, since a
// booking's own names the whole bundle. Its short form opens with a guest count
// only when another form's thank-you carried one there, and that one isn't among
// the visitor's changes. Where the answers had none it's saved with them, so it
// fills a blank one on the project too, and never replaces one.
function joinAnswers(
  row: JoinRow,
  a: AnswersIn,
  sent: Sent,
  form: AnswersForm,
  at: string,
  opts: {
    booking: boolean;
    packageName?: string;
    keepsBooked?: boolean;
    keepsDate?: boolean;
    keepsSurprise?: boolean;
  },
): Join {
  const stored = snapshotAnswers(row.questionnaire_snapshot ?? undefined) as Answers;
  const had = hasAnswers(stored);
  const known = projectDetails(
    {
      clientName: row.client_name,
      email: row.email,
      phone: row.phone,
      partnerName: row.partner_name,
      eventDate: row.event_date,
      guestCount: row.guest_count,
    },
    opts.packageName,
  );
  let merged = mergeAnswers(form, stored, sent, known);
  const asked = merged.read;
  const partnerSubmit = partnerSubmitOf(row, a.email);
  const { keepsBooked, keepsDate, keepsSurprise } = opts;
  const carried = keepsSurprise && isBlank(row.guest_count) && isBlankAnswer(stored.guestCount) ? ["guestCount"] : [];
  // One the merge left out, since another answer hides its question, says
  // nothing of the project.
  const syncedFrom = ({ counted, saved }: Merged) => {
    const says = [...counted, ...carried];
    return syncedAnswers(a.answersJson, row, partnerSubmit, {
      booking: opts.booking,
      counted: had ? says.filter((id) => Object.hasOwn(saved, id)) : says,
    });
  };
  let synced = syncedFrom(merged);
  const own = {
    eventDate: row.event_date,
    package: keepsSurprise && opts.booking ? opts.packageName : row.package,
    serviceType: row.service_type,
  };
  const picked = merged.counted.includes("package") ? sent.answers.package : undefined;
  const wrote = { eventDate: synced.event_date, package: keepsSurprise ? picked : synced.package };
  const agreed = keepsBooked || keepsSurprise;
  const apart =
    agreed || keepsDate
      ? detailsApart(wrote, own, { justCame: true }).filter((d) =>
          d.id === "eventDate"
            ? keepsDate || !!dayWritten(row.event_date)
            : keepsSurprise || (keepsBooked && !namesSurprise(d.wrote)),
        )
      : [];
  const standing = new Set<DetailApart["id"]>([...apart.map((d) => d.id), ...(keepsSurprise ? ["package" as const] : [])]);
  if (standing.size) {
    merged = mergeAnswers(form, stored, { ...sent, standing: [...standing] }, known);
    synced = syncedFrom(merged);
  }
  for (const id of standing) delete synced[id === "eventDate" ? "event_date" : "package"];
  const answers = !had || merged.changes.length > 0;
  const details = Object.entries(synced).some(([column, value]) => !sameDetail(row, column, value));
  const changes = answers || details;
  return {
    had,
    merged,
    asked,
    saved: had ? merged.saved : sent.answers,
    changes,
    details,
    replaced: replacedLines(row, synced),
    unapplied: unappliedLines(row, synced),
    kept: apartLines(apart),
    keeps: Object.fromEntries(apart.map((d) => [d.id, own[d.id] ?? ""])),
    ...dateGiven(row, synced),
    patch: {
      ...(answers
        ? { questionnaire_snapshot: had ? JSON.stringify(merged.saved) : a.answersJson, questionnaire_at: at }
        : {}),
      ...(changes ? synced : {}),
      ...blankFields(row, a, partnerSubmit),
    },
  };
}

// The date a write gives a project that had none, or another.
function dateGiven(row: QRow, written: Record<string, unknown>): { dateSet?: string } {
  const date = written.event_date;
  return typeof date === "string" && !sameDetail(row, "event_date", date) ? { dateSet: date } : {};
}

// The date answers that were all there already give the project, when it's the
// one the project has: what the send that put it there would have said.
function dateThere(row: QRow, a: AnswersIn): { dateSet?: string } {
  const date = snapshotAnswers(a.answersJson).eventDate;
  return typeof date === "string" && date.trim() && sameDetail(row, "event_date", date) ? { dateSet: date.trim() } : {};
}

// Writes joined answers, only while the row is still as it was read: a filter
// on its updated_at fits in the request where the answers themselves might
// not. Says whether it wrote. Writes nothing for nothing new.
async function writeJoined(row: JoinRow, patch: Record<string, unknown>): Promise<boolean> {
  if (!Object.keys(patch).length) return true;
  const write = db().from(TABLE).update({ ...patch, updated_at: nowIso() }).eq("id", row.id);
  const { data, error } = await (
    row.updated_at ? write.eq("updated_at", row.updated_at) : write.is("updated_at", null)
  ).select("id");
  if (error) throw error;
  return !!data?.length;
}

// Runs a step that follows answers once they're written. It undoes nothing: a
// failure is reported. Says whether it went through.
async function onceWritten(route: string, stage: string, run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage } });
    return false;
  }
}

// What follows applied answers, before their plan PDF is listed: Booked or
// later moves to planning.
async function moveToPlanning(row: QRow): Promise<void> {
  if (statusRank(row.status ?? undefined) >= statusRank("booked")) {
    await advanceStatus(row.id, "planning", "Questionnaire submitted");
  }
}

// Whether a project lists a plan PDF by this name that is as new as its
// answers, so the same answers sent again don't list a second.
function planListed(row: JoinRow, label: string): boolean {
  const came = Date.parse(row.questionnaire_at ?? "");
  return rowDocuments(row).some(
    (d) => d.type === "questionnaire-pdf" && d.label === label && Date.parse(d.uploadedAt ?? "") >= came,
  );
}

// A project's snapshot is blank: the filter a fill is guarded by.
const BLANK_SNAPSHOT = 'questionnaire_snapshot.is.null,questionnaire_snapshot.eq.""';

// Fills a project that has no answers, in one write guarded on the snapshot
// still being blank: the snapshot, each synced field only where it's empty,
// and the blank fields. The status stays. The plan PDF is listed, since
// these are its first answers. Says whether it gave the project its date.
// Null, with nothing written, when answers arrived meanwhile. A PDF that
// couldn't be listed is reported as that and is the caller's to delete
// (`unlistedPdf`): the answers are on the project either way.
async function fillAnswers(row: QRow, a: AnswersIn): Promise<{ dateSet?: string; unlistedPdf?: string } | null> {
  const partnerSubmit = partnerSubmitOf(row, a.email);
  const ts = nowIso();
  const patch: Record<string, unknown> = {
    questionnaire_snapshot: a.answersJson,
    questionnaire_at: ts,
    updated_at: ts,
  };
  for (const [column, value] of Object.entries(syncedAnswers(a.answersJson, row, partnerSubmit))) {
    if (isBlank(row[column as keyof QRow])) patch[column] = value;
  }
  Object.assign(patch, blankFields(row, a, partnerSubmit));
  const { data, error } = await db().from(TABLE).update(patch).eq("id", row.id).or(BLANK_SNAPSHOT).select("id");
  if (error) throw error;
  if (!data?.length) return null;
  return { ...dateGiven(row, patch), ...(await listFirstPlan(row.id, a.pdf)) };
}

// Lists the plan PDF of a project's first answers, once they're saved.
async function listFirstPlan(id: string, pdf: AnswersIn["pdf"]): Promise<{ unlistedPdf?: string }> {
  const listed = await onceWritten("questionnaire", "list-pdf", () => listPlanPdf(id, pdf));
  return pdf && !listed ? { unlistedPdf: pdf.url } : {};
}

// Attach a questionnaire submission to its project (creating one when the
// address has none to land on), and say what became of the answers
// (QuestionnaireCapture), or why they weren't taken (AnswersRefused). Lands
// where landFormProject says. Trusted there (trustOn), the answers join the
// project's (applyTrusted). Otherwise, and on a new project, they're checked
// by themselves before anything more is read, so a refusal never says whether
// there's a project or it has answers. A new project takes them as they came.
// Keyless, they fill a project with no answers (fillAnswers), or are held
// (holdAnswers) when it has some or gained some meanwhile, unless it has or
// holds the very same ones (sameAnswersOn), as a form sent twice does. A
// booking's session is never filled (attachOnBooking), nor is a project
// landFormProject couldn't check (`unread`): the answers are held, whoever
// sent them. When the project the link named can't be read, a form with its
// key or a sign-in may have left out what the project has already, so it isn't
// refused for that.
//
// A form that opened signed in with the project's answers may have cleared
// some, and only the project's client or partner may do that. Sent without
// their sign-in, it's refused before anything of the project's answers is
// looked at (`signed-out`), rather than keep what they took out. One whose
// link's key is good, but whose address isn't one of the project's people's,
// was told which questions it may leave blank, so what's missing is laid to
// the address (`email`). On a booked project the date and the package they give
// otherwise are never its own (keepsBooked in joinAnswers), and the capture says
// so whatever became of the answers. On a surprise neither are the ones that
// come without its client's sign-in, whatever its stage (`keepsSurprise`
// there). Throws when the store fails, holding included.
export async function attachQuestionnaire(input: {
  name?: string;
  email: string;
  service?: string;
  sent: SentQuestionnaire;
  checks: QuestionnaireChecks;
  drawPlan: DrawPlan;
  // The id the form's link posted (a created project's completion link):
  // attached there when the email is the project's client's or partner's.
  projectId?: string;
  trust?: FormTrust;
  // Whether the project it lands on is a booking's session, what package that
  // session is, whether its booking's contract books it, and whether it's a
  // surprise its partner must not reach.
  findBooking: FindBooking;
  sessionPackage: SessionPackage;
  contractIn: ContractIn;
  surprises: SurpriseCheck;
}): Promise<QuestionnaireCapture | AnswersRefused | null> {
  if (!isClientsStoreConfigured()) return null;
  const { sent, checks, trust } = input;
  const email = normalizeEmail(input.email);
  const service = input.service || null;
  const answersJson = JSON.stringify(sent.answers);
  const answers: AnswersIn = { email, name: input.name, service, answersJson };
  const hasSession = !!trust?.sessionEmail?.trim();
  const showedTheirs = openedSignedIn(sent.opened, input.projectId);
  if (showedTheirs && !hasSession) return { refused: "signed-out" };
  const { row: existing, byId, unread, failed, named, others } = await landFormProject<QRow>(
    questionnaireProjection,
    email,
    service,
    input.projectId,
    "questionnaire",
    input.surprises,
  );
  // A sign-in the store couldn't be asked about isn't told it ended: those
  // answers are held (`unread`), or go where their address leads (`failed`).
  if (showedTheirs && !unread && !failed && !(named && signedInOn(named, trust))) return { refused: "signed-out" };
  const mayHave = failed && (!!trust?.keyFor || hasSession);
  const passedOver =
    !byId &&
    !!named &&
    trust?.keyFor === named.id &&
    hasAnswers(snapshotAnswers(named.questionnaire_snapshot ?? undefined) as Answers);
  const problem = mayHave || passedOver ? checks.posted : checks.own;
  const own: AnswersRefused | null = problem
    ? { refused: "problem", problem }
    : passedOver && checks.own
      ? { refused: "email" }
      : null;
  const coming: Coming = { ...input, answers, own, booked: bookedCheck(input.contractIn) };
  // Answers let through with a question missing have no plan PDF.
  const drawOwn = async () => (checks.own ? undefined : input.drawPlan(sent.shownBy));

  if (!existing) {
    if (own) return own;
    const pdf = await drawOwn();
    const ts = nowIso();
    const synced = syncedAnswers(answersJson, undefined, false);
    const { data, error } = await db()
      .from(TABLE)
      .insert({
        client_name: input.name || null,
        email,
        status: "new-inquiry",
        service_type: service,
        source: "questionnaire",
        questionnaire_snapshot: answersJson,
        questionnaire_at: ts,
        ...synced,
        status_history: [{ status: "new-inquiry", changedAt: ts, note: "Questionnaire submitted" }],
        created_at: ts,
        updated_at: ts,
      })
      .select("id")
      .single();
    if (error) throw error;
    const id = data.id as string;
    const unlisted = await listFirstPlan(id, pdf);
    const trusted = trustOn({ id, email }, false, email, trust);
    return {
      id,
      outcome: "applied",
      created: true,
      ...(trusted ? { trusted } : {}),
      others,
      ...dateGiven({ id }, synced),
      ...unlisted,
    };
  }

  const id = existing.id;
  const trusted = unread ? undefined : trustOn(existing, byId, email, trust);
  const landing = await landingBooking(existing.bundle_id, input.findBooking, "questionnaire", "hold-target");
  if (trusted && (byId || landing.kind === "none")) {
    const booking = landing.kind !== "none";
    const applied = await applyTrusted(existing, trusted, coming, { booking, named: byId });
    if ("refused" in applied) return applied;
    const tag = landing.kind === "booking" ? { booking: landing.booking } : {};
    return { ...applied, created: false, trusted, others, ...tag };
  }
  if (own) return own;
  answers.pdf = await drawOwn();
  if (landing.kind !== "none") return attachOnBooking(existing, byId, trusted, landing, coming, others);
  const kept = await keptBeside(existing, coming, false);
  // Answers that make it a surprise, on a project with another package, aren't
  // filled in: only the package keeps its partner from them (isSurprise), and a
  // submit without the link never changes that.
  const wants = snapshotAnswers(answersJson).package;
  const tellsSurprise =
    typeof wants === "string" && namesSurprise(wants) && !isBlank(existing.package) && !namesSurprise(existing.package);
  const filled =
    !unread && !tellsSurprise && isBlank(existing.questionnaire_snapshot) ? await fillAnswers(existing, answers) : null;
  if (filled) return { id, outcome: "filled", created: false, others, ...kept, ...filled };
  // Its partner is still on it until they're accepted.
  const warns = tellsSurprise && !isBlank(existing.partner_email) ? { tellsSurprise: true as const } : {};
  const same = await sameAnswersOn([id], answers);
  if (same) return { id, created: false, others, ...kept, ...warns, ...thereAlready(same, answers, existing) };
  const { replacedPdf } = await holdAnswers(id, {
    snapshot: answersJson,
    service,
    pdf: answers.pdf?.url ?? null,
  });
  return { id, outcome: "held", created: false, others, ...kept, ...warns, ...(replacedPdf ? { replacedPdf } : {}) };
}

// A questionnaire on its way to a project: what was sent, as the capture
// applies it (`answers`), the refusal when it can't be taken by itself
// (`own`), and whether a project it may go to is booked (bookedCheck).
type Coming = Pick<
  Parameters<typeof attachQuestionnaire>[0],
  "sent" | "checks" | "drawPlan" | "trust" | "sessionPackage" | "surprises"
> & { answers: AnswersIn; own: AnswersRefused | null; booked: (row: QRow) => Promise<boolean> };

// Joins trusted answers to a project's (joinAnswers), on the project its link
// named (`named`) or the one it landed on otherwise. What the visitor changed
// from what the form opened with is taken at its word only on the first, and
// what a signed-in form showed them only while the sign-in is the project's
// client's or partner's, not a surprise's partner's, who landFormProject took
// off the row. Those answers are refused when they'd change ones that aren't
// what the form opened with any more; when there's nothing to change, they're
// a repeat, and the project keeps its own, with a line for each detail they
// gave otherwise. The files such a form showed them
// may be another questionnaire's, so the ones the project lists pass the check
// (answersProblem in src/lib/form-body.ts).
//
// Everything is written at once, while the row is still as it was read, and
// anything written meanwhile is read and joined again (anotherTry):
// the checks and the plan PDF go by the answers as they'll stand. A set held
// for review for the same questionnaire loses what these answered in that same
// write (leftOfHeld), so none of it is ever out of the project, and an Accept
// of it that hasn't written yet finds newer answers and stands down. Then
// Booked or later moves to planning and the plan PDF is listed, unless nothing
// changed and the one there is as new as the answers. What became of the held
// set, the details these replaced, and the ones a booked project or a surprise
// kept (`keepsBooked` and `keepsSurprise` in joinAnswers), are noted in the
// activity log. Whether they may change a surprise goes by the sign-in alone,
// since the client's own form posts the link's key signed in too; a check that
// can't be read counts as a surprise (SurpriseCheck). On one that has or had
// a partner, such a send is never refused for a question left blank: its short
// form doesn't show the ones about the proposal, nor does a full one left open
// since before it was a surprise, and naming one would tell what the project
// is. The answers are saved by then, whatever fails after them (onceWritten).
// On a booking's session (`booking`) the package isn't synced.
async function applyTrusted(
  landed: QRow,
  trusted: TrustedBy,
  coming: Coming,
  on: { booking: boolean; named: boolean },
): Promise<
  | AnswersRefused
  | Pick<
      QuestionnaireCapture,
      | "id"
      | "outcome"
      | "joined"
      | "clearedHeld"
      | "stillHeld"
      | "replaced"
      | "unapplied"
      | "kept"
      | "dateSet"
      | "unlistedPdf"
      | "mayTell"
    >
> {
  const { sent, checks, answers: a } = coming;
  const { form, answers } = sent;
  const changed = on.named ? sent.changed : undefined;
  const opened = on.named && signedInOn(landed, coming.trust) ? sent.opened : undefined;
  const posted = on.named ? sent.booking : undefined;
  const byClient = !!signedInOn({ email: landed.email }, coming.trust);
  const sessionPackage = on.booking ? (posted ? posted.package : await coming.sessionPackage(landed.id)) : undefined;
  for (let tried = 0; await anotherTry(tried); tried++) {
    const read = await readProjectRow<JoinRow>(landed.id, joinProjection);
    if (!read) throw new Error("The project the answers go to wasn't found.");
    const row: JoinRow = { ...read, partner_email: landed.partner_email };
    const keepsSurprise = !byClient && (await coming.surprises([row.id])).has(row.id);
    const mayTell = keepsSurprise && hadPartner({ partnerEmail: read.partner_email, statusHistory: read.status_history });
    const join = joinAnswers(row, a, { answers, changed, ...(opened ? { opened: opened.ids } : {}) }, form, nowIso(), {
      booking: on.booking,
      packageName: on.booking ? sessionPackage : (row.package ?? undefined),
      keepsBooked: await coming.booked(row),
      keepsDate: isClosed(row.status ?? undefined),
      keepsSurprise,
    });
    const { had, merged } = join;
    const stale = !!opened && opened.seen !== answersSeen(row.questionnaire_snapshot);
    if (stale && (!had || merged.changes.length)) return { refused: "changed" };
    if (!had && coming.own && !(mayTell && coming.own.refused === "problem")) return coming.own;
    const stored = opened && (snapshotAnswers(row.questionnaire_snapshot ?? undefined) as Answers);
    const problem = mayTell ? checks.posted : had ? checks.joined(join.asked, stored) : null;
    if (problem) return { refused: "problem", problem };
    // First answers are read as they were shown, but for a detail the visitor
    // left alone, where the project's own word stands. The plan PDF says what
    // a booked project keeps. The owner's alert reads them by the package they
    // gave, so nothing they wrote is left out of it, under the project's date.
    const asShown = had
      ? join.asked
      : {
          ...sent.shownBy,
          ...Object.fromEntries(
            Object.entries(merged.read).filter(([id]) => !isBlankAnswer(answers[id]) && !merged.counted.includes(id)),
          ),
        };
    const planned = { ...(had ? merged.read : asShown), ...join.keeps };
    const pdf = !had && checks.own ? undefined : await coming.drawPlan(planned);
    const held = stale ? heldBeside(row) : heldAfter(row, a.service, form, join);
    if (!(await writeJoined(row, stale ? {} : { ...join.patch, ...held.patch }))) continue;

    const changes = join.changes && !stale;
    if (held.cleared) await noteHeld(row.id, heldReplacedLine(held.cleared.at, trusted.by), "questionnaire");
    else if (held.still && (changes || held.patch)) {
      await noteHeld(row.id, stillHeldLine(held.still.at), "questionnaire");
    }
    const replaced = changes ? join.replaced : [];
    if (replaced.length) {
      await noteHeld(row.id, `Changed by the questionnaire. ${replaced.join(" ")}`, "questionnaire", "replaced-note");
    }
    const unapplied = stale ? join.unapplied : [];
    const { kept } = join;
    const left = [...unapplied, ...kept];
    if (left.length) {
      await noteHeld(row.id, `Not changed by the questionnaire. ${left.join(" ")}`, "questionnaire", "unapplied-note");
    }
    await onceWritten("questionnaire", "status", () => moveToPlanning(row));
    const asNew = !!pdf && !changes && planListed(row, pdf.label);
    const listed = !!pdf && !asNew && (await onceWritten("questionnaire", "list-pdf", () => listPlanPdf(row.id, pdf)));
    // Whatever the form says it opened with: after a failed alert and a reload
    // it opens without the answer the first send cleared.
    const cleared = (opened && changed ? changed : []).filter((id) => isBlankAnswer(answers[id]));
    const details = join.details && !stale;
    const repeat = had && !merged.changes.length && !details && merged.counted.length + cleared.length > 0;
    return {
      id: row.id,
      outcome: "applied",
      joined: {
        saved: join.saved,
        read: { ...asShown, ...(join.keeps.eventDate ? { eventDate: join.keeps.eventDate } : {}) },
        theirs: ownsProject(row, a.email),
        ...(had
          ? {
              had: {
                at: row.questionnaire_at || undefined,
                changes: merged.changes,
                cleared,
                details,
                repeat,
              },
            }
          : {}),
      },
      ...(held.cleared ? { clearedHeld: held.cleared } : {}),
      ...(held.still ? { stillHeld: held.still } : {}),
      ...(replaced.length ? { replaced } : {}),
      ...(unapplied.length ? { unapplied } : {}),
      ...(kept.length ? { kept } : {}),
      ...(repeat ? dateThere(row, a) : join.dateSet && !stale ? { dateSet: join.dateSet } : {}),
      ...(pdf && !listed ? { unlistedPdf: pdf.url } : {}),
      ...(mayTell ? { mayTell } : {}),
    };
  }
  throw new Error("The project kept changing while the answers were saved.");
}

// What trusted answers make of a set held for review beside the ones they
// join: still there (`still`), or cleared (`cleared`), with the columns to
// write when it changes.
type HeldAfter = {
  still?: { at: string };
  cleared?: { at: string; pdf?: string };
  patch?: Record<string, unknown>;
};

// A held set left as it is.
function heldBeside(row: JoinRow): HeldAfter {
  const at = row.questionnaire_pending_at;
  return at ? { still: { at } } : {};
}

// A held set less what the joined answers settled or now say too
// (leftOfHeld). What's left keeps its own day, questionnaire and plan PDF; a
// set with nothing left goes. One that answers another questionnaire is left
// whole.
function heldAfter(row: JoinRow, service: string | null | undefined, form: AnswersForm, join: Join): HeldAfter {
  const at = row.questionnaire_pending_at;
  const beside = heldBeside(row);
  if (!at || (row.questionnaire_pending_service && row.questionnaire_pending_service !== service)) return beside;
  const left = heldLeft(row.questionnaire_pending ?? "", form, { saved: join.saved, settled: join.merged.settled });
  if (left === null) {
    const pdf = row.questionnaire_pending_pdf;
    return {
      cleared: pdf ? { at, pdf } : { at },
      patch: {
        questionnaire_pending: null,
        questionnaire_pending_service: null,
        questionnaire_pending_at: null,
        questionnaire_pending_pdf: null,
      },
    };
  }
  return left === row.questionnaire_pending ? beside : { ...beside, patch: { questionnaire_pending: left } };
}

// A held set's snapshot less what the client's or partner's own answers
// settled or now say too (leftOfHeld): the same one when they took nothing,
// null when nothing is left.
function heldLeft(snapshot: string, form: AnswersForm, merged: Parameters<typeof leftOfHeld>[2]): string | null {
  const held = snapshotAnswers(snapshot) as Answers;
  const left = leftOfHeld(form, held, merged);
  if (!left) return null;
  const taken = Object.keys(held).some((id) => !isBlankAnswer(held[id]) && !Object.hasOwn(left, id));
  return taken ? JSON.stringify(left) : snapshot;
}

// Where answers are already: on the project (`waiting` false) or held there.
type AnswersThere = { id: string; waiting: boolean; otherWaiting: boolean };

// The first of these projects that has or holds these very answers for their
// questionnaire already: every one posted is there with the same value
// (answersWithin). A project's own answers come before a set waiting for
// review (`waiting`) on any of them, and say whether a different set waits on
// that project (`otherWaiting`). Read afresh, so a form sent twice at once
// finds what its first send wrote. A failed read is reported at warning and
// finds none, so the answers are held.
async function sameAnswersOn(
  ids: readonly string[],
  a: AnswersIn,
): Promise<AnswersThere | undefined> {
  type Row = {
    id: string;
    service_type?: string | null;
    questionnaire_snapshot?: string | null;
    questionnaire_pending?: string | null;
    questionnaire_pending_service?: string | null;
  };
  try {
    const { data, error } = await readWithOptionalColumns(
      () =>
        "id, service_type, questionnaire_snapshot" +
        (pendingGroup.present ? ", questionnaire_pending, questionnaire_pending_service" : ""),
      (sel) => db().from(TABLE).select(sel).in("id", [...ids]),
    );
    if (error) throw error;
    const read = rowsOf<Row>(data);
    const rows = ids.flatMap((id) => read.filter((r) => r.id === id));
    const has = (service: string | null | undefined, snapshot: string | null | undefined) =>
      (!service || service === a.service) && answersWithin(a.answersJson, snapshot ?? undefined);
    const own = rows.find((r) => has(r.service_type, r.questionnaire_snapshot));
    if (own) {
      const pending = own.questionnaire_pending ?? undefined;
      return { id: own.id, waiting: false, otherWaiting: !isBlank(pending) && !sameAnswers(a.answersJson, pending) };
    }
    const held = rows.find((r) => has(r.questionnaire_pending_service, r.questionnaire_pending));
    return held && { id: held.id, waiting: true, otherWaiting: false };
  } catch (err) {
    Sentry.captureException(err, { tags: { route: "questionnaire", stage: "same-answers" }, level: "warning" });
    return undefined;
  }
}

// What a capture answers for answers that were there already, on `row` or held
// there: nothing written, and their plan PDF listed nowhere.
function thereAlready(
  same: AnswersThere,
  a: AnswersIn,
  row: QRow,
): Pick<QuestionnaireCapture, "outcome" | "waiting" | "otherWaiting" | "unlistedPdf" | "dateSet"> {
  return {
    ...(same.waiting ? { outcome: "held", waiting: true } : { outcome: "already", ...dateThere(row, a) }),
    ...(same.otherWaiting ? { otherWaiting: true } : {}),
    ...(a.pdf ? { unlistedPdf: a.pdf.url } : {}),
  };
}

// A booking's sessions as the questionnaire's choices read them: those with
// the landing session's pair (sameBooking), in session order, and every
// session's name in the booking (sessionNames over all of them). A session
// left out is reported (reportBookingPair). A failed read is reported at
// warning and answers undefined, so the answers are held where they landed.
async function sessionsForAnswers(
  landing: QRow,
  bookingId: string,
): Promise<{ same: ClientRecordFull[]; names: Map<string, string> } | undefined> {
  try {
    const sessions = sessionOrder(await listBookingMembers(bookingId));
    const self = sessions.find((s) => s.id === landing.id) ?? {
      email: landing.email ?? undefined,
      partnerEmail: landing.partner_email ?? undefined,
    };
    const same = sameBooking(self, sessions);
    if (same.length < sessions.length) reportBookingPair("questionnaire");
    return { same, names: sessionNames(sessions) };
  } catch (err) {
    Sentry.captureException(err, { tags: { route: "questionnaire", stage: "hold-target" }, level: "warning" });
    return undefined;
  }
}

// The other open projects an alert names after the answers went to another
// session than the one they landed on (`to`): the landing's other candidates
// without that session, and the landing session itself while it's open.
function othersAfterMove(landing: QRow, to: string, others: readonly OtherProject[]): OtherProject[] {
  const rest = others.filter((o) => o.id !== to);
  return sessionOpen(landing.status ?? undefined) ? [otherProject(landing), ...rest] : rest;
}

// Answers that landed on a booking's session, which are never filled in
// without the session's link. Trusted by its key, or by the couple signed in
// with the link naming this session, they're applied here, without the
// package. Trusted by the sign-in alone, they're applied to the booking's
// first open session of the form's service with no answers (answerTarget),
// else held. Without trust they're held: here when the link named this
// session, else on the session the hold picks (holdTarget), else here. A
// held set is never trusted, so the poster's answer reads as held. Answers
// one of the sessions has already (sameAnswersOn), as a form sent twice has,
// go to no other: nothing is written, and ones waiting for review aren't held
// again. Every choice is made among the sessions with this session's pair
// (sessionsForAnswers); when those can't be read (or the booking couldn't,
// `unread`), the answers are held here. Those that come through the session's
// own link are attachQuestionnaire's.
async function attachOnBooking(
  landing: QRow,
  byId: boolean,
  trusted: TrustedBy | undefined,
  on: Exclude<LandingBooking, { kind: "none" }>,
  coming: Coming,
  others: OtherProject[],
): Promise<QuestionnaireCapture | AnswersRefused> {
  const { answers } = coming;
  const booking = on.kind === "booking" ? on.booking : undefined;
  const tag = booking ? { booking } : {};
  let sessions = booking ? await sessionsForAnswers(landing, booking.id) : undefined;
  const service = answers.service ?? null;
  const today = studioToday();
  // This session first, then the rest in session order.
  const rest = (sessions?.same ?? []).map((s) => s.id).filter((id) => id !== landing.id);
  const same = await sameAnswersOn([landing.id, ...rest], answers);
  // The session they're on or held on, and the details it keeps.
  const rowOn = (id: string): QRow => {
    const session = id === landing.id ? undefined : sessions?.same.find((s) => s.id === id);
    return session ? joinRowOf(session) : landing;
  };
  const keptOn = (id: string) => keptBeside(rowOn(id), coming, true);
  const already = async (found: AnswersThere): Promise<QuestionnaireCapture> => {
    const session = sessions?.same.find((s) => s.id === found.id);
    const name = sessions?.names.get(found.id) ?? (session && sessionName(session));
    return {
      id: found.id,
      created: false,
      others: found.id === landing.id ? others : othersAfterMove(landing, found.id, others),
      ...tag,
      ...(name ? { session: { id: found.id, name } } : {}),
      ...(await keptOn(found.id)),
      ...thereAlready(found, answers, rowOn(found.id)),
    };
  };
  if (same && !same.waiting) return { ...(await already(same)), ...(trusted ? { trusted } : {}) };
  if (trusted && sessions) {
    const target = answerTarget(sessions.same, service, today);
    let row: QRow | null = null;
    if (target) {
      try {
        row = target.id === landing.id ? landing : await readProjectRow<QRow>(target.id, questionnaireProjection);
      } catch (err) {
        Sentry.captureException(err, { tags: { route: "questionnaire", stage: "hold-target" }, level: "warning" });
        sessions = undefined;
      }
    }
    if (row) {
      const applied = await applyTrusted(row, trusted, coming, { booking: true, named: false });
      if ("refused" in applied) return applied;
      const moved = row.id !== landing.id;
      return {
        ...applied,
        created: false,
        trusted,
        others: moved ? othersAfterMove(landing, row.id, others) : others,
        ...tag,
      };
    }
  }
  if (same) return already(same);
  const holder = !byId && sessions ? holdTarget(sessions.same, service, today) : undefined;
  const holdId = holder?.id ?? landing.id;
  const { replacedPdf } = await holdAnswers(holdId, {
    snapshot: answers.answersJson,
    service,
    pdf: answers.pdf?.url ?? null,
  });
  const moved = holdId !== landing.id;
  return {
    id: holdId,
    outcome: "held",
    created: false,
    others: moved ? othersAfterMove(landing, holdId, others) : others,
    ...tag,
    ...(moved && holder ? { session: { id: holdId, name: sessions?.names.get(holdId) ?? sessionName(holder) } } : {}),
    ...(await keptOn(holdId)),
    ...(replacedPdf ? { replacedPdf } : {}),
  };
}

// ── Answers held for review ──
//
// Keyless questionnaire answers onto a project that has answers, or onto any
// session of a booking, wait in the four questionnaire_pending columns until
// the owner accepts (onto that project, or onto another open session of the
// booking for the same service) or discards them. The couple's own trusted
// answers for that project take out of the set only what they answered
// (heldAfter), and the rest waits on. Held and claimed through hold_answers
// and take_held_answers (supabase/schema.sql), one statement each, and
// changed only while the row is as it was read, so two submits, or a submit
// and the owner, can't cross.

// A held set: the answers (JSON keyed by field id), the questionnaire they
// answer and their stored plan PDF.
export type HeldAnswers = { snapshot: string; service: string | null; pdf: string | null };

// The route that accepts and discards held answers, as its failures are
// tagged.
const HELD_ROUTE = "admin/questionnaire/held";

// The day held answers came, as the activity log and the alerts name it.
function heldDay(at: string): string {
  return formatHumanDate(at, { timeZone: STUDIO_TIME_ZONE }) || at;
}

// What the activity log and the owner's alert say when trusted answers
// replace a held set: sent with the project's link (`key`) or by the couple
// signed in (`session`).
export function heldReplacedLine(at: string, by: TrustedBy["by"]): string {
  return `Answers held on ${heldDay(at)} were replaced by these, sent ${by === "key" ? "with the link" : "while signed in"}.`;
}

// What the activity log and the owner's alert say when some of a held set is
// left after trusted answers came in.
export function stillHeldLine(at: string): string {
  const day = formatHumanDate(at, { timeZone: STUDIO_TIME_ZONE, withYear: false }) || at;
  return `Some answers held on ${day} are still waiting for your review.`;
}

// Adds a note about held or replaced answers to the activity log. A side
// effect: a failure is reported at warning and never undoes what the note is
// about.
async function noteHeld(id: string, note: string, route: string, stage = "held-note"): Promise<void> {
  try {
    await addNote(id, note);
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage }, level: "warning" });
  }
}

// Holds a set on a project, replacing any set held there, in one statement,
// and answers the replaced set's plan PDF for the caller to delete. Only
// `updated_at` changes beside the four columns. Throws when there's no such
// project or the store fails.
export async function holdAnswers(id: string, held: HeldAnswers): Promise<{ replacedPdf?: string }> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) throw new Error("No project to hold the answers on.");
  const { data, error } = await db().rpc("hold_answers", {
    p_id: id,
    p_snapshot: held.snapshot,
    p_service: held.service,
    p_pdf: held.pdf,
  });
  if (error) throw error;
  const rows = rowsOf<{ replaced_pdf?: string | null }>(data);
  if (!rows.length) throw new Error("No project to hold the answers on.");
  return rows[0].replaced_pdf ? { replacedPdf: rows[0].replaced_pdf } : {};
}

// Claims the held set shown at `at` (questionnairePendingAt, exactly as read):
// clears the four columns and answers what they held, in one statement. Null
// when nothing is held, newer answers replaced the set since, or `at` isn't a
// time.
export async function takeHeldAnswers(id: string, at: string): Promise<HeldAnswers | null> {
  if (!isClientsStoreConfigured() || !isRecordId(id) || Number.isNaN(Date.parse(at))) return null;
  const { data, error } = await db().rpc("take_held_answers", { p_id: id, p_at: at });
  if (error) throw error;
  const row = rowsOf<{ snapshot?: string | null; service?: string | null; pdf?: string | null }>(data)[0];
  if (!row) return null;
  return { snapshot: row.snapshot ?? "", service: row.service ?? null, pdf: row.pdf ?? null };
}

// When the set held on a project came, or undefined when none is (or its
// columns don't exist yet, or the id can't be a project's).
async function heldAtOf(id: string): Promise<string | undefined> {
  if (!isClientsStoreConfigured() || !isRecordId(id) || !pendingAtGroup.present) return undefined;
  const { data, error } = await db().from(TABLE).select("questionnaire_pending_at").eq("id", id).maybeSingle();
  if (missingColumn(error, PENDING_COLUMNS)) {
    pendingAtGroup.present = false;
    pendingGroup.present = false;
    return undefined;
  }
  if (error) throw error;
  return (data?.questionnaire_pending_at as string | null | undefined) || undefined;
}

// Puts a claimed set back, as it was, only while nothing newer is held. Says
// whether it went back.
async function putBackHeld(id: string, held: HeldAnswers, at: string): Promise<boolean> {
  const { data, error } = await db()
    .from(TABLE)
    .update({
      questionnaire_pending: held.snapshot,
      questionnaire_pending_service: held.service,
      questionnaire_pending_at: at,
      questionnaire_pending_pdf: held.pdf,
      updated_at: nowIso(),
    })
    .eq("id", id)
    .is("questionnaire_pending_at", null)
    .select("id");
  if (error) throw error;
  return !!data?.length;
}

// putBackHeld after an Accept that wrote nothing, its own failure reported.
async function restoreHeld(id: string, held: HeldAnswers, at: string): Promise<boolean> {
  try {
    return await putBackHeld(id, held, at);
  } catch (err) {
    Sentry.captureException(err, { tags: { route: HELD_ROUTE, stage: "put-back" } });
    return false;
  }
}

// Why a claim of the set shown at a time found nothing: a newer set is held
// now (`stale`), or none is (`handled`: accepted, discarded or replaced by
// the couple's own answers already). A failed read is reported at warning
// and reads as stale; either way the owner reloads.
async function unclaimedReason(id: string): Promise<"stale" | "handled"> {
  try {
    return (await heldAtOf(id)) ? "stale" : "handled";
  } catch (err) {
    Sentry.captureException(err, { tags: { route: HELD_ROUTE, stage: "held-read" }, level: "warning" });
    return "stale";
  }
}

// A project's answers as they stand (null for none), its service and the
// booking id it holds: what an Accept reads before its claim, so answers
// written any time after the claim show as different. Undefined when there's
// no such project. Throws when the store can't be read.
type AnswersNow = { answers: string | null; service?: string | null; bundleId?: string | null };
const answersNowProjection = () => "questionnaire_snapshot, service_type" + (bundleGroup.present ? ", bundle_id" : "");
async function answersNow(id: string): Promise<AnswersNow | undefined> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return undefined;
  const row = await readProjectRow<Pick<QRow, "questionnaire_snapshot" | "service_type" | "bundle_id">>(
    id,
    answersNowProjection,
  );
  return row
    ? { answers: row.questionnaire_snapshot ?? null, service: row.service_type, bundleId: row.bundle_id }
    : undefined;
}

// What goes back of a claimed set when the client's or partner's own answers
// landed on project `id` before it was written (`before` is what the project
// said then): the set less what those settled, as if it had still been held
// (heldLeft). An answer that differs from before is one they just gave or took
// away, but for files and ticked boxes, which may only have been added to: the
// set loses those only where the project has them, a question's the form no
// longer asks included (kindsOf). Null when nothing is left.
// The whole set when the project's form isn't the set's, or the answers can't
// be read again (reported at warning).
async function leftByNewer(
  id: string,
  held: HeldAnswers,
  before: string | null,
  form: AnswersForm | undefined,
): Promise<HeldAnswers | null> {
  let now: AnswersNow | undefined;
  try {
    now = await answersNow(id);
  } catch (err) {
    Sentry.captureException(err, { tags: { route: HELD_ROUTE, stage: "answers-read" }, level: "warning" });
  }
  if (!now || !form || now.service !== held.service) return held;
  const [was, saved] = [before, now.answers].map((from) => snapshotAnswers(from ?? undefined) as Answers);
  const typeOf = kindsOf(form, was, saved);
  const settled = [...new Set([...differingAnswers(form, was, saved), ...differingAnswers(form, saved, was)])].filter(
    (k) => !onlyAdds(typeOf(k)),
  );
  const snapshot = heldLeft(held.snapshot, form, { saved, settled });
  return snapshot === null ? null : { ...held, snapshot };
}

// What Accept asks of its route, which holds the forms and the PDF renderer:
// a questionnaire as it was asked on this kind of project (a booking's
// session's form on a booking), what package a session is, and the plan PDF
// drawn from a project's answers and stored (none when it can't be, reported
// there).
export type AcceptWith = {
  findBooking: FindBooking;
  formFor: (service: string | null, onBooking: boolean) => AnswersForm | undefined;
  sessionPackage: SessionPackage;
  drawPlan: (service: string, read: Answers) => Promise<PlanEntry | undefined>;
};

// What accepting a set makes of a project as it was read (joinAnswers). What
// the set says otherwise than the project's answers do counts as changed, and
// nothing in it takes an answer away: one whose question it hides stays saved,
// and is only left out of the plan PDF. On a booking's session (`booking`) the
// package is the owner's to set, so the set's never replaces what the session
// is (`sessionPackage`). On a project with answers the later of the two days
// stands.
function joinAccepted(
  row: JoinRow,
  a: AnswersIn,
  form: AnswersForm,
  at: string,
  on: { booking: boolean; sessionPackage?: string },
): Join {
  const set = snapshotAnswers(a.answersJson) as Answers;
  const stored = snapshotAnswers(row.questionnaire_snapshot ?? undefined) as Answers;
  const changed = differingAnswers(form, stored, set).filter((k) => !(k === "package" && on.sessionPackage));
  const packageName = on.booking ? on.sessionPackage : (row.package ?? undefined);
  const came = row.questionnaire_at;
  const later = came && Date.parse(came) > Date.parse(at) ? came : at;
  const sent: Sent = { answers: set, changed, keepsHidden: true };
  const join = joinAnswers(row, a, sent, form, later, { booking: on.booking, packageName });
  if (!join.had) join.patch.questionnaire_at = at;
  return join;
}

// Joins an accepted set to project `id`'s answers (joinAccepted), held since
// `at`, only while those are still `before`, as read before the claim: the
// row is read, then written while it's still as read. When it changed
// meanwhile it's read again. Different answers (the couple's own landed)
// answer null with nothing written; any other change is tried again. Answers
// the row it wrote over and what it made of it. Throws when the store fails,
// the project is gone, or the row keeps changing.
async function writeAcceptedAnswers(
  id: string,
  a: AnswersIn,
  before: string | null,
  at: string,
  booking: boolean,
  using: AcceptWith,
): Promise<{ row: JoinRow; join: Join } | null> {
  const service = a.service ?? null;
  const form = using.formFor(service, booking) ?? NO_FORM;
  const sessionPackage = booking ? await using.sessionPackage(id) : undefined;
  for (let tried = 0; await anotherTry(tried); tried++) {
    const row = await readProjectRow<JoinRow>(id, joinProjection);
    if (!row) throw new Error("The project the held answers go to wasn't found.");
    if ((row.questionnaire_snapshot ?? null) !== before) return null;
    const join = joinAccepted(row, a, form, at, { booking, sessionPackage });
    if (await writeJoined(row, join.patch)) return { row, join };
  }
  throw new Error("The project kept changing while the held answers were accepted.");
}

// The form of a questionnaire the site no longer has: its answers are joined
// one by one, and none is hidden.
const NO_FORM: AnswersForm = { slug: "" as ServiceSlug, sections: [] };

// A claimed set as an Accept applies it, as a trusted submit of its
// questionnaire would: the email and name from the held answers, its plan
// PDF under its plan's label.
function acceptedAnswers(held: HeldAnswers): AnswersIn {
  const answers = snapshotAnswers(held.snapshot);
  const str = (k: string) => (typeof answers[k] === "string" ? (answers[k] as string).trim() : "");
  const label = (held.service ? planPdfFor(held.service)?.label : undefined) ?? documentTypeLabel("questionnaire-pdf");
  return {
    email: normalizeEmail(str("email")),
    name: str("fullName") || undefined,
    service: held.service,
    answersJson: held.snapshot,
    pdf: held.pdf ? { label, url: held.pdf } : undefined,
  };
}

// What follows an accepted set's write, each tried and a failure reported,
// since the claim stands once the answers are written: a booked project moves
// to planning and a plan PDF is listed, on the project that took the answers.
// On one that had none it's the set's own. On one that had some that PDF
// leaves theirs out, so it's drawn again from them all, and the set's own is
// the caller's to delete, as is a new one that couldn't be listed (`drop`). A
// set that changed nothing draws none when the one there is as new as the
// answers, as the couple's own send doesn't.
// `withoutPlan` says the project has no plan PDF of the answers it has now.
async function afterAccept(
  { row, join }: { row: JoinRow; join: Join },
  a: AnswersIn,
  drawPlan: AcceptWith["drawPlan"],
): Promise<{ drop?: string[]; withoutPlan?: true }> {
  const step = (stage: string, run: () => Promise<unknown>) => onceWritten(HELD_ROUTE, stage, run);
  await step("status", () => moveToPlanning(row));
  if (!join.had) {
    await step("list-pdf", () => listPlanPdf(row.id, a.pdf));
    return {};
  }
  const drop = a.pdf ? [a.pdf.url] : [];
  const label = a.service ? planPdfFor(a.service)?.label : undefined;
  if (label && !join.changes && planListed(row, label)) return drop.length ? { drop } : {};
  let pdf: PlanEntry | undefined;
  await step("draw-pdf", async () => {
    pdf = a.service ? await drawPlan(a.service, join.merged.read) : undefined;
  });
  const listed = !!pdf && (await step("list-pdf", () => listPlanPdf(row.id, pdf)));
  if (pdf && !listed) drop.push(pdf.url);
  return {
    ...(drop.length ? { drop } : {}),
    ...(!listed && a.service && planPdfFor(a.service) ? { withoutPlan: true } : {}),
  };
}

// A project as the owner's pages read it, as answers join it.
type JoinedRecord = Pick<
  ClientRecordFull,
  | "id"
  | "clientName"
  | "email"
  | "phone"
  | "partnerName"
  | "partnerEmail"
  | "status"
  | "serviceType"
  | "eventDate"
  | "package"
  | "guestCount"
  | "bundleId"
  | "documents"
  | "questionnaireSnapshot"
>;
const joinRowOf = (p: JoinedRecord): JoinRow => ({
  id: p.id,
  client_name: p.clientName,
  email: p.email,
  phone: p.phone,
  partner_name: p.partnerName,
  partner_email: p.partnerEmail,
  status: p.status,
  service_type: p.serviceType,
  event_date: p.eventDate,
  package: p.package,
  guest_count: p.guestCount,
  bundle_id: p.bundleId,
  documents: p.documents,
  questionnaire_snapshot: p.questionnaireSnapshot,
});

// What accepting the set held on `holder` would change of project `onto`'s own
// date, partner's name, guest count and package, a line each, worked out as
// the Accept itself does (joinAccepted). So a held answer the project's own
// answers give already changes nothing, whatever the project says. `form` is
// the set's questionnaire as `onto` asks it, and `sessionPackage` what `onto`
// is on a booking.
export function heldChanges(
  holder: Pick<ClientRecordFull, "questionnairePending" | "questionnairePendingService" | "questionnairePendingAt">,
  onto: JoinedRecord,
  on: { form?: AnswersForm; booking: boolean; sessionPackage?: string },
): string[] {
  const { questionnairePending: snapshot, questionnairePendingService: service, questionnairePendingAt: at } = holder;
  if (!snapshot || !at) return [];
  const row = joinRowOf(onto);
  const set = acceptedAnswers({ snapshot, service: service ?? null, pdf: null });
  return detailChanges(row, joinAccepted(row, set, on.form ?? NO_FORM, at, on).patch);
}

// What a booking's session reads like to the choice of where a held set
// goes (the owner's full projection carries all of it).
type HeldTargetSession = Pick<
  ClientRecordFull,
  | "id"
  | "email"
  | "partnerEmail"
  | "status"
  | "serviceType"
  | "eventDate"
  | "projectName"
  | "createdAt"
  | "questionnaireSnapshot"
  | "questionnairePendingAt"
>;

// The sessions a set held on a booking's session may be accepted onto
// besides the holder: the booking's other open sessions of the set's service
// with the holder's pair (sameBooking), in the order the hold picks them
// (holdTarget, taken one at a time). `sessions` are the booking's.
function heldTargets<S extends HeldTargetSession>(
  holder: Pick<HeldTargetSession, "id" | "email" | "partnerEmail">,
  sessions: readonly S[],
  service: string | null,
  today: string,
): S[] {
  let rest = sameBooking(holder, sessions).filter((s) => s.id !== holder.id);
  const ordered: S[] = [];
  for (let next = holdTarget(rest, service, today); next; next = holdTarget(rest, service, today)) {
    const taken = next;
    ordered.push(taken);
    rest = rest.filter((s) => s.id !== taken.id);
  }
  return ordered;
}

// A short fingerprint of a project's answers ("" for none), so whoever acts on
// the ones a page showed can say which those were: Accept onto a session, and
// a questionnaire opened with its earlier answers.
export function answersSeen(snapshot: string | null | undefined): string {
  return isBlank(snapshot) ? "" : createHash("sha256").update(String(snapshot)).digest("base64url").slice(0, 22);
}

// One session the held panel's "Answers for" offers: its id, its name in the
// booking, whether it has answers already, a fingerprint of those answers as
// the page read them (answersSeen), which Accept posts back, and a line for
// each of its own details an Accept there changes (heldChanges).
export type HeldChoice = { id: string; name: string; answered: boolean; seen: string; changes: string[] };
// The panel's choices, the holder first, and the one picked to begin with.
export type HeldChoices = { choices: HeldChoice[]; preselect: string };

// What the held panel's "Answers for" offers for a set held on a booking's
// session, with `sessions` its booking's in session order (the owner's page
// reads them with bookingOf) and `service` the set's: the holder, then the
// sessions Accept may put the set on (heldTargets), each named in the
// booking (sessionNames). The holder is picked to begin with unless it's
// closed or of another service than the set's, when the first of the
// others is. `changesOn` says what an Accept onto each changes (heldChangesOn
// in src/lib/form-key.ts). Null when no session but the holder qualifies, and
// the panel offers no choice.
export function heldAnswerChoices<S extends HeldTargetSession>(
  holder: S,
  sessions: readonly S[],
  service: string | null | undefined,
  changesOn: (session: S) => string[],
): HeldChoices | null {
  const others = heldTargets(holder, sessions, service ?? null, studioToday());
  if (!others.length) return null;
  const names = sessionNames(sessions);
  const choice = (s: S): HeldChoice => ({
    id: s.id,
    name: names.get(s.id) ?? sessionName(s),
    answered: !isBlank(s.questionnaireSnapshot),
    seen: answersSeen(s.questionnaireSnapshot),
    changes: changesOn(s),
  });
  const holderFits = sessionOpen(holder.status) && (holder.serviceType ?? null) === (service ?? null);
  return { choices: [choice(holder), ...others.map(choice)], preselect: holderFits ? holder.id : others[0].id };
}

// What Accept did: accepted, with the plan PDFs nothing lists now (`drop`,
// the caller's to delete), and whether a new one couldn't be made
// (`withoutPlan`); nothing to accept, with nothing changed
// (`handled`: nothing is held; `stale`: a newer set is); newer answers came
// in after the claim (`stale` too), what they left of the set put back; or
// the write failed (`failed`), with the set put back (`restored`). A set can't
// go back while a newer one is held, nor one with nothing left, and its plan
// PDF (`pdf`) is then the caller's to delete if nothing lists it. Onto
// another of a booking's sessions: that session can't take the set
// (`target`, with the set's service, nothing claimed); or its answers aren't
// the ones the page showed (`target-changed`, with its name, nothing
// claimed), or changed after the claim (`target-changed` too), the set put
// back on the holder, or, when newer answers are held there, its plan PDF
// (`pdf`) the caller's to delete if nothing lists it.
export type AcceptHeld =
  | { ok: true; drop?: string[]; withoutPlan?: true }
  | { ok: false; reason: "handled" }
  | { ok: false; reason: "stale"; pdf?: string }
  | { ok: false; reason: "failed"; restored: boolean; pdf?: string }
  | { ok: false; reason: "target"; service?: string }
  | { ok: false; reason: "target-changed"; name: string; pdf?: string };

// What an accepted set replaced of the project's own details, in its log.
async function noteReplaced(id: string, { replaced }: Join): Promise<void> {
  if (replaced.length) {
    await noteHeld(id, `Changed by the accepted answers. ${replaced.join(" ")}`, HELD_ROUTE, "replaced-note");
  }
}

// Accepts the set held at `at` on project `id`: claims it (takeHeldAnswers),
// then joins exactly what it claimed to the project's answers
// (writeAcceptedAnswers), the partner rule judged against the people now. The
// answers are written only while the project's are still the ones read just
// before the claim; when the couple's own answers landed since, the set isn't
// applied, what they left of it goes back to wait for another look
// (leftByNewer), and the log says so. A failed write is reported and the set
// put back. Once written, the claim stands (afterAccept), and the log notes
// it, after the details it replaced. On a booking's session (`findBooking`
// says; a failed read counts as one) the package isn't synced. With a `target`
// other than the holder, the set goes onto that session instead (acceptOnto),
// while its answers are still the ones the page showed (`seen`, the choice's
// answersSeen, when posted). Throws only when a project or its booking can't
// be read or the claim can't be made, with nothing changed.
export async function acceptHeldAnswers(
  id: string,
  at: string,
  onto: AcceptWith & { target?: string; seen?: string },
): Promise<AcceptHeld> {
  if (onto.target && onto.target !== id) return acceptOnto(id, at, onto.target, onto.seen, onto);
  const now = await answersNow(id);
  const landing = await landingBooking(now?.bundleId, onto.findBooking, HELD_ROUTE, "booking");
  const held = await takeHeldAnswers(id, at);
  if (!held) return { ok: false, reason: await unclaimedReason(id) };
  const accepted = acceptedAnswers(held);
  const before = now?.answers ?? null;
  const booking = landing.kind !== "none";
  let written: Awaited<ReturnType<typeof writeAcceptedAnswers>>;
  try {
    written = await writeAcceptedAnswers(id, accepted, before, at, booking, onto);
  } catch (err) {
    Sentry.captureException(err, { tags: { route: HELD_ROUTE, stage: "apply" } });
    const restored = await restoreHeld(id, held, at);
    return { ok: false, reason: "failed", restored, ...(!restored && held.pdf ? { pdf: held.pdf } : {}) };
  }
  if (!written) {
    const left = await leftByNewer(id, held, before, onto.formFor(held.service, booking));
    const restored = !!left && (await restoreHeld(id, left, at));
    await noteHeld(
      id,
      `Answers held on ${heldDay(at)} were not accepted: newer answers ${left ? "came in" : "replaced them"}.`,
      HELD_ROUTE,
    );
    return { ok: false, reason: "stale", ...(!restored && held.pdf ? { pdf: held.pdf } : {}) };
  }
  const after = await afterAccept(written, accepted, onto.drawPlan);
  await noteReplaced(id, written.join);
  await noteHeld(id, `Answers held on ${heldDay(at)} accepted.`, HELD_ROUTE);
  return { ok: true, ...after };
}

// Accept onto another of the booking's sessions (`target`). First, with
// nothing claimed: the set shown must still be held, and the target must be
// one of the holder's booking's other open sessions of the set's service
// with the holder's pair (heldTargets, the panel's choices), and its answers
// still the ones the page showed (`seen`). Then the set is
// claimed on the holder and joined to the target's own
// answers as read before the claim, without the package; a failed write or
// the target's answers changing since put the set back on the holder. Once
// written, the target moves to planning when booked and lists the plan PDF,
// each session's log notes the other, and the target's the details replaced
// there. The target's own held set, if it has one, stays held.
async function acceptOnto(
  id: string,
  at: string,
  target: string,
  seen: string | undefined,
  using: AcceptWith,
): Promise<AcceptHeld> {
  const holder = await getClientFull(id);
  const heldAt = holder?.questionnairePendingAt;
  if (!holder || !heldAt) return { ok: false, reason: "handled" };
  if (Date.parse(heldAt) !== Date.parse(at)) return { ok: false, reason: "stale" };
  const service = holder.questionnairePendingService || undefined;
  const refused = { ok: false, reason: "target", ...(service ? { service } : {}) } as const;
  const booking = holder.bundleId ? await using.findBooking(holder.bundleId) : null;
  if (!booking) return refused;
  const sessions = sessionOrder(await listBookingMembers(booking.id));
  const self = sessions.find((s) => s.id === id) ?? holder;
  const to = heldTargets(self, sessions, service ?? null, studioToday()).find((s) => s.id === target);
  if (!to) return refused;
  const names = sessionNames(sessions);
  const toName = names.get(to.id) ?? sessionName(to);
  const holderName = names.get(id) ?? sessionName(self);
  const before = await answersNow(to.id);
  if (seen !== undefined && seen !== answersSeen(before?.answers)) return { ok: false, reason: "target-changed", name: toName };
  const held = await takeHeldAnswers(id, at);
  if (!held) return { ok: false, reason: await unclaimedReason(id) };
  const accepted = acceptedAnswers(held);
  let written: Awaited<ReturnType<typeof writeAcceptedAnswers>>;
  try {
    written = await writeAcceptedAnswers(to.id, accepted, before?.answers ?? null, at, true, using);
  } catch (err) {
    Sentry.captureException(err, { tags: { route: HELD_ROUTE, stage: "apply" } });
    const restored = await restoreHeld(id, held, at);
    return { ok: false, reason: "failed", restored, ...(!restored && held.pdf ? { pdf: held.pdf } : {}) };
  }
  if (!written) {
    const restored = await restoreHeld(id, held, at);
    return { ok: false, reason: "target-changed", name: toName, ...(!restored && held.pdf ? { pdf: held.pdf } : {}) };
  }
  const after = await afterAccept(written, accepted, using.drawPlan);
  await noteHeld(id, `Held answers accepted onto ${toName}.`, HELD_ROUTE);
  await noteReplaced(to.id, written.join);
  await noteHeld(to.id, `Questionnaire answers accepted from ${holderName}.`, HELD_ROUTE);
  return { ok: true, ...after };
}

// What Discard did: discarded, with the claimed plan PDF (`pdf`) for the
// caller to delete; or nothing to discard, with nothing changed (`handled`:
// nothing is held; `stale`: a newer set is).
export type DiscardHeld = { ok: true; pdf?: string } | { ok: false; reason: "stale" | "handled" };

// Discards the set held at `at`: claims it (takeHeldAnswers) and notes it in
// the activity log. The project's own answers stay as they are.
export async function discardHeldAnswers(id: string, at: string): Promise<DiscardHeld> {
  const held = await takeHeldAnswers(id, at);
  if (!held) return { ok: false, reason: await unclaimedReason(id) };
  await noteHeld(id, `Answers held on ${heldDay(at)} discarded.`, HELD_ROUTE);
  return held.pdf ? { ok: true, pdf: held.pdf } : { ok: true };
}

// The open project of each of `services` an address has, as its client or
// its partner, the first in the forms' order (rankFormProjects): service to
// project id, a service with none left out. A trusted questionnaire's bundle
// siblings link to these (keyedOpenProjects in src/lib/form-key.ts), the same
// projects the portal shows that address.
export async function openProjectsByService(
  email: string,
  services: readonly string[],
  surprises: SurpriseCheck,
): Promise<Record<string, string>> {
  const wanted = [...new Set(services.filter(Boolean))];
  if (!isClientsStoreConfigured() || !wanted.length || !email.trim()) return {};
  const e = normalizeEmail(email);
  type Row = { id: string; status?: string | null; service_type?: string | null; created_at?: string | null };
  const rows = await ownedRows<Row>(
    (column) =>
      db()
        .from(TABLE)
        .select("id, status, service_type, created_at")
        .eq(column, e)
        .or(OPEN_PROJECTS)
        .in("service_type", wanted)
        .order("created_at", { ascending: false })
        .limit(FORM_CANDIDATES_MAX),
    { partner: surprises },
  );
  const found = new Map<string, string>();
  for (const r of rankFormProjects(rows)) {
    if (r.service_type && wanted.includes(r.service_type) && !found.has(r.service_type)) found.set(r.service_type, r.id);
  }
  return Object.fromEntries(found);
}

// Move a record forward in the pipeline. No-op if the target is the same or
// earlier than the current status, or if the project is closed (archived, lost
// or declined): those are only ever reopened by hand. Says whether it moved.
export async function advanceStatus(
  id: string,
  target: ClientStatus,
  note?: string,
): Promise<boolean> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return false;
  // Read again if the status moved between the read and the write.
  for (let tried = 0; await anotherTry(tried); tried++) {
    const status = await currentStatus(id);
    if (status === null) return false;
    if (CLIENT_STATUS_TERMINAL.includes(status as ClientStatus)) return false;
    if (statusRank(target) <= statusRank(status)) return false;
    if (await moveStatus(id, status, target, note)) return true;
  }
  return false;
}

// A project's status as stored (undefined when it has none), or null when
// there's no such project.
async function currentStatus(id: string): Promise<string | undefined | null> {
  const { data: row, error } = await db().from(TABLE).select("status").eq("id", id).maybeSingle();
  if (error) throw error;
  return row ? ((row.status as string | null) ?? undefined) : null;
}

// Move a project from the status it was read as to another, adding the move
// to its activity log, in one statement (set_status in supabase/schema.sql),
// so a note added at the same moment isn't lost. `close` also clears the
// follow-up and the hold, whose day is kept first (keepHoldDay). False when the
// status changed since it was read.
async function moveStatus(
  id: string,
  from: string | undefined,
  to: string,
  note: string | undefined,
  close = false,
): Promise<boolean> {
  if (close) await keepHoldDay(id);
  const { data, error } = await db().rpc("set_status", {
    p_id: id,
    p_from: from ?? null,
    p_to: to,
    p_entry: { status: to, changedAt: nowIso(), ...(note ? { note } : {}) },
    p_close: close,
  });
  if (error) throw error;
  return data === true;
}

// Keeps the last day of a project's date hold as closing clears it, for the
// quote follow-up of a lead that's reopened (heldBefore in project-state.ts):
// a mark under the hold's own key, holding the day it closed. That's never later
// than today, so it hides nothing, and one he made there himself stays. The
// project closes all the same when it can't be kept (reported at warning).
async function keepHoldDay(id: string): Promise<void> {
  if (!termsGroup.present || !todayGroup.present) return;
  try {
    const row = await readProjectRow<{ hold_until?: string | null; today_dismissed?: Record<string, string> | null }>(
      id,
      () => "hold_until, today_dismissed",
    );
    const key = row?.hold_until ? holdKey(row.hold_until) : undefined;
    if (key && !row?.today_dismissed?.[key]) await dismissToday(id, key, studioToday());
  } catch (err) {
    Sentry.captureException(err, { tags: { route: "clients", stage: "hold-day" }, level: "warning" });
  }
}

// A closed project (archived, lost or declined) has nothing left to follow up
// or hold, so whatever closes one clears both.
const closes = (from: unknown, to: unknown) =>
  from !== to && CLIENT_STATUS_TERMINAL.includes(to as ClientStatus);

// Close a project (archived, lost or declined), from any stage: the owner sent
// the email that says so. No-op when it already has that status. Says whether
// it changed.
export async function closeProject(
  id: string,
  status: ClientStatus,
  note: string,
): Promise<boolean> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return false;
  if (!CLIENT_STATUS_TERMINAL.includes(status)) return false;
  for (let tried = 0; await anotherTry(tried); tried++) {
    const from = await currentStatus(id);
    if (from === null || from === status) return false;
    if (await moveStatus(id, from, status, note, true)) return true;
  }
  return false;
}

// Set (or with null, clear) the project's next follow-up: a calendar day and
// what it's for. One per project; a new one replaces the old. Without a note,
// a moved follow-up keeps the one it had; an empty note clears it. With
// `expect` (the day of the follow-up the change was made against, or null for
// none) and `expectNote` (what that one was for, "" for nothing said), it
// changes only while the project still has that one, and says false when it
// has a different one now.
export async function setFollowUp(
  id: string,
  at: string | null,
  note?: string | null,
  expect?: string | null,
  expectNote?: string,
): Promise<boolean> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return true;
  const patch: Record<string, unknown> = { follow_up_at: at, updated_at: nowIso() };
  if (at === null) patch.follow_up_note = null;
  else if (note !== undefined) patch.follow_up_note = note?.trim() || null;
  let q = db().from(TABLE).update(patch, { count: "exact" }).eq("id", id);
  if (expect === null) q = q.is("follow_up_at", null);
  else if (expect) q = q.eq("follow_up_at", expect);
  if (expect && expectNote !== undefined) {
    q = expectNote ? q.eq("follow_up_note", expectNote) : q.is("follow_up_note", null);
  }
  const { error, count } = await q;
  if (error) throw error;
  return expect === undefined || (count ?? 0) > 0;
}

// Hold the project's date until a calendar day (or with null, release it).
export async function setHold(id: string, until: string | null): Promise<void> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return;
  const { error } = await db()
    .from(TABLE)
    .update({ hold_until: until, updated_at: nowIso() })
    .eq("id", id);
  if (error) throw error;
}

// ── Links and files ──
//
// The documents array changes through Postgres functions (supabase/schema.sql),
// one statement each, so a client upload and an owner edit landing together
// can't overwrite each other.

// Add a link or file to a project. The entry gets its id and timestamp here. A
// kind that marks a milestone (highlights, the gallery, a film) also moves the
// project forward, to the stage its links and what it owes give (stageAfter in
// src/lib/deliveries.ts), read after this save: of two added at the same
// moment, the later one sees them both. Nothing is sent to the client.
//
// `storeHost` is the site's own Blob store (blobStoreHost in src/lib/blob.ts,
// passed in because that module reads this one). A stored file the file route
// serves (SERVED_PREFIXES: an upload, a plan PDF, a pasted questionnaire
// upload) is kept by its canonical address in one spelling (normalFileUrl), so
// a pasted `?download=1` or `#...` form, or another percent-encoding of the
// same path, is stored the same way and links through the route; any other
// link is stored as given. Deletion still covers only PROJECT_FILE_PREFIXES.
export async function addDocument(
  id: string,
  doc: Omit<ClientDocumentEntry, "id" | "uploadedAt">,
  storeHost: string | null = null,
): Promise<void> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return;
  const canonical = canonicalFileUrl(doc.url);
  const entry: ClientDocumentEntry = {
    ...doc,
    url: isProjectFile(canonical, storeHost, SERVED_PREFIXES) ? normalFileUrl(canonical) : doc.url,
    id: randomUUID(),
    uploadedAt: nowIso(),
  };
  const { error } = await db().rpc("add_document", { p_id: id, p_doc: entry });
  if (error) throw error;
  const info = documentType(doc.type);
  if (!info?.advancesTo) return;
  const read = await db()
    .from(TABLE)
    .select("serviceType:service_type, package, documents")
    .eq("id", id)
    .maybeSingle();
  if (read.error) throw read.error;
  const project = read.data as DeliveryProject | null;
  const stage = project && stageAfter(doc.type, project);
  if (stage) await advanceStatus(id, stage, `${info.label} added`);
}

// Take one entry off the project, answering the entry removed: null when the
// project doesn't list it (a stale id, or a removal at the same moment got
// there first). The read and the removal are one statement (remove_document in
// supabase/schema.sql); a store still on the version that answered nothing
// reads as null. The file behind the entry stays in storage unless the caller
// discards it (discardStoredFile in src/lib/blob.ts).
export async function removeDocument(
  id: string,
  docId: string,
): Promise<ClientDocumentEntry | null> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return null;
  const { data, error } = await db().rpc("remove_document", {
    p_id: id,
    p_doc_id: docId,
  });
  if (error) throw error;
  const removed = data as Partial<ClientDocumentEntry> | null;
  return removed && typeof removed === "object" && typeof removed.url === "string"
    ? (removed as ClientDocumentEntry)
    : null;
}

// Whether any project's links and files list exactly this address, or any
// project holds it as its held answers' plan PDF, leaving out
// `exceptProjectId` (a project about to go). Throws when the store can't be
// asked, so a failed check is never read as "not listed".
export async function fileListed(url: string, exceptProjectId?: string): Promise<boolean> {
  if (!isClientsStoreConfigured()) throw new Error("The client store isn't configured.");
  const except = exceptProjectId && isRecordId(exceptProjectId) ? exceptProjectId : undefined;
  // A JSON string: an array value would be sent as a Postgres array literal.
  let listed = db()
    .from(TABLE)
    .select("id")
    .contains("documents", JSON.stringify([{ url }]))
    .limit(1);
  if (except) listed = listed.neq("id", except);
  let held = pendingGroup.present
    ? db().from(TABLE).select("id").eq("questionnaire_pending_pdf", url).limit(1)
    : null;
  if (held && except) held = held.neq("id", except);
  const [docs, pending] = await Promise.all([listed, held]);
  if (docs.error) throw docs.error;
  if ((docs.data ?? []).length > 0) return true;
  if (!pending) return false;
  if (missingColumn(pending.error, PENDING_COLUMNS)) {
    pendingAtGroup.present = false;
    pendingGroup.present = false;
    return false;
  }
  if (pending.error) throw pending.error;
  return (pending.data ?? []).length > 0;
}

// One project's links and files, and nothing else from the row, then its
// held answers' plan PDF as one more entry, named as the project page names
// it (heldPdfName), so whatever removes the project's stored files removes
// that one too. Empty for an id that can't be a project, or no such project.
export async function documentsOf(id: string): Promise<ClientDocumentEntry[]> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return [];
  const { data, error } = await readWithOptionalColumns(
    () => "documents" + (pendingGroup.present ? ", questionnaire_pending_pdf, questionnaire_pending_service" : ""),
    (sel) => db().from(TABLE).select(sel).eq("id", id).maybeSingle(),
  );
  if (error) throw error;
  const row = data as {
    documents?: unknown;
    questionnaire_pending_pdf?: string | null;
    questionnaire_pending_service?: string | null;
  } | null;
  const docs = Array.isArray(row?.documents) ? (row.documents as ClientDocumentEntry[]) : [];
  const heldPdf = row?.questionnaire_pending_pdf;
  return heldPdf
    ? [...docs, { label: heldPdfName(row?.questionnaire_pending_service), type: "questionnaire-pdf", url: heldPdf }]
    : docs;
}

// Change one entry: its label, its kind, or an invoice's due and paid dates. A
// null clears that value.
export type ClientDocumentPatch = {
  label?: string;
  type?: string;
  dueAt?: string | null;
  paidAt?: string | null;
};
export async function patchDocument(
  id: string,
  docId: string,
  patch: ClientDocumentPatch,
): Promise<void> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return;
  const { error } = await db().rpc("patch_document", {
    p_id: id,
    p_doc_id: docId,
    p_patch: patch,
  });
  if (error) throw error;
}

// The SQL functions behind add-ons, by the names a store without them reports.
// One that answers proves the column is there, so reads that went without it
// take it up again.
const ADD_ON_FUNCTIONS = /\b(add_add_on|remove_add_on)\b/;

// Put one add-on on a project, at the end of its list: `full` when it holds
// as many as it may, `missing` when there's no such project, `sql-missing`
// when the store lacks the function. The count is checked by the statement
// that adds, so two added at once can't pass the limit.
export async function addAddOn(
  id: string,
  item: Omit<ProjectAddOn, "id">,
): Promise<"added" | "full" | "missing" | "sql-missing"> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return "missing";
  const entry: ProjectAddOn = { id: randomUUID(), name: item.name, ...(item.price ? { price: item.price } : {}) };
  const { data, error } = await db().rpc("add_add_on", { p_id: id, p_item: entry });
  if (missingFunction(error, ADD_ON_FUNCTIONS)) return "sql-missing";
  if (error) throw error;
  addOnsGroup.present = true;
  return data === "added" || data === "full" ? data : "missing";
}

// Take one add-on off a project. One that's already off reads as removed.
export async function removeAddOn(
  id: string,
  addOnId: string,
): Promise<"removed" | "missing" | "sql-missing"> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return "missing";
  const { data, error } = await db().rpc("remove_add_on", { p_id: id, p_item_id: addOnId });
  if (missingFunction(error, ADD_ON_FUNCTIONS)) return "sql-missing";
  if (error) throw error;
  addOnsGroup.present = true;
  return data === true ? "removed" : "missing";
}

// Grant a second photographer read access to one project. Keeps the rich
// `collaborators` array and the queryable `collaborator_emails` index in
// lockstep; idempotent on the normalized email.
export async function addCollaborator(
  id: string,
  input: { email: string; name?: string },
): Promise<void> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return;
  const email = normalizeEmail(input.email);
  const { data: row, error: selErr } = await db()
    .from(TABLE)
    .select("collaborators, collaborator_emails")
    .eq("id", id)
    .maybeSingle();
  if (selErr) throw selErr;
  if (!row) return;
  const collaborators: CollaboratorEntry[] = Array.isArray(row.collaborators)
    ? row.collaborators
    : [];
  if (collaborators.some((c) => normalizeEmail(c.email ?? "") === email)) return;
  collaborators.push({ email, name: input.name, addedAt: nowIso() });
  const emails = Array.from(
    new Set([
      ...(Array.isArray(row.collaborator_emails) ? row.collaborator_emails : []),
      email,
    ]),
  );
  const { error } = await db()
    .from(TABLE)
    .update({
      collaborators,
      collaborator_emails: emails,
      updated_at: nowIso(),
    })
    .eq("id", id);
  if (error) throw error;
}

// Revoke a collaborator's access — filters both columns by normalized email.
// Effective immediately (access is re-checked per request).
export async function removeCollaborator(
  id: string,
  email: string,
): Promise<void> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return;
  const e = normalizeEmail(email);
  const { data: row, error: selErr } = await db()
    .from(TABLE)
    .select("collaborators, collaborator_emails")
    .eq("id", id)
    .maybeSingle();
  if (selErr) throw selErr;
  if (!row) return;
  const collaborators = (
    Array.isArray(row.collaborators) ? row.collaborators : []
  ).filter((c: CollaboratorEntry) => normalizeEmail(c.email ?? "") !== e);
  const emails = (
    Array.isArray(row.collaborator_emails) ? row.collaborator_emails : []
  ).filter((x: string) => normalizeEmail(x) !== e);
  const { error } = await db()
    .from(TABLE)
    .update({
      collaborators,
      collaborator_emails: emails,
      updated_at: nowIso(),
    })
    .eq("id", id);
  if (error) throw error;
}

// ── The people beside the client ──
//
// The partner (`partner_email`) and the Cc list (`cc_emails`), saved by the
// owner. Each write names only its own column, guarded in the same statement
// so two saves at once can't overwrite each other: the partner through an
// update whose filter carries the guard, the Cc list only through add_cc and
// remove_cc (supabase/schema.sql), since an array can't be compared through
// the API. Whether a change is allowed (peopleRefusal in
// src/lib/project-people.ts), and the client's notice and the activity note,
// are savePeople's (src/lib/email/people-change.ts); these only write.

export type PeopleAction = "set-partner" | "remove-partner" | "add-cc" | "remove-cc";

// What a people write answered: the columns it changed, as they are now (a
// removed partner is null), or that nothing changed (the partner wasn't the
// one named, the address is already there or isn't, the list is full, or the
// address became the partner's, the client's or a Cc address meanwhile).
// `joined`: the partner write was guarded on the project's `bundle_id` and
// that changed since the caller read it (the project joined a booking, say),
// so nothing was written and the caller reads the project again.
export type PeopleWrite =
  | { changed: true; partnerEmail?: string | null; ccEmails?: string[] }
  | { changed: false; joined?: true };

// A partner write on a one-off is made only while the project's `bundle_id`
// is still the one the caller read (null, or an id no booking names), since a
// booking's sessions share their partner and change it together
// (replaceBookingAddress in src/lib/bookings-store.ts). A PostgREST filter
// can't ask whether a booking names an id, so the guard compares the value.
export type BundleGuard = { bundleId: string | null };

// A write's filter with the guard on `bundle_id`, when there is one and the
// column is there.
function withBundleGuard<Q extends { is(column: string, value: null): Q; eq(column: string, value: string): Q }>(
  q: Q,
  guard: BundleGuard | undefined,
): Q {
  if (!guard || !bundleGroup.present) return q;
  return guard.bundleId === null ? q.is("bundle_id", null) : q.eq("bundle_id", guard.bundleId);
}

// Whether a guarded write found nothing because the project's `bundle_id`
// is no longer the one the caller read (a deleted project hasn't moved).
async function bundleMoved(id: string, guard: BundleGuard | undefined): Promise<boolean> {
  if (!guard || !bundleGroup.present) return false;
  const { data, error } = await db().from(TABLE).select("bundle_id").eq("id", id).maybeSingle();
  if (error) throw error;
  if (!data) return false;
  return ((data as { bundle_id?: string | null }).bundle_id ?? null) !== guard.bundleId;
}

// Change one of the project's people. Never reads the project and never
// refuses: the caller checks first. `set-partner` writes only while the
// address isn't on the Cc list; `remove-partner` only while that address is
// still the partner (the address the page showed). With `guard`, either
// partner write is made only while the project's `bundle_id` is the one
// given, and answers `joined` when it changed (BundleGuard). The Cc list is
// per session, so the guard doesn't touch it. "missing" when the store has no
// people columns or functions yet.
export async function changePeople(
  projectId: string,
  change: { action: PeopleAction; email: string },
  guard?: BundleGuard,
): Promise<PeopleWrite | "missing"> {
  if (!isClientsStoreConfigured() || !isRecordId(projectId)) return { changed: false };
  const e = normalizeEmail(change.email);
  if (change.action === "add-cc" || change.action === "remove-cc") {
    const { data, error } = await db().rpc(change.action === "add-cc" ? "add_cc" : "remove_cc", {
      p_id: projectId,
      p_email: e,
    });
    if (missingFunction(error, /\b(add_cc|remove_cc)\b/)) return "missing";
    if (missingColumn(error, peopleGroup.match)) {
      peopleGroup.present = false;
      return "missing";
    }
    // The list's own limit, reached through another writer.
    if (error?.code === "23514") return { changed: false };
    if (error) throw error;
    return Array.isArray(data) ? { changed: true, ccEmails: data as string[] } : { changed: false };
  }
  const update = withBundleGuard(
    db()
      .from(TABLE)
      .update({ partner_email: change.action === "set-partner" ? e : null, updated_at: nowIso() })
      .eq("id", projectId),
    guard,
  );
  const guarded =
    change.action === "set-partner"
      ? update.not("cc_emails", "cs", pgTextArray([e]))
      : update.eq("partner_email", e);
  const { data, error } = await guarded.select("partnerEmail:partner_email, ccEmails:cc_emails");
  if (missingColumn(error, peopleGroup.match)) {
    peopleGroup.present = false;
    return "missing";
  }
  if (error) throw error;
  const row = (data as { partnerEmail?: string | null; ccEmails?: string[] | null }[] | null)?.[0];
  if (!row) return (await bundleMoved(projectId, guard)) ? { changed: false, joined: true } : { changed: false };
  return {
    changed: true,
    partnerEmail: row.partnerEmail ?? null,
    ccEmails: Array.isArray(row.ccEmails) ? row.ccEmails : [],
  };
}

// The only fields a signed-in client may edit on their own project. Status,
// package, pricing, the admin-authored plan and internal fields never are;
// questions and notes go in the message thread. The partner may edit the same
// fields except the client's phone (their own name is the partner's name);
// neither of the couple can change who is on the project.
const CLIENT_EDITABLE = ["phone", "partnerName", "guestCount", "projectName"] as const;
export type ClientEditableKey = (typeof CLIENT_EDITABLE)[number];
const PARTNER_EDITABLE: readonly ClientEditableKey[] = CLIENT_EDITABLE.filter((k) => k !== "phone");
const EDITABLE_COLUMN: Record<ClientEditableKey, string> = {
  phone: "phone",
  partnerName: "partner_name",
  guestCount: "guest_count",
  projectName: "project_name",
};
export type ClientEditableFields = Partial<{
  phone: string;
  partnerName: string;
  guestCount: number;
  projectName: string;
}>;

// The fields this side of the couple may edit in the portal.
export function clientEditableFor(as: MatchedBy): readonly ClientEditableKey[] {
  return as === "partner" ? PARTNER_EDITABLE : CLIENT_EDITABLE;
}

// Save a portal edit. `as` is who of the couple made it: a field they may not
// edit (the partner's phone) is never written, whatever was posted.
export async function updateClientFields(
  id: string,
  fields: ClientEditableFields,
  as: MatchedBy = "client",
): Promise<void> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return;
  const patch: Record<string, unknown> = {};
  for (const k of clientEditableFor(as)) {
    const v = fields[k];
    if (v !== undefined) patch[EDITABLE_COLUMN[k]] = v;
  }
  patch.updated_at = nowIso();
  const { error } = await db().from(TABLE).update(patch).eq("id", id);
  if (error) throw error;
}

// ── Admin (owner-only) reads + writes ──
//
// These return / accept the FULL row, including internal fields. They are only
// ever called from `/admin/*` pages + routes, which are gated by the admin
// session.

// One entry in a project's activity log (the status_history column): a move
// in the pipeline, with what moved it, or a note the owner added (`kind:
// "note"`, with the status the project had then). The notes once kept in the
// private notes box are the log's first entry, undated, `from:
// "internal-notes"`.
export type ClientStatusEntry = {
  status?: string;
  changedAt?: string;
  note?: string;
  kind?: "note";
  from?: "internal-notes";
  // On the note a journal post drafted from the project leaves, the draft's
  // title, so a later no can name it (draftsMade in src/lib/sharing-words.ts).
  journal?: string;
};
export type ClientRecordFull = ClientRecordSafe & {
  budget?: string;
  // The owner's next follow-up: a calendar day and what it's for.
  followUpAt?: string;
  followUpNote?: string;
  // Today rows marked handled ("handled") or snoozed (until a calendar day),
  // by row key (src/lib/today.ts).
  todayDismissed?: Record<string, string>;
  // When each side last wrote, and when the client's newest held email came
  // (listClients only, from client_last_contact).
  lastInAt?: string;
  lastOutAt?: string;
  lastHeldAt?: string;
  // What the AI tools saved (getClientFull only).
  aiResults?: AiResults;
  // Notes from calls with the client (getClientFull only).
  calls?: ProjectCalls;
  // The email to julian@ the project was started from, as its hash
  // (getClientFull and listBookingMembers; absent before the column exists).
  sourceMailId?: string;
  source?: string;
  questionnaireSnapshot?: string;
  inquiryMessage?: string;
  referral?: string;
  statusHistory?: ClientStatusEntry[];
  collaborators?: CollaboratorEntry[];
  // Every second photographer's address, the ones only the address list holds
  // included (listBookingMembers only).
  collaboratorEmails?: string[];
  // The addresses copied on the project's mail (normalized, at most CC_MAX).
  // Admin and thread only; absent before the people columns exist.
  ccEmails?: string[];
  // Questionnaire answers held for the owner's review, which only the studio
  // reads (absent before their columns exist): when they came, exactly as
  // stored, which Accept and Discard echo (listClients and getClientFull),
  // and the answers (JSON keyed by field id), the questionnaire they answer
  // and their plan PDF's address (getClientFull only).
  questionnairePendingAt?: string;
  questionnairePending?: string;
  questionnairePendingService?: string;
  questionnairePendingPdf?: string;
  // Whether they're OK with a journal post about it (getClientFull only;
  // absent until it's noted, and before the column exists).
  onlineSharing?: OnlineSharing | null;
  createdAt?: string;
  updatedAt?: string;
};

// Supabase answers one read with at most 1,000 rows (PostgREST's max rows)
// and drops the rest without an error, so a read of a whole table or view goes
// page by page until it has every row counted at the start. Each page is the
// rows after the last one read, in the order of a unique `key` column, so a
// row added or deleted meanwhile never shifts another into a page already
// read. A page that comes back empty ends it early (rows deleted meanwhile).
// An error on any page is the answer.
export const PAGE_ROWS = 1000;
type CountedResult = DbResult & { count?: number | null };
async function readAll(key: string, page: (after: string | null) => PromiseLike<CountedResult>): Promise<DbResult> {
  const rows: Record<string, unknown>[] = [];
  let total: number | null | undefined;
  for (;;) {
    const res = await page(rows.length ? String(rows[rows.length - 1][key]) : null);
    if (res.error) return res;
    const got = (res.data as Record<string, unknown>[] | null) ?? [];
    total ??= res.count;
    rows.push(...got);
    if (!got.length || total == null || rows.length >= total) return { data: rows, error: null };
  }
}

// Every project, the most recently changed first, with when each side last
// wrote. Read in full whatever the store's size (readAll).
export async function listClients(): Promise<ClientRecordFull[]> {
  if (!isClientsStoreConfigured()) return [];
  const [{ data, error }, contact] = await Promise.all([
    readWithOptionalColumns(fullSelect, (sel) =>
      readAll("id", (after) => {
        const q = db().from(TABLE).select(sel, { count: "exact" });
        return (after ? q.gt("id", after) : q).order("id").limit(PAGE_ROWS);
      }),
    ),
    lastContactByProject(),
  ]);
  if (error) throw error;
  const changed = (r: ClientRecordFull) => Date.parse(r.updatedAt ?? "") || 0;
  return ((data as ClientRecordFull[] | null) ?? [])
    .sort((a, b) => changed(b) - changed(a))
    .map((r) => ({
      ...r,
      ...contact.get(r.id),
    }));
}

// Every project on one calendar day, whatever its status, for the date check
// (src/lib/date-check-store.ts): what names it, whose it is, and what says
// whether it's booked or held. A date is stored as typed ("Nov 20, 2027"), so
// each project's is read as a day here (eventDay) before its row is asked for.
export type ProjectOnDay = NameableRecord &
  Pick<ClientRecordFull, "id" | "email" | "partnerEmail" | "status" | "documents" | "holdUntil" | "bundleId">;

const IDS_PER_READ = 100;
export async function listProjectsOn(day: string): Promise<ProjectOnDay[]> {
  if (!isClientsStoreConfigured() || !day) return [];
  const dated = await readAll("id", (after) => {
    const q = db().from(TABLE).select("id, event_date", { count: "exact" }).not("event_date", "is", null);
    return (after ? q.gt("id", after) : q).order("id").limit(PAGE_ROWS);
  });
  if (dated.error) throw dated.error;
  const ids = rowsOf<{ id: string; event_date: string }>(dated.data)
    .filter((r) => eventDay(r.event_date) === day)
    .map((r) => r.id);
  const chunks = Array.from({ length: Math.ceil(ids.length / IDS_PER_READ) }, (_, i) =>
    ids.slice(i * IDS_PER_READ, (i + 1) * IDS_PER_READ),
  );
  const reads = await Promise.all(
    chunks.map((chunk) =>
      readWithOptionalColumns(
        () =>
          "id, clientName:client_name, email, status, serviceType:service_type, eventDate:event_date, documents" +
          cols(peopleGroup) +
          cols(bundleGroup) +
          cols(projectNameGroup) +
          cols(termsGroup),
        (sel) => db().from(TABLE).select(sel).in("id", chunk),
      ),
    ),
  );
  return reads.flatMap(({ data, error }) => {
    if (error) throw error;
    return rowsOf<ProjectOnDay>(data);
  });
}

// One page of whole project rows, every column, in id order: the ones after
// the id `after`, or the first. Empty past the last. For the file cleanup,
// which searches each row as text and may delete what no row names, so it
// throws when the store isn't set up or can't answer: a read that didn't
// happen is never "no rows".
export async function clientRowsAfter(after: string | null): Promise<Record<string, unknown>[]> {
  if (!isClientsStoreConfigured()) throw new Error("The client store isn't configured.");
  const rows = db().from(TABLE).select("*");
  const { data, error } = await (after ? rows.gt("id", after) : rows).order("id").limit(PAGE_ROWS);
  if (error) throw error;
  if (!data) throw new Error("The store answered no rows and no error.");
  return data;
}

// Whether the view has last_held_at (the newest email from the client's
// address held for the owner to check). A deploy before its SQL reads the
// view without it, noted once, and Today simply has no held-reply row.
let viewHasHeldAt = true;

// When each side last wrote, and the client's newest held email, by project
// (the client_last_contact view). The board reads it in full beside the
// projects (readAll); before the view exists it's empty.
async function lastContactByProject(): Promise<
  Map<string, { lastInAt?: string; lastOutAt?: string; lastHeldAt?: string }>
> {
  const read = () =>
    readAll("project_id", (after) => {
      const q = db()
        .from("client_last_contact")
        .select(`project_id, last_in_at, last_out_at${viewHasHeldAt ? ", last_held_at" : ""}`, { count: "exact" });
      return (after ? q.gt("project_id", after) : q).order("project_id").limit(PAGE_ROWS);
    });
  let { data, error } = await read();
  if (viewHasHeldAt && missingColumn(error, /\blast_held_at\b/)) {
    viewHasHeldAt = false;
    ({ data, error } = await read());
  }
  if (error) {
    if (error.code === "42P01" || /client_last_contact/.test(error.message ?? "")) {
      return new Map();
    }
    throw error;
  }
  type Row = {
    project_id: string;
    last_in_at: string | null;
    last_out_at: string | null;
    last_held_at?: string | null;
  };
  return new Map(
    ((data as unknown as Row[] | null) ?? []).map((r) => [
      r.project_id,
      {
        lastInAt: r.last_in_at ?? undefined,
        lastOutAt: r.last_out_at ?? undefined,
        lastHeldAt: r.last_held_at ?? undefined,
      },
    ]),
  );
}

export async function getClientFull(
  id: string,
): Promise<ClientRecordFull | null> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return null;
  const { data, error } = await readWithOptionalColumns(detailSelect, (sel) =>
    db().from(TABLE).select(sel).eq("id", id).maybeSingle(),
  );
  if (error) throw error;
  return (data as ClientRecordFull | null) ?? null;
}

const ADMIN_COLUMN: Record<string, string> = {
  clientName: "client_name",
  email: "email",
  phone: "phone",
  partnerName: "partner_name",
  status: "status",
  serviceType: "service_type",
  package: "package",
  eventDate: "event_date",
  guestCount: "guest_count",
  budget: "budget",
  planSummary: "plan_summary",
  planSummaryHtml: "plan_summary_html",
  projectName: "project_name",
  locations: "locations",
  paymentMethod: "payment_method",
  includedIn: "included_in",
};

// What the owner's save of a project's fields did. `joined`: the save carried
// a new client email under a guard on the project's `bundle_id` (BundleGuard),
// and that changed since the caller read it (the project joined a booking,
// say), so nothing was written and the caller reads the project again.
export type AdminUpdate = { joined: boolean };

// The owner's edits to one project's fields (ADMIN_COLUMN's names). The plan
// summary's HTML is written beside its text while its column is there; a
// store without it (a deploy ahead of its SQL) saves everything else, the
// plan's text included, and the dropped HTML is reported under `route` at
// warning. "Not chosen" and no included package are stored as no value. A
// one-off's client email is its booking's pair once it joins one, so with
// `guard` an edit carrying the email is made only while the project's
// `bundle_id` is the one the caller read (a booking's sessions change it
// together, through replaceBookingAddress in src/lib/bookings-store.ts).
export async function updateClientAdmin(
  id: string,
  fields: Record<string, unknown>,
  route = "admin/update",
  guard?: BundleGuard,
): Promise<AdminUpdate> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return { joined: false };
  const patch: Record<string, unknown> = {};
  for (const [k, col] of Object.entries(ADMIN_COLUMN)) {
    if (k in fields && fields[k] !== undefined) patch[col] = fields[k];
  }
  if (typeof patch.email === "string") patch.email = normalizeEmail(patch.email);
  // "Not chosen" is stored as no value, not an empty string.
  if (patch.payment_method === "") patch.payment_method = null;
  if (typeof patch.included_in === "string" && !patch.included_in.trim()) patch.included_in = null;
  // The guard is on the client's email alone.
  const emailGuard = typeof patch.email === "string" ? guard : undefined;
  // The status moves on its own, with its activity entry (and, when it
  // closes the project, the follow-up and hold cleared) in one statement.
  const status = patch.status as string | undefined;
  delete patch.status;
  const dropPlanHtml = (err: unknown) => {
    delete patch.plan_summary_html;
    Sentry.captureException(err, { tags: { route, stage: "plan-html" }, level: "warning" });
  };
  if ("plan_summary_html" in patch && !planHtmlGroup.present) {
    dropPlanHtml(new Error("plan_summary_html is missing from the store"));
  }
  if (Object.keys(patch).length) {
    patch.updated_at = nowIso();
    const write = () => withBundleGuard(db().from(TABLE).update(patch).eq("id", id), emailGuard).select("id");
    let { data, error } = await write();
    if ("plan_summary_html" in patch && missingColumn(error, planHtmlGroup.match)) {
      planHtmlGroup.present = false;
      dropPlanHtml(error);
      ({ data, error } = await write());
    }
    if (error) throw error;
    if (!data?.length && (await bundleMoved(id, emailGuard))) return { joined: true };
  }
  if (status !== undefined) {
    for (let tried = 0; await anotherTry(tried); tried++) {
      const from = await currentStatus(id);
      if (from === null || from === status) return { joined: false };
      if (await moveStatus(id, from, status, "Updated by admin", closes(from, status))) return { joined: false };
    }
    throw new Error("The status kept changing while it was being set.");
  }
  return { joined: false };
}

// Add a dated note to the project's activity log, under the status it has
// now. One statement (add_activity in supabase/schema.sql), so a note landing
// while a send moves the project isn't lost. Says whether the project exists.
export async function addNote(id: string, note: string, more: Pick<ClientStatusEntry, "journal"> = {}): Promise<boolean> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return false;
  const { data: row, error: selErr } = await db()
    .from(TABLE)
    .select("status")
    .eq("id", id)
    .maybeSingle();
  if (selErr) throw selErr;
  if (!row) return false;
  const { data, error } = await db().rpc("add_activity", {
    p_id: id,
    p_entry: { kind: "note", status: row.status, note, changedAt: nowIso(), ...more },
  });
  if (error) throw error;
  return data === true;
}

// Notes a journal post drafted from the project, by its title.
export const noteJournalDraft = (id: string, title: string): Promise<boolean> =>
  addNote(id, `Drafted a journal post: "${title}"`, { journal: title });

// ── A booking's sessions ──
//
// A booking (src/lib/bookings-store.ts, which reads and writes the bookings
// table) holds its sessions by their `bundle_id`. These read the sessions
// themselves; whether a `bundle_id` names a booking is the store's to say, so
// none of them treats a raw `bundle_id` as a booking. Its sessions are
// written only through the store's SQL functions, which keep one pair of
// addresses across them.

// Every row holding this `bundle_id`, in the owner's full projection with
// what a booking reads of every session: when its questionnaire came in (the
// thread's events), its call notes (the thread summary), and what else its
// people are read from on the thread (projectPeople: the email it was started
// from, and every second photographer's address). In no particular
// order: a booking's sessions (the store puts them in session
// order), or, for an id no booking names, the rows older code grouped under
// it (the booking panel names them). Empty before the bundle columns exist.
export async function listBookingMembers(bookingId: string): Promise<ClientRecordFull[]> {
  if (!isClientsStoreConfigured() || !isRecordId(bookingId) || !bundleGroup.present) return [];
  const { data, error } = await readWithOptionalColumns(
    () =>
      fullSelect() +
      cols(callsGroup) +
      cols(questionnaireAtGroup) +
      cols(sourceMailGroup) +
      (collaboratorGroup.present ? ", collaboratorEmails:collaborator_emails" : ""),
    (sel) => db().from(TABLE).select(sel).eq("bundle_id", bookingId),
  );
  if (error) throw error;
  return (data as ClientRecordFull[] | null) ?? [];
}

// How many sessions each of these booking ids has, whoever owns them, from one
// read: what the portal compares a person's own sessions with. Read to the last
// row (readAll), so a booking never seems smaller than it is. Empty before the
// bundle columns exist.
export async function bookingSizes(bookingIds: readonly string[]): Promise<Map<string, number>> {
  const sizes = new Map<string, number>();
  const wanted = bookingIds.filter(isRecordId);
  if (!isClientsStoreConfigured() || !wanted.length || !bundleGroup.present) return sizes;
  const { data, error } = await readAll("id", (after) => {
    const rows = db().from(TABLE).select("id, bundleId:bundle_id", { count: "exact" }).in("bundle_id", wanted);
    return (after ? rows.gt("id", after) : rows).order("id").limit(PAGE_ROWS);
  });
  if (error) throw error;
  for (const { bundleId } of rowsOf<{ bundleId: string }>(data)) sizes.set(bundleId, (sizes.get(bundleId) ?? 0) + 1);
  return sizes;
}

// How many sessions hold this booking id. 0 before the bundle columns exist.
export async function countBookingMembers(bookingId: string): Promise<number> {
  if (!isClientsStoreConfigured() || !isRecordId(bookingId) || !bundleGroup.present) return 0;
  const { count, error } = await db()
    .from(TABLE)
    .select("id", { count: "exact", head: true })
    .eq("bundle_id", bookingId);
  if (error) throw error;
  return count ?? 0;
}

// What the surprise rule reads of a project (isSurprise in
// src/lib/bundles.ts), for those with these ids, or holding one of these
// `bundle_id`s. Never shown to anyone. With a `signal` the read is a request of
// its own (surprisesAmong in bookings-store.ts).
export type SurpriseRow = SurpriseSession & { bundleId?: string | null };

export async function listSurpriseRows(
  column: "id" | "bundle_id",
  values: readonly string[],
  signal?: AbortSignal,
): Promise<SurpriseRow[]> {
  const wanted = [...new Set(values.filter(isRecordId))];
  if (!isClientsStoreConfigured() || !wanted.length || (column === "bundle_id" && !bundleGroup.present)) return [];
  const { data, error } = await readWithOptionalColumns(
    () =>
      "id, status, statusHistory:status_history, serviceType:service_type, package, eventDate:event_date, createdAt:created_at" +
      (bundleGroup.present ? ", bundleId:bundle_id" : "") +
      cols(projectNameGroup) +
      cols(includedGroup),
    (sel) => {
      const read = db().from(TABLE).select(sel).in(column, wanted);
      return signal ? read.abortSignal(signal) : read;
    },
  );
  if (error) throw error;
  return rowsOf<SurpriseRow>(data);
}

// A session of a booking as its owner's read carries it, with when it was
// made, which only puts the sessions in order on the server
// (getBookingSessionsForEmail in src/lib/bookings-store.ts drops it before
// any page sees it).
export type OwnedSessionRow = ClientRecordSafe & { createdAt?: string };

// The sessions holding these booking ids that a person owns, as the client or
// the partner (ownedRows, each tagged with which), in the client's one-project
// projection plus when each was made; each names its booking (`bundleId`).
// Server only: the portal reads a booking's sessions through
// listBookingSessionsForEmail, never these rows.
export async function ownedBookingRows(
  bookingIds: readonly string[],
  email: string,
  surprises: SurpriseCheck,
): Promise<Owned<OwnedSessionRow>[]> {
  const wanted = bookingIds.filter(isRecordId);
  if (!isClientsStoreConfigured() || !wanted.length || !bundleGroup.present) return [];
  const e = normalizeEmail(email);
  return ownedRows<OwnedSessionRow>(
    (column) =>
      readWithOptionalColumns(
        () => projectForOwnerSelect() + ", createdAt:created_at",
        (sel) => db().from(TABLE).select(sel).in("bundle_id", wanted).eq(column, e),
      ),
    { partner: surprises },
  );
}

// The projects either address of a booking's pair owns, as the client or the
// partner, in the owner's full projection, each once, the most recently
// changed first: what the booking panel offers to add, with the ones in
// another booking or with another pair for it to show as such.
export async function listProjectsByPair(pair: readonly string[]): Promise<ClientRecordFull[]> {
  if (!isClientsStoreConfigured()) return [];
  const addresses = [...new Set(pair.map(normalizeEmail).filter(Boolean))];
  const lists = await Promise.all(
    addresses.map((address) =>
      ownedRows<ClientRecordFull>(
        (column) =>
          readWithOptionalColumns(fullSelect, (sel) =>
            db().from(TABLE).select(sel).eq(column, address).order("updated_at", { ascending: false }),
          ),
        { partner: "all" },
      ),
    ),
  );
  const byId = new Map<string, ClientRecordFull>();
  for (const row of lists.flat()) if (!byId.has(row.id)) byId.set(row.id, untagged(row));
  const changed = (r: ClientRecordFull) => Date.parse(r.updatedAt ?? "") || 0;
  return [...byId.values()].sort((x, y) => changed(y) - changed(x));
}

// What "Sharing online" reads of a project beside the one it's on
// (src/lib/sharing-words.ts), with what names it.
export type SharingNear = SharingRow & NameableRecord;

// The projects whose no or limit on sharing bears on this one: the other
// sessions of its booking (`bookingId`), and the others its client or partner
// owns on the same day, a wedding's film kept as a project of its own, say.
// Each with its activity log, for the journal posts drafted from it. For the
// owner alone: the Details tab and its save, the journal's drafter, and the alert
// about new answers.
export async function listSharingNear(
  record: Pick<ClientRecordFull, "id" | "email" | "partnerEmail" | "eventDate">,
  bookingId?: string,
): Promise<SharingNear[]> {
  if (!isClientsStoreConfigured()) return [];
  const projection = () =>
    "id, serviceType:service_type, eventDate:event_date, questionnaireSnapshot:questionnaire_snapshot, statusHistory:status_history" +
    cols(projectNameGroup) +
    cols(pendingGroup) +
    cols(sharingGroup);
  const day = dayWritten(record.eventDate);
  const addresses = day
    ? [...new Set([record.email, record.partnerEmail].map((a) => normalizeEmail(a ?? "")).filter(Boolean))]
    : [];
  const [sessions, ...owned] = await Promise.all([
    bookingId && isRecordId(bookingId) && bundleGroup.present
      ? readWithOptionalColumns(projection, (sel) => db().from(TABLE).select(sel).eq("bundle_id", bookingId))
      : Promise.resolve<DbResult>({ data: [], error: null }),
    ...addresses.map((address) =>
      ownedRows<SharingNear>(
        (column) => readWithOptionalColumns(projection, (sel) => db().from(TABLE).select(sel).eq(column, address)),
        { partner: "all" },
      ),
    ),
  ]);
  if (sessions.error) throw sessions.error;
  const near = new Map<string, SharingNear>();
  for (const row of rowsOf<SharingNear>(sessions.data)) near.set(row.id, row);
  for (const row of owned.flat()) if (!near.has(row.id) && dayWritten(row.eventDate) === day) near.set(row.id, untagged(row));
  near.delete(record.id);
  return [...near.values()];
}

// A booking's sessions, each with its own answer about sharing online and any
// answers of theirs held for review, which may say something of it: for the
// journal's drafter alone, when a post is about the whole booking. The read of a
// booking's sessions that the hub and the portal share (listBookingMembers)
// never asks for either. One no longer in the booking comes back as it was
// given, with no answer.
export async function withSessionSharing(sessions: readonly ClientRecordFull[], bookingId: string): Promise<ClientRecordFull[]> {
  if (!isClientsStoreConfigured() || !isRecordId(bookingId) || !bundleGroup.present) return [...sessions];
  const { data, error } = await readWithOptionalColumns(
    () => "id" + cols(sharingGroup) + cols(pendingGroup),
    (sel) => db().from(TABLE).select(sel).eq("bundle_id", bookingId),
  );
  if (error) throw error;
  type Row = Pick<ClientRecordFull, "id" | "onlineSharing" | "questionnairePending">;
  const answers = new Map(rowsOf<Row>(data).map((row) => [row.id, row]));
  return sessions.map((s) => ({ ...s, ...answers.get(s.id) }));
}

// The projects at Shot or later, or closed as archived, with what names each and
// tells whether it's over, for the list a journal post is started from.
export type ShotRow = NameableRecord & Pick<ClientRecordFull, "id" | "status" | "statusHistory" | "secondaryDates">;
export async function listShotProjects(): Promise<ShotRow[]> {
  if (!isClientsStoreConfigured()) return [];
  const { data, error } = await readWithOptionalColumns(
    () =>
      "id, clientName:client_name, status, serviceType:service_type, eventDate:event_date, secondaryDates:secondary_dates, statusHistory:status_history" +
      cols(projectNameGroup),
    (sel) =>
      readAll("id", (after) => {
        const q = db()
          .from(TABLE)
          .select(sel, { count: "exact" })
          .in("status", ["shot", "editing", "delivered", "complete", "archived"] satisfies ClientStatus[]);
        return (after ? q.gt("id", after) : q).order("id").limit(PAGE_ROWS);
      }),
  );
  if (error) throw error;
  return rowsOf<ShotRow>(data);
}

// Whether the store holds the answer about sharing. Once a read has found the
// column missing, this asks again, so running the SQL is enough.
export async function sharingColumnPresent(): Promise<boolean> {
  if (sharingGroup.present || !isClientsStoreConfigured()) return true;
  const { error } = await db().from(TABLE).select("online_sharing").limit(1);
  if (error && !missingColumn(error, sharingGroup.match)) throw error;
  sharingGroup.present = !error;
  return sharingGroup.present;
}

// Saves the answer about sharing over the one saved at `was` ("" for none), in
// one statement: `changed` when another save got there first or the project is
// gone, so an old yes never lands over a newer no.
export async function saveOnlineSharing(
  id: string,
  next: OnlineSharing,
  was: string,
): Promise<"saved" | "changed" | "sql-missing"> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return "changed";
  const write = db().from(TABLE).update({ online_sharing: next, updated_at: nowIso() }).eq("id", id);
  const { data, error } = await (was
    ? write.eq("online_sharing->>at", was)
    : write.is("online_sharing", null)
  ).select("id");
  if (missingColumn(error, sharingGroup.match)) return "sql-missing";
  if (error) throw error;
  return data?.length ? "saved" : "changed";
}

// Permanently delete one project row (admin-only). No-ops cleanly when the
// store isn't configured. A booking's other sessions are unaffected — only
// this row goes; ending a booking it leaves bare (dissolveBooking in
// src/lib/bookings-store.ts) and the stored files its entries point to are
// the caller's to deal with (documentsOf lists them).
export async function deleteClient(id: string): Promise<void> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return;
  const { error } = await db().from(TABLE).delete().eq("id", id);
  if (error) throw error;
}

// Save what an AI tool worked out for a project, one kind at a time (see
// save_ai_result in supabase/schema.sql).
export async function saveAiResult<K extends SavedAiKind>(
  id: string,
  kind: K,
  saved: NonNullable<AiResults[K]> extends SavedAiResult<infer T> ? SavedAiResult<T> : never,
): Promise<void> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return;
  const { error } = await db().rpc("save_ai_result", {
    p_id: id,
    p_kind: kind,
    p_result: saved,
  });
  if (error) throw error;
}

// The email drafts an email on a project could have started from: the ones
// kept on it and on every row that shares its `bundle_id`, since a booking's
// email can go out from another session's page. Null when there's no such
// project.
export async function readKeptDrafts(id: string): Promise<string[] | null> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return null;
  type Row = { bundle_id?: string | null; drafts?: { result?: unknown } | null };
  const projection = () =>
    "id" + (bundleGroup.present ? ", bundle_id" : "") + (aiGroup.present ? ", drafts:ai_results->drafts" : "");
  const row = await readProjectRow<Row>(id, projection);
  if (!row) return null;
  let rows = [row];
  if (row.bundle_id && aiGroup.present) {
    const { data, error } = await db().from(TABLE).select("drafts:ai_results->drafts").eq("bundle_id", row.bundle_id);
    if (error) throw error;
    rows = (data as Row[] | null) ?? rows;
  }
  return rows.flatMap((r) => (Array.isArray(r.drafts?.result) ? r.drafts.result : [])).filter((d) => typeof d === "string");
}

// Keeps a draft on its project beside the ones before it, the oldest going
// first. They're read again here, since another draft may have been kept
// while this one was being written.
export async function keepDraft(id: string, text: string): Promise<void> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return;
  const row = await readProjectRow<{ drafts?: { result?: string[] } | null }>(
    id,
    () => "id" + (aiGroup.present ? ", drafts:ai_results->drafts" : ""),
  );
  if (!row) return;
  await saveAiResult(id, "drafts", {
    result: [...(row.drafts?.result ?? []), text].slice(-DRAFTS_KEPT),
    at: new Date().toISOString(),
  });
}

// What saving to a call found: the call had been saved since the copy the
// patch was typed against (nothing changed), or it was saved, with whether the
// call was already marked held and the project's status.
export type CallSave =
  | { conflict: true }
  | { conflict: false; savedAt?: string; held: boolean; status?: string };

// Merge a patch into one call (see merge_call in supabase/schema.sql): answers
// and the questions they were typed under key by key, the held time kept once
// set, anything else replaced. Answers and notes are stamped with the time
// they were saved, the copy that saved them (`writer`) and that copy's count
// of saves (`seq`), and with `base` (the stamp they were typed against, "" for
// never saved) land only when nothing was saved since by another copy, or by
// a later save of this one. Null without a store or for no such project.
export async function saveCall(
  id: string,
  call: CallKind,
  patch: CallNotes,
  base?: string,
  writer?: string,
  seq?: number,
): Promise<CallSave | null> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return null;
  const notes = patch.answers !== undefined || patch.notes !== undefined;
  const savedAt = notes ? nowIso() : undefined;
  const stamp = { savedAt, ...(writer ? { savedBy: writer, savedSeq: seq } : {}) };
  const { data, error } = await db().rpc("merge_call", {
    p_id: id,
    p_call: call,
    p_patch: savedAt ? { ...patch, ...stamp } : patch,
    p_base: base ?? null,
    p_writer: writer ?? null,
    p_seq: seq ?? null,
  });
  if (error) throw error;
  const found = data as { conflict: boolean; held?: boolean; status?: string } | null;
  if (!found) return null;
  if (found.conflict) return { conflict: true };
  return { conflict: false, savedAt, held: !!found.held, status: found.status };
}

// Mark one Today row handled, or snooze it until a calendar day (see
// dismiss_today in supabase/schema.sql).
export async function dismissToday(id: string, key: string, value: "handled" | string): Promise<void> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return;
  const { error } = await db().rpc("dismiss_today", { p_id: id, p_key: key, p_value: value });
  if (error) throw error;
}
