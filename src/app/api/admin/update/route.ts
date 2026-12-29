// POST /api/admin/update: owner-only edits to one project. The record id comes
// from the body (the owner may edit any record). A request carries the edit
// form's fields, one change to the project's links and files (add an entry,
// remove one, or change one, like an invoice marked paid), or the discovery
// call's notes: an autosave of answers and notes, or the summary saved after
// the call. The summary's first save moves a lead to In conversation and,
// before a quote has gone out, sets a follow-up to send the recap, or the
// contract and invoice, then marks the call held; saving it again changes only
// the summary. An autosave names the save it was typed against and the open
// copy it came from, and is refused (409) when another copy saved the notes
// since. It also takes a follow-up set, moved or cleared (from the project page
// or the Today list), a Today row marked handled or snoozed, a dated note for
// the activity log, and a pipeline email noted as sent another way. Removing an
// entry takes it off the project. With `deleteFile`, which the Links tab sends once its
// prompt has said so, a file the site stored for the project
// (src/lib/uploads.ts) is deleted from storage too, unless another project
// still lists it; the answer's `file` says what happened to it, and the
// removal stands either way. A change to, or removal of, an entry the project
// no longer lists (removed, or moved up to its booking, since the page loaded)
// answers 404, and so does a link or file for a project that isn't there. An
// entry's kind changes only between the ones a client can choose, so a map sent
// as General can be put right (CHANGEABLE_KINDS): any other is refused (422). A
// film is a link to watch it on: a stored file's address under either film
// kind is refused (422) with nothing from the request saved. An
// add-on is added (`addAddOn`, its price in words) or taken
// off (`removeAddOnId`): one with no name, or past what a project holds, is
// refused (422), and a store without the add-ons SQL answers 503. A changed
// client email is refused (422, nothing from that save written) when it is the
// partner's, on the Cc list, a second photographer's on this project, or one
// of the studio's own addresses; an unchanged one is never checked, so an
// older row that disagrees still saves its other fields. The
// plan summary comes as the editor's HTML (`planSummaryHtml`, sent only when
// the plan changed), cleaned here with the plan's limits: the HTML is kept
// beside the text derived from it, an empty plan clears both, and a refusal
// (too long, a link that isn't a web, email or phone address) answers 422
// with nothing from the request saved. A plan sent as text alone
// (`planSummary`, an older page) writes the text alone.
// Nothing here emails the client; telling them is a Compose
// email, and the people beside the client have their own route
// (/api/admin/people).
//
// On a session of a booking the client's email is every session's, since
// the sessions share one pair of addresses: a changed one is checked against
// every session's people (a Cc or second-photographer refusal found on
// another session names it), then changed on all of them, wherever it is the
// client's or the partner's, in one SQL statement (replaceBookingAddress in
// src/lib/bookings-store.ts), and only then are the other fields saved. A
// one-off's email is written only while the project is still outside a
// booking (the `bundle_id` read here); one that joined a booking since is
// read again and saved the booking's way. A session may be included in
// another session's package (`includedIn`, the package's name): a new value
// must name a package another session of the booking holds (an unchanged one
// is never checked, so a session whose holder changed its package still
// saves), and the session's own package and an included one are never both
// kept. A pipeline email for a booking's sessions alone is refused on a
// one-off. A package, an included one, a name, a date or a status that would
// make the booking show a surprise to the person being proposed to
// (givesAwaySurprise in src/lib/bundles.ts) is refused (422) with nothing
// saved. On a booking that shows it already every save goes through, so
// putting it right does too.
//
// The form's answer about sharing online (`sharing`, src/lib/sharing.ts) is
// checked before anything is saved, and written after the project's fields. It
// names the saved answer it was made over and a fingerprint of the client's
// own words it was made beside: when either has changed since the page loaded
// it answers 409 with nothing saved. One beaten by another save between the
// check and the write answers 409 with the fields saved and nothing after
// them, as does a store that fails on it (503). A store without its column
// answers 503 with nothing saved.

export const runtime = "nodejs";

