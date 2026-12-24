// POST /api/admin/people: owner-only. Changes who is on a project beside the
// client, one address per request: the partner (set, changed or removed) and
// the Cc list (an address added or removed), through savePeople
// (src/lib/email/people-change.ts), which refuses an address that can't take
// the role, tells the client about a new partner or Cc address, and notes the
// change in the activity log. `key` is made per action in the browser, so a
// retried change never emails the client twice. On a session of a booking
// the partner is every session's: savePeople checks the address against
// each session's people and changes it on all of them or none, answering 409
// when the booking's people changed since the project was read here.
//
// `invite-partner` emails the partner saved now a one-click sign-in link to
// the couple's project (20 minutes), from the alerts sender, with the
// project's reply address as Reply-To so an answer lands on the thread as
// theirs. The posted address is only compared with the saved partner; the
// link is minted for the saved one. A repeat under the same key reads as
// sent. Nothing changes on the project, and the client isn't emailed.
//
// Neither a new partner nor the invite goes through on a surprise proposal
// until its day has passed (surpriseOn in src/lib/bookings-store.ts): 422.
//
// Before the people SQL every action answers 503, and a booking's partner
// change before the bookings SQL.

export const runtime = "nodejs";

import { NextResponse } from "next/server";
import { z } from "zod";
import * as Sentry from "@sentry/nextjs";
import { apiError, defineRoute, originOf } from "@/lib/api-route";
import { addNote, getClientFull, peopleColumnsPresent } from "@/lib/clients";
import { getSiteSettings } from "@/lib/content";
import { signMagicToken } from "@/lib/auth";
import { normalizeEmail } from "@/lib/field-format";
import { ensureReplyToken } from "@/lib/messages";
import { replyAddress } from "@/lib/email/inbound";
import { sendPartnerInviteEmail } from "@/lib/email/notify";
import { surpriseOn } from "@/lib/bookings-store";
import { PEOPLE_REFUSALS } from "@/lib/project-people";
import { PEOPLE_SQL_FIRST, savePeople } from "@/lib/email/people-change";
import { describeEmailFailure, EmailError } from "@/lib/email/send";

const ROUTE = "admin/people";

const schema = z.object({
  projectId: z.string().min(1),
  action: z.enum(["set-partner", "remove-partner", "add-cc", "remove-cc", "invite-partner"]),
  // Any text: whether it's one plain address is a refusal with its reason.
  email: z.string().trim().min(1).max(320),
  key: z.string().uuid(),
});

export const POST = defineRoute({
  route: ROUTE,
  auth: "admin",
  schema,
  rateLimit: { max: 30, windowMs: 60_000 },
  failure: { status: 500, error: "Couldn't save. Try again." },
  tags: (data) => ({ action: data.action }),
  run: async ({ projectId, action, email, key }, { req }) => {
    const record = await getClientFull(projectId);
    if (!record) return apiError(404, "That project wasn't found.");

    if (action !== "invite-partner") {
      const out = await savePeople(record, { action, email }, { route: ROUTE, key });
      if (!out.ok) return apiError(out.status, out.error);
      return {
        ok: true,
        partnerEmail: out.partnerEmail,
        ccEmails: out.ccEmails,
        notice: out.notice,
        ...(out.reason ? { reason: out.reason } : {}),
      };
    }

    if (!peopleColumnsPresent()) return apiError(503, PEOPLE_SQL_FIRST);
    const partner = record.partnerEmail ? normalizeEmail(record.partnerEmail) : "";
    const asked = normalizeEmail(email);
    if (!partner || partner !== asked) {
      return apiError(409, `${asked} isn't the partner on this project now. Reload the page.`);
    }
    if (await surpriseOn(record.id, ROUTE)) return apiError(422, PEOPLE_REFUSALS.surprise);

    try {
      const token = await signMagicToken({ email: partner, next: `/portal/projects/${record.id}` });
      const inviteLink = `${originOf(req)}/portal/verify?token=${encodeURIComponent(token)}`;
      // The project's reply address, so an answer lands on its thread; the
      // studio's contact address when there isn't one.
      let replyTo: string | undefined;
      try {
        const replyToken = await ensureReplyToken(record.id);
        if (!replyToken) throw new Error("The project has no reply token.");
        replyTo = replyAddress(replyToken);
      } catch (err) {
        Sentry.captureException(err, { tags: { route: ROUTE, stage: "invite-reply-to" }, level: "warning" });
      }
      replyTo ??= (await getSiteSettings()).contactEmail;
      await sendPartnerInviteEmail({ to: partner, project: record, inviteLink, replyTo, key });
    } catch (err) {
      // Resend took this key already with another link (a retry a second or
      // more later): that invite went.
      if (err instanceof EmailError && err.reason === "already-sent") return { ok: true, invited: true };
      Sentry.captureException(err, { tags: { route: ROUTE, stage: "invite" } });
      return NextResponse.json(
        { error: `The sign-in link didn't go: ${describeEmailFailure(err)}.` },
        { status: 502 },
      );
    }

    // The link went: a note that can't be written never reports it as not sent.
    try {
      await addNote(record.id, `Portal invite sent to ${partner}.`);
    } catch (err) {
      Sentry.captureException(err, { tags: { route: ROUTE, stage: "note" }, level: "warning" });
    }
    return { ok: true, invited: true };
  },
});
