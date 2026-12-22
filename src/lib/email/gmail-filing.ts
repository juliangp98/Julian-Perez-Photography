// Julian's mail from Gmail as julian@, filed on the project it belongs to.
// Gmail sends it through Resend's SMTP, which makes one Resend email per
// recipient (a "copy": its own Resend id and Message-ID, To that one
// address, no Cc or Bcc), so To, Cc and Bcc can't be told apart. Every copy
// carries the Gmail email's own Message-ID in X-Gmail-Original-Message-ID
// ("X"), and one gmail row stands for all of an email's copies under the key
// gmailKey(X) makes (src/lib/email/gmail-match.ts):
//   - the first copy that files writes the row, from emails.get (the
//     email.sent event carries no body), and every later copy is added to it
//     in one statement (add_gmail_copy), with no get;
//   - a copy to a project's reply+ or log+ address is left to that path,
//     which meets the row on the same key (src/lib/email/relay.ts);
//   - mail to nobody on a project (a vendor, a friend, Julian's own
//     addresses, a second photographer) isn't filed, and nothing is
//     reported;
//   - automatic mail (an out-of-office reply) is kept as a dropped row that
//     takes no copies and never counts as him writing.
// The site's own sends carry the sent_by tag and never X, so none is ever
// taken for his. Only Julian sees a gmail row (OWNER_ONLY_KINDS in
// src/lib/message-visibility.ts). Nothing here sends anything. Server-only.
//
// The project, for the copy that files (in the daily check, an email's
// copies in the order Resend lists them), in order:
//   1. the reply's own ids, as findProjectByMessageIds reads them: its
//      In-Reply-To alone first, so a reply files on the session it answers,
//      then any of them (References newest first). A reply to a site send,
//      an alert, mail to julian@ or an earlier Gmail email names its project;
//   2. each recipient in turn: as the client or the partner on an open or
//      lost project (rankForFiling; with several, the one whose thread
//      subject is the send's, else the first); else on one open Cc list
//      (several go by subject, and with no match the recipient is passed
//      over), else on one lost one; else, on no open or lost list, as a past
//      client, their newest closed project (closedForFiling).
// In step 2 a booking's sessions count as one project (collapseBookings in
// gmail-match.ts): the current one of the sessions that matched, at the rank
// of the best of them, so mail with no ids files on where the booking stands.
// On the Cc lists that is the current one of the sessions whose list holds
// the recipient, never of the whole booking, so they never read as a
// stranger where it files, and a booking's lists count as one list. A
// booking's thread subject is read once, across its sessions
// (readThreadRows).
// The first copy that matches places the row, and later copies never move
// it. Move fixes a wrong guess.
//
// What no webhook filed or finished, the daily check (fileMissedGmailSends,
// the cron's gmail stage) files from Resend's list of sent emails, as the
// webhook would have.

import "server-only";
import { Resend } from "resend";
import * as Sentry from "@sentry/nextjs";
import { getSiteSettings } from "@/lib/content";
import { getSetting, setSetting } from "@/lib/app-settings";
import { readThreadRows } from "@/lib/booking-thread";
import { listBookings } from "@/lib/bookings-store";
import { ccProjectsFor, type CcProjects, type Owned } from "@/lib/clients";
import {
  addGmailCopy,
  copyColumnsPresent,
  findProjectByMessageIds,
  getThreadProject,
  heldResendIds,
  ownedThreadProjects,
  recordMessage,
  type ThreadProject,
} from "@/lib/messages";
import { TransientError, withRetry } from "@/lib/retry";
import { alertsAddress, ownerAddresses, resendFrom, studioMatch } from "./email-helpers";
import {
  closedForFiling,
  collapseBookings,
  GMAIL_AUTOMATIC_DETAIL,
  GMAIL_ID_HEADER,
  gmailCopy,
  gmailIdOf,
  gmailKey,
  groupCopies,
  hasSendTag,
  pickBySubject,
  rankForFiling,
  replyIds,
  sentBodyText,
  sentHeaders,
  type FilingSession,
  type GmailContext,
  type GmailCopy,
  type NotGmail,
} from "./gmail-match";
import { addressOf, bracketIds, inboundDomain, isAutomated, messageIds } from "./inbound";
import { cleanMailHtml } from "./mail-html";
import { applyLastEvent, LAST_EVENT_STATUS } from "./relay";
import { threadSubject } from "./thread-mail";