import { z } from "zod";
import * as Sentry from "@sentry/nextjs";
import { apiError, defineRoute } from "@/lib/api-route";
import { blobStoreHost, discardStoredFile } from "@/lib/blob";
import { ADD_ON_NAME_MAX, ADD_ON_PRICE_MAX, ADD_ON_REFUSAL } from "@/lib/add-ons";
import {
  addAddOn,
  addDocument,
  addNote,
  advanceStatus,
  getClientFull,
  dismissToday,
  documentsOf,
  getClientById,
  listSharingNear,
  patchDocument,
  removeAddOn,
  removeDocument,
  saveCall,
  saveOnlineSharing,
  setFollowUp,
  sharingColumnPresent,
  updateClientAdmin,
  type ClientDocumentEntry,
  type ClientRecordFull,
} from "@/lib/clients";
import { BOOKING_REFUSAL, bookingTodayOn, type BookingView } from "@/lib/bookings";
import { bookingOf, replaceBookingAddress } from "@/lib/bookings-store";
import { givesAwaySurprise } from "@/lib/bundles";
import { sessionName, sessionNames } from "@/lib/project-name";
import { CALL_ANSWER_MAX, CALL_NOTES_MAX, SUMMARY_PART_MAX } from "@/lib/calls";
import {
  CLIENT_STATUS_OPTIONS,
  CLIENT_STATUS_TERMINAL,
  statusRank,
  type ClientStatus,
} from "@/lib/client-status";
import { getSiteSettings } from "@/lib/content";
import { normalizeEmail, shiftDay, studioToday } from "@/lib/field-format";
import { addressOf } from "@/lib/email/inbound";
import { studioMatch, type StudioMatch } from "@/lib/email/email-helpers";
import { isStudioAddress, PEOPLE_REFUSALS, projectPeople, type PeopleRecord } from "@/lib/project-people";
import { CHANGEABLE_KINDS, OWNER_DOCUMENT_TYPES, PAYMENT_METHODS, documentType } from "@/lib/labels";
import { EMAIL_TEMPLATES } from "@/lib/email/email-pipeline";
import { applySendEffects, bookingOnlyRefused } from "@/lib/email/apply-send";
import { keptFollowUp, RECAP_FOLLOW_UP_NOTE } from "@/lib/follow-up";
import { followUpKey } from "@/lib/project-state";
import { notedAsSent } from "@/lib/next-step";
import { cleanWrittenHtml } from "@/lib/email/mail-html";
import { RICH_LIMITS, refusalMessage } from "@/lib/rich-text";
import {
  SHARING_ANSWERS,
  SHARING_KIDS,
  SHARING_NOTE_MAX,
  SHARING_REFUSAL,
  type OnlineSharing,
  type SharingAnswer,
  type SharingKids,
} from "@/lib/sharing";
import { nextSharing, sharingSeen, sharingStored } from "@/lib/sharing-words";
import { isStoredFileLink } from "@/lib/uploads";
import { webUrl } from "@/lib/web-url";

const TEMPLATE_IDS = EMAIL_TEMPLATES.map((t) => t.id) as [string, ...string[]];
const STATUS_VALUES = CLIENT_STATUS_OPTIONS.map((o) => o.value) as [ClientStatus, ...ClientStatus[]];
const OWNER_KINDS = OWNER_DOCUMENT_TYPES.map((t) => t.value) as [string, ...string[]];
const METHODS = PAYMENT_METHODS.map((m) => m.value) as [string, ...string[]];
const SHARING_VALUES = SHARING_ANSWERS.map((a) => a.value) as [SharingAnswer, ...SharingAnswer[]];
const KIDS_VALUES = SHARING_KIDS.map((k) => k.value) as [SharingKids, ...SharingKids[]];

const calendarDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
// "<section>.<question>" or "tailored.<id>", as src/lib/discovery-guides.ts
// keys answers.
const answerKey = z.string().regex(/^[a-z0-9-]+\.[a-z0-9-]+$/).max(100);
const summaryPart = z.string().max(SUMMARY_PART_MAX);
const documentId = z.string().min(1).max(100);
const documentLabel = z.string().trim().min(1).max(200);

const ROUTE = "admin/update";
const GONE = "That project wasn't found.";
// The Call tab's, whose notes stay on screen.
const CALL_GONE = "That project isn't here anymore.";
const KEEPS_ITS_KIND = "That one keeps its kind. Remove it and add it again under another.";
const PRIVATE_FILM_LINK =
  "That's a private file, so your client couldn't open it. Add a link to watch the film.";

