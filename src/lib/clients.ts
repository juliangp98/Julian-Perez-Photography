// Server-only helpers for the private client store (Supabase Postgres).
//
// One row = one PROJECT (a single service engagement); the email is the
// PERSON. A person can have several projects (e.g. engagement + wedding, or
// maternity + newborn), and two or more projects can be linked into a BUNDLE
// via a shared `bundle_id` + `bundle_label`. Lead capture matches by
// email + service so distinct services become distinct projects.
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
// (`detailSelect()`) alone. The Cc list never owns a project:
// it is read only by the admin, the thread and the Email Worker's lookup
// (ccProjectsFor), and an array is only ever searched through arrayHas's
// quoted filter.

import "server-only";
import { randomUUID } from "node:crypto";
import * as Sentry from "@sentry/nextjs";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  CLIENT_STATUS_TERMINAL,
  statusRank,
  type ClientStatus,
  type StageProject,
} from "@/lib/client-status";
import { documentType, documentTypeLabel } from "@/lib/labels";
import { missingColumn, missingFunction } from "@/lib/missing-column";
import { shootAnswers } from "@/lib/questionnaire-digest";
import type { AiResults, SavedAiKind, SavedAiResult } from "@/lib/ai-results";
import type { CallKind, CallNotes, ProjectCalls } from "@/lib/calls";
import { STUDIO_TIME_ZONE, formatHumanDate, normalizeEmail, studioToday } from "@/lib/field-format";
import { sentTemplates, shootPassed, stillReserving, type SentEmail } from "@/lib/next-step";
import { pgTextArray, rankOwned } from "@/lib/project-people";
import { plainAddress } from "@/lib/email/inbound";
import { clientFirst } from "@/lib/email/thread-mail";
import { planPdfFor } from "@/lib/plan-pdfs";
import { heldPdfName, snapshotAnswers } from "@/lib/project-files";
import { projectDisplayName } from "@/lib/project-name";
import { isRecordId } from "@/lib/record-id";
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
  bundleId?: string;
  bundleLabel?: string;
  projectName?: string;
  // How the client will pay (a PAYMENT_METHODS value). Shown to the client,
  // not to a second photographer.
  paymentMethod?: string;
  // The day a held date opens again (`yyyy-MM-dd`), while a proposal is out.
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
// Bundles and the project name.
const optionalGroup: ColumnGroup = {
  present: true,
  select: ", bundleId:bundle_id, bundleLabel:bundle_label, projectName:project_name",
  match: /(bundle_id|bundle_label|project_name)/,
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
// page only, where it names the founding row (projectPeople's foundingKey).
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
const COLUMN_GROUPS = [
  optionalGroup,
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
    cols(optionalGroup) +
    cols(termsGroup) +
    cols(peopleGroup)
  );
}
function fullSelect(): string {
  return (
    safeSelect() +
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
// answers came in and the plan summary's HTML.
function detailSelect(): string {
  return (
    fullSelect() +
    cols(aiGroup) +
    cols(callsGroup) +
    cols(sourceMailGroup) +
    cols(pendingGroup) +
    cols(questionnaireAtGroup) +
    cols(planHtmlGroup)
  );
}
// The single-project owner read — the safe projection plus the questionnaire
// snapshot, so a signed-in client can review (and resubmit) their own answers,
// when those answers came in, and the plan summary's HTML. Owner-gated by id +
// email at the call site; never used for the list.
function projectForOwnerSelect(): string {
  return (
    safeSelect() +
    ", questionnaireSnapshot:questionnaire_snapshot" +
    cols(questionnaireAtGroup) +
    cols(planHtmlGroup)
  );
}
// A second photographer's read: no package or payment terms. The documents
// column is narrowed afterwards to the kinds they may see
// (collaboratorDocuments), since it is one JSON array.
function collaboratorSelect(): string {
  return VIEWER_SELECT_BASE + cols(optionalGroup);
}
function collaboratorDocuments(
  docs: ClientDocumentEntry[] | undefined,
): ClientDocumentEntry[] {
  return (docs ?? []).filter((d) => documentType(d.type)?.collaborator);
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

// The rows a person owns: `build(column)` runs the caller's query filtered by
// `.eq(column, <their address>)`, once on `email` and, with `partner` on and
// the people columns present, once on `partner_email`. The client's rows come
// first, each list in its own order, once each by id (owning a row as its
// client wins). An error from the client's query is thrown; from the
// partner's, only a missing `partner_email` (a store before the people SQL)
// is forgiven, which turns the people columns off and answers the client's
// rows alone.
export async function ownedRows<T extends { id: string }>(
  build: (column: OwnerColumn) => PromiseLike<DbResult>,
  { partner }: { partner: boolean },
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
// project, as its client or its partner? `limit(1)` because there may be
// several rows per email.
export async function findClientIdByEmail(
  email: string,
): Promise<string | null> {
  if (!isClientsStoreConfigured()) return null;
  const e = normalizeEmail(email);
  const rows = await ownedRows<{ id: string }>(
    (column) => db().from(TABLE).select("id").eq(column, e).limit(1),
    { partner: true },
  );
  return rows[0]?.id ?? null;
}

// All projects a person owns, as the client or the partner, each tagged with
// which: their own first, then the ones they're the partner on, each newest
// first. The portal menu lists these.
export async function listProjectsByEmail(
  email: string,
): Promise<Owned<ClientRecordSafe>[]> {
  if (!isClientsStoreConfigured()) return [];
  const e = normalizeEmail(email);
  return ownedRows<ClientRecordSafe>(
    (column) =>
      readWithOptionalColumns(safeSelect, (sel) =>
        db().from(TABLE).select(sel).eq(column, e).order("updated_at", { ascending: false }),
      ),
    { partner: true },
  );
}

// A project as its owner reads it in the portal, with who they are on it.
export type OwnedProject = ClientRecordSafe & { viewer: PortalViewer };

// A single project, but ONLY if this email is its client or its partner —
// the ownership gate for every portal project page + mutation (prevents IDOR
// across people). Uses the owner projection so the couple see their own
// questionnaire snapshot. `viewer` says which of the couple is reading; an
// address that is both (an older row) reads as the client.
export async function getProjectForEmail(
  id: string,
  email: string,
): Promise<OwnedProject | null> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return null;
  const e = normalizeEmail(email);
  const rows = await ownedRows<ClientRecordSafe>(
    (column) =>
      readWithOptionalColumns(projectForOwnerSelect, (sel) =>
        db().from(TABLE).select(sel).eq("id", id).eq(column, e).maybeSingle(),
      ),
    { partner: true },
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
export async function emailHasPortalAccess(email: string): Promise<boolean> {
  if (!isClientsStoreConfigured()) return false;
  if (await findClientIdByEmail(normalizeEmail(email))) return true;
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
export async function listPortalProjects(email: string): Promise<PortalProject[]> {
  if (!isClientsStoreConfigured()) return [];
  const e = normalizeEmail(email);
  const owned = await listProjectsByEmail(e);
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
// collaborator gets the narrower projection: no package, payment terms or
// message thread, and only the links and files meant for them, plus the
// planning answers they shoot from (without the booking ones). Distinct from
// getProjectForEmail so WRITES (which use that) stay strictly owner-only.
export async function getProjectForViewer(
  id: string,
  email: string,
): Promise<{ record: ClientRecordSafe; viewerRole: PortalViewerRole; viewer?: PortalViewer } | null> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return null;
  const e = normalizeEmail(email);

  // Owner path first — also covers the pre-migration window with no extra query.
  const owned = await getProjectForEmail(id, e);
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
      // booking (the package chosen, add-ons, booked or still deciding).
      questionnaireSnapshot: shootAnswers(rest.serviceType, rest.questionnaireSnapshot),
    },
    viewerRole: "collaborator",
  };
}

// What a project's stage tracker reads, for the projects a client is shown:
// the status, the statuses in its log, whether its call was held, the kinds of
// its links (stagesFor in client-status.ts), whether the date is still being
// reserved (stillReserving), whether the proposal went out by email and
// whether the shoot is past (shootPassed). The
// reserving test reads the templates sent on the project, from its emails
// (`sends`, by project id, as messages.ts lists them) and its log. The log,
// the call notes and the emails are owner-side, so only these facts leave
// this function.
export async function listStageFacts(
  ids: string[],
  sends: ReadonlyMap<string, SentEmail[]> = new Map(),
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
    statusHistory?: { status?: string; note?: string }[];
    documents?: { type?: string; uploadedBy?: string; paidAt?: string }[];
    calls?: ProjectCalls;
  };
  const today = studioToday();
  for (const r of (data as Row[] | null) ?? []) {
    const sent = sentTemplates(sends.get(r.id) ?? [], r.statusHistory ?? []);
    const reserving = stillReserving(r, sent.has("booking-welcome"), today);
    facts.set(r.id, {
      status: r.status,
      statusHistory: (r.statusHistory ?? []).map((h) => ({ status: h.status })),
      calls: { discovery: { heldAt: r.calls?.discovery?.heldAt } },
      documents: (r.documents ?? []).map((d) => ({ type: d.type })),
      // Both are set as they are; a date still being reserved reads first
      // (shownStatus), and a second photographer, who isn't told how the
      // booking stands, goes by the shoot date alone.
      reserving,
      shot: shootPassed(r, today),
      proposalSent: sent.has("proposal") || sent.has("discovery-recap"),
    });
  }
  return facts;
}

// ── Writes ──

// How a caller's own read of a person's projects is built: its projection
// (a getter when it changes with optional columns) and those columns' flag.
type OwnedSelect = { select: string | (() => string); columns?: ColumnFlag };
const projectionOf = (select: OwnedSelect["select"]) => (typeof select === "string" ? () => select : select);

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
// `columns` is the flag of optional columns in `select`, turned off and read
// again without them when the store lacks them.
export async function openProjectFor<T extends { id: string; status?: string }>(
  select: string | (() => string),
  email: string,
  service: string | null | undefined,
  { source, partner = false, columns }: { source?: string; partner?: boolean; columns?: ColumnFlag } = {},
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
        columns ? [columns] : [],
      ),
    { partner },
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
        columns ? [columns] : [],
      ),
    { partner: true },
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
        columns ? [columns] : [],
      ),
    { partner: true },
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
// address (formCandidates). Who sent a submit is then judged on the project
// it landed on (trustOn): one trusted there is applied as it always was; a
// keyless questionnaire onto a project with answers is held for the owner's
// review, and one onto a project without fills only what's empty.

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
};
const FORM_BASE = "id, email, client_name, partner_name, status, service_type, event_date, source, created_at";
// A form's projection: FORM_BASE, the caller's own columns (`extra`), and the
// optional columns while they exist.
const formProjection = (extra: string) => () =>
  FORM_BASE +
  extra +
  (optionalGroup.present ? ", project_name" : "") +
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