// What Resend says of one copy, in an event or a list row: its Resend id,
// the whole From line, its recipient (`to`, read as a list), subject and
// Message-ID, and, on email.sent only, its headers (an array of { name,
// value }) and its tags (a record).
export type SentEvent = {
  email_id: string;
  from?: string | null;
  to?: readonly string[] | string | null;
  subject?: string | null;
  message_id?: string | null;
  headers?: unknown;
  tags?: unknown;
  created_at?: string;
};

// A sent email as Resend's get answers it: its body, its headers (an
// object), its tags (an array) and its last_event, but never its
// Message-ID.
export type SentFull = {
  id: string;
  from?: string | null;
  to?: readonly string[] | string | null;
  subject?: string | null;
  text?: string | null;
  html?: string | null;
  headers?: unknown;
  tags?: unknown;
  created_at?: string;
  last_event?: string | null;
};

// One copy as its row keeps it: its Resend id, its Message-ID, and its
// recipient, bare (null for Julian's own address or the studio's).
export type GmailCopyRef = { resendId: string; messageId?: string | null; address: string | null };

// Why a copy wasn't filed or added: not Gmail mail (NotGmail); the copy
// columns or add_gmail_copy aren't there yet (waiting); it went to a thread
// address (thread); a row holds it already (held); a row holds its email's
// key but took nothing, filed another way, dropped, or holding this copy
// already because another path wrote it meanwhile (taken); it went to
// Julian's own address or the studio's (own); its recipient is nobody on a
// project (nobody); Resend has no such email (missing); nothing matched
// (no-project).
export type GmailSkip =
  | NotGmail
  | "waiting"
  | "thread"
  | "held"
  | "taken"
  | "own"
  | "nobody"
  | "missing"
  | "no-project";

// What filing a copy came to: a new gmail row (filed), a new dropped one
// for automatic mail (dropped), the copy added to its email's row (added),
// or nothing written (skipped), with why.
export type GmailFiling =
  | { kind: "filed" | "dropped" | "added"; projectId: string }
  | { kind: "skipped"; reason: GmailSkip };

const skipped = (reason: GmailSkip): GmailFiling => ({ kind: "skipped", reason });

// What a copy is read against: Julian's addresses (ownerAddresses and the
// site's sender's, never the alerts address), the studio's own and the
// inbound domain the thread addresses live on.
export async function gmailContext(): Promise<GmailContext> {
  const settings = await getSiteSettings();
  const alerts = alertsAddress();
  const owners = [...new Set([...ownerAddresses(settings), addressOf(resendFrom())])].filter((a) => a !== alerts);
  return { owners, studio: studioMatch(settings), inboundDomain: inboundDomain() };
}