// Why a new client email can't be saved on this project, or null: another
// person's address on it (the partner, the Cc list, a second photographer,
// read from the record it is about to change), or one of the studio's own
// addresses or domains. `session` names the project when it's another
// session of the booking being changed.
function clientEmailRefusal(
  address: string,
  record: PeopleRecord,
  studio: StudioMatch,
  session?: string,
): string | null {
  const a = addressOf(address);
  const people = projectPeople(record);
  if (people.partner && addressOf(people.partner.email) === a) return PEOPLE_REFUSALS.partner;
  if (people.cc.includes(a)) return session ? PEOPLE_REFUSALS.ccOn(session) : PEOPLE_REFUSALS.cc;
  if (people.photographers.some((p) => addressOf(p.email) === a)) {
    return session ? PEOPLE_REFUSALS.photographerOn(session) : PEOPLE_REFUSALS.photographer;
  }
  if (isStudioAddress(a, studio)) return PEOPLE_REFUSALS.studio;
  return null;
}

// Changes the client's email on every session of a booking, `record` being
// the one it was changed on: checked against each session's people first
// (this one's, then the others' in order), then replaced wherever it is the
// client's or the partner's. Null once it's done, else the refusal to answer.
async function changeBookingEmail(
  record: ClientRecordFull,
  view: BookingView<ClientRecordFull>,
  email: string,
  studio: StudioMatch,
): Promise<Response | null> {
  const names = sessionNames(view.sessions);
  for (const s of [record, ...view.sessions.filter((s) => s.id !== record.id)]) {
    const reason = clientEmailRefusal(email, s, studio, s.id === record.id ? undefined : (names.get(s.id) ?? sessionName(s)));
    if (reason) return apiError(422, reason);
  }
  const out = await replaceBookingAddress(view.booking.id, record.email ?? "", email);
  switch (out.outcome) {
    case "done":
      return null;
    case "sql-missing":
      return apiError(503, BOOKING_REFUSAL.sqlMissing);
    case "changed":
      return apiError(409, BOOKING_REFUSAL.changed);
    case "cc":
      return apiError(422, BOOKING_REFUSAL.ccInBooking);
    case "taken":
      return apiError(422, BOOKING_REFUSAL.taken);
    default:
      return apiError(404, GONE);
  }
}

// The package side of a save, on the project as read: a new included
// package must name another session's own package in the booking (422
// otherwise); an unchanged one is never checked. Answers the edits with the
// other side cleared (an included package clears the session's own, and a
// package of its own clears an included one), or the refusal.
function packageSide(
  edits: Record<string, unknown>,
  record: ClientRecordFull,
  view: BookingView<ClientRecordFull> | null,
): Record<string, unknown> | Response {
  const included = typeof edits.includedIn === "string" ? edits.includedIn.trim() : undefined;
  if (included && included !== (record.includedIn ?? "").trim()) {
    if (!view?.sessions.some((s) => s.id !== record.id && s.package === included)) {
      return apiError(422, BOOKING_REFUSAL.pickIncluded);
    }
  }
  if (included) return { ...edits, includedIn: included, package: "" };
  const own = typeof edits.package === "string" && edits.package.trim();
  if (own && (view || record.includedIn)) return { ...edits, includedIn: "" };
  return edits;
}

// What decides whether a session is a surprise (isSurprise in
// src/lib/bundles.ts), of the fields a save carries.
const SURPRISE_FIELDS = ["package", "includedIn", "projectName", "eventDate", "status"] as const;

// Whether these edits to one session are what would give a surprise away on
// its booking: they would, and it isn't given away as it stands.
function tellsSurprise(
  id: string,
  edits: Record<string, unknown>,
  { booking, sessions }: BookingView<ClientRecordFull>,
): boolean {
  const changed = Object.fromEntries(SURPRISE_FIELDS.flatMap((k) => (edits[k] === undefined ? [] : [[k, edits[k]]])));
  if (!Object.keys(changed).length) return false;
  const packageName = booking.money?.packageName;
  const after = sessions.map((s) => (s.id === id ? { ...s, ...changed } : s));
  return givesAwaySurprise(after, packageName) && !givesAwaySurprise(sessions, packageName);
}