// A form's by-id read. Any error reads as no project, so the form falls back
// to matching by its email, as the read always has; it's reported at warning
// under the form's route.
function readFormProject<T>(id: string, projection: () => string, route: FormRoute): Promise<T | null> {
  return readProjectRow<T>(id, projection).catch((err: unknown) => {
    Sentry.captureException(err, { tags: { route, stage: "by-id-read" }, level: "warning" });
    return null;
  });
}

// Whether a stored address is this (normalized) one.
const sameAddress = (stored: string | null | undefined, email: string) =>
  !!stored && normalizeEmail(stored) === email;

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
    { partner: true },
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

// Where a form lands: by the posted id when the project is unclaimed or
// already this address's, as its client or its partner, so a leaked link
// can't write into someone else's record (`byId`); else the address's best
// candidate (formCandidates), with the others it could have landed on. None
// when the address has no candidate. `route` is the form's, as its failures
// are tagged.
async function landFormProject<T extends FormRow>(
  projection: () => string,
  email: string,
  service: string | null,
  projectId: string | undefined,
  route: FormRoute,
): Promise<{ row?: T; byId: boolean; others: OtherProject[] }> {
  if (projectId && isRecordId(projectId)) {
    const row = await readFormProject<T>(projectId, projection, route);
    if (row && (!row.email || sameAddress(row.email, email) || sameAddress(row.partner_email, email))) {
      return { row, byId: true, others: [] };
    }
  }
  const [first, ...rest] = await formCandidates<T>(projection, email, service);
  return { row: first ? untagged(first) : undefined, byId: false, others: rest.map(otherProject) };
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
  const session = trust?.sessionEmail?.trim() ? normalizeEmail(trust.sessionEmail) : "";
  if (session && (sameAddress(project.email, session) || sameAddress(project.partner_email, session))) {
    return { by: "session", email: session };
  }
  return undefined;
}