// Files one copy of Julian's Gmail mail from its email.sent event, or from
// a bounce, complaint or suppression that came before any row held it
// (`failure`). Each step returns without writing when it stops the filing:
//   1. not Gmail mail (gmailCopy: not Julian's From, a sent_by tag, no X; a
//      failure event carries no headers, so its get comes first), or a copy
//      to a thread address;
//   2. a row holds the copy's Resend id;
//   3. a row holds its email's key: the copy is added when that is a live
//      gmail row (add_gmail_copy), and anything else stops here, with no get;
//   4. the copy went to Julian's own address or the studio's;
//   5. its recipient is nobody on a project;
//   6. the get (getSent): a 404 is a warning and nothing more; a tag in it
//      stops it;
//   7. no project matches (gmailProject);
//   8. the row is written (fileFrom), as a dropped one when its headers read
//      as automatic; another copy writing it at the same moment makes this
//      one an added copy.
// Waits (writes nothing) until the copy columns exist. A store or Resend
// failure is thrown, so the webhook answers 500 and Resend retries.
export async function fileGmailSend(
  data: SentEvent,
  { failure = false, route = "email/webhook" }: { failure?: boolean; route?: string } = {},
): Promise<GmailFiling> {
  const id = typeof data.email_id === "string" ? data.email_id.trim() : "";
  if (!id) return skipped("no-gmail-id");
  if (!process.env.RESEND_API_KEY || !copyColumnsPresent()) return skipped("waiting");
  const ctx = await gmailContext();
  let copy = gmailCopy(data, ctx);
  let sent: SentFull | null = null;
  if (failure && copy === "no-gmail-id") {
    sent = await getSent(id);
    if (!sent) return missing(route);
    copy = gmailCopy({ ...sent, to: data.to?.length ? data.to : sent.to }, ctx);
  }
  if (typeof copy === "string") return skipped(copy);
  if (copy.thread) return skipped("thread");
  if ((await heldResendIds([id])).has(id)) return skipped("held");
  const key = gmailKey(copy.gmailId);
  if (!key) return skipped("no-gmail-id");
  const ref: GmailCopyRef = { resendId: id, messageId: data.message_id, address: copy.address };
  const added = await addGmailCopy(key, ref);
  if (added === "missing") return skipped("waiting");
  if (added === "taken") return skipped("taken");
  if (added) return { kind: "added", projectId: added.projectId };
  if (!copy.address) return skipped("own");
  const places: PlaceCache = new Map();
  if (!onProject(await placesOf(copy.address, places))) return skipped("nobody");
  sent ??= await getSent(id);
  if (!sent) return missing(route);
  if (hasSendTag(sent.tags)) return skipped("site-tag");
  return fileFrom(sent, [ref], { headers: data.headers, places, route });
}

// A copy Resend no longer has (404): a retry can't help, so the event is
// answered and Sentry gets a warning.
function missing(route: string): GmailFiling {
  Sentry.captureMessage("A copy of Julian's Gmail mail isn't in Resend", {
    level: "warning",
    tags: { route, stage: "gmail-missing" },
  });
  return skipped("missing");
}

// Files one Gmail email from one of its copies' get (`sent`, whose
// last_event sets the row's status) with the copies it keeps, the first
// placing it: matched (gmailProject, its headers with `headers`, an event's,
// beside them), then written as its gmail row, or as a dropped row with no
// copies when its headers read as automatic. A row already under its key
// (another copy at the same moment) takes the copies instead. Nothing is
// written when no project matches. `route` tags the reads' reports.
export async function fileFrom(
  sent: SentFull,
  copies: readonly GmailCopyRef[],
  opts: { headers?: unknown; places?: PlaceCache; route?: string } = {},
): Promise<GmailFiling> {
  const headers = { ...sentHeaders(opts.headers), ...sentHeaders(sent.headers) };
  const gmailId = gmailIdOf(headers);
  const key = gmailId ? gmailKey(gmailId) : undefined;
  if (!gmailId || !key || !copies.length) return skipped("no-gmail-id");
  const recipients = [...new Set(copies.flatMap((c) => (c.address ? [addressOf(c.address)] : [])))];
  const project = await gmailProject({ headers, subject: sent.subject }, recipients, opts.places, opts.route);
  if (!project) return skipped("no-project");
  const automatic = isAutomated(headers);
  const inReplyTo = messageIds(headers["in-reply-to"])[0];
  const sesIds = [...new Set(copies.flatMap((c) => (c.messageId?.trim() ? [c.messageId.trim()] : [])))];
  const rowId = await recordMessage({
    projectId: project.id,
    direction: "out",
    channel: "email",
    kind: "gmail",
    fromAddr: sent.from?.trim() || undefined,
    toAddr: recipients.join(", ") || undefined,
    subject: sent.subject?.trim() || undefined,
    bodyText: sentBodyText(sent.text, sent.html, alertsAddress()) || undefined,
    bodyHtml: cleanMailHtml(sent.html),
    messageId: copies[0].messageId?.trim() || undefined,
    ownerMessageId: bracketIds([gmailId]),
    inReplyTo: inReplyTo ? bracketIds([inReplyTo]) : undefined,
    idempotencyKey: key,
    status: automatic ? "dropped" : (LAST_EVENT_STATUS[sent.last_event ?? ""] ?? "sent"),
    statusDetail: automatic ? GMAIL_AUTOMATIC_DETAIL : undefined,
    sentAt: sent.created_at,
    ...(automatic ? {} : { copyResendIds: copies.map((c) => c.resendId), copyMessageIds: sesIds }),
  });
  if (rowId) return { kind: automatic ? "dropped" : "filed", projectId: project.id };
  return addCopies(key, copies);
}

