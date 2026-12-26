// POST /api/admin/booking: owner-only. One action on a booking per request,
// from the booking panel on a project's Details tab:
// - `create`: "Turn into a booking", a one-off made the first session of a
//   new booking with the name given. Answers the booking's id.
// - `start-bundle`: "Start a bundle", a one-off made a bundle's booking all at
//   once: its other sessions, its total and its payments
//   (src/lib/bundle-start.ts works them out). The form posts the total it
//   showed, and one that isn't today's is refused. Answers the booking's id.
// - `add-session`: "Add a session", a new project in the booking copied from
//   this one (src/lib/bookings-store.ts, addBookingSession), starting where
//   the owner picked; on a one-off the booking is made first, with the name
//   given. Whether the booking covers it is read after any making. Answers
//   the new session's id and name, and whether it was covered.
// - `link`: "Add projects", other projects of the same client and partner
//   joined into the booking.
// - `unlink`: "Take out". A booking left bare ends (`dissolved`); the last
//   session of one that holds a contract, payments or terms is refused,
//   naming them.
// - `merge`: "Join another booking", its sessions, contract, payments and
//   terms moved into this one. Refused when both hold the same one.
// - `rename` and `notes`: the booking's name and the owner's notes.
// - `contract`: the booking's contract link, or null to remove it.
// - `payment-add`, `payment-edit` and `payment-remove`: its payments. An edit
//   carries only the fields that changed, and a null clears one; marking a
//   payment paid is an edit of its paid day.
// - `terms`: whichever of its plan, package, total, credit and the credit's
//   note changed; a null clears one.
// - `method`: how they'll pay, on every session at once.
// - `move-paper`: Julian's contract or invoice moved from a session's links up
//   to the booking.
// Amounts come as typed and are parsed here (src/lib/money.ts); a contract
// and a payment take a link, never a stored file.
// Every refusal writes nothing, and says why in the owner's words
// (BOOKING_REFUSAL in src/lib/bookings.ts). A session added or joined, a merge
// and a typed package are refused (422) when the booking they'd leave shows a
// surprise to the person being proposed to (givesAwaySurprise in
// src/lib/bundles.ts), read before anything is written, so a read that fails
// writes nothing either. A store without the bookings SQL answers 503. Each
// change to the sessions, a moved contract or invoice among them, is noted in
// the activity log of those it touched; a note that can't be written is
// reported at warning and never fails the request. Nothing here emails anyone.

export const runtime = "nodejs";

import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { apiError, defineRoute } from "@/lib/api-route";
import { addNote, getClientFull, listBookingMembers } from "@/lib/clients";
import { CLIENT_STATUS_FLOW, type ClientStatus } from "@/lib/client-status";
import { getBundles } from "@/lib/bundle-catalog";
import { getPricesToKeep } from "@/lib/content";
import { lastSessionLine, termsClash } from "@/lib/booking-money";
import { BOOKING_LABEL_MAX } from "@/lib/booking-fields";
import {
  BOOKING_NOTE,
  BOOKING_NOTES_MAX,
  BOOKING_PACKAGE_MAX,
  BOOKING_REFUSAL,
  CREDIT_NOTE_MAX,
  PAYMENT_LABEL_MAX,
  bookingCovered,
  sameBooking,
  sessionOrder,
} from "@/lib/bookings";
import {
  addBookingPayment,
  addBookingSession,
  bookingOf,
  getBooking,
  joinBooking,
  leaveBooking,
  mergeBookings,
  moveToBooking,
  patchBookingPayment,
  removeBookingPayment,
  renameBooking,
  setBookingContract,
  setBookingNotes,
  setBookingPaymentMethod,
  setBookingTerms,
  startBundleBooking,
  type JoinOutcome,
  type PaymentPatch,
  type TermsPatch,
} from "@/lib/bookings-store";
import { canStartBundle, packageBefore, startPlan, startRefusal } from "@/lib/bundle-start";
import { BUNDLES, givesAwaySurprise, missingBundleLine, namesSurprise, sessionCount, type BundleId } from "@/lib/bundles";
import { BOOKING_PLANS, PAYMENT_KINDS, PAYMENT_METHODS, paymentKindLabel } from "@/lib/labels";
import { formatDollars, parseDollars } from "@/lib/money";
import { projectDisplayName, sessionName, sessionNames } from "@/lib/project-name";
import { isStoredFileLink } from "@/lib/uploads";
import { webUrl } from "@/lib/web-url";
import { STUDIO_UNREAD, isStudioUnread } from "@/lib/studio-unread";