// What an inquiry's capture answers: which project, whether it now holds this
// message, whether it existed, how the submit was trusted there (`trusted`;
// a repeat inquiry without it is the caller's to hold for the owner) and the
// other open projects it could have landed on.
export type InquiryCapture = {
  id: string;
  messageStored: boolean;
  existed: boolean;
  trusted?: TrustedBy;
  others: OtherProject[];
};

// Create or update a project from an inquiry. Lands where landFormProject
// says, so a new service for an existing person becomes a separate project
// while a repeat inquiry for the same service updates the existing one. On
// a match it only fills blank fields and bumps the timestamp (never clobbers
// a curated field or an advanced status), whether or not the submit is
// trusted. New projects start at `new-inquiry`.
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
  // The id the form's link posted (a created project's completion link):
  // attached there when the email is the project's client's or partner's.
  projectId?: string;
  trust?: FormTrust;
}): Promise<InquiryCapture | null> {
  if (!isClientsStoreConfigured()) return null;
  const email = normalizeEmail(input.email);
  const ts = nowIso();

  type FillRow = FormRow & {
    phone?: string | null;
    budget?: string | null;
    referral?: string | null;
    inquiry_message?: string | null;
  };
  const { row: existing, byId, others } = await landFormProject<FillRow>(
    formProjection(", phone, budget, referral, inquiry_message"),
    email,
    input.service || null,
    input.projectId,
    "inquire",
  );

  if (existing?.id) {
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
    // Whether the project now holds this message (a repeat inquiry keeps the
    // first one), so what's said about it is saved only when it matches.
    const messageStored =
      !!input.message &&
      (!existing.inquiry_message ||
        existing.inquiry_message.trim() === input.message.trim());
    const { error } = await db().from(TABLE).update(patch).eq("id", existing.id);
    if (error) throw error;
    const trusted = trustOn(existing, byId, email, input.trust);
    return { id: existing.id, messageStored, existed: true, ...(trusted ? { trusted } : {}), others };
  }

  const locations = input.location
    ? [{ label: "Venue / location", address: input.location }]
    : [];
  const id = await insertInquiry(
    {
      client_name: input.name,
      email,
      phone: input.phone || null,
      service_type: input.service || null,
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
// them) and its status.
export type MoveTarget = {
  id: string;
  label: string;
  email?: string;
  partnerEmail?: string;
  status?: string;
};

// How many projects the Move list offers: those of the people the thread's
// rows name, then the newest others.
const MOVE_PEOPLE_MAX = 50;
const MOVE_OTHERS_MAX = 200;

// The projects a message on this thread can move to: first those where any
// of `addresses` (the project's client and partner, the thread's portal and
// inquiry writers) is the client or the partner, any status, newest updated
// first, at most 50; then the newest 200 others. Each once, the project
// itself (`exceptId`) left out. Addresses that aren't plain are skipped.
export async function listMoveTargets(addresses: readonly string[], exceptId?: string): Promise<MoveTarget[]> {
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
  };
  const projection = () =>
    "id, email, status, clientName:client_name, serviceType:service_type, eventDate:event_date, updatedAt:updated_at" +
    cols(optionalGroup) +
    cols(peopleGroup);
  const theirs = plain.length
    ? await ownedRows<Row>(
        (column) =>
          readWithOptionalColumns(projection, (sel) =>
            db().from(TABLE).select(sel).in(column, plain).order("updated_at", { ascending: false }).limit(MOVE_PEOPLE_MAX),
          ),
        { partner: true },
      )
    : [];
  const first = theirs
    .filter((r) => r.id !== exceptId)
    .sort((a, b) => (Date.parse(b.updatedAt ?? "") || 0) - (Date.parse(a.updatedAt ?? "") || 0))
    .slice(0, MOVE_PEOPLE_MAX);
  const seen = new Set([...first.map((r) => r.id), ...(exceptId ? [exceptId] : [])]);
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
// With `partner` (the portal's create-project), a project this address is the
// partner on counts too. Of several, the first in the forms' order
// (rankFormProjects: not lost before lost, their own before the partner's,
// Booked or later before earlier, the newest created). `as` says which of the
// couple the address is on it, and `clientFirst` names the project's client.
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
  { partner = false }: { partner?: boolean } = {},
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
    { partner },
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
// - applied: trusted there (or a new project made for them), as a submit
//   always was: the snapshot replaced, the synced fields written, Booked or
//   later moved to planning, the plan PDF listed;
// - filled: keyless onto a project with no answers: the snapshot written,
//   the synced fields only where they were empty, the status left, the plan
//   PDF listed;
// - held: keyless onto a project with answers: held for the owner's review,
//   the project unchanged but for `updated_at`, the plan PDF stored with the
//   held answers and not listed.
export type FormOutcome = "applied" | "filled" | "held";

// What a questionnaire's capture answers: the project and what became of the
// answers there (FormOutcome), whether the project was made for them, how
// the submit was trusted (`trusted`), and the other open projects it could
// have landed on. Applied over held answers, the held set it cleared
// (`clearedHeld`: when it came, as stored, and its plan PDF, for the caller
// to delete; the activity log says so already). Held, the plan PDF of the
// held set these replaced (`replacedPdf`, for the caller to delete).
export type QuestionnaireCapture = {
  id: string;
  outcome: FormOutcome;
  created: boolean;
  trusted?: TrustedBy;
  others: OtherProject[];
  clearedHeld?: { at: string; pdf?: string };
  replacedPdf?: string;
};

// A questionnaire's read of a project: the form's columns and the synced
// fields and snapshot it writes.
type QRow = FormRow & {
  package?: string | null;
  guest_count?: number | null;
  questionnaire_snapshot?: string | null;
};
const questionnaireProjection = formProjection(", package, guest_count, questionnaire_snapshot");

// Answers as a capture applies them: who sent them (the form's email and
// full name), the questionnaire they answer, the snapshot, and the plan PDF
// to list.
type AnswersIn = {
  email: string;
  name?: string;
  service?: string | null;
  answersJson: string;
  pdf?: { label: string; url: string };
};

// The structured answers synced onto the record so the portal and the admin
// reflect them without re-entry, one canonical value per field (the bare
// package name, etc.): the package, the date, the partner's name and the
// guest count. A snapshot that isn't a JSON object syncs nothing.
function syncedAnswers(answersJson: string, row: QRow | undefined, partnerSubmit: boolean): Record<string, unknown> {
  const a = snapshotAnswers(answersJson);
  const str = (k: string) => (typeof a[k] === "string" ? (a[k] as string).trim() : "");
  const synced: Record<string, unknown> = {};
  const pkg = str("package");
  if (pkg && pkg !== "Still deciding") synced.package = pkg;
  const ed = str("eventDate");
  if (ed) synced.event_date = ed;
  const pn = str("partnerFullName");
  // A partner who kept the client's name (the keyed link prefilled it)
  // filled the form in as the client, so its partner's name is theirs.
  // Otherwise their own name is the form's full name, and the partner's name
  // field names the client: the partner's name is filled from the full name,
  // only when it's empty.
  const fullName = str("fullName");
  const keptClientName =
    !!fullName && !!row?.client_name && fullName.toLowerCase() === row.client_name.trim().toLowerCase();
  if (!partnerSubmit || keptClientName) {
    if (pn) synced.partner_name = pn;
  } else if (fullName && !row?.partner_name?.trim()) {
    synced.partner_name = fullName;
  }
  const gc = str("guestCount");
  if (gc && !Number.isNaN(Number(gc))) synced.guest_count = Number(gc);
  return synced;
}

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

// The write that applies answers to a project, as a trusted submit does:
// the snapshot replaced, the synced fields written whatever was there, and
// the blank fields filled. The partner's submit is read from their side
// (partnerSubmitOf). With `version` (the row's updated_at as read), it's made
// only while the row still has that value. `answersAt` is when the answers
// came in (questionnaire_at), now unless given. Says whether it wrote.
async function writeAnswers(
  row: QRow,
  a: AnswersIn,
  version?: { updatedAt: string | null },
  answersAt: string = nowIso(),
): Promise<boolean> {
  const partnerSubmit = partnerSubmitOf(row, a.email);
  const patch: Record<string, unknown> = {
    questionnaire_snapshot: a.answersJson,
    questionnaire_at: answersAt,
    ...syncedAnswers(a.answersJson, row, partnerSubmit),
    ...blankFields(row, a, partnerSubmit),
    updated_at: nowIso(),
  };
  let write = db().from(TABLE).update(patch).eq("id", row.id);
  if (version) write = version.updatedAt ? write.eq("updated_at", version.updatedAt) : write.is("updated_at", null);
  const { data, error } = await write.select("id");
  if (error) throw error;
  return !!data?.length;
}

// What follows applied answers, before their plan PDF is listed: Booked or
// later moves to planning.
async function moveToPlanning(row: QRow): Promise<void> {
  if (statusRank(row.status ?? undefined) >= statusRank("booked")) {
    await advanceStatus(row.id, "planning", "Questionnaire submitted");
  }
}

// A project's snapshot is blank: the filter a fill is guarded by.
const BLANK_SNAPSHOT = 'questionnaire_snapshot.is.null,questionnaire_snapshot.eq.""';

// Fills a project that has no answers, in one write guarded on the snapshot
// still being blank: the snapshot, each synced field only where it's empty,
// and the blank fields. The status stays. The plan PDF is listed, since
// these are its first answers. False, with nothing written, when answers
// arrived meanwhile.
async function fillAnswers(row: QRow, a: AnswersIn): Promise<boolean> {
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
  if (!data?.length) return false;
  await listPlanPdf(row.id, a.pdf);
  return true;
}

// Attach a questionnaire submission to its project (creating one when the
// address has none to land on), and say what became of the answers
// (QuestionnaireCapture). Lands where landFormProject says. Trusted there
// (trustOn), or on a new project, the answers are applied: written
// (writeAnswers), Booked or later moved to planning (moveToPlanning) and the
// plan PDF listed. On an existing project any set held there is claimed
// first, then the answers written over it, with a note in its activity log,
// or the set put back when the write fails. Keyless, they fill a project
// with no answers (fillAnswers), or are held (holdAnswers) when it has some
// or gained some meanwhile. Throws when the store fails, holding included.
export async function attachQuestionnaire(input: {
  name?: string;
  email: string;
  service?: string;
  answersJson: string;
  pdf?: { label: string; url: string };
  // The id the form's link posted (a created project's completion link):
  // attached there when the email is the project's client's or partner's.
  projectId?: string;
  trust?: FormTrust;
}): Promise<QuestionnaireCapture | null> {
  if (!isClientsStoreConfigured()) return null;
  const email = normalizeEmail(input.email);
  const service = input.service || null;
  const answers: AnswersIn = { email, name: input.name, service, answersJson: input.answersJson, pdf: input.pdf };
  const { row: existing, byId, others } = await landFormProject<QRow>(
    questionnaireProjection,
    email,
    service,
    input.projectId,
    "questionnaire",
  );

  if (!existing) {
    const ts = nowIso();
    const { data, error } = await db()
      .from(TABLE)
      .insert({
        client_name: input.name || null,
        email,
        status: "new-inquiry",
        service_type: service,
        source: "questionnaire",
        questionnaire_snapshot: input.answersJson,
        questionnaire_at: ts,
        ...syncedAnswers(input.answersJson, undefined, false),
        status_history: [{ status: "new-inquiry", changedAt: ts, note: "Questionnaire submitted" }],
        created_at: ts,
        updated_at: ts,
      })
      .select("id")
      .single();
    if (error) throw error;
    const id = data.id as string;
    await listPlanPdf(id, input.pdf);
    const trusted = trustOn({ id, email }, false, email, input.trust);
    return { id, outcome: "applied", created: true, ...(trusted ? { trusted } : {}), others };
  }

  const id = existing.id;
  const trusted = trustOn(existing, byId, email, input.trust);
  if (trusted) {
    // A set held there is claimed before these are written, so an Accept of
    // it that hasn't written yet finds newer answers and stands down; one
    // held after the claim is newer than these and stays.
    const claimed = await claimHeldSet(id);
    try {
      await writeAnswers(existing, answers);
    } catch (err) {
      if (claimed) await restoreHeld(id, claimed.held, claimed.at, "questionnaire");
      throw err;
    }
    if (claimed) await noteHeld(id, heldReplacedLine(claimed.at, trusted.by), "questionnaire");
    await moveToPlanning(existing);
    await listPlanPdf(id, answers.pdf);
    const clearedHeld = claimed && (claimed.held.pdf ? { at: claimed.at, pdf: claimed.held.pdf } : { at: claimed.at });
    return { id, outcome: "applied", created: false, trusted, others, ...(clearedHeld ? { clearedHeld } : {}) };
  }
  if (isBlank(existing.questionnaire_snapshot) && (await fillAnswers(existing, answers))) {
    return { id, outcome: "filled", created: false, others };
  }
  const { replacedPdf } = await holdAnswers(id, {
    snapshot: input.answersJson,
    service,
    pdf: input.pdf?.url ?? null,
  });
  return { id, outcome: "held", created: false, others, ...(replacedPdf ? { replacedPdf } : {}) };
}

// ── Answers held for review ──
//
// Keyless questionnaire answers onto a project that has answers wait in the
// four questionnaire_pending columns until the owner accepts or discards
// them, or the couple's own trusted answers replace them. Held and claimed
// through hold_answers and take_held_answers (supabase/schema.sql), one
// statement each, so two submits, or a submit and the owner, can't cross.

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

// Adds a note about held answers to the activity log. A side effect: a
// failure is reported at warning and never undoes what the note is about.
async function noteHeld(id: string, note: string, route: string): Promise<void> {
  try {
    await addNote(id, note);
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage: "held-note" }, level: "warning" });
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

// Claims the set held on a project before trusted answers are written over
// it: the set and when it came. Undefined when none is held, it was claimed
// or replaced meanwhile, or the read or the claim failed (reported at
// warning: the answers are still applied, and the owner can still discard a
// set left held).
async function claimHeldSet(id: string): Promise<{ at: string; held: HeldAnswers } | undefined> {
  try {
    const at = await heldAtOf(id);
    if (!at) return undefined;
    const held = await takeHeldAnswers(id, at);
    return held ? { at, held } : undefined;
  } catch (err) {
    Sentry.captureException(err, { tags: { route: "questionnaire", stage: "claim-held" }, level: "warning" });
    return undefined;
  }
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

// putBackHeld after a failed write, its own failure reported under `route`.
async function restoreHeld(id: string, held: HeldAnswers, at: string, route: string): Promise<boolean> {
  try {
    return await putBackHeld(id, held, at);
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage: "put-back" } });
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

// A project's answers as an Accept reads them before its write, with the
// row's updated_at for the write to be made against.
const acceptProjection = formProjection(", package, guest_count, questionnaire_snapshot, updated_at");
type AcceptRow = QRow & { updated_at?: string | null };
const ACCEPT_TRIES = 3;

// A project's answers as they stand, null for none: what an Accept reads
// before its claim, so answers written any time after the claim show as
// different. Undefined when there's no such project. Throws when the store
// can't be read.
async function answersNow(id: string): Promise<string | null | undefined> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return undefined;
  const { data, error } = await db().from(TABLE).select("questionnaire_snapshot").eq("id", id).maybeSingle();
  if (error) throw error;
  return data ? ((data.questionnaire_snapshot as string | null) ?? null) : undefined;
}

// Writes an accepted set's answers (writeAnswers), stamped with when the set
// was held (`at`), only while the project's answers are still `before`, as
// read before the claim: the row is read, then written while its updated_at
// is still the value read, a filter that fits in the request where the
// answers themselves might not. When the row changed meanwhile it's read
// again. Different answers (the couple's own landed) answer null with
// nothing written; any other change is tried again. Answers the row it wrote
// over. Throws when the store fails, the project is gone, or the row keeps
// changing.
async function writeAcceptedAnswers(
  id: string,
  a: AnswersIn,
  before: string | null,
  at: string,
): Promise<QRow | null> {
  for (let attempt = 0; attempt < ACCEPT_TRIES; attempt++) {
    const row = await readProjectRow<AcceptRow>(id, acceptProjection);
    if (!row) throw new Error("The project with the held answers wasn't found.");
    if ((row.questionnaire_snapshot ?? null) !== before) return null;
    if (await writeAnswers(row, a, { updatedAt: row.updated_at ?? null }, at)) return row;
  }
  throw new Error("The project kept changing while the held answers were accepted.");
}

// What Accept did: accepted; nothing to accept, with nothing changed
// (`handled`: nothing is held; `stale`: a newer set is); newer answers came
// in after the claim (`stale`, with the claimed set's plan PDF, `pdf`, the
// caller's to delete if nothing lists it); or the write failed (`failed`),
// with the set put back (`restored`) unless newer answers came in, when its
// plan PDF (`pdf`) is the caller's to delete if nothing lists it.
export type AcceptHeld =
  | { ok: true }
  | { ok: false; reason: "handled" }
  | { ok: false; reason: "stale"; pdf?: string }
  | { ok: false; reason: "failed"; restored: boolean; pdf?: string };

// Accepts the set held at `at`: claims it (takeHeldAnswers), then applies
// exactly what it claimed as a trusted submit of its questionnaire would:
// the email and name from the held answers, the partner rule judged against
// the project's people now, its plan PDF listed under its plan's label. The
// answers are written only while the project's are still the ones read just
// before the claim (writeAcceptedAnswers); when the couple's own answers
// landed since, the set isn't applied and the log says so. A failed write is
// reported and the set put back. Once written, the claim stands: moving a
// booked project to planning, listing the PDF and the log's note are each
// tried, a failure reported, and the answer is still ok. Throws only when
// the project can't be read or the claim can't be made, with nothing
// changed.
export async function acceptHeldAnswers(id: string, at: string): Promise<AcceptHeld> {
  const before = await answersNow(id);
  const held = await takeHeldAnswers(id, at);
  if (!held) return { ok: false, reason: await unclaimedReason(id) };
  const answers = snapshotAnswers(held.snapshot);
  const str = (k: string) => (typeof answers[k] === "string" ? (answers[k] as string).trim() : "");
  const label = (held.service ? planPdfFor(held.service)?.label : undefined) ?? documentTypeLabel("questionnaire-pdf");
  const accepted: AnswersIn = {
    email: normalizeEmail(str("email")),
    name: str("fullName") || undefined,
    service: held.service,
    answersJson: held.snapshot,
    pdf: held.pdf ? { label, url: held.pdf } : undefined,
  };
  let row: QRow | null;
  try {
    row = await writeAcceptedAnswers(id, accepted, before ?? null, at);
  } catch (err) {
    Sentry.captureException(err, { tags: { route: HELD_ROUTE, stage: "apply" } });
    const restored = await restoreHeld(id, held, at, HELD_ROUTE);
    return { ok: false, reason: "failed", restored, ...(!restored && held.pdf ? { pdf: held.pdf } : {}) };
  }
  if (!row) {
    await noteHeld(id, `Answers held on ${heldDay(at)} were not accepted: newer answers came in.`, HELD_ROUTE);
    return { ok: false, reason: "stale", ...(held.pdf ? { pdf: held.pdf } : {}) };
  }
  const written = row;
  const step = async (stage: string, run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (err) {
      Sentry.captureException(err, { tags: { route: HELD_ROUTE, stage } });
    }
  };
  await step("status", () => moveToPlanning(written));
  await step("list-pdf", () => listPlanPdf(id, accepted.pdf));
  await noteHeld(id, `Answers held on ${heldDay(at)} accepted.`, HELD_ROUTE);
  return { ok: true };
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
    { partner: true },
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
  for (let attempt = 0; attempt < 2; attempt++) {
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
// follow-up and the hold. False when the status changed since it was read.
async function moveStatus(
  id: string,
  from: string | undefined,
  to: string,
  note: string | undefined,
  close = false,
): Promise<boolean> {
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
  for (let attempt = 0; attempt < 2; attempt++) {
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
// none), it changes only while the project still has that one, and says false
// when it has a different one now.
export async function setFollowUp(
  id: string,
  at: string | null,
  note?: string | null,
  expect?: string | null,
): Promise<boolean> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return true;
  const patch: Record<string, unknown> = { follow_up_at: at, updated_at: nowIso() };
  if (at === null) patch.follow_up_note = null;
  else if (note !== undefined) patch.follow_up_note = note?.trim() || null;
  let q = db().from(TABLE).update(patch, { count: "exact" }).eq("id", id);
  if (expect === null) q = q.is("follow_up_at", null);
  else if (expect) q = q.eq("follow_up_at", expect);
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
// kind that marks a milestone (highlights, the gallery) also moves the project
// forward to that stage; nothing is sent to the client.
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
  if (info?.advancesTo) {
    await advanceStatus(id, info.advancesTo, `${info.label} added`);
  }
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

// Change one entry: its label, or an invoice's due and paid dates. A null
// clears that value.
export type ClientDocumentPatch = {
  label?: string;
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
export type PeopleWrite =
  | { changed: true; partnerEmail?: string | null; ccEmails?: string[] }
  | { changed: false };

// Change one of the project's people. Never reads the project and never
// refuses: the caller checks first. `set-partner` writes only while the
// address isn't on the Cc list; `remove-partner` only while that address is
// still the partner (the address the page showed). "missing" when the store
// has no people columns or functions yet.
export async function changePeople(
  projectId: string,
  change: { action: PeopleAction; email: string },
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
  const update = db()
    .from(TABLE)
    .update({ partner_email: change.action === "set-partner" ? e : null, updated_at: nowIso() })
    .eq("id", projectId);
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
  if (!row) return { changed: false };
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
  // (getClientFull only; absent before the column exists).
  sourceMailId?: string;
  source?: string;
  questionnaireSnapshot?: string;
  inquiryMessage?: string;
  referral?: string;
  statusHistory?: ClientStatusEntry[];
  collaborators?: CollaboratorEntry[];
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
const PAGE_ROWS = 1000;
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
};

// The owner's edits to one project's fields (ADMIN_COLUMN's names). The plan
// summary's HTML is written beside its text while its column is there; a
// store without it (a deploy ahead of its SQL) saves everything else, the
// plan's text included, and the dropped HTML is reported under `route` at
// warning.
export async function updateClientAdmin(
  id: string,
  fields: Record<string, unknown>,
  route = "admin/update",
): Promise<void> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return;
  const patch: Record<string, unknown> = {};
  for (const [k, col] of Object.entries(ADMIN_COLUMN)) {
    if (k in fields && fields[k] !== undefined) patch[col] = fields[k];
  }
  if (typeof patch.email === "string") patch.email = normalizeEmail(patch.email);
  // "Not chosen" is stored as no value, not an empty string.
  if (patch.payment_method === "") patch.payment_method = null;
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
    let { error } = await db().from(TABLE).update(patch).eq("id", id);
    if ("plan_summary_html" in patch && missingColumn(error, planHtmlGroup.match)) {
      planHtmlGroup.present = false;
      dropPlanHtml(error);
      ({ error } = await db().from(TABLE).update(patch).eq("id", id));
    }
    if (error) throw error;
  }
  if (status !== undefined) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const from = await currentStatus(id);
      if (from === null || from === status) return;
      if (await moveStatus(id, from, status, "Updated by admin", closes(from, status))) return;
    }
    throw new Error("The status kept changing while it was being set.");
  }
}

// Add a dated note to the project's activity log, under the status it has
// now. One statement (add_activity in supabase/schema.sql), so a note landing
// while a send moves the project isn't lost. Says whether the project exists.
export async function addNote(id: string, note: string): Promise<boolean> {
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
    p_entry: { kind: "note", status: row.status, note, changedAt: nowIso() },
  });
  if (error) throw error;
  return data === true;
}