// Every copy added to the row under `key`, each in its own statement.
// Added when one was; taken when the row took none (filed another way,
// dropped, or holding them all already); waiting before the copy columns
// exist.
async function addCopies(key: string, copies: readonly GmailCopyRef[]): Promise<GmailFiling> {
  let projectId: string | undefined;
  for (const copy of copies) {
    const added = await addGmailCopy(key, copy);
    if (added === "missing") return skipped("waiting");
    if (added && added !== "taken") projectId = added.projectId;
  }
  return projectId ? { kind: "added", projectId } : skipped("taken");
}

// A sent email as Resend's get answers it, asked again while Resend is busy
// (no answer, a 5xx, or a 429 rate_limit_exceeded). Null when Resend has no
// such email (404); any other error is thrown.
export async function getSent(id: string): Promise<SentFull | null> {
  const resend = new Resend(process.env.RESEND_API_KEY);
  return withRetry(async () => {
    const { data, error } = await resend.emails.get(id);
    if (data) return data as unknown as SentFull;
    if (error?.statusCode === 404) return null;
    throw resendFailure(error, `sent email ${id}`);
  });
}

// A Resend error (`what` it was reading) as the error to throw: worth trying
// again (TransientError) when Resend gave no answer, a 5xx or a 429
// rate_limit_exceeded; final otherwise.
function resendFailure(
  error: { statusCode?: number | null; name?: string; message?: string } | null,
  what: string,
): Error {
  const status = error?.statusCode;
  if (!error || status === null || (status ?? 0) >= 500 || error.name === "rate_limit_exceeded") {
    return new TransientError(error?.message ?? "Resend unavailable");
  }
  return new Error(`Couldn't read ${what} (${status ?? "no status"}): ${error.message}`);
}

// ── Matching ──

// Where an address stands: the projects it is the client or the partner on
// (any status), and the Cc lists it is on.
type Places = { owned: Owned<ThreadProject>[]; lists: CcProjects };

// Each address's places, read once for all the steps that ask.
export type PlaceCache = Map<string, Promise<Places>>;

function placesOf(address: string, cache: PlaceCache): Promise<Places> {
  const bare = addressOf(address);
  let found = cache.get(bare);
  if (!found) {
    found = Promise.all([ownedThreadProjects(bare), ccProjectsFor(bare)]).then(([owned, lists]) => ({ owned, lists }));
    cache.set(bare, found);
  }
  return found;
}

// Whether someone is on any project: its client, its partner or on its Cc
// list, whatever its status.
const onProject = ({ owned, lists }: Places) =>
  owned.length > 0 || lists.open.length + lists.lost.length + lists.closed.length > 0;

// Whether an address is someone on a project, the test that comes before a
// copy's get.
export async function isOnProject(address: string, cache: PlaceCache = new Map()): Promise<boolean> {
  return onProject(await placesOf(address, cache));
}

// The project a Gmail email files on, or null: the reply's own ids (its
// In-Reply-To alone first), then each recipient in turn (bare, in the order
// their copies came), as the header describes. `sent` is the email's headers
// (sentHeaders reads any shape) and subject; `route` tags the reads' reports.
export async function gmailProject(
  sent: { headers?: unknown; subject?: string | null },
  recipients: readonly string[],
  cache: PlaceCache = new Map(),
  route = "email/webhook",
): Promise<ThreadProject | null> {
  const headers = sentHeaders(sent.headers);
  const byIds = await findProjectByMessageIds(replyIds(headers), { first: headers["in-reply-to"] });
  if (byIds) return byIds;
  for (const address of [...new Set(recipients.map(addressOf))]) {
    const found = await recipientProject(address, sent.subject, cache, route);
    if (found) return found;
  }
  return null;
}