const ROUTE = "admin/booking";

// Where an added session may start: any status in the flow but New
// inquiry, so an added session never reads as an inquiry.
const STARTS = CLIENT_STATUS_FLOW.filter((s) => s !== "new-inquiry") as [ClientStatus, ...ClientStatus[]];

const id = z.string().min(1).max(100);
const label = z.string().trim().min(1).max(BOOKING_LABEL_MAX);
const packageName = z.string().trim().min(1).max(BOOKING_PACKAGE_MAX);
const values = <T extends string>(list: readonly { value: T }[]) => list.map((o) => o.value) as [T, ...T[]];
const kind = z.enum(values(PAYMENT_KINDS));
// A payment's name, or "" for its kind's.
const paymentName = z.string().trim().max(PAYMENT_LABEL_MAX);
// An amount or a link as typed. Neither is checked here, so that a refusal
// can say what to enter.
const typed = z.string().max(10_000).nullable();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), projectId: id, label }),
  z.object({
    action: z.literal("start-bundle"),
    projectId: id,
    bundle: z.enum(BUNDLES.map((b) => b.id) as [BundleId, ...BundleId[]]),
    label,
    // The day picked for each session, in the bundle's order.
    days: z.array(day).max(Math.max(...BUNDLES.map((b) => b.sessions.length))),
    // The total the form showed.
    totalCents: z.number().int().positive(),
  }),
  z.object({
    action: z.literal("add-session"),
    projectId: id,
    // The new booking's name, when the project is a one-off.
    label: z.string().trim().max(BOOKING_LABEL_MAX).optional(),
    serviceType: z.string().trim().min(1).max(100),
    // No package yet, one of the service's own, or another session's that
    // includes this one.
    pkg: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("none") }),
      z.object({ kind: z.literal("own"), name: packageName }),
      z.object({ kind: z.literal("included"), name: packageName }),
    ]),
    eventDate: z.string().trim().max(100).optional(),
    status: z.enum(STARTS),
  }),
  z.object({ action: z.literal("link"), bookingId: id, projectIds: z.array(id).min(1).max(20) }),
  z.object({ action: z.literal("unlink"), projectId: id }),
  z.object({ action: z.literal("merge"), bookingId: id, fromBookingId: id }),
  z.object({ action: z.literal("rename"), bookingId: id, label }),
  z.object({ action: z.literal("notes"), bookingId: id, notes: z.string().max(BOOKING_NOTES_MAX) }),
  z.object({ action: z.literal("contract"), bookingId: id, url: typed }),
  z.object({
    action: z.literal("payment-add"),
    bookingId: id,
    kind,
    label: paymentName.optional(),
    amount: typed.optional(),
    due: day.optional(),
    link: typed.optional(),
  }),
  z.object({
    action: z.literal("payment-edit"),
    bookingId: id,
    paymentId: id,
    kind: kind.optional(),
    label: paymentName.optional(),
    amount: typed.optional(),
    due: day.optional(),
    link: typed.optional(),
    paid: day.optional(),
  }),
  z.object({ action: z.literal("payment-remove"), bookingId: id, paymentId: id }),
  z.object({
    action: z.literal("terms"),
    bookingId: id,
    plan: z.enum(values(BOOKING_PLANS)).nullable().optional(),
    package: z.string().trim().max(BOOKING_PACKAGE_MAX).nullable().optional(),
    total: typed.optional(),
    credit: typed.optional(),
    note: z.string().trim().max(CREDIT_NOTE_MAX).nullable().optional(),
  }),
  z.object({ action: z.literal("method"), bookingId: id, method: z.enum(values(PAYMENT_METHODS)).nullable() }),
  z.object({
    action: z.literal("move-paper"),
    bookingId: id,
    projectId: id,
    documentId: id,
    as: z.enum(["contract", "retainer", "payment"]),
  }),
]);

const gone = () => apiError(404, BOOKING_REFUSAL.gone);
const sqlMissing = () => apiError(503, BOOKING_REFUSAL.sqlMissing);
const surpriseRefused = () => apiError(422, BOOKING_REFUSAL.surprise);

