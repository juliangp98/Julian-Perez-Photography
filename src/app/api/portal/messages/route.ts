// POST /api/portal/messages: a signed-in client or partner writes on their
// project's thread. Only the couple may post (second photographers can read,
// not write); the message is filed on the thread under the poster's own
// address, which is how the thread, the portal and the alert tell the client's
// posts from the partner's, and forwarded to the owner's inbox, in the
// project's conversation there, with Reply-To the project's reply address.
// The portal's box posts its editor's HTML (`bodyHtml`), cleaned here with
// the portal's limits: the row keeps the cleaned HTML and the text derived
// from it, and a refusal (no words, too long, a link that isn't a web, email
// or phone address) answers 422 with nothing recorded or forwarded. A post of
// text alone (`body`, an older page) is recorded as it was.
//
// A booking's page posts its booking's id (`bookingId`) beside the session
// its box was drawn for. After the owner check on that session, the post is
// filed on the booking's current session among the ones the poster owns
// (getBookingSessionsForEmail), read now, so a page left open never files on
// a session that has since closed or been taken out; with the booking gone,
// or none of its sessions theirs, it's filed on the session posted. The
// alert goes from the session it's filed on.

export const runtime = "nodejs";

import { z } from "zod";
import * as Sentry from "@sentry/nextjs";
import { apiError, defineRoute, originOf } from "@/lib/api-route";
import { getProjectForViewer, type ClientRecordSafe } from "@/lib/clients";
import { getBooking, getBookingSessionsForEmail, surprisesAmong } from "@/lib/bookings-store";
import { recordMessage } from "@/lib/messages";
import { forwardToOwner } from "@/lib/email/relay";
import { cleanWrittenHtml } from "@/lib/email/mail-html";
import { RICH_LIMITS, refusalMessage } from "@/lib/rich-text";

const LIMITS = RICH_LIMITS.portal;

// Either field, each bounded by the raw cap. With `bodyHtml` (even ""), the
// cleaner decides; a post of `body` alone needs words within the text limit.
const schema = z
  .object({
    projectId: z.string().min(1).max(100),
    bookingId: z.string().min(1).max(100).optional(),
    bodyHtml: z.string().max(LIMITS.raw).optional(),
    body: z.string().max(LIMITS.raw).optional(),
    hp_company: z.string().max(0).optional().or(z.literal("")),
  })
  .refine((d) => {
    if (d.bodyHtml !== undefined) return true;
    const text = d.body?.trim() ?? "";
    return text.length >= 1 && text.length <= LIMITS.text;
  });

export const POST = defineRoute({
  route: "portal/messages",
  auth: "portal",
  schema,
  rateLimit: { max: 10, windowMs: 10 * 60 * 1000 },
  honeypot: true,
  // Both fields at their raw caps, at up to 3 bytes a character, with room
  // for the JSON around them.
  maxBytes: 256 * 1024,
  invalid: "Write a message first.",
  failure: { status: 500, error: "Couldn't send. Try again." },
  run: async ({ projectId, bookingId, bodyHtml, body }, { req, session }) => {
    const viewer = await getProjectForViewer(projectId, session.email, surprisesAmong);
    if (!viewer || viewer.viewerRole !== "owner") {
      return apiError(404, "That project isn't on your account.");
    }
    const record = bookingId ? await bookingSession(bookingId, session.email, viewer.record) : viewer.record;

    // The HTML wins over a text sent beside it, which is never stored.
    let text = body?.trim() ?? "";
    let html: string | undefined;
    if (bodyHtml !== undefined) {
      const cleaned = cleanWrittenHtml(bodyHtml, LIMITS);
      if (cleaned.refused) {
        return apiError(422, refusalMessage(cleaned, "portal") ?? "Write a message first.");
      }
      text = cleaned.text.trim();
      html = cleaned.html;
    }

    const rowId = await recordMessage({
      projectId: record.id,
      direction: "in",
      channel: "portal",
      kind: "portal",
      fromAddr: session.email,
      bodyText: text,
      bodyHtml: html,
      status: "received",
    });

    try {
      // The alert joins the client conversation in Julian's Gmail, and its
      // Resend id is saved on the post's row (forwardToOwner) so its
      // Message-ID can be filled in later.
      await forwardToOwner(record, {
        audience: { to: "portal" },
        rowId,
        // The poster, whom the alert names (the client or the partner).
        from: session.email,
        body: text,
        bodyHtml: html,
        origin: originOf(req),
        route: "portal/messages",
      });
    } catch (err) {
      // The message is on the thread either way; the owner sees it there.
      Sentry.captureException(err, {
        tags: { route: "portal/messages", stage: "forward" },
        level: "warning",
      });
    }
    return { ok: true };
  },
});

// The session a booking's box files on: the booking's current session among
// the ones this person owns, else the session posted (`posted`, already
// checked as theirs). A failed read files on the session posted.
async function bookingSession(bookingId: string, email: string, posted: ClientRecordSafe): Promise<ClientRecordSafe> {
  try {
    const booking = await getBooking(bookingId, "portal/messages");
    if (!booking) return posted;
    const { sessions, currentId } = await getBookingSessionsForEmail(booking, email);
    const current = sessions.find((s) => s.id === currentId);
    if (!current) return posted;
    const { viewer: _viewer, ...record } = current;
    void _viewer;
    return record;
  } catch (err) {
    Sentry.captureException(err, { tags: { route: "portal/messages", stage: "session" }, level: "warning" });
    return posted;
  }
}
