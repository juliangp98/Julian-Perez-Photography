// POST /api/admin/messages: owner-only. Acts on a held message on a project's
// thread, by `action`:
//   - release: sends a held reply of the owner's (releaseHeldReply in
//     src/lib/email/relay.ts) to the people it was held for who are still on
//     the project at that address: the client and the partner in To, the Cc
//     list in Cc, with the project's form links unkeyed when anyone is in Cc.
//     A reply from the owner's address is held when it couldn't be verified
//     or when Resend refused its files (and, before the people rule, when it
//     also went to someone not on the project, which releases to the client
//     alone); this sends it once the owner has checked it. Pressed twice, it
//     answers 200 with the row that went and sends nothing. One with nobody
//     it was held for left in its To is refused (409, "write it in
//     Compose"), as is a reply still quoting an alert; one whose files
//     Resend no longer has or still won't send is refused (422).
//   - confirm: marks a held message as really from who it names ("It's from
//     …"; confirmMessage in src/lib/messages.ts, which checks canConfirm and
//     updates only a matching held row): the client, the partner, someone on
//     the Cc list or a second photographer, never a stranger. The client's or
//     the partner's message then joins the conversation, and a Cc person's
//     shows to the couple when one of them was on it; a second
//     photographer's stays the owner's. Nothing goes to the client. When the
//     message carried files, they follow to the owner in one alert naming
//     whoever wrote (sendConfirmedFiles), and the answer names any that
//     couldn't go; the message stays confirmed either way.

export const runtime = "nodejs";

import { NextResponse } from "next/server";
import { z } from "zod";
import * as Sentry from "@sentry/nextjs";
import { apiError, defineRoute, originOf } from "@/lib/api-route";
import { releaseHeldReply, sendConfirmedFiles } from "@/lib/email/relay";
import { describeEmailFailure } from "@/lib/email/send";
import { confirmMessage, type ClientMessage } from "@/lib/messages";

const schema = z.object({
  action: z.enum(["release", "confirm"]),
  projectId: z.string().uuid(),
  messageId: z.string().uuid(),
});

export const POST = defineRoute({
  route: "admin/messages",
  auth: "admin",
  schema,
  run: async ({ action, projectId, messageId }, { req }) => {
    if (action === "confirm") {
      let row: ClientMessage | null;
      try {
        row = await confirmMessage(projectId, messageId);
      } catch (err) {
        Sentry.captureException(err, { tags: { route: "admin/messages", stage: "confirm" } });
        return apiError(500, "Couldn't confirm it. Try again.");
      }
      if (!row) return apiError(404, "There's no held message with that id.");
      const { sent, notSent } = await sendConfirmedFiles(row, originOf(req));
      return { ok: true, message: row, ...(sent.length ? { filesSent: sent } : {}), ...(notSent.length ? { notSent } : {}) };
    }

    try {
      const outcome = await releaseHeldReply(messageId, projectId);
      if (outcome.kind === "not-found") return apiError(404, "There's no held reply with that id.");
      if (outcome.kind === "refused") return apiError(outcome.status, outcome.error);
      return { ok: true, message: outcome.row, repeated: outcome.repeated };
    } catch (err) {
      Sentry.captureException(err, { tags: { route: "admin/messages", stage: "release" } });
      return NextResponse.json({ error: `Not sent: ${describeEmailFailure(err)}.` }, { status: 502 });
    }
  },
});