// One recipient's project: the couple's pass, then the Cc lists' (the open
// ones, else the lost ones), then a past client's. A booking's sessions count
// as one project in the first two (collapseForFiling).
async function recipientProject(
  address: string,
  subject: string | null | undefined,
  cache: PlaceCache,
  route: string,
): Promise<ThreadProject | null> {
  const { owned, lists } = await placesOf(address, cache);
  const ranked = await collapseForFiling(rankForFiling(owned), route);
  if (ranked.length === 1) return ranked[0];
  if (ranked.length > 1) return (await bySubject(ranked, subject, route)) ?? ranked[0];
  const listed = await collapseForFiling(await listedProjects(lists.open.length ? lists.open : lists.lost), route);
  if (listed.length === 1) return listed[0];
  if (listed.length > 1 && lists.open.length) {
    const found = await bySubject(listed, subject, route);
    if (found) return found;
  }
  if (lists.open.length || lists.lost.length) return null;
  return closedForFiling(owned)[0] ?? null;
}

// The candidates, ranked, with each booking's sessions among them as one
// (collapseBookings in gmail-match.ts), once the store says which of their
// `bundle_id`s name a booking: read only when two candidates share one.
// Mail to julian@ (src/lib/email/direct.ts) takes a booking's sessions as one
// this way too. `route` tags the read's reports.
export async function collapseForFiling<T extends FilingSession>(
  candidates: readonly T[],
  route: string,
): Promise<T[]> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const { bundleId } of candidates) {
    if (!bundleId) continue;
    if (seen.has(bundleId)) shared.add(bundleId);
    seen.add(bundleId);
  }
  if (!shared.size) return [...candidates];
  const bookings = await listBookings([...shared], route);
  return collapseBookings(candidates, new Set(bookings.keys()));
}

// The projects on these Cc lists (ccProjectsFor's ids, in its order) as the
// thread reads them, so filing knows each one's booking; one no longer there
// is left out.
export async function listedProjects(ids: readonly string[]): Promise<ThreadProject[]> {
  const read = await Promise.all(ids.map((id) => getThreadProject(id)));
  return read.filter((p): p is ThreadProject => !!p);
}

// The first of the ranked projects whose thread subject is the send's
// (pickBySubject), reading each one's thread: a booking's session reads the
// booking's, across its sessions (readThreadRows). A failed read is thrown.
async function bySubject<T extends { id: string }>(
  ranked: readonly T[],
  subject: string | null | undefined,
  route: string,
): Promise<T | undefined> {
  const subjects: Record<string, string | undefined> = {};
  await Promise.all(
    ranked.map(async ({ id }) => {
      const read = await readThreadRows(id, { route });
      subjects[id] = threadSubject(read.rows, read.rowPeople);
    }),
  );
  return pickBySubject(ranked, subjects, subject);
}

// ── The daily check ──
// Julian's mail from Gmail that no webhook filed or finished (its email.sent
// never came, or came for only some copies). Resend's list has no date
// filter and no body, headers or tags, so it is walked newest first back to
// the window's start, and a copy is read (its get) only when its email isn't
// all held, didn't go to a thread address, and went to someone on a project
// (or has a copy on a row already).

// The app_settings key of the daily check's marker, `{ passStartedAt }`: when
// its last complete pass began.
const MARKER_KEY = "gmail-filing";
type GmailMarker = { passStartedAt?: string };

// A pass looks back to an hour before the last complete one began, at least
// two days and at most the 30 Resend keeps a sent email; with no complete
// pass yet, the 30 days (the first run after a deploy is the one-time look
// back).
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const MIN_LOOKBACK_MS = 2 * DAY_MS;
const MAX_LOOKBACK_MS = 30 * DAY_MS;
const OVERLAP_MS = HOUR_MS;

// One run's budget: at most two Resend calls a second (list and get alike),
// 20 pages of 100, 100 gets and 120 seconds.
const CALL_GAP_MS = 500;
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const MAX_GETS = 100;
const RUN_MS = 120_000;