// What a refused join answers. Making a booking of a project already in one
// says so; adding to a booking names the project in another.
function joinRefusal(out: Exclude<JoinOutcome, { outcome: "joined" }>, making: boolean): Response {
  switch (out.outcome) {
    case "sql-missing":
      return sqlMissing();
    case "other-booking":
      return apiError(409, making ? BOOKING_REFUSAL.inBooking : BOOKING_REFUSAL.otherBooking);
    case "no-email":
      return apiError(422, BOOKING_REFUSAL.noEmail);
    case "mixed":
      return apiError(422, BOOKING_REFUSAL.mixed);
    default:
      return gone();
  }
}

// A link as typed: the address to save, null when it's left empty, or why
// it's refused. A stored file stays on its session.
function linkFrom(text: string | null | undefined): { url: string | null; error?: undefined } | { error: string } {
  if (!text?.trim()) return { url: null };
  const link = webUrl.safeParse(text);
  if (!link.success) return { error: BOOKING_REFUSAL.notALink };
  return isStoredFileLink(link.data) ? { error: BOOKING_REFUSAL.storedFile } : { url: link.data };
}

// An activity note on a session. The change it records stands either way.
async function note(projectId: string, text: string): Promise<void> {
  try {
    await addNote(projectId, text);
  } catch (err) {
    Sentry.captureException(err, { tags: { route: ROUTE, stage: "note" }, level: "warning" });
  }
}

// What Studio has for a record to copy, or null when it couldn't be read, in
// which case nothing is written.
const orStudioUnread = <T>(read: Promise<T>): Promise<T | null> =>
  read.catch((err: unknown) => {
    if (isStudioUnread(err)) return null;
    throw err;
  });