// The mark to keep when a follow-up set or moved to `at` waits for something
// that has happened already (keptFollowUp), read from the project and its
// booking as they are. A note left out keeps the one it has.
async function keptAsMoved(id: string, at: string, note: string | null | undefined): Promise<string | undefined> {
  const record = await getClientFull(id);
  if (!record) return undefined;
  const today = studioToday();
  const view = await bookingOf(record, ROUTE);
  const contractIn = !!view && !!bookingTodayOn(view.booking, view.sessions, today).get(id)?.contractIn;
  return keptFollowUp(
    { ...record, followUpAt: at, followUpNote: (note === undefined ? record.followUpNote : note) ?? undefined, booking: { contractIn } },
    today,
  );
}

// The answer about sharing as the form posts it: what it says, whether he has
// checked their words with them, the saved answer it was made over (`at`, ""
// for none) and what of theirs it was made beside (`seen`, SharingView's).
const sharingSchema = z.object({
  answer: z.union([z.enum(SHARING_VALUES), z.literal("")]),
  client: z.boolean(),
  partner: z.boolean(),
  kids: z.union([z.enum(KIDS_VALUES), z.literal("")]),
  note: z.string().max(SHARING_NOTE_MAX),
  checked: z.boolean(),
  at: z.string().max(40),
  seen: z.string().max(40),
});

// What a posted answer about sharing would store, against the project as it is
// now, or why it's refused. `names` are the ones the same save gives the
// project. An answer made over an older one that matches what's stored has
// nothing left to write (`there`). Writes nothing.
async function sharingToSave(
  id: string,
  posted: z.infer<typeof sharingSchema>,
  names: { clientName?: string; partnerName?: string },
): Promise<{ next: OnlineSharing; there?: true } | Response> {
  if (!(await sharingColumnPresent())) return apiError(503, SHARING_REFUSAL.sqlMissing);
  const record = await getClientFull(id);
  if (!record) return apiError(404, GONE);
  // That read may be the first to find the column missing.
  if (!(await sharingColumnPresent())) return apiError(503, SHARING_REFUSAL.sqlMissing);
  const near = await listSharingNear(record, (await bookingOf(record, ROUTE))?.booking.id);
  const { at, seen, checked, ...fields } = posted;
  if (at !== (record.onlineSharing?.at ?? "") || seen !== sharingSeen(record, near)) {
    const stored = sharingStored(record, near, fields, checked);
    return stored ? { next: stored, there: true } : apiError(409, SHARING_REFUSAL.changed);
  }
  const next = nextSharing(record, near, fields, checked, new Date().toISOString(), {
    clientName: names.clientName ?? record.clientName,
    partnerName: names.partnerName ?? record.partnerName,
  });
  return { next };
}