// A row of Resend's list of sent emails: no body, headers or tags.
export type ListedEmail = {
  id: string;
  from?: string | null;
  to?: readonly string[] | string | null;
  subject?: string | null;
  message_id?: string | null;
  created_at: string;
  last_event?: string | null;
};

// What one daily run came to: the rows it filed (new gmail rows, an
// automatic email's dropped row among them), whether the pass was complete
// (so the marker moved), and the rows of the list it read, whose Message-IDs
// fill in those no event brought (fillMessageIds in relay.ts).
export type DailyGmailCheck = { filed: number; complete: boolean; listed: ListedEmail[] };

// The daily check, from the marker: Resend's list is walked back to the
// window's start; Julian's rows are grouped into their Gmail emails
// (groupCopies) and the store read for the ones a row holds; each unheld
// copy of a group still worth reading gets its get. A tag or no Gmail id
// drops a copy; the rest go by Gmail id, one email each: a row under its key
// takes them (add_gmail_copy), else the email is matched and filed with all
// of them (fileFrom). Each copy filed or added then has its last_event
// applied as its event would be (applyLastEvent), its alert keyed by the
// copy, so a second run sends none. A pass is complete when the walk reached
// the window's start or the list's end within the budget and no email
// failed; only then is the marker moved. One email's failure skips it, the
// first reported once; an email that keeps failing holds the window open, up
// to 30 days. A pass the budget stops starts again from the newest email the
// next day, and what it filed is held by then. Waits (does nothing) until
// the copy columns exist. A failure to read the marker or the list is
// thrown, to the stage's catch. `origin` is the site's address, for the
// alerts' links.
export async function fileMissedGmailSends(origin: string): Promise<DailyGmailCheck> {
  if (!process.env.RESEND_API_KEY || !copyColumnsPresent()) return { filed: 0, complete: false, listed: [] };
  const startedAt = Date.now();
  const since = lookbackFrom(await getSetting<GmailMarker>(MARKER_KEY), startedAt);
  const resend = new Resend(process.env.RESEND_API_KEY);
  const budget = runBudget(startedAt);
  const walk = await walkList(resend, since, budget);
  const ctx = await gmailContext();
  const owners = new Set(ctx.owners.map(addressOf));
  const julian = walk.rows.filter((r) => owners.has(addressOf(r.from ?? "")));
  const held = await heldResendIds(julian.map((r) => r.id));
  const places: PlaceCache = new Map();
  let filed = 0;
  let failure: unknown;
  let stopped = !copyColumnsPresent();
  for (const group of stopped ? [] : groupCopies(julian)) {
    let wanted: ListedEmail[];
    try {
      wanted = await copiesToRead(group, held, ctx, places);
    } catch (err) {
      failure ??= err;
      continue;
    }
    if (!wanted.length) continue;
    const read = await readCopies(wanted, ctx, budget);
    failure ??= read.failure;
    for (const email of read.emails) {
      try {
        const outcome = await fileMissed(email, places, origin, (err) => {
          failure ??= err;
        });
        if (outcome === "waiting") {
          stopped = true;
          break;
        }
        if (outcome === "filed") filed++;
      } catch (err) {
        failure ??= err;
      }
    }
    if (read.stopped || stopped) {
      stopped = true;
      break;
    }
  }
  if (failure) {
    Sentry.captureException(failure, {
      tags: { route: "cron/keepalive", stage: "gmail-filing-email" },
      level: "warning",
    });
  }
  const complete = walk.reached && !stopped && !failure;
  if (complete) {
    try {
      await setSetting(MARKER_KEY, { passStartedAt: new Date(startedAt).toISOString() } satisfies GmailMarker);
    } catch (err) {
      Sentry.captureException(err, {
        tags: { route: "cron/keepalive", stage: "gmail-filing-marker" },
        level: "warning",
      });
    }
  }
  return { filed, complete, listed: walk.rows };
}