export const POST = defineRoute({
  route: ROUTE,
  auth: "admin",
  schema,
  failure: { status: 500, error: "Couldn't save. Try again." },
  // A failed write is reported under its action.
  tags: (data) => ({ stage: data.action }),
  run: async (data) => {
    switch (data.action) {
      case "create": {
        const record = await getClientFull(data.projectId);
        if (!record) return gone();
        if (await getBooking(record.bundleId, ROUTE)) return apiError(409, BOOKING_REFUSAL.inBooking);
        if (!record.email?.trim()) return apiError(422, BOOKING_REFUSAL.noEmail);
        const made = await joinBooking({ bookingId: null, label: data.label, projectIds: [record.id] });
        if (made.outcome !== "joined") return joinRefusal(made, true);
        await note(record.id, BOOKING_NOTE.made(data.label));
        return { ok: true, bookingId: made.bookingId };
      }

      case "start-bundle": {
        const record = await getClientFull(data.projectId);
        if (!record) return gone();
        if (await getBooking(record.bundleId, ROUTE)) return apiError(409, BOOKING_REFUSAL.inBooking);
        const first = startRefusal(record);
        if (first) return apiError(422, first);
        const catalog = await orStudioUnread(getBundles(record.createdAt, { toKeep: true }));
        if (!catalog) return apiError(503, STUDIO_UNREAD.nothingSaved);
        const { offered, missing } = catalog;
        const out = missing.find((b) => b.id === data.bundle);
        if (out) return apiError(422, missingBundleLine(out));
        const bundle = offered.find((b) => b.id === data.bundle);
        // Booked past the start, closed, or given another service since.
        if (!bundle || !canStartBundle(record, [bundle])) {
          return apiError(409, BOOKING_REFUSAL.bookingChanged(projectDisplayName(record)));
        }
        if (data.totalCents !== bundle.priceCents) return apiError(409, BOOKING_REFUSAL.priceChanged);
        const plan = startPlan(bundle, record, data.days);
        const started = await startBundleBooking({ ...plan, projectId: record.id, label: data.label });
        if (started.outcome !== "joined") return joinRefusal(started, true);
        const sessions = sessionCount(plan.sessions.length + 1);
        const total = formatDollars(plan.totalCents);
        await note(record.id, BOOKING_NOTE.started(bundle.name, sessions, total, packageBefore(bundle, record)));
        return { ok: true, bookingId: started.bookingId };
      }

      case "add-session": {
        const record = await getClientFull(data.projectId);
        if (!record) return gone();
        let view = await bookingOf(record, ROUTE);
        const name = data.label?.trim() ?? "";
        if (!view && !name) return apiError(400, "Invalid request.");
        const prices = await orStudioUnread(getPricesToKeep());
        if (!prices) return apiError(503, STUDIO_UNREAD.nothingSaved);
        const service = prices.services.find((s) => s.slug === data.serviceType);
        if (!service) return apiError(422, BOOKING_REFUSAL.pickService);
        const { pkg } = data;
        if (pkg.kind === "own" && !service.packages.some((p) => p.name === pkg.name)) {
          return apiError(422, BOOKING_REFUSAL.pickPackage);
        }
        if (!record.email?.trim()) return apiError(422, BOOKING_REFUSAL.noEmail);
        // An included package names a package another session holds: on a
        // one-off, the one-off itself, which becomes the booking's first.
        const holders = view ? view.sessions : [record];
        if (pkg.kind === "included" && !holders.some((s) => s.package === pkg.name)) {
          return apiError(422, BOOKING_REFUSAL.pickIncluded);
        }
        // Added to a one-off, the session has the same client and partner as
        // the only other one.
        if (view) {
          const { email, partnerEmail } = record;
          const added = {
            id: "added",
            serviceType: data.serviceType,
            ...(pkg.kind === "own" ? { package: pkg.name } : {}),
            ...(pkg.kind === "included" ? { includedIn: pkg.name } : {}),
            eventDate: data.eventDate,
            status: data.status,
            email,
            partnerEmail,
          };
          if (givesAwaySurprise([...view.sessions, added], view.booking.money?.packageName)) return surpriseRefused();
        }
        if (!view) {
          const made = await joinBooking({ bookingId: null, label: name, projectIds: [record.id] });
          if (made.outcome !== "joined") return joinRefusal(made, true);
          await note(record.id, BOOKING_NOTE.made(name));
          view = await bookingOf({ bundleId: made.bookingId }, ROUTE);
          if (!view) return gone();
        }
        // Covered as the booking stands now, by the sessions with this one's
        // people (a session whose addresses were changed by hand never covers it).
        const from = view.sessions.find((s) => s.id === record.id) ?? record;
        const covered = bookingCovered(null, sameBooking(from, view.sessions), view.sent, view.booking);
        const added = await addBookingSession({
          bookingId: view.booking.id,
          fromId: record.id,
          label: view.booking.label,
          covered,
          serviceType: data.serviceType,
          ...(pkg.kind === "own" ? { package: pkg.name } : {}),
          ...(pkg.kind === "included" ? { includedIn: pkg.name } : {}),
          ...(data.eventDate ? { eventDate: data.eventDate } : {}),
          status: data.status,
        });
        if (added.outcome === "sql-missing") return sqlMissing();
        if (added.outcome === "invalid") return apiError(400, "Invalid request.");
        if (added.outcome !== "added") return gone();
        // Its name among the booking's sessions, as the switcher numbers them:
        // made just now, it sorts after every session made before it.
        const fresh = { id: added.id, serviceType: data.serviceType, eventDate: data.eventDate, createdAt: new Date().toISOString() };
        const sessionLabel =
          sessionNames(sessionOrder([...view.sessions, fresh])).get(added.id) ?? sessionName(fresh);
        await note(record.id, BOOKING_NOTE.sessionAdded(sessionLabel));
        return { ok: true, id: added.id, name: sessionLabel, covered };
      }

      case "link": {
        const booking = await getBooking(data.bookingId, ROUTE, { money: "owner" });
        if (!booking) return gone();
        const [members, asked] = await Promise.all([
          listBookingMembers(booking.id),
          Promise.all([...new Set(data.projectIds)].map((p) => getClientFull(p))),
        ]);
        const joining = asked.filter((p) => p !== null).filter((p) => !members.some((s) => s.id === p.id));
        if (givesAwaySurprise([...members, ...joining], booking.money?.packageName)) return surpriseRefused();
        const joined = await joinBooking({ bookingId: booking.id, projectIds: data.projectIds });
        if (joined.outcome !== "joined") return joinRefusal(joined, false);
        await Promise.all([...new Set(data.projectIds)].map((p) => note(p, BOOKING_NOTE.added(booking.label))));
        return { ok: true };
      }

      case "unlink": {
        const record = await getClientFull(data.projectId);
        const booking = record ? await getBooking(record.bundleId, ROUTE, { money: "owner" }) : null;
        if (!record || !booking) return gone();
        // The sessions before it leaves: a booking it leaves bare ends, and
        // the session that releases is noted too.
        const members = await listBookingMembers(booking.id);
        const left = await leaveBooking(record.id, booking.id);
        if (left.outcome === "sql-missing") return sqlMissing();
        if (left.outcome === "money") {
          // What it holds as read above; none there means it was added since.
          const holds = lastSessionLine(booking.money, booking.label);
          return holds ? apiError(422, holds) : apiError(409, BOOKING_REFUSAL.bookingChanged(booking.label));
        }
        if (left.outcome !== "left") return gone();
        const released = left.dissolved ? members.filter((s) => s.id !== record.id) : [];
        await Promise.all([record, ...released].map((s) => note(s.id, BOOKING_NOTE.takenOut(booking.label))));
        return { ok: true, dissolved: left.dissolved };
      }

      case "merge": {
        const [into, from] = await Promise.all([
          getBooking(data.bookingId, ROUTE, { money: "owner" }),
          getBooking(data.fromBookingId, ROUTE, { money: "owner" }),
        ]);
        if (!into || !from || into.id === from.id) return gone();
        const [staying, moving] = await Promise.all([listBookingMembers(into.id), listBookingMembers(from.id)]);
        // The merged booking has whichever package name there is: two are
        // refused below.
        const packageName = into.money?.packageName || from.money?.packageName;
        if (givesAwaySurprise([...staying, ...moving], packageName)) return surpriseRefused();
        const merged = await mergeBookings(into.id, from.id);
        switch (merged.outcome) {
          case "merged":
            await Promise.all(moving.map((s) => note(s.id, BOOKING_NOTE.joined(into.label))));
            return { ok: true };
          case "mixed":
            return apiError(422, BOOKING_REFUSAL.mixed);
          case "notes-too-long":
            return apiError(422, BOOKING_REFUSAL.notesTooLong);
          case "both-contract":
            return apiError(422, BOOKING_REFUSAL.bothContracts);
          case "both-retainer":
            return apiError(422, BOOKING_REFUSAL.bothRetainers);
          case "both-terms": {
            const term = termsClash(into.money, from.money);
            if (term === "plan") return apiError(422, BOOKING_REFUSAL.twoPlans);
            // No clash in the rows read above: one was added since.
            return term
              ? apiError(422, BOOKING_REFUSAL.bothTerms(term))
              : apiError(409, BOOKING_REFUSAL.bookingChanged(into.label));
          }
          case "sql-missing":
            return sqlMissing();
          default:
            return gone();
        }
      }

      case "rename": {
        const renamed = await renameBooking(data.bookingId, data.label);
        if (renamed.outcome === "renamed") return { ok: true };
        if (renamed.outcome === "invalid") return apiError(400, "Invalid request.");
        if (renamed.outcome === "sql-missing") return sqlMissing();
        return gone();
      }

      case "notes": {
        const saved = await setBookingNotes(data.bookingId, data.notes);
        if (saved.outcome === "saved") return { ok: true };
        if (saved.outcome === "invalid") return apiError(400, "Invalid request.");
        if (saved.outcome === "sql-missing") return sqlMissing();
        return gone();
      }

      case "contract": {
        let url: string | null = null;
        if (data.url !== null) {
          const link = linkFrom(data.url);
          if (link.error !== undefined) return apiError(422, link.error);
          if (!link.url) return apiError(422, BOOKING_REFUSAL.notALink);
          url = link.url;
        }
        const saved = await setBookingContract(data.bookingId, url);
        if (saved.outcome === "sql-missing") return sqlMissing();
        return saved.outcome === "saved" ? { ok: true } : gone();
      }

      case "payment-add": {
        const amount = parseDollars(data.amount ?? "");
        if (amount.error !== undefined) return apiError(422, amount.error);
        const link = linkFrom(data.link);
        if (link.error !== undefined) return apiError(422, link.error);
        const added = await addBookingPayment(data.bookingId, {
          kind: data.kind,
          label: data.label || paymentKindLabel(data.kind),
          ...(amount.cents !== null ? { amountCents: amount.cents } : {}),
          ...(data.due ? { dueAt: data.due } : {}),
          ...(link.url ? { url: link.url } : {}),
        });
        switch (added.outcome) {
          case "added":
            return { ok: true, paymentId: added.id };
          case "retainer":
            return apiError(422, BOOKING_REFUSAL.secondRetainer);
          case "full":
            return apiError(422, BOOKING_REFUSAL.paymentsFull);
          case "sql-missing":
            return sqlMissing();
          default:
            return gone();
        }
      }

      case "payment-edit": {
        const { bookingId, paymentId } = data;
        const patch: PaymentPatch = { kind: data.kind, dueAt: data.due, paidAt: data.paid };
        if (data.amount !== undefined) {
          const amount = parseDollars(data.amount ?? "");
          if (amount.error !== undefined) return apiError(422, amount.error);
          patch.amountCents = amount.cents;
        }
        if (data.link !== undefined) {
          const link = linkFrom(data.link);
          if (link.error !== undefined) return apiError(422, link.error);
          patch.url = link.url;
        }
        if (data.label) patch.label = data.label;
        else if (data.label !== undefined) {
          // Emptied, it takes its kind's name: the one picked here, or the
          // one it's saved with.
          const saved =
            data.kind ??
            (await getBooking(bookingId, ROUTE, { money: "owner" }))?.money?.payments.find((p) => p.id === paymentId)
              ?.kind;
          if (!saved) return apiError(404, BOOKING_REFUSAL.paymentGone);
          patch.label = paymentKindLabel(saved);
        }
        const edited = await patchBookingPayment(bookingId, paymentId, patch);
        switch (edited.outcome) {
          case "saved":
            return { ok: true };
          case "retainer":
            return apiError(422, BOOKING_REFUSAL.retainerTaken);
          case "sql-missing":
            return sqlMissing();
          default:
            return apiError(404, BOOKING_REFUSAL.paymentGone);
        }
      }

      case "payment-remove": {
        const removed = await removeBookingPayment(data.bookingId, data.paymentId);
        if (removed.outcome === "sql-missing") return sqlMissing();
        return removed.outcome === "removed" ? { ok: true } : apiError(404, BOOKING_REFUSAL.paymentGone);
      }

      case "terms": {
        const patch: TermsPatch = { plan: data.plan, packageName: data.package, creditNote: data.note };
        if (data.total !== undefined) {
          const total = parseDollars(data.total ?? "");
          if (total.error !== undefined) return apiError(422, total.error);
          patch.totalCents = total.cents;
        }
        if (data.credit !== undefined) {
          const credit = parseDollars(data.credit ?? "");
          if (credit.error !== undefined) return apiError(422, credit.error);
          patch.creditCents = credit.cents;
        }
        if (namesSurprise(data.package) && givesAwaySurprise(await listBookingMembers(data.bookingId), data.package)) {
          return surpriseRefused();
        }
        const saved = await setBookingTerms(data.bookingId, patch);
        if (saved.outcome === "credit") return apiError(422, BOOKING_REFUSAL.creditOverTotal);
        if (saved.outcome === "sql-missing") return sqlMissing();
        return saved.outcome === "saved" ? { ok: true } : gone();
      }

      case "method": {
        const saved = await setBookingPaymentMethod(data.bookingId, data.method);
        if (saved.outcome === "sql-missing") return sqlMissing();
        return saved.outcome === "saved" ? { ok: true } : gone();
      }

      case "move-paper": {
        const [booking, record] = await Promise.all([getBooking(data.bookingId, ROUTE), getClientFull(data.projectId)]);
        if (!booking || !record) return gone();
        // The entry as the session lists it now: Julian's own, of the kind
        // it's moved as.
        const type = data.as === "contract" ? "contract" : "invoice";
        const entry =
          record.bundleId === booking.id
            ? record.documents?.find((d) => d.id === data.documentId && d.type === type && d.uploadedBy !== "client")
            : undefined;
        if (!entry) return apiError(404, BOOKING_REFUSAL.linkGone);
        const link = linkFrom(entry.url);
        if (link.error !== undefined) return apiError(422, link.error);
        const moved = await moveToBooking({
          bookingId: booking.id,
          projectId: record.id,
          documentId: data.documentId,
          url: entry.url,
          as: data.as,
        });
        switch (moved.outcome) {
          case "moved":
            await note(record.id, BOOKING_NOTE.movedUp(booking.label, entry.label));
            return { ok: true };
          case "contract":
            return apiError(422, BOOKING_REFUSAL.contractTaken);
          case "retainer":
            return apiError(422, BOOKING_REFUSAL.secondRetainer);
          case "full":
            return apiError(422, BOOKING_REFUSAL.paymentsFull);
          case "sql-missing":
            return sqlMissing();
          default:
            return apiError(404, BOOKING_REFUSAL.linkGone);
        }
      }
    }
  },
});