const schema = z.object({
  id: z.string().min(1),
  fields: z
    .object({
      clientName: z.string().max(200).optional(),
      email: z.string().email().optional(),
      phone: z.string().max(50).optional(),
      partnerName: z.string().max(200).optional(),
      status: z.enum(STATUS_VALUES).optional(),
      serviceType: z.string().max(100).optional(),
      package: z.string().max(200).optional(),
      // On a booking's session, the package of another session that
      // includes it; "" clears it, on any project.
      includedIn: z.string().max(200).optional(),
      eventDate: z.string().max(100).optional(),
      guestCount: z.coerce.number().int().min(0).max(1000000).optional(),
      budget: z.string().max(100).optional(),
      planSummary: z.string().max(RICH_LIMITS.plan.text).optional(),
      // The plan as the editor wrote it. Wins over `planSummary`.
      planSummaryHtml: z.string().max(RICH_LIMITS.plan.raw).optional(),
      projectName: z.string().max(200).optional(),
      // How the client will pay; an empty value clears the choice.
      paymentMethod: z.union([z.enum(METHODS), z.literal("")]).optional(),
      // Venue / address rows (admin-editable; persisted to the locations JSONB).
      locations: z
        .array(
          z.object({
            label: z.string().max(300).optional(),
            address: z.string().max(500).optional(),
            notes: z.string().max(1000).optional(),
          }),
        )
        .max(20)
        .optional(),
    })
    .optional(),
  sharing: sharingSchema.optional(),
  addDocument: z
    .object({
      type: z.enum(OWNER_KINDS),
      label: documentLabel,
      url: webUrl,
      // Invoices only: the day payment is due.
      dueAt: calendarDay.optional(),
    })
    .optional(),
  removeDocumentId: documentId.optional(),
  // With a removal: delete the entry's file from storage as well, when it's
  // one the site stored for the project. A tab whose prompt didn't say so
  // leaves it out, and the removal only unlinks.
  deleteFile: z.literal(true).optional(),
  // An add-on agreed on beside the package. A blank name is refused in words.
  addAddOn: z
    .object({
      name: z.string().trim().max(ADD_ON_NAME_MAX),
      price: z.string().trim().max(ADD_ON_PRICE_MAX).optional(),
    })
    .optional(),
  removeAddOnId: z.string().min(1).max(100).optional(),
  // The discovery call's notes as typed: only the answers that changed, the
  // question each was typed under, the save they were typed against, and the
  // open copy of the Call tab they came from with its count of saves.
  call: z
    .object({
      answers: z.record(answerKey, z.string().max(CALL_ANSWER_MAX)).optional(),
      asked: z.record(answerKey, z.string().max(1000)).optional(),
      notes: z.string().max(CALL_NOTES_MAX).optional(),
      base: z.string().max(40).optional(),
      writer: z.string().max(64).optional(),
      seq: z.number().int().min(1).optional(),
    })
    .optional(),
  // The summary written after the call.
  callSummary: z
    .object({
      background: summaryPart,
      event: summaryPart,
      priorities: summaryPart,
      logistics: summaryPart,
      actions: summaryPart,
    })
    .optional(),
  // The follow-up set, moved or (with a null day) cleared. `expect` names the
  // day of the follow-up the change was made against (null for none), and
  // `expectNote` what that one was for: it changes only while that one is
  // still the project's.
  followUp: z
    .object({
      at: calendarDay.nullable(),
      note: z.string().trim().max(200).optional(),
      expect: calendarDay.nullable().optional(),
      expectNote: z.string().max(200).optional(),
    })
    .optional(),
  // A note added to the activity log.
  note: z.string().trim().min(1).max(2000).optional(),
  // A pipeline email the owner sent another way (Already sent on the next
  // step): noted in the log, and the project moved on as sending it would.
  // On a date someone else has it starts no hold, and says so (`noHold`).
  sent: z.enum(TEMPLATE_IDS).optional(),
  // A Today row marked handled, or snoozed until a day.
  dismiss: z
    .object({
      key: z.string().min(1).max(200),
      until: calendarDay.optional(),
    })
    .optional(),
  // A null clears that date (an invoice marked unpaid again).
  patchDocument: z
    .object({
      id: documentId,
      label: documentLabel.optional(),
      type: z.enum(CHANGEABLE_KINDS as [string, ...string[]]).optional(),
      dueAt: calendarDay.nullable().optional(),
      paidAt: calendarDay.nullable().optional(),
    })
    .optional(),
});