// Where a pass's window starts: an hour before the last complete pass began,
// at least two days back and at most 30; 30 with no marker (or one that
// can't be read as a time).
function lookbackFrom(marker: GmailMarker | null, now: number): number {
  const floor = now - MAX_LOOKBACK_MS;
  const started = Date.parse(marker?.passStartedAt ?? "");
  if (Number.isNaN(started)) return floor;
  return Math.max(floor, Math.min(now - MIN_LOOKBACK_MS, started - OVERLAP_MS));
}

// The run's Resend calls, paced CALL_GAP_MS apart: `call` waits its turn and
// answers false once the run's time is up; `get` also counts the run's gets.
type RunBudget = { call(): Promise<boolean>; get(): Promise<boolean> };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function runBudget(startedAt: number): RunBudget {
  let last = 0;
  let gets = 0;
  const call = async () => {
    const wait = last + CALL_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    if (Date.now() - startedAt >= RUN_MS) return false;
    last = Date.now();
    return true;
  };
  return {
    call,
    get: async () => {
      if (gets >= MAX_GETS || !(await call())) return false;
      gets++;
      return true;
    },
  };
}

// Resend's list, newest first, back to `since` (the first row older ends the
// walk) or its end, at most MAX_PAGES pages. `reached` says the walk got
// there within the budget.
async function walkList(
  resend: Resend,
  since: number,
  budget: RunBudget,
): Promise<{ rows: ListedEmail[]; reached: boolean }> {
  const rows: ListedEmail[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    if (!(await budget.call())) return { rows, reached: false };
    const list = await listSent(resend, after);
    for (const row of list.data) {
      if (Date.parse(row.created_at) < since) return { rows, reached: true };
      rows.push(row);
    }
    const last = list.data.at(-1);
    if (!list.has_more || !last) return { rows, reached: true };
    after = last.id;
  }
  return { rows, reached: false };
}

// One page of Resend's list after the email `after`, asked again while
// Resend is busy; any other error is thrown.
async function listSent(resend: Resend, after?: string): Promise<{ has_more: boolean; data: ListedEmail[] }> {
  return withRetry(async () => {
    const { data, error } = await resend.emails.list(after ? { limit: PAGE_SIZE, after } : { limit: PAGE_SIZE });
    if (data) return { has_more: data.has_more, data: data.data };
    throw resendFailure(error, "the list of sent emails");
  });
}

// A list row's recipient and thread address, by gmailCopy's own rule. The
// list carries no headers, so the row's own id stands in for the Gmail id
// gmailCopy asks for, and only `address` and `thread` are read. Null when
// the row isn't from one of Julian's addresses.
function listedCopy(row: ListedEmail, ctx: GmailContext): GmailCopy | null {
  const copy = gmailCopy({ from: row.from, to: row.to, headers: { [GMAIL_ID_HEADER]: `<${row.id}@list.invalid>` } }, ctx);
  return typeof copy === "string" ? null : copy;
}

// The rows of one group (one Gmail email's copies, as groupCopies reads
// them) to read: none when every row is held, when one went to a reply+ or
// log+ address (that path's), or when none is held and none went to someone
// on a project; else the unheld ones, in list order.
async function copiesToRead(
  group: readonly ListedEmail[],
  held: ReadonlySet<string>,
  ctx: GmailContext,
  places: PlaceCache,
): Promise<ListedEmail[]> {
  const unheld = group.filter((r) => !held.has(r.id));
  if (!unheld.length) return [];
  const copies = group.map((r) => listedCopy(r, ctx));
  if (copies.some((c) => c?.thread)) return [];
  if (unheld.length < group.length) return unheld;
  for (const copy of copies) {
    if (copy?.address && (await isOnProject(copy.address, places))) return unheld;
  }
  return [];
}

// One copy the daily check read: its row of the list, its reference as a
// row keeps it, and its last_event as its get gave it.
type MissedCopy = { listed: ListedEmail; ref: GmailCopyRef; lastEvent?: string | null };

// One Gmail email's copies the daily check read, by its Gmail id, with the
// get that files it: its first copy's that went to someone, as the webhook's
// is (Julian's own copy, or the studio's, never sets the row's status), or
// its first copy's when none did.
type MissedEmail = { gmailId: string; sent: SentFull; copies: MissedCopy[] };

