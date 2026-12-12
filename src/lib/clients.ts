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
// single-project reads: the client's own answers in full, and for a second
// photographer only the answers about the shoot. Portal reads are additionally
// scoped to the signed-in person's email (ownership): a project is theirs when
// they are its client (`email`) or its partner (`partner_email`), each matched
// by its own equality query (ownedRows), never an `.or()` on an address. A
// second photographer reads a narrower projection still
// (`collaboratorSelect()`), and the admin dashboard sees the full row
// (`fullSelect()`), the Cc list included. The Cc list never owns a project:
// it is read only by the admin, the thread and the Email Worker's lookup
// (ccProjectsFor), and an array is only ever searched through arrayHas's
// quoted filter.

import "server-only";
import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  CLIENT_STATUS_TERMINAL,
  statusRank,
  type ClientStatus,
  type StageProject,
} from "@/lib/client-status";
import { documentType } from "@/lib/labels";
import { missingColumn, missingFunction } from "@/lib/missing-column";
import { shootAnswers } from "@/lib/questionnaire-digest";
import type { AiResults, SavedAiKind, SavedAiResult } from "@/lib/ai-results";
import type { CallKind, CallNotes, ProjectCalls } from "@/lib/calls";
import { normalizeEmail, studioToday } from "@/lib/field-format";
import { sentTemplates, shootPassed, stillReserving, type SentEmail } from "@/lib/next-step";
import { pgTextArray, rankOwned } from "@/lib/project-people";
import { plainAddress } from "@/lib/email/inbound";
import { clientFirst } from "@/lib/email/thread-mail";
import { projectDisplayName } from "@/lib/project-name";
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
    (peopleGroup.present ? CC_SELECT : "")
  );
}
// One project's full read, with what the AI tools saved, the call notes and
// the email it was started from.
function detailSelect(): string {
  return fullSelect() + cols(aiGroup) + cols(callsGroup) + cols(sourceMailGroup);
}
// The single-project owner read — the safe projection plus the questionnaire
// snapshot, so a signed-in client can review (and resubmit) their own answers.
// Owner-gated by id + email at the call site; never used for the list.
function projectForOwnerSelect(): string {
  return safeSelect() + ", questionnaireSnapshot:questionnaire_snapshot";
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

// Project ids are UUIDs. Anything else (a mistyped or truncated URL) can't
// match a row, and handing it to Postgres fails the uuid cast rather than
// finding nothing, so the helpers treat it as a missing row up front: lookups
// answer "not found" and writes do nothing.
const RECORD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isRecordId(id: string): boolean {
  return RECORD_ID.test(id);
}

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
  const e = normalizeEmail(email);
  if (await findClientIdByEmail(e)) return true;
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

// The project mail or a form from this email belongs to: one still open, the
// newest first, a lost lead's after any other (the check-in worked).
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
            .or("status.is.null,status.not.in.(archived,declined,complete)");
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

// A form's by-id read, with the partner's columns (`people`) while the people
// columns exist; a store without them is noted once and read again without.
// Any other error reads as no project, so the form falls back to matching by
// its email, as the read always has.
async function readFormProject<T>(id: string, select: string, people: string): Promise<T | null> {
  const read = () =>
    db()
      .from(TABLE)
      .select(select + (peopleGroup.present ? people : ""))
      .eq("id", id)
      .maybeSingle();
  let { data, error } = await read();
  if (missingColumn(error, /\bpartner_(email|name)\b/)) {
    peopleGroup.present = false;
    ({ data, error } = await read());
  }
  return error ? null : ((data as T | null) ?? null);
}

// Whether a stored address is this (normalized) one.
const sameAddress = (stored: string | null | undefined, email: string) =>
  !!stored && normalizeEmail(stored) === email;

// Create or update a project from an inquiry. Matches by email + service, so a
// new service for an existing person becomes a separate project while a repeat
// inquiry for the same service updates the existing one. On a match we only
// fill blank fields + bump the timestamp (never clobber a curated field or an
// advanced status). New projects start at `new-inquiry`. Says which project,
// and whether it now holds this message. Posted with a project's id (its
// completion link), it attaches there when the form's email is the project's
// client's or partner's, or the project has no client yet.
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
  // When set (a manually-created project's completion link), attach to that
  // exact project rather than matching by email+service.
  projectId?: string;
}): Promise<{ id: string; messageStored: boolean; existed: boolean } | null> {
  if (!isClientsStoreConfigured()) return null;
  const email = normalizeEmail(input.email);
  const ts = nowIso();

  const FILL =
    "id, email, client_name, phone, service_type, event_date, budget, referral, inquiry_message, status";
  type FillRow = {
    id: string;
    status?: string;
    email?: string;
    client_name?: string;
    phone?: string;
    service_type?: string;
    event_date?: string;
    budget?: string;
    referral?: string;
    inquiry_message?: string;
    partner_email?: string | null;
    partner_name?: string | null;
  };
  let existing: FillRow | undefined;

  // Attach-by-id: only when the project is unclaimed or already this email's,
  // as its client or its partner, so a leaked completion link can't write
  // into someone else's record.
  if (input.projectId && isRecordId(input.projectId)) {
    const row = await readFormProject<FillRow>(input.projectId, FILL, ", partner_email, partner_name");
    if (row && (!row.email || sameAddress(row.email, email) || sameAddress(row.partner_email, email))) {
      existing = row;
    }
  }

  // Otherwise dedup by email + service, on a project still open; else a
  // project this address started by email, with no service yet, takes the
  // form's (their first word was to julian@).
  if (!existing) existing = await openProjectFor<FillRow>(FILL, email, input.service ?? null);
  if (!existing && input.service) {
    existing = await openProjectFor<FillRow>(FILL, email, null, { source: "email" });
  }

  if (existing?.id) {
    const patch: Record<string, unknown> = { updated_at: ts };
    // The partner's submit (by id, with their own address) never fills the
    // client's own name, email or phone. Its name is the partner's, saved
    // when none is yet, as the questionnaire does, unless it's the client's
    // (a keyed link prefills the client's name).
    const partnerSubmit = sameAddress(existing.partner_email, email) && !sameAddress(existing.email, email);
    if (!partnerSubmit) {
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
    return { id: existing.id as string, messageStored, existed: true };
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
  return { id, messageStored: !!input.message, existed: false };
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
// partner on counts too, after their own. `as` says which of the couple the
// address is on it, and `clientFirst` names the project's client.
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
  type Row = { id: string; email?: string | null; client_name?: string | null; service_type?: string | null };
  const rows = await ownedRows<Row>(
    (column) => {
      const q = db().from(TABLE).select("id, email, client_name, service_type").eq(column, e);
      return (serviceType ? q.eq("service_type", serviceType) : q.is("service_type", null)).limit(1);
    },
    { partner },
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    clientName: row.client_name || undefined,
    serviceType: row.service_type || undefined,
    as: row.matchedBy,
    clientFirst: clientFirst({ email: row.email ?? "", name: row.client_name ?? undefined }),
  };
}

// Attach a questionnaire submission to the matching record (creating one if
// none exists), snapshot the answers and link the generated PDF. A booked
// project moves on to "planning"; a prospect (not booked yet, or a new record)
// keeps its place, since filling in the questionnaire isn't booking. Posted
// with a project's id, it attaches there when the form's email is the
// project's client's or partner's (or the project has no client yet); the
// partner's submit is read from their side.
export async function attachQuestionnaire(input: {
  name?: string;
  email: string;
  service?: string;
  answersJson: string;
  pdf?: { label: string; url: string };
  // When set (a created project's completion link), attach to that exact
  // project rather than matching by email+service.
  projectId?: string;
}): Promise<string | null> {
  if (!isClientsStoreConfigured()) return null;
  const email = normalizeEmail(input.email);
  const ts = nowIso();

  type QRow = {
    id: string;
    email?: string;
    service_type?: string;
    client_name?: string;
    status?: string;
    partner_email?: string | null;
    partner_name?: string | null;
  };
  const SEL = "id, email, service_type, client_name, status";
  let existing: QRow | undefined;

  // Attach-by-id when the project is unclaimed or already this email's, as
  // its client or its partner.
  if (input.projectId && isRecordId(input.projectId)) {
    const row = await readFormProject<QRow>(input.projectId, SEL, ", partner_email, partner_name");
    if (row && (!row.email || sameAddress(row.email, email) || sameAddress(row.partner_email, email))) {
      existing = row;
    }
  }

  // Otherwise match the open project for this service (so an engagement
  // questionnaire attaches to the engagement project, not a wedding one),
  // else a project this address started by email with no service yet.
  if (!existing) existing = await openProjectFor<QRow>(SEL, email, input.service ?? null);
  if (!existing && input.service) {
    existing = await openProjectFor<QRow>(SEL, email, null, { source: "email" });
  }

  // The partner's submit (by id, with their own address): its names are read
  // from their side, and it never fills the client's own name or email.
  const partnerSubmit =
    !!existing && sameAddress(existing.partner_email, email) && !sameAddress(existing.email, email);

  // Sync the structured answers the client gave back onto the record so the
  // portal + admin reflect them without re-entry — one canonical value per
  // field (the bare package name, etc.). Parsed defensively; a non-JSON
  // snapshot just skips the sync.
  const synced: Record<string, unknown> = {};
  try {
    const a = JSON.parse(input.answersJson) as Record<string, unknown>;
    const str = (k: string) =>
      typeof a[k] === "string" ? (a[k] as string).trim() : "";
    const pkg = str("package");
    if (pkg && pkg !== "Still deciding") synced.package = pkg;
    const ed = str("eventDate");
    if (ed) synced.event_date = ed;
    const pn = str("partnerFullName");
    // A partner who kept the client's name (the keyed link prefilled it)
    // filled the form in as the client, so its partner's name is theirs.
    // Otherwise their own name is the form's full name, and the partner's
    // name field names the client: the partner's name is filled from the
    // full name, only when it's empty.
    const fullName = str("fullName");
    const keptClientName =
      !!fullName && !!existing?.client_name && fullName.toLowerCase() === existing.client_name.trim().toLowerCase();
    if (!partnerSubmit || keptClientName) {
      if (pn) synced.partner_name = pn;
    } else if (fullName && !existing?.partner_name?.trim()) {
      synced.partner_name = fullName;
    }
    const gc = str("guestCount");
    if (gc && !Number.isNaN(Number(gc))) synced.guest_count = Number(gc);
  } catch {
    /* snapshot isn't a JSON object — skip the structured sync */
  }

  let id = (existing?.id as string | undefined) ?? null;
  if (!id) {
    const { data, error } = await db()
      .from(TABLE)
      .insert({
        client_name: input.name || null,
        email,
        status: "new-inquiry",
        service_type: input.service || null,
        source: "questionnaire",
        questionnaire_snapshot: input.answersJson,
        ...synced,
        status_history: [
          { status: "new-inquiry", changedAt: ts, note: "Questionnaire submitted" },
        ],
        created_at: ts,
        updated_at: ts,
      })
      .select("id")
      .single();
    if (error) throw error;
    id = data.id as string;
  } else {
    const patch: Record<string, unknown> = {
      questionnaire_snapshot: input.answersJson,
      ...synced,
      updated_at: ts,
    };
    if (!existing?.service_type && input.service) patch.service_type = input.service;
    if (!partnerSubmit) {
      if (!existing?.email) patch.email = email;
      if (!existing?.client_name && input.name) patch.client_name = input.name;
    }
    const { error } = await db().from(TABLE).update(patch).eq("id", id);
    if (error) throw error;
    if (statusRank(existing?.status) >= statusRank("booked")) {
      await advanceStatus(id, "planning", "Questionnaire submitted");
    }
  }

  if (id && input.pdf) {
    await addDocument(id, {
      label: input.pdf.label,
      type: "questionnaire-pdf",
      url: input.pdf.url,
      uploadedBy: "julian",
    });
  }
  return id;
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

// Whether any project's links and files list exactly this address, leaving out
// `exceptProjectId` (a project about to go). Throws when the store can't be
// asked, so a failed check is never read as "not listed".
export async function fileListed(url: string, exceptProjectId?: string): Promise<boolean> {
  if (!isClientsStoreConfigured()) throw new Error("The client store isn't configured.");
  // A JSON string: an array value would be sent as a Postgres array literal.
  let query = db()
    .from(TABLE)
    .select("id")
    .contains("documents", JSON.stringify([{ url }]))
    .limit(1);
  if (exceptProjectId && isRecordId(exceptProjectId)) query = query.neq("id", exceptProjectId);
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []).length > 0;
}

// One project's links and files, and nothing else from the row. Empty for an
// id that can't be a project, or no such project.
export async function documentsOf(id: string): Promise<ClientDocumentEntry[]> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return [];
  const { data, error } = await db().from(TABLE).select("documents").eq("id", id).maybeSingle();
  if (error) throw error;
  return Array.isArray(data?.documents) ? (data.documents as ClientDocumentEntry[]) : [];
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
  createdAt?: string;
  updatedAt?: string;
};

export async function listClients(): Promise<ClientRecordFull[]> {
  if (!isClientsStoreConfigured()) return [];
  const [{ data, error }, contact] = await Promise.all([
    readWithOptionalColumns(fullSelect, (sel) =>
      db().from(TABLE).select(sel).order("updated_at", { ascending: false }),
    ),
    lastContactByProject(),
  ]);
  if (error) throw error;
  return ((data as ClientRecordFull[] | null) ?? []).map((r) => ({
    ...r,
    ...contact.get(r.id),
  }));
}

// Whether the view has last_held_at (the newest email from the client's
// address held for the owner to check). A deploy before its SQL reads the
// view without it, noted once, and Today simply has no held-reply row.
let viewHasHeldAt = true;

// When each side last wrote, and the client's newest held email, by project
// (the client_last_contact view). The board reads it in one extra query;
// before the view exists it's empty.
async function lastContactByProject(): Promise<
  Map<string, { lastInAt?: string; lastOutAt?: string; lastHeldAt?: string }>
> {
  const read = () =>
    db()
      .from("client_last_contact")
      .select(`project_id, last_in_at, last_out_at${viewHasHeldAt ? ", last_held_at" : ""}`);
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
  projectName: "project_name",
  locations: "locations",
  paymentMethod: "payment_method",
};

export async function updateClientAdmin(
  id: string,
  fields: Record<string, unknown>,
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
  if (Object.keys(patch).length) {
    patch.updated_at = nowIso();
    const { error } = await db().from(TABLE).update(patch).eq("id", id);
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