export const POST = defineRoute({
  route: ROUTE,
  auth: "admin",
  schema,
  invalid: "Invalid input.",
  failure: { status: 500, error: "Couldn't save. Try again." },
  run: async ({
    id,
    fields,
    sharing,
    addDocument: add,
    removeDocumentId,
    deleteFile,
    addAddOn: addOn,
    removeAddOnId,
    patchDocument: patch,
    call,
    callSummary,
    followUp,
    dismiss,
    note,
    sent,
  }) => {
    // A kind that takes a link alone (a film) is refused a stored file's
    // address, before anything is saved.
    if (add && documentType(add.type)?.linkOnly && isStoredFileLink(add.url)) {
      return apiError(422, PRIVATE_FILM_LINK);
    }
    // The plan's HTML, cleaned before anything is written: its text is
    // derived here and replaces any text sent beside it.
    let edits: Record<string, unknown> | undefined = fields;
    if (fields?.planSummaryHtml !== undefined) {
      const { planSummaryHtml, ...rest } = fields;
      const cleaned = cleanWrittenHtml(planSummaryHtml, RICH_LIMITS.plan);
      // An empty plan has no refusal: it clears both columns.
      const refusal = cleaned.refused ? refusalMessage(cleaned, "plan") : undefined;
      if (refusal) return apiError(422, refusal);
      edits = cleaned.refused
        ? { ...rest, planSummary: "", planSummaryHtml: null }
        : { ...rest, planSummary: cleaned.text, planSummaryHtml: cleaned.html };
    }
    const sharingNext = sharing ? await sharingToSave(id, sharing, fields ?? {}) : null;
    if (sharingNext instanceof Response) return sharingNext;
    if (edits) {
      // The project as it is, read for the checks a save needs (the client's
      // email, a package's side, and what makes a surprise), with the booking
      // it's a session of.
      const checked = fields?.email !== undefined || SURPRISE_FIELDS.some((k) => fields?.[k] !== undefined);
      let record = checked ? await getClientFull(id) : null;
      // At most twice: a one-off whose email write found it joined a booking
      // since it was read is read again and saved the booking's way, once.
      for (let attempt = 0; ; attempt++) {
        const view = record ? await bookingOf(record, ROUTE) : null;
        let patch = edits;
        if (record) {
          const sided = packageSide(patch, record, view);
          if (sided instanceof Response) return sided;
          patch = sided;
        }
        if (view && tellsSurprise(id, patch, view)) return apiError(422, BOOKING_REFUSAL.surprise);
        const email = typeof patch.email === "string" ? patch.email : undefined;
        const changed = !!record && email !== undefined && normalizeEmail(email) !== normalizeEmail(record.email ?? "");
        const studio = changed ? studioMatch(await getSiteSettings()) : undefined;
        if (record && view && email !== undefined) {
          // A booking's session: its email changes on every session, before
          // the other fields; an unchanged one isn't written at all.
          const { email: _email, ...rest } = patch;
          void _email;
          if (changed && studio) {
            const refused = await changeBookingEmail(record, view, email, studio);
            if (refused) return refused;
          }
          await updateClientAdmin(id, rest, ROUTE);
          break;
        }
        if (record && changed && studio && email !== undefined) {
          const reason = clientEmailRefusal(email, record, studio);
          if (reason) return apiError(422, reason);
        }
        const guard = record && email !== undefined ? { bundleId: record.bundleId ?? null } : undefined;
        const out = await updateClientAdmin(id, patch, ROUTE, guard);
        if (!out.joined) break;
        if (attempt > 0) return apiError(409, BOOKING_REFUSAL.changed);
        record = await getClientFull(id);
        if (!record) return apiError(404, GONE);
      }
    }
    if (sharing && sharingNext && !sharingNext.there) {
      try {
        const saved = await saveOnlineSharing(id, sharingNext.next, sharing.at);
        if (saved === "sql-missing") return apiError(503, SHARING_REFUSAL.sqlMissing);
        if (saved === "changed") return apiError(409, SHARING_REFUSAL.late);
      } catch (err) {
        Sentry.captureException(err, { tags: { route: ROUTE, stage: "sharing" } });
        return apiError(503, SHARING_REFUSAL.failed);
      }
    }
    if (note && !(await addNote(id, note))) return apiError(404, GONE);
    if (sent) {
      // Moved as the send would have: the status (its move carrying the
      // note), the hold and the follow-up. With no move, the note goes alone.
      const record = await getClientFull(id);
      const template = EMAIL_TEMPLATES.find((t) => t.id === sent);
      if (!record || !template) return apiError(404, GONE);
      // An email for a booking's sessions is never noted on a one-off.
      if (await bookingOnlyRefused(record, template, ROUTE)) return apiError(422, BOOKING_REFUSAL.bookingOnly);
      const note = notedAsSent(template.name);
      const { moved, notMoved, noHold } = await applySendEffects(record, template, { note, route: ROUTE });
      if (!moved.status) await addNote(id, note);
      return { ok: true, moved, ...(notMoved.length ? { notMoved } : {}), ...(noHold ? { noHold } : {}) };
    }
    if (followUp) {
      const { at, note, expect, expectNote } = followUp;
      // The day he set or moved it, for whether a message came before or after
      // (src/lib/follow-up.ts), and that he did once it was settled, so it
      // shows then. First, so a failure here has changed nothing.
      if (at) {
        const kept = await keptAsMoved(id, at, note);
        await dismissToday(id, followUpKey(at), studioToday());
        if (kept) await dismissToday(id, kept, studioToday());
      }
      if (!(await setFollowUp(id, at, note, expect, expectNote))) {
        return apiError(409, "That follow-up changed since this page loaded.");
      }
    }
    if (dismiss) await dismissToday(id, dismiss.key, dismiss.until ?? "handled");

    // The call's notes. A failed autosave answers an error the panel retries
    // on; it's reported at warning, since the notes are still on screen.
    if (call || callSummary) {
      try {
        let savedAt: string | undefined;
        if (call) {
          const { base, writer, seq, ...patch } = call;
          const saved = await saveCall(id, "discovery", patch, base, writer, seq);
          if (!saved) return apiError(404, CALL_GONE);
          if (saved.conflict) {
            return apiError(409, "These notes were saved somewhere else since this page opened.");
          }
          savedAt = saved.savedAt;
        }
        let held = false;
        let recapFollowUp = false;
        if (callSummary) {
          const saved = await saveCall(id, "discovery", { summary: callSummary });
          if (!saved) return apiError(404, CALL_GONE);
          // Until the call is marked held, a save moves the project on, and
          // the mark comes last: if a step fails, saving again redoes them.
          if (!saved.conflict && !saved.held) {
            await advanceStatus(id, "in-conversation", "Discovery call held");
            const closed = CLIENT_STATUS_TERMINAL.includes(saved.status as ClientStatus);
            if (!closed && statusRank(saved.status) < statusRank("proposal-sent")) {
              await setFollowUp(
                id,
                shiftDay(studioToday(), { days: 1 }),
                RECAP_FOLLOW_UP_NOTE,
              );
              recapFollowUp = true;
            }
            await saveCall(id, "discovery", { heldAt: new Date().toISOString() });
            held = true;
          }
        }
        return { ok: true, savedAt: savedAt ?? null, held, followUp: recapFollowUp };
      } catch (err) {
        Sentry.captureException(err, {
          tags: { route: ROUTE, stage: callSummary ? "call-summary" : "call" },
          level: callSummary ? undefined : "warning",
        });
        return apiError(500, "Couldn't save the notes. Try again.");
      }
    }

    if (addOn || removeAddOnId) {
      if (addOn && !addOn.name) return apiError(422, ADD_ON_REFUSAL.unnamed);
      try {
        const outcomes = [
          ...(addOn ? [await addAddOn(id, addOn)] : []),
          ...(removeAddOnId ? [await removeAddOn(id, removeAddOnId)] : []),
        ];
        if (outcomes.includes("sql-missing")) return apiError(503, ADD_ON_REFUSAL.sqlMissing);
        if (outcomes.includes("missing")) return apiError(404, GONE);
        if (outcomes.includes("full")) return apiError(422, ADD_ON_REFUSAL.full);
      } catch (err) {
        Sentry.captureException(err, { tags: { route: ROUTE, stage: "add-on" } });
        return apiError(500, "Couldn't save that add-on. Try again.");
      }
    }

    let removed: ClientDocumentEntry | null = null;
    try {
      if (add) {
        // Adding to a project deleted since the page loaded changes no row and
        // reports nothing, so it's looked for first.
        if (!(await getClientById(id))) return apiError(404, GONE);
        const { dueAt, ...entry } = add;
        await addDocument(
          id,
          {
            ...entry,
            ...(add.type === "invoice" && dueAt ? { dueAt } : {}),
            uploadedBy: "julian",
          },
          blobStoreHost(),
        );
      }
      if (removeDocumentId) {
        removed = await removeDocument(id, removeDocumentId);
        if (!removed) return apiError(404, BOOKING_REFUSAL.linkGone);
      }
      if (patch) {
        const { id: docId, ...changes } = patch;
        const entry = (await documentsOf(id)).find((d) => d.id === docId);
        if (!entry) return apiError(404, BOOKING_REFUSAL.linkGone);
        if (changes.type && !CHANGEABLE_KINDS.includes(entry.type ?? "other")) return apiError(422, KEEPS_ITS_KIND);
        await patchDocument(id, docId, changes);
      }
    } catch (err) {
      Sentry.captureException(err, {
        tags: { route: ROUTE, stage: "document" },
      });
      return apiError(500, "Couldn't save that link. Try again.");
    }

    // The removed entry's file, after the entry is gone: a Blob failure is
    // reported (at warning) and answered as `file`, never as a failed removal.
    const file =
      removed && deleteFile
        ? await discardStoredFile(removed.url, { route: ROUTE, level: "warning" })
        : null;
    return {
      ok: true,
      ...(file ? { file } : {}),
      // When the answer was saved, which the form's next save names.
      ...(sharingNext ? { sharing: { at: sharingNext.next.at } } : {}),
    };
  },
});