// The gets of a group's rows, in list order, within the run's budget,
// grouped by Gmail id. A copy Resend no longer has (404), a tagged one, one
// with no Gmail id or one to a thread address is left out. `failure` is the
// first get that failed (its copy skipped); `stopped` says the budget ran
// out before the group was read.
async function readCopies(
  rows: readonly ListedEmail[],
  ctx: GmailContext,
  budget: RunBudget,
): Promise<{ emails: MissedEmail[]; failure?: unknown; stopped: boolean }> {
  const emails = new Map<string, MissedEmail>();
  let failure: unknown;
  let stopped = false;
  for (const row of rows) {
    if (!(await budget.get())) {
      stopped = true;
      break;
    }
    let sent: SentFull | null;
    try {
      sent = await getSent(row.id);
    } catch (err) {
      failure ??= err;
      continue;
    }
    if (!sent) continue;
    const copy = gmailCopy({ ...sent, from: sent.from ?? row.from, to: sent.to ?? row.to }, ctx);
    if (typeof copy === "string" || copy.thread) continue;
    const missed: MissedCopy = {
      listed: row,
      ref: { resendId: row.id, messageId: row.message_id, address: copy.address },
      lastEvent: sent.last_event ?? row.last_event,
    };
    const email = emails.get(copy.gmailId);
    if (!email) {
      emails.set(copy.gmailId, { gmailId: copy.gmailId, sent, copies: [missed] });
      continue;
    }
    if (copy.address && !email.copies.some((c) => c.ref.address)) email.sent = sent;
    email.copies.push(missed);
  }
  return { emails: [...emails.values()], failure, stopped };
}

// Files one Gmail email the daily check read: its copies added to the row
// under its key when there is one (a dropped row, or the row a thread
// address filed, takes none), else, when one of them went to someone on a
// project (as the webhook asks before it files), the email filed with all of
// them (fileFrom), the ones that went to someone first, so the row's
// Message-ID is a recipient's copy's. Then each copy that went on a row has
// its last_event applied, each on its own: one that fails (its note or its
// alert) goes to `failed` and the rest are still applied. "filed" for a new
// row (an automatic email's dropped row included), "added", "waiting"
// before the copy columns exist, or "none".
async function fileMissed(
  email: MissedEmail,
  places: PlaceCache,
  origin: string,
  failed: (err: unknown) => void,
): Promise<"filed" | "added" | "waiting" | "none"> {
  const key = gmailKey(email.gmailId);
  if (!key) return "none";
  const [first, ...rest] = email.copies;
  const firstAdded = await addGmailCopy(key, first.ref);
  if (firstAdded === "missing") return "waiting";
  let onRow: MissedCopy[];
  let outcome: "filed" | "added" | "none";
  if (firstAdded === null) {
    let someone = false;
    for (const copy of email.copies) {
      if (copy.ref.address && (await isOnProject(copy.ref.address, places))) {
        someone = true;
        break;
      }
    }
    if (!someone) return "none";
    const refs = [...email.copies.filter((c) => c.ref.address), ...email.copies.filter((c) => !c.ref.address)];
    const filing = await fileFrom(email.sent, refs.map((c) => c.ref), { places, route: "cron/keepalive" });
    if (filing.kind === "skipped") return filing.reason === "waiting" ? "waiting" : "none";
    if (filing.kind === "dropped") return "filed";
    onRow = email.copies;
    outcome = filing.kind;
  } else {
    onRow = firstAdded === "taken" ? [] : [first];
    for (const copy of rest) {
      const added = await addGmailCopy(key, copy.ref);
      if (added === "missing") return "waiting";
      if (added && added !== "taken") onRow.push(copy);
    }
    outcome = onRow.length ? "added" : "none";
  }
  for (const copy of onRow) {
    try {
      await applyLastEvent(
        {
          id: copy.ref.resendId,
          from: copy.listed.from ?? email.sent.from,
          to: [copy.listed.to ?? []].flat(),
          subject: copy.listed.subject,
          messageId: copy.listed.message_id,
          lastEvent: copy.lastEvent,
        },
        origin,
      );
    } catch (err) {
      failed(err);
    }
  }
  return outcome;
}