// List the full set of a person's projects (admin) — used to offer "link into
// a bundle" choices on the project edit page. Matched by the client's address
// alone, since a bundle never spans two clients.
export async function listClientProjectsByEmailFull(
  email: string,
): Promise<ClientRecordFull[]> {
  if (!isClientsStoreConfigured()) return [];
  const { data, error } = await readWithOptionalColumns(fullSelect, (sel) =>
    db()
      .from(TABLE)
      .select(sel)
      .eq("email", normalizeEmail(email))
      .order("updated_at", { ascending: false }),
  );
  if (error) throw error;
  return (data as ClientRecordFull[] | null) ?? [];
}

// ── Bundles ──
//
// Projects sharing a `bundle_id` are bundled; `bundle_label` is the display
// name (denormalized onto each row). Linking assigns a fresh shared id + label
// to the selected projects; unlinking clears them on one project. Both the
// client and admin paths enforce that every project in a bundle belongs to the
// same client (one `email`), so a bundle can never span two clients. In the
// portal the person may be the client or the partner on each project they
// link or unlink; the partner is saved per project, so a bundle can hold
// projects with different partners, and a partner's dashboard groups only the
// projects they're on.

async function applyBundle(
  ids: string[],
  bundleId: string | null,
  label: string | null,
): Promise<void> {
  const { error } = await db()
    .from(TABLE)
    .update({ bundle_id: bundleId, bundle_label: label, updated_at: nowIso() })
    .in("id", ids);
  if (error) throw error;
}

// What linking from the portal did: linked; refused, since the projects are
// under two different clients; or not theirs, since fewer than two of the
// asked projects are the person's now (a partner taken off since the page
// loaded). Nothing is written unless it linked.
export type BundleLink = "linked" | "two-clients" | "not-theirs";

// Client: link 2+ of the signed-in person's own projects, as the client or
// the partner. Any id they don't own is dropped, so they can't pull in
// someone else's row, and the ones they do own must share one client email.
export async function setBundleForEmail(
  email: string,
  projectIds: string[],
  label: string,
): Promise<BundleLink> {
  const asked = projectIds.filter(isRecordId);
  if (!isClientsStoreConfigured() || asked.length < 2) return "not-theirs";
  const e = normalizeEmail(email);
  const owned = await ownedRows<{ id: string; email?: string | null }>(
    (column) => db().from(TABLE).select("id, email").eq(column, e).in("id", asked),
    { partner: true },
  );
  if (owned.length < 2) return "not-theirs";
  if (new Set(owned.map((r) => normalizeEmail(r.email ?? ""))).size !== 1) return "two-clients";
  await applyBundle(
    owned.map((r) => r.id),
    randomUUID(),
    label.trim() || "Bundle",
  );
  return "linked";
}

// Client: unlink one of the signed-in person's own projects, as the client or
// the partner. False, with nothing written, when it isn't theirs (now).
export async function clearBundleForEmail(
  email: string,
  projectId: string,
): Promise<boolean> {
  if (!isClientsStoreConfigured() || !isRecordId(projectId)) return false;
  const e = normalizeEmail(email);
  const owned = await ownedRows<{ id: string }>(
    (column) => db().from(TABLE).select("id").eq(column, e).eq("id", projectId).maybeSingle(),
    { partner: true },
  );
  if (!owned.length) return false;
  await applyBundle([projectId], null, null);
  return true;
}

// Admin: link projects into a bundle. Enforces they all belong to one person.
export async function setBundleAdmin(
  projectIds: string[],
  label: string,
): Promise<void> {
  const ids = projectIds.filter(isRecordId);
  if (!isClientsStoreConfigured() || ids.length < 2) return;
  const { data: rows, error } = await db()
    .from(TABLE)
    .select("id, email")
    .in("id", ids);
  if (error) throw error;
  const emails = new Set((rows ?? []).map((r) => r.email as string));
  if (emails.size !== 1 || (rows ?? []).length < 2) return;
  await applyBundle(
    (rows ?? []).map((r) => r.id as string),
    randomUUID(),
    label.trim() || "Bundle",
  );
}

export async function clearBundleAdmin(projectId: string): Promise<void> {
  if (!isClientsStoreConfigured() || !isRecordId(projectId)) return;
  await applyBundle([projectId], null, null);
}

// Permanently delete one project row (admin-only). No-ops cleanly when the
// store isn't configured. Bundle siblings are unaffected — only this row goes,
// and the stored files its entries point to are the caller's to deal with
// first (documentsOf lists them).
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
